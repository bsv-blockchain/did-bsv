# The did:bsv DID Method

Version 1.0, release candidate. Maintained by the BSV Association.

## Abstract

This document specifies `did:bsv`, a Decentralized Identifier method whose verifiable data registry is the BSV blockchain. A `did:bsv` identifier is the transaction id of an issuance transaction. The DID document is carried in a chain of transactions that follow it, each spending output 0 of the one before, so that creation, every update, and deactivation form a single ordered, double-spend-protected, block-timestamped history. A resolver reconstructs the current document by walking that chain and verifies each transaction under simplified payment verification. The method is described here exactly as it exists on BSV mainnet, so that every identifier issued before this document keeps resolving under it.

## Status

This is the release candidate for version 1.0 of the `did:bsv` method specification. It will be declared final once the text has been reviewed outside its authors. It is the specification referenced by the `bsv` entry in the W3C DID extensions registry and is maintained in the companion repository, which also holds the mainnet vectors, the conformance tests and the reference resolver. Changes are made by pull request to that repository; a change that alters how an existing transaction is read is a new major version.

The conformance tests pin the following against the mainnet transactions in the companion `vectors/` directory: the identifier syntax of section 1; the output scripts of sections 3.1 to 3.4 as they appear on mainnet in the Association's reference identifiers; the signing rules of section 3.5, by recomputing the digest of a mainnet document spend and verifying both of its signatures; the resolution algorithm of section 6, against every vector and against synthetic chains for each error case; and the status codes and metadata of section 7. The document profile of section 4 is described from the documents on mainnet and is not enforced by the reference resolver, which returns whatever JSON object a document output carries. Section 8 is informative.

This specification and the companion repository are published under the Apache License, Version 2.0. The BSV Association asserts no patent or trademark claim over the method.

## Conformance

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, and MAY are to be interpreted as described in RFC 2119 and RFC 8174 when, and only when, they appear in capitals. A conforming resolver is one that, given any of the companion vectors, produces the resolution result the vector records. A conforming producer is one whose transactions a conforming resolver resolves as this document describes.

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
did-bsv = "did:bsv:" 64*64HEXDIGLOWER
HEXDIGLOWER = DIGIT / "a" / "b" / "c" / "d" / "e" / "f"
```

A resolver MUST reject an identifier containing uppercase hexadecimal digits, a method-specific identifier of any other length, or a DID path. A fragment identifies a part of the document and is handled per DID Core. The `versionId` query parameter is defined in section 7.

Example: `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2`.

## 2. Verifiable data registry

The registry is the BSV blockchain, that is, BSV mainnet. The identifier carries no network marker: a resolver serves exactly one network and MUST say which, and a deployment on a test network is for development only, since it resolves nothing issued on mainnet and nothing it issues is a `did:bsv` in the sense of this document. A DID is recorded as a chain of transactions. Every transaction in the chain MUST carry its DID payload in output 0, and every transaction after the first MUST spend output 0 of its predecessor. The chain therefore has exactly one valid successor at each step, decided by the network's double-spend rule, and a single unspent tip. Four kinds of transaction exist: issuance, document, funding and revocation.

Every DID output carries an `OP_RETURN` payload whose first push is the six-byte marker `BSVDID` and whose second push is the identity code, a string the producer chooses to identify the controller that created the DID. The identity code MUST be present in every transaction of a chain. It SHOULD be the same throughout a chain and SHOULD be unique to a controller deployment. No registry of identity codes exists; uniqueness is by convention.

The two public keys that control a DID are the subject key and the controller key, both compressed secp256k1 points of 33 bytes. They appear in that order in every locking script that names them. A DID whose subject is its own controller MAY list the same key twice or two keys that the one holder controls; either way the holder supplies both signatures where both are required.

## 3. Transactions

Scripts are written as opcodes and pushes. Angle brackets denote a data push; the writer MUST use the minimal push encoding for the length. Satoshi values quoted from mainnet are observations of what producers have paid, not requirements: an output need only carry enough to fund the fee of the transactions that will spend it.

### 3.1 Issuance

The issuance transaction creates the DID. Its txid becomes the method-specific identifier. It MUST have an output 0 with this locking script:

```
OP_2 <subjectKey> <controllerKey> OP_2 OP_CHECKMULTISIG
OP_RETURN <"BSVDID"> <identityCode> OP_1
```

The threshold is two of two. The kind indicator is the opcode `OP_1` (byte `0x51`), not the character `1`. A producer MAY add further pushes after the kind indicator; a resolver MUST ignore them. The transaction MAY have other inputs and outputs; only output 0 is part of the DID.

Worked example: `665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2` is the issuance of the identifier `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2`. Its output 0 carries 300 satoshis under `OP_2 <03cd35…> <037869…> OP_2 OP_CHECKMULTISIG OP_RETURN "BSVDID" "bsva" OP_1`, with the subject key first and the controller key second.

### 3.2 Document

A document transaction publishes a version of the DID document. Its input 0 MUST spend output 0 of an issuance or funding transaction. Both of those outputs are two of two, so every document carries the signatures of both keys. A document transaction that spends a document output directly is not valid under this method; section 5.3 explains why and section 6 says how a resolver treats one. It MAY have further inputs to pay the fee; on mainnet some document transactions carry one and some pay the fee from the output they spend. Its output 0 MUST have this locking script:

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

The document is JSON in the DID Core data model. A producer MUST include `@context` with `https://www.w3.org/ns/did/v1`, `id` equal to the DID, and at least one `verificationMethod`. Every verification method MUST be a secp256k1 key of type `JsonWebKey2020` whose `publicKeyJwk` has `kty` `EC`, `crv` `secp256k1`, and unpadded base64url `x` and `y`. The subject key of the output scripts MUST appear among the verification methods. `authentication` MUST be present and name at least one verification method.

