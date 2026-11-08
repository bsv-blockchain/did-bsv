import { MerklePath, P2PKH, PrivateKey, PublicKey, Signature, Transaction, UnlockingScript } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { buildDocument, buildFunding, buildIssuance, buildRevocation, didDocument, documentLockingScript, fundingLockingScript, issuanceLockingScript, revocationLockingScript, type Utxo } from '../src/produce.js'
import { resolve } from '../src/resolve.js'
import { didFromTxid, readDidOutput, spendDigest } from '../src/script.js'
import { StubBackend } from './helpers/stub-backend.js'

const CODE = 'reference'

/** A mined P2PKH output `key` can spend, standing in for a wallet's coins. */
function coins(key: PrivateKey, satoshis: number): Utxo {
  const tx = new Transaction()
  tx.addInput({ sourceTXID: '11'.repeat(32), sourceOutputIndex: 0, unlockingScript: new UnlockingScript([]), sequence: 0xffffffff })
  tx.addOutput({ lockingScript: new P2PKH().lock(key.toPublicKey().toHash() as number[]), satoshis })
  tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), 1)
  return { tx, vout: 0, key }
}

const pub = (k: PrivateKey): string => k.toPublicKey().toString()

/** Which of the two keys each signature in input 0 verifies against. */
function signersOf(tx: Transaction, keys: { subjectKey: string; controllerKey: string }): string[] {
  const prev = tx.inputs[0]!.sourceTransaction!.outputs[0]!
  const digest = spendDigest({ tx, inputIndex: 0, lockedScript: prev.lockingScript, lockedSatoshis: prev.satoshis! })
  return tx.inputs[0]!.unlockingScript!.chunks.slice(1).map((c) => {
    const sig = Signature.fromDER(c.data!.slice(0, -1))
    const who = (['subjectKey', 'controllerKey'] as const).filter((k) => PublicKey.fromString(keys[k]).verify(digest, sig))
    return who.join('+')
  })
}

describe('produce: scripts', () => {
  it('writes the four output scripts the reader reads back', () => {
    const keys = { subjectKey: pub(PrivateKey.fromRandom()), controllerKey: pub(PrivateKey.fromRandom()) }
    const doc = { '@context': 'https://www.w3.org/ns/did/v1', id: 'did:bsv:' + 'ab'.repeat(32), v: 1 }
    expect(readDidOutput(issuanceLockingScript(keys, CODE))).toEqual({ kind: 'issuance', ...keys, identityCode: CODE })
    expect(readDidOutput(fundingLockingScript(keys, CODE))).toEqual({ kind: 'funding', ...keys, identityCode: CODE })
    expect(readDidOutput(documentLockingScript(keys, CODE, doc))).toMatchObject({ kind: 'document', ...keys, identityCode: CODE, document: doc })
    expect(readDidOutput(revocationLockingScript(CODE))).toEqual({ kind: 'revocation', identityCode: CODE })
  })

  it('refuses a key that is not a compressed point', () => {
    expect(() => issuanceLockingScript({ subjectKey: '04' + 'ab'.repeat(64), controllerKey: pub(PrivateKey.fromRandom()) }, CODE)).toThrow(/compressed/)
  })
})

