// Is a deployed program immutable? A program on Solana's upgradeable loader can be replaced by whoever holds its
// upgrade authority, so "nobody can change it" only holds once that authority is revoked (set to none).
//   node sdk/immutable.mjs <program id> [rpc url]
import { pathToFileURL } from 'node:url'
import { getAddressDecoder } from '@solana/kit'

/** Program account layout: u32 = 2, then the ProgramData address. ProgramData: u32 = 3, u64 slot, Option<address>. */
export function programDataAddressOf(programAccount) {
  const v = new DataView(programAccount.buffer, programAccount.byteOffset, programAccount.byteLength)
  if (programAccount.length < 36 || v.getUint32(0, true) !== 2) throw new Error('not an upgradeable program account (maybe it is not deployed, or uses another loader)')
  return getAddressDecoder().decode(programAccount.slice(4, 36))
}
/** null when the upgrade authority is revoked, else the address that can still replace the program. */
export function upgradeAuthorityOf(programDataAccount) {
  const v = new DataView(programDataAccount.buffer, programDataAccount.byteOffset, programDataAccount.byteLength)
  if (programDataAccount.length < 45 || v.getUint32(0, true) !== 3) throw new Error('not a ProgramData account')
  return programDataAccount[12] === 0 ? null : getAddressDecoder().decode(programDataAccount.slice(13, 45))
}

async function rpc(url, method, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const j = await r.json()
  if (j.error) throw new Error(j.error.message)
  return j.result
}
const account = async (url, a) => {
  const res = await rpc(url, 'getAccountInfo', [a, { encoding: 'base64' }])
  if (!res.value) throw new Error(`${a} does not exist on this network`)
  return Uint8Array.from(Buffer.from(res.value.data[0], 'base64'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [program, url = 'https://api.mainnet-beta.solana.com'] = process.argv.slice(2)
  if (!program) { console.error('usage: node sdk/immutable.mjs <program id> [rpc url]'); process.exit(2) }
  const pd = programDataAddressOf(await account(url, program))
  const auth = upgradeAuthorityOf(await account(url, pd))
  if (auth === null) console.log(`OK: ${program} is immutable. Its upgrade authority is revoked, nobody can change it.`)
  else { console.log(`NOT IMMUTABLE: ${auth} can still replace ${program}.`); process.exit(1) }
}