Where the DID is controlled by another party, `controller` MUST name that party's `did:bsv`, and the subject key of that party's own document MUST equal the controller key in this DID's output scripts. A relying party that acts on `controller` SHOULD resolve it and check that equality: until then the property is a claim written by the producer, not a fact bound to the chain. The reference resolver returns the property as written and does not perform the check. Where the subject is its own controller, `controller` SHOULD be omitted. Other DID Core properties MAY be present. A producer SHOULD NOT place personal data in a document; it is permanent and public.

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

A controller creates a DID by broadcasting an issuance transaction, waiting for its txid, and then broadcasting a document transaction that spends it with both signatures. The DID exists once the issuance is mined; it resolves once the document is mined. The two cannot be atomic, because the document names the DID and the DID is the issuance txid. A producer whose document transaction fails MUST NOT issue again: the issuance output is still unspent, and the document can be written against it later. The Association's controller identifier `did:bsv:0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9` is self-controlled: its issuance names the one key in both slots and its document `cb37159611ac247c703ed024469bedf90435dfaf5d0cc59a18441e4fa0922aff` is signed twice by that key.

A self-controlled DID may list one key in both slots of its scripts, as that identifier does, and then supplies two signatures from that key wherever both are required. Because the slots must still both be filled, a producer acting for a subject that holds no key MAY hold both keys and MUST then say so by naming itself in `controller`.

### 5.2 Read

See section 7.

### 5.3 Update

A new document version is published by two transactions. First a funding transaction (section 3.3) spends the current document's output 0. That output is one of two, so either the subject or the controller can publish the funding transaction alone, and it brings in the funds the update needs. Then a document transaction spends the funding transaction's output 0. That output is two of two, so the new document carries both signatures. Every new version, including every key rotation, is therefore agreed by both parties, and neither can change the document alone. A holder who is both subject and controller signs twice.

A document transaction that spends a document output directly is not an update. The document output is one of two, so a single keyholder could publish such a transaction and rewrite the document or rotate the other party out alone, which is what this method exists to prevent. A conforming resolver reports a chain that contains one as `invalidDidData` with reason `directUpdate` (section 6). The spent tip cannot be spent again, so the DID is then frozen; its controller's remedy is a successor DID.

Worked example: `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2` was updated by the funding transaction `60673adfced71cdfbc5e65ff26d3766c9d90c9dc26e6d1f025305067841df183`, signed by the subject, followed by the document `183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75`, signed by the subject and the controller. That document rotates the subject key: its output names a new subject key and its payload lists the new verification method.

A key is rotated by publishing a document whose output script names the new key in the rotated slot and whose document lists the new verification method. The spend is authorised by the keys of the funding output being spent, so a rotation is signed by both outgoing keys. Previous versions remain on chain with their block times, so signatures made under a superseded key remain verifiable against the version that was current.

The DID is unchanged by any update. A document transaction's txid is the `versionId` of the version it carries.

### 5.4 Deactivate

Either the subject or the controller deactivates the DID by publishing a revocation transaction (section 3.4) spending the current tip with their one signature. Deactivation is permanent. A deactivated DID's history remains resolvable by `versionId`.

