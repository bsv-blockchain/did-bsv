# Use the hosted resolver

The BSV Association serves the same mainnet resolver at [did.bsvblockchain.com](https://did.bsvblockchain.com/) and [did.bsvb.net](https://did.bsvb.net/). Choose either base URL. Both names point to one service and share its dependencies. The root page shows the running version.

**You can change resolvers without changing your DID.** A compatible mainnet resolver reads the same public transaction history. There is no transfer transaction, reissue or key exchange. You can also [run your own resolver](self-hosting.md).

## Resolve a DID

Try these [public mainnet examples](../vectors/README.md) in a shell with `curl`. The first DID has been updated. The second has been deactivated.

```sh
base=https://did.bsvblockchain.com
active=did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
revoked=did:bsv:7a3d5be4f0cbafa185de4f3f9169d9e5658ddc68e463a29426839788c1d073be
version=af2de49132bcc246005a08837db741cbfe0a2d8e73d1c05a0474106e1836e635

curl -sS -i "$base/1.0/identifiers/$active"
curl -sS -i "$base/1.0/identifiers/$revoked"
curl -sS -i "$base/1.0/identifiers/$revoked?versionId=$version"
```

The default response contains the document in `didDocument`, its version and current status in `didDocumentMetadata`, and the resolution outcome in `didResolutionMetadata`. Check the HTTP status **and** the metadata.

| Request | HTTP | What to look for |
|---|---|---|
| Current active DID | 200 | The latest mined document and its `versionId`. |
| Current deactivated DID | 410 | The last document, `deactivated: true` and the revocation transaction in `method.transaction_id`. |
| Published version of that deactivated DID | 200 | The requested document and its transaction, with `deactivated: true` still set. |

A `versionId` is the transaction ID of a published document. The issuance, funding and revocation IDs cannot select a document. A successful historical lookup can help verify an earlier signature. For new authentication, resolve the current DID and check that it is active and authorises the key.

These examples use the [default HTTP interface](../spec/did-bsv.md#7-resolver-http-interface). With `Accept: application/did-resolution`, both deactivated lookups return 410 and a null document. The [DIF driver profile](dif.md) retains the selected document on 410.

## Handle pending changes and failures

- **Update in progress.** Once funding is mined, the last document remains current with `pendingUpdate: true` until the replacement document is mined.
- **Revocation awaiting confirmation.** A verified [unconfirmed spend](self-hosting.md#diagnose-pending-revocations) leaves the last mined document in force. The resolver does not use `pendingUpdate` to signal a pending revocation.
- **HTTP 502 or 503 on the default interface.** A 502 indicates invalid DID data or a failed proof. A 503 means the resolver could not establish a result. Never treat a failed lookup as evidence that a DID is active. Honour `Cache-Control: no-store` even for historical queries.

## Switch services

The hosted service uses WhatsOnChain for transactions, block headers and spend lookups. Both hostnames depend on the same source and can fail together. For independent checks, choose a resolver with a separate source of chain data.

1. Confirm the new resolver serves mainnet. The reference resolver returns `X-DID-BSV-Network: main`. The DID itself contains no network marker.
2. Repeat the examples with the new `base`. Compare documents, version IDs, deactivation flags and transaction IDs. Block heights and confirmation counts can advance between requests.
3. Run the [migration checks](compatibility.md) with your own histories. Then change the base URL in your application, keeping the DID and any version selector intact.
