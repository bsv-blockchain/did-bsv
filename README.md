# did:bsv

The `did:bsv` Decentralized Identifier method on the BSV blockchain: the method specification, mainnet test vectors, and the reference resolver that the BSV Association hosts.

A `did:bsv` identifier is the transaction id of an issuance transaction. Subsequent transactions carry the DID document and record updates, key rotations and deactivation. Each spends the previous transaction's output, creating an ordered history with block timestamps. A resolver follows this chain and verifies each transaction using SPV.

## Keep your DID when you switch resolvers

Any organisation can [run a resolver](docs/self-hosting.md). A consumer can switch to another compatible mainnet service by changing its base URL. The DID, keys and transaction history stay the same. Self-hosting gives you control of the service. The included backend still uses WhatsOnChain for transactions, headers and spend lookups. [Check compatibility](docs/compatibility.md) before migrating.

## Try the lifecycle offline

Use Node.js 22 or later. From the repository root, run the following commands.

```sh
npm ci
npm run build
npm run example
```

The example creates a DID, signs with two keys, rotates a key, deactivates the DID and retrieves an earlier version. It uses temporary keys and simulated blocks. No transaction is broadcast. The [producer guide](docs/producing.md) also covers testnet and independent signing.

## About this specification

The BSV Association maintains the version 1.0 release candidate. The specification defines how to interpret the transactions. Three recorded mainnet histories and synthetic tests exercise the reference implementation. See [contributing](CONTRIBUTING.md) for the review and versioning process.

## Documents

| Read this | For |
|---|---|
| [`spec/did-bsv.md`](spec/did-bsv.md) | The normative specification: syntax, transactions, signing, operations, resolution, the HTTP interface. |
| [`vectors/`](vectors/README.md) | Three real mainnet chains, the Association's reference identifiers, with raw transactions, merkle paths and expected resolution results. The conformance tests check the spec's scripts, signing rules and resolution algorithm against them. |
| [`docs/producing.md`](docs/producing.md) | Issue, update and deactivate a `did:bsv` with the producer library: the transactions, the signing, and the mistakes to avoid. |
| [`docs/verify-by-hand.md`](docs/verify-by-hand.md) | Walk a DID through a block explorer and see where every field of a resolution comes from. |
| [`docs/self-hosting.md`](docs/self-hosting.md) | Run your own resolver: Docker, environment, what it depends on, universal-resolver routing. |
| [`docs/hosted-resolver.md`](docs/hosted-resolver.md) | The public BSVA instance, how to point a consumer at any resolver, and how to host your own anywhere. |
| [Compatibility and upgrades](docs/compatibility.md) | Existing documents, key handovers, pending updates, migration checks and limits. |
| [DIF Universal Resolver](docs/dif.md) | Configure the driver and check version selection and deactivation locally. |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed in each version of the specification and the resolver. |

## Public resolvers

Any resolver that implements section 7 of the specification can be used by changing a base URL. The specification names no hostname. Operators of public instances are welcome to add theirs here by pull request.

| Base URL | Operator | Notes |
|---|---|---|
| `https://did.bsvb.net` | BSV Association | Reference resolver, mainnet, hostname provisional. See [`docs/hosted-resolver.md`](docs/hosted-resolver.md). |

```sh
curl https://did.bsvb.net/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

## Running the resolver

```sh
npm ci
npm run build
npm start
```

The service listens on `PORT` (default 8080) and resolves at `GET /1.0/identifiers/{did}`. Set `WOC_API_KEY` for a WhatsOnChain API key. A Docker image builds from the included `Dockerfile`.

```sh
curl localhost:8080/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

## Developing

```sh
npm test            # offline transaction, resolver, HTTP and documentation checks
npm run typecheck   # source, scripts and tests
npm run build       # strict TypeScript to dist/
```

The tests run offline against the vectors. `scripts/fetch-vectors.ts` refreshes a vector from WhatsOnChain.

## Licence

The code and specification in this repository use [Apache 2.0](LICENSE). Dependencies retain their own terms. In particular, the pinned `@bsv/sdk` package includes its Open BSV licence in `LICENSE.txt`.
