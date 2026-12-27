# Internal review

This is our own line-by-line review of `program/src/lib.rs` before the devnet deploy. It is **not** a third-party
audit. Every point below has a test in `tests/vault.test.mjs` that runs against the built program in LiteSVM
(33 tests, all passing).

## What we checked

| Area | What could go wrong | What the program does | Test |
|---|---|---|---|
| Wallet key alone | Someone with the public wallet key signs any order | ML-DSA-44 signature required on the exact 142 bytes | wallet-only, garbage, old signature, changed order, fuzz (40 changes) |
| ML-DSA-44 alone | An order with no wallet signature | Ed25519 check required in the instruction right before | no wallet check, another wallet, wallet signature over another order |
| Ed25519 check shape | Key, text or signature borrowed from another instruction; two signatures; check placed after Execute; one check for two Executes | Exactly one signature, all three offsets point into the Ed25519 instruction itself (`0xFFFF`), and it must be the instruction just before | 5 tests |
| Instructions sysvar | A fake account passed instead | `Instructions::try_from` checks the sysvar address | fake sysvar |
| Replay | Same order twice, or after close and remake in one transaction | Order number must equal the vault's next number; close keeps the number in a 16-byte record and a remade vault carries it on | replay, close-remake-replay in one transaction |
| Redirect | Executor swaps destination, program, vault or network | All are in the signed order and compared with the accounts | 5 tests |
| Amounts | More than 1 SOL per order, more than the vault holds, a close that takes everything | Limits on send and close; a send keeps the rent; a close is capped at 1 SOL plus rent | 4 tests |
| Vault making | Locking other keys at an address; locking twice; SOL sent to the address before | Address is the PDA of both keys' hash; state byte; existing lamports are kept | 4 tests |
| Resize | Old bytes showing after close and remake | `resize` zero-fills new bytes (pinocchio 0.9) | close-remake tests |
| Counter overflow | Order number wrapping at u64::MAX | `checked_add` | code review |

## Notes

- **Calls from other programs (CPI).** If Execute is reached through another program, the instructions sysvar points at
  the top-level instruction, and the Ed25519 check must sit right before that one. It still has to be the owner
  wallet's signature over this exact order, and the ML-DSA-44 signature is still checked, so this does not open a way
  in. We did not write a separate attacking program to test it.
- **Non-canonical bumps.** The same two keys can make a second vault at another bump. It is a separate account; an
  order names one vault address, so it can not run on the other.
- **Not covered here:** Solana itself (Ed25519 transactions, BLS consensus), the `solana-ml-dsa` crate's own
  correctness, and key handling on the owner's side.
