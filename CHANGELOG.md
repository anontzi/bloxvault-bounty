# Changelog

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
