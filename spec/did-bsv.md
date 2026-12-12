# The did:bsv DID Method

Version 1.0, release candidate. Maintained by the BSV Association.

## Abstract

This document specifies `did:bsv`, a Decentralized Identifier method whose verifiable data registry is the BSV blockchain. A `did:bsv` identifier is the transaction id of an issuance transaction. The DID document is recorded in a transaction chain, with each transaction spending output 0 of its predecessor. Creation, updates and deactivation form an ordered history protected against double spending and timestamped by the blocks that contain them. A resolver reconstructs the current document by walking that chain and verifies each transaction under simplified payment verification. The method is described from the transactions that carry it on BSV mainnet, so that producers and resolvers agree on it without reference to any one implementation.

## Status

This is the release candidate for version 1.0 of the `did:bsv` method specification. It will be declared final once the text has been reviewed outside its authors. It is maintained in the companion repository, which also holds the mainnet vectors, the conformance tests and the reference resolver. Changes are made by pull request to that repository; a change that alters how an existing transaction is read is a new major version.

The companion repository contains three mainnet histories covering all four transaction kinds. Tests replay the original documents and expected resolution results, recompute the signatures and check inclusion proofs. Synthetic histories exercise additional authorisation, document and failure cases, including the compatibility rule in section 5.3. These examples establish specific properties of the method. They cannot establish that all historical software produced conforming transactions. Section 8 is informative.

This specification and the companion repository are published under the Apache License, Version 2.0. The BSV Association asserts no patent or trademark claim over the method.

## Conformance

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, and MAY are to be interpreted as described in RFC 2119 and RFC 8174 when, and only when, they appear in capitals. A conforming resolver implements sections 1 to 7 and reproduces each companion vector on its recorded chain, allowing for changes to height and confirmation count. A conforming producer follows sections 1 to 5 when writing new transactions. An optional HTTP profile does not change the interpretation of a transaction.

## Terminology

Terms from DID Core, such as DID, DID document, DID subject, DID controller, verifiable data registry, DID resolver and DID resolution, have the meanings given there. The following terms are specific to this document.

- **Issuance transaction.** The transaction whose id is the method-specific identifier. It creates the DID and carries no document. Section 3.1.
- **Document transaction.** A transaction that carries a version of the DID document in output 0 and spends an issuance or funding output with both signatures. Section 3.2.
- **Funding transaction.** A transaction that adds funds to a chain without changing the document, and whose two-of-two output requires both keys on the document transaction that follows. Section 3.3.
- **Revocation transaction.** A transaction that deactivates the DID permanently with an unspendable output. Section 3.4.
- **Chain.** The sequence of transactions from the issuance to the current tip, each spending output 0 of the one before.
- **Tip.** The last mined transaction in a chain. Its output 0 is unspent unless it is a revocation.
- **Subject key.** The compressed secp256k1 public key named first in a DID output's locking script, held by the DID subject or on its behalf.
- **Controller key.** The compressed secp256k1 public key named second in a DID output's locking script, held by the party that created the DID.
- **Identity code.** The second push of a DID output's `OP_RETURN` payload, a string the producer chooses to identify the controller deployment that created the DID.
- **Producer.** Software that constructs and broadcasts DID transactions on behalf of a controller.
- **SPV.** Simplified payment verification: proving that a transaction is in a block by checking its merkle path against the block header.
- **BEEF.** Background Evaluation Extended Format, the serialisation in which the reference resolver fetches a transaction together with its merkle path.

## 1. DID syntax

The method name is `bsv`. The method-specific identifier is the transaction id of the DID's issuance transaction, written as 64 lowercase hexadecimal characters in the conventional displayed byte order.

```
did-bsv = %s"did:bsv:" 64HEXDIGLOWER
HEXDIGLOWER = DIGIT / %x61-66
DIGIT = %x30-39
```

A resolver MUST reject an identifier containing uppercase hexadecimal digits, a method-specific identifier of any other length, or a DID path. A fragment identifies a part of the document and is handled per DID Core. The `versionId` query parameter is defined in section 7.

