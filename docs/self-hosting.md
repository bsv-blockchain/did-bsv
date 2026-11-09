# Self-hosting the resolver

Anyone can run a `did:bsv` resolver. The method's security rests on every relying party being able to, and the BSV unified identity profile asks that resolution never depend on a single operator. This page is for the person running a second one.

## What the service is

A single Node process. It takes `GET /1.0/identifiers/{did}`, walks the DID's transaction chain, verifies each transaction's merkle path against block headers, and returns a DID resolution result. It holds no state between requests and needs no database. The full contract, including every status code and metadata field, is section 7 of the [specification](../spec/did-bsv.md).

## Running it

With Node 22 or later:

```sh
npm ci
npm run build
PORT=8080 npm start
```

With Docker:

```sh
docker build -t did-bsv .
docker run -p 8080:8080 -e WOC_API_KEY=... did-bsv
```

Check it:

```sh
curl localhost:8080/health
curl localhost:8080/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | TCP port to listen on. |
| `WOC_NETWORK` | `main` | WhatsOnChain network: `main`, `test` or `stn`. Every did:bsv identifier in use is on `main`. |
| `WOC_API_KEY` | unset | A WhatsOnChain API key, sent as the `Authorization` header. Without one the public rate limit applies. A request WhatsOnChain refuses with HTTP 429 is retried up to three times with short waits before the resolver answers 503, which is enough for light use on a shared egress address and not for a busy service. |

## What the service depends on

The chain backend supplies three things: a transaction as BEEF, which carries the merkle path; the block a transaction is in; and which transaction, if any, spends a given output. The shipped backend takes all three from the WhatsOnChain API, and the SDK verifies merkle roots against block headers WhatsOnChain serves. That is one operator for both transactions and spend state, which the specification's section 6 asks an operator to state plainly, so here it is. The BSV unified identity profile goes further and requires that its normative resolution path not depend on a single public indexer; the hosted instance does not meet that requirement yet. A backend over an overlay node or a self-run node implements the same four-method interface in `src/chain.ts` and removes the dependency for both.

Resolution of one DID costs three to five WhatsOnChain calls per transaction in its chain and takes a few seconds. Each call is abandoned after fifteen seconds and reported as 503, so a stalled upstream cannot hold a request open. The service does not cache. Put a cache in front of it if you serve many readers; results for a given `versionId` never change, and the current document changes only when a new transaction is mined.

## Using it from a universal resolver

A DIF universal resolver routes `did:bsv` to a driver by pattern. Point the pattern at this service directly, since its paths are the driver contract:

```json
{ "pattern": "^did:bsv:", "url": "http://did-bsv:8080/" }
```

## Operating notes

The root path serves a short HTML page that names the endpoints and links to this documentation, for anyone who opens the service in a browser. The process logs one JSON line per request to stdout and errors to stderr. It exits cleanly on `SIGTERM`. `/health` returns 200 with the current chain height when the backend answers and 503 when it does not, so it doubles as a backend check. Nothing in the service writes to disk.
