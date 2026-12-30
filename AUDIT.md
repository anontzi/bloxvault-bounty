# Internal review

This is our own line-by-line review of `program/src/lib.rs` before the devnet deploy. It is **not** a third-party
audit. Every point below has a test in `tests/vault.test.mjs` that runs against the built program in LiteSVM
(70 tests, all passing).

## What we checked

| Area | What could go wrong | What the program does | Test |
|---|---|---|---|
| Wallet key alone | Someone with the public wallet key signs any order | ML-DSA-44 signature required on the exact 182 bytes | wallet-only, garbage, old signature, changed order, fuzz (40 changes) |
| ML-DSA-44 alone | An order with no wallet signature | Ed25519 check required in the instruction right before | no wallet check, another wallet, wallet signature over another order |
| Ed25519 check shape | Key, text or signature borrowed from another instruction; two signatures; check placed after Execute; one check for two Executes | Exactly one signature, all three offsets point into the Ed25519 instruction itself (`0xFFFF`), and it must be the instruction just before | 5 tests |
| Instructions sysvar | A fake account passed instead | `Instructions::try_from` checks the sysvar address | fake sysvar |
| Replay | Same order twice, or after close and remake in one transaction | Order number must equal the vault's next number; close keeps the number in a 16-byte record and a remade vault carries it on | replay, close-remake-replay in one transaction |
| Redirect | Executor swaps destination, program, vault or network | All are in the signed order and compared with the accounts | 5 tests |
| Token burn | An executor skips, lowers or changes the burn; another mint or token account; a close sends tokens to a stranger | Mint and amount are in the signed order; the token account must be the vault's own for that mint; a close sends the rest only to the destination's own token account; a failed burn fails the whole order | `tests/burn.test.mjs`: both token programs, skipped or changed burn, wallet key alone, wrong mint or account, too few tokens, close variants |
| Amounts | More than the vault holds, amount plus fee overflowing 64 bits, a send that eats the rent | A send must leave the rent; overflow is refused (`TooBig`); there is no cap per order | 4 tests |
| Vault making | Locking other keys at an address; locking twice; SOL sent to the address before | Address is the PDA of both keys' hash; state byte; existing lamports are kept | 4 tests |
| Resize | Old bytes showing after close and remake | `resize` zero-fills new bytes (pinocchio 0.9) | close-remake tests |
| Any way without the ML-DSA-44 key | Holder of the (public) wallet key tries every other way to move SOL | Every path that moves SOL runs the ML-DSA-44 check first; other instructions only add SOL | 9 kinds of wrong signature (zeros, 0xFF, random, another key's valid signature, one byte off, wrong context, ...), 160 random instruction and account combinations, an unlocked and a closed vault |
| Second ML-DSA-44 implementation | The verifier on chain and our signer agree only because they share a bug | A signature made by an independent implementation (`dilithium-py`) is accepted; one made with a context string is refused | `tests/nomldsa.test.mjs` |
| Compute units | An order that is too heavy for one transaction | One order uses 276,354 of 1,400,000 units | `tests/nomldsa.test.mjs` |
| Counter overflow | Order number wrapping at u64::MAX | `checked_add` | code review |

## Notes

- **Calls from other programs (CPI).** If Execute is reached through another program, the instructions sysvar points at
  the top-level instruction, and the Ed25519 check must sit right before that one. It still has to be the owner
  wallet's signature over this exact order, and the ML-DSA-44 signature is still checked, so this does not open a way
  in. This is tested with a separate attacking program (`tests/attacker`): it calls Execute with the wallet key only,
  with no wallet check, twice in one instruction, and with a real order (which runs once, as signed). It also tries to
  take lamports from the vault, rewrite the vault's data, ask the System program to transfer from the vault and to
  take it over. Solana refuses all four (`ExternalAccountLamportSpend`, `ExternalAccountDataModified`, and the System
  program's own checks): only the program that owns an account can change it.
- **Random mutations.** 1,500 random changes to a valid transaction (flipped bytes, dropped, repeated or swapped
  instructions, swapped or replaced accounts). In none of them did the vault lose more than the one signed order, no
  more than one order ran, and a refused transaction never moved a lamport.
- **Rules model in Lean.** `proofs/Execute.lean` models the rules of Execute and proves: SOL leaves only with both
  signatures and the expected order number; an order moves exactly its amount and fee, and the vault
  keeps its rent; the same order can not run twice; a token burn happens exactly as signed (tokens down and burned total up by that amount) or the whole order does nothing. It checks the rules, not the Rust code or the signature maths.
- **Non-canonical bumps.** The same two keys can make a second vault at another bump. It is a separate account; an
  order names one vault address, so it can not run on the other.
- **Replacing the program.** Whoever holds a program's upgrade authority can swap its code, which would void every
  rule above. On mainnet it is revoked, so the program can never change; `node sdk/immutable.mjs <program id>` reads it from
  the chain and exits with an error while someone can still replace the program.
- **The `solana-ml-dsa` crate.** The program pins `ffbadd4` (0.2.0). Cantina has since reviewed that version and the
  remediations are open, not merged ([blueshift-gg/solana-ml-dsa#9](https://github.com/blueshift-gg/solana-ml-dsa/pull/9)).
  One of them matters to a program like this one: 0.2.0 does not check a prepared key against the compact key it came
  from, so a prepared key that is zeroed, filled, or only partly written verifies signatures it should refuse. That PR
  puts the duty on the consumer: "Programs remain responsible for binding keys to accounts and protecting prepared
  storage." This program does both, and neither relies on the crate. `lock_vault` is the only writer of the prepared
  region: it takes the 1,312-byte compact key from the instruction, derives the vault address from
  `sha256(ML-DSA-44 key || wallet key)`, and calls `prepare_into` itself, writing all 20 polynomials in one
  instruction. `grow_vault` only creates and resizes the account; it writes no key material, and no instruction takes
  prepared bytes from the caller. So a vault is either unlocked, with the state byte 0 and Execute refusing, or locked
  with a prepared key the program wrote from a key the address commits to. The partly written state the finding needs
  can not be reached, and after a close and remake `resize` zero-fills before `lock_vault` writes again. The rest of
  the PR does not reach the deployed program either: the arithmetic changes are `wrapping_*` forms, which compile to
  the same code in a release build (this program sets no `overflow-checks`, and the SBF build fails when they are on,
  [#10](https://github.com/blueshift-gg/solana-ml-dsa/issues/10)), and the TurboSHAKE fix is in the npm package, while
  the program verifies with Rust SHAKE (`VerifyingKey::<false>`). With the upgrade authority revoked the program can
  never take a fixed crate, so this note records why it does not need one.
- **Not covered here:** Solana itself (Ed25519 transactions, BLS consensus), the `solana-ml-dsa` crate's own
  correctness beyond the note above, and key handling on the owner's side.
