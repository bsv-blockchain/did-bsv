# Verifying a did:bsv by hand

You can inspect a `did:bsv` directly on the BSV blockchain using a block explorer. This page walks one DID through WhatsOnChain so you can see where every field of a resolver's answer comes from. The DID chosen is one of the Association's reference identifiers: created under a separate controller, then updated once with a key rotation, so its chain shows an issuance, two documents and the funding transaction between them.

## 1. The identifier is a transaction

Take `did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2`. The part after `did:bsv:` is a transaction id. Open it:

```
https://whatsonchain.com/tx/665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

Look at output 0, worth 300 satoshis. Its script, shown decoded, reads `OP_2 <key> <key> OP_2 OP_CHECKMULTISIG OP_RETURN 425356444944 ...`. The two 33-byte pushes are the subject key, beginning `03cd352b`, and the controller key, beginning `03786991`. The keys differ. One custodian could still hold both. After `OP_RETURN` come three pushes: `BSVDID`, the identity code `bsva`, and the single opcode `OP_1`, which marks this as an issuance. That is the whole of what creates a DID: the identifier exists because this transaction was mined, in the block whose time becomes the DID's `created`.

## 2. Follow the spend of output 0

WhatsOnChain marks output 0 as spent and links the spending transaction:

```
https://whatsonchain.com/tx/ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019
```

Its input 0 spends the issuance's output 0 with two signatures, because an issuance output is two of two. Its output 0, also 300 satoshis, begins `OP_1 <key> <key> OP_2 OP_CHECKMULTISIG` with the same two keys and, after `OP_RETURN`, carries `BSVDID`, `bsva`, and a long push that decodes from hex as JSON: the DID document. Its `id` is the DID from step 1 and its `controller` is `did:bsv:0d6f4263...`, the controller's own DID, which you can walk the same way. This is the first version of the document, and this transaction's id is its `versionId`.

## 3. The update, in two transactions

Output 0 of the first document is spent as well:

```
https://whatsonchain.com/tx/60673adfced71cdfbc5e65ff26d3766c9d90c9dc26e6d1f025305067841df183
```

This one carries one signature, which is all a one-of-two document output needs, and its output 0 is `OP_2 <key> <key> OP_2 OP_CHECKMULTISIG OP_RETURN BSVDID bsva OP_2`: two of two again, with the kind marker `OP_2`. It is a funding transaction. The document remains current while funding is pending. The new output requires both signatures, so neither holder can revoke alone during that interval. Follow its output 0:

```
https://whatsonchain.com/tx/183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75
```

Two signatures, because the funding output demanded them, and a new document. Look at the keys in its output 0: the controller key is unchanged, but the subject key is now one beginning `02a34e24`. The subject's key was rotated, with the old subject key and the controller key both signing to authorise it. The document in the payload lists the new key. Its output 0 is unspent, so this is the current version: the document a resolver returns, with this transaction's id as `versionId`, its block time as `versionTime` and `updated`, and the issuance's block time as `created`.

A document that spent the first document directly, skipping the funding transaction, would not be a valid update, and a resolver would stop with `invalidDidData`.

## 4. Deactivation

Had output 0 of the current document been spent by a transaction with a zero-value `OP_0 OP_RETURN BSVDID bsva OP_3` output, the DID would be deactivated. The reference identifier `did:bsv:7a3d5be4f0cbafa185de4f3f9169d9e5658ddc68e463a29426839788c1d073be` ends that way, in transaction `1a0cf574ecd9499ff96649d722b60ced3275b962ebad82d317cf17338045a0ac`, signed by its subject alone. A resolver answers 410 for it, returning its last document together with `deactivated: true`.

## 5. Check the key

The current document's `verificationMethod` carries a JWK with `x` and `y` in base64url. Decode each to exactly 32 bytes, check the point lies on secp256k1 and prefix the bytes of `x` with `02` if the last byte of `y` is even or `03` if odd. This gives the compressed key that sits first in the current output script: `02a34e24...`. The key in the document and the key that controls the chain are the same bytes, which is what binds the document to the chain.

## 6. What the resolver adds

An explorer displays the transactions. A resolver also verifies the link to each previous output, signature scope and order, key changes, document profile and merkle paths. The default backend uses WhatsOnChain for transactions, headers and spends. A proof against a header from the same operator still relies on that operator. To check independently, compare with a separately validated header chain and another spend index. An inclusion proof cannot show that a later spend is absent.

The [mainnet vectors](../vectors/README.md) let you inspect the original transaction bytes and their proofs offline. They record the chain as it was observed. Before acting on a key, resolve again and check the current status. A historical response can carry `deactivated: true` with HTTP 200.
