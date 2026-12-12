# Verifying a did:bsv by hand

Follow **output 0** from issuance to the latest mined document or revocation. This walkthrough uses the [recorded mainnet histories](../vectors/README.md) and links to the same transactions on WhatsOnChain. You can [check the transaction bytes offline](#check-the-recorded-bytes-offline) without a wallet or API key.

The first example contains a key rotation. All four transactions were mined in block 974552. They share a block time, so follow the spends to establish their order and use document transaction IDs to distinguish versions.

## 1. The identifier is a transaction

Start with the bare DID.

```text
did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
```

The 64 characters after `did:bsv:` identify the [issuance transaction](https://whatsonchain.com/tx/665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2). Inspect its 300-satoshi output 0. The decoded script has this form.

```text
OP_2 <subject key> <controller key> OP_2 OP_CHECKMULTISIG
OP_RETURN <BSVDID> <bsva> OP_1
```

The first `OP_2` requires both signatures to spend this output. The two 33-byte keys start with `03cd352b` and `03786991`, in subject then controller order. The marker `BSVDID` appears in hex as `425356444944`. The identity code is `bsva` and the final `OP_1` marks issuance. The issuance block time supplies `created`. There is no document yet.

## 2. Follow the spend of output 0

Open the [first document](https://whatsonchain.com/tx/ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019). Check **both** parts of the outpoint, the previous transaction ID and the output index. Here both inputs refer to the issuance transaction.

| Input | Previous output | What it spends |
|---|---|---|
| 0 | Issuance output 0 | The DID, with the subject and controller signatures |
| 1 | Issuance output 1 | Wallet change used to pay fees |

The new output 0 begins with `OP_1`, retains both keys and carries a 692-byte UTF-8 JSON document after the marker and identity code. Check that its `id` matches the original DID. The top-level `controller` names the [controller's own issuance](https://whatsonchain.com/tx/0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9). The first document's transaction ID is the first `versionId`.

## 3. The update, in two transactions

1. Inspect the [funding transaction](https://whatsonchain.com/tx/60673adfced71cdfbc5e65ff26d3766c9d90c9dc26e6d1f025305067841df183). The subject alone signed the spend of the first document's output 0. Another input supplies funds. Funding output 0 preserves both keys, requires two signatures and ends with the kind marker `OP_2`. If funding is the last mined transaction, the first version remains current with `pendingUpdate: true`.
2. Open the [replacement document](https://whatsonchain.com/tx/183f571640b3a4bf90570c8476fbaacf78cc471f6cd96872e72f5b701b850f75). Input 0 spends funding output 0 with both previous keys' signatures. Its new output 0 changes the subject key to `02a34e24…` and retains the controller key `03786991…`. The DID stays the same. The replacement transaction ID becomes the new `versionId`.

In the recording, output 0 of the replacement document has no spender. Output 1 funds the issuance of a **different DID** in the next section. Following wallet change would cross into an unrelated history.

Compare the two versions through a mainnet resolver using the default interface. A live lookup can show later activity than the recorded snapshot.

```sh
base=https://did.bsvblockchain.com/1.0/identifiers
did=did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2
first=ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019
curl -i "$base/$did"
curl -i "$base/$did?versionId=$first"
```

For the recorded replacement, `versionTime` and `updated` come from the replacement block. For the first version, `versionTime` comes from the first document block and `updated` is absent. Both versions retain the original `created` value.

## 4. Deactivation

Follow the [second issuance](https://whatsonchain.com/tx/7a3d5be4f0cbafa185de4f3f9169d9e5658ddc68e463a29426839788c1d073be) through its [document](https://whatsonchain.com/tx/af2de49132bcc246005a08837db741cbfe0a2d8e73d1c05a0474106e1836e635) to the [revocation](https://whatsonchain.com/tx/1a0cf574ecd9499ff96649d722b60ced3275b962ebad82d317cf17338045a0ac). The subject signed the spend of document output 0. The revocation's output 0 carries zero satoshis and the unspendable script `OP_0 OP_RETURN <BSVDID> <bsva> OP_3`.

Deactivation takes effect when the revocation is mined. Compare these fields in `didDocumentMetadata` under the [default HTTP interface](../spec/did-bsv.md#7-resolver-http-interface).

| Lookup | HTTP | `versionId` | `method.transaction_id` | `deactivated` |
|---|---|---|---|---|
| Current | 410 | Last document | Revocation | `true` |
| Matching historical version | 200 | Selected document | Selected document | `true` |

Both responses carry the document in this example. A successful historical lookup does not restore the key's authority. For negotiated responses, see [compatibility and upgrades](compatibility.md).

## 5. Check the key

Find the subject's `publicKeyJwk` in the selected document. Check that `kty` is `EC` and `crv` is `secp256k1`. Decode `x` and `y` from unpadded base64url to exactly 32 bytes each and validate the point on the curve. Prefix `x` with `02` for even `y` or `03` for odd `y`. Compare all 33 bytes with the first key in **that document's output 0**.

For the rotated document the compressed key begins with `02a34e24`. For the earlier version it begins with `03cd352b`. If you rely on the controller relationship, resolve the controller DID separately. Check its status and compare its subject key for the relevant version with the second script key. The reference resolver checks the controller identifier's syntax only.

## 6. What the resolver adds

The resolver checks the input and output positions, signatures, key changes, document profile and inclusion evidence. It follows later spends even when the caller asks for an older version. A direct document-to-document update fails with `invalidDidData`. Missing or contradictory source information gives `serviceUnavailable`. Neither result justifies relying on an earlier document.

The default backend gets transactions, headers and spend information from WhatsOnChain. For an independent check, compare each transaction's merkle root with a separately validated header at the reported height and check output 0 against another spend index. An inclusion proof cannot establish that a later spend is absent.

### Check the recorded bytes offline

After installing dependencies and running `npm run build`, run this block from the repository root. It checks the transaction IDs, exact outpoints, DID signatures and subject keys in the recorded rotation. The single verification method at index 0 is specific to this example.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Transaction } from '@bsv/sdk'
import { keyFromJwk, readDidOutput, verifyDidSpend } from './dist/index.js'

const { did, chain } = JSON.parse(readFileSync('vectors/mainnet-updated.json', 'utf8'))
assert.equal(did, 'did:bsv:' + chain[0].txid)
let previous
for (const row of chain) {
  const tx = Transaction.fromHex(row.hex)
  assert.equal(tx.id('hex'), row.txid)
  const output = readDidOutput(tx.outputs[0].lockingScript)
  assert.equal(output.kind, row.kind)
  if (previous) {
    const matches = tx.inputs.filter(input =>
      input.sourceTXID === previous.id('hex') && input.sourceOutputIndex === 0)
    assert.equal(matches.length, 1)
    const inputIndex = tx.inputs.indexOf(matches[0])
    if (output.kind === 'document') assert.equal(inputIndex, 0)
    const locked = previous.outputs[0]
    const signers = verifyDidSpend({
      tx, inputIndex, lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis,
    })
    assert.ok(signers)
    console.log(output.kind, 'signed by', signers.map(key => key.slice(0, 8)))
  }
  if (output.kind === 'document') {
    assert.equal(output.document.id, did)
    const method = output.document.verificationMethod[0]
    assert.equal(keyFromJwk(method.publicKeyJwk), output.subjectKey)
    console.log('version', row.txid, 'subject', output.subjectKey.slice(0, 8))
  }
  previous = tx
}
JS
```

Expect two signatures on the first document, one on funding and two on the replacement. The subject key changes only on the last line. This local check uses the recorded data. Check fresh headers and spends before acting on a live DID.
