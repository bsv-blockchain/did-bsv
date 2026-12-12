# did:bsv

A `did:bsv` identifies a subject through a history of signed transactions on BSV mainnet. The identifier stays the same when the subject rotates a key, publishes a new document or changes resolver.

**Method specification** [1.0 release candidate](spec/did-bsv.md) · **Reference resolver** [0.2.1](CHANGELOG.md) · **Licence** [Apache 2.0](LICENSE)

## Resolve a DID

Try a public identifier with two document versions. This read-only request needs no wallet or API key.

```sh
base=https://did.bsvblockchain.com
did=did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2

curl -sS -i "$base/1.0/identifiers/$did"
```

The default response contains three objects.

| Field | What to check |
|---|---|
| `didDocument` | Match `id` to the DID you requested. Check that the relevant verification relationship authorises the key you plan to use. |
| `didDocumentMetadata` | `versionId` identifies the selected document. Check `deactivated` and `pendingUpdate` even when requesting a historical version. |
| `didResolutionMetadata` | Check for an error and the chain height the resolver observed. |

**A historical lookup can return HTTP 200 after deactivation.** For a new authentication, resolve the current version and check its status. The [hosted resolver guide](docs/hosted-resolver.md) shows active, deactivated and historical responses side by side.

## Keep your DID when you switch resolvers

The DID contains the issuance transaction ID. It contains no hostname. To change providers, point your client at a compatible mainnet resolver and repeat the same request. You keep the DID, signing keys and on-chain history. No transfer transaction is needed.

### Public resolvers

The BSV Association operates [did.bsvblockchain.com](https://did.bsvblockchain.com/) and [did.bsvb.net](https://did.bsvb.net/) on the same service. Both use WhatsOnChain for transactions, headers and spend lookups. If you need an independent check, choose a separate chain data source. Any organisation can [run a resolver](docs/self-hosting.md) and connect its own backend.

## Follow the transaction history

| Transaction | What changes when it is mined |
|---|---|
| Issuance | Its transaction ID fixes the DID. Resolution returns 404 until the first document is mined. |
| Document | Publication requires both signatures. The document transaction ID becomes the `versionId`. |
| Funding | Either keyholder can start an update. The last document stays current with `pendingUpdate: true`. |
| Next document | Both signatures complete the update. The document can rotate keys while the DID stays the same. |
| Revocation | Either keyholder can deactivate the DID from a document output. The history remains public. |

Every step after issuance spends output 0 of its predecessor. A revocation can spend a document output only. [Verify a history by hand](docs/verify-by-hand.md) or inspect the [three recorded mainnet histories](vectors/README.md).

## Try the lifecycle offline

Use Node.js 22 or later from the repository root.

```sh
npm ci
npm run build
npm run example
```

The example uses temporary keys and simulated blocks. It creates a DID, rotates a key, deactivates the DID and retrieves an earlier version. It broadcasts nothing.

To serve mainnet lookups locally after building, run `npm start`. The server listens on port 8080 by default. Set `PORT` to change it and supply `WOC_API_KEY` through your environment for authenticated upstream requests. See the [operator guide](docs/self-hosting.md) for Docker, health checks and source selection.

## Guides and reference

| Task | Start here |
|---|---|
| Implement the method | [Specification](spec/did-bsv.md) and [mainnet vectors](vectors/README.md) |
| Integrate a client | [Resolve a DID](docs/hosted-resolver.md) and [compare HTTP profiles](spec/did-bsv.md#7-resolver-http-interface) |
| Build and sign transactions | [Issue, update and deactivate a DID](docs/producing.md) |
| Check a result independently | [Verify a DID by hand](docs/verify-by-hand.md) |
| Migrate an existing integration | [Compatibility and upgrades](docs/compatibility.md) |
| Operate infrastructure | [Self-hosting](docs/self-hosting.md) and [DIF Universal Resolver](docs/dif.md) |
| Review changes | [Changelog](CHANGELOG.md), [contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md) |

## Development

```sh
npm run typecheck
npm test
```

The tests use recorded mainnet data and synthetic histories. The [vector guide](vectors/README.md) explains how to refresh the recordings separately.

## Licence

The code and specification use the [Apache License, Version 2.0](LICENSE). Dependencies retain their own terms. The pinned `@bsv/sdk` package includes its Open BSV licence in `LICENSE.txt`.