Example: `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2`.

## 2. Verifiable data registry

The registry is the BSV blockchain, that is, BSV mainnet. The identifier carries no network marker: a resolver serves exactly one network and MUST say which, and a deployment on a test network is for development only, since it resolves nothing issued on mainnet and nothing it issues is a `did:bsv` in the sense of this document. A DID is recorded as a chain of transactions. Every transaction in the chain MUST carry its DID payload in output 0, and every transaction after the first MUST spend output 0 of its predecessor. On a given accepted chain each output has at most one confirmed spend. A revocation ends the history with an unspendable output. Four kinds of transaction exist: issuance, document, funding and revocation.

Every DID output carries an `OP_RETURN` payload whose first push is the six-byte marker `BSVDID` and whose second push is the identity code, a string the producer chooses to identify the controller that created the DID. The identity code MUST be a non-empty UTF-8 string in every transaction of a chain. It SHOULD be the same throughout a chain and SHOULD be unique to a controller deployment. No registry of identity codes exists; uniqueness is by convention.

The two public keys that control a DID are the subject key and the controller key, both compressed secp256k1 points of 33 bytes. They appear in that order in every locking script that names them. A DID whose subject is its own controller MAY list the same key twice or two keys that the one holder controls; either way the holder supplies both signatures where both are required.

## 3. Transactions

Scripts are written as opcodes and pushes. Angle brackets denote a data push. Each push MUST be complete and use the shortest length prefix for its byte count. The threshold and key count MUST match the indicated opcodes exactly. Only issuance permits additional pushes after the indicated payload. Satoshi values quoted in the worked examples are the values the Association's producer chose, not requirements: an output need only carry enough to fund the fee of the transactions that will spend it.

### 3.1 Issuance

The issuance transaction creates the DID. Its txid becomes the method-specific identifier. It MUST have an output 0 with this locking script:

```
OP_2 <subjectKey> <controllerKey> OP_2 OP_CHECKMULTISIG
OP_RETURN <"BSVDID"> <identityCode> OP_1
```

The threshold is two of two. The kind indicator is the opcode `OP_1` (byte `0x51`), not the character `1`. A producer MAY add further pushes after the kind indicator; a resolver MUST ignore them. The transaction MAY have other inputs and outputs; only output 0 is part of the DID.

Worked example: `665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2` is the issuance of the identifier `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2`. Its output 0 carries 300 satoshis under `OP_2 <03cd35…> <037869…> OP_2 OP_CHECKMULTISIG OP_RETURN "BSVDID" "bsva" OP_1`, with the subject key first and the controller key second.

### 3.2 Document

A document transaction publishes a version of the DID document. Its input 0 MUST spend output 0 of an issuance or funding transaction. Both of those outputs are two of two, so every document carries the signatures of both keys. A document transaction that spends a document output directly is not valid under this method; section 5.3 explains why and section 6 says how a resolver treats one. It MAY have further inputs to pay the fee, as the reference transactions do. Its output 0 MUST have this locking script:

```
OP_1 <subjectKey> <controllerKey> OP_2 OP_CHECKMULTISIG
OP_RETURN <"BSVDID"> <identityCode> <document>
```

The threshold is one of two. The third push is the DID document as UTF-8 JSON text, pushed with the minimal encoding for its length: `OP_PUSHDATA2` at the sizes documents have in practice, `OP_PUSHDATA4` above 65,535 bytes. The keys MUST equal the keys of the transaction being spent, except where section 5.3 rotates them.

Worked example: `ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019` spends the issuance above with two signatures and a second input for the fee, and carries 300 satoshis under a one-of-two lock followed by the 692-byte document.

### 3.3 Funding

A funding transaction is the first half of every update. It spends the current document's output 0, which is one of two, so either keyholder can publish it alone, and it brings in the funds the update needs. One of its inputs MUST spend output 0 of a document transaction and another MUST supply funds. Its output 0 MUST have this locking script:

```
OP_2 <subjectKey> <controllerKey> OP_2 OP_CHECKMULTISIG
OP_RETURN <"BSVDID"> <identityCode> OP_2
```

