import { PrivateKey, Transaction } from '@bsv/sdk'
import { describe, expect, it, vi } from 'vitest'
import { FixtureBackend } from '../src/chain/fixture.js'
import { DID_CONTEXT } from '../src/document.js'
import { didDocument, documentLockingScript, fundingLockingScript } from '../src/produce.js'
import { resolve } from '../src/resolve.js'
import { didFromTxid } from '../src/script.js'
import { StubBackend } from './helpers/stub-backend.js'
import { SUBJECT, CONTROLLER, documentFor, documentScript, fundingScript, issuanceScript, revocationScript, spend } from './helpers/synthetic.js'
import { loadVectors } from './helpers/vectors.js'

const replacement = PrivateKey.fromRandom()
const keys = (subject = SUBJECT, controller = CONTROLLER) => ({
  subjectKey: subject.toPublicKey().toString(), controllerKey: controller.toPublicKey().toString(),
})

function issued() {
  const backend = new StubBackend()
  const issuance = spend(null, issuanceScript(), 300)
  const did = didFromTxid(backend.add(issuance, 100))
  const doc = spend(issuance, documentScript(documentFor(did)), 300)
  return { backend, issuance, did, doc }
}

function active() {
  const chain = issued()
  chain.backend.add(chain.doc, 101)
  return chain
}

