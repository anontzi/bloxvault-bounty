# Changelog

## 2026-12-27 (later)

- Internal review before devnet, written up in AUDIT.md. 8 more tests (33 in all): a wallet check claiming two signatures, a signature taken from another instruction, unknown kinds and a wrong domain, a send that would dip below the rent, SOL sent to a vault address before it exists, close and remake and replay in one transaction, a close above the limit, and a fuzz run of 40 random changes to a signed order each signed again with the public wallet key. All refused.
- The order counter now uses `checked_add`.

## 2026-12-27

- First version of BloxVault v2: a vault that needs two signatures for every order, the owner wallet's (Ed25519, checked
  by Solana's Ed25519 program in the instruction before) and an ML-DSA-44 key's (checked by the program). Send SOL and
  close, at most 1 SOL per order. The vault address comes from both keys.
- SDK (`sdk/index.mjs`): keys, vault address, orders, both signatures, the Ed25519 check instruction and Execute.
- 25 tests against the real program in LiteSVM, including every attempt with the wallet key alone: another ML-DSA-44
  key, a garbage signature, an old signature on a new order, an order changed and signed again by the wallet. All
  refused.
- BOUNTY.md: the plan (local and devnet, then 0.01 SOL vaults on mainnet, then 10 SOL for 30 days with the upgrade
  authority revoked). Not open yet.
