// BloxVault v2 against the real program in LiteSVM: the orders that must run, and every way we could think of to
// move SOL without both signatures. The bounty's question is the "wallet key is public" block: someone holding the
// owner wallet's private key, signing whatever they like with it, still can not move a lamport.
// Build the program first: npm run build
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { LiteSVM, FailedTransactionMetadata } from 'litesvm'
import {
  generateKeyPairSigner, createTransactionMessage, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageConfig, appendTransactionMessageInstructions, signTransactionMessageWithSigners, pipe, lamports,
} from '@solana/kit'
import {
  newKey, walletFromSecret, vaultFor, encodeOrder, signOrder, signWallet, walletMessage, ed25519Ix, createVaultIxs, executeIx, executeIxs,
  readVault, decodeOrder, NETWORK, KIND, ERRORS, VAULT_LEN,
} from '../sdk/index.mjs'

const SO = new URL('../program/target/deploy/bloxvault_v2.so', import.meta.url).pathname
const SOL = 1_000_000_000n
const ERR = Object.fromEntries(ERRORS.map((n, i) => [n, i]))
const FEE = 1_000_000n

let svm, program, payer, executor, mldsa, wallet, vault, bump

async function send(signer, ixs) {
  const msg = pipe(
    createTransactionMessage({ version: 1 }),
    m => setTransactionMessageFeePayerSigner(signer, m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n }, m),
    m => setTransactionMessageConfig({ computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 2_000_000 }, m),
    m => appendTransactionMessageInstructions(ixs, m),
  )
  const res = svm.sendTransaction(await signTransactionMessageWithSigners(msg))
  svm.expireBlockhash()
  if (res instanceof FailedTransactionMetadata) {
    const logs = res.meta().logs().join('\n')
    const m = logs.match(/custom program error: 0x([0-9a-f]+)/)
    return { ok: false, code: m ? parseInt(m[1], 16) : null, err: String(res.err()), logs }
  }
  return { ok: true, cu: res.computeUnitsConsumed(), logs: res.logs().join('\n') }
}
const refused = (r, name) => { assert.equal(r.ok, false, 'should be refused'); assert.equal(r.code, ERR[name], `expected ${name}, got ${ERRORS[r.code] ?? r.err}\n${r.logs}`) }
const balance = a => svm.getBalance(a) ?? 0n
const now = () => svm.getClock().unixTimestamp
const state = v => readVault(svm.getAccount(v)?.data)
const newDest = async () => (await generateKeyPairSigner()).address

function order(over = {}) {
  return encodeOrder({ network: NETWORK.devnet, program, vault, number: state(vault).next ?? 0n, expires: now() + 600n, kind: KIND.send, amount: SOL / 10n, fee: FEE, ...over })
}
/** Both signatures, as the owner makes them. */
const both = (o, ml = mldsa, w = wallet) => executeIxs({ program, executor, order: o, mldsaSignature: signOrder(o, ml.secretKey), walletPublicKey: w.publicKey, walletSignature: signWallet(o, w.secret) })

async function makeVault(ml, w, fund = 3n * SOL) {
  const { vault: v, bump: b } = await vaultFor(program, ml.publicKey, w.publicKey)
  const r = await send(payer, createVaultIxs({ program, payer, vault: v, bump: b, mldsaPublicKey: ml.publicKey, walletPublicKey: w.publicKey }))
  assert.ok(r.ok, r.err + '\n' + r.logs)
  if (fund) svm.airdrop(v, lamports(fund))
  return { vault: v, bump: b }
}

before(async () => {
  assert.ok(existsSync(SO), 'build the program first: npm run build')
  svm = new LiteSVM()
  program = (await generateKeyPairSigner()).address
  svm.addProgramFromFile(program, SO)
  payer = await generateKeyPairSigner()
  executor = await generateKeyPairSigner()
  svm.airdrop(payer.address, lamports(20n * SOL))
  svm.airdrop(executor.address, lamports(20n * SOL))
  mldsa = newKey(new Uint8Array(32).fill(7))
  wallet = walletFromSecret(new Uint8Array(32).fill(9))
  ;({ vault, bump } = await makeVault(mldsa, wallet))
})

// ---- Making a vault ----

test('a vault is made at the address of both keys, with the owner wallet locked in', () => {
  const s = state(vault)
  assert.equal(s.state, 'open')
  assert.equal(s.owner, wallet.address)
  assert.equal(s.next, 0n)
  assert.equal(svm.getAccount(vault).data.length, VAULT_LEN)
})

test('locking a vault with another wallet than the one in its address is refused', async () => {
  const other = walletFromSecret(new Uint8Array(32).fill(11))
  const ml = newKey(new Uint8Array(32).fill(12))
  const { vault: v, bump: b } = await vaultFor(program, ml.publicKey, wallet.publicKey)
  const ixs = createVaultIxs({ program, payer, vault: v, bump: b, mldsaPublicKey: ml.publicKey, walletPublicKey: other.publicKey })
  refused(await send(payer, ixs), 'WrongVaultAddress')
})

