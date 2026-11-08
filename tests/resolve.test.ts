import { describe, expect, it } from 'vitest'
import { FixtureBackend } from '../src/chain/fixture.js'
import { resolve } from '../src/resolve.js'
import { didFromTxid } from '../src/script.js'
import { StubBackend } from './helpers/stub-backend.js'
import { documentFor, documentScript, fundingScript, issuanceScript, p2pkhScript, revocationScript, spend } from './helpers/synthetic.js'
import { loadVectors } from './helpers/vectors.js'

/** Strip the fields that legitimately vary between runs before comparing. */
function stable(result: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(result)) as Record<string, any>
  delete copy.didResolutionMetadata?.blockHeight
  delete copy.didDocumentMetadata?.method?.block?.confirmations
  return copy
}

describe('resolve against mainnet vectors', () => {
  it('reproduces the expected result of every vector', async () => {
    const vectors = await loadVectors()
    const backend = new FixtureBackend(vectors)
    for (const v of vectors) {
      const got = await resolve(v.did, backend)
      expect(got.status, v.name).toBe(v.expected.status)
      expect(stable(got.result), v.name).toEqual(stable(v.expected.result))
      expect(got.result.didResolutionMetadata.blockHeight).toBeTypeOf('number')
    }
  })

  it('reproduces the updated reference identifier through its funding transaction', async () => {
    const vectors = await loadVectors()
    const v = vectors.find((v) => v.name === 'mainnet-updated')!
    expect(v.chain.map((t) => t.kind)).toEqual(['issuance', 'document', 'funding', 'document'])
    const got = await resolve(v.did, new FixtureBackend(vectors))
    expect(got.status).toBe(200)
    expect(got.result.didDocumentMetadata.versionId).toBe(v.chain[3]!.txid)
    expect(got.result.didDocumentMetadata.updated).toBeDefined()
  })

  it('returns a historical document of a deactivated DID with deactivated set', async () => {
    const vectors = await loadVectors()
    const v = vectors.find((v) => v.name === 'mainnet-deactivated')!
    const doc = v.chain[1]!
    const got = await resolve(v.did, new FixtureBackend(vectors), { versionId: doc.txid })
    expect(got.status).toBe(200)
    expect(got.result.didDocument).toMatchObject({ id: v.did })
    expect(got.result.didDocumentMetadata.deactivated).toBe(true)
  })

  it('returns notFound for a versionId that is not in the chain', async () => {
    const vectors = await loadVectors()
    const v = vectors[0]!
    const got = await resolve(v.did, new FixtureBackend(vectors), { versionId: 'ab'.repeat(32) })
    expect(got.status).toBe(404)
    expect(stable(got.result)).toEqual({ didDocument: null, didResolutionMetadata: { error: 'notFound' }, didDocumentMetadata: {} })
  })
})

describe('resolve: identifier errors', () => {
  const backend = new StubBackend()

  it('rejects uppercase hex with invalidDid', async () => {
    const got = await resolve('did:bsv:' + 'AB'.repeat(32), backend)
    expect(got.status).toBe(400)
    expect(got.result.didResolutionMetadata.error).toBe('invalidDid')
    expect(got.result.didDocument).toBeNull()
  })

  it('rejects another method with methodNotSupported', async () => {
    const got = await resolve('did:web:example.com', backend)
    expect(got.status).toBe(501)
    expect(got.result.didResolutionMetadata.error).toBe('methodNotSupported')
  })

  it('reports an unknown transaction as notFound', async () => {
    const got = await resolve('did:bsv:' + 'ab'.repeat(32), backend)
    expect(got.status).toBe(404)
    expect(got.result.didResolutionMetadata.error).toBe('notFound')
  })
})

/** Issuance, document, funding, document: the update form the method requires. */
function fundedUpdate() {
  const backend = new StubBackend()
  const issuance = spend(null, issuanceScript(), 238)
  const did = didFromTxid(backend.add(issuance, 100, 1000))
  const doc1 = spend(issuance, documentScript(documentFor(did, { v: 1 })), 138)
  backend.add(doc1, 101, 1001)
  const funding = spend(doc1, fundingScript(), 500)
  backend.add(funding, 102, 1002)
  const doc2 = spend(funding, documentScript(documentFor(did, { v: 2 })), 138)
  backend.add(doc2, 103, 1003)
  return { backend, did, issuance, doc1, funding, doc2 }
}

