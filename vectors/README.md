# Mainnet vectors

These three recorded histories use the identity code `bsva` and cover all four `did:bsv` transaction kinds. A vector pairs the public transaction bytes with the expected [default HTTP response](../spec/did-bsv.md#72-default-response). The examples are pinned to the recorded chain state.

| Recording | History | Expected result |
|---|---|---|
| [Self-controlled DID](mainnet-controller.json) | Issuance, document | 200. The same key fills both slots and supplies two signatures. This DID is the controller named by the other two. |
| [Subject key rotation](mainnet-updated.json) | Issuance, document, funding, replacement document | 200. The new document carries a different subject key. The DID and controller key stay the same. |
| [Deactivated DID](mainnet-deactivated.json) | Issuance, document, revocation | 410. The last document accompanies the revocation evidence. A matching historical lookup returns 200 with `deactivated: true`. |

## Read a recording

Start with `did` and follow the entries of `chain` in order. Each transaction after issuance spends output 0 of its predecessor. The [manual verification guide](../docs/verify-by-hand.md) includes code to check these links and the signatures offline.

| Field | What it records |
|---|---|
| `txid` and `hex` | Displayed transaction ID and the signed transaction bytes in hexadecimal |
| `kind` | Issuance, document, funding or revocation, derived from output 0 |
| `beef` | Transaction data and the Merkle path used for inclusion checks |
| `block` | Block hash, height, time and the confirmation count at capture |
| `spentBy` | ID of the transaction spending output 0, or `null` at the recorded tip |

The top-level `expected` object contains the status and result to compare against a resolver. The comparison allows the observed chain height and confirmation count to vary. A change to the document, selected transaction, key or deactivation flag warrants investigation.

## Reproduce the results

With Node.js 22 or later, run these commands from the repository root.

```sh
npm ci
npm test -- tests/vectors.test.ts tests/resolve.test.ts tests/script.test.ts
```

The tests use recorded bytes and derive Merkle roots from the supplied paths. They check internal consistency. To establish current inclusion and spend status independently, verify the roots against a separate trusted header source and check for later spends of output 0.

## Refresh a recording

A refresh contacts WhatsOnChain and writes `vectors/<name>.json`. Run `npx tsx scripts/fetch-vectors.ts <name> <issuance-txid>` with the filename stem and the full issuance transaction ID. Review the resulting changes locally.

The script preserves an existing `expected` object. For a new recording it leaves `expected` null. Check every link, document, signature and block against independent evidence before writing or changing expectations. Follow the [contribution and versioning policy](../CONTRIBUTING.md) when a result differs.
