// Orders that burn a token from the vault's token account, run against the real program in LiteSVM.
// Build the program first: npm run build
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { LiteSVM, FailedTransactionMetadata } from 'litesvm'
import {
  AccountRole,
  generateKeyPairSigner, createTransactionMessage, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageConfig, appendTransactionMessageInstructions, signTransactionMessageWithSigners, pipe, lamports, getAddressEncoder,
} from '@solana/kit'
import * as token2022 from '@solana-program/token-2022'
import {
  newKey, walletFromSecret, vaultFor, encodeOrder, signOrder, signWallet, walletMessage, ed25519Ix, createVaultIxs, executeIx, executeIxs,
  readVault, NETWORK, KIND, ERRORS, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ORDER_LEN,
} from '../sdk/index.mjs'

const SO = new URL('../program/target/deploy/bloxvault_v2.so', import.meta.url).pathname
const HOOK_SO = new URL(
  './transfer-hook/target/deploy/transfer_hook_fixture.so',
  import.meta.url,
).pathname

const HOOK_EXECUTE_DISCRIMINATOR = new Uint8Array([
  105, 37, 101, 197, 75, 251, 102, 26,
])
const SOL = 1_000_000_000n
const UNIT = 1_000_000n // 6 decimals
const ERR = Object.fromEntries(ERRORS.map((n, i) => [n, i]))
const enc = getAddressEncoder()

let svm, program, payer, executor, wallet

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
    const meta = res.meta()
    const logs = meta.logs().join('\n')

    const m = logs.match(/custom program error: 0x([0-9a-f]+)/)
    return {
      ok: false,
      code: m ? parseInt(m[1], 16) : null,
      logs,
    }
  }
  return { ok: true, cu: res.computeUnitsConsumed(), logs: res.logs().join('\n') }
}

const balance = a => svm.getBalance(a) ?? 0n
const now = () => svm.getClock().unixTimestamp
const tokens = a => { const d = svm.getAccount(a)?.data; return d && d.length ? new DataView(d.buffer, d.byteOffset).getBigUint64(64, true) : null }
function withheldTokens(account) {
  const d = svm.getAccount(account)?.data
  if (!d || d.length <= 165) return null

  // Token-2022 account extensions: account-type byte follows the 165-byte base.
  let offset = d[165] === 2 ? 166 : 165

  while (offset + 4 <= d.length) {
    const view = new DataView(d.buffer, d.byteOffset + offset)
    const type = view.getUint16(0, true)
    const length = view.getUint16(2, true)
    offset += 4

    if (type === 0 || length === 0) break
    if (offset + length > d.length) break

    // ExtensionType.TransferFeeAmount = 2; withheld amount is u64.
    if (type === 2 && length === 8) {
      return new DataView(d.buffer, d.byteOffset + offset).getBigUint64(0, true)
    }
    offset += length
  }
  return null
}

const supply = m => new DataView(svm.getAccount(m).data.buffer, svm.getAccount(m).data.byteOffset).getBigUint64(36, true)
const nextNumber = v => readVault(svm.getAccount(v)?.data).next

function makeMint(mint, tokenProgram, total) {
  const d = new Uint8Array(82)
  new DataView(d.buffer).setBigUint64(36, total, true)
  d[44] = 6
  d[45] = 1
  svm.setAccount({ address: mint, lamports: lamports(SOL / 100n), data: d, programAddress: tokenProgram, executable: false, space: 82n })
}
function setHookTokenAccount(account, mint, owner, amount) {
  const data = token2022.getTokenEncoder().encode({
    mint,
    owner,
    amount,
    delegate: null,
    state: token2022.AccountState.Initialized,
    isNative: null,
    delegatedAmount: 0n,
    closeAuthority: null,
    extensions: [
      token2022.extension('ImmutableOwner', {}),
      token2022.extension('TransferHookAccount', {
        transferring: false,
      }),
    ],
  })

  svm.setAccount({
    address: account,
    lamports: lamports(2_039_280n),
    data,
    programAddress: TOKEN_2022_PROGRAM,
    executable: false,
    space: BigInt(data.length),
  })
}

