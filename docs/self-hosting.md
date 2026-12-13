# Run your own resolver

You can serve existing `did:bsv` identifiers from your own endpoint. The reference resolver runs as one Node.js process. It needs no database, wallet or signing keys. By default it reads transactions, headers and spend records from WhatsOnChain. To operate independently of that indexer, [supply your own chain backend](#choose-your-chain-source).

## Start the service

Run the commands from the repository root at the revision you intend to deploy. Choose one of the following options. The examples use mainnet.

### Docker

The Dockerfile pins the base image by digest, installs locked dependencies and runs the service as an unprivileged user. Publish the port on loopback for a local trial.

```sh
docker build -t did-bsv:0.2.2-local .
docker run --rm -p 127.0.0.1:8080:8080 --env WOC_API_KEY did-bsv:0.2.2-local
```

The `--env` flag passes the key from your shell environment if set. You can omit the flag for anonymous access. Shared rate limits can interrupt resolution.

### Node.js

Use Node.js 22 or later. The process listens on the configured port without specifying a host. Restrict inbound access if the machine is reachable from other networks.

```sh
npm ci
npm run build
npm test
WOC_NETWORK=main PORT=8080 npm start
```

## Configuration

| Variable | Default | Operator guidance |
|---|---|---|
| `PORT` | `8080` | Set the listening port expected by your platform or reverse proxy. |
| `WOC_NETWORK` | `main` | Use separate instances for `main`, `test` and `stn`. The DID carries no network marker. |
| `WOC_API_KEY` | unset | Supply a WhatsOnChain API key at runtime from a secret store for production. Keep it out of source files, images, logs and client applications. |

## Verify the deployment

In another terminal, check the network and the chain height.

```sh
curl -sS -i http://127.0.0.1:8080/health
```

Expect `X-DID-BSV-Network: main`, HTTP 200 and a JSON object with `ok: true` and a numeric `height`. The reference backend returns 503 if it cannot obtain the height. This check can succeed while transaction, proof or spend queries fail.

Run the end-to-end check from a checkout with Node.js 22 or later and dependencies installed with `npm ci`. If you only have Docker, use the [manual HTTP examples](hosted-resolver.md#resolve-a-did) with your own base URL.

```sh
npm run check:resolver -- http://127.0.0.1:8080
```

The check reads health and compares three live lookups with [recorded mainnet results](../vectors/README.md). It expects 200 for an updated DID, 410 for a deactivated DID and 200 with `deactivated: true` for a historical version. It checks document contents, version IDs, transaction and block evidence, and confirmations. It prints timings and exits non-zero on failure. For remote checks, supply the HTTPS base URL. Test other networks with identifiers issued on those networks.

## Choose your chain source

The resolver follows spends of output 0. It checks transaction IDs, inputs, signatures, key changes and documents. It verifies inclusion of each mined transaction against a block header. A valid Merkle proof establishes inclusion under that header. It cannot show whether a later spend is missing from the index.

The bundled backend relies on WhatsOnChain for transactions, headers and spend records. For example, it accepts the spent-output endpoint's plain-text `Not Found` response with HTTP 404 as an unspent output. A generic HTML 404 is ambiguous and causes 503 on the default interface. Two instances with this same backend still depend on the same indexer.

For independent verification, implement the `ChainBackend` interface defined in `src/chain.ts` with your own transaction and spend index and independently validated headers. Pass that backend to `createServer` in your service entry point. The optional `forRequest` hook scopes cancellation and header reuse to one resolution. This repository supplies no overlay or second live source. Document the sources your service uses as described in the [resolution algorithm](../spec/did-bsv.md#6-resolution-algorithm).

## Diagnose pending revocations

Deactivation takes effect when the revocation is mined. [WhatsOnChain can omit the confirmation count](https://docs.taal.com/core-products/whatsonchain/transaction#get-by-transaction-hash) for an unmined transaction. A missing count alone cannot establish its status.

WhatsOnChain can also decline a transaction proof bundle (BEEF) with a specific HTTP 422 response for unconfirmed `OP_RETURN` outputs. The reference backend uses the raw transaction only for that response and only when all of these checks pass.

1. The spend lookup identifies the same transaction as unconfirmed. The transaction details show no block evidence and either zero or omitted confirmations.
2. The raw transaction ID matches and the reported input spends the exact previous output.
3. The proof endpoint returns HTTP 200 with JSON `null`.

The resolver then keeps the last mined state. An unrecognised refusal, contradictory evidence or a proof appearing during these checks results in 503 on the default interface. Retry with fresh evidence. Mined transactions still require a proof and matching header.

## Request limits

| Limit | Default |
|---|---|
| Complete resolution, including retries | 30 seconds |
| Maximum transactions in a DID history, including issuance | 10,000 |
| Each upstream attempt | 15 seconds |
| Each upstream response | 8 MiB after decompression |
| Retries for transport errors and HTTP 429, 502, 503 or 504 | Up to three, after 300, 800 and 2,000 ms. A `Retry-After` delay of up to ten seconds takes precedence. |
| Confirmed proofs kept in memory | Up to 64, each with at most 128 KiB of hex, keyed by transaction and block |

Library callers can adjust `ResolveOptions.timeoutMs` and `WhatsOnChainOptions.maxResponseBytes`. The server shares identical concurrent lookups and rechecks cached proofs against fresh evidence. It does not cache completed results.

## Operate in production

- **Browser access.** From version 0.2.2, any origin can read public identifier, method and property responses without credentials. The resolver answers CORS preflight requests locally. Forward `OPTIONS` and the CORS headers through your proxy. For a private deployment, enforce access controls and restrict origins at the proxy. The homepage and `/health` have no cross-origin read permission.
- **Protect the endpoint.** Terminate TLS at a trusted proxy, limit request rates and bound concurrency. Allow time for the resolver to return a controlled error before the proxy times out.
- **Protect lookup privacy.** The resolver logs route category, status and duration. Configure the proxy and monitoring tools to exclude identifiers, request bodies and credentials.
- **Keep results fresh.** Honour `Cache-Control: no-store` because deactivation can affect even a fixed `versionId`.
- **Monitor and roll back.** Schedule the end-to-end check within your provider quota. Alert on repeated failures, stalled height or rising latency. Record the source revision, package version and image digest. Keep a known working image for rollback. The process handles `SIGTERM` for shutdown.

Before switching traffic, run the [migration checks](compatibility.md). For a DIF deployment, use the [tested driver settings](dif.md).