test('a vault can not be locked twice', async () => {
  const ixs = createVaultIxs({ program, payer, vault, bump, mldsaPublicKey: mldsa.publicKey, walletPublicKey: wallet.publicKey })
  refused(await send(payer, ixs.slice(-1)), 'VaultExists')
  refused(await send(payer, ixs.slice(0, 1)), 'VaultExists')
})

// ---- Orders that run ----

test('an order with both signatures runs: the destination gets the amount, the executor the fee', async () => {
  const dest = await newDest()
  const before = balance(executor.address)
  const r = await send(executor, both(order({ destination: dest })))
  assert.ok(r.ok, r.logs)
  assert.equal(balance(dest), SOL / 10n)
  assert.ok(balance(executor.address) > before, 'the fee covers the Solana fee')
  assert.equal(state(vault).next, 1n)
  console.log(`  compute units: ${r.cu}`)
})

test('the same order again is refused (replay)', async () => {
  const dest = await newDest()
  const o = order({ destination: dest })
  assert.ok((await send(executor, both(o))).ok)
  refused(await send(executor, both(o)), 'WrongOrderNumber')
})

// ---- The wallet key is public: it alone moves nothing ----

test('wallet signature only, no ML-DSA-44 signature of the owner (a signature by another ML-DSA key): refused', async () => {
  const dest = await newDest()
  const attacker = newKey(new Uint8Array(32).fill(66))
  refused(await send(executor, both(order({ destination: dest }), attacker)), 'BadSignature')
})

test('wallet signature with a garbage ML-DSA-44 signature: refused', async () => {
  const o = order({ destination: await newDest() })
  const ixs = executeIxs({ program, executor, order: o, mldsaSignature: new Uint8Array(2420).fill(1), walletPublicKey: wallet.publicKey, walletSignature: signWallet(o, wallet.secret) })
  assert.equal((await send(executor, ixs)).ok, false)
})

test('an ML-DSA-44 signature from an earlier order, put on a new order the wallet signs: refused', async () => {
  const old = order({ destination: await newDest() })
  const oldSig = signOrder(old, mldsa.secretKey)
  const attackerDest = await newDest()
  const o = order({ destination: attackerDest, amount: SOL / 2n })
  const ixs = executeIxs({ program, executor, order: o, mldsaSignature: oldSig, walletPublicKey: wallet.publicKey, walletSignature: signWallet(o, wallet.secret) })
  refused(await send(executor, ixs), 'BadSignature')
  assert.equal(balance(attackerDest), 0n)
})

test('a signed order changed afterwards (new destination, amount and fee) and signed again with the wallet: refused', async () => {
  const o = order({ destination: await newDest() })
  const mlSig = signOrder(o, mldsa.secretKey)
  const thief = await newDest()
  for (const change of [{ destination: thief }, { amount: SOL / 2n }, { fee: SOL / 2n }, { kind: KIND.close, amount: 0n, destination: thief }]) {
    const changed = order({ destination: decodeDest(o), ...change })
    const ixs = executeIxs({ program, executor, order: changed, mldsaSignature: mlSig, walletPublicKey: wallet.publicKey, walletSignature: signWallet(changed, wallet.secret) })
    refused(await send(executor, ixs), 'BadSignature')
  }
  assert.equal(balance(thief), 0n)
})

// ---- ML-DSA-44 alone moves nothing either ----

test('ML-DSA-44 signature only, no wallet signature in the transaction: refused', async () => {
  const o = order({ destination: await newDest() })
  const ix = executeIx({ program, executor, vault, destination: decodeDest(o), order: o, signature: signOrder(o, mldsa.secretKey) })
  refused(await send(executor, [ix]), 'NoWalletSignature')
})

test('a wallet signature by another wallet: refused', async () => {
  const other = walletFromSecret(new Uint8Array(32).fill(13))
  refused(await send(executor, both(order({ destination: await newDest() }), mldsa, other)), 'NoWalletSignature')
})

test('a real wallet signature, but over another order: refused', async () => {
  const o = order({ destination: await newDest() })
  const other = order({ destination: await newDest(), amount: 1n })
  const ixs = [
    ed25519Ix({ walletPublicKey: wallet.publicKey, walletSignature: signWallet(other, wallet.secret), message: walletMessage(other) }),
    executeIx({ program, executor, vault, destination: decodeDest(o), order: o, signature: signOrder(o, mldsa.secretKey) }),
  ]
  refused(await send(executor, ixs), 'NoWalletSignature')
})

test('the wallet check placed after Execute instead of right before it: refused', async () => {
  const [ed, ex] = both(order({ destination: await newDest() }))
  refused(await send(executor, [ex, ed]), 'NoWalletSignature')
})

test('the wallet check pointing at key and text in another instruction: refused', async () => {
  const o = order({ destination: await newDest() })
  const [ed, ex] = both(o)
  const d = new Uint8Array(ed.data)
  new DataView(d.buffer).setUint16(2 + 2 * 3, 0, true) // public key taken from instruction 0
  refused(await send(executor, [{ ...ed, data: d }, ex]), 'NoWalletSignature')
})