describe('resolve: synthetic chains', () => {
  it('distinguishes an issued identifier that has no document yet', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    backend.add(issuance, 100)
    const got = await resolve(didFromTxid(issuance.id('hex')), backend)
    expect(got.status).toBe(404)
    expect(got.result.didResolutionMetadata).toEqual({ error: 'notFound', reason: 'issuedWithoutDocument', blockHeight: backend.tip })
  })

  it('resolves a chain that goes through a funding transaction', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100, 1000))
    const doc1 = spend(issuance, documentScript(documentFor(did, { v: 1 })), 138)
    backend.add(doc1, 101, 1001)
    const funding = spend(doc1, fundingScript(), 500)
    backend.add(funding, 102, 1002)
    const doc2 = spend(funding, documentScript(documentFor(did, { v: 2 })), 138)
    backend.add(doc2, 103, 1003)
    const got = await resolve(did, backend)
    expect(got.status).toBe(200)
    expect(got.result.didDocument).toEqual({ '@context': 'https://www.w3.org/ns/did/v1', id: did, v: 2 })
    expect(got.result.didDocumentMetadata.versionId).toBe(doc2.id('hex'))
    expect(got.result.didDocumentMetadata.created).toBe('1970-01-01T00:16:40Z')
    expect(got.result.didDocumentMetadata.updated).toBe('1970-01-01T00:16:43Z')
  })

  it('selects a historical document by versionId, from an option or from the DID URL query', async () => {
    const { backend, did, doc1, doc2 } = fundedUpdate()
    const byOption = await resolve(did, backend, { versionId: doc1.id('hex') })
    expect(byOption.status).toBe(200)
    expect(byOption.result.didDocument).toEqual({ '@context': 'https://www.w3.org/ns/did/v1', id: did, v: 1 })
    expect(byOption.result.didDocumentMetadata.versionId).toBe(doc1.id('hex'))
    expect(byOption.result.didDocumentMetadata.method?.transaction_id).toBe(doc1.id('hex'))
    expect(byOption.result.didDocumentMetadata.updated).toBeUndefined()
    const byQuery = await resolve(`${did}?versionId=${doc2.id('hex')}`, backend)
    expect(byQuery.result.didDocumentMetadata.versionId).toBe(doc2.id('hex'))
    expect(byQuery.result.didDocument).toEqual({ '@context': 'https://www.w3.org/ns/did/v1', id: did, v: 2 })
  })

  it('reports invalidDidData with reason directUpdate when a document spends a document output', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100, 1000))
    const doc1 = spend(issuance, documentScript(documentFor(did, { v: 1 })), 138)
    backend.add(doc1, 101, 1001)
    const doc2 = spend(doc1, documentScript(documentFor(did, { v: 2 })), 138)
    backend.add(doc2, 102, 1002)
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toEqual({ error: 'invalidDidData', reason: 'directUpdate', blockHeight: backend.tip })
    // The rule holds for a historical version too: the chain is invalid as a whole.
    const historical = await resolve(did, backend, { versionId: doc1.id('hex') })
    expect(historical.status).toBe(502)
  })

  it('reports invalidDidData when output 0 is spent by something that is not a DID transaction', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    const doc = spend(issuance, documentScript(documentFor(did)), 138)
    backend.add(doc, 101)
    backend.add(spend(doc, p2pkhScript(), 100), 102)
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata.error).toBe('invalidDidData')
    expect(got.result.didDocument).toBeNull()
  })

  it('reports invalidDidData when the identifier is not an issuance transaction', async () => {
    const backend = new StubBackend()
    const stray = spend(null, p2pkhScript(), 100)
    const got = await resolve(didFromTxid(backend.add(stray, 100)), backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'notIssuance' })
  })

  it('reports invalidDidData for a document payload that is not JSON, without echoing it', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    backend.add(spend(issuance, documentScript('not json at all'), 138), 101)
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'documentNotJson' })
    expect(JSON.stringify(got.result)).not.toContain('not json at all')
  })

  it('ignores an unconfirmed spend and resolves the mined state', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    const doc1 = spend(issuance, documentScript(documentFor(did, { v: 1 })), 138)
    backend.add(doc1, 101)
    backend.add(spend(doc1, documentScript(documentFor(did, { v: 2 })), 138), null)
    const got = await resolve(did, backend)
    expect(got.status).toBe(200)
    expect(got.result.didDocument).toMatchObject({ v: 1 })
  })

  it('reports an unconfirmed issuance as notFound', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const got = await resolve(didFromTxid(backend.add(issuance, null)), backend)
    expect(got.status).toBe(404)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'notFound', reason: 'unconfirmed' })
  })

  it('reports spvFailed when the tracker rejects a merkle root', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    backend.add(spend(issuance, documentScript(documentFor(did)), 138), 101)
    backend.rejectRoots = true
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'spvFailed' })
  })

  it('reports serviceUnavailable when the backend is down', async () => {
    const backend = new StubBackend()
    backend.unavailable = true
    const got = await resolve('did:bsv:' + 'ab'.repeat(32), backend)
    expect(got.status).toBe(503)
    expect(got.result).toEqual({ didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' }, didDocumentMetadata: {} })
  })

  it('reports invalidDidData for a document payload that is a JSON array', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    backend.add(spend(issuance, documentScript('[1,2,3]'), 138), 101)
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'documentNotJson' })
  })

  it('terminates with invalidDidData when the backend reports a spend cycle', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    const doc = spend(issuance, documentScript(documentFor(did)), 138)
    backend.add(doc, 101)
    // A lying backend: the document's output 0 is "spent" by the issuance itself.
    backend.lie(doc.id('hex'), 0, issuance.id('hex'))
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'chainCycle' })
  })

  it('reports invalidDidData when a transaction in the chain has no outputs', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    const empty = spend(issuance, p2pkhScript(), 1)
    empty.outputs = []
    backend.add(empty, 101)
    const got = await resolve(did, backend)
    expect(got.status).toBe(502)
    expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'notDidTransaction' })
  })

  it('reports invalidDidData when an issuance is spent directly by a revocation or a funding transaction', async () => {
    for (const script of [revocationScript(), fundingScript()]) {
      const backend = new StubBackend()
      const issuance = spend(null, issuanceScript(), 238)
      const did = didFromTxid(backend.add(issuance, 100))
      backend.add(spend(issuance, script, 0), 101)
      const got = await resolve(did, backend)
      expect(got.status).toBe(502)
      expect(got.result.didResolutionMetadata).toMatchObject({ error: 'invalidDidData', reason: 'unexpectedKind' })
    }
  })

  it('reports serviceUnavailable when the chain tracker cannot be reached during SPV', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100))
    backend.add(spend(issuance, documentScript(documentFor(did)), 138), 101)
    backend.trackerDown = true
    const got = await resolve(did, backend)
    expect(got.status).toBe(503)
    expect(got.result.didResolutionMetadata).toEqual({ error: 'serviceUnavailable' })
  })

  it('resolves a synthetic revocation as deactivated with the revocation transaction in method', async () => {
    const backend = new StubBackend()
    const issuance = spend(null, issuanceScript(), 238)
    const did = didFromTxid(backend.add(issuance, 100, 1000))
    const doc = spend(issuance, documentScript(documentFor(did)), 138)
    backend.add(doc, 101, 1001)
    const revocation = spend(doc, revocationScript(), 0)
    backend.add(revocation, 102, 1002)
    const got = await resolve(did, backend)
    expect(got.status).toBe(410)
    // The last document travels with the deactivated result.
    expect(got.result.didDocument).toEqual({ '@context': 'https://www.w3.org/ns/did/v1', id: did })
    expect(got.result.didResolutionMetadata.error).toBe('deactivated')
    expect(got.result.didDocumentMetadata).toMatchObject({
      deactivated: true,
      versionId: doc.id('hex'),
      updated: '1970-01-01T00:16:42Z',
      method: { transaction_id: revocation.id('hex'), block: { blockheight: 102 } },
    })
  })
})
