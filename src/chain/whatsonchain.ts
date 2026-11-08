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
   * Waits, in milliseconds, before each retry of a request WhatsOnChain
   * refused with HTTP 429. The list's length is the retry budget; an empty
   * list disables retries. A Retry-After header on the refusal, when present
   * and shorter than ten seconds, is honoured in place of the listed wait.
   * Hosted resolvers share egress addresses with other tenants, and the free
   * tier's limiter is burst-shaped, so one short wait usually clears it.
   */
  retryDelaysMs?: number[]
  /**
   * How long one request to WhatsOnChain may take before it is abandoned and
   * reported as ChainUnavailable. Without it a stalled connection holds the
   * resolver's request until the platform gives up.
   */
  requestTimeoutMs?: number
}

const DEFAULT_RETRY_DELAYS_MS = [300, 800, 2000]
const MAX_RETRY_AFTER_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

interface TxInfo {
  blockhash?: string
  blockheight?: number
  blocktime?: number
  confirmations?: number
}

/**
 * A chain backend over the public WhatsOnChain API.
 *
 * Transactions come as BEEF, which carries the BUMP merkle path the SDK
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

  constructor(options: WhatsOnChainOptions = {}) {
    this.network = options.network ?? 'main'
    this.apiKey = options.apiKey
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.base = `https://api.whatsonchain.com/v1/bsv/${this.network}`
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  async getTransaction(txid: string): Promise<ChainTransaction | null> {
    const beef = await this.request(`/tx/${txid}/beef`)
    if (beef == null) return null
    let tx: Transaction
    try {
      tx = Transaction.fromHexBEEF(beef.trim())
    } catch (cause) {
      throw new ChainUnavailable(`WhatsOnChain returned BEEF for ${txid} that does not parse`, { cause })
    }
    const infoText = await this.request(`/tx/hash/${txid}`)
    const info: TxInfo = infoText == null ? {} : (JSON.parse(infoText) as TxInfo)
    const block: BlockRef | null =
      info.blockhash != null && info.blockheight != null && info.blocktime != null
        ? { hash: info.blockhash, height: info.blockheight, time: info.blocktime }
        : null
    return { tx, block }
  }

  async getSpend(txid: string, vout: number): Promise<string | null> {
    // Only a 404 means unspent. "Unspent" is the answer that marks a DID
    // active, so any other refusal is reported as unavailable rather than
    // read as it. The resolver never asks about a revocation output, which is
    // the one case WhatsOnChain answers with 400.
    const body = await this.request(`/tx/${txid}/${vout}/spent`)
    if (body == null) return null
    return (JSON.parse(body) as { txid: string }).txid
  }

  chainTracker(): ChainTracker {
    return {
      isValidRootForHeight: async (root: string, height: number): Promise<boolean> => {
        const body = await this.request(`/block/${height}/header`)
        if (body == null) return false
        const header = JSON.parse(body) as { merkleroot?: string }
        return typeof header.merkleroot === 'string' && header.merkleroot.toLowerCase() === root.toLowerCase()
      },
      currentHeight: () => this.currentHeight(),
    }
  }

  async currentHeight(): Promise<number> {
    const body = await this.request('/chain/info')
    if (body == null) throw new ChainUnavailable('WhatsOnChain chain info is missing')
    return (JSON.parse(body) as { blocks: number }).blocks
  }

  private async request(path: string): Promise<string | null> {
    const headers: Record<string, string> = { Accept: 'application/json, text/plain' }
    if (this.apiKey != null && this.apiKey.trim() !== '') headers['Authorization'] = this.apiKey
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.fetchImpl(`${this.base}${path}`, { headers, signal: AbortSignal.timeout(this.requestTimeoutMs) })
      } catch (cause) {
        const why = cause instanceof Error && cause.name === 'TimeoutError' ? 'timed out' : 'unreachable'
        throw new ChainUnavailable(`WhatsOnChain ${why}: ${path}`, { cause })
      }
      if (res.ok) return res.text()
      if (res.status === 404) return null
      // Only rate limiting is retried. Every other refusal is final: a 400 on
      // a spend lookup or a 5xx will not change in the next second, and the
      // caller must hear about it rather than wait.
      const wait = this.retryDelaysMs[attempt]
      if (res.status !== 429 || wait == null) throw new ChainUnavailable(`WhatsOnChain ${path}: HTTP ${res.status}`)
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs(res) ?? wait))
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
