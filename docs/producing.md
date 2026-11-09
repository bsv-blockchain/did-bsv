# Issuing and managing a did:bsv

This guide explains how to create, update and deactivate identifiers using the producer library. It follows the [specification](../spec/did-bsv.md) sections 3 and 5 and uses the producer library in `src/produce.ts`, which built every transaction in the [vectors](../vectors/README.md). The library is part of this repository; until it is published to npm, build the repository with `npm run build` and import from `dist/index.js`, or copy `src/produce.ts` and `src/script.ts` into your own project alongside `@bsv/sdk`.

Nothing here is specific to the Association. Anyone with a funded key can issue identifiers, and a resolver reads them all the same way.

## What you need

- Node 22 or later and `@bsv/sdk`.
- A P2PKH key holding a few thousand satoshis. It pays fees and never appears in a DID. The nine transactions of the reference set cost 6,866 satoshis in total.
- Two secp256k1 key pairs, or one if the subject is its own controller.
- A way to broadcast a raw transaction and to fetch one by id. The examples use the WhatsOnChain API; any node or broadcaster works.
- An identity code: a short string that names your deployment in every output, for example your organisation's short name. Keep it constant across a chain.

## Keys and roles

Every DID output names two keys in order: the subject's, then the controller's. The controller is whoever issues the DID; the subject is whoever it identifies. Where they are the same party, use the same key in both slots. Both keys must sign to create a document and to update one; either alone can deactivate. Key rotation requires both existing keys. The method provides no recovery if either private key is lost. Keep both private keys secure for the life of the identifier.

## Create

Creation is two transactions. The first, the issuance, has nothing in it but the two keys; its id becomes the identifier. The second carries the document and must spend the issuance with both signatures.

```ts
import { PrivateKey, Transaction } from '@bsv/sdk'
import { buildIssuance, buildDocument, didDocument, didFromTxid, type Utxo } from '@bsv/did-bsv'

const subject = PrivateKey.fromWif(process.env.SUBJECT_WIF!)
const controller = PrivateKey.fromWif(process.env.CONTROLLER_WIF!)
const wallet = PrivateKey.fromWif(process.env.WALLET_WIF!)
const keys = { subjectKey: subject.toPublicKey().toString(), controllerKey: controller.toPublicKey().toString() }

// A P2PKH output the wallet key can spend. Fetch the transaction that holds it.
const funding: Utxo = { tx: Transaction.fromHex(await rawTx(fundingTxid)), vout: fundingVout, key: wallet }

const issuance = await buildIssuance({ keys, identityCode: 'example', fee: funding })
await broadcast(issuance.tx)
const did = didFromTxid(issuance.tx.id('hex'))

const document = await buildDocument({
  previous: issuance.tx,
  signers: [subject, controller],
  document: didDocument({ did, subjectKey: keys.subjectKey, controllerDid: 'did:bsv:...' }),
  fee: issuance.change!,
})
await broadcast(document.tx)
```

`didDocument` writes the section 4 profile: the subject key as the one verification method, `authentication` naming it, and `controller` when you pass one. Pass `extra` to add properties such as `assertionMethod` or `service`. Omit `controllerDid` for a self-controlled DID, and pass the same private key twice as `signers`.

The two transactions can be broadcast back to back; the second spends the first in the mempool. The DID resolves once both are mined. If the document transaction is refused, do not issue again: the issuance output is unspent and the document can be written against it later. An identifier with an issuance and no document resolves as `notFound` with reason `issuedWithoutDocument`, which is exactly that state.

## Update

An update is also two transactions, and the order matters. First a funding transaction spends the current document's output; it needs one signature, from either party. Then the new document spends the funding output, which is two of two, so both parties sign. That is what makes every version co-signed. A document that spends a document directly is not an update, and a resolver rejects the whole chain as `invalidDidData`.

