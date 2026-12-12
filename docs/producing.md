# Issuing and managing a did:bsv

A producer turns a DID operation into signed transactions. The library builds these transactions locally. You choose the wallet, broadcaster and resolver. The format is defined in [sections 3 to 5 of the specification](../spec/did-bsv.md).

## Start offline

From a checkout of this repository with Node 22 or later, run the following commands.

```sh
npm ci
npm run build
npm run example
```

The example generates temporary keys and a simulated fee output. It issues an identifier, signs the first document independently with each key, rotates the subject key and deactivates the DID. It checks the scripts before simulating blocks and resolving the history locally. It makes no network requests and saves no keys. The printed DID exists only in that simulation.

| Lookup | Status | What to check |
|---|---|---|
| Issued | 404 | `issuedWithoutDocument` and no document |
| Created | 200 | First document transaction ID |
| Funded | 200 | First document remains current with `pendingUpdate: true` |
| Updated | 200 | New version of the same DID |
| Deactivated | 410 | Latest version and `deactivated: true` |
| Historical | 200 | First version and `deactivated: true` |

The complete program is in `scripts/example.ts`. The [mainnet vectors](../vectors/README.md) provide recorded, independently inspectable examples.

## Try a testnet fee output

For a local dry run using wallet data, use a disposable testnet wallet. Have the wallet pipe a single JSON object directly to the command below. Keep private keys out of shell arguments, terminal history, source files and logs.

```sh
npm run example -- --testnet
```

The command expects these three fields on standard input.

| Field | Value |
|---|---|
| `wif` | Compressed testnet private key in wallet import format, prefix `0xef` |
| `beef` | Hex BEEF of the mined transaction containing the P2PKH fee output, including its merkle path |
| `vout` | Numeric, zero-based index of the fee output. Allow 20,000 satoshis for this example |

The program checks the key prefix and that the output pays the supplied key. The wallet must independently check the network, inclusion and unspent status. The program signs locally and discards the signed bytes. It simulates the same six lookups as the offline example. No funds move.

To read a DID that you have already issued on testnet, run `WOC_NETWORK=test npm start` after building. In another terminal, set `DID` to that identifier and run `curl -i "http://localhost:8080/1.0/identifiers/$DID"`. The resolver uses a network service for this lookup. Use a separate service for mainnet because the identifier itself carries no network marker. See [self-hosting](self-hosting.md).

For a live testnet rehearsal, use the wallet and broadcaster you intend to support. Check the network and fee before each submission. Wait for each transaction to be mined and check the corresponding row above before submitting the next one. For the last row, request `?versionId=` followed by the first document transaction ID. Use a disposable identifier because revocation is permanent.

## Plan the keys and fees

Each spendable DID output names two compressed secp256k1 keys in order, subject first and controller second. A single holder can control both keys or repeat one key in both positions. Two signatures are still required to publish a document. Distinct keys alone do not prove that two independent parties were involved.

A separate P2PKH output pays fees. Its inputs, change and public key can link operations on chain. Avoid reusing keys across unrelated identifiers. Plan for backups before issuing. The method has no replacement process for a missing co-signer.

The examples below use imports from a local build and assume your wallet supplies a `fee` object containing a source `Transaction`, its output index and a matching `PrivateKey` as `{ tx, vout, key }`. Save the DID and transaction IDs as you go. Store keys in your wallet.

## Create

The issuance transaction sets the two keys and a public, non-personal identity code. Its transaction ID determines the DID. Use a stable code for your deployment.

```ts
import { Transaction } from '@bsv/sdk'
import {
  buildIssuance, buildFunding, buildRevocation, didDocument, didFromTxid,
  prepareDocument, signDocument, finaliseDocument,
} from './dist/index.js'

// The coordinator needs the two public keys and its own fee output.
const keys = { subjectKey, controllerKey }
const issuance = await buildIssuance({ keys, identityCode: 'example', fee })
const did = didFromTxid(issuance.tx.id('hex'))
if (!issuance.change) throw new Error('Supply another fee output for the document')
const proposal = await prepareDocument({
  previous: issuance.tx,
  did,
  document: didDocument({ did, subjectKey, controllerDid }),
  fee: issuance.change,
})
```

For external control, `controllerDid` is the controller's own `did:bsv`. For self-control, omit it. Consumers need to resolve the claimed controller separately and check its key. A producer cannot establish that relationship merely by writing a string.

`didDocument` includes the DID v1 and JWS 2020 contexts, the subject's public JWK and an authentication reference. Use `extra` for extensions such as `{ assertionMethod: [did + '#subject-key'] }`. It cannot replace the identifier, contexts, controller, verification methods or authentication. The resolver also accepts the original DID v1 context on its own.

## Sign independently

Send the proposal and previous transaction as hex over an authenticated channel. Keep the full builder result local because its `change` object contains the fee key.

```ts
const request = { tx: proposal.tx.toHex(), previous: issuance.tx.toHex() }
```

At **each signer**, obtain the expected DID from a trusted record. Check the previous transaction against the intended outpoint and its history. Review the exact proposed document, keys, identity code, inputs, outputs, fee and change. The signing helper checks the DID spend and profile. It cannot decide whether you intend a particular rotation or payment.