The threshold is two of two, so the document transaction that spends it requires both keys. The kind indicator is the opcode `OP_2` (byte `0x52`).

Worked example: `60673adfced71cdfbc5e65ff26d3766c9d90c9dc26e6d1f025305067841df183` spends the document above with the subject's signature alone, carries 300 satoshis under a two-of-two lock, and is in turn spent by the document `183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75` with both signatures.

### 3.4 Revocation

A revocation transaction deactivates the DID permanently. Its input 0 MUST spend output 0 of a document transaction. Its output 0 MUST have a value of zero satoshis and this locking script:

```
OP_FALSE OP_RETURN <"BSVDID"> <identityCode> OP_3
```

`OP_FALSE` first makes the output provably unspendable, so the chain cannot continue. The kind indicator is the opcode `OP_3` (byte `0x53`).

Worked example: `1a0cf574ecd9499ff96649d722b60ced3275b962ebad82d317cf17338045a0ac` revokes `did:bsv:7a3d5be4f0cbafa185de4f3f9169d9e5658ddc68e463a29426839788c1d073be` by spending its document transaction `af2de49132bcc246005a08837db741cbfe0a2d8e73d1c05a0474106e1836e635` with the subject's signature alone.

### 3.5 Signing

Spending a DID output requires signatures over the BIP143-style preimage used on BSV, with the following fixed choices. A producer MUST follow them; a verifier can check them against any mainnet document transaction.

- The sighash type is `SIGHASH_ALL | SIGHASH_FORKID`, byte `0x41`, appended to each DER signature.
- The scriptCode is the entire locking script of the output being spent, including `OP_RETURN` and every push after it. Truncating at `OP_RETURN` produces a signature that does not verify.
- The digest signed is the double SHA-256 of the preimage. Implementations whose signing primitive applies one SHA-256 itself, as the BSV TypeScript SDK's does, MUST hand it the single SHA-256.
- Under `OP_CHECKMULTISIG` the unlocking script is `OP_0` followed by the signatures in the order of the keys: the subject's signature first, then the controller's. A one-of-two spend supplies `OP_0` and one signature.

The conformance test `spendDigest` in the companion repository recomputes this digest for the input 0 of `ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019` and verifies both mainnet signatures against it, and shows that the truncated scriptCode does not verify. The producer library in the same repository signs with these rules, and its tests run every spend it produces through a script interpreter.

## 4. DID document profile

The payload MUST be a UTF-8 JSON object. The following checks are local and require no retrieval of URLs in the document.

- The `id` MUST equal the bare DID derived from the issuance transaction. The first or only `@context` value MUST be `https://www.w3.org/ns/did/v1`. New producers SHOULD include `https://w3id.org/security/suites/jws-2020/v1` after it to define `JsonWebKey2020` and `publicKeyJwk`. Additional contexts are URLs or context objects. A resolver MUST accept the original DID context alone and MUST NOT add or rewrite contexts during resolution. JSON-LD consumers should check that the terms they use are defined before processing such documents.
- At least one verification method MUST bind the first script key. The subject method MUST be listed in `verificationMethod` or embedded in `authentication`. Other methods can also be embedded in the relationship that uses them. Each definition MUST have a unique URI identifier (a fragment resolves against the DID), a DID as its `controller`, type `JsonWebKey2020` and one public key in `publicKeyJwk`. Its `kty` is `EC`, `crv` is `secp256k1`, and `x` and `y` MUST each decode from canonical unpadded base64url to 32 bytes. The pair MUST be a point on that curve. A verifier compares the compressed point with the script key.
- `authentication` MUST be a non-empty array. Each entry in it or another verification relationship MUST embed a method or reference one defined in the document's `verificationMethod` array. A key authorised for one purpose is not automatically authorised for another.
- If a different party controls the DID, the top-level `controller` MUST identify that party by a `did:bsv`, either directly or in a non-empty array of such DIDs. The subject key of the controlling DID MUST match the second script key for the version being relied upon. A relying party acting on this property SHOULD resolve the controller separately and verify the match and status. The reference resolver checks the identifier syntax only. It cannot verify custody. For self-control, `controller` SHOULD be omitted.
- Other DID Core properties and extensions MAY be present. A producer MUST NOT publish private key material or personal data. A resolver MUST reject secret key parameters in a JWK. Implementations cannot reliably recognise every secret in arbitrary text.