function setTokens(account, mint, owner, amount, tokenProgram) {
  const d = new Uint8Array(165)
  d.set(enc.encode(mint), 0)
  d.set(enc.encode(owner), 32)
  new DataView(d.buffer).setBigUint64(64, amount, true)
  d[108] = 1
  svm.setAccount({ address: account, lamports: lamports(2_039_280n), data: d, programAddress: tokenProgram, executable: false, space: 165n })
}

async function setupTransferFeeVault(seed, held) {
  const ml = newKey(new Uint8Array(32).fill(seed))
  const { vault, bump } = await vaultFor(program, ml.publicKey, wallet.publicKey)
  const created = await send(payer, createVaultIxs({
    program, payer, vault, bump,
    mldsaPublicKey: ml.publicKey,
    walletPublicKey: wallet.publicKey,
  }))
  assert.ok(created.ok, created.logs)
  svm.airdrop(vault, lamports(SOL / 2n))

  const mintSigner = await generateKeyPairSigner()
  const feeAuthority = await generateKeyPairSigner()

  // feeAuthority is also the transaction fee payer for MintTo.
  svm.airdrop(feeAuthority.address, lamports(SOL))

  const mint = mintSigner.address

  const transferFeeConfig = token2022.extension('TransferFeeConfig', {
    transferFeeConfigAuthority: feeAuthority.address,
    withdrawWithheldAuthority: feeAuthority.address,
    withheldAmount: 0n,
    olderTransferFee: {
      epoch: 0n,
      maximumFee: 10_000_000_000n,
      transferFeeBasisPoints: 1000,
    },
    newerTransferFee: {
      epoch: 0n,
      maximumFee: 10_000_000_000n,
      transferFeeBasisPoints: 1000,
    },
  })

  // 278 bytes: base mint plus TransferFeeConfig extension and TLV data.
  svm.setAccount({
    address: mint,
    lamports: lamports(SOL / 100n),
    data: new Uint8Array(278),
    programAddress: TOKEN_2022_PROGRAM,
    executable: false,
    space: 278n,
  })

  const mintInit = [
    ...token2022.getPreInitializeInstructionsForMintExtensions(
      mint, [transferFeeConfig],
    ),
    token2022.getInitializeMintInstruction({
      mint,
      decimals: 6,
      mintAuthority: feeAuthority.address,
    }),
    ...token2022.getPostInitializeInstructionsForMintExtensions(
      mint, feeAuthority, [transferFeeConfig],
    ),
  ]
  const mintResult = await send(payer, mintInit)
  assert.ok(mintResult.ok, mintResult.logs)

  const feeAmountExtension = token2022.extension('TransferFeeAmount', {
    withheldAmount: 0n,
  })
  const tokenSize = token2022.getTokenSize([feeAmountExtension])

  async function createFeeTokenAccount(owner) {
    const account = (await generateKeyPairSigner()).address
    svm.setAccount({
      address: account,
      lamports: lamports(SOL / 100n),
      data: new Uint8Array(tokenSize),
      programAddress: TOKEN_2022_PROGRAM,
      executable: false,
      space: BigInt(tokenSize),
    })

    const instructions = [
      token2022.getInitializeAccount3Instruction({
        account,
        mint,
        owner,
      }),
      ...token2022.getPostInitializeInstructionsForTokenExtensions(
        account, owner, [feeAmountExtension],
      ),
    ]
    const result = await send(payer, instructions)
    assert.ok(result.ok, result.logs)
    return account
  }

  const vaultToken = await createFeeTokenAccount(vault)
  const destination = await generateKeyPairSigner()
  const destinationToken = await createFeeTokenAccount(destination.address)

  const mintResult2 = await send(payer, [
    token2022.getMintToInstruction({
      mint,
      token: vaultToken,
      mintAuthority: feeAuthority,
      amount: held,
    }),
  ])
  assert.ok(mintResult2.ok, mintResult2.logs)

  assert.equal(tokens(vaultToken), held)
  assert.equal(withheldTokens(vaultToken), 0n)

  return {
    ml,
    vault,
    mint,
    vaultToken,
    destination: destination.address,
    destinationToken,
    tokenProgram: TOKEN_2022_PROGRAM,
  }
}

