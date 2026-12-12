/** One uncached mainnet check for a scheduler or a deployment smoke test. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { DidResolutionResult } from '../src/types.js'

interface Vector {
  did: string
  chain: { txid: string; hex: string; block: { height: number; hash: string; time: number } }[]
  expected: { result: DidResolutionResult }
}

function vector(name: string): Vector {
  return JSON.parse(readFileSync(new URL(`../vectors/mainnet-${name}.json`, import.meta.url), 'utf8'))
}

// Only messages constructed here are safe to print. Never include the target,
// response body, or transport error in the monitor's output.
class CheckFailure extends Error {}

function baseUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null
  const local = url?.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (!url || (!local && url.protocol !== 'https:') || url.username || url.password || /[?#]/.test(value)) {
    throw new CheckFailure('expected an HTTPS or local HTTP base URL without credentials, query or fragment')
  }
  return url.href.replace(/\/+$/, '')
}

export async function checkResolver(target: string, request: typeof fetch = fetch) {
  const base = baseUrl(target)
  const checks: { name: string; status: number; ms: number }[] = []

  async function get<T>(name: string, path: string, status: number): Promise<T> {
    const start = Date.now()
    const signal = AbortSignal.timeout(35_000)
    let response: Response
    try {
      response = await request(base + path, { cache: 'no-store', redirect: 'error', signal })
    } catch {
      throw new CheckFailure(`${name} request failed`)
    }
    const network = response.headers.get('x-did-bsv-network')
    if (network !== null && network !== 'main') {
      await response.body?.cancel()
      throw new CheckFailure(`${name} returned an unexpected network`)
    }
    if (response.status !== status) {
      await response.body?.cancel()
      throw new CheckFailure(`${name} returned HTTP ${response.status}`)
    }
    try {
      const result = await response.json()
      checks.push({ name, status, ms: Date.now() - start })
      return result as T
    } catch {
      throw new CheckFailure(signal.aborted ? `${name} request timed out` : `${name} returned invalid JSON`)
    }
  }

  const health = await get<{ ok: boolean; height: number }>('health', '/health', 200)
  if (health?.ok !== true || !Number.isSafeInteger(health.height) || health.height <= 0) {
    throw new CheckFailure('health returned an invalid chain height or status')
  }

  const active = vector('updated')
  const revoked = vector('deactivated')
  for (const [name, example, status] of [['active', active, 200], ['deactivated', revoked, 410], ['historical', revoked, 200]] as const) {
    const expected = example.expected.result
    const version = expected.didDocumentMetadata.versionId
    const query = name === 'historical' ? `?versionId=${version}` : ''
    const result = await get<DidResolutionResult>(name, `/1.0/identifiers/${example.did}${query}`, status)
    const resolution = result?.didResolutionMetadata
    const metadata = result?.didDocumentMetadata
    const height = resolution?.blockHeight
    const evidence = metadata?.method
    const tx = example.chain.find((t) => t.txid === (status === 410 ? expected.didDocumentMetadata.method?.transaction_id : version))

    if (result?.didDocument?.id !== example.did || !isDeepStrictEqual(result.didDocument, expected.didDocument) ||
        resolution?.contentType !== 'application/did+ld+json' || resolution.error !== (status === 410 ? 'deactivated' : undefined) ||
        metadata?.versionId !== version || metadata.pendingUpdate || metadata.deactivated !== expected.didDocumentMetadata.deactivated) {
      throw new CheckFailure(`${name} returned an unexpected document, version or status`)
    }
    if (!tx || height == null || !Number.isSafeInteger(height) || height < Math.max(health.height, tx.block.height) ||
        evidence?.transaction_id !== tx.txid || evidence.transaction_raw !== tx.hex || evidence.block?.hash !== tx.block.hash ||
        evidence.block.blockheight !== tx.block.height || evidence.block.blocktime !== tx.block.time ||
        evidence.block.confirmations !== height - tx.block.height + 1) {
      throw new CheckFailure(`${name} returned stale or inconsistent chain evidence`)
    }
  }
  return { ok: true, height: health.height, checks }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new CheckFailure('usage: npm run check:resolver -- <base-url>')
    console.log(JSON.stringify(await checkResolver(process.argv[2]!)))
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error instanceof CheckFailure ? error.message : 'resolver check failed' }))
    process.exitCode = 1
  }
}
