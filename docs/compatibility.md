# Compatibility and upgrades

**You can keep an existing DID when changing resolvers.** The method still derives the identifier from the issuance transaction and follows output 0. The four transaction kinds, signing digest and document version identifiers are unchanged. Switching providers requires no signing keys.

The three [recorded mainnet histories](../vectors/README.md) resolve to the same documents and statuses with resolvers 0.2.0 and 0.2.1. Other histories can return a different result under stricter validation. Test the histories your application depends on before changing providers or upgrading from 0.1.0.

## Reading existing chains

The table describes the [default HTTP interface](../spec/did-bsv.md#7-resolver-http-interface). With `Accept: application/did-resolution`, a matching historical lookup after deactivation returns 410 with a null document. The [DIF profile](dif.md) also returns 410 and includes the selected document. Always check `deactivated` before relying on a key.

| History | Resolution |
|---|---|
| Valid issuance without a mined document | HTTP 404 with `notFound` and reason `issuedWithoutDocument` |
| Self-control with the same key twice or two keys | Two signatures still required to publish |
| DID v1 context alone, with the subject method listed or embedded for authentication | Read the original JSON without adding contexts or rewriting keys |
| Funding keeps both keys, followed by a jointly signed document | Either or both keys can rotate in the document |
| Funding changes only the signing holder's own key | Accept the handover only when that outgoing key signs funding and the next document retains both funding keys and carries both signatures |
| Mined funding awaiting publication | Last document with `pendingUpdate: true`. Funding must be spent by a document before revocation becomes possible |
| Verified unconfirmed revocation | Last mined document remains in force until the revocation confirms |
| Confirmed revocation | Current lookup returns 410. A matching historical lookup returns 200 with `deactivated: true` |
| Malformed method transaction or unauthorised key change | Fail with `invalidDidData`, including for historical lookups |
| Incomplete evidence or inconsistent source data | Fail with `serviceUnavailable`. Never infer an active DID from a failed lookup |

For new updates keep both outgoing keys on the funding output and rotate on publication. This lets both holders approve the final document with their existing keys. The alternative handover above is a read compatibility rule. It does not allow either holder to replace the other holder's key alone. The first document retains the issuance keys.

## Changes from resolver 0.1.0

### Resolver clients

| Change | What clients should do |
|---|---|
| Document, signature and transition checks are stricter. A malformed history can change from 200 to 502. | Inspect `didResolutionMetadata.reason` and verify the disputed transaction. An earlier successful lookup alone cannot establish validity. |
| Missing or inconsistent source evidence can now return 503. | Retry with fresh evidence or use an independent provider. Suspend decisions that require a current document. |
| Time-based queries are rejected. | Use a document transaction ID as `versionId`. A response's `versionTime` is a block timestamp and can be shared by multiple versions. |
| Optional HTTP profiles differ on deactivation and errors. | Check [section 7.4](../spec/did-bsv.md#74-optional-response-profiles) before changing `Accept` or connecting a DIF driver. |

### Producers and signers

- Supply the original `did` when building from a detached funding transaction. To rotate keys, [attach the previous document transaction](producing.md#update-or-rotate) before preparing, signing or finalising the update.
- External signers must supply low-S signatures. This is a producer check. It does not change the interpretation of mined signatures.
- Use dedicated arguments for protected document fields. The builder rejects attempts to replace them through `extra`.
- New documents can contain additional context bytes. Record the final signed document transaction ID. The resolver preserves the context of each existing document.

The funding handover rule has synthetic test coverage. A difference on a previously conforming history requires assessment under the [versioning policy](../CONTRIBUTING.md) before release.

## Inline context terms in 0.2.1

An inline JSON-LD context can name a public term that resembles a private key field. For example, `{"privateKeyJwk": "urn:example:privateKeyJwk"}` inside `@context` declares a term without supplying a key. Resolver 0.2.0 could return HTTP 502 with `invalidDocument` for an otherwise valid history containing this declaration.

Resolver 0.2.1 recognises a direct [URN assigned name](https://www.rfc-editor.org/rfc/rfc8141.html#section-2) as a string or as the `@id` of a term definition. It preserves the signed document. This exception applies only to inline term definitions and excludes optional URN components. Nested key material still fails validation. The producer continues to reject private key fields before signing.

During migration, check the current document and a historical version. Compare the original context, version ID and current deactivation status. No affected mainnet example is known. The regression test uses a signed synthetic history.

## Before switching a deployment

1. Confirm both resolvers use the same network and HTTP profile. Check whether their transaction, header and spend sources are independent.
2. Compare the three [public histories](../vectors/README.md) on each service. Include the first version of the rotated DID and a historical version of the deactivated DID. The [hosted examples](hosted-resolver.md#resolve-a-did) show the expected fields.
3. Match document contents, DID, version, status flags and evidence transaction. A more recent chain height can change confirmation counts. Investigate any difference in the block hash or selected transaction.
4. Test a representative sample of your own histories locally, including inline contexts and key handovers where applicable. Recheck the current status before using a key.

The fixtures demonstrate specific histories. They cannot establish compatibility with every identifier ever issued. Report a discrepancy using a minimal synthetic chain or a public vector with permission. Keep private keys, personal data and private service credentials out of reports.