```ts
import { buildFunding } from '@bsv/did-bsv'

const funding = await buildFunding({ previous: document.tx, signer: subject, fee: document.change! })
await broadcast(funding.tx)

const next = await buildDocument({
  previous: funding.tx,
  signers: [subject, controller],
  document: didDocument({ did, subjectKey: keys.subjectKey, controllerDid: 'did:bsv:...', extra: { service: [] } }),
  fee: funding.change!,
})
await broadcast(next.tx)
```

To rotate a key, pass `keys` with the new key in the rotated slot and list the new key in the document. The signers are still the keys of the funding output being spent, so a rotation is authorised by the outgoing key and the other party's key:

```ts
const rotated = { subjectKey: newSubject.toPublicKey().toString(), controllerKey: keys.controllerKey }
const next = await buildDocument({
  previous: funding.tx,
  signers: [subject, controller],
  keys: rotated,
  document: didDocument({ did, subjectKey: rotated.subjectKey, controllerDid: 'did:bsv:...' }),
  fee: funding.change!,
})
```

From then on, spends of the new output are signed by `newSubject` and `controller`. Previous versions stay on chain with their block times, so anything signed under the old key is still verifiable against the version that was current.

## Deactivate

A revocation spends the current document's output into a zero-value, unspendable output. One signature, from either party, and no fee input: the document output's value pays the fee.

```ts
import { buildRevocation } from '@bsv/did-bsv'

const revocation = await buildRevocation({ previous: document.tx, signer: subject })
await broadcast(revocation.tx)
```

This is permanent. The DID resolves as 410 with its last document and `deactivated: true`, and nothing can be appended to the chain.

## Broadcasting, fees and change

The builders take a `fee` output and return `change`, a new output under the same wallet key, so each transaction funds the next. The fee is one satoshi per byte by default (`feeRate` overrides it), and every DID output carries 300 satoshis (`value` overrides it). A revocation takes no fee source.

```ts
async function broadcast(tx: Transaction): Promise<string> {
  const res = await fetch('https://api.whatsonchain.com/v1/bsv/main/tx/raw', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ txhex: tx.toHex() }),
  })
  if (!res.ok) throw new Error(`broadcast refused: ${await res.text()}`)
  return tx.id('hex')
}

async function rawTx(txid: string): Promise<string> {
  return (await fetch(`https://api.whatsonchain.com/v1/bsv/main/tx/${txid}/hex`)).text()
}
```

Before broadcasting anything that spends real satoshis, run `await tx.verify('scripts only')`. It executes every input's unlocking script against the output it spends, multisig included, and returns `true` only if the network would accept the signatures. The library's tests do this for every transaction they build.

## Signing

The library signs exactly as specification section 3.5 requires: sighash `ALL | FORKID`, the scriptCode is the whole locking script including everything after `OP_RETURN`, and the signatures sit after `OP_0` in key order, subject first. If you sign with other tooling, the two mistakes that produce a signature the network rejects are truncating the scriptCode at `OP_RETURN` and hashing the preimage twice yourself before handing it to a signer that hashes once. `spendDigest` in `src/script.ts` computes the digest to sign, and the conformance test of the same name verifies it against the signatures on mainnet.

## What goes in the document

Only what the method needs: keys and, where relevant, the controller. The document is public forever, so never put personal data in it, and prefer identifying an organisation, a device or a role rather than a person. Services are allowed but each one is permanent too. Keep documents small; every byte is paid for once and stored by every node.

## Mistakes to avoid

- Spending a document output with a new document. It is not an update and it freezes the identifier.
- Issuing a second time because the first document was refused. Write the document against the existing issuance instead.
- Changing the identity code part way through a chain, or reusing another deployment's code.
- Treating a mempool transaction as published. Resolvers read only mined transactions.
- Losing either key. Rotation needs the outgoing key and the other party's; nothing else can change the document.

## A complete example

`scripts/mint-reference-set.ts` is the whole of this guide as one program. It issued the three reference identifiers in the vectors: a self-controlled controller DID, a two-party DID updated through a funding transaction with a subject key rotation, and a two-party DID deactivated by its subject. Run it with `--dry-run` against a funded key to see every transaction it would build without sending any.
