import { describe, expect, it } from 'vitest'
import { ChainUnavailable } from '../src/chain.js'
import { WhatsOnChainBackend } from '../src/chain/whatsonchain.js'
import { loadVectors } from './helpers/vectors.js'

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>

/** A fetch that answers from a routing table and records every call. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    calls.push({ url, init })
    const key = Object.keys(routes).find((k) => url.endsWith(k))
    if (key == null) return new Response('not found', { status: 404 })
    return routes[key]!(url, init)
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const text = (body: string, status = 200) => new Response(body, { status })

describe('WhatsOnChainBackend', () => {
  it('fetches a mined transaction as BEEF with its block', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const t = v.chain[1]!
    const { fetch } = fakeFetch({
      [`/tx/${t.txid}/beef`]: () => text(t.beef),
      [`/tx/hash/${t.txid}`]: () => json({ txid: t.txid, blockhash: t.block.hash, blockheight: t.block.height, blocktime: t.block.time, confirmations: 7 }),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    const got = await backend.getTransaction(t.txid)
    expect(got!.tx.id('hex')).toBe(t.txid)
    expect(got!.tx.merklePath?.blockHeight).toBe(t.block.height)
    expect(got!.block).toEqual({ hash: t.block.hash, height: t.block.height, time: t.block.time })
  })

  it('reports an unconfirmed transaction with a null block', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const t = v.chain[1]!
    const { fetch } = fakeFetch({
      [`/tx/${t.txid}/beef`]: () => text(t.beef),
      [`/tx/hash/${t.txid}`]: () => json({ txid: t.txid, confirmations: 0 }),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect((await backend.getTransaction(t.txid))!.block).toBeNull()
  })

  it('returns null for a transaction WhatsOnChain does not have', async () => {
    const { fetch } = fakeFetch({})
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect(await backend.getTransaction('00'.repeat(32))).toBeNull()
  })

  it('answers a spend lookup, null when unspent, and refuses to guess on a 400', async () => {
    const { fetch } = fakeFetch({
      '/tx/aa/0/spent': () => json({ txid: 'bb', vin: 0, status: 'confirmed' }),
      '/tx/cc/0/spent': () => text('not found', 404),
      '/tx/dd/0/spent': () => text('bad request', 400),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect(await backend.getSpend('aa', 0)).toBe('bb')
    expect(await backend.getSpend('cc', 0)).toBeNull()
    // "Unspent" is the answer that marks a DID active, so an unexplained 400
    // must not be read as it. The resolver never asks about a revocation output.
    await expect(backend.getSpend('dd', 0)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('maps rate limiting, server errors and network failures to ChainUnavailable', async () => {
    const { fetch, calls } = fakeFetch({
      '/tx/aa/beef': () => text('slow down', 429),
      '/tx/bb/beef': () => text('boom', 503),
      '/tx/cc/beef': () => { throw new TypeError('fetch failed') },
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch, retryDelaysMs: [] })
    await expect(backend.getTransaction('aa')).rejects.toBeInstanceOf(ChainUnavailable)
    await expect(backend.getTransaction('bb')).rejects.toBeInstanceOf(ChainUnavailable)
    await expect(backend.getTransaction('cc')).rejects.toBeInstanceOf(ChainUnavailable)
    // No retry budget means every refusal is asked exactly once.
    expect(calls.filter((c) => c.url.endsWith('/tx/aa/beef'))).toHaveLength(1)
  })

  it('retries a 429 within its budget and gives up when the budget is spent', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const t = v.chain[1]!
    let refusals = 0
    const { fetch, calls } = fakeFetch({
      [`/tx/${t.txid}/beef`]: () => (refusals++ < 2 ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) : text(t.beef)),
      [`/tx/hash/${t.txid}`]: () => json({ txid: t.txid, confirmations: 0 }),
      '/tx/ee/beef': () => text('slow down', 429),
      '/tx/ff/beef': () => text('boom', 503),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch, retryDelaysMs: [0, 0] })
    // Two refusals, then the answer: the third attempt succeeds.
    expect((await backend.getTransaction(t.txid))!.tx.id('hex')).toBe(t.txid)
    expect(calls.filter((c) => c.url.endsWith(`/tx/${t.txid}/beef`))).toHaveLength(3)
    // A refusal on every attempt exhausts the budget of two retries.
    await expect(backend.getTransaction('ee')).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls.filter((c) => c.url.endsWith('/tx/ee/beef'))).toHaveLength(3)
    // Only 429 is retried; a server error is final on the first answer.
    await expect(backend.getTransaction('ff')).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls.filter((c) => c.url.endsWith('/tx/ff/beef'))).toHaveLength(1)
  })

  it('abandons a request that exceeds the timeout and reports ChainUnavailable', async () => {
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
      })) as typeof globalThis.fetch
    const backend = new WhatsOnChainBackend({ network: 'main', fetch, requestTimeoutMs: 20, retryDelaysMs: [] })
    await expect(backend.currentHeight()).rejects.toThrow(/timed out/)
  })

  it('sends the API key header only when a key is configured', async () => {
    const a = fakeFetch({ '/chain/info': () => json({ blocks: 970000 }) })
    await new WhatsOnChainBackend({ network: 'main', fetch: a.fetch }).currentHeight()
    expect(new Headers(a.calls[0]!.init?.headers).has('Authorization')).toBe(false)

    const b = fakeFetch({ '/chain/info': () => json({ blocks: 970000 }) })
    await new WhatsOnChainBackend({ network: 'main', apiKey: 'secret', fetch: b.fetch }).currentHeight()
    // The SDK's own WhatsOnChain tracker sends the bare key, so this matches it.
    expect(new Headers(b.calls[0]!.init?.headers).get('Authorization')).toBe('secret')
  })

  it('reads the current height from chain info', async () => {
    const { fetch, calls } = fakeFetch({ '/chain/info': () => json({ blocks: 970123 }) })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect(await backend.currentHeight()).toBe(970123)
    expect(calls[0]!.url).toBe('https://api.whatsonchain.com/v1/bsv/main/chain/info')
  })

  describe('chain tracker', () => {
    const ROOT = '68caf67b531947ada4cab62d8eb791945df123eb8c152c9f8298c2eed0ba8e9c'

    it('accepts the merkle root the block header carries and rejects any other', async () => {
      const { fetch, calls } = fakeFetch({ '/block/961393/header': () => json({ height: 961393, merkleroot: ROOT }) })
      const tracker = new WhatsOnChainBackend({ network: 'main', apiKey: 'k', fetch }).chainTracker()
      expect(await tracker.isValidRootForHeight(ROOT, 961393)).toBe(true)
      expect(await tracker.isValidRootForHeight('ff'.repeat(32), 961393)).toBe(false)
      expect(calls[0]!.url).toBe('https://api.whatsonchain.com/v1/bsv/main/block/961393/header')
      expect(new Headers(calls[0]!.init?.headers).get('Authorization')).toBe('k')
    })

    it('treats an unknown height as an invalid root', async () => {
      const tracker = new WhatsOnChainBackend({ network: 'main', fetch: fakeFetch({}).fetch }).chainTracker()
      expect(await tracker.isValidRootForHeight(ROOT, 99_999_999)).toBe(false)
    })

    it('throws ChainUnavailable when the header source is rate limited or down', async () => {
      const { fetch } = fakeFetch({
        '/block/1/header': () => text('slow down', 429),
        '/block/2/header': () => { throw new TypeError('fetch failed') },
      })
      const tracker = new WhatsOnChainBackend({ network: 'main', fetch, retryDelaysMs: [] }).chainTracker()
      await expect(tracker.isValidRootForHeight(ROOT, 1)).rejects.toBeInstanceOf(ChainUnavailable)
      await expect(tracker.isValidRootForHeight(ROOT, 2)).rejects.toBeInstanceOf(ChainUnavailable)
    })

    it('reports the current height through the same client', async () => {
      const { fetch } = fakeFetch({ '/chain/info': () => json({ blocks: 970000 }) })
      expect(await new WhatsOnChainBackend({ network: 'main', fetch }).chainTracker().currentHeight()).toBe(970000)
    })
  })
})
