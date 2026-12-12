import { connect, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ChainUnavailable, type ChainBackend } from '../src/chain.js'
import { FixtureBackend } from '../src/chain/fixture.js'
import { createServer } from '../src/http.js'
import { loadVectors, type Vector } from './helpers/vectors.js'

async function listen(backend: ChainBackend): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(backend)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r()))),
  }
}

describe('resolver HTTP service', () => {
  let vectors: Vector[]
  let byName: Record<string, Vector>
  let base: string
  let close: () => Promise<void>

  beforeAll(async () => {
    vectors = await loadVectors()
    byName = Object.fromEntries(vectors.map((v) => [v.name, v]))
    ;({ base, close } = await listen(new FixtureBackend(vectors)))
  })
  afterAll(() => close())

  it('resolves an active DID with 200 and the DID resolution content type', async () => {
    const v = byName['mainnet-updated']!
    const res = await fetch(`${base}/1.0/identifiers/${v.did}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/did+ld+json')
    const body = (await res.json()) as { didDocument: { id: string }; didDocumentMetadata: { versionId: string } }
    expect(body.didDocument.id).toBe(v.did)
    // The current version is the second document, after the funding transaction.
    expect(body.didDocumentMetadata.versionId).toBe(v.chain[3]!.txid)
  })

  it('treats a percent-encoded DID the same as a plain one', async () => {
    const v = byName['mainnet-controller']!
    const plain = await (await fetch(`${base}/1.0/identifiers/${v.did}`)).json()
    const encoded = await (await fetch(`${base}/1.0/identifiers/${encodeURIComponent(v.did)}`)).json()
    expect(encoded).toEqual(plain)
  })

  it('returns 410 deactivated for a revoked DID', async () => {
    const v = byName['mainnet-deactivated']!
    const res = await fetch(`${base}/1.0/identifiers/${v.did}`)
    expect(res.status).toBe(410)
    expect(res.headers.get('content-type')).toBe('application/did+ld+json')
    const body = (await res.json()) as { didDocument: { id: string }; didResolutionMetadata: { error: string }; didDocumentMetadata: { deactivated: boolean } }
    expect(body.didDocument).toMatchObject({ id: v.did })
    expect(body.didResolutionMetadata.error).toBe('deactivated')
    expect(body.didDocumentMetadata.deactivated).toBe(true)
  })

  it('forwards the versionId query to the resolver', async () => {
    const v = byName['mainnet-updated']!
    const first = v.chain[1]!.txid
    const res = await fetch(`${base}/1.0/identifiers/${v.did}?versionId=${first}`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { didDocumentMetadata: { versionId: string } }).didDocumentMetadata.versionId).toBe(first)
  })

  it('returns 404 notFound for an unknown DID', async () => {
    const res = await fetch(`${base}/1.0/identifiers/did:bsv:${'ab'.repeat(32)}`)
    expect(res.status).toBe(404)
    expect(((await res.json()) as { didResolutionMetadata: { error: string } }).didResolutionMetadata.error).toBe('notFound')
  })

  it('returns 400 invalidDid and 501 methodNotSupported', async () => {
    const bad = await fetch(`${base}/1.0/identifiers/did:bsv:nope`)
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { didResolutionMetadata: { error: string } }).didResolutionMetadata.error).toBe('invalidDid')
    const other = await fetch(`${base}/1.0/identifiers/did:web:example.com`)
    expect(other.status).toBe(501)
    expect(((await other.json()) as { didResolutionMetadata: { error: string } }).didResolutionMetadata.error).toBe('methodNotSupported')
  })

  it('lists the method and empty properties', async () => {
    const methods = await fetch(`${base}/1.0/methods`)
    expect(methods.status).toBe(200)
    expect(methods.headers.get('content-type')).toBe('application/json')
    expect(await methods.json()).toEqual(['bsv'])
    expect(await (await fetch(`${base}/1.0/properties`)).json()).toEqual({})
  })

  it('answers a health check with the chain height', async () => {
    const res = await fetch(`${base}/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, height: expect.any(Number) })
  })

  it('answers 400 to a malformed request target and keeps serving', async () => {
    const { port } = new URL(base)
    const raw = await new Promise<string>((resolveRaw, reject) => {
      const socket = connect({ host: '127.0.0.1', port: Number(port) }, () => {
        socket.write('GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
      })
      let data = ''
      socket.on('data', (chunk) => (data += chunk.toString()))
      socket.on('end', () => resolveRaw(data))
      socket.on('error', reject)
    })
    expect(raw.startsWith('HTTP/1.1 400')).toBe(true)
    expect((await fetch(`${base}/health`)).status).toBe(200)
  })

  it('serves a landing page at the root that points at the endpoints and the documentation', async () => {
    const res = await fetch(`${base}/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const html = await res.text()
    expect(html).toContain('<title>did:bsv resolver</title>')
    expect(html).toContain('/1.0/identifiers/did:bsv:')
    expect(html).toContain('href="https://bsvblockchain.com/docs/did/">did:bsv method specification</a>')
    expect(html).toContain('href="https://bsvblockchain.com/docs/did/overview/">method documentation</a>')
  })

  it('returns 404 for an unknown path and 405 for a non-GET', async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404)
    expect((await fetch(`${base}/1.0/identifiers/did:bsv:${'ab'.repeat(32)}`, { method: 'POST' })).status).toBe(405)
  })
})

describe('resolver HTTP service: failures', () => {
  it('returns 503 serviceUnavailable when the backend is down', async () => {
    const down: ChainBackend = {
      getTransaction: async () => { throw new ChainUnavailable('down') },
      getSpend: async () => { throw new ChainUnavailable('down') },
      chainTracker: () => ({ isValidRootForHeight: async () => false, currentHeight: async () => 0 }),
      currentHeight: async () => { throw new ChainUnavailable('down') },
    }
    const { base, close } = await listen(down)
    try {
      const res = await fetch(`${base}/1.0/identifiers/did:bsv:${'ab'.repeat(32)}`)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' }, didDocumentMetadata: {} })
      expect((await fetch(`${base}/health`)).status).toBe(503)
    } finally {
      await close()
    }
  })

  it('returns 500 internalError without a stack trace on an unexpected exception', async () => {
    const broken: ChainBackend = {
      getTransaction: async () => { throw new Error('secret internal detail at /srv/app.js:42') },
      getSpend: async () => null,
      chainTracker: () => ({ isValidRootForHeight: async () => true, currentHeight: async () => 1 }),
      currentHeight: async () => 1,
    }
    const { base, close } = await listen(broken)
    try {
      const res = await fetch(`${base}/1.0/identifiers/did:bsv:${'ab'.repeat(32)}`)
      expect(res.status).toBe(500)
      const text = await res.text()
      expect(JSON.parse(text)).toEqual({ didDocument: null, didResolutionMetadata: { error: 'internalError' }, didDocumentMetadata: {} })
      expect(text).not.toContain('secret internal detail')
      expect(text).not.toContain('/srv/app.js')
    } finally {
      await close()
    }
  })
})
