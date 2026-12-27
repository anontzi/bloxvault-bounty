// Writes the explorer metadata for Brainblox open relay v2: a Codama IDL (idl.json) and a security.txt (security.json).
// Both are published on chain with the Program Metadata program, see DEPLOY.md.
//   node tools/make-metadata.mjs <program id> <devnet|mainnet> [output folder, default: program]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

const [id = '', network = 'devnet', out = 'program'] = process.argv.slice(2)
if (!id || !['devnet', 'mainnet'].includes(network)) {
  console.error('usage: node tools/make-metadata.mjs <program id> <devnet|mainnet> [output folder]')
  process.exit(1)
}
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version

const u8 = { kind: 'numberTypeNode', format: 'u8', endian: 'le' }
const u64 = { kind: 'numberTypeNode', format: 'u64', endian: 'le' }
const i64 = { kind: 'numberTypeNode', format: 'i64', endian: 'le' }
const key = { kind: 'publicKeyTypeNode' }
const bytes = n => ({ kind: 'fixedSizeTypeNode', size: n, type: { kind: 'bytesTypeNode' } })
const text = n => ({ kind: 'fixedSizeTypeNode', size: n, type: { kind: 'stringTypeNode', encoding: 'utf8' } })
const arg = (name, type, label, skip) => ({ kind: 'instructionArgumentNode', name, type, display: { kind: 'structFieldDisplayNode', label, ...(skip ? { skip: 'always' } : {}) } })
const disc = n => ({
  kind: 'instructionArgumentNode', name: 'discriminator', defaultValueStrategy: 'omitted', type: u8,
  defaultValue: { kind: 'numberValueNode', number: n }, display: { kind: 'structFieldDisplayNode', skip: 'always' },
})
const acct = (name, w, s, label, docs) => ({
  kind: 'instructionAccountNode', name, isWritable: w, isSigner: s, isOptional: false, docs: [docs],
  display: { kind: 'instructionAccountDisplayNode', label },
})
const ix = (name, n, docs, accounts, args, intent, interpolatedIntent) => ({
  kind: 'instructionNode', name, docs: [docs], optionalAccountStrategy: 'programId', accounts,
  arguments: [disc(n), ...args], discriminators: [{ kind: 'fieldDiscriminatorNode', name: 'discriminator', offset: 0 }],
  display: { kind: 'instructionDisplayNode', intent, interpolatedIntent },
})

const payer = acct('payer', true, true, 'Payer', 'Pays for the account; anyone can.')
const vault = acct('vault', true, false, 'Vault', 'The vault: PDA ["vault2", sha256(ML-DSA-44 public key | owner wallet public key)].')

