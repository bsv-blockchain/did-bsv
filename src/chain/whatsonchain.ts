import { setTimeout as delay } from 'node:timers/promises'
import { Transaction, type ChainTracker } from '@bsv/sdk'
import { ChainUnavailable, type BlockRef, type ChainBackend, type ChainTransaction } from '../chain.js'

export type WhatsOnChainNetwork = 'main' | 'test' | 'stn'

export interface WhatsOnChainOptions {
  network?: WhatsOnChainNetwork
  /** Sent as a bare `Authorization` header, as the SDK's own tracker does. */
  apiKey?: string
  /** Injected for tests. Defaults to the global fetch. */
  fetch?: typeof globalThis.fetch
  /**
   * Delays in milliseconds for transport errors and HTTP 429, 502, 503 or
   * 504. An empty list disables retries. A Retry-After delay of up to ten
   * seconds takes precedence over the listed wait.
   */
  retryDelaysMs?: number[]
  /**
   * How long one request to WhatsOnChain may take before it is abandoned and
   * reported as ChainUnavailable. Without it a stalled connection holds the
   * resolver's request until the platform gives up.
   */
  requestTimeoutMs?: number
  /** Maximum decoded bytes per upstream response. Defaults to 8 MiB. */
  maxResponseBytes?: number
}

const DEFAULT_RETRY_DELAYS_MS = [300, 800, 2000]
const RETRYABLE_STATUS = new Set([429, 502, 503, 504])
const MAX_RETRY_AFTER_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024

class UnconfirmedDataOutput extends ChainUnavailable {}

interface Header extends BlockRef {
  merkleRoot: string
}

interface RequestScope {
  signal?: AbortSignal
  initialHeight?: number
  header?: Header
  spend?: { txid: string; vout: number; spender: string; vin: number; confirmed: boolean }
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
}

function readObject(body: string | null, source: string): Record<string, unknown> {
  if (body == null) throw new ChainUnavailable(`WhatsOnChain ${source} is missing`)
  let result: unknown
  try {
    result = JSON.parse(body)
  } catch (cause) {
    throw new ChainUnavailable(`WhatsOnChain ${source} is invalid JSON`, { cause })
  }
  if (result == null || typeof result !== 'object' || Array.isArray(result)) {
    throw new ChainUnavailable(`WhatsOnChain ${source} is not an object`)
  }
  return result as Record<string, unknown>
}

function checkSpend(tx: Transaction, spend: NonNullable<RequestScope['spend']>, confirmed: boolean): void {
  const input = tx.inputs[spend.vin]
  if (input?.sourceTXID !== spend.txid || input.sourceOutputIndex !== spend.vout || spend.confirmed !== confirmed) {
    throw new ChainUnavailable('WhatsOnChain spend disagrees with the spending transaction')
  }
}

