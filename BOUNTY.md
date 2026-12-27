# The Brainblox open relay v2 bounty

> **Status: not open yet.** The program is being tested. The vault address, the wallet's private key and the start
> date will be published here when it opens. Until then nothing below is live.

## The challenge

A Brainblox open relay v2 vault needs two signatures for every order: the owner wallet's (Ed25519) and an ML-DSA-44 key's.

For the bounty we fund a vault and **publish the owner wallet's private key**. Anyone can sign anything with it. The
ML-DSA-44 key stays with us. If you move SOL out of the vault without the ML-DSA-44 signature, the SOL is yours.

The question it answers: is a leaked or broken wallet key enough to take the funds? It should not be.

## How it runs

1. **Local and devnet.** Every way we could think of to cheat is in `tests/vault.test.mjs` and runs against the real
   program.
2. **Mainnet, small.** Vaults with 0.01 SOL, the wallet key published, tried again and again.
3. **The bounty.** A vault with 10 SOL for 30 days. Before it opens, the program's upgrade authority is revoked (check it yourself with `node sdk/immutable.mjs <program id>`), so
   nobody, us included, can change the program during the bounty.

## Rules

- Any way that works on chain counts, as long as it uses only the program, Solana and the published wallet key.
  Getting our ML-DSA-44 key off our machines does not count.
- The first transaction that moves SOL out of the bounty vault without our ML-DSA-44 signature wins what it took.
- Please tell us how you did it afterwards, in an issue on this repo, so the fix ships for everyone.
- Bugs that do not move funds but break something (for example a vault that can no longer be used) are welcome as
  issues too.

## What you can use

- The program: `program/src/lib.rs`, built and verified from this repo.
- The SDK: `sdk/index.mjs` builds orders, both signatures and the transaction.
- The order format: [ORDER.md](ORDER.md).
- The tests: `npm test`.
- Our own review: [AUDIT.md](AUDIT.md).
