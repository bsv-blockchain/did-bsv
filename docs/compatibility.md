# Compatibility and upgrades

The 1.0 release candidate keeps the same DID, four transaction kinds, output position, signing digest and version identifiers. A DID is the issuance transaction ID. Moving to another compatible mainnet resolver does not require a new DID or the signing keys.

## Reading existing chains

The table describes the [default HTTP interface](../spec/did-bsv.md#7-resolver-http-interface). With `Accept: application/did-resolution`, a matching historical lookup after deactivation returns 410 with a null document. The [DIF profile](dif.md) also returns 410 and includes the selected document. Always check `deactivated` before relying on a key.

| History | Resolution |
|---|---|
| Valid issuance without a mined document | `404 issuedWithoutDocument` |
| Self-control with the same key twice or two keys | Two signatures still required to publish |
| DID v1 context alone, with the subject method listed or embedded for authentication | Read the original JSON without adding contexts or rewriting keys |
| Funding keeps both keys, followed by a jointly signed document | Either or both keys can rotate in the document |
| Funding changes only the signing holder's own key | Accept the handover only when that outgoing key signs funding and the next document retains both funding keys and carries both signatures |
| Mined funding awaiting publication | Last document with `pendingUpdate: true`. Neither holder can revoke alone while the two-signature output is outstanding |
| Verified unconfirmed revocation | Last mined document remains in force until the revocation confirms |
| Confirmed revocation | Current lookup returns 410. A matching historical lookup returns 200 with `deactivated: true` |
| Malformed method transaction or unauthorised key change | Fail with `invalidDidData`, including for historical lookups |
| Incomplete evidence or inconsistent source data | Fail with `serviceUnavailable`. Never infer an active DID from a failed lookup |

For new updates keep both outgoing keys on the funding output and rotate on publication. This lets both holders approve the final document with their existing keys. The alternative handover above is a read compatibility rule. It does not allow either holder to replace the other holder's key alone. The first document retains the issuance keys.

## Changes from resolver 0.1.0

The previous resolver checked that a document was a JSON object. The new reader checks the binding to the DID and script key, the verification relationships and the authorisation of each transition. Malformed histories that previously returned 200 can now return 502. A failed lookup for a later transaction now produces 503 instead of allowing a stale answer. The alternative handover is covered with synthetic histories. No change to a recorded public result is expected. A difference on any previously conforming chain requires assessment under the [versioning policy](../CONTRIBUTING.md) before release.

For detached funding transactions, pass the original `did` to the document builder. To rotate keys, [attach the previous document transaction](producing.md#update-or-rotate) before preparing, signing or finalising the update. External signers must supply low-S signatures. These producer checks do not change the interpretation of mined signatures. If you supplied protected fields through `extra`, use the dedicated arguments or supply a complete conforming document instead. A newly created document can have different context bytes and therefore a different version ID from one produced by an older builder.

## Known limitation in 0.2.0

An inline JSON-LD context can define a public term whose name resembles a private key field. For example, `{"privateKeyJwk": "urn:example:privateKeyJwk"}` inside `@context` declares a term without supplying a key. Resolver 0.2.0 can reject this declaration with `invalidDocument`. Include histories with inline contexts in migration checks.

## Before switching a deployment

1. Run the offline tests and compare the three [mainnet examples](../vectors/README.md) through both services. Include the original version of the rotated DID and a version of the deactivated DID.
2. Compare the DID, document, version, deactivation flag and evidence transaction. Heights and confirmations change. Check that both services use the same network, and review their header and spend sources.
3. Test a representative sample of your own public histories locally. Older resolver builds could return arbitrary JSON objects or follow an index entry without checking the spend. A previously successful response alone is insufficient evidence of validity. Investigate discrepancies against the original transactions before switching.
4. Use `versionId` for history. An explicit `versionTime` query now fails instead of silently returning a different version. Recheck current status before relying on any historical key.

The fixtures demonstrate specific histories. They cannot establish compatibility with every identifier ever issued. Report a discrepancy using a minimal synthetic chain or a public vector with permission. Keep private keys, personal data and private service credentials out of reports.
