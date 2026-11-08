# did:bsv

The `did:bsv` Decentralized Identifier method on the BSV blockchain: the method specification, mainnet test vectors, and the reference resolver that the BSV Association hosts.

A `did:bsv` identifier is the transaction id of an on-chain issuance transaction. Its DID document lives in a chain of transactions that follow it, each spending the previous one, so the document can be updated, keys rotated and the identifier deactivated, with the whole history ordered and timestamped by the chain. Resolution walks that chain and verifies each transaction under SPV.

## About this specification

The `did:bsv` method records an identifier as a chain of transactions on BSV mainnet. This specification was written by the BSV Association, which maintains the method and holds its entry in the W3C DID extensions registry, and every rule it states is pinned by the reference identifiers the Association issued for that purpose, so that an identifier created under the method resolves the same way wherever it is read. The specification is normative; the vectors pin every script, signing rule and resolution result it states, with the exceptions its Status section lists; the resolver is one conforming implementation, and anyone can run another. Issues and pull requests are welcome in this repository; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Documents

| Read this | For |
|---|---|
| [`spec/did-bsv.md`](spec/did-bsv.md) | The normative specification: syntax, transactions, signing, operations, resolution, the HTTP interface. |
| [`vectors/`](vectors/README.md) | Three real mainnet chains, the Association's reference identifiers, with raw transactions, merkle paths and expected resolution results. The conformance tests check the spec's scripts, signing rules and resolution algorithm against them. |
| [`docs/producing.md`](docs/producing.md) | Issue, update and deactivate a `did:bsv` with the producer library: the transactions, the signing, and the mistakes to avoid. |
| [`docs/verify-by-hand.md`](docs/verify-by-hand.md) | Walk a DID through a block explorer and see where every field of a resolution comes from. |
| [`docs/self-hosting.md`](docs/self-hosting.md) | Run your own resolver: Docker, environment, what it depends on, universal-resolver routing. |
| [`docs/hosted-resolver.md`](docs/hosted-resolver.md) | The public BSVA instance, how to point a consumer at any resolver, and how to host your own anywhere. |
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
npm test        # vectors, reader, backends, resolver, HTTP, spec and docs checks
npm run build   # strict TypeScript to dist/
```

The tests run offline against the vectors. `scripts/fetch-vectors.ts` refreshes a vector from WhatsOnChain.

## Licence

Apache 2.0. See [`LICENSE`](LICENSE).
