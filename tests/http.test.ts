import { connect, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ChainUnavailable, type ChainBackend } from '../src/chain.js'
import { FixtureBackend } from '../src/chain/fixture.js'
import { createServer } from '../src/http.js'
import { VERSION } from '../src/index.js'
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
    ;({ base, close } = await listen(Object.assign(new FixtureBackend(vectors), { network: 'main' })))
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

  it('serves short links through the same lookup as the versioned API', async () => {
    const active = byName['mainnet-updated']!
    const revoked = byName['mainnet-deactivated']!
    for (const target of [
      active.did,
      encodeURIComponent(active.did) + '?versionId=' + active.chain[1]!.txid,
      revoked.did,
      'did:bsv:' + 'ab'.repeat(32),
      active.did + '?versionId=invalid',
    ]) {
      const short = await fetch(base + '/' + target, { redirect: 'error' })
      const api = await fetch(base + '/1.0/identifiers/' + target)
      expect(short.status).toBe(api.status)
      expect(await short.json()).toEqual(await api.json())
      for (const header of ['content-type', 'cache-control', 'x-did-bsv-network', 'vary', 'access-control-allow-origin']) {
        expect(short.headers.get(header)).toBe(api.headers.get(header))
      }
    }
  })

  it('limits the alias to a single BSV DID and retains the read-only API methods', async () => {
    const did = byName['mainnet-updated']!.did
    for (const path of ['did:web:example.org', 'did:bsv:bad', did + '/other', did + '%2Fother', '2.0/identifiers/' + did]) {
      expect((await fetch(base + '/' + path)).status).toBe(404)
    }
    const url = base + '/' + did
    const head = await fetch(url, { method: 'HEAD', headers: { accept: 'application/did-resolution' } })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toContain('application/did-resolution')
    expect(await head.text()).toBe('')
    expect((await fetch(url, { method: 'OPTIONS' })).status).toBe(204)
    expect((await fetch(url, { method: 'POST' })).status).toBe(405)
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

  describe('browser access', () => {
    const origin = 'https://wallet.example'

    it('exposes the network on public reads, including negotiation and errors', async () => {
      const did = byName['mainnet-updated']!.did
      const headers = { origin, accept: 'application/did-resolution', 'x-did-bsv-profile': 'dif' }
      const result = await fetch(`${base}/1.0/identifiers/${did}`, { headers })
      expect(result.status).toBe(200)
      expect(result.headers.get('vary')).toBe('Accept, X-DID-BSV-Profile')
      expect(result.headers.get('content-type')).toContain('application/did-resolution')
      const error = await fetch(`${base}/1.0/identifiers/did:bsv:bad`, { headers: { origin } })
      expect(error.status).toBe(400)
      const methods = await fetch(`${base}/1.0/methods`, { headers: { origin } })
      const properties = await fetch(`${base}/1.0/properties`, { method: 'HEAD', headers: { origin } })
      for (const res of [result, error, methods, properties]) {
        expect(res.headers.get('access-control-allow-origin')).toBe('*')
        expect(res.headers.get('access-control-expose-headers')).toBe('X-DID-BSV-Network')
        expect(res.headers.get('x-did-bsv-network')).toBe('main')
        expect(res.headers.has('access-control-allow-credentials')).toBe(false)
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
    })

    it('answers preflight without a lookup or reflecting arbitrary request headers', async () => {
      let lookups = 0
      const backend = new FixtureBackend([])
      backend.getTransaction = async () => { lookups++; return null }
      const server = await listen(backend)
      try {
        const headers = {
          origin,
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'x-did-bsv-profile, authorization',
        }
        for (const path of [`identifiers/${byName['mainnet-updated']!.did}`, 'methods', 'properties']) {
          const res = await fetch(`${server.base}/1.0/${path}`, { method: 'OPTIONS', headers })
          expect(res.status).toBe(204)
          expect(await res.text()).toBe('')
          expect(res.headers.has('content-length')).toBe(false)
          expect(res.headers.get('access-control-allow-origin')).toBe('*')
          expect(res.headers.get('access-control-allow-methods')).toBe('GET, HEAD')
          expect(res.headers.get('access-control-allow-headers')).toBe('Accept, X-DID-BSV-Profile')
          expect(res.headers.has('access-control-allow-credentials')).toBe(false)
        }
        expect(lookups).toBe(0)
      } finally {
        await server.close()
      }
    })

    it('keeps writes, non-API and unknown routes outside CORS', async () => {
      const post = await fetch(`${base}/1.0/methods`, { method: 'POST', headers: { origin } })
      expect(post.status).toBe(405)
      expect(post.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
      expect(post.headers.has('access-control-allow-origin')).toBe(false)
      for (const path of ['/', '/health', '/1.0/other']) {
        const res = await fetch(base + path, { headers: { origin } })
        expect(res.headers.has('access-control-allow-origin')).toBe(false)
        const options = await fetch(base + path, { method: 'OPTIONS', headers: { origin } })
        expect(options.status).toBe(405)
        expect(options.headers.get('allow')).toBe('GET, HEAD')
        expect(options.headers.has('access-control-allow-origin')).toBe(false)
      }
    })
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

  it('links to current and historical examples, API routes and documentation on mainnet', async () => {
    const res = await fetch(`${base}/?from=untrusted-input`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const html = await res.text()
    expect(html).toContain('<title>did:bsv resolver</title>')
    expect(html).toContain('Mainnet')
    expect(html).toContain(`v${VERSION}`)
    expect(html).not.toContain('untrusted-input')
    const v = byName['mainnet-updated']!
    const lookup = `/1.0/identifiers/${v.did}`
    for (const path of [lookup, `${lookup}?versionId=${v.chain[1]!.txid}`, '/health', '/1.0/methods', '/1.0/properties']) {
      expect(html).toContain(`href="${path}"`)
      expect((await fetch(base + path)).status).toBe(200)
    }
    for (const path of ['', 'overview/', 'guides/self-hosting/']) {
      expect(html).toContain(`href="https://bsvblockchain.com/docs/did/${path}"`)
    }
    expect(html).toContain('href="https://github.com/bsv-blockchain/did-bsv"')
    expect(html).toContain('href="https://bsvblockchain.com/did"')
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+stylesheet/)
    const head = await fetch(base, { method: 'HEAD' })
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength(html)))
    expect(await head.text()).toBe('')
  })

  it.each([['test', 'Testnet'], ['stn', 'STN'], ['<custom>', 'Network unspecified']] as const)(
    'keeps the mainnet example off the %s homepage', async (network, label) => {
      const server = await listen(Object.assign(new FixtureBackend([]), { network }))
      try {
        const html = await (await fetch(server.base)).text()
        expect(html).toContain(label)
        expect(html).not.toContain('<custom>')
        expect(html).not.toContain(byName['mainnet-updated']!.did)
        expect(html).toContain('href="/1.0/methods"')
      } finally { await server.close() }
    },
  )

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
