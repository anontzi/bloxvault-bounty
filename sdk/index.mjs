// BloxVault v2 SDK: keys, vault address, orders, both signatures and the instructions that run them.
// Every order needs two signatures: the owner wallet (Ed25519) signs a short text with the order's hash, and the
// ML-DSA-44 key signs the order itself. Layout of the order in ORDER.md.
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { getAddressEncoder, getAddressDecoder, getProgramDerivedAddress, AccountRole, address } from '@solana/kit'

export const DOMAIN = new TextEncoder().encode('bloxvault-v2')
export const ORDER_LEN = 142
export const NETWORK = { devnet: 1, mainnet: 2 }
export const KIND = { send: 1, close: 2 }
export const PUBLIC_KEY_LEN = 1312
export const SIGNATURE_LEN = 2420
/** Vault data: the prepared ML-DSA-44 key (20,544 bytes), owner wallet, key hash and a 16-byte header. */
export const VAULT_LEN = 20624
export const CLOSED_LEN = 16
export const MAX_PER_ORDER = 1_000_000_000n
export const WALLET_PREFIX = 'BloxVault v2 order '
export const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
export const ED25519_PROGRAM = address('Ed25519SigVerify111111111111111111111111111')
export const INSTRUCTIONS_SYSVAR = address('Sysvar1nstructions1111111111111111111111111')
/** The program's error codes, by number. */
export const ERRORS = ['', 'BadInstruction', 'BadAccounts', 'WrongVaultAddress', 'VaultExists', 'NotAVault', 'WrongDomain', 'WrongNetwork',
  'WrongProgram', 'WrongVault', 'UnknownKind', 'WrongDestination', 'WrongOrderNumber', 'Expired', 'NoWalletSignature', 'BadSignature',
  'NotEnoughFunds', 'BadOrder', 'TooBig']

const enc = getAddressEncoder()
const dec = getAddressDecoder()
const GROW_STEP = 10240

/** A new ML-DSA-44 key pair (from a 32-byte seed, or random). */
export const newKey = seed => ml_dsa44.keygen(seed)
/** An owner wallet from a 32-byte secret (Ed25519); `address` is its Solana address. */
export function walletFromSecret(secret) {
  const publicKey = ed25519.getPublicKey(secret)
  return { secret, publicKey, address: dec.decode(publicKey) }
}
export const newWallet = () => walletFromSecret(ed25519.utils.randomSecretKey())

/** The two keys a vault is made from, as the program hashes them: ML-DSA-44 public key | wallet public key. */
export function keyHash(mldsaPublicKey, walletPublicKey) {
  if (mldsaPublicKey.length !== PUBLIC_KEY_LEN || walletPublicKey.length !== 32) throw new Error('bad key length')
  const k = new Uint8Array(PUBLIC_KEY_LEN + 32)
  k.set(mldsaPublicKey, 0)
  k.set(walletPublicKey, PUBLIC_KEY_LEN)
  return { keys: k, hash: sha256(k) }
}

/** The vault for two keys: the PDA ["vault2", sha256(ML-DSA-44 public key | wallet public key)]. */
export async function vaultFor(program, mldsaPublicKey, walletPublicKey) {
  const { hash } = keyHash(mldsaPublicKey, walletPublicKey)
  const [vault, bump] = await getProgramDerivedAddress({ programAddress: program, seeds: ['vault2', hash] })
  return { vault, bump }
}

/** The 142 bytes that get signed. Amounts in lamports (bigint), expires in unix seconds. */
export function encodeOrder({ network, program, vault, number, expires, kind = KIND.send, destination, amount = 0n, fee }) {
  const o = new Uint8Array(ORDER_LEN)
  const v = new DataView(o.buffer)
  o.set(DOMAIN, 0)
  o[12] = network
  o.set(enc.encode(program), 13)
  o.set(enc.encode(vault), 45)
  v.setBigUint64(77, BigInt(number), true)
  v.setBigInt64(85, BigInt(expires), true)
  o[93] = kind
  o.set(enc.encode(destination), 94)
  v.setBigUint64(126, BigInt(amount), true)
  v.setBigUint64(134, BigInt(fee), true)
  return o
}

export function decodeOrder(o) {
  if (o.length !== ORDER_LEN) throw new Error('an order is 142 bytes')
  const v = new DataView(o.buffer, o.byteOffset, o.length)
  if (new TextDecoder().decode(o.subarray(0, 12)) !== 'bloxvault-v2') throw new Error('not a BloxVault v2 order')
  return {
    network: o[12], program: dec.decode(o.subarray(13, 45)), vault: dec.decode(o.subarray(45, 77)),
    number: v.getBigUint64(77, true), expires: v.getBigInt64(85, true), kind: o[93], destination: dec.decode(o.subarray(94, 126)),
    amount: v.getBigUint64(126, true), fee: v.getBigUint64(134, true),
  }
}