## 6. Resolution algorithm

A resolver reads only transactions that have been mined. A transaction in the mempool is not part of a chain yet, and a spend by an unconfirmed transaction leaves the mined state in force.

1. Parse the DID (section 1). On failure return `invalidDid`, or `methodNotSupported` for another method.
2. Fetch the transaction whose id is the method-specific identifier. If it is unknown, return `notFound`. If it is unconfirmed, return `notFound`.
3. Read output 0. If it is not an issuance output, return `invalidDidData`.
4. Verify the transaction under SPV: its merkle path MUST prove inclusion in a block header the resolver accepts. On failure return `invalidDidData`.
5. Let the current transaction be the issuance, with no document seen. Repeat:
   1. Determine whether output 0 of the current transaction is spent by a mined transaction. If it is not, stop.
   2. Fetch the spending transaction and verify it under SPV. On failure return `invalidDidData`.
   3. Read its output 0. If it is a document output and the current transaction is a document transaction, return `invalidDidData` (reason `directUpdate`). If it is a document output whose payload is not a JSON object, return `invalidDidData`. If it is a document output, it is the latest document seen. If it is a funding output, continue; a funding output MUST follow a document output. If it is a revocation output, the DID is deactivated; stop. Otherwise return `invalidDidData`.
   4. Make it the current transaction.
6. If a `versionId` query was given, return the document whose transaction id equals it, or `notFound` if no such document was seen. The result carries `deactivated: true` if the chain ended in a revocation.
7. If no document was seen, return `notFound`; a resolver SHOULD distinguish this case as an issued identifier without a document.
8. If the chain ended in a revocation, return a deactivated result carrying the latest document, so that a reader can still see which keys the DID had.
9. Otherwise return the latest document.

A resolver MUST verify every DID transaction under SPV, and SHOULD obtain the block headers it verifies against independently of the source that supplied the transactions. SPV proves inclusion; it does not prove that no later spend exists. The resolver's answer therefore rests on the spend lookups of step 5.1 being complete, and a resolver MUST state in its documentation what it relies on for transactions, headers and spend state. A public indexer MAY be used for all three; a deployment serving relying parties SHOULD NOT depend on a single indexer for everything, and MUST say so where it does. A resolver MUST terminate on any input: an index that reports a spend cycle, or a chain longer than the resolver is prepared to walk, is reported as `invalidDidData`.

## 7. Resolver HTTP interface

A resolver exposes `GET /1.0/identifiers/{did}`, where `{did}` MAY be percent-encoded, and `versionId` MAY be supplied as a query parameter on the request. It is the only query parameter this method defines; `versionTime` is not supported, and a resolver SHOULD ignore parameters it does not define. The response body is a DID resolution result and the `Content-Type` is `application/did+ld+json`.

| Outcome | HTTP status | `didResolutionMetadata.error` |
|---|---|---|
| Active, document returned | 200 | none |
| Deactivated | 410 | `deactivated` |
| Identifier malformed | 400 | `invalidDid` |
| Another DID method | 501 | `methodNotSupported` |
| Unknown, unconfirmed, no document yet, or `versionId` not found | 404 | `notFound` |
| Chain contains a malformed or unverifiable transaction | 502 | `invalidDidData` |
| Chain source unreachable | 503 | `serviceUnavailable` |
| Resolver fault | 500 | `internalError` |

`didResolutionMetadata` carries `contentType` on 200 and 410, and `blockHeight`, the chain height at which the status was determined, whenever the chain was consulted. It MAY carry `reason` with one of `unconfirmed`, `issuedWithoutDocument`, `notIssuance`, `notDidTransaction`, `unexpectedKind`, `directUpdate`, `documentNotJson`, `spvFailed`, `chainCycle`, `chainTooLong`.

`didDocumentMetadata` carries `versionId`, the txid of the document returned or, on 410, of the last document; `versionTime`, that transaction's block time; `created`, the issuance transaction's block time; `updated`, the block time of the latest update or of the revocation, absent when the DID has never been updated; `deactivated: true` on 410 or when a historical version of a deactivated DID is returned; and `method`, an object with `transaction_id`, `transaction_raw` (the transaction in hex), and `block` with `hash`, `blockheight`, `blocktime` and `confirmations`, describing the document transaction or, on 410, the revocation. Times are RFC 3339 in UTC with second precision.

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

