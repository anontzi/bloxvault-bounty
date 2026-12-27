# Deploy, explorer metadata and verified build

Run these on your own computer, one at a time. No secret goes in the repo: keypairs stay on your machine (`*-keypair.json` is ignored by git).

## What you need

- Rust and the Solana CLI 4.2 or newer (`solana --version`), for `cargo build-sbf`
- Node 22
- For mainnet: Docker and `solana-verify` (`cargo install solana-verify`)
- A **program keypair**: its address becomes the program ID. `solana-keygen new -o bloxvault-v2-program-keypair.json`
- A **deployer wallet** that pays for the deploy and becomes the upgrade authority. Use a new wallet, not your everyday one.

## What it costs on mainnet

The program is 296,416 bytes. A program account keeps the rent for its full size, which is **0.76 SOL** at the rent price on 28 December 2026 (check the current price with `solana rent 296461 -u mainnet-beta`; the price can change). The deploy first writes the file to a buffer, which holds the same amount again until the deploy lands and then returns it, so the deployer needs about **1.6 SOL** at the peak and about **0.8 SOL** is spent. Transaction fees are small on top of that. A test validator uses the old, higher rent price, so its numbers are not the mainnet ones.

## 1. Devnet

The network is built in (devnet is the default) and is part of every signed order, so an order signed for devnet never runs on mainnet.

```sh
npm run build
solana program deploy program/target/deploy/bloxvault_v2.so --program-id bloxvault-v2-program-keypair.json -u devnet
node tools/make-metadata.mjs <program id> devnet
npx @solana-program/program-metadata --rpc https://api.devnet.solana.com --keypair <deployer> write idl <program id> program/idl.json
npx @solana-program/program-metadata --rpc https://api.devnet.solana.com --keypair <deployer> write security <program id> program/security.json
```

## 2. Mainnet, with a verified build

A verified build lets anyone check that the program on chain was built from this repo at a given commit. Build it in Docker with `solana-verify` and deploy exactly that file. What worked for the first BloxVault on an Apple Silicon Mac: Docker Desktop with the Apple Virtualization framework and Rosetta turned on (without Rosetta the x86 build image crashes), a full path to `program`, and `--arch` as a `solana-verify` option rather than a cargo argument.

Push the commit you want to verify first, and tag it `v0.1.0` (the metadata names that release).

```sh
solana-verify build --arch v3 --base-image solanafoundation/solana-verifiable-build:4.2.0 --library-name bloxvault_v2 "$PWD/program" -- --features mainnet
solana-verify get-executable-hash program/target/deploy/bloxvault_v2.so
solana program deploy program/target/deploy/bloxvault_v2.so --program-id bloxvault-v2-program-keypair.json --keypair <deployer> -u mainnet-beta --use-rpc
solana-verify get-program-hash -u mainnet-beta <program id>
```

The two hashes must be the same. Then the explorer metadata, signed by the upgrade authority:

```sh
node tools/make-metadata.mjs <program id> mainnet
npx @solana-program/program-metadata --rpc https://api.mainnet-beta.solana.com --keypair <deployer> write idl <program id> program/idl.json
npx @solana-program/program-metadata --rpc https://api.mainnet-beta.solana.com --keypair <deployer> write security <program id> program/security.json
```

Then the verification record (it is uploaded with the upgrade authority) and the job at the public verification service, so explorers show the program as verified. Use the same `--arch` and `--base-image` as in the build, and check the exact flags with `solana-verify verify-from-repo --help` for your version:

```sh
solana-verify verify-from-repo -u mainnet-beta --program-id <program id> https://github.com/anontzi/bloxvault-bounty --commit-hash <commit> --library-name bloxvault_v2 --mount-path program -- --features mainnet
solana-verify remote submit-job --program-id <program id> --uploader <deployer address> -u mainnet-beta
```

The program also carries a `security.txt` inside the binary (see `program/src/lib.rs`).

## 3. Check it from outside

```sh
solana-verify get-program-hash -u mainnet-beta <program id>
node sdk/immutable.mjs <program id>
```

The first must match the hash of the build in this repo. The second prints the upgrade authority.

## 4. Upgrade authority

The deployer stays the upgrade authority until you change it, and the metadata and the verification record can only be written while it exists, so do them first. Then, to make the program final:

```sh
solana program set-upgrade-authority <program id> --final -u mainnet-beta --keypair <deployer>
node sdk/immutable.mjs <program id>
```

`sdk/immutable.mjs` exits with an error while an upgrade authority still exists. A final program can never change, so a next version is a new deploy with a new program ID and new vault addresses.