The resolver checks the local profile before returning a document. A successful lookup does not authenticate an organisation, validate a credential or establish the meaning of an extension.

The current document of the reference identifier above, as the second document transaction carries it:

```json
{
  "@context": "https://www.w3.org/ns/did/v1",
  "id": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2",
  "controller": "did:bsv:0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9",
  "verificationMethod": [{
    "id": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2#subject-key",
    "type": "JsonWebKey2020",
    "controller": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2",
    "publicKeyJwk": { "kty": "EC", "crv": "secp256k1", "x": "o04klv0dH-PGmYbu5aEDXmulc2vS64DNrsWxw2ZOPfU", "y": "XhoYnB43PIWoVAZG1dxgnz3aHISla96LFxU72B_zC3A" }
  }],
  "authentication": ["did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2#subject-key"]
}
```

## 5. Operations

### 5.1 Create

A controller creates a DID by broadcasting an issuance transaction, waiting for its txid, and then broadcasting a document transaction that spends it with both signatures. The DID exists once the issuance is mined; it resolves once the document is mined. The two cannot be atomic, because the document names the DID and the DID is the issuance txid. If publication fails, check whether the transaction was accepted before retrying. While the original issuance output remains unspent, the producer MUST use it for the first document of that DID. A second issuance would create another DID. The Association's controller identifier `did:bsv:0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9` is self-controlled: its issuance names the one key in both slots and its document `cb37159611ac247c703ed024469bedf90435dfaf5d0cc59a18441e4fa0922aff` is signed twice by that key.

A self-controlled DID may list one key in both slots of its scripts, as that identifier does, and then supplies two signatures from that key wherever both are required. Because the slots must still both be filled, a producer acting for a subject that holds no key MAY hold both keys and MUST then say so by naming itself in `controller`.

### 5.2 Read

Resolve the bare DID using section 6. To read an earlier document, select its transaction ID as described in section 7. Always check for subsequent deactivation.

### 5.3 Update

An update requires funding followed by publication. Either current keyholder can sign the funding transaction. For a new update the producer MUST retain both current keys in the same order on the funding output. The next document spends it with both signatures. Its output can keep or rotate either or both keys. The subject verification method and any controller claim MUST correspond to the new output. A holder who controls both keys supplies both signatures.

**Pending update.** Until the next document is mined, the last published document remains current. The funding output requires two signatures. Neither keyholder can unilaterally revoke or cancel a mined funding transaction. Both SHOULD agree on the next document and check access to the keys before funding. Failure to complete publication can leave the DID indefinitely at its last version.

**Reading a handover.** This rule applies regardless of block height or publication date. A resolver MUST also accept a change to exactly one key in funding when the outgoing key for that slot signed the funding spend. The unchanged key and the incoming key MUST sign the next document, which MUST preserve both funding keys in order. The outgoing holder authorised the handover, while the incoming pair authorised the document. This rule never authorises a holder to replace the other holder's key alone. Any other change at funding or a second change on that publication is `invalidDidData`. The initial document MUST preserve both issuance keys.

A document transaction that spends a document output directly is not an update. Because a document output requires only one signature, spending it directly could let either keyholder change the document or replace the other party's key without their approval. A conforming resolver reports a chain that contains one as `invalidDidData` with reason `directUpdate` (section 6). The spent tip cannot be spent again, so the DID is then frozen; its controller's remedy is a successor DID.

Worked example: `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2` was updated by the funding transaction `60673adfced71cdfbc5e65ff26d3766c9d90c9dc26e6d1f025305067841df183`, signed by the subject, followed by the document `183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75`, signed by the subject and the controller. That document rotates the subject key: its output names a new subject key and its payload lists the new verification method.