Any service that exposes the interface of section 7 can be substituted for another by changing a base URL. Where a resolver's metadata departs from section 7, for example by placing a transaction id in `method.block.hash` or an indexing time in `created`, it does not conform to this document, and a consumer SHOULD treat those two fields as the only ones that differ between conforming and non-conforming implementations observed to date.

### 8.2 BRC-202 did:key identifiers

BRC-202 defines a `did:key` encoding of a wallet's secp256k1 identity key, resolvable offline and without history. A `did:bsv` document MAY list the same key as a verification method, in which case the `did:key` and the `did:bsv` name the same controller: the first for use where a reader holds nothing but a transaction, the second where rotation and history are needed. The two are complementary and neither replaces the other.

### 8.3 The BSV unified identity profile

The BSV unified identity proposal adopts `did:bsv` as its root identifier and adds requirements on top of this method for its own documents and resolvers, for example that every verification method be derived under its key hierarchy and that the normative resolution path run over BSV-native infrastructure. Its control model, in which either party may deactivate and every update carries both signatures, is section 5.3 of this method and needs nothing beyond it. Nothing in that profile changes how a transaction is read.

## 9. Security considerations

The DID is bound to its keys by the network's script evaluation. After the Genesis upgrade, `OP_RETURN` terminates script execution and validity is decided by the top stack item, which `OP_CHECKMULTISIG` has just set, so the multisig in front of the payload is enforced and the payload rides in the same output. A resolver MUST NOT accept a document from an output that lacks the multisig prefix.

A document output is one of two. Either keyholder alone can revoke, or begin an update by publishing a funding transaction, but cannot complete one: the new document needs both signatures. A single keyholder can also spend the tip into a transaction this method does not define, such as a direct document, which freezes the DID. That is no more than revocation already allows, and a resolver MUST report it as `invalidDidData` rather than guess at intent. A controller that holds the subject's key, as a custodial producer does, controls the DID entirely; the document's `controller` field is the only disclosure of that, and producers MUST set it truthfully. The field is bound to the chain only by the check in section 4: a producer that names one controller while its scripts carry another party's key is detectable by that check, and a relying party that skips it has trusted the producer rather than the chain. A subject whose controller is uncooperative cannot be prevented from revoking, but cannot force a co-signed update either; its remedy is to revoke and issue a successor.

SPV proves that a transaction is in a block. It does not prove that the block is on the heaviest chain unless the header source is trustworthy, and it does not prove the absence of a later spend. A resolver's statement of what it relies on for spend lookups (section 6) is a security statement, and a relying party SHOULD read it.

Block timestamps order the history approximately. They are not qualified timestamps and MUST NOT be treated as such.

The method defines no recovery for a lost key beyond rotation by the other key. A self-controlled DID whose single key is lost is frozen at its last document and cannot be revoked.

## 10. Privacy considerations

Every transaction, key and document is public and permanent. A producer MUST NOT place personal data in a document and SHOULD treat the DID as an identifier for an organisation, a device or a pseudonymous role rather than for a natural person. Resolution reveals the resolver's interest in a DID to whoever operates the chain source; a relying party that must not disclose which DIDs it checks SHOULD operate its own resolver and chain source.

Two DIDs that share a controller key, or whose documents name the same `controller`, are linkable by anyone reading the chain. Producers that need unlinkable identities MUST use distinct controller keys.

## 11. History and acknowledgements

This document was written by the BSV Association from `did:bsv` transactions on BSV mainnet and from W3C DID Core. Every script, opcode and signing rule it states is pinned by the Association's reference identifiers in the companion vectors, which exercise all four transaction kinds, and by the producer library that created them. The BSV Association holds the `bsv` entry in the W3C DID extensions registry.

## 12. References

- Decentralized Identifiers (DIDs) v1.0, W3C Recommendation, 2022. https://www.w3.org/TR/did-core/
- DID Resolution, W3C. https://w3c.github.io/did-resolution/
- DID Extensions, W3C. https://www.w3.org/TR/did-extensions-methods/
- RFC 2119 and RFC 8174, key words for use in RFCs.
- RFC 7515, JSON Web Signature, section 2 for base64url.
- BRC-202, Identity-Key Decentralized Identifiers. https://github.com/bsv-blockchain/BRCs/blob/main/peer-to-peer/0202.md
- BSV Unified Identity proposal. https://github.com/bsv-blockchain/identity
- Companion repository with vectors, conformance tests and the reference resolver. https://github.com/bsv-blockchain/did-bsv
