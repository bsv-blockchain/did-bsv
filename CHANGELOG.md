# Changelog

Specification versions are declared in the header of `spec/did-bsv.md`. Resolver versions are the package version and are tagged.

## Unreleased

### Resolver 0.2.2

- Adds network and version details, a copyable request and links to current and historical mainnet examples on the resolver homepage.
- Allows [browser clients](docs/hosted-resolver.md#resolve-from-a-browser) to read public resolver results and the network header across origins without credentials. Preflight requests do not query the chain.

### Specification 1.0, revised release candidate

- Clarifies signing authority for rotations and existing key handovers, the pending funding state, the document profile and the distinction between a historical key and current authority.
- Specifies how incomplete source data, invalid transactions, requests for unsupported time selection and negotiated responses are handled. Expands security, privacy and interoperability guidance.
- Separates the signatures needed to spend each output from the lock created for its successor. Explains how document selection and current status interact across [HTTP profiles](spec/did-bsv.md#74-optional-response-profiles).
- Retains the same issuance identifiers, transaction model and three recorded mainnet results. See [compatibility and upgrades](docs/compatibility.md) for stricter validation and migration checks.

## Resolver 0.2.1 (deployed 2026-12-12)

- Restores resolution of documents whose inline JSON-LD contexts use a URN to name a public term such as `privateKeyJwk`. Resolver 0.2.0 could reject these documents with `invalidDocument`. The [compatibility guide](docs/compatibility.md) describes the accepted form.
- Keeps producer checks, signature requirements and the results of all three recorded mainnet histories unchanged.

## Resolver 0.2.0 (deployed 2026-12-12)

- Checks actual spends, signature scope and order, authorisation, document keys and block evidence. Reports incomplete source data as unavailable.
- Checks unconfirmed transactions when the indexer omits the confirmation count. Rejects conflicting block data and ambiguous missing transaction responses.
- Keeps the last mined document available while revocation is unconfirmed when WhatsOnChain declines the proof bundle and the raw transaction, spend and proof status agree.
- Supports an extra fee input for revocation and checks for private key fields before signing externally prepared documents.
- Adds bounded retries, request deadlines, proof reuse, concurrent request sharing and an end-to-end health check. Logs omit DIDs and upstream exception details.
- Adds independent document signing, an offline lifecycle example, a testnet dry run and an integration check with a pinned DIF Universal Resolver. For detached funding transactions, supply the original DID when signing.
- Keeps the established HTTP response by default and supports explicit result negotiation. The Dockerfile pins its base image and includes the project licence.

## Earlier candidates

### Specification 1.0, release candidate (2026-11-08)

- First complete text of the method: syntax, the four transaction kinds and their scripts, signing rules, document profile, operations, resolution algorithm, resolver HTTP interface, interoperability, security and privacy considerations.
- Every update is a funding transaction followed by a document transaction, so both keys sign every version. A document that spends a document output directly is not an update; a resolver reports the chain as `invalidDidData` with reason `directUpdate`.
- A deactivated DID resolves with status 410 and carries its last document together with `deactivated: true`.
- Terminology section, a complete example resolution response, and a licence statement.
- The identifier carries no network marker and the registry is mainnet; `controller` is bound to the chain by checking the controller DID's key; document pushes use minimal encoding; `versionId` is the only query parameter.
- To be declared final once the text has been reviewed outside its authors.

### Resolver 0.1.0

- Reference resolver over the WhatsOnChain API with SPV verification of every transaction, the HTTP interface of specification section 7, and a Docker image.
- Rate-limited requests are retried with short waits; each request times out after fifteen seconds; the reason behind a 503 is logged. The root path serves a landing page pointing at the endpoints and the documentation.
- Hosted by the BSV Association at `https://did.bsvb.net`, provisional hostname. A producer library builds and signs all four transaction kinds, exported from the package entry point together with the reader and the resolver, with a guide in `docs/producing.md`.
- Three mainnet vectors, the Association's reference identifiers, with offline tests run in continuous integration together with a Docker build.
