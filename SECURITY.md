# Security

Brainblox open relay v2 is **not audited** by a third party; our own review is in [AUDIT.md](AUDIT.md). There is no limit on the amount of one order: a vault can be emptied by a single order that carries both signatures, so keep only what you can afford to lose in any vault.

## What protects a vault

- **Two signatures per order.** The owner wallet (Ed25519) and an ML-DSA-44 key (FIPS 204). The program refuses an
  order unless both signed it. A leaked wallet key alone, or a broken Ed25519, does not move funds; neither does the
  ML-DSA-44 key alone.
- **Both keys are locked in when the vault is made.** The vault address is derived from both public keys
  (`["vault2", sha256(ML-DSA-44 key | wallet)]`), so the keys can never change.
- **Every order is used once.** Each order carries the vault's next order number and an expiry; once it runs, the
  number goes up.
- **The order names everything.** Network, program, vault, destination, amount and fee are all signed, so an executor
  can not redirect funds or raise its fee.

## What this does not cover

- **Solana itself.** Solana's transaction signatures (Ed25519) and consensus (BLS) are not post-quantum yet. The
  program protects the vault's funds, not the chain.
- **Your keys.** Anyone with both of your keys can move your vault.
- **The executor's transaction.** The executor signs and pays for the transaction with an ordinary Solana key; it
  can only bring orders the owner signed.

## Reporting

Open an issue on this repo, or write to [@brainbloxsol](https://x.com/brainbloxsol) for anything that should not be
public yet. During the bounty, see [BOUNTY.md](BOUNTY.md).