describe('evidence at the backend boundary', () => {
  it('does not report a tracker implementation error as a rejected proof', async () => {
    const { backend, did } = active()
    const tracker = backend.chainTracker()
    vi.spyOn(tracker, 'isValidRootForHeight').mockRejectedValue(new Error('tracker failed'))
    vi.spyOn(backend, 'chainTracker').mockReturnValue(tracker)
    await expect(resolve(did, backend)).rejects.toThrow('tracker failed')
  })

  it('cannot turn a recorded revocation into an active DID by omitting spend evidence', async () => {
    const vector = (await loadVectors()).find(v => v.name === 'mainnet-deactivated')!
    const doc = vector.chain.at(-2)!
    expect(doc.kind).toBe('document')
    Reflect.deleteProperty(doc, 'spentBy')
    expect(await resolve(vector.did, new FixtureBackend([vector]))).toMatchObject({
      status: 503, result: { didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' } },
    })
  })

  it('checks each public inclusion proof against the recorded block header root', async () => {
    for (const vector of await loadVectors()) {
      for (const { beef, txid, block } of vector.chain) {
        const path = Transaction.fromHexBEEF(beef).merklePath!
        if (block.height === 974552) {
          expect(path.computeRoot(txid)).toBe('cf5abd0121ed3ddd8ab6e7c198147e14051cd9e5f0802c8c0fcb45492f48a863')
        }
      }
    }
  })

  it.each(['hash', 'time'])('refuses a conflicting block %s within one height, even for an earlier version', async field => {
    const vector = (await loadVectors()).find(v => v.name === 'mainnet-updated')!
    const update = vector.chain[3]!
    expect(update.block.height).toBe(vector.chain[2]!.block.height)
    if (field === 'hash') update.block.hash = 'ab'.repeat(32)
    else update.block.time++
    const source = new FixtureBackend([vector])
    for (const versionId of [undefined, vector.chain[1]!.txid]) {
      const result = await resolve(vector.did, source, { versionId })
      expect(result.status).toBe(503)
      expect(result.result.didResolutionMetadata.error).toBe('serviceUnavailable')
      expect(result.result.didDocument).toBeNull()
    }
  })

  it('rejects a different transaction returned for a requested ID', async () => {
    const { did, backend, doc } = active()
    const wrong = await backend.getTransaction(doc.id('hex'))
    vi.spyOn(backend, 'getTransaction').mockResolvedValueOnce(wrong)
    expect((await resolve(did, backend)).status).toBe(503)
  })

  it.each(['tip', 'height', 'path', 'wrong spend', 'missing spend', 'wrong unconfirmed spend'])('refuses incomplete or inconsistent %s evidence', async (kind) => {
    const { did, backend, issuance, doc } = active()
    const mined = (await backend.getTransaction(doc.id('hex')))!
    if (kind === 'tip') backend.tip = 100
    if (kind === 'height') mined.block!.height++
    if (kind === 'path') doc.merklePath = undefined
    if (kind === 'missing spend') backend.lie(doc.id('hex'), 0, 'cd'.repeat(32))
    if (kind.includes('wrong')) {
      const other = spend(null, documentScript(documentFor(did)), 300)
      backend.lie(issuance.id('hex'), 0, backend.add(other, kind.includes('unconfirmed') ? null : 102))
    }
    const got = await resolve(did, backend)
    expect(got.status).toBe(503)
    expect(got.result.didDocument).toBeNull()
  })

  it('requires an explicit unspent or unconfirmed answer from custom backends', async () => {
    const { did, backend, doc } = active()
    const funding = spend(doc, fundingScript(), 300)
    const id = backend.add(funding, null)
    const pending = (await backend.getTransaction(id))!
    Reflect.deleteProperty(pending, 'block')
    expect((await resolve(did, backend)).status).toBe(503)
    const getSpend = backend.getSpend.bind(backend)
    Object.assign(backend, {
      getSpend: async (txid: string, vout: number) => txid === doc.id('hex') ? undefined : getSpend(txid, vout),
    })
    expect((await resolve(did, backend)).status).toBe(503)
  })

  it('bounds a walk even if a custom source stalls and passes cancellation to the scoped source', async () => {
    const { backend, did } = active()
    const forRequest = vi.fn((_signal: AbortSignal) => backend)
    backend.currentHeight = () => new Promise(() => {})
    const got = await resolve(did, Object.assign(backend, { forRequest }), { timeoutMs: 15 })
    expect(got.status).toBe(503)
    expect(forRequest.mock.calls[0]![0].aborted).toBe(true)
  })
})

describe('authorised histories', () => {
  it('preserves a signed inline URN term through publication and historical resolution after revocation', async () => {
    const { issuance, did, backend } = issued()
    const context = [DID_CONTEXT, { privateKeyJwk: 'urn:example:privateKeyJwk' }]
    const doc = spend(issuance, documentScript(documentFor(did, { '@context': context })), 300)
    const versionId = backend.add(doc, 101)
    const current = await resolve(did, backend)
    expect(current.status).toBe(200)
    expect(current.result.didDocument?.['@context']).toEqual(context)

    backend.add(spend(doc, revocationScript(), 0), 102)
    expect((await resolve(did, backend)).status).toBe(410)
    const history = await resolve(did, backend, { versionId })
    expect(history.status).toBe(200)
    expect(history.result.didDocument).toEqual(current.result.didDocument)
    expect(history.result.didDocumentMetadata).toMatchObject({ versionId, deactivated: true })
  })

  it('keeps a mined document while joint publication is pending and accepts funding at input 1', async () => {
    const { did, backend, doc } = active()
    const funding = spend(doc, fundingScript(), 300, { inputIndex: 1, signers: [CONTROLLER] })
    backend.add(funding, 102)
    const pending = await resolve(did, backend)
    expect(pending.status).toBe(200)
    expect(pending.result.didDocumentMetadata).toMatchObject({ pendingUpdate: true, versionId: doc.id('hex') })
    const next = spend(funding, documentScript(documentFor(did)), 300)
    backend.add(next, 103)
    const published = await resolve(did, backend)
    expect(published.result.didDocumentMetadata.pendingUpdate).toBeUndefined()
    expect(published.result.didDocumentMetadata.versionId).toBe(next.id('hex'))
  })

  it.each(['subject', 'controller'])('accepts a signed %s handover at funding with both incoming signatures', async (slot) => {
    const { did, backend, doc } = active()
    const subject = slot === 'subject' ? replacement : SUBJECT
    const controller = slot === 'controller' ? replacement : CONTROLLER
    const pair = keys(subject, controller)
    const funding = spend(doc, fundingLockingScript(pair, 'synthetic'), 300, { signers: [slot === 'subject' ? SUBJECT : CONTROLLER] })
    backend.add(funding, 102)
    const output = documentLockingScript(pair, 'synthetic', didDocument({ did, subjectKey: pair.subjectKey }))
    const current = spend(funding, output, 300, { signers: [subject, controller] })
    backend.add(current, 103)
    const got = await resolve(did, backend)
    expect(got.status).toBe(200)
    expect(got.result.didDocumentMetadata.versionId).toBe(current.id('hex'))
  })

  it('accepts a controller rotation by both outgoing keys and revocation by the incoming controller', async () => {
    const { did, backend, doc } = active()
    const funding = spend(doc, fundingScript(), 300)
    backend.add(funding, 102)
    const pair = keys(SUBJECT, replacement)
    const current = spend(funding, documentLockingScript(pair, 'synthetic', didDocument({ did, subjectKey: pair.subjectKey })), 300)
    backend.add(current, 103)
    expect((await resolve(did, backend)).status).toBe(200)
    backend.add(spend(current, revocationScript(), 0, { signers: [replacement] }), 104)
    expect((await resolve(did, backend)).status).toBe(410)
  })

  it.each(['other slot', 'both slots', 'second change', 'without fee', 'wrong signer', 'nonzero revocation', 'revocation position'])('rejects %s, even for history', async (variant) => {
    const { did, backend, doc } = active()
    if (variant.includes('revocation')) {
      backend.add(spend(doc, revocationScript(), variant === 'nonzero revocation' ? 1 : 0, { inputIndex: variant === 'revocation position' ? 1 : 0 }), 102)
    } else {
      const pair = variant === 'other slot' ? keys(SUBJECT, replacement) : variant === 'both slots' ? keys(replacement, replacement) : keys(replacement)
      const funding = spend(doc, fundingLockingScript(pair, 'synthetic'), 300, {
        signers: [variant === 'wrong signer' ? replacement : SUBJECT], omitFee: variant === 'without fee',
      })
      backend.add(funding, 102)
      if (variant === 'second change') backend.add(spend(funding, documentScript(documentFor(did)), 300, { signers: [replacement, CONTROLLER] }), 103)
    }
    const got = await resolve(did, backend, { versionId: doc.id('hex') })
    expect(got.status).toBe(502)
    expect(got.result.didDocument).toBeNull()
  })

  it.each(['missing signature', 'wrong position', 'wrong id', 'missing key', 'wrong subject', 'first rotation'])('rejects publication with %s', async (kind) => {
    const { backend, did, issuance } = issued()
    const extra = kind === 'missing key' ? { verificationMethod: [] } : kind === 'wrong id' ? { id: 'did:bsv:' + 'ab'.repeat(32) } : {}
    let script = documentScript(documentFor(did, extra))
    if (kind === 'wrong subject' || kind === 'first rotation') {
      const pair = keys(replacement)
      script = documentLockingScript(kind === 'first rotation' ? pair : keys(), 'synthetic', didDocument({ did, subjectKey: pair.subjectKey }))
    }
    backend.add(spend(issuance, script, 300, { inputIndex: kind === 'wrong position' ? 1 : 0, signers: kind === 'missing signature' ? [SUBJECT] : [SUBJECT, CONTROLLER] }), 101)
    expect((await resolve(did, backend)).status).toBe(502)
  })

  it('refuses time selection or an ambiguous version before calling the source', async () => {
    const { did, backend, doc } = active()
    backend.unavailable = true
    expect((await resolve(did + '?versionTime=2025-01-01T00:00:00Z', backend)).status).toBe(400)
    expect((await resolve(did + '?versionId=' + doc.id('hex'), backend, { versionId: '00'.repeat(32) })).status).toBe(400)
  })
})
