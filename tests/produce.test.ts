import { Curve, MerklePath, P2PKH, PrivateKey, PublicKey, Signature, Transaction, UnlockingScript } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import {
  buildDocument, buildFunding, buildIssuance, buildRevocation, didDocument, documentLockingScript, finaliseDocument,
  fundingLockingScript, issuanceLockingScript, prepareDocument, revocationLockingScript, signDidSpend, signDocument, type Utxo,
} from '../src/produce.js'
import { resolve } from '../src/resolve.js'
import { didFromTxid, readDidOutput, spendDigest } from '../src/script.js'
import { StubBackend } from './helpers/stub-backend.js'
import { documentFor, documentScript, issuanceScript, spend, SUBJECT } from './helpers/synthetic.js'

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

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])('rejects an invalid fee rate %s before signing', async feeRate => {
    await expect(buildIssuance({ keys, identityCode: CODE, fee: coins(wallet, 5_000), feeRate })).rejects.toThrow(/fee rate/)
  })

  it.each([Number.NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])('checks every satoshi amount before signing (%s)', async value => {
    await expect(buildIssuance({ keys, identityCode: CODE, fee: coins(wallet, 5_000), value })).rejects.toThrow(/satoshi/)
  })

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
    expect(revocation.tx.inputs).toHaveLength(1)
    expect(revocation.change).toBeNull()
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