async function setup(tokenProgram, seed, held) {
  const ml = newKey(new Uint8Array(32).fill(seed))
  const { vault, bump } = await vaultFor(program, ml.publicKey, wallet.publicKey)
  const r = await send(payer, createVaultIxs({ program, payer, vault, bump, mldsaPublicKey: ml.publicKey, walletPublicKey: wallet.publicKey }))
  assert.ok(r.ok, r.logs)
  svm.airdrop(vault, lamports(SOL / 2n))
  const mint = (await generateKeyPairSigner()).address
  makeMint(mint, tokenProgram, 1_000_000_000n * UNIT)
  const vaultToken = (await generateKeyPairSigner()).address
  setTokens(vaultToken, mint, vault, held, tokenProgram)
  return { ml, vault, mint, vaultToken, tokenProgram }
}

async function setupTransferHookVault(seed, held, mode = 0) {
  assert.ok(existsSync(HOOK_SO), 'build the Transfer Hook fixture first')

  const ml = newKey(new Uint8Array(32).fill(seed))
  const { vault, bump } = await vaultFor(
    program,
    ml.publicKey,
    wallet.publicKey,
  )

  const created = await send(payer, createVaultIxs({
    program,
    payer,
    vault,
    bump,
    mldsaPublicKey: ml.publicKey,
    walletPublicKey: wallet.publicKey,
  }))

  assert.ok(created.ok, created.logs)
  svm.airdrop(vault, lamports(SOL / 2n))

  const hookProgram = (await generateKeyPairSigner()).address
  svm.addProgramFromFile(hookProgram, HOOK_SO)

  const mintSigner = await generateKeyPairSigner()
  const feeAuthority = await generateKeyPairSigner()

  // feeAuthority is also the transaction fee payer for MintTo.
  svm.airdrop(feeAuthority.address, lamports(SOL))

  const mint = mintSigner.address

  const transferHook = token2022.extension('TransferHook', {
    authority: feeAuthority.address,
    programId: hookProgram,
  })

  const mintSize = token2022.getMintSize([transferHook])

  svm.setAccount({
    address: mint,
    lamports: lamports(SOL / 100n),
    data: new Uint8Array(mintSize),
    programAddress: TOKEN_2022_PROGRAM,
    executable: false,
    space: BigInt(mintSize),
  })

  const mintInit = [
    ...token2022.getPreInitializeInstructionsForMintExtensions(
      mint,
      [transferHook],
    ),
    token2022.getInitializeMintInstruction({
      mint,
      decimals: 6,
      mintAuthority: feeAuthority.address,
    }),
  ]

  const initialized = await send(payer, mintInit)
  assert.ok(initialized.ok, initialized.logs)

  const vaultToken = (await generateKeyPairSigner()).address
  const destination = (await generateKeyPairSigner()).address
  const destinationToken = (await generateKeyPairSigner()).address

  // Initialize empty token accounts; MintTo supplies the actual balance.
  setHookTokenAccount(vaultToken, mint, vault, 0n)
  setHookTokenAccount(destinationToken, mint, destination, 0n)

  const minted = await send(feeAuthority, [
    token2022.getMintToInstruction({
      mint,
      token: vaultToken,
      mintAuthority: feeAuthority,
      amount: held,
    }),
  ])

  assert.ok(minted.ok, `MintTo failed: ${JSON.stringify(minted, (_, v) => typeof v === 'bigint' ? v.toString() : v)}`)
  assert.equal(tokens(vaultToken), held)

  // Hook fixture state:
  // byte 0 = mode; bytes 1..8 = successful invocation counter.
  const hookState = (await generateKeyPairSigner()).address
  const stateData = new Uint8Array(9)
  stateData[0] = mode

  svm.setAccount({
    address: hookState,
    lamports: lamports(2_039_280n),
    data: stateData,
    programAddress: hookProgram,
    executable: false,
    space: 9n,
  })

  const [validationState] =
    await token2022.findExtraAccountMetaListPda(
      { mint },
      { programAddress: hookProgram },
    )

  const extraMeta = {
    config: {
      __kind: 'Literal',
      address: hookState,
    },
    isSigner: false,
    isWritable: true,
  }

  // Encoder layout: 12-byte prefix + u32 count + 35-byte records.
  const encodedMetas =
    token2022.getExtraAccountMetasEncoder().encode([extraMeta])

  const validationData = new Uint8Array(encodedMetas)
  const validationView = new DataView(
    validationData.buffer,
    validationData.byteOffset,
    validationData.byteLength,
  )

  // TLV discriminator is the Execute instruction discriminator.
  validationData.set(HOOK_EXECUTE_DISCRIMINATOR, 0)

  // TLV value length = u32 count + ExtraAccountMeta records.
  validationView.setUint32(8, encodedMetas.length - 12, true)

  svm.setAccount({
    address: validationState,
    lamports: lamports(2_039_280n),
    data: validationData,
    programAddress: hookProgram,
    executable: false,
    space: BigInt(validationData.length),
  })

  const transferHookAccounts = [
    {
      address: hookState,
      role: AccountRole.WRITABLE,
    },
    {
      address: hookProgram,
      role: AccountRole.READONLY,
    },
    {
      address: validationState,
      role: AccountRole.READONLY,
    },
  ]

  return {
    ml,
    vault,
    mint,
    vaultToken,
    destination,
    destinationToken,
    tokenProgram: TOKEN_2022_PROGRAM,
    hookProgram,
    hookState,
    validationState,
    transferHookAccounts,
  }
}

