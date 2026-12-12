import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { FixtureBackend } from '../src/chain/fixture.js'
import { createServer } from '../src/http.js'
import { loadVectors } from './helpers/vectors.js'

async function service() {
  const vectors = await loadVectors()
  const source = Object.assign(new FixtureBackend(vectors), { network: 'main' })
  const server = createServer(source)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  const url = 'http://127.0.0.1:' + port + '/1.0/identifiers/'
  return { server, source, url, active: vectors.find(v => v.name === 'mainnet-updated')!, revoked: vectors.find(v => v.name === 'mainnet-deactivated')! }
}

const accept = 'application/did-resolution'
describe('HTTP result negotiation and freshness', () => {
  it('negotiates a complete result without changing the default response', async () => {
    const { server, url, active } = await service()
    try {
      const response = await fetch(url + active.did, { headers: { accept } })
      expect(response.headers.get('content-type')).toBe(accept + '; charset=utf-8')
      expect(response.headers.get('vary')).toBe('Accept, X-DID-BSV-Profile')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-did-bsv-network')).toBe('main')
      expect(await response.json()).toMatchObject({
        didDocument: { id: active.did },
        didResolutionMetadata: { retrieved: expect.any(String), blockHeight: expect.any(Number) },
      })
      const original = await fetch(url + active.did, { headers: { accept: accept + ';q=0, */*' } })
      expect(original.headers.get('content-type')).toBe('application/did+ld+json')
    } finally { server.close() }
  })

  it('respects media type weights and order with whitespace around parameters', async () => {
    const { server, url, active } = await service()
    const original = 'application/did+ld+json'
    try {
      for (const [header, expected] of [
        [`${original} ; q=0.3, ${accept}  ;  charset=utf-8  ;  q=0.8`, accept],
        [`${accept} ; q=0.2, ${original} ; q=0.9`, original],
        [`${original} ; q=0.5, ${accept} ; q=0.5`, original],
        [`${accept} ; q=0, */*`, original],
      ] as const) {
        const response = await fetch(url + active.did, { headers: { accept: header } })
        expect(response.headers.get('content-type')?.split(';')[0]).toBe(expected)
        await response.body?.cancel()
      }
    } finally { server.close() }
  })

  it('removes the document from a negotiated deactivated result, including a historical one', async () => {
    const { server, url, revoked } = await service()
    try {
      for (const query of ['', '?versionId=' + revoked.chain[1]!.txid]) {
        const response = await fetch(url + revoked.did + query, { headers: { accept } })
        expect(response.status).toBe(410)
        expect(await response.json()).toMatchObject({ didDocument: null, didDocumentMetadata: { deactivated: true } })
      }
    } finally { server.close() }
  })

  it('preserves deactivation through the opt-in DIF driver profile', async () => {
    const { server, url, revoked } = await service()
    try {
      const headers = { accept: accept + ',application/did', 'x-did-bsv-profile': 'dif' }
      const response = await fetch(url + revoked.did, { headers })
      expect(response.status).toBe(410)
      const data = await response.json()
      expect(data).toMatchObject({ didDocument: { id: revoked.did }, didDocumentMetadata: { deactivated: true } })
      expect(data.didResolutionMetadata.error).toBeUndefined()
      const missing = await fetch(url + revoked.did + '?versionId=' + revoked.chain[0]!.txid, { headers })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ didResolutionMetadata: { _http_code: 404 } })
    } finally { server.close() }
  })

  it('uses structured errors for a negotiated result and rejects ambiguous historical selection', async () => {
    const { server, url, active } = await service()
    try {
      for (const [did, status, type] of [
        ['did:bsv:no', 400, 'INVALID_DID'], ['did:web:example.org', 501, 'METHOD_NOT_SUPPORTED'],
        ['did:bsv:' + 'ff'.repeat(32), 404, 'NOT_FOUND'], [active.did + '?versionTime=2025', 501, 'FEATURE_NOT_SUPPORTED'],
        [active.did + '?versionId=abc', 400, 'INVALID_OPTIONS'],
      ] as const) {
        const response = await fetch(url + did, { headers: { accept } })
        expect(response.status).toBe(status)
        expect(await response.json()).toMatchObject({ didDocument: null, didResolutionMetadata: { error: { type: 'https://www.w3.org/ns/did#' + type } } })
      }
      expect((await fetch(url + encodeURIComponent(active.did + '#key') + '?versionId=' + active.chain[1]!.txid)).status).toBe(400)
    } finally { server.close() }
  })

  it('keeps the negotiated error type for a selector encoded inside the DID URL', async () => {
    const { server, url, active } = await service()
    try {
      const request = await fetch(url + encodeURIComponent(active.did + '?versionTime=2025'), { headers: { accept } })
      expect(request.status).toBe(501)
      expect(await request.json()).toMatchObject({ didResolutionMetadata: { error: { type: 'https://www.w3.org/ns/did#FEATURE_NOT_SUPPORTED' } } })
      const malformed = await fetch(url + 'did:bsv:no?versionId=bad', { headers: { accept } })
      expect(await malformed.json()).toMatchObject({ didResolutionMetadata: { error: { type: 'https://www.w3.org/ns/did#INVALID_DID' } } })
    } finally { server.close() }
  })

  it('shares simultaneous work only, keeps separate versions distinct and omits identifiers from logs', async () => {
    const { server, source, url, active } = await service()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const height = source.currentHeight.bind(source)
    const hits = vi.spyOn(source, 'currentHeight').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 80))
      return height()
    })
    try {
      const target = url + active.did
      const requests = await Promise.all([fetch(target), fetch(target, { headers: { accept } }), fetch(target + '?versionId=' + active.chain[1]!.txid)])
      expect(requests.map(r => r.status)).toEqual([200, 200, 200])
      expect(hits).toHaveBeenCalledTimes(2)
      await fetch(target)
      expect(hits).toHaveBeenCalledTimes(3)
      expect(JSON.stringify(log.mock.calls)).not.toContain(active.did)
    } finally {
      server.close()
      log.mockRestore()
    }
  })
})
