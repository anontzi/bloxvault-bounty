# Brainblox open relay v2 order format

An order is 182 bytes. The owner signs it twice: the ML-DSA-44 key signs these 182 bytes, and the owner wallet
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
| 142 | 32 | burn token (mint address), or all zeros | the token this order burns from the vault's token account (Token or Token-2022) |
| 174 | 8 | burn amount | u64 LE, raw token units, burned from the vault's token account; 0 for none (then the mint must be all zeros) |

## The two signatures

1. **ML-DSA-44** (FIPS 204) over the 182 bytes, with an empty context. 2,420 bytes. Checked by the program.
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
                                 data: 2 | order (182) | ML-DSA-44 signature (2,420)
                                 when the order burns, then: vault token account (writable), mint (writable), token program
                                 a close that leaves some of the token, then: the destination's own token account (writable)
```

It is about 3,100 bytes (up to about 3,250 when the order burns tokens or moves a token), so it goes in a v1 transaction (up to 4,096 bytes). `sdk/index.mjs` builds both
instructions with `executeIxs`.

## Checks, in order

The program refuses the order unless all of these hold: the domain, network, program and vault are this one's; the
kind is known; the destination account is the one in the order and is not the vault; a close has amount 0; the vault
is open; the number is the vault's next one; it has not expired; the owner wallet signed the text for this order; and
the ML-DSA-44 signature verifies with the vault's key. Then the next order number goes up by one, so the same order
can never run again.

A send moves `amount` to the destination and `fee` to the executor; amount and fee together can be anything the vault holds above its rent (there is no limit per order), and the
vault keeps its rent. A close sends everything (the vault's rent included) to the destination minus `fee`,
and leaves a 16-byte record holding the next order number.

## Error codes

1 BadInstruction · 2 BadAccounts · 3 WrongVaultAddress · 4 VaultExists · 5 NotAVault · 6 WrongDomain · 7 WrongNetwork ·
8 WrongProgram · 9 WrongVault · 10 UnknownKind · 11 WrongDestination · 12 WrongOrderNumber · 13 Expired ·
14 NoWalletSignature · 15 BadSignature · 16 NotEnoughFunds · 17 BadOrder · 18 TooBig (amount plus fee overflows 64 bits; there is no other limit)

## Burning a token

An order can name a token and an amount to burn from the vault's token account (Token or Token-2022). The mint and the
amount are part of the 182 signed bytes, so an executor cannot skip, lower or change the burn: the program takes the
token accounts from the instruction, checks the mint is the signed one and that the account is the vault's own, and
refuses the order if the vault holds less than the amount. The burn runs before the SOL moves; if it fails, nothing moves
and the order number is not used. A close burns first, sends the rest of the token to the destination's own token account
(the executor passes it), then closes the vault's token account, and its rent goes to the executor. The program does not
decide which token or how much: the app that builds the order does, the same as in Vault v1.

Token-2022 mints using extensions such as `TransferFeeConfig` (with withheld fees in the vault token account),
`TransferHook` (no extra hook accounts are forwarded), or `NonTransferable` — as well as frozen token accounts — can
cause the burn, transfer, or close CPI to fail on an otherwise valid signed order.
