import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { checkResolver } from '../scripts/check-resolver.js'
import { FixtureBackend } from '../src/chain/fixture.js'
import { createServer } from '../src/http.js'
import type { DidResolutionResult } from '../src/types.js'
import { loadVectors } from './helpers/vectors.js'

describe('mainnet resolver monitor', () => {
  let base: string
  let server: ReturnType<typeof createServer>

  beforeAll(async () => {
    server = createServer(new FixtureBackend(await loadVectors()))
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((done) => server.close(() => done())))

  it('probes the public examples through HTTP without caching or logging request URLs', async () => {
    const request = vi.fn(fetch)
    const report = await checkResolver(base + '/', request)
    expect(report.ok).toBe(true)
    expect(report.height).toBeGreaterThan(0)
    expect(report.checks).toEqual([
      { name: 'health', status: 200, ms: expect.any(Number) },
      { name: 'active', status: 200, ms: expect.any(Number) },
      { name: 'deactivated', status: 410, ms: expect.any(Number) },
      { name: 'historical', status: 200, ms: expect.any(Number) },
    ])
    expect(request).toHaveBeenCalledTimes(4)
    for (const [, options] of request.mock.calls) {
      expect(options).toMatchObject({ cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) })
    }
    expect(JSON.stringify(report)).not.toContain(base)
    expect(JSON.stringify(report)).not.toContain('did:bsv:')
  })

  it('requires an explicit HTTPS or local HTTP base URL without credentials, query or fragment', async () => {
    const request = vi.fn()
    const withUser = new URL('https://example.com')
    withUser.username = 'example'
    for (const url of ['', 'invalid', 'http://example.com', withUser.href, base + '?debug=yes', base + '#fragment', base + '?', base + '#']) {
      await expect(checkResolver(url, request)).rejects.toThrow(/base URL/)
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('reports failures without exposing errors or response bodies', async () => {
    await expect(checkResolver(base, async () => { throw new Error('sensitive detail') })).rejects.toThrow(/^health request failed$/)
    await expect(checkResolver(base, async () => new Response('sensitive detail', { status: 503 }))).rejects.toThrow(/^health returned HTTP 503$/)
    await expect(checkResolver(base, async () => Response.json({ ok: true }))).rejects.toThrow(/health/)
    await expect(checkResolver(base, async () => new Response('sensitive detail'))).rejects.toThrow(/^health returned invalid JSON$/)
  })

  it.each([1, 3])('fails when response %i explicitly identifies a different network', async target => {
    let i = 0
    await expect(checkResolver(base, async (url, options) => {
      const res = await fetch(url, options)
      return ++i === target ? new Response(res.body, { status: res.status, headers: { 'X-DID-BSV-Network': 'test' } }) : res
    })).rejects.toThrow(/network/)
  })

  it.each([
    ['active', (r: DidResolutionResult) => { r.didDocumentMetadata.versionId = '00'.repeat(32) }],
    ['active', (r: DidResolutionResult) => { r.didDocument!.id = 'wrong' }],
    ['active', (r: DidResolutionResult) => { r.didResolutionMetadata.blockHeight = 1 }],
    ['active', (r: DidResolutionResult) => { r.didDocumentMetadata.pendingUpdate = true }],
    ['active', (r: DidResolutionResult) => { r.didDocumentMetadata.method!.block.confirmations++ }],
    ['deactivated', (r: DidResolutionResult) => { r.didDocumentMetadata.method!.transaction_id = r.didDocumentMetadata.versionId! }],
    ['historical', (r: DidResolutionResult) => { delete r.didDocumentMetadata.deactivated }],
  ] as const)('fails a misleading %s result even when HTTP status is correct', async (stage, mutate) => {
    const request: typeof fetch = async (url, options) => {
      const res = await fetch(url, options)
      const label = String(url).endsWith('/health') ? 'health' : String(url).includes('?versionId=') ? 'historical' : res.status === 410 ? 'deactivated' : 'active'
      if (stage !== label) return res
      const result = await res.json() as DidResolutionResult
      mutate(result)
      return Response.json(result, { status: res.status, headers: { 'content-type': 'application/did+ld+json' } })
    }
    await expect(checkResolver(base, request)).rejects.toThrow(stage)
  })
})