// Byte layout of the 182-byte order, as the program reads it (see ORDER.md): domain 0..12, network 12, program 13..45,
// vault 45..77, number 77..85, expires 85..93, kind 93, destination 94..126, amount 126..134, fee 134..142,
// burn mint 142..174 (all zeros if no burn), burn amount 174..182.
const idl = {
  kind: 'rootNode', standard: 'codama', version: '1.9.2',
  program: {
    kind: 'programNode', name: 'brainbloxOpenrelayV2', publicKey: id, version,
    docs: ['Brainblox open relay v2: a vault that needs two signatures for every order, the owner wallet (Ed25519) and an ML-DSA-44 key (FIPS 204). Any relayer brings a signed order on chain and earns the fee written in it; this program checks both signatures before any SOL moves. There is no limit per order, on purpose: the signatures are the only protection, which is what the bounty tests.'],
    instructions: [
      ix('growVault', 0, 'Makes or grows the vault account by up to 10,240 bytes. Three in one transaction make a vault.',
        [payer, vault, acct('systemProgram', false, false, 'System program', 'System program.')],
        [arg('bump', u8, 'Bump', true), arg('publicKeyHash', bytes(32), 'sha256 of the two public keys', true)],
        'Make vault', 'Make room for vault ${accounts.vault}'),
      ix('lockVault', 1, 'Locks the ML-DSA-44 public key and the owner wallet into the vault, once. Only the two keys whose sha256 made the address fit.',
        [payer, { ...vault, isWritable: true }],
        [arg('bump', u8, 'Bump', true), arg('mldsaPublicKey', bytes(1312), 'ML-DSA-44 public key', true), arg('walletPublicKey', key, 'Owner wallet')],
        'Lock keys in vault', 'Lock the owner wallet ${data.walletPublicKey} and a post-quantum ML-DSA-44 key into vault ${accounts.vault}'),
      ix('execute', 2, 'Carries out an order signed with both keys: send SOL (kind 1) or close the vault (kind 2), burning the signed amount of a token first if the order says so. The instruction right before it must be the Ed25519 program checking the owner wallet\'s signature of the order. No limit per order: the two signatures are the only protection.',
        [acct('relayer', true, true, 'Relayer', 'Brings the order on chain, pays the Solana fee and gets the order\'s fee.'), vault,
         acct('destination', true, false, 'Destination', 'Where the SOL goes; it must be the destination written in the order.'),
         acct('instructionsSysvar', false, false, 'Instructions sysvar', 'Lets the program see the Ed25519 check just before this instruction.'),
         { ...acct('vaultToken', true, false, 'Vault token account', 'Only when the order burns: the vault\'s token account for the burn token.'), isOptional: true },
         { ...acct('burnMint', true, false, 'Burn mint', 'Only when the order burns: the token mint named in the order.'), isOptional: true },
         { ...acct('tokenProgram', false, false, 'Token program', 'Only when the order burns: the Token or Token-2022 program.'), isOptional: true },
         { ...acct('destinationToken', true, false, 'Destination token account', 'Only for a close that leaves tokens: the destination\'s own token account for the burn token.'), isOptional: true }],
        [
          arg('domain', text(12), 'Domain', true), arg('network', u8, 'Network (1 devnet, 2 mainnet)'),
          arg('program', key, 'Program', true), arg('orderVault', key, 'Vault in the order', true), arg('number', u64, 'Order number'),
          arg('expires', i64, 'Expires (unix seconds)'), arg('kind', u8, 'Kind (1 send SOL, 2 close vault)'), arg('orderDestination', key, 'Destination in the order'),
          arg('amount', u64, 'Amount (lamports)'), arg('fee', u64, 'Relayer fee (lamports)'),
          arg('burnMint', key, 'Token to burn (all zeros for no burn)', true), arg('burn', u64, 'Tokens to burn'),
          arg('signature', bytes(2420), 'ML-DSA-44 signature', true),
        ],
        'Run two-signature order', 'Order ${data.number} from vault ${accounts.vault} to ${data.orderDestination}, signed with the owner wallet and ML-DSA-44 and checked on chain'),
    ],
  },
}

const security = {
  name: 'Brainblox open relay v2',
  logo: 'https://brainblox.world/icon-512.png',
  description: 'A Solana vault that needs two signatures for every order: the owner wallet (Ed25519) and a post-quantum ML-DSA-44 key (FIPS 204). Any relayer can bring a signed order on chain and earns its fee; this program checks both signatures before any SOL moves. There is no limit per order, on purpose: the signatures are the only protection, which is what the bounty tests.',
  notification: network === 'mainnet' ? 'Not audited. For the bounty, the program has no limit per order: one order with both signatures can move everything a vault holds. Keep only what you can afford to lose in a vault.' : 'Test network. Devnet can be reset.',
  sdk: 'https://github.com/anontzi/bloxvault-bounty/tree/main/sdk',
  project_url: 'https://brainblox.world/',
  contacts: ['link:https://github.com/anontzi/bloxvault-bounty/issues', 'twitter:@brainbloxsol'],
  policy: 'https://github.com/anontzi/bloxvault-bounty/blob/main/SECURITY.md',
  preferred_languages: ['en'],
  source_code: 'https://github.com/anontzi/bloxvault-bounty/tree/main/program',
  source_release: `v${version}`,
  auditors: ['None'],
}

mkdirSync(out, { recursive: true })
writeFileSync(`${out}/idl.json`, JSON.stringify(idl, null, 2) + '\n')
writeFileSync(`${out}/security.json`, JSON.stringify(security, null, 2) + '\n')
console.log(`${out}/idl.json and ${out}/security.json written for ${id} (${network})`)
