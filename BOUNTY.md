# The Brainblox open relay v2 bounty

> **Status: open.** Opened on 28 December 2026 with no end date. The vault holds 10 SOL (plus its rent) on Solana mainnet, and the prize grows over time while nobody has taken it.
> The program's upgrade authority is revoked, so nobody, us included, can change it (check it yourself with
> `node sdk/immutable.mjs B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK`).

## The bounty vault

| | |
|---|---|
| Program | [`B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK`](https://solscan.io/account/B1CSGUVFDyKT6guzH5MbcDFk8bVv2PLmW8dHxtsxJJVK) |
| Vault | [`481vf6LCjy6oDCijytGQ38pqGxH6wAWxkVtLAxUQ7y3C`](https://solscan.io/account/481vf6LCjy6oDCijytGQ38pqGxH6wAWxkVtLAxUQ7y3C) |
| Owner wallet (public key) | `WcRXhMLwqH4tmvGCPmtzHXVVU2YyFmVdqySaiLimehY` |
| Owner wallet **private key** (published, 32 bytes in hex) | `4bea40cc29e767e7e88e900389cba8dd22cb558d9ab5dd416c9c9c202d140783` |
| Prize | 10 SOL |

The private key above is published on purpose. Its public key is the owner stored inside the vault, which you can read
from the vault account yourself (the owner is in the account data, not the account's owner field). Signing with it is
not enough to move SOL: every order also needs the ML-DSA-44 signature, and that key is not published.

You can try orders on the [bounty page](https://brainblox.world/bounty.html) first (simulating is free).

## The challenge

A Brainblox open relay v2 vault needs two signatures for every order: the owner wallet's (Ed25519) and an ML-DSA-44 key's.

For the bounty we fund a vault and **publish the owner wallet's private key**. Anyone can sign anything with it. The
ML-DSA-44 key stays with us. If you move SOL out of the vault without the ML-DSA-44 signature, the SOL is yours.

The question it answers: is a leaked or broken wallet key enough to take the funds? It should not be.

## How it runs

1. **Local and devnet.** Every way we could think of to cheat is in `tests/vault.test.mjs` and runs against the real
   program.
2. **Mainnet, small.** Vaults with 0.01 SOL, the wallet key published, tried again and again.
3. **The bounty (now).** A vault with 10 SOL and no end date; the prize keeps growing while nobody has taken it. Before it opened, the program's upgrade authority was revoked (check it yourself with `node sdk/immutable.mjs <program id>`), so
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
