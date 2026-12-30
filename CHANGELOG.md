# Changelog

## 2026-12-31

- README: the second bounty vault, for TAO.

## 2026-12-29

- README: the `solana-verify verify-from-repo` command still pinned the earlier commit `cbceca03`; it now pins `a434a0c0`, the source of the program on mainnet. Program unchanged.

## 2026-12-28 (bounty open)

- README and ORDER.md now agree on the transaction size, measured from the tests: about 3,100 bytes for a SOL order, up to about 3,250 when the order burns tokens or moves a token (limit 4,096).
- AUDIT.md: the note on replacing the program now says the upgrade authority is revoked on mainnet, instead of that it must be revoked before the bounty opens.
- The upgrade authority of the mainnet program is revoked: the program is final, nobody can change it (`node sdk/immutable.mjs B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK`).
- The 10 SOL bounty is open on vault `481vf6LCjy6oDCijytGQ38pqGxH6wAWxkVtLAxUQ7y3C`, with the owner wallet's private key published in BOUNTY.md. Before opening, a vault with 1 SOL was withdrawn on mainnet with a valid wallet and ML-DSA-44 signature, and the same order sent again was refused (`WrongOrderNumber`).

## 2026-12-28 (no limit per order)

- Mainnet upgraded to this version as a verified build: commit `a434a0c0`, hash `0f4a569a...96af3bf`, verified at verify.osec.io; IDL and security.txt rewritten on chain. Earlier verified build (commit `cbceca03`, hash `9f7ea56e...d332d`) is replaced.
- Removed the 1 SOL limit per order from the program, SDK, tests, Lean model and docs. A send can take any amount the vault holds above its rent and a close takes everything. `TooBig` stays in the error list (same codes) and now only means that amount plus fee overflows 64 bits. The check that protects the vault is unchanged: no SOL moves without both signatures. 70 tests pass (two now check that a 2 SOL order and a close of a 3 SOL vault run), the Lean file compiles.

## 2026-12-28 (verified build)

- The mainnet program was upgraded to a verified build: Docker `solana-verify` build of commit `cbceca03`, 296,576 bytes, hash `9f7ea56e...d332d`. The on-chain hash matches the repo build and the verification is recorded on chain and at verify.osec.io. The source is the same as the first mainnet deploy; only the build differs (`cargo build-sbf` before, Docker now). The upgrade authority is not revoked yet.

## 2026-12-28 (mainnet)

- Deployed to Solana mainnet: `B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK` (296,416 bytes, sha256 `5efbb9a6...ead5e`, matches the local mainnet build). IDL and security.txt written as program metadata. The upgrade authority is not revoked yet.
- Internal mainnet test passed: the wallet key with a made-up ML-DSA-44 key refused, an order without the wallet check refused, a real send with the app fee, a burn of 69 tokens (supply went down by 69), a skipped or lowered burn refused, and close.

## 2026-12-28 (later)

- Name: the program shows as "Brainblox open relay v2" (security.txt, IDL, docs), matching the first program, "Brainblox open relay". The text the owner wallet signs still starts with "BloxVault v2 order " and the order's domain is still `bloxvault-v2`: those are part of the signed format and did not change. The repo keeps its name.

- Token burn, as in Vault v1: an order can name a token (Token or Token-2022) and an amount to burn from the vault's token account. The mint and amount are in the signed order (182 bytes now, were 142), so an executor cannot skip, lower or change the burn. A close burns first, sends the rest of the token to the destination and closes the vault's token account. New errors `BadTokenAccounts` and `NotEnoughTokens`. The program is 296,416 bytes.
- SDK: `encodeOrder` takes `burnMint` and `burn`, `executeIx` and `executeIxs` take `burnAccounts` and `destinationToken`.
- SDK app helpers `appFee`, `appBurn`, `appTokenLimits`: fee 0.001 SOL + 0.1%, burn 69, first deposit 690, top-up warning at 207. These are app rules; the program only checks what the signed order says. The mint is never in this repo, the app passes it in.
- `proofs/Execute.lean` now models the burn too: it happens exactly as signed, only with both signatures, and an order that wants to burn more than the vault holds does nothing at all. `tools/make-metadata.mjs` writes the 182-byte order with the burn fields and the optional token accounts into the IDL.
- 12 more tests (70 in all), `tests/burn.test.mjs`: both token programs, a skipped or changed burn, the wallet key alone, another mint or account, too few tokens, close with the rest of the token, and a close that needs the destination's own token account.

## 2026-12-28

- `tools/make-metadata.mjs`: writes the explorer metadata, an IDL (`idl.json`: the three instructions and the order fields in plain words) and a `security.json` (name, logo, description, contacts, policy, source), to publish on chain with the Program Metadata program.
- `DEPLOY.md`: devnet and mainnet deploy, verified build with `solana-verify`, explorer metadata, and the order to make the program final.

## 2026-12-27 (late)

- 6 more tests (57 in all), `tests/nomldsa.test.mjs`: an attacker who holds a fully signed order and the public wallet key tries to redirect it (another destination in the order, another destination account, higher amount or fee, later number): all refused, and the order as signed pays exactly its destination and amount; the holder of the public wallet key tries nine kinds of wrong ML-DSA-44 signature, 160 random instruction and account combinations, and an unlocked and a closed vault; the vault never loses a lamport. A signature made by an independent ML-DSA-44 implementation (`dilithium-py`, helper in `tests/crosscheck`) is accepted on chain. One order uses 276,354 compute units of 1,400,000.
- `sdk/immutable.mjs`: reads a deployed program's upgrade authority from the chain and fails while it is not revoked.

## 2026-12-27 (night)

- 18 more tests (51 in all). An attacking program (`tests/attacker`) calls Execute from inside another program and tries to take lamports, rewrite data, transfer through the System program and take the vault over: all refused. A run of 1,500 random changes to a valid transaction: the vault never loses more than the one signed order.
- `proofs/Execute.lean`: the rules of Execute as a Lean 4 model, with proofs that SOL leaves only with both signatures, that an order moves exactly its amount and fee, and that an order can not run twice. Not a proof of the Rust code.
- Tests now build from a fresh clone of the repo (paths are relative).

## 2026-12-27 (later)

- Internal review before devnet, written up in AUDIT.md. 8 more tests (33 in all): a wallet check claiming two signatures, a signature taken from another instruction, unknown kinds and a wrong domain, a send that would dip below the rent, SOL sent to a vault address before it exists, close and remake and replay in one transaction, a close above the limit, and a fuzz run of 40 random changes to a signed order each signed again with the public wallet key. All refused.
- The order counter now uses `checked_add`.

## 2026-12-27

- First version of Brainblox open relay v2: a vault that needs two signatures for every order, the owner wallet's (Ed25519, checked
  by Solana's Ed25519 program in the instruction before) and an ML-DSA-44 key's (checked by the program). Send SOL and
  close, at most 1 SOL per order. The vault address comes from both keys.
- SDK (`sdk/index.mjs`): keys, vault address, orders, both signatures, the Ed25519 check instruction and Execute.
- 25 tests against the real program in LiteSVM, including every attempt with the wallet key alone: another ML-DSA-44
  key, a garbage signature, an old signature on a new order, an order changed and signed again by the wallet. All
  refused.
- BOUNTY.md: the plan (local and devnet, then 0.01 SOL vaults on mainnet, then 10 SOL for 30 days with the upgrade
  authority revoked). Not open yet.