test('one wallet check for two Executes in the same transaction: the second is refused', async () => {
  const a = order({ destination: await newDest() })
  const [ed, ex1] = both(a)
  const b = encodeOrder({ ...decodeAll(a), number: decodeAll(a).number + 1n, destination: await newDest() })
  const ex2 = executeIx({ program, executor, vault, destination: decodeDest(b), order: b, signature: signOrder(b, mldsa.secretKey) })
  refused(await send(executor, [ed, ex1, ex2]), 'NoWalletSignature')
})

test('a fake account in place of the instructions sysvar: refused', async () => {
  const [ed, ex] = both(order({ destination: await newDest() }))
  const accounts = ex.accounts.slice()
  accounts[3] = { address: await newDest(), role: 0 }
  refused(await send(executor, [ed, { ...ex, accounts }]), 'NoWalletSignature')
})

// ---- The order's own checks ----

test('the destination account swapped for another one: refused', async () => {
  const [ed, ex] = both(order({ destination: await newDest() }))
  const accounts = ex.accounts.slice()
  accounts[2] = { address: await newDest(), role: 1 }
  refused(await send(executor, [ed, { ...ex, accounts }]), 'WrongDestination')
})

test('an expired order: refused', async () => {
  refused(await send(executor, both(order({ destination: await newDest(), expires: now() - 1n }))), 'Expired')
})

test('an order for mainnet run on the devnet build: refused', async () => {
  refused(await send(executor, both(order({ destination: await newDest(), network: NETWORK.mainnet }))), 'WrongNetwork')
})

test('an order naming another program or another vault: refused', async () => {
  refused(await send(executor, both(order({ destination: await newDest(), program: await newDest() }))), 'WrongProgram')
  const other = await makeVault(newKey(new Uint8Array(32).fill(21)), wallet)
  const o = order({ destination: await newDest(), vault: other.vault })
  const [ed, ex] = both(o)
  const accounts = ex.accounts.slice()
  accounts[1] = { address: vault, role: 1 }
  refused(await send(executor, [ed, { ...ex, accounts }]), 'WrongVault')
})

test('an order for more than 1 SOL, amount and fee together: refused', async () => {
  refused(await send(executor, both(order({ destination: await newDest(), amount: SOL, fee: 1n }))), 'TooBig')
})

test('an order for more than the vault holds above its rent: refused', async () => {
  const poor = await makeVault(newKey(new Uint8Array(32).fill(31)), wallet, SOL / 100n)
  const o = encodeOrder({ network: NETWORK.devnet, program, vault: poor.vault, number: 0n, expires: now() + 600n, kind: KIND.send, destination: await newDest(), amount: SOL / 10n, fee: FEE })
  refused(await send(executor, executeIxs({ program, executor, order: o, mldsaSignature: signOrder(o, newKey(new Uint8Array(32).fill(31)).secretKey), walletPublicKey: wallet.publicKey, walletSignature: signWallet(o, wallet.secret) })), 'NotEnoughFunds')
})

test('a vault can not be the destination of its own order', async () => {
  refused(await send(executor, both(order({ destination: vault }))), 'WrongDestination')
})

// ---- Close ----

test('a close sends everything back and leaves a record; old orders stay refused, a new vault with the same keys carries the number on', async () => {
  const ml = newKey(new Uint8Array(32).fill(41))
  const c = await makeVault(ml, wallet, SOL / 2n)
  const dest = await newDest()
  const mk = (n, over = {}) => encodeOrder({ network: NETWORK.devnet, program, vault: c.vault, number: n, expires: now() + 600n, kind: KIND.send, destination: dest, amount: SOL / 100n, fee: FEE, ...over })
  const run = o => send(executor, both(o, ml))
  const early = mk(1n)
  assert.ok((await run(mk(0n))).ok)
  const held = balance(c.vault)
  const close = mk(1n, { kind: KIND.close, amount: 0n })
  const before = balance(dest)
  const r = await run(close)
  assert.ok(r.ok, r.logs)
  const s = state(c.vault)
  assert.equal(s.state, 'closed')
  assert.equal(s.next, 2n)
  assert.ok(balance(dest) - before > held - FEE - SOL / 1000n, 'everything but the record rent and the fee went out')
  // made again with the same keys: the old order number 1 never runs again
  const again = await send(payer, createVaultIxs({ program, payer, vault: c.vault, bump: c.bump, mldsaPublicKey: ml.publicKey, walletPublicKey: wallet.publicKey }))
  assert.ok(again.ok, again.logs)
  svm.airdrop(c.vault, lamports(SOL / 10n))
  assert.equal(state(c.vault).next, 2n)
  refused(await run(early), 'WrongOrderNumber')
  assert.ok((await run(mk(2n))).ok)
})

test('a close with an amount in it: refused', async () => {
  refused(await send(executor, both(order({ destination: await newDest(), kind: KIND.close, amount: 1n }))), 'BadOrder')
})

// ---- helpers that read an order back ----
const decodeAll = o => decodeOrder(o)
const decodeDest = o => decodeOrder(o).destination