function hookCounter(stateAddress) {
  const data = svm.getAccount(stateAddress)?.data
  assert.ok(data && data.length >= 9, 'Hook state account missing')

  return new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getBigUint64(1, true)
}

before(async () => {
  assert.ok(existsSync(SO), 'build the program first: npm run build')
  svm = new LiteSVM()
  program = (await generateKeyPairSigner()).address
  svm.addProgramFromFile(program, SO)
  payer = await generateKeyPairSigner()
  executor = await generateKeyPairSigner()
  wallet = walletFromSecret(new Uint8Array(32).fill(9))
  svm.airdrop(payer.address, lamports(10n * SOL))
  svm.airdrop(executor.address, lamports(10n * SOL))
})

const orderFor = (v, f = {}) => encodeOrder({ network: NETWORK.devnet, program, vault: v.vault, number: 0n, expires: now() + 600n, kind: KIND.send, amount: SOL / 10n, fee: 1_000_000n, burnMint: v.mint, burn: 690n * UNIT, ...f })
const accountsOf = (v, extra = {}) => ({ vaultToken: v.vaultToken, tokenProgram: v.tokenProgram, ...extra })
/** Both signatures, as the owner makes them, and the burn accounts the executor adds. */
const run = (
  v,
  o,
  {
    burnAccounts = accountsOf(v),
    destinationToken = null,
    transferHookAccounts = [],
  } = {},
) =>
  send(executor, executeIxs({
    program,
    executor,
    order: o,
    mldsaSignature: signOrder(o, v.ml.secretKey),
    walletPublicKey: wallet.publicKey,
    walletSignature: signWallet(o, wallet.secret),
    burnAccounts,
    destinationToken,
    transferHookAccounts,
  }))

for (const [name, tp] of [['Token-2022', TOKEN_2022_PROGRAM], ['Token', TOKEN_PROGRAM]]) {
  test(`${name}: a send order burns 690 tokens from the vault and the supply goes down`, async () => {
    const v = await setup(tp, tp === TOKEN_PROGRAM ? 21 : 22, 6900n * UNIT)
    const dest = (await generateKeyPairSigner()).address
    const o = orderFor(v, { destination: dest })
    const before = supply(v.mint)
    const r = await run(v, o)
    assert.ok(r.ok, r.logs)
    console.log(`  # ${name} send with burn: ${r.cu} compute units`)
    assert.equal(tokens(v.vaultToken), 6210n * UNIT)
    assert.equal(supply(v.mint), before - 690n * UNIT)
    assert.equal(balance(dest), SOL / 10n)
    assert.equal(nextNumber(v.vault), 1n)
  })
}

test('an executor that leaves the token accounts out cannot skip the burn', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 23, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const r = await run(v, orderFor(v, { destination: dest }), { burnAccounts: null })
  assert.equal(r.code, ERR.BadTokenAccounts)
  assert.equal(balance(dest), 0n)
  assert.equal(tokens(v.vaultToken), 6900n * UNIT)
})

