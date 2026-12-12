import { Transaction } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { ChainUnavailable } from '../src/chain.js'
import { WhatsOnChainBackend } from '../src/chain/whatsonchain.js'
import { resolve } from '../src/resolve.js'
import { loadVectors } from './helpers/vectors.js'

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>

const missingInfo = () => new Response(null, { status: 404, headers: { 'content-type': 'application/json; charset=UTF-8' } })

/** A fetch that answers from a routing table and records every call. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    calls.push({ url, init })
    const key = Object.keys(routes).find((k) => url.endsWith(k))
    if (key == null) return url.includes('/tx/hash/') ? missingInfo() : new Response('not found', { status: 404 })
    return routes[key]!(url, init)
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const text = (body: string, status = 200) => new Response(body, { status })

const vectors = await loadVectors()
const vector = vectors.find((v) => v.name === 'mainnet-updated')!
const issuance = vector.chain[0]!
const document = vector.chain[1]!
const funding = vector.chain[2]!
const headerPath = `/block/${document.block.height}/header`
const infoPath = `/tx/hash/${document.txid}`
const beefPath = `/tx/${document.txid}/beef`
const proofPath = `/tx/${document.txid}/proof/tsc`
const spendPath = `/tx/${issuance.txid}/0/spent`
const header = {
  ...document.block,
  merkleroot: Transaction.fromHexBEEF(document.beef).merklePath!.computeRoot(document.txid),
}
const info = {
  txid: document.txid,
  blockhash: document.block.hash,
  blockheight: document.block.height,
  blocktime: document.block.time,
  confirmations: 7,
}
const spend = { txid: document.txid, vin: 0, status: 'confirmed' }
const unconfirmedBeef = Buffer.from(Transaction.fromHex(document.hex).toBEEF(true)).toString('hex')

function transactionRoutes(overrides: Record<string, Route> = {}) {
  return fakeFetch({
    [beefPath]: () => text(document.beef),
    [infoPath]: () => json(info),
    [headerPath]: () => json(header),
    [spendPath]: () => json(spend),
    ...overrides,
  })
}

describe('WhatsOnChainBackend', () => {
  it.each([[1, 100], [100, 1], [1, 1], [100, 100], [101, 102]])(
    'checks transaction depth %i and header depth %i against the starting height', async (txDepth, headerDepth) => {
      const { fetch } = transactionRoutes({
        '/chain/info': () => json({ blocks: header.height + 99 }),
        [infoPath]: () => json({ ...info, confirmations: txDepth }),
        [headerPath]: () => json({ ...header, confirmations: headerDepth }),
      })
      const backend = new WhatsOnChainBackend({ fetch }).forRequest()
      await backend.currentHeight()
      const result = backend.getTransaction(document.txid)
      if (Math.min(txDepth, headerDepth) < 100) await expect(result).rejects.toBeInstanceOf(ChainUnavailable)
      else expect((await result)?.block?.height).toBe(header.height)
    })

  const revoked = vectors.find((v) => v.name === 'mainnet-deactivated')!
  const lastDocument = revoked.chain.at(-2)!
  const revocation = revoked.chain.at(-1)!
  const revSpend = `/tx/${lastDocument.txid}/0/spent`
  const revInfo = `/tx/hash/${revocation.txid}`
  const revBeef = `/tx/${revocation.txid}/beef`
  const revHex = `/tx/${revocation.txid}/hex`
  const revProof = `/tx/${revocation.txid}/proof/tsc`
  const unmined = { txid: revocation.txid, vin: 0, status: 'unconfirmed' }

  function revocationRoutes() {
    const routes: Record<string, Route> = {
      '/chain/info': () => json({ blocks: header.height }),
      [headerPath]: () => json(header),
    }
    for (const tx of revoked.chain) {
      routes[`/tx/${tx.txid}/beef`] = () => text(tx.beef)
      routes[`/tx/hash/${tx.txid}`] = () => json({ ...info, txid: tx.txid })
      if (tx.spentBy) routes[`/tx/${tx.txid}/0/spent`] = () => json({ ...spend, txid: tx.spentBy })
    }
    return routes
  }

  function pendingRoutes(): Record<string, Route> {
    return {
      ...revocationRoutes(),
      [revSpend]: () => json(unmined),
      [revInfo]: () => json({ txid: revocation.txid }),
      [revBeef]: () => text('unconfirmed transactions with data (OP_RETURN) outputs are not supported by the BEEF endpoint\n', 422),
      [revHex]: () => text(revocation.hex),
      [revProof]: () => json(null),
    }
  }

  it.each([undefined, 0])('keeps the mined document until revocation confirms (confirmations %s)', async confirmations => {
    const routes = pendingRoutes()
    routes[revInfo] = () => json({ txid: revocation.txid, confirmations })
    const { fetch, calls } = fakeFetch(routes)
    const backend = new WhatsOnChainBackend({ fetch })
    const pending = await resolve(revoked.did, backend)
    expect(pending).toMatchObject({
      status: 200,
      result: { didDocument: { id: revoked.did }, didDocumentMetadata: { versionId: lastDocument.txid } },
    })
    expect(pending.result.didDocumentMetadata.deactivated).toBeUndefined()
    Object.assign(routes, revocationRoutes())
    expect((await resolve(revoked.did, backend)).status).toBe(410)
    expect(calls.filter(c => c.url.endsWith(revBeef))).toHaveLength(2)
    expect(calls.filter(c => c.url.endsWith(revHex))).toHaveLength(1)
    expect(calls.filter(c => c.url.endsWith(revProof))).toHaveLength(1)
  })

  it.each([
    ['other BEEF error', revBeef, () => text('unsupported', 422)],
    ['missing BEEF', revBeef, () => text('not found', 404)],
    ['missing raw transaction', revHex, () => text('', 404)],
    ['odd-length hex', revHex, () => text(revocation.hex.slice(1))],
    ['non-hex data', revHex, () => text('zz')],
    ['truncated transaction', revHex, () => text('01000000')],
    ['trailing bytes', revHex, () => text(revocation.hex + '00')],
    ['wrong transaction', revHex, () => text(lastDocument.hex)],
    ['wrong input', revSpend, () => json({ ...unmined, vin: 1 })],
    ['confirmed spend', revSpend, () => json({ ...unmined, status: 'confirmed' })],
    ['confirmation count', revInfo, () => json({ ...info, txid: revocation.txid })],
    ['partial block data', revInfo, () => json({ txid: revocation.txid, blockheight: null })],
    ['proof appeared', revProof, () => json({ index: 0 })],
    ['ambiguous proof', revProof, () => json('null')],
    ['missing proof', revProof, () => text('null', 404)],
  ] as const)('refuses ambiguous pending revocation evidence (%s)', async (_reason, path, route) => {
    const { fetch } = fakeFetch({ ...pendingRoutes(), [path]: route })
    expect(await resolve(revoked.did, new WhatsOnChainBackend({ fetch }))).toMatchObject({
      status: 503, result: { didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' } },
    })
  })

  it('never substitutes raw data for a confirmed or uncorroborated transaction', async () => {
    const routes = pendingRoutes()
    const { fetch, calls } = fakeFetch(routes)
    const backend = new WhatsOnChainBackend({ fetch })
    await expect(backend.forRequest().getTransaction(revocation.txid)).rejects.toBeInstanceOf(ChainUnavailable)
    const mined = revocationRoutes()
    routes[revInfo] = mined[revInfo]!
    routes[revSpend] = mined[revSpend]!
    expect((await resolve(revoked.did, backend)).status).toBe(503)
    expect(calls.some(c => c.url.endsWith(revHex))).toBe(false)
  })

  it('resolves a revocation and never falls back to an active document when its evidence is unavailable', async () => {
    const routes = revocationRoutes()
    const { fetch, calls } = fakeFetch(routes)
    const backend = new WhatsOnChainBackend({ fetch })
    expect((await resolve(revoked.did, backend)).status).toBe(410)
    expect(calls.filter((call) => call.url.endsWith(headerPath))).toHaveLength(1)
    routes[`/tx/hash/${revocation.txid}`] = () => text('', 404)
    expect(await resolve(revoked.did, backend)).toMatchObject({
      status: 503,
      result: { didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' } },
    })
    routes[headerPath] = () => json({ ...header, merkleroot: 'ff'.repeat(32) })
    expect(await resolve(revoked.did, backend)).toMatchObject({
      status: 502,
      result: { didDocument: null, didResolutionMetadata: { reason: 'spvFailed' } },
    })
  })

  it('reuses confirmed proof bytes only with fresh matching metadata and headers', async () => {
    let currentHash = info.blockhash
    const { fetch, calls } = transactionRoutes({
      [infoPath]: () => json({ ...info, blockhash: currentHash }),
      [headerPath]: () => json({ ...header, hash: currentHash }),
    })
    const source = new WhatsOnChainBackend({ fetch })
    const first = await source.forRequest().getTransaction(document.txid)
    const second = await source.forRequest().getTransaction(document.txid)
    expect(second!.tx).not.toBe(first!.tx)
    const count = (path: string) => calls.filter(c => c.url.endsWith(path)).length
    expect(count(infoPath)).toBe(2)
    expect(count(headerPath)).toBe(2)
    expect(count(beefPath)).toBe(1)
    currentHash = 'ab'.repeat(32)
    await source.forRequest().getTransaction(document.txid)
    expect(count(beefPath)).toBe(2)
  })

  it('treats an unexpected proxy 404 as missing spend evidence', async () => {
    const { fetch } = transactionRoutes({ [spendPath]: () => text('<html>Unknown route</html>', 404) })
    await expect(new WhatsOnChainBackend({ fetch }).getSpend(issuance.txid, 0)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('fetches a mined transaction as BEEF with its block', async () => {
    const t = document
    const { fetch } = transactionRoutes()
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    const got = await backend.getTransaction(t.txid)
    expect(got!.tx.id('hex')).toBe(t.txid)
    expect(got!.tx.merklePath?.blockHeight).toBe(t.block.height)
    expect(got!.block).toEqual({ hash: t.block.hash, height: t.block.height, time: t.block.time })
  })

  it('reports an unconfirmed transaction with a null block', async () => {
    const { fetch } = transactionRoutes({
      [beefPath]: () => text(unconfirmedBeef),
      [infoPath]: () => json({ txid: document.txid, confirmations: 0 }),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect((await backend.getTransaction(document.txid))!.block).toBeNull()
  })

  it('corroborates omitted confirmations on an unmined transaction with the proof endpoint', async () => {
    const { fetch, calls } = transactionRoutes({
      [infoPath]: () => json({ txid: document.txid }),
      [beefPath]: () => text(unconfirmedBeef),
      [proofPath]: () => json(null),
    })
    const tx = await new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)
    expect(tx?.block).toBeNull()
    expect(calls.at(-1)?.url).toContain(proofPath)
  })

  it.each([() => json({}), () => text('null', 404), () => text('null', 206), () => text(''), () => json([]), () => json('null')])(
    'rejects ambiguous proof status when confirmations are absent %#', async proof => {
      const { fetch } = transactionRoutes({
        [infoPath]: () => json({ txid: document.txid }),
        [beefPath]: () => text(unconfirmedBeef),
        [proofPath]: proof,
      })
      await expect(new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
    })

  it.each([{ blockhash: null }, { blockheight: 0 }, { blocktime: info.blocktime }, { confirmations: null }])(
    'does not infer an unconfirmed transaction from partial block evidence %#', async fields => {
      const { fetch } = transactionRoutes({
        [infoPath]: () => json({ txid: document.txid, ...fields }),
        [beefPath]: () => text(unconfirmedBeef),
        [proofPath]: () => json(null),
      })
      await expect(new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
    })

  it.each([
    ['missing transaction details', infoPath, () => text('', 404)],
    ['missing BEEF', beefPath, () => text('', 404)],
    ['malformed transaction details', infoPath, () => text('{')],
    ['empty transaction details', infoPath, () => json({})],
    ['mismatching transaction id', infoPath, () => json({ ...info, txid: issuance.txid })],
    ['missing height', infoPath, () => json({ ...info, blockheight: undefined })],
    ['missing confirmations', infoPath, () => json({ ...info, confirmations: undefined })],
    ['contradictory confirmations', infoPath, () => json({ ...info, confirmations: 0 })],
    ['unconfirmed status with a proof', infoPath, () => json({ txid: document.txid, confirmations: 0 })],
    ['negative confirmations', infoPath, () => json({ ...info, confirmations: -1 })],
    ['malformed block time', infoPath, () => json({ ...info, blocktime: '2' })],
    ['wrong proof height', infoPath, () => json({ ...info, blockheight: info.blockheight + 1 })],
    ['invalid BEEF', beefPath, () => text('not hex')],
    ['different transaction in BEEF', beefPath, () => text(issuance.beef)],
    ['no proof for a confirmed transaction', beefPath, () => text(unconfirmedBeef)],
    ['missing header', headerPath, () => text('', 404)],
    ['malformed header', headerPath, () => text('{')],
    ['wrong header height', headerPath, () => json({ ...header, height: header.height + 1 })],
    ['wrong block hash', headerPath, () => json({ ...header, hash: 'ff'.repeat(32) })],
    ['wrong block time', headerPath, () => json({ ...header, time: header.time + 1 })],
    ['orphaned header', headerPath, () => json({ ...header, confirmations: -1 })],
    ['malformed root', headerPath, () => json({ ...header, merkleroot: 'ff' })],
  ] as const)('reports %s as unavailable', async (_name, path, route) => {
    const { fetch } = transactionRoutes({ [path]: route })
    await expect(new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('requires the BUMP to contain the transaction being fetched', async () => {
    const tx = Transaction.fromHex(document.hex)
    tx.merklePath = Transaction.fromHexBEEF(funding.beef).merklePath
    const { fetch } = transactionRoutes({ [beefPath]: () => text(tx.toHexBEEF()) })
    await expect(new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('returns null for a transaction WhatsOnChain does not have', async () => {
    const { fetch } = fakeFetch({})
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect(await backend.getTransaction('00'.repeat(32))).toBeNull()
  })

  it('recognises an empty JSON metadata 404 and a missing transaction error on BEEF', async () => {
    const { fetch } = fakeFetch({
      [infoPath]: missingInfo,
      [beefPath]: () => text('failed to fetch raw tx: unexpected response code 500: No such mempool or blockchain transaction.', 500),
    })
    expect(await new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).toBeNull()
  })

  it.each([
    [() => text('not found', 404), 404, 'not found'],
    [() => text('<html>Unknown route</html>', 404), 404, 'not found'],
    [missingInfo, 404, '<html>Unknown route</html>'],
    [() => text('<html>Unknown route</html>', 404), 404, '<html>Unknown route</html>'],
    [() => text('', 404), 500, 'No such mempool or blockchain transaction.'],
    [missingInfo, 500, '<html>No such mempool or blockchain transaction.</html>'],
  ] as const)('reports ambiguous transaction errors as unavailable %#', async (meta, beefCode, beef) => {
    const { fetch } = fakeFetch({
      '/chain/info': () => json({ blocks: header.height }),
      [infoPath]: meta,
      [beefPath]: () => text(beef, beefCode),
    })
    expect(await resolve('did:bsv:' + document.txid, new WhatsOnChainBackend({ fetch }))).toMatchObject({
      status: 503, result: { didDocument: null, didResolutionMetadata: { error: 'serviceUnavailable' } },
    })
  })

  it('recognises the missing transaction response on BEEF only when the metadata is also absent', async () => {
    const missing = () => text('No such mempool or blockchain transaction.', 500)
    const { fetch } = fakeFetch({ [beefPath]: missing })
    expect(await new WhatsOnChainBackend({ fetch }).getTransaction(document.txid)).toBeNull()
    const known = transactionRoutes({ [beefPath]: missing })
    await expect(new WhatsOnChainBackend({ fetch: known.fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
    const failed = fakeFetch({ [beefPath]: () => text('upstream error', 500) })
    await expect(new WhatsOnChainBackend({ fetch: failed.fetch }).getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('answers a spend lookup, null when unspent, and refuses to guess on a 400', async () => {
    const { fetch } = fakeFetch({
      '/tx/aa/0/spent': () => json(spend),
      '/tx/cc/0/spent': () => text('not found', 404),
      '/tx/dd/0/spent': () => text('bad request', 400),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch })
    expect(await backend.getSpend('aa', 0)).toBe(document.txid)
    expect(await backend.getSpend('cc', 0)).toBeNull()
    // "Unspent" is the answer that marks a DID active, so an unexplained 400
    // must not be read as it. The resolver never asks about a revocation output.
    await expect(backend.getSpend('dd', 0)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it.each([
    ['malformed JSON', () => text('{')],
    ['missing txid', () => json({ ...spend, txid: undefined })],
    ['malformed txid', () => json({ ...spend, txid: 'zz'.repeat(32) })],
    ['invalid input number', () => json({ ...spend, vin: -1 })],
    ['missing status', () => json({ ...spend, status: undefined })],
    ['unexpected status', () => json({ ...spend, status: 'unknown' })],
    ['empty object', () => json({})],
    ['null', () => json(null)],
  ] as const)('refuses to read a spend response with %s as unspent', async (_name, route) => {
    const { fetch } = transactionRoutes({ [spendPath]: route })
    await expect(new WhatsOnChainBackend({ fetch }).getSpend(issuance.txid, 0)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('checks the reported spending input and status against the spending transaction', async () => {
    for (const override of [{ vin: 1 }, { status: 'unconfirmed' }]) {
      const { fetch } = transactionRoutes({ [spendPath]: () => json({ ...spend, ...override }) })
      const backend = new WhatsOnChainBackend({ fetch }).forRequest()
      expect(await backend.getSpend(issuance.txid, 0)).toBe(document.txid)
      await expect(backend.getTransaction(document.txid)).rejects.toBeInstanceOf(ChainUnavailable)
    }
  })

  it.each([0, undefined])('checks the spend status against unmined transaction evidence (%s)', async confirmations => {
    for (const status of ['confirmed', 'unconfirmed']) {
      const { fetch, calls } = transactionRoutes({
        [spendPath]: () => json({ ...spend, status }),
        [beefPath]: () => text(unconfirmedBeef),
        [infoPath]: () => json({ txid: document.txid, confirmations }),
      })
      const backend = new WhatsOnChainBackend({ fetch }).forRequest()
      expect(await backend.getSpend(issuance.txid, 0)).toBe(document.txid)
      const result = backend.getTransaction(document.txid)
      if (status === 'confirmed') await expect(result).rejects.toBeInstanceOf(ChainUnavailable)
      else expect((await result)!.block).toBeNull()
      expect(calls.some(call => call.url.endsWith(proofPath))).toBe(false)
    }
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
    const t = document
    let refusals = 0
    const { fetch, calls } = transactionRoutes({
      [`/tx/${t.txid}/beef`]: () => (refusals++ < 2 ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) : text(t.beef)),
      '/tx/ee/beef': () => text('slow down', 429),
      '/tx/ff/beef': () => text('boom', 500),
    })
    const backend = new WhatsOnChainBackend({ network: 'main', fetch, retryDelaysMs: [0, 0] })
    // Two refusals, then the answer: the third attempt succeeds.
    expect((await backend.getTransaction(t.txid))!.tx.id('hex')).toBe(t.txid)
    expect(calls.filter((c) => c.url.endsWith(`/tx/${t.txid}/beef`))).toHaveLength(3)
    // A refusal on every attempt exhausts the budget of two retries.
    await expect(backend.getTransaction('ee')).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls.filter((c) => c.url.endsWith('/tx/ee/beef'))).toHaveLength(3)
    // A generic HTTP 500 is terminal.
    await expect(backend.getTransaction('ff')).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls.filter((c) => c.url.endsWith('/tx/ff/beef'))).toHaveLength(1)
  })

  it.each([502, 503, 504])('retries HTTP %d and accepts a subsequent valid answer', async (status) => {
    const { fetch, calls } = fakeFetch({
      '/chain/info': () => calls.length === 1 ? text('', status) : json({ blocks: 42 }),
    })
    const backend = new WhatsOnChainBackend({ fetch, retryDelaysMs: [0] })
    expect(await backend.currentHeight()).toBe(42)
    expect(calls).toHaveLength(2)
  })

  it('shares one retry budget across transport errors, rate limits and temporary outages', async () => {
    const { fetch, calls } = fakeFetch({
      '/chain/info': () => {
        if (calls.length === 1) throw new TypeError('fetch failed')
        if (calls.length === 2) return text('', 429)
        return text('', 503)
      },
    })
    const backend = new WhatsOnChainBackend({ fetch, retryDelaysMs: [0, 0] })
    await expect(backend.currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls).toHaveLength(3)
  })

  it.each([200, 400, 403])('does not retry invalid data or client errors (HTTP %d)', async (status) => {
    const { fetch, calls } = fakeFetch({ '/chain/info': () => text('{', status) })
    const backend = new WhatsOnChainBackend({ fetch, retryDelaysMs: [0, 0] })
    await expect(backend.currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls).toHaveLength(1)
  })

  it('bounds streamed responses even without a content length and does not retry an oversized response', async () => {
    const { fetch, calls } = fakeFetch({
      '/chain/info': () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('{"blocks":'))
          controller.enqueue(Buffer.from('12345}'))
          controller.close()
        },
      })),
    })
    const backend = new WhatsOnChainBackend({ fetch, retryDelaysMs: [0], maxResponseBytes: 12 }).forRequest()
    await expect(backend.currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls).toHaveLength(1)
  })

  it('abandons a request that exceeds the timeout and reports ChainUnavailable', async () => {
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
      })) as typeof globalThis.fetch
    const backend = new WhatsOnChainBackend({ network: 'main', fetch, requestTimeoutMs: 20, retryDelaysMs: [] })
    await expect(backend.currentHeight()).rejects.toThrow(/timed out/)
  })

  it('cancels in-flight lookups without affecting a second request', async () => {
    const abort = new AbortController()
    const { fetch, calls } = fakeFetch({
      '/chain/info': (_url, init) => {
        if (calls.length > 1) return json({ blocks: 10 })
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
        })
      },
    })
    const backend = new WhatsOnChainBackend({ fetch })
    const pending = backend.forRequest(abort.signal).currentHeight()
    abort.abort()
    await expect(pending).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls[0]!.init!.signal!.aborted).toBe(true)
    expect(await backend.forRequest().currentHeight()).toBe(10)
  })

  it('stops waiting for a retry when the resolution is cancelled', async () => {
    const abort = new AbortController()
    const { fetch, calls } = fakeFetch({
      '/chain/info': () => {
        setTimeout(() => abort.abort(), 0)
        return text('slow down', 429)
      },
    })
    const backend = new WhatsOnChainBackend({ fetch, retryDelaysMs: [5000] }).forRequest(abort.signal)
    await expect(backend.currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    await expect(backend.currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls).toHaveLength(1)
  }, 1000)

  it('maps interrupted response bodies to ChainUnavailable after exhausting retries', async () => {
    const { fetch, calls } = fakeFetch({
      '/chain/info': () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('interrupted')) } })),
    })
    await expect(new WhatsOnChainBackend({ fetch, retryDelaysMs: [0] }).currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
    expect(calls).toHaveLength(2)
  })

  it.each(['{', 'null', '{}', '{"blocks":1.5}', '{"blocks":-1}', '{"blocks":"1"}'])('rejects invalid chain info %s', async (body) => {
    const { fetch } = fakeFetch({ '/chain/info': () => text(body) })
    await expect(new WhatsOnChainBackend({ fetch }).currentHeight()).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('sends the API key header only when a key is configured', async () => {
    const a = fakeFetch({ '/chain/info': () => json({ blocks: 970000 }) })
    await new WhatsOnChainBackend({ network: 'main', fetch: a.fetch }).currentHeight()
    expect(new Headers(a.calls[0]!.init?.headers).has('Authorization')).toBe(false)

    const b = fakeFetch({ '/chain/info': () => json({ blocks: 970000 }) })
    await new WhatsOnChainBackend({ network: 'main', apiKey: 'secret', fetch: b.fetch }).currentHeight()
    // The SDK's own WhatsOnChain tracker sends the bare key, so this matches it.
    expect(new Headers(b.calls[0]!.init?.headers).get('Authorization')).toBe('secret')
    expect(b.calls[0]!.init?.redirect).toBe('error')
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
      const { fetch, calls } = fakeFetch({ '/block/961393/header': () => json({ ...header, height: 961393, merkleroot: ROOT }) })
      const tracker = new WhatsOnChainBackend({ network: 'main', apiKey: 'k', fetch }).chainTracker()
      expect(await tracker.isValidRootForHeight(ROOT, 961393)).toBe(true)
      expect(await tracker.isValidRootForHeight('ff'.repeat(32), 961393)).toBe(false)
      expect(calls[0]!.url).toBe('https://api.whatsonchain.com/v1/bsv/main/block/961393/header')
      expect(new Headers(calls[0]!.init?.headers).get('Authorization')).toBe('k')
    })

    it('treats a missing header as unavailable', async () => {
      const tracker = new WhatsOnChainBackend({ network: 'main', fetch: fakeFetch({}).fetch }).chainTracker()
      await expect(tracker.isValidRootForHeight(ROOT, 99_999_999)).rejects.toBeInstanceOf(ChainUnavailable)
    })

    it('shares the same header between transaction metadata and proofs within one request only', async () => {
      const { fetch, calls } = transactionRoutes({
        [`/tx/${issuance.txid}/beef`]: () => text(issuance.beef),
        [`/tx/hash/${issuance.txid}`]: () => json({ ...info, txid: issuance.txid }),
      })
      const backend = new WhatsOnChainBackend({ fetch })
      const scoped = backend.forRequest()
      for (const t of [issuance, document]) {
        const result = await scoped.getTransaction(t.txid)
        expect(await result!.tx.merklePath!.verify(t.txid, scoped.chainTracker())).toBe(true)
      }
      const headers = () => calls.filter((call) => call.url.endsWith(headerPath))
      expect(headers()).toHaveLength(1)
      await backend.forRequest().getTransaction(document.txid)
      expect(headers()).toHaveLength(2)
    })

    it('does not serve a cached header after cancellation', async () => {
      const abort = new AbortController()
      const { fetch } = transactionRoutes()
      const scoped = new WhatsOnChainBackend({ fetch }).forRequest(abort.signal)
      await scoped.getTransaction(document.txid)
      abort.abort()
      await expect(scoped.chainTracker().isValidRootForHeight(header.merkleroot, header.height)).rejects.toBeInstanceOf(ChainUnavailable)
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