Previous versions remain on chain. A verifier checking a signature against an earlier version also needs evidence of when the signature was made and a policy for subsequent compromise or deactivation.

The DID is unchanged by any update. A document transaction's txid is the `versionId` of the version it carries.

### 5.4 Deactivate

While the unspent tip is a document, either holder can permanently deactivate the DID by signing a revocation transaction (section 3.4). A revocation cannot spend an issuance or funding output under this method. Deactivation takes effect on confirmation. The history remains available through the method interface in section 7.

## 6. Resolution algorithm

A resolver reads only transactions that have been mined. A transaction in the mempool is not part of a chain yet, and a spend by an unconfirmed transaction leaves the mined state in force.

1. Parse the DID and version selector (sections 1 and 7). Return `invalidDid` for a malformed request or `methodNotSupported` for another method.
2. Obtain the chain height and the transaction named by the DID. Return `notFound` for an unknown or explicitly unconfirmed issuance.
3. Check the requested transaction ID against the bytes. Verify the transaction's own merkle path at the reported block height against an accepted header. The height MUST be at or below the observed tip. Check the header hash and time against the block metadata. Repeat these checks for every mined transaction.
4. Read output 0 according to section 3. It MUST be an issuance output. Set this transaction as current with no document seen.
5. Walk the chain until an unspent output, an explicitly unconfirmed spend or a revocation is reached.
    1. Look up the spend of output 0. If unspent, stop. Otherwise obtain the named transaction. Its ID and the input referencing the exact previous outpoint MUST agree with the lookup. An explicitly unconfirmed spend ends the walk without changing the mined state.
    2. Verify inclusion as in step 3. Block heights MUST be non-decreasing. Transactions at the same height MUST agree on the block hash and time. Check the input position, previous output value and locking script, signature count, signing keys, order and scope (section 3.5). Check the exact output form, including zero value on revocation.
    3. A document MUST follow issuance or funding. Reject direct document updates with `directUpdate`. Verify key continuity and changes under section 5.3, then check the local document profile in section 4. Record the latest document and any requested version.
    4. Funding MUST follow a document and have another input in addition to the DID spend. Check the funding keys and signer as in section 5.3. Revocation MUST follow a document and terminates the walk. Reject any other transition. Otherwise make the spending transaction current and repeat.
6. Even for a historical lookup, finish checking the chain. Return the selected document or `notFound` if it was never published. Flag any subsequent deactivation or pending update.
7. Without a selector, return `notFound` if no document has been published. Otherwise return the last document and its current status under section 7.

A resolver MUST fail with `invalidDidData` for a malformed method transaction, an unauthorised transition or a proof that fails against an accepted header. Missing or contradictory source evidence, including a reported spend whose transaction cannot be obtained, MUST give `serviceUnavailable`. A failed lookup cannot establish that an output is unspent. A resolver MUST NOT silently fall back to an earlier document on either error.

A resolver MUST verify every DID transaction under SPV, and SHOULD obtain the block headers it verifies against independently of the source that supplied the transactions. SPV proves inclusion; it does not prove that no later spend exists. The resolver's answer therefore rests on the spend lookups of step 5.1 being complete, and a resolver MUST state in its documentation what it relies on for transactions, headers and spend state. A public indexer MAY be used for all three; a deployment serving relying parties SHOULD NOT depend on a single indexer for everything, and MUST say so where it does. A resolver MUST terminate on any input: an index that reports a spend cycle, or a chain longer than the resolver is prepared to walk, is reported as `invalidDidData`.

## 7. Resolver HTTP interface

A resolver exposes `GET /1.0/identifiers/{did}`. The DID MAY be percent-encoded. The optional `versionId` is a single document transaction ID in 64 lowercase hexadecimal digits. Repeated, conflicting or malformed selectors are invalid. The reference resolver rejects `versionTime` to avoid returning a current document for a time-based request. It ignores other unknown parameters.