test('an executor that lowers or removes the burn is refused (the burn is signed by both keys)', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 24, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const good = orderFor(v, { destination: dest })
  const sig = signOrder(good, v.ml.secretKey)
  for (const changed of [orderFor(v, { destination: dest, burn: 1n }), orderFor(v, { destination: dest, burn: 0n, burnMint: null })]) {
    // the public wallet key signs the changed order again, the ML-DSA signature is the old one
    const ixs = [
      ed25519Ix({ walletPublicKey: wallet.publicKey, walletSignature: signWallet(changed, wallet.secret), message: walletMessage(changed) }),
      executeIx({ program, executor, vault: v.vault, destination: dest, order: changed, signature: sig, burnAccounts: changed[174] === 0 && changed.subarray(142, 174).every(b => b === 0) ? null : accountsOf(v) }),
    ]
    const r = await send(executor, ixs)
    assert.equal(r.code, ERR.BadSignature)
  }
  assert.equal(balance(dest), 0n)
})

test('the wallet key alone cannot run a burn order: no ML-DSA signature, nothing burns, nothing moves', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 35, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const o = orderFor(v, { destination: dest })
  const stranger = newKey(new Uint8Array(32).fill(99))
  const r = await send(executor, executeIxs({ program, executor, order: o, mldsaSignature: signOrder(o, stranger.secretKey), walletPublicKey: wallet.publicKey, walletSignature: signWallet(o, wallet.secret), burnAccounts: accountsOf(v) }))
  assert.equal(r.code, ERR.BadSignature)
  assert.equal(tokens(v.vaultToken), 6900n * UNIT)
  assert.equal(balance(dest), 0n)
})

test('another mint, another token account or a fake token program is refused', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 25, 6900n * UNIT)
  const other = await setup(TOKEN_2022_PROGRAM, 26, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const o = orderFor(v, { destination: dest })
  const fake = (await generateKeyPairSigner()).address
  for (const burnAccounts of [accountsOf(v, { vaultToken: other.vaultToken }), accountsOf(v, { tokenProgram: fake })]) {
    const r = await run(v, o, { burnAccounts })
    assert.ok(!r.ok)
    if (r.code !== null) assert.equal(r.code, ERR.BadTokenAccounts)
  }
  // an order that names another mint than the account holds
  const wrongMint = orderFor(v, { destination: dest, burnMint: other.mint })
  const r = await run(v, wrongMint)
  assert.equal(r.code, ERR.BadTokenAccounts)
  assert.equal(tokens(v.vaultToken), 6900n * UNIT)
  assert.equal(balance(dest), 0n)
})

test('an order is refused when the vault holds fewer tokens than the burn', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 27, 689n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const r = await run(v, orderFor(v, { destination: dest }))
  assert.equal(r.code, ERR.NotEnoughTokens)
  assert.equal(balance(dest), 0n)
  assert.equal(nextNumber(v.vault), 0n)
})

test('a burn amount with no mint, or a mint with no amount, is a bad order', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 28, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const o = orderFor(v, { destination: dest })
  o.fill(0, 174, 182) // the mint stays, the amount is 0
  const r = await run(v, o)
  assert.equal(r.code, ERR.BadOrder)
})

test('a close burns 690, sends the rest of the tokens to the destination, and the vault token account is gone', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 29, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const destToken = (await generateKeyPairSigner()).address
  setTokens(destToken, v.mint, dest, 0n, TOKEN_2022_PROGRAM)
  const o = orderFor(v, { destination: dest, kind: KIND.close, amount: 0n })
  const before = supply(v.mint)
  const r = await run(v, o, { destinationToken: destToken })
  assert.ok(r.ok, r.logs)
  console.log(`  # close with burn and token return: ${r.cu} compute units`)
  assert.equal(tokens(destToken), 6210n * UNIT)
  assert.equal(supply(v.mint), before - 690n * UNIT)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length ?? 0, 0, 'vault token account closed')
  assert.ok(balance(dest) > SOL / 3n, 'the SOL went to the destination')
  assert.equal(svm.getAccount(v.vault).data.length, 16)
})

