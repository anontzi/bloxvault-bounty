# BloxVault v2 order format

An order is 142 bytes. The owner signs it twice: the ML-DSA-44 key signs these 142 bytes, and the owner wallet
(Ed25519) signs a short text made from their hash. Whoever brings the order on chain (an executor) pays the
transaction fee and gets `fee` back from the vault.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 12 | domain | `bloxvault-v2` |
| 12 | 1 | network | 1 = devnet, 2 = mainnet; must match the build of the program |
| 13 | 32 | program | the program id |
| 45 | 32 | vault | the vault address |
| 77 | 8 | number | u64 LE; must equal the vault's next order number |
| 85 | 8 | expires | i64 LE, unix seconds; refused after this |
| 93 | 1 | kind | 1 = send SOL, 2 = close |
| 94 | 32 | destination | where the SOL goes; never the vault itself |
| 126 | 8 | amount | u64 LE, lamports; 0 for a close |
| 134 | 8 | fee | u64 LE, lamports, paid to the executor |

## The two signatures

1. **ML-DSA-44** (FIPS 204) over the 142 bytes, with an empty context. 2,420 bytes. Checked by the program.
2. **Owner wallet (Ed25519)** over this 83-byte text:

   ```
   BloxVault v2 order <sha256(order) in lowercase hex>
   ```

   That is the 19 bytes `BloxVault v2 order ` followed by 64 hex characters. A wallet app gives this signature with
   its "sign message" feature. It is checked by Solana's built-in Ed25519 program, in the instruction right before
   Execute in the same transaction, with the signature, the wallet's public key and the text all inside that
   instruction's own data (instruction index `0xFFFF` in its offsets). The program reads that instruction through the
   instructions sysvar and refuses the order unless the key is the vault's owner wallet and the text matches this order.

## The transaction

```
instruction 0: Ed25519 program   data: 1 | 0 | offsets (14 bytes) | wallet public key | wallet signature | text
instruction 1: BloxVault v2      accounts: executor (signer, writable), vault (writable), destination (writable), instructions sysvar
                                 data: 2 | order (142) | ML-DSA-44 signature (2,420)
```

It is about 3,040 bytes, so it goes in a v1 transaction (up to 4,096 bytes). `sdk/index.mjs` builds both
instructions with `executeIxs`.

## Checks, in order

The program refuses the order unless all of these hold: the domain, network, program and vault are this one's; the
kind is known; the destination account is the one in the order and is not the vault; a close has amount 0; the vault
is open; the number is the vault's next one; it has not expired; the owner wallet signed the text for this order; and
the ML-DSA-44 signature verifies with the vault's key. Then the next order number goes up by one, so the same order
can never run again.

A send moves `amount` to the destination and `fee` to the executor; amount and fee together are at most 1 SOL, and the
vault keeps its rent. A close sends everything (at most 1 SOL plus the vault's rent) to the destination minus `fee`,
and leaves a 16-byte record holding the next order number.

## Error codes

1 BadInstruction · 2 BadAccounts · 3 WrongVaultAddress · 4 VaultExists · 5 NotAVault · 6 WrongDomain · 7 WrongNetwork ·
8 WrongProgram · 9 WrongVault · 10 UnknownKind · 11 WrongDestination · 12 WrongOrderNumber · 13 Expired ·
14 NoWalletSignature · 15 BadSignature · 16 NotEnoughFunds · 17 BadOrder · 18 TooBig