describe('produce: signing boundaries', () => {
  const wallet = PrivateKey.fromRandom()
  const subject = PrivateKey.fromRandom()
  const controller = PrivateKey.fromRandom()
  const keys = { subjectKey: pub(subject), controllerKey: pub(controller) }
  const signers: [PrivateKey, PrivateKey] = [subject, controller]
  async function issue() {
    const issuance = await buildIssuance({ keys, identityCode: CODE, fee: coins(wallet, 20_000) })
    const did = didFromTxid(issuance.tx.id('hex'))
    const document = didDocument({ did, subjectKey: keys.subjectKey })
    return { previous: issuance.tx, fee: issuance.change!, document, did }
  }

  it('returns positive change even when it is smaller than the fee', async () => {
    const built = await buildIssuance({ keys, identityCode: 'sample', fee: coins(wallet, 860) })
    expect(built.change?.vout).toBe(1)
    const paid = 860 - built.tx.outputs.reduce((sum, output) => sum + output.satoshis!, 0)
    expect(paid).toBeGreaterThanOrEqual(built.tx.toBinary().length)
    expect(paid).toBeLessThanOrEqual(built.tx.toBinary().length + 4)
    expect(built.tx.outputs[1]!.satoshis).toBeGreaterThan(0)
    expect(await built.tx.verify('scripts only')).toBe(true)
  })

  it('rejects high-S signatures from external signers without altering the proposal', async () => {
    const args = await issue()
    const { tx } = await prepareDocument(args)
    const request = { previous: args.previous, tx }
    const first = signDocument({ ...request, signer: subject })
    const second = signDocument({ ...request, signer: controller })
    const sig = Signature.fromDER(first.slice(0, -2), 'hex')
    const high = new Signature(sig.r, new Curve().n.sub(sig.s)).toDER('hex') + first.slice(-2)
    const proposal = tx.toHex()
    expect(() => finaliseDocument({ ...request, signatures: [high, second] })).toThrow(/low-S/)
    expect(tx.toHex()).toBe(proposal)
    const signed = finaliseDocument({ ...request, signatures: [first, second] })
    expect(await signed.verify('scripts only')).toBe(true)
  })

  it('revokes a low-value document with a separate fee input and returns change to its owner', async () => {
    const args = await issue()
    const doc = await buildDocument({ ...args, signers, value: 50 })
    const request = { previous: doc.tx, signer: subject }
    await expect(buildRevocation(request)).rejects.toThrow(/does not cover the fee/)

    const fee = doc.change!
    const { tx, change } = await buildRevocation({ ...request, fee })
    expect(await tx.verify('scripts only')).toBe(true)
    expect(signersOf(tx, keys)).toEqual(['subjectKey'])
    expect(tx.inputs.map(i => [i.sourceTXID, i.sourceOutputIndex])).toEqual([[doc.tx.id('hex'), 0], [fee.tx.id('hex'), fee.vout]])
    expect(tx.outputs[0]!.satoshis).toBe(0)
    expect(readDidOutput(tx.outputs[0]!.lockingScript)?.kind).toBe('revocation')
    expect(change!.tx).toBe(tx)
    expect(change!.vout).toBe(1)
    expect(change!.key).toBe(wallet)
    expect(tx.outputs[1]!.lockingScript.toHex()).toBe(fee.tx.outputs[fee.vout]!.lockingScript.toHex())
    const paid = 50 + fee.tx.outputs[fee.vout]!.satoshis! - tx.outputs[1]!.satoshis!
    expect(paid).toBeGreaterThanOrEqual(tx.toBinary().length)
    const backend = new StubBackend()
    backend.add(args.previous, 100)
    backend.add(doc.tx, 101)
    backend.add(tx, 102)
    expect((await resolve(args.did, backend)).status).toBe(410)
  })

  it('checks the fee source and DID signer independently on revocation', async () => {
    const doc = await buildDocument({ ...await issue(), signers })
    const fee = doc.change!
    await expect(buildRevocation({ previous: doc.tx, signer: subject, fee: { ...fee, key: controller } })).rejects.toThrow(/fee key/)
    await expect(buildRevocation({ previous: doc.tx, signer: wallet, fee })).rejects.toThrow(/signer/)
  })

  it('prevents publication under a different identifier, key or signer order', async () => {
    const args = await issue()
    await expect(buildDocument({ ...args, signers, document: { ...args.document, id: didFromTxid('cd'.repeat(32)) } })).rejects.toThrow(/document/)
    await expect(buildDocument({ ...args, signers, keys: { ...keys, controllerKey: pub(wallet) } })).rejects.toThrow(/keys/)
    await expect(buildDocument({ ...args, signers, document: didDocument({ did: args.did, subjectKey: pub(wallet) }) })).rejects.toThrow(/document/)
    await expect(buildDocument({ ...args, signers: [controller, subject] })).rejects.toThrow(/sign/)
    const original = await buildDocument({ ...args, signers })
    await expect(buildFunding({ previous: original.tx, signer: wallet, fee: original.change! })).rejects.toThrow(/sign/)
    await expect(buildRevocation({ previous: original.tx, signer: wallet })).rejects.toThrow(/sign/)
    const funding = await buildFunding({ previous: original.tx, signer: subject, fee: original.change! })
    const wrongDid = didDocument({ did: didFromTxid('de'.repeat(32)), subjectKey: keys.subjectKey })
    await expect(buildDocument({ previous: funding.tx, fee: funding.change!, signers, document: wrongDid })).rejects.toThrow(/document/)
  })

  it('rotates the controller with outgoing signatures and honours only the new key afterwards', async () => {
    const args = await issue()
    const original = await buildDocument({ ...args, signers })
    const funding = await buildFunding({ previous: original.tx, signer: controller, fee: original.change! })
    const incoming = PrivateKey.fromRandom()
    const rotated = { ...keys, controllerKey: pub(incoming) }
    const update = await buildDocument({ ...args, previous: funding.tx, fee: funding.change!, keys: rotated, signers })
    expect(await update.tx.verify('scripts only')).toBe(true)
    expect(signersOf(update.tx, keys)).toEqual(['subjectKey', 'controllerKey'])
    await expect(buildRevocation({ previous: update.tx, signer: controller })).rejects.toThrow(/sign/)
    const revoked = await buildRevocation({ previous: update.tx, signer: incoming })
    expect(await revoked.tx.verify('scripts only')).toBe(true)
  })

  it.each(['sign', 'finalise'])('refuses to %s a remote proposal with a private key field', operation => {
    const previous = spend(null, issuanceScript(), 300)
    const did = didFromTxid(previous.id('hex'))
    const payload = documentFor(did, { extension: { privateKeyBase64UrlEncoded: 'redacted' } })
    const tx = Transaction.fromHex(spend(previous, documentScript(payload), 300).toHex())
    const chunks = tx.inputs[0]!.unlockingScript!.chunks
    const signature = (i: number) => Buffer.from(chunks[i]!.data!).toString('hex')
    const request = { tx, previous, did }
    if (operation === 'sign') {
      expect(() => signDocument({ ...request, signer: SUBJECT })).toThrow(/private key/)
    } else {
      expect(() => finaliseDocument({ ...request, signatures: [signature(1), signature(2)] })).toThrow(/private key/)
    }
  })

  it('co-signs serialised transactions independently and verifies the signed bytes before assembly', async () => {
    const args = await issue()
    const proposal = await prepareDocument(args)
    const proposalId = proposal.tx.id('hex')
    const remote = () => ({ tx: Transaction.fromHex(proposal.tx.toHex()), previous: Transaction.fromHex(args.previous.toHex()), did: args.did })
    const first = signDocument({ ...remote(), signer: subject })
    const second = signDocument({ ...remote(), signer: controller })
    const local = { tx: proposal.tx, previous: args.previous, did: args.did }
    expect(() => signDocument({ ...remote(), signer: wallet })).toThrow(/sign/)
    expect(() => signDocument({ ...remote(), did: didFromTxid('bc'.repeat(32)), signer: controller })).toThrow(/document/)
    expect(() => finaliseDocument({ ...local, signatures: [second, first] })).toThrow(/signature/)
    const altered = remote()
    altered.tx.outputs[1]!.satoshis! -= 1
    expect(() => finaliseDocument({ ...altered, signatures: [first, second] })).toThrow(/signature/)
    const signed = finaliseDocument({ ...local, signatures: [first, second] })
    expect(await signed.verify('scripts only')).toBe(true)
    expect(signed.id('hex')).not.toBe(proposalId)
    expect(signed.id('hex')).toBe(Transaction.fromHex(signed.toHex()).id('hex'))
    expect(proposal.change!.tx.id('hex')).toBe(signed.id('hex'))
  })

  it('accepts one authorised handover and refuses a second key change or conflicting parent', async () => {
    const args = await issue()
    const original = await buildDocument({ ...args, signers })
    const funding = await buildFunding({ previous: original.tx, signer: controller, fee: original.change! })
    const incoming = PrivateKey.fromRandom()
    const newKeys = { ...keys, controllerKey: pub(incoming) }
    funding.tx.outputs[0]!.lockingScript = fundingLockingScript(newKeys, CODE)
    await funding.tx.sign()
    const locked = original.tx.outputs[0]!
    const sign = (signer: PrivateKey) => {
      funding.tx.inputs[0]!.unlockingScript = signDidSpend({
        tx: funding.tx, inputIndex: 0, signers: [signer], lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis!,
      })
    }
    const plan = { ...args, previous: funding.tx, fee: funding.change! }
    sign(controller)
    const updated = await buildDocument({ ...plan, signers: [subject, incoming] })
    expect(await updated.tx.verify('scripts only')).toBe(true)
    await expect(prepareDocument({ ...plan, keys })).rejects.toThrow(/keys/)
    const detached = Transaction.fromHex(funding.tx.toHex())
    await expect(prepareDocument({ ...plan, previous: detached, keys })).rejects.toThrow(/parent/)
    detached.inputs[0]!.sourceTransaction = Transaction.fromHex(original.tx.toHex())
    await expect(prepareDocument({ ...plan, previous: detached, keys })).rejects.toThrow(/keys/)
    sign(subject)
    await expect(prepareDocument(plan)).rejects.toThrow(/sign/)
    funding.tx.inputs[0]!.sourceTXID = 'ba'.repeat(32)
    await expect(prepareDocument(plan)).rejects.toThrow(/parent/)
  })

  it('requires an independent identifier for a detached funding transaction', async () => {
    const args = await issue()
    const original = await buildDocument({ ...args, signers })
    const funding = await buildFunding({ previous: original.tx, signer: subject, fee: original.change! })
    const detached = { previous: Transaction.fromHex(funding.tx.toHex()), document: args.document, fee: funding.change!, signers }
    await expect(buildDocument(detached)).rejects.toThrow(/DID/)
    const updated = await buildDocument({ ...detached, did: args.did })
    expect(signersOf(updated.tx, keys)).toEqual(['subjectKey', 'controllerKey'])
    const rotation = { ...args, previous: funding.tx, keys: { ...keys, controllerKey: pub(wallet) }, fee: funding.change! }
    const { tx } = await prepareDocument(rotation)
    const request = { previous: detached.previous, tx, signer: subject, did: args.did }
    expect(() => signDocument(request)).toThrow(/parent/)
    detached.previous.inputs[0]!.sourceTransaction = Transaction.fromHex(original.tx.toHex())
    expect(signDocument(request)).toBe(signDocument({ ...request, previous: funding.tx }))
  })

  it('refuses empty identity codes, invalid points and non-P2PKH fee sources', async () => {
    expect(() => issuanceLockingScript(keys, '')).toThrow(/identity/)
    expect(() => documentLockingScript(keys, CODE, { nested: [PrivateKey.fromRandom()] })).toThrow(/private/)
    expect(() => issuanceLockingScript({ ...keys, subjectKey: '02' + 'ff'.repeat(32) }, CODE)).toThrow(/compressed/)
    await expect(buildIssuance({ keys, identityCode: CODE, fee: { ...coins(wallet, 10_000), key: controller } })).rejects.toThrow(/fee/)
  })
})