test('Token-2022 TransferFee: close transfers net tokens and records withheld fee', async () => {
  const held = 6900n * UNIT
  const burn = 690n * UNIT
  const remaining = held - burn
  const expectedFee = remaining / 10n
  const expectedNet = remaining - expectedFee

  const v = await setupTransferFeeVault(33, held)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const result = await run(v, o, {
    destinationToken: v.destinationToken,
  })

  assert.ok(result.ok, result.logs)
  assert.equal(tokens(v.vaultToken), null, 'vault token account must be closed')
  assert.equal(tokens(v.destinationToken), expectedNet, 'destination receives net amount')
  assert.equal(
    withheldTokens(v.destinationToken),
    expectedFee,
    'destination account records the withheld transfer fee',
  )
  assert.equal(
    supply(v.mint),
    held - burn,
    'only the explicit burn reduces mint supply',
  )
  assert.equal(nextNumber(v.vault), 1n)
})

test('a close with tokens left needs the destination\'s own token account, not anyone else\'s', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 30, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const thief = (await generateKeyPairSigner()).address
  const thiefToken = (await generateKeyPairSigner()).address
  setTokens(thiefToken, v.mint, thief, 0n, TOKEN_2022_PROGRAM)
  const o = orderFor(v, { destination: dest, kind: KIND.close, amount: 0n })
  const none = await run(v, o)
  assert.equal(none.code, ERR.BadTokenAccounts)
  const stolen = await run(v, o, { destinationToken: thiefToken })
  assert.equal(stolen.code, ERR.BadTokenAccounts)
  assert.equal(tokens(thiefToken), 0n)
  assert.equal(nextNumber(v.vault), 0n)
})

test('a close of a vault holding exactly the burn needs no destination token account', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 31, 690n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const r = await run(v, orderFor(v, { destination: dest, kind: KIND.close, amount: 0n }))
  assert.ok(r.ok, r.logs)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length ?? 0, 0)
})

test('an order without a burn runs without any token accounts', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 32, 0n)
  const dest = (await generateKeyPairSigner()).address
  const r = await run(v, orderFor(v, { destination: dest, burn: 0n, burnMint: null }), { burnAccounts: null })
  assert.ok(r.ok, r.logs)
  assert.equal(balance(dest), SOL / 10n)
})


test('a no-burn close preserves the vault token account and the owner can recover it after recreating the vault', async () => {
  const v = await setup(TOKEN_2022_PROGRAM, 36, 6900n * UNIT)
  const dest = (await generateKeyPairSigner()).address
  const destToken = (await generateKeyPairSigner()).address

  setTokens(destToken, v.mint, dest, 0n, TOKEN_2022_PROGRAM)

  // Close without burning tokens.
  const closeWithoutBurn = encodeOrder({
    network: NETWORK.devnet,
    program,
    vault: v.vault,
    number: 0n,
    expires: now() + 600n,
    kind: KIND.close,
    destination: dest,
    amount: 0n,
    fee: 1_000_000n,
    burnMint: null,
    burn: 0n,
  })

  const first = await run(v, closeWithoutBurn, { burnAccounts: null })
  assert.ok(first.ok, first.logs)

  // The SOL vault is closed, but its token account remains.
  assert.equal(readVault(svm.getAccount(v.vault).data).state, 'closed')
  assert.equal(tokens(v.vaultToken), 6900n * UNIT)
  assert.ok(svm.getAccount(v.vaultToken), 'token account must remain')

  // Recreate the same vault using the same public keys.
  const { bump } = await vaultFor(program, v.ml.publicKey, wallet.publicKey)

  const remake = await send(
    payer,
    createVaultIxs({
      program,
      payer,
      vault: v.vault,
      bump,
      mldsaPublicKey: v.ml.publicKey,
      walletPublicKey: wallet.publicKey,
    }),
  )

  assert.ok(remake.ok, remake.logs)
  assert.equal(nextNumber(v.vault), 1n)

  // Close again, burn 690 tokens and return the remaining balance.
  const secondClose = orderFor(v, {
    number: 1n,
    destination: dest,
    kind: KIND.close,
    amount: 0n,
    burn: 690n * UNIT,
  })

  const second = await run(v, secondClose, {
    destinationToken: destToken,
  })

  assert.ok(second.ok, second.logs)

  assert.equal(tokens(destToken), 6210n * UNIT)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length ?? 0, 0)
  assert.equal(
    supply(v.mint),
    1_000_000_000n * UNIT - 690n * UNIT,
  )
  assert.equal(readVault(svm.getAccount(v.vault).data).state, 'closed')
})

