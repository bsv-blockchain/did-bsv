# Mainnet vectors

Three real `did:bsv` transaction chains from BSV mainnet: the BSV Association's reference identifiers, issued on 2026-11-08 under the identity code `bsva` with the producer library in `src/produce.ts`. Each file holds every transaction's raw hex, its BEEF (which carries the BUMP merkle path), its block, the transaction that spends its output 0, and the resolution result a conforming resolver must return. Between them they exercise all four transaction kinds, and the specification cites no transaction that is not here.

| File | DID | What it demonstrates |
|---|---|---|
| [`mainnet-controller.json`](mainnet-controller.json) | `did:bsv:0d6f4263…` | Issuance and document. Self-controlled: the one key fills both slots and signs twice. The controller named by the other two. |
| [`mainnet-updated.json`](mainnet-updated.json) | `did:bsv:665e3744…` | Issuance, document, funding, document. A two-party DID updated the way the method requires: a funding transaction signed by the subject, then a document signed by both, rotating the subject key. Resolves as 200 with the second document. |
| [`mainnet-deactivated.json`](mainnet-deactivated.json) | `did:bsv:7a3d5be4…` | Issuance, document, revocation signed by the subject alone. Resolves as 410 deactivated, carrying the last document. |

Refresh a chain with `npx tsx scripts/fetch-vectors.ts <name> <issuance-txid>`. The script rewrites the chain and keeps `expected`, which is maintained by hand. `block.confirmations` and `blockHeight` change on every refresh and are ignored by the tests.

The `chain` section of each file is a record of mainnet and can be checked against any block explorer. The `expected` section is a regression oracle: it records the result the reference resolver produced when the vector was written, after the chain facts it depends on (which output is spent by which transaction, which block each is in, what each document says) were checked independently. A change to a resolver that alters an `expected` result is either a bug or a specification change, and the tests make it visible as one.