**Default method response.** The established interface returns a JSON result envelope labelled `application/did+ld+json`. This is a compatibility convention of this method. Clients must read the enclosing metadata. The media type alone is insufficient to infer a bare DID document or support for all W3C HTTP bindings.

| Outcome | HTTP status | `didResolutionMetadata.error` |
|---|---|---|
| Current document or matching historical version | 200 | none |
| Deactivated, no version requested | 410 | `deactivated` |
| Identifier malformed | 400 | `invalidDid` |
| Another DID method | 501 | `methodNotSupported` |
| Unknown, unconfirmed, no document yet, or `versionId` not found | 404 | `notFound` |
| Chain contains a malformed or unverifiable transaction | 502 | `invalidDidData` |
| Chain source unavailable, incomplete or contradictory | 503 | `serviceUnavailable` |
| Resolver fault | 500 | `internalError` |

`didResolutionMetadata` carries `contentType` on 200 and 410, and `blockHeight`, the chain height at which the status was determined, when known and included in the result. It MAY carry `reason` with one of `unconfirmed`, `issuedWithoutDocument`, `notIssuance`, `notDidTransaction`, `unexpectedKind`, `directUpdate`, `documentNotJson`, `invalidDocument`, `invalidSpend`, `invalidKeyChange`, `spvFailed`, `chainCycle`, `chainTooLong`.

`didDocumentMetadata` identifies the selected document with `versionId` (its transaction ID) and `versionTime` (its block time). The `created` value is the issuance block time. For a selected update, `updated` is that update's block time. It is absent for the first document. On a current deactivation with no version requested, the selected document is the last one and `updated` is the revocation block time. Times are RFC 3339 in UTC with second precision.

The `method` object contains `transaction_id`, `transaction_raw` (hex) and `block` with `hash`, `blockheight`, `blocktime` and `confirmations`. These describe the selected document transaction, except that a current deactivation without a version request describes the revocation. A matching historical lookup retains the selected version's timestamps and transaction evidence even after revocation. Block height and confirmations describe the source's observed chain. The result does not contain a complete proof of the history.

The current status applies to historical results too. Metadata carries `deactivated: true` for a deactivated DID. The reference resolver adds `pendingUpdate: true` while the mined tip is funding.

**Optional result negotiation.** An explicit `Accept: application/did-resolution` selects the complete result format of the DID Resolution draft. The reference server adds `retrieved` and uses an error object with a W3C `type` URI. Invalid options return 400, unsupported time selection returns 501 and invalid documents or internal source failures return 500. Deactivation returns 410, `deactivated: true` and a null document, even for a matching historical version. Use the default interface to recover that document. This option implements result negotiation only. It makes no claim of full DID URL dereferencing support.

For the DIF driver, a separate compatibility option combines that Accept value with `X-DID-BSV-Profile: dif`. It retains the document on 410, omits a deactivation error and supplies `_http_code` on errors for forwarding. The reference server varies its response on both headers and sets `Cache-Control: no-store`.

`GET /1.0/methods` returns `["bsv"]` and `GET /1.0/properties` returns `{}`, for universal-resolver compatibility.

A complete response for an active DID, as the reference resolver returns it for `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2` after its update. `transaction_raw` is abbreviated here and is the full transaction hex in a real response; `blockHeight` and `confirmations` grow with every block.

```json
{
  "didDocument": {
    "@context": "https://www.w3.org/ns/did/v1",
    "id": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2",
    "controller": "did:bsv:0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9",
    "verificationMethod": [{
      "id": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2#subject-key",
      "type": "JsonWebKey2020",
      "controller": "did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2",
      "publicKeyJwk": { "kty": "EC", "crv": "secp256k1", "x": "o04klv0dH-PGmYbu5aEDXmulc2vS64DNrsWxw2ZOPfU", "y": "XhoYnB43PIWoVAZG1dxgnz3aHISla96LFxU72B_zC3A" }
    }],
    "authentication": ["did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2#subject-key"]
  },
  "didResolutionMetadata": {
    "contentType": "application/did+ld+json",
    "blockHeight": 974552
  },
  "didDocumentMetadata": {
    "versionId": "183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75",
    "versionTime": "2026-11-08T02:48:34Z",
    "created": "2026-11-08T02:48:34Z",
    "updated": "2026-11-08T02:48:34Z",
    "method": {
      "transaction_id": "183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75",
      "transaction_raw": "010000000283f11d8467503025f0d1e626dcc990...",
      "block": {
        "hash": "000000000000000009509ace898000f2dd90d32961646c26406b3fc92989952d",
        "blockheight": 974552,
        "blocktime": 1794106114,
        "confirmations": 1
      }
    }
  }
}
```

