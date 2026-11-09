# Changelog

Specification versions are declared in the header of `spec/did-bsv.md`. Resolver versions are the package version and are tagged.

## Unreleased

### Specification 1.0, release candidate (2026-11-08)

- First complete text of the method: syntax, the four transaction kinds and their scripts, signing rules, document profile, operations, resolution algorithm, resolver HTTP interface, interoperability, security and privacy considerations.
- Every update is a funding transaction followed by a document transaction, so both keys sign every version. A document that spends a document output directly is not an update; a resolver reports the chain as `invalidDidData` with reason `directUpdate`.
- A deactivated DID resolves with status 410 and carries its last document together with `deactivated: true`.
- Terminology section, a complete example resolution response, and a licence statement.
- The identifier carries no network marker and the registry is mainnet; `controller` is bound to the chain by checking the controller DID's key; document pushes use minimal encoding; `versionId` is the only query parameter.
- To be declared final once a funding transaction has been exercised on mainnet and the text has been reviewed outside its authors.

### Resolver 0.1.0

- Reference resolver over the WhatsOnChain API with SPV verification of every transaction, the HTTP interface of specification section 7, and a Docker image.
- Rate-limited requests are retried with short waits; each request times out after fifteen seconds; the reason behind a 503 is logged. The root path serves a landing page pointing at the endpoints and the documentation.
- Hosted by the BSV Association at `https://did.bsvb.net`, provisional hostname. A producer library builds and signs all four transaction kinds, exported from the package entry point together with the reader and the resolver, with a guide in `docs/producing.md`.
- Three mainnet vectors, the Association's reference identifiers, with offline tests run in continuous integration together with a Docker build.