```ts
const signature = signDocument({
  tx: Transaction.fromHex(request.tx),
  previous: Transaction.fromHex(request.previous),
  did: expectedDid,
  signer: myLocalKey,
})
```

Return the hex signature to the coordinator. After receiving both signatures, the coordinator puts them in key order. The helper checks them against the proposal and completes its DID input in place. The change object now points to the signed transaction.

```ts
const first = finaliseDocument({
  tx: proposal.tx, previous: issuance.tx, did,
  signatures: [subjectSignature, controllerSignature],
})
```

If one custodian controls both keys, `buildDocument` combines these steps. It takes the same arguments as `prepareDocument` plus `signers: [subject, controller]`. For a repeated key, provide it twice. Keep both signatures even when they are identical.

Submit the issuance and signed first document in that order through your wallet. The DID resolves after both transactions have been mined. If the issuance is mined but the document is missing, resolution returns `404 issuedWithoutDocument`. Check that the issuance output is still unspent before retrying publication against that original output.

## Update or rotate

Either holder can start an update by spending the current document into a two-signature funding output. Prepare the replacement document with the new public key. For a routine update, keep the previous keys.

```ts
if (!proposal.change) throw new Error('Supply another fee output')
const funding = await buildFunding({ previous: first, signer: subject, fee: proposal.change })
if (!funding.change) throw new Error('Supply another fee output')
const rotated = { ...keys, subjectKey: newSubjectKey }
const update = await prepareDocument({
  previous: funding.tx, did, keys: rotated,
  document: didDocument({ did, subjectKey: rotated.subjectKey, controllerDid }),
  fee: funding.change,
})
```

Repeat the independent signing process with `update.tx` and `funding.tx`. Both **outgoing** keys sign. For a controller rotation, set the new controller key and update the controller DID as appropriate. External signers must return low-S signatures. The signing helpers check the funding spend against its parent to prevent a second rotation during a handover.

If the funding transaction came from raw bytes, attach its verified parent document transaction before rotating keys. Each signer and the coordinator must do this independently. With the transactions above, the parent is `first`.

```ts
const previous = Transaction.fromHex(funding.tx.toHex())
const parent = Transaction.fromHex(first.toHex())
const input = previous.inputs.find(i => i.sourceTXID === parent.id('hex') && i.sourceOutputIndex === 0)
if (!input) throw new Error('Funding does not spend the expected document')
input.sourceTransaction = parent
const signatureForUpdate = signDocument({ tx: Transaction.fromHex(update.tx.toHex()), previous, did, signer: myLocalKey })
```

Use the same `previous` when calling `finaliseDocument`. For a detached update that retains both keys, supply the original `did` and independently check the funding spend and its parent before signing.

Arrange both approvals before submitting funding. While a mined funding output is unspent, the last published document remains visible with `pendingUpdate: true`. Neither holder can deactivate alone in this state. Spending a document directly into another document invalidates the chain. See [compatibility and upgrades](compatibility.md) for existing histories.

After submitting the funding and signed update in order, verify the new `versionId` against the signed document transaction ID. For historical checks, resolve the DID with `?versionId=` followed by the relevant document transaction ID. Check deactivation separately before accepting any key for current use.

## Deactivate

Either current key can revoke the DID from the latest document. For example, after the subject rotation above, use the new subject's private key.

```ts
const revocation = await buildRevocation({ previous: update.tx, signer: newSubject })
```

Only do this after the update is fully signed and published. By default the full value of the document output pays the fee. Check that it covers the transaction at your broadcaster's fee rate. If it falls short, use the following alternative with an unspent P2PKH output you control. The example uses the update's change.

```ts
if (!update.change) throw new Error('Supply another unspent fee output')
const fundedRevocation = await buildRevocation({
  previous: update.tx, signer: newSubject, fee: update.change,
})
```

The DID spend remains input 0 and the revocation marker remains zero-valued output 0. The wallet signs the extra input. Review the total fee and any change before submitting. Change, when present, goes to the fee key at output 1. Keep the returned `change` object private because it contains that key. If `change` is null, the entire input value pays the fee.

Submit only the chosen revocation. Once mined, it permanently deactivates the identifier. Earlier documents remain public.

## Before publishing

- Check that each transaction spends the intended outputs. With the source transactions and their proofs attached, run `await tx.verify('scripts only')` before broadcasting. Script checks do not establish inclusion, unspent status or acceptance by a miner.
- Check the fee policy of your broadcaster. The builders default to one satoshi per byte and a nominal DID output of 300 satoshis. The `feeRate` and `value` options control those values. If `change` is null, supply a fresh fee output for the next step.
- When using another signer, follow section 3.5. Use `ALL | FORKID`, include the complete locking script through the last payload byte, and check how many hashes the signature primitive applies. `spendDigest` supplies the first SHA-256 for the SDK, which applies the second.
- Review every field and extension manually. Never publish personal data, private keys, credentials or private service endpoints. The library detects common private key fields, but arbitrary strings can still contain sensitive information. Removing a field from a later version leaves the original bytes public.