/** Count bytes after decompression, including responses with no Content-Length. */
async function readBody(res: Response, limit: number): Promise<string> {
  if (!res.body) return ''
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of res.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new ChainUnavailable('WhatsOnChain response exceeds the size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes).toString('utf8')
}

/**
 * A chain backend over the public WhatsOnChain API.
 *
 * Mined transactions come as BEEF, which carries the BUMP merkle path the SDK
 * verifies under SPV against block headers this backend fetches itself. Spend
 * state comes from the spent-output endpoint, which is the data-availability
 * assumption this backend rests on: WhatsOnChain indexing every spend of the
 * outputs it is asked about.
 *
 * Every request, including the header lookups behind SPV, goes through one
 * client, so an outage anywhere surfaces as `ChainUnavailable` and never as a
 * verdict about the DID.
 */
export class WhatsOnChainBackend implements ChainBackend {
  readonly network: WhatsOnChainNetwork
  private readonly apiKey: string | undefined
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly base: string
  private readonly retryDelaysMs: number[]
  private readonly requestTimeoutMs: number
  private readonly maxResponseBytes: number
  private scope?: RequestScope
  // Only small confirmed proofs, keyed by transaction and block. Keep the
  // original hex so a caller cannot mutate another request's transaction.
  private proofs = new Map<string, string>()

  constructor(options: WhatsOnChainOptions = {}) {
    this.network = options.network ?? 'main'
    this.apiKey = options.apiKey
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.base = `https://api.whatsonchain.com/v1/bsv/${this.network}`
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes < 1) {
      throw new RangeError('maxResponseBytes must be a positive integer')
    }
  }

  /** A walk only needs the latest header and the spend it is about to follow. */
  forRequest(signal?: AbortSignal): ChainBackend {
    const backend = new WhatsOnChainBackend({
      network: this.network,
      apiKey: this.apiKey,
      fetch: this.fetchImpl,
      retryDelaysMs: this.retryDelaysMs,
      requestTimeoutMs: this.requestTimeoutMs,
      maxResponseBytes: this.maxResponseBytes,
    })
    backend.scope = { signal }
    backend.proofs = this.proofs
    return backend
  }

  async getTransaction(txid: string): Promise<ChainTransaction | null> {
    const infoText = await this.request(`/tx/hash/${txid}`)
    const beefPath = `/tx/${txid}/beef`
    if (infoText == null) {
      if (await this.request(beefPath, true) == null) return null
      throw new ChainUnavailable('WhatsOnChain transaction details are missing')
    }
    const info = readObject(infoText, 'transaction details')
    // The provider can omit confirmations for a mempool transaction. An
    // omitted count alone is insufficient evidence of an unconfirmed spend.
    const confirmations = info.confirmations === undefined ? 0 : info.confirmations
    if (!isHash(info.txid) || info.txid.toLowerCase() !== txid || !isUint32(confirmations)) {
      throw new ChainUnavailable('WhatsOnChain returned inconsistent transaction details')
    }
    const hasBlockEvidence = 'blockhash' in info || 'blockheight' in info || 'blocktime' in info
    const cacheKey = confirmations > 0 && isHash(info.blockhash) ? txid + info.blockhash : undefined
    const cached = cacheKey && this.proofs.get(cacheKey)
    const spend = this.scope?.spend
    let beef: string | undefined
    try {
      beef = cached ?? (await this.request(beefPath))?.trim()
    } catch (cause) {
      if (!(cause instanceof UnconfirmedDataOutput) || confirmations !== 0 || hasBlockEvidence ||
          spend?.spender !== txid || spend.confirmed) throw cause
      return this.unconfirmedSpend(txid, spend)
    }
    if (!beef || beef.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(beef)) {
      throw new ChainUnavailable('WhatsOnChain BEEF is missing or invalid')
    }
    let tx: Transaction
    try {
      tx = Transaction.fromHexBEEF(beef, txid)
    } catch (cause) {
      throw new ChainUnavailable('WhatsOnChain BEEF does not contain the requested transaction', { cause })
    }
    if (spend?.spender === txid) checkSpend(tx, spend, confirmations > 0)
    if (confirmations === 0) {
      if (tx.merklePath != null || hasBlockEvidence) {
        throw new ChainUnavailable('WhatsOnChain reports an unconfirmed transaction with block evidence')
      }
      // An issuance has no preceding spend lookup.
      if (info.confirmations === undefined && spend?.spender !== txid) await this.checkUnmined(txid)
      return { tx, block: null }
    }
    if (!isHash(info.blockhash) || !isUint32(info.blockheight) || !isUint32(info.blocktime)) {
      throw new ChainUnavailable('WhatsOnChain returned incomplete block details')
    }
    this.checkDepth(info.blockheight, confirmations)
    if (tx.merklePath?.blockHeight !== info.blockheight || !tx.merklePath.path[0]?.some((leaf) => leaf.hash === txid)) {
      throw new ChainUnavailable('WhatsOnChain BEEF has no proof for the requested transaction and height')
    }
    const { hash, height, time, merkleRoot } = await this.header(info.blockheight)
    if (hash !== info.blockhash.toLowerCase() || time !== info.blocktime) {
      throw new ChainUnavailable('WhatsOnChain transaction and block header disagree')
    }
    // Refresh the transaction status, header and spend even on a cache hit.
    // A failed proof still goes to the resolver for its normal SPV error.
    if (cacheKey && !cached && beef.length <= 128 * 1024) {
      try {
        if (tx.merklePath.computeRoot(txid) === merkleRoot) {
          if (this.proofs.size >= 64) this.proofs.delete(this.proofs.keys().next().value!)
          this.proofs.set(cacheKey, beef)
        }
      } catch {
        // A malformed path cannot be cached.
      }
    }
    return { tx, block: { hash, height, time } }
  }

  // WhatsOnChain declines BEEF for unmined OP_RETURN spends. Verify the
  // raw transaction against the spend lookup, then check again for a proof
  // in case a block arrived. This path cannot supply a mined transaction.
  private async unconfirmedSpend(txid: string, spend: NonNullable<RequestScope['spend']>): Promise<ChainTransaction> {
    const raw = (await this.request(`/tx/${txid}/hex`))?.trim()
    if (!raw || raw.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(raw)) {
      throw new ChainUnavailable('WhatsOnChain raw transaction is missing or invalid')
    }
    let tx: Transaction
    try {
      tx = Transaction.fromHex(raw)
      if (tx.id('hex') !== txid) throw new Error('Transaction ID mismatch')
    } catch (cause) {
      throw new ChainUnavailable('WhatsOnChain returned an invalid spending transaction', { cause })
    }
    checkSpend(tx, spend, false)
    await this.checkUnmined(txid)
    return { tx, block: null }
  }

  // A known, unmined transaction has a successful response with JSON null.
  private async checkUnmined(txid: string): Promise<void> {
    if ((await this.request(`/tx/${txid}/proof/tsc`))?.trim() !== 'null') {
      throw new ChainUnavailable('WhatsOnChain did not confirm the unmined status')
    }
  }

  async getSpend(txid: string, vout: number): Promise<string | null> {
    // Only a 404 means unspent. "Unspent" is the answer that marks a DID
    // active, so any other refusal is reported as unavailable rather than
    // read as it. The resolver never asks about a revocation output, which is
    // the one case WhatsOnChain answers with 400.
    const body = await this.request(`/tx/${txid}/${vout}/spent`)
    if (body == null) return null
    const { txid: id, vin, status } = readObject(body, 'spend')
    if (!isHash(id) || !isUint32(vin) || (status !== 'confirmed' && status !== 'unconfirmed')) {
      throw new ChainUnavailable('WhatsOnChain returned an invalid spend')
    }
    const spender = id.toLowerCase()
    if (this.scope) this.scope.spend = { txid, vout, spender, vin, confirmed: status === 'confirmed' }
    return spender
  }

  chainTracker(): ChainTracker {
    return {
      isValidRootForHeight: async (root: string, height: number): Promise<boolean> => {
        return (await this.header(height)).merkleRoot === root.toLowerCase()
      },
      currentHeight: () => this.currentHeight(),
    }
  }

  async currentHeight(): Promise<number> {
    const { blocks } = readObject(await this.request('/chain/info'), 'chain info')
    if (!isUint32(blocks)) throw new ChainUnavailable('WhatsOnChain returned an invalid chain height')
    if (this.scope) this.scope.initialHeight ??= blocks
    return blocks
  }

  private checkDepth(height: number, confirmations: number): void {
    // A block can arrive during a walk. Never report more confirmations
    // than either the transaction or its header supported at lookup time.
    const tip = this.scope?.initialHeight
    if (tip !== undefined && confirmations < tip - height + 1) {
      throw new ChainUnavailable('WhatsOnChain confirmations disagree with the chain height')
    }
  }

  private async header(height: number): Promise<Header> {
    if (this.scope?.signal?.aborted) throw new ChainUnavailable('WhatsOnChain request cancelled')
    if (this.scope?.header?.height === height) return this.scope.header
    const data = readObject(await this.request(`/block/${height}/header`), 'block header')
    if (data.height !== height || !isHash(data.hash) || !isUint32(data.time) || !isHash(data.merkleroot)) {
      throw new ChainUnavailable('WhatsOnChain returned an invalid block header')
    }
    if (data.confirmations !== undefined && (!isUint32(data.confirmations) || data.confirmations === 0)) {
      throw new ChainUnavailable('WhatsOnChain block header lacks positive confirmations')
    }
    if (data.confirmations !== undefined) this.checkDepth(height, data.confirmations)
    const header = { height, hash: data.hash.toLowerCase(), time: data.time, merkleRoot: data.merkleroot.toLowerCase() }
    if (this.scope) this.scope.header = header
    return header
  }

  private async request(path: string, txInfoMissing = false): Promise<string | null> {
    const headers: Record<string, string> = { Accept: 'application/json, text/plain' }
    if (this.apiKey != null && this.apiKey.trim() !== '') headers['Authorization'] = this.apiKey
    const signal = this.scope?.signal
    for (let attempt = 0; ; attempt++) {
      let wait = this.retryDelaysMs[attempt]
      try {
        signal?.throwIfAborted()
        const timeout = AbortSignal.timeout(this.requestTimeoutMs)
        const res = await this.fetchImpl(`${this.base}${path}`, { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
        if (res.status === 200) return await readBody(res, this.maxResponseBytes)
        if (res.status === 422 && path.endsWith('/beef') && !txInfoMissing) {
          const message = (await readBody(res, this.maxResponseBytes)).trim()
          if (message === 'unconfirmed transactions with data (OP_RETURN) outputs are not supported by the BEEF endpoint') {
            throw new UnconfirmedDataOutput('WhatsOnChain cannot provide BEEF for unconfirmed data outputs')
          }
        }
        // For an unknown txid, the BEEF endpoint can relay a node error
        // instead of a 404. Require the independent metadata 404 as well.
        if (txInfoMissing && res.status === 500) {
          const error = await readBody(res, this.maxResponseBytes)
          if (/^(?:failed to fetch raw tx: unexpected response code 500: )?No such mempool or blockchain transaction\.(?:\s|$)/.test(error.trim())) return null
        }
        if (res.status === 404 && (path.startsWith('/tx/hash/') || path.endsWith('/spent') || txInfoMissing)) {
          const body = (await readBody(res, this.maxResponseBytes)).trim().toLowerCase()
          const type = res.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
          // The metadata endpoint returns an empty JSON response. A generic
          // plain 404 on both endpoints could be a proxy missing the route.
          if (path.startsWith('/tx/hash/') ? !body && type === 'application/json' : body === 'not found' && type === 'text/plain') return null
          throw new ChainUnavailable('WhatsOnChain returned an ambiguous missing result')
        }
        if (!res.bodyUsed) await res.body?.cancel()
        if (res.status === 404) return null
        if (!RETRYABLE_STATUS.has(res.status) || wait == null) {
          throw new ChainUnavailable(`WhatsOnChain ${path}: HTTP ${res.status}`)
        }
        wait = retryAfterMs(res) ?? wait
      } catch (cause) {
        if (cause instanceof ChainUnavailable) throw cause
        if (signal?.aborted) throw new ChainUnavailable('WhatsOnChain request cancelled', { cause })
        if (wait == null) {
          const why = cause instanceof Error && cause.name === 'TimeoutError' ? 'timed out' : 'unreachable'
          throw new ChainUnavailable(`WhatsOnChain ${why}: ${path}`, { cause })
        }
      }
      try {
        await delay(wait, undefined, { signal })
      } catch (cause) {
        throw new ChainUnavailable('WhatsOnChain retry cancelled', { cause })
      }
    }
  }
}

/** The Retry-After header as milliseconds, when it is a short delay in seconds. */
function retryAfterMs(res: Response): number | undefined {
  const raw = res.headers.get('retry-after')
  if (raw == null) return undefined
  const seconds = Number(raw)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  const ms = seconds * 1000
  return ms <= MAX_RETRY_AFTER_MS ? ms : undefined
}