A deactivated DID answers 410 with the last document in `didDocument`, `didResolutionMetadata.error` `deactivated`, and `didDocumentMetadata` carrying `deactivated: true`, the `versionId` of that document, `updated` from the revocation's block, and `method` describing the revocation transaction. The document is returned so that signatures made while the DID was active can still be checked against the keys it had; `deactivated: true` is the signal that nothing new should be accepted under it. An error answers with `didDocument` null, the error name in `didResolutionMetadata.error`, and an empty `didDocumentMetadata`.

## 8. Interoperability

### 8.1 Other resolvers

Any service that exposes the interface of section 7 can be substituted for another by changing a base URL. A resolver whose metadata departs from section 7 does not conform to this document, and a consumer SHOULD treat section 7, not any one implementation's output, as the contract. The companion vectors let a consumer check a resolver before relying on it.

### 8.2 BRC-202 did:key identifiers

BRC-202 describes an offline identifier derived from a wallet key. A `did:bsv` document can contain that public key. Reuse can link the identifiers and proves neither common legal identity nor continued control. Check the key purpose, version, current status and proof of possession independently.

### 8.3 The BSV unified identity profile

A separate identity profile may impose additional requirements on key derivation, infrastructure and trust. This method does not require a particular resolver operator. The reference backend obtains transaction data, headers and spend status from WhatsOnChain. The distribution does not include an overlay node or an independent header service. Method conformance alone does not establish conformance to another profile.

## 9. Security considerations

### 9.1 Authority and key management

The issuance transaction ID commits to its serialised bytes using double SHA-256. A producer MUST use fresh inputs and secure key generation. Replaying identical issuance bytes identifies the same DID. Producing the same identifier from different bytes would require a hash collision or second preimage. The identifier has no network discriminator. Applications MUST isolate test networks from mainnet.

The network evaluates the locking script when an output is spent. On BSV the multisignature check precedes the payload. A resolver MUST independently check the prefix and the method signatures in section 3.5. The ECDSA signatures over the full previous script, outpoints, values and new outputs authenticate publication, changes to the document and revocation. The document has no additional mandatory detached signature. Inclusion by itself establishes neither method validity nor authority to issue credentials.

A document output allows either holder to revoke or start funding. One malicious or compromised holder can deny service by making an invalid spend or leaving funding incomplete. A resolver MUST reject a non-conforming spend, even if mined. The old output is spent and the method provides no rollback. A funding handover requires the signature of the holder being replaced. A second change at publication is forbidden in that case. Two key slots can be held by one custodian. Separate keys alone cannot establish separate people, informed consent or independent custody.

Signers SHOULD authenticate their counterparty, inspect the full transaction, check the fees and replacement keys and keep private keys in separate protected stores with tested backups. Key rotation needs cooperation. A lost key can block future updates. The remaining holder can revoke only from an unspent document. Loss of both keys, or loss of a repeated key, can make recovery impossible. Issuing a successor creates a different DID and requires a separate trust decision. There is no automatic recovery or algorithm migration if secp256k1 or SHA-256 becomes unsuitable.

### 9.2 Source integrity and freshness

The BSV peer network orders spends. A resolver may connect to that network through a single indexer. A fraudulent or isolated source can provide a stale fork, omit a spend or replay an old result. A merkle path authenticates inclusion relative to a header. It proves neither the header's place in the chain with the most cumulative work nor the absence of a later spend. Operators SHOULD independently validate header chains and compare spend indexes. Two resolvers using the same indexer share a failure mode. A chain reorganisation can change a result. Applications SHOULD set a confirmation policy appropriate to the decision and recheck status before acting.