test('app rules: fee 0.001 SOL + 0.1%, burn 69, first deposit 690, warn at 207', async () => {
  const V = await import('../sdk/index.mjs')
  assert.equal(V.appFee(1_000_000_000n), 2_000_000n)
  assert.equal(V.appFee(0n), 1_000_000n)
  assert.equal(V.appBurn(6), 69_000_000n)
  assert.deepEqual(V.appTokenLimits(6), { firstDeposit: 690_000_000n, topUpWarning: 207_000_000n })
})


test('Token-2022 Transfer Hook: close succeeds and invokes the Hook', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(37, held, 0)

  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const beforeSupply = supply(v.mint)

  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: v.transferHookAccounts,
  })

  assert.ok(result.ok, result.logs)

  assert.equal(tokens(v.destinationToken), 6210n * UNIT)
  assert.equal(supply(v.mint), beforeSupply - 690n * UNIT)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length ?? 0, 0)
  assert.equal(hookCounter(v.hookState), 1n)
  assert.equal(nextNumber(v.vault), 1n)
})

test('Token-2022 Transfer Hook: rejection rolls back burn and close', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(38, held, 1)

  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const beforeSupply = supply(v.mint)

  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: v.transferHookAccounts,
  })

  assert.equal(result.ok, false, result.logs)

  // The failed Hook CPI must roll back the preceding burn.
  assert.equal(tokens(v.vaultToken), held)
  assert.equal(tokens(v.destinationToken), 0n)
  assert.equal(supply(v.mint), beforeSupply)

  // The vault and order must remain unchanged.
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length, 175)
  assert.equal(nextNumber(v.vault), 0n)

  // The fixture rejects before incrementing its counter.
  assert.equal(hookCounter(v.hookState), 0n)
})


test('Token-2022 Transfer Hook: close with zero remainder skips Hook CPI', async () => {
  const held = 690n * UNIT
  const v = await setupTransferHookVault(39, held, 0)

  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const beforeSupply = supply(v.mint)

  // No destination token or Hook accounts are supplied.
  const result = await run(v, o)

  assert.ok(result.ok, result.logs)

  // Entire balance is burned.
  assert.equal(supply(v.mint), beforeSupply - held)

  // Vault token account is closed.
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length ?? 0, 0)

  // Transfer Hook must not execute.
  assert.equal(hookCounter(v.hookState), 0n)

  assert.equal(nextNumber(v.vault), 1n)
})


test('Token-2022 Transfer Hook: rejects an incorrect Hook program address atomically', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(40, held, 0)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const fakeProgram = (await generateKeyPairSigner()).address

  // Ensure the substituted account exists so execution reaches program validation.
  svm.setAccount({
    address: fakeProgram,
    lamports: lamports(2_039_280n),
    data: new Uint8Array(),
    programAddress: v.hookProgram,
    executable: false,
    space: 0n,
  })

  const accounts = v.transferHookAccounts.map((account, index) =>
    index === 1 ? { ...account, address: fakeProgram } : { ...account },
  )

  const beforeSupply = supply(v.mint)
  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: accounts,
  })

  assert.equal(result.ok, false, result.logs)
  assert.equal(result.code, ERR.BadTokenAccounts)
  assert.equal(tokens(v.vaultToken), held)
  assert.equal(tokens(v.destinationToken), 0n)
  assert.equal(supply(v.mint), beforeSupply)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length, 175)
  assert.equal(nextNumber(v.vault), 0n)
  assert.equal(hookCounter(v.hookState), 0n)
})