/** The text the owner wallet signs (its "sign message"): "BloxVault v2 order " + sha256(order) in lowercase hex, 83 bytes. */
export const walletMessage = order => new TextEncoder().encode(WALLET_PREFIX + bytesToHex(sha256(order)))
/** Signature 1: the owner wallet over the wallet message (a wallet app gives the same with signMessage). */
export const signWallet = (order, walletSecret) => ed25519.sign(walletMessage(order), walletSecret)
/** Signature 2: the ML-DSA-44 key over the order itself. */
export const signOrder = (order, mldsaSecret) => ml_dsa44.sign(order, mldsaSecret)

/** Solana's Ed25519 program instruction that checks the wallet signature, all in its own data. */
export function ed25519Ix({ walletPublicKey, walletSignature, message }) {
  const KEY = 16, SIG = KEY + 32, MSG = SIG + 64
  const d = new Uint8Array(MSG + message.length)
  const v = new DataView(d.buffer)
  d[0] = 1
  d[1] = 0
  const offs = [SIG, 0xffff, KEY, 0xffff, MSG, message.length, 0xffff]
  offs.forEach((x, i) => v.setUint16(2 + 2 * i, x, true))
  d.set(walletPublicKey, KEY)
  d.set(walletSignature, SIG)
  d.set(message, MSG)
  return { programAddress: ED25519_PROGRAM, accounts: [], data: d }
}

/**
 * The instructions that make a vault and lock both keys, for one transaction (send it as a v1 transaction).
 * Three GrowVault steps (a program grows an account by 10,240 bytes per instruction), then LockVault.
 * Anyone can pay for it; only the two keys whose hash made the address can be locked in.
 */
export function createVaultIxs({ program, payer, bump, vault, mldsaPublicKey, walletPublicKey }) {
  const { keys, hash } = keyHash(mldsaPublicKey, walletPublicKey)
  const accounts = [
    { address: payer.address, role: AccountRole.WRITABLE_SIGNER, signer: payer },
    { address: vault, role: AccountRole.WRITABLE },
    { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
  ]
  const grow = new Uint8Array(2 + 32)
  grow[0] = 0
  grow[1] = bump
  grow.set(hash, 2)
  const lock = new Uint8Array(2 + keys.length)
  lock[0] = 1
  lock[1] = bump
  lock.set(keys, 2)
  const steps = Math.ceil(VAULT_LEN / GROW_STEP)
  return [
    ...Array.from({ length: steps }, () => ({ programAddress: program, accounts, data: grow })),
    { programAddress: program, accounts: accounts.slice(0, 2), data: lock },
  ]
}

/** The Execute instruction alone: data 2 | order | ML-DSA-44 signature. */
export function executeIx({ program, executor, vault, destination, order, signature }) {
  if (order.length !== ORDER_LEN || signature.length !== SIGNATURE_LEN) throw new Error('bad order or signature length')
  const data = new Uint8Array(1 + ORDER_LEN + SIGNATURE_LEN)
  data[0] = 2
  data.set(order, 1)
  data.set(signature, 1 + ORDER_LEN)
  return {
    programAddress: program,
    accounts: [
      { address: executor.address, role: AccountRole.WRITABLE_SIGNER, signer: executor },
      { address: vault, role: AccountRole.WRITABLE },
      { address: destination, role: AccountRole.WRITABLE },
      { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    ],
    data,
  }
}

/** Both instructions an order needs, in order: the wallet signature check, then Execute. */
export function executeIxs({ program, executor, order, mldsaSignature, walletPublicKey, walletSignature }) {
  const o = decodeOrder(order)
  return [
    ed25519Ix({ walletPublicKey, walletSignature, message: walletMessage(order) }),
    executeIx({ program, executor, vault: o.vault, destination: o.destination, order, signature: mldsaSignature }),
  ]
}

/** What a vault account holds: its state, owner wallet and next order number (or the closed record's). */
export function readVault(data) {
  if (!data) return { state: 'none' }
  const v = new DataView(data.buffer, data.byteOffset, data.length)
  if (data.length === CLOSED_LEN && data[0] === 2) return { state: 'closed', next: v.getBigUint64(8, true) }
  if (data.length !== VAULT_LEN) return { state: 'growing' }
  const P = VAULT_LEN - 80
  if (data[P + 64] !== 1) return { state: 'growing' }
  return { state: 'open', owner: dec.decode(data.subarray(P, P + 32)), next: v.getBigUint64(P + 72, true) }
}
