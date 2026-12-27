# Brainblox open relay v2 bounty

A Solana vault that needs two signatures for every order: your wallet's and a post-quantum ML-DSA-44 key's.
For the bounty we will publish the wallet's private key and let anyone try to move the funds without the second one.

**Status:** program, SDK and 70 tests done (including an attacking program and a random-mutation run), rules modelled in Lean ([proofs](proofs/Execute.lean)), reviewed internally ([AUDIT.md](AUDIT.md)); live on Solana mainnet (small internal tests passed, upgrade authority not revoked yet). The bounty is [not open yet](BOUNTY.md).
Not audited.

## Program address

Solana mainnet: [`B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK`](https://explorer.solana.com/address/B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK)

- Verified build: built in Docker with `solana-verify` (Solana 4.2.0, `--arch v3`, `--features mainnet`) from commit `cbceca03330df80309d667e6c10f6d3a789695c4`, 296,576 bytes, hash `9f7ea56edf3c9af2e01128839bfa362cbb1def66b9496a799fa532a8470d332d`. The on-chain hash matches; check it at [verify.osec.io](https://verify.osec.io/status/B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK) or build it yourself: `solana-verify verify-from-repo --program-id B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK https://github.com/anontzi/bloxvault-bounty --commit-hash cbceca03330df80309d667e6c10f6d3a789695c4 --library-name bloxvault_v2 --mount-path program --base-image solanafoundation/solana-verifiable-build:4.2.0 --arch v3 -- --features mainnet`.
- The IDL and security.txt are written on chain as program metadata.
- The upgrade authority is still set. It is revoked before the bounty opens; check it with `node sdk/immutable.mjs <program id>`.

## How it works

You own two keys: an ordinary Solana wallet (Ed25519) and an ML-DSA-44 key (FIPS 204). Your vault's address is made
from both, so they can never change.

To send SOL, you sign an order twice:

1. your **wallet** signs a short text with the order's hash (the "sign message" every wallet has), and
2. your **ML-DSA-44 key** signs the order itself.

Anyone can then bring the order on chain and pay the transaction fee. The open relay does this, and earns the fee
written in the order. The program checks both signatures before a lamport moves. With only one of them, nothing
moves: not with a leaked wallet key, and not with the ML-DSA-44 key alone.

| | |
|---|---|
| Order | 182 bytes ([ORDER.md](ORDER.md)) |
| Signatures | Ed25519 (64 bytes, via Solana's Ed25519 program) + ML-DSA-44 (2,420 bytes, in the program) |
| Transaction | about 3,040 bytes, a v1 transaction |
| Compute | about 276,000 units per order |
| Vault account | 20,624 bytes, rent about 0.053 SOL, back to you when you close |
| Orders | send SOL, close; at most 1 SOL per order |

## Repo

- `program/` the on-chain program (Rust, pinocchio, `solana-ml-dsa`)
- `sdk/index.mjs` keys, vault address, orders, both signatures, instructions
- `tests/vault.test.mjs` the orders that must run, and every attempt to cheat, against the real program in LiteSVM
- [BOUNTY.md](BOUNTY.md) the bounty plan and rules
- [ORDER.md](ORDER.md) the order format and checks
- [SECURITY.md](SECURITY.md) what is and is not covered
- [AUDIT.md](AUDIT.md) our own review before devnet, with the test for each point

## Build and test

```sh
npm install
npm run build          # needs the Solana platform tools (cargo build-sbf)
npm test
```

`npm run build:attacker` builds the attacking program the tests need (`npm run build` first, then this, then `npm test`).
`npm run build:mainnet` builds for mainnet (network byte 2).

Deploying, the explorer metadata (`tools/make-metadata.mjs`) and the verified build are in [DEPLOY.md](DEPLOY.md).

## v1

BloxVault v1, with one ML-DSA-44 key per vault, is live on Solana mainnet and can no longer be upgraded:
[anontzi/brainblox-openrelay](https://github.com/anontzi/brainblox-openrelay). v2 is a separate program; v1 vaults
keep working.

## License

Apache-2.0
