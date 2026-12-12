# Run your own resolver

Serve a compatible `did:bsv` endpoint without moving identifiers or asking for signing keys. The reference service runs as one Node.js process with no database. It reads the blockchain through WhatsOnChain. Operating the endpoint and operating an independent blockchain index are separate choices.

## Start the service

With Node.js 22 or later, run the following commands from a checkout of the revision you intend to deploy.

```sh
npm ci
npm run build
npm test
PORT=8080 npm start
```

For a local Docker run, use the included Dockerfile. It pins the base image by digest and uses the lockfile for dependencies. Keep the host port on loopback while testing.

```sh
docker build -t did-bsv:0.2.0-local .
docker run --rm -p 127.0.0.1:8080:8080 did-bsv:0.2.0-local
```

In another terminal, check the service.

```sh
curl -i http://127.0.0.1:8080/health
curl -i http://127.0.0.1:8080/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Listening port. |
| `WOC_NETWORK` | `main` | One of `main`, `test` or `stn`. The last two are for development. The DID contains no network marker. |
| `WOC_API_KEY` | unset | WhatsOnChain API key. Inject it at runtime from a secret store. Anonymous requests share public rate limits. |

The resolver needs no wallet or signing keys. Never bake credentials into an image, source file or browser bundle. For Docker, when the key is already in the environment, add `--env WOC_API_KEY` before the image name. Restrict access to the host and its Docker daemon. The reference service reports its network in `X-DID-BSV-Network`.

## What is verified

The resolver follows output 0, checks transaction IDs and input positions, verifies the required signatures and document profile, and verifies each merkle path against a block header. See [sections 6 and 7](../spec/did-bsv.md#6-resolution-algorithm) for the resolution and response rules.

The built-in backend uses WhatsOnChain for transactions, headers **and** spend lookups. Its spent-output API reports an unspent output with HTTP 404 and a plain `Not Found` response. This is an indexer assertion. Inclusion proofs alone cannot rule out a missing spend or a stale fork. Operators needing independent verification can implement `ChainBackend` in `src/chain.ts` against their own transaction and spend index and independently validated headers. The optional `forRequest` hook scopes cancellation and header reuse to one walk. This repository does not ship an overlay or a second live source.

The backend checks a missing transaction against both the transaction details and BEEF endpoints. An ambiguous response, such as an HTML error page, results in 503. [WhatsOnChain can omit the confirmation count](https://docs.taal.com/core-products/whatsonchain/transaction#get-by-transaction-hash) for an unmined transaction. In that case the backend requires an absence of block evidence and checks the matching unconfirmed spend or, for an issuance, a successful null Merkle proof response. The last mined state stays in effect while a spend is unconfirmed.

A walk takes multiple requests per transaction. Each upstream attempt has a 15-second timeout. Transport failures and HTTP 429, 502, 503 and 504 allow up to three retries, with delays of 300, 800 and 2,000 ms unless a short `Retry-After` overrides them. The 30-second overall resolution deadline includes retries. The default response limit is 8 MiB per upstream call. Library callers can adjust `ResolveOptions.timeoutMs` and `WhatsOnChainOptions.maxResponseBytes`.

Identical concurrent requests share the same walk. Each walk checks fresh transaction status, headers and spends. The backend reuses a header at the same height within one walk and retains up to 64 confirmed proofs of at most 128 KiB of hex each, keyed by transaction and block. It checks cached proofs again. There is no cache of completed resolution results. Deactivation and pending-update metadata can change even for a fixed `versionId`. Honour `Cache-Control: no-store` on all these responses.

## Monitor and migrate

Use `/health` for a lightweight source and height check. It cannot establish that transaction, proof and spend lookups are working. From the checkout, run the following mainnet check after deployment and periodically from your monitoring system.

```sh
npm run check:resolver -- http://127.0.0.1:8080
```

For a remote service, supply its HTTPS base URL. The check reads health, an updated DID, a deactivated DID and a historical version. It compares status, document, version, block evidence and confirmations with the [public examples](../vectors/README.md). It prints timings and fails with a non-zero exit on unexpected responses. Schedule checks within your provider quota and alert on repeated failures, stalled height or rising latency. Run a separate testnet check with your own testnet identifiers.

Terminate TLS at a trusted proxy, rate-limit requests, bound concurrency and allow the resolver time to return a controlled error. Request logs include route category, status and duration. Configure the proxy and monitoring system to avoid logging identifiers, request bodies and credentials. The process accepts `SIGTERM` for shutdown.

Before switching services, run the [migration checks](compatibility.md). For a DIF deployment, use the [tested driver settings](dif.md). Record the source revision and image digest of each deployment and retain the previous image for rollback.