Use authenticated, encrypted transport between clients, resolvers and remote sources to mitigate eavesdropping, message insertion, modification and man-in-the-middle attacks. Deletion, censorship or network partitions can delay a revocation. Missing evidence MUST NOT be treated as success. Limit the age of responses, bind them to the requested DID and version and verify status even on an HTTP 200. Historical keys alone cannot establish the time of a signature. Block timestamps are approximate and MUST NOT be used as qualified timestamps. A verifier of a fresh authentication proof SHOULD require a challenge and audience binding to prevent replay.

### 9.3 Availability and external resources

A short query can amplify into many index lookups, signature checks and proof downloads. Each update adds two transactions and increases storage and validation work for peers. Transaction fees raise the cost of writing long histories but do not bound read traffic. Implementations SHOULD bound request duration, response bytes, concurrency and path length, rate-limit clients and combine identical in-flight requests. An incomplete walk MUST NOT return its last observed document as current.

Treat documents as untrusted input. Authenticate service endpoints independently. Neither the DID nor its signatures guarantee an endpoint's contents or continued ownership. Resolvers SHOULD avoid retrieving remote contexts and service URLs during resolution. Consumers processing JSON-LD SHOULD pin trusted contexts, restrict network destinations and bound processing. Protect credentials in logs, outbound requests and error messages.

## 10. Privacy considerations

The public ledger enables surveillance and secondary use. Issuance, historical keys, controller claims, services, fees and update times can identify or correlate people even after rotation or deactivation. Revoking a DID cannot erase earlier data. A producer MUST NOT publish personal data, secrets or reversible encodings of them. Hashing a predictable value can still allow identification. Keep sensitive assertions off chain with access controls, retention limits and a way for affected people to inspect and correct them.

Use separate keys for contexts that require separation. Reused controllers, identity codes, fee inputs, change addresses and service URLs can still link DIDs. Avoid personal endpoints and unnecessary identifiers. Public services can attract unsolicited traffic. Use access control and rate limits. A controller claim or a shared key can lead to misattribution. Check authority separately before associating a DID with a person or organisation.

A resolver, its indexer and intermediaries may observe the DID, source address and timing of a request. Even encrypted transport exposes some traffic patterns. Limit disclosure by operating trusted infrastructure, minimising logs, restricting access and deleting retained query data promptly. A compromise of cached responses or logs can expose relationships that are absent from the ledger. Self-hosting the resolver alone still discloses queries to its upstream indexer.

Explain the permanence of publication, the limits of revocation and the risks of key loss before enrolment. Offer ways to contest incorrect associations and to use a successor identifier. Avoid excluding people solely because an external resolver is unavailable or because they cannot operate a wallet. A service can defer a decision without treating a failed lookup as proof of invalid identity.

## 11. History and acknowledgements

The BSV Association maintains this specification and the companion implementation. The mainnet examples illustrate all four transaction kinds. Additional tests cover the read compatibility rules and error cases with synthetic data.

## 12. References

- Decentralized Identifiers (DIDs) v1.0, W3C Recommendation, 2022. https://www.w3.org/TR/did-core/
- DID Resolution, W3C. https://www.w3.org/TR/did-resolution/
- DID Extensions, W3C. https://www.w3.org/TR/did-extensions-methods/
- RFC 5234 and RFC 7405, ABNF and case-sensitive string literals.
- RFC 3552 and RFC 6973, security and privacy considerations.
- RFC 2119 and RFC 8174, key words for use in RFCs.
- RFC 7515, JSON Web Signature, section 2 for base64url.
- BRC-202, Identity-Key Decentralized Identifiers. https://github.com/bsv-blockchain/BRCs/blob/master/peer-to-peer/0202.md
- BSV Unified Identity proposal. https://github.com/bsv-blockchain/identity
- Companion repository with vectors, conformance tests and the reference resolver. https://github.com/bsv-blockchain/did-bsv