describe('produce: a two-party life cycle', () => {
  const wallet = PrivateKey.fromRandom()
  const subject = PrivateKey.fromRandom()
  const subject2 = PrivateKey.fromRandom()
  const controller = PrivateKey.fromRandom()
  const keys = { subjectKey: pub(subject), controllerKey: pub(controller) }

  it('issues, documents, funds and updates with a rotation, every input passing script evaluation', async () => {
    const backend = new StubBackend()
    let fee: Utxo = coins(wallet, 20_000)
    const startingCoins = fee.tx.outputs[0]!.satoshis!

    const issuance = await buildIssuance({ keys, identityCode: CODE, fee })
    expect(await issuance.tx.verify('scripts only')).toBe(true)
    backend.add(issuance.tx, 100, 1_000)
    const did = didFromTxid(issuance.tx.id('hex'))
    fee = issuance.change!

    const doc1 = await buildDocument({ previous: issuance.tx, signers: [subject, controller], document: didDocument({ did, subjectKey: keys.subjectKey, controllerDid: 'did:bsv:' + 'cc'.repeat(32) }), fee })
    expect(await doc1.tx.verify('scripts only')).toBe(true)
    expect(signersOf(doc1.tx, keys)).toEqual(['subjectKey', 'controllerKey'])
    backend.add(doc1.tx, 101, 1_060)
    fee = doc1.change!

    // Either party alone may start an update. Here the subject does.
    const funding = await buildFunding({ previous: doc1.tx, signer: subject, fee })
    expect(await funding.tx.verify('scripts only')).toBe(true)
    expect(signersOf(funding.tx, keys)).toEqual(['subjectKey'])
    expect(readDidOutput(funding.tx.outputs[0]!.lockingScript)).toEqual({ kind: 'funding', ...keys, identityCode: CODE })
    backend.add(funding.tx, 102, 1_120)
    fee = funding.change!

    // Both must finish it. This update rotates the subject key.
    const rotated = { subjectKey: pub(subject2), controllerKey: keys.controllerKey }
    const doc2 = await buildDocument({ previous: funding.tx, signers: [subject, controller], keys: rotated, document: didDocument({ did, subjectKey: rotated.subjectKey }), fee })
    expect(await doc2.tx.verify('scripts only')).toBe(true)
    expect(signersOf(doc2.tx, keys)).toEqual(['subjectKey', 'controllerKey'])
    backend.add(doc2.tx, 103, 1_180)
    fee = doc2.change!

    const got = await resolve(did, backend)
    expect(got.status).toBe(200)
    expect(got.result.didDocument).toEqual(didDocument({ did, subjectKey: rotated.subjectKey }))
    expect(got.result.didDocumentMetadata).toMatchObject({ versionId: doc2.tx.id('hex'), created: '1970-01-01T00:16:40Z', updated: '1970-01-01T00:19:40Z' })
    expect(readDidOutput(doc2.tx.outputs[0]!.lockingScript)).toMatchObject(rotated)

    // Fees came out of the wallet's coins and the rest chained through as change.
    const spent = startingCoins - fee.tx.outputs[fee.vout]!.satoshis!
    expect(spent).toBeGreaterThan(4 * 300)
    expect(spent).toBeLessThan(6_000)
  })

  it('revokes with one signature and resolves as deactivated carrying the last document', async () => {
    const backend = new StubBackend()
    const fee = coins(wallet, 5_000)
    const issuance = await buildIssuance({ keys, identityCode: CODE, fee })
    backend.add(issuance.tx, 100, 1_000)
    const did = didFromTxid(issuance.tx.id('hex'))
    const doc = await buildDocument({ previous: issuance.tx, signers: [subject, controller], document: didDocument({ did, subjectKey: keys.subjectKey }), fee: issuance.change! })
    backend.add(doc.tx, 101, 1_060)
    const revocation = await buildRevocation({ previous: doc.tx, signer: controller })
    expect(await revocation.tx.verify('scripts only')).toBe(true)
    expect(signersOf(revocation.tx, keys)).toEqual(['controllerKey'])
    expect(revocation.tx.outputs).toHaveLength(1)
    expect(revocation.tx.outputs[0]!.satoshis).toBe(0)
    backend.add(revocation.tx, 102, 1_120)

    const got = await resolve(did, backend)
    expect(got.status).toBe(410)
    expect(got.result.didDocument).toEqual(didDocument({ did, subjectKey: keys.subjectKey }))
    expect(got.result.didDocumentMetadata).toMatchObject({ deactivated: true, versionId: doc.tx.id('hex') })
  })

  it('will not build a document directly on a document, or anything on a revocation', async () => {
    const fee = coins(wallet, 5_000)
    const issuance = await buildIssuance({ keys, identityCode: CODE, fee })
    const did = didFromTxid(issuance.tx.id('hex'))
    const doc = await buildDocument({ previous: issuance.tx, signers: [subject, controller], document: didDocument({ did, subjectKey: keys.subjectKey }), fee: issuance.change! })
    await expect(buildDocument({ previous: doc.tx, signers: [subject, controller], document: {}, fee: doc.change! })).rejects.toThrow(/only spend an issuance or funding/)
    await expect(buildFunding({ previous: issuance.tx, signer: subject, fee: doc.change! })).rejects.toThrow(/only spend a document/)
    const revocation = await buildRevocation({ previous: doc.tx, signer: subject })
    await expect(buildFunding({ previous: revocation.tx, signer: subject, fee: doc.change! })).rejects.toThrow(/cannot be spent/)
  })

  it('a self-controlled DID signs twice with its one key', async () => {
    const backend = new StubBackend()
    const self = { subjectKey: pub(controller), controllerKey: pub(controller) }
    const issuance = await buildIssuance({ keys: self, identityCode: CODE, fee: coins(wallet, 5_000) })
    backend.add(issuance.tx, 100, 1_000)
    const did = didFromTxid(issuance.tx.id('hex'))
    const doc = await buildDocument({ previous: issuance.tx, signers: [controller, controller], document: didDocument({ did, subjectKey: self.subjectKey }), fee: issuance.change! })
    expect(await doc.tx.verify('scripts only')).toBe(true)
    backend.add(doc.tx, 101, 1_060)
    expect((await resolve(did, backend)).status).toBe(200)
  })
})
