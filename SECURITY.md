# Security

## Reporting a problem

Report a vulnerability in the reference resolver, or a flaw in the method that lets a DID be resolved to a document its keyholders did not authorise, privately through the **Report a vulnerability** form on this repository's Security tab. Do not open a public issue for it. You will get an acknowledgement within five working days and a decision on how it will be handled within thirty.

A problem with a DID's content, such as personal data in a document, is not a vulnerability in this repository: the chain is public and permanent and nothing here can remove it. Contact the DID's controller, which the document names.

## What is in scope

- The resolver under `src/`: anything that makes it return a document the chain does not support, accept a transaction that fails SPV, report an active DID as deactivated or the reverse, or disclose internal state to a client.
- The specification: a reading of the on-chain rules that lets one keyholder do what the method says needs both, or that lets an unverified transaction count.
- The vectors: an `expected` block that does not match the chain facts its `chain` section records.

## What is not

- Availability of the hosted instance. It depends on a public indexer and says so in `docs/self-hosting.md`.
- Rate limiting by WhatsOnChain.
- Issues in dependencies that the resolver does not exercise; report those upstream.

## Supported versions

The current `main` branch and the latest tagged release. Check the root page of the hosted instance for its running version.
