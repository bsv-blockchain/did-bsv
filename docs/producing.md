# Issuing and managing a did:bsv

The **issuance transaction ID** stays with the DID for its lifetime. Each signed **document transaction ID** identifies one version. Keep both kinds of ID. Your wallet manages the keys and fees, the producer library builds transactions locally, and your broadcaster submits the signed bytes.

Start with the [offline exercise](#start-offline), then [build and sign](#plan-the-keys-and-fees) the five transactions. To check an existing DID without signing anything, [follow a recorded mainnet history](verify-by-hand.md).

## Start offline

From the repository root with Node.js 22 or later, run the following commands.

```sh
npm ci
npm run build
npm run example
```

After installation, the example runs without a network connection. It generates temporary keys, checks the scripts, simulates mining and resolves each state. It saves no keys and broadcasts nothing. The printed DID exists only in the simulation.

The five transactions produce six lookups. The last lookup reads history without spending an output. These are the results for the [default HTTP interface](../spec/did-bsv.md#7-resolver-http-interface).

| Lookup | Transaction just mined | DID signatures on that transaction | What to check |
|---|---|---|---|
| Issued | Issuance | None | 404, `issuedWithoutDocument` |
| Created | First document | Both issuance keys | 200, first document ID as `versionId` |
| Funded | Funding | Either current key | 200, first version with `pendingUpdate: true` |
| Updated | Replacement document | Both funding keys | 200, same DID, new version and no pending flag |
| Deactivated | Revocation | Either key on the replacement document | 410, last version with `deactivated: true` |
| Historical | No new transaction | None | 200, first version with `deactivated: true` |

Fee inputs have their own signatures. A transaction waiting for confirmation leaves the last mined state in force. If a resolver cannot establish the spend status, it reports the failure. Treat an HTTP 503 as an unknown state.

## Try a testnet fee output

For a dry run, have a disposable testnet wallet pipe one JSON object to the following command. It expects standard input and refuses interactive entry. Keep private keys out of shell arguments, terminal history, source files and logs.

```sh
npm run example -- --testnet
```

| Field | Value |
|---|---|
| `wif` | Compressed testnet private key in wallet import format, prefix `0xef` |
| `beef` | Hex BEEF of the mined transaction containing the P2PKH fee output, including its merkle path |
| `vout` | Numeric, zero-based index of the fee output. Allow 20,000 satoshis for this example |

The program checks the key prefix, presence of a merkle path and whether the output pays that key. The wallet must independently check the network, inclusion and unspent status. The program still simulates all six lookups and discards the signed bytes. No funds move.

### Check a live testnet rehearsal

Use your own wallet and broadcaster with a disposable identifier. Revocation is permanent. Start a separate testnet resolver with `WOC_NETWORK=test npm start`. A DID contains no network marker, so check the resolver's `X-DID-BSV-Network: test` header. See [self-hosting](self-hosting.md) for configuration.

For this rehearsal, check the network and fee before each submission. Wait for each transaction to be mined and verify its row in the [lookup table](#start-offline) before proceeding. In another terminal, set `DID` to the testnet DID and `FIRST` to the first signed document transaction ID. Run the second lookup after revocation.

```sh
curl -i "http://localhost:8080/1.0/identifiers/$DID"
curl -i "http://localhost:8080/1.0/identifiers/$DID?versionId=$FIRST"
```

## Plan the keys and fees

Each spendable DID output names two compressed secp256k1 public keys, subject first and controller second. One holder can control both keys or repeat the same key in both positions. Document publication always requires both signatures. Agree on backups before issuance. The method has no recovery procedure for a missing co-signer.

Use a separate pay-to-public-key-hash (P2PKH) output for fees. The wallet supplies `{ tx, vout, key }`, where `tx` is the source transaction, `vout` is the output index and `key` controls that output. **Keep the builder's `change` object private.** It contains the fee key. Reusing fee inputs and change can link otherwise unrelated DIDs.

### Set up a local exercise

After `npm run build`, copy the JavaScript blocks from here onwards into one `.mjs` file in the repository root and run it with Node.js. This example uses two keys for self-control. The simulated fee output has no real value. Keep this setup separate from a live wallet.

```js
import { MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk'
import {
  buildIssuance, buildFunding, buildRevocation, didDocument, didFromTxid,
  prepareDocument, signDocument, finaliseDocument,
} from './dist/index.js'

const subject = PrivateKey.fromRandom()
const controller = PrivateKey.fromRandom()
const keys = {
  subjectKey: subject.toPublicKey().toString(),
  controllerKey: controller.toPublicKey().toString(),
}

const key = PrivateKey.fromRandom()
const source = new Transaction()
source.addInput({
  sourceTXID: '11'.repeat(32), sourceOutputIndex: 0,
  unlockingScript: new UnlockingScript([]),
})
source.addOutput({
  lockingScript: new P2PKH().lock(key.toPublicKey().toHash()),
  satoshis: 20_000,
})
source.merklePath = MerklePath.fromCoinbaseTxidAndHeight(source.id('hex'), 1)
const fee = { tx: source, vout: 0, key }
```

## Create

Choose a stable, public, non-personal UTF-8 identity code for the deployment. The issuance sets the two keys. The first document spends issuance output 0 and must preserve both keys.

```js
const issuance = await buildIssuance({ keys, identityCode: 'example', fee })
const did = didFromTxid(issuance.tx.id('hex'))
if (!issuance.change) throw new Error('Supply another fee output for the document')
const proposal = await prepareDocument({
  previous: issuance.tx, did,
  document: didDocument({ did, subjectKey: keys.subjectKey }),
  fee: issuance.change,
})
```

For external control, supply the controller's own `did:bsv` as `controllerDid` to `didDocument`. Resolve that DID separately and check its status and subject key against the second script key. A controller string alone cannot establish custody.

The helper includes the DID v1 and JWS 2020 contexts, the subject's public JWK and an authentication reference. Use `extra` for extensions such as `{ assertionMethod: [did + '#subject-key'] }`. It cannot replace the identifier, contexts, controller, verification methods or authentication. The reader also accepts the original DID v1 context on its own.

## Sign independently

The coordinator signs the fee input during preparation. Send each signer the same unsigned DID proposal and the previous transaction as hex over an authenticated channel. Each signer should obtain the expected DID independently, verify the outpoint and its history, and review the exact document, keys, identity code, inputs, outputs, fee and change.

```js
const request = { tx: proposal.tx.toHex(), previous: issuance.tx.toHex() }

function approve(request, expectedDid, signer) {
  return signDocument({
    tx: Transaction.fromHex(request.tx),
    previous: Transaction.fromHex(request.previous),
    did: expectedDid, signer,
  })
}

const subjectSignature = approve(request, did, subject)
const controllerSignature = approve(request, did, controller)
```

The local exercise simulates two signers in one process. With separate holders, each runs `approve` privately and returns only the hex signature. The coordinator checks the signatures in subject then controller order and completes the proposal in place.

```js
const first = finaliseDocument({
  tx: proposal.tx, previous: issuance.tx, did,
  signatures: [subjectSignature, controllerSignature],
})
const firstVersion = first.id('hex')
```

Record the transaction ID **after** finalisation. The signatures change the bytes and therefore the ID. If one custodian controls both keys, `buildDocument` combines these steps. It takes the arguments of `prepareDocument` plus `signers: [subject, controller]`. For a repeated key, provide it twice.

On a live network, submit issuance first and the signed document second. If the issuance is mined but no document has confirmed, expect `404 issuedWithoutDocument`. Check for an existing spend or pending publication before retrying.

## Update or rotate

An update takes two transactions. Either holder signs funding, which spends the current document's output 0. The replacement document spends the funding output with both signatures. A direct document-to-document spend invalidates the history.

**Arrange both approvals before submitting funding.** Once funding is mined, the previous document remains visible with `pendingUpdate: true`. Neither holder can revoke alone while the two-signature output is outstanding.

```js
if (!proposal.change) throw new Error('Supply another fee output')
const funding = await buildFunding({ previous: first, signer: subject, fee: proposal.change })
if (!funding.change) throw new Error('Supply another fee output')
const newSubject = PrivateKey.fromRandom()
const rotated = { ...keys, subjectKey: newSubject.toPublicKey().toString() }
const update = await prepareDocument({
  previous: funding.tx, did, keys: rotated,
  document: didDocument({ did, subjectKey: rotated.subjectKey }),
  fee: funding.change,
})
```

Here funding preserves both keys. Both **outgoing** keys sign the new document, which installs the new subject key. For an ordinary update, keep both keys. For a controller rotation, supply the new controller key and adjust the controller DID as appropriate.

### Restore the parent for detached signing

Raw funding bytes omit the parent document transaction. Each signer and the coordinator must attach the verified parent before rotating keys. The example below reconstructs the funding input from the previous document. The signing helper checks that spend and prevents a second rotation during a key handover.

```js
function attachParent(fundingHex, documentHex) {
  const previous = Transaction.fromHex(fundingHex)
  const parent = Transaction.fromHex(documentHex)
  const input = previous.inputs.find(i =>
    i.sourceTXID === parent.id('hex') && i.sourceOutputIndex === 0)
  if (!input) throw new Error('Funding does not spend the expected document')
  input.sourceTransaction = parent
  return previous
}

const fundingHex = funding.tx.toHex()
const parentHex = first.toHex()
const updateHex = update.tx.toHex()
function approveUpdate(signer) {
  return signDocument({
    tx: Transaction.fromHex(updateHex),
    previous: attachParent(fundingHex, parentHex),
    did, signer,
  })
}
const latest = finaliseDocument({
  tx: update.tx, previous: attachParent(fundingHex, parentHex), did,
  signatures: [approveUpdate(subject), approveUpdate(controller)],
})
```

For a detached update that retains both keys, supply the original `did` and independently verify the funding spend and parent. See [compatibility and upgrades](compatibility.md) for the handover rule.

After publishing the funding and signed update in order, compare the returned `versionId` with `latest.id('hex')`. Request `?versionId=` followed by `firstVersion` to recover the original document. A historical key may no longer have authority.

## Deactivate

Either key on the current document can revoke the DID. After the rotation, the new subject key signs. The revocation spends document output 0 at input 0 and creates a zero-value, unspendable output 0.

```js
const revocation = await buildRevocation({ previous: latest, signer: newSubject })
for (const tx of [issuance.tx, first, funding.tx, latest, revocation.tx]) {
  if (!await tx.verify('scripts only')) throw new Error('Script verification failed')
}
console.log({ did, firstVersion, latestVersion: latest.id('hex') })
```

By default, the entire document output pays the revocation fee. If needed, pass an additional unspent P2PKH output as `fee` to `buildRevocation`. Any change goes to the fee key at output 1. If `change` is null, the entire input value pays the fee.

Submit a revocation only after confirming the current document and checking its unspent status. A confirmed revocation **permanently deactivates** the DID. The history remains public. Under the default interface, a current lookup then returns 410 and a matching historical lookup returns 200. Both carry `deactivated: true`.

## Before publishing

- **Verify each spend.** Check the signed bytes against the intended outpoints and run script verification with the source transactions attached. Check the candidate before adding a merkle proof. Script verification alone cannot establish inclusion, unspent status or miner acceptance.
- **Check fees and change.** The builders default to one satoshi per byte and a nominal 300 satoshis for spendable DID outputs. Set `feeRate` and `value` where applicable. If `change` is null, supply a fresh fee output for the next step.
- **Check external signatures.** Follow [section 3.5](../spec/did-bsv.md#35-signing). Use low-S DER signatures with `ALL | FORKID` (`0x41`) and the full locking script including the payload. The SDK applies the second SHA-256 to the value returned by `spendDigest`.
- **Review public data.** Inspect every field and extension for private keys, personal data, credentials and confidential endpoints. The library catches common key fields, but arbitrary strings can still contain sensitive information. Removing a field from a later version leaves the original bytes public.