test('Token-2022 Transfer Hook: rejects an incorrect validation PDA atomically', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(41, held, 0)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const realValidation = svm.getAccount(v.validationState)
  assert.ok(realValidation, 'validation account missing')

  const fakeValidation = (await generateKeyPairSigner()).address

  // Correct owner and copied data, but deliberately incorrect PDA address.
  svm.setAccount({
    address: fakeValidation,
    lamports: lamports(2_039_280n),
    data: new Uint8Array(realValidation.data),
    programAddress: v.hookProgram,
    executable: false,
    space: BigInt(realValidation.data.length),
  })

  const accounts = v.transferHookAccounts.map((account, index) =>
    index === 2 ? { ...account, address: fakeValidation } : { ...account },
  )

  const beforeSupply = supply(v.mint)
  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: accounts,
  })

  assert.equal(result.ok, false, result.logs)
  assert.equal(result.code, ERR.BadTokenAccounts)
  assert.equal(tokens(v.vaultToken), held)
  assert.equal(tokens(v.destinationToken), 0n)
  assert.equal(supply(v.mint), beforeSupply)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length, 175)
  assert.equal(nextNumber(v.vault), 0n)
  assert.equal(hookCounter(v.hookState), 0n)
})

test('Token-2022 Transfer Hook: rejects a validation account with the wrong owner atomically', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(42, held, 0)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const realValidation = svm.getAccount(v.validationState)
  assert.ok(realValidation, 'validation account missing')

  const fakeOwner = (await generateKeyPairSigner()).address

  // Keep the expected PDA address but change its account owner.
  svm.setAccount({
    ...realValidation,
    programAddress: fakeOwner,
  })

  const beforeSupply = supply(v.mint)
  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: v.transferHookAccounts,
  })

  assert.equal(result.ok, false, result.logs)
  assert.equal(result.code, ERR.BadTokenAccounts)
  assert.equal(tokens(v.vaultToken), held)
  assert.equal(tokens(v.destinationToken), 0n)
  assert.equal(supply(v.mint), beforeSupply)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length, 175)
  assert.equal(nextNumber(v.vault), 0n)
  assert.equal(hookCounter(v.hookState), 0n)
})

test('Token-2022 Transfer Hook: rejects a non-executable Hook program atomically', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(44, held, 0)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const realHookProgram = svm.getAccount(v.hookProgram)
  assert.ok(realHookProgram, 'Hook program account missing')
  assert.equal(realHookProgram.executable, true)

  // Preserve the correct program address but remove executable status.
  svm.setAccount({
    ...realHookProgram,
    executable: false,
  })

  const modifiedHookProgram = svm.getAccount(v.hookProgram)
  assert.ok(modifiedHookProgram, 'modified Hook program account missing')
  assert.equal(modifiedHookProgram.executable, false)

  const beforeSupply = supply(v.mint)
  const result = await run(v, o, {
    destinationToken: v.destinationToken,
    transferHookAccounts: v.transferHookAccounts,
  })

  assert.equal(result.ok, false, result.logs)
  assert.equal(result.code, ERR.BadTokenAccounts)
  assert.equal(tokens(v.vaultToken), held)
  assert.equal(tokens(v.destinationToken), 0n)
  assert.equal(supply(v.mint), beforeSupply)
  assert.equal(svm.getAccount(v.vaultToken)?.data?.length, 175)
  assert.equal(nextNumber(v.vault), 0n)
  assert.equal(hookCounter(v.hookState), 0n)
})

test('SDK: rejects more than 12 Transfer Hook accounts', async () => {
  const held = 6900n * UNIT
  const v = await setupTransferHookVault(43, held, 0)
  const o = orderFor(v, {
    destination: v.destination,
    kind: KIND.close,
    amount: 0n,
  })

  const excessiveAccounts = Array.from({ length: 13 }, () => ({
    address: v.hookState,
    role: AccountRole.READONLY,
  }))

  assert.throws(
    () => executeIx({
      program,
      executor,
      vault: v.vault,
      destination: v.destination,
      order: o,
      signature: signOrder(o, v.ml.secretKey),
      burnAccounts: accountsOf(v),
      destinationToken: v.destinationToken,
      transferHookAccounts: excessiveAccounts,
    }),
    /transferHookAccounts must be an array of at most 12 accounts/,
  )
})
