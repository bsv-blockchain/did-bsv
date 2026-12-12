import { Transaction, type ChainTracker } from '@bsv/sdk'
import { ChainUnavailable, type BlockRef, type ChainBackend, type ChainTransaction } from '../chain.js'

/** One recorded transaction, in the shape `vectors/*.json` uses. */
export interface FixtureTransaction {
  txid: string
  beef: string
  block: { hash: string; height: number; time: number; confirmations?: number }
  spentBy: string | null
}

export interface FixtureChain {
  chain: FixtureTransaction[]
}

/**
 * A chain backend answering from recorded chains, for tests and for reading
 * the vectors without a network.
 *
 * Its tracker accepts exactly the merkle roots the recorded BUMPs compute, so
 * SPV passes for recorded transactions and fails for anything else.
 */
export class FixtureBackend implements ChainBackend {
  private readonly transactions = new Map<string, ChainTransaction>()
  private readonly spends = new Map<string, string | null>()
  private readonly roots = new Map<number, Set<string>>()
  private readonly tip: number

  constructor(fixtures: FixtureChain[]) {
    let tip = 0
    for (const f of fixtures) {
      for (const t of f.chain) {
        const tx = Transaction.fromHexBEEF(t.beef)
        const block: BlockRef = { hash: t.block.hash, height: t.block.height, time: t.block.time }
        this.transactions.set(t.txid, { tx, block })
        this.spends.set(`${t.txid}:0`, t.spentBy)
        if (tx.merklePath != null) {
          const set = this.roots.get(tx.merklePath.blockHeight) ?? new Set<string>()
          set.add(tx.merklePath.computeRoot(t.txid))
          this.roots.set(tx.merklePath.blockHeight, set)
        }
        tip = Math.max(tip, t.block.height + Math.max(0, (t.block.confirmations ?? 1) - 1))
      }
    }
    this.tip = tip
  }

  async getTransaction(txid: string): Promise<ChainTransaction | null> {
    return this.transactions.get(txid) ?? null
  }

  async getSpend(txid: string, vout: number): Promise<string | null> {
    // Only output 0 is recorded. A missing field on a recorded transaction
    // cannot serve as evidence that the DID is still active.
    const key = `${txid}:${vout}`
    if (!this.spends.has(key)) return null
    const spentBy = this.spends.get(key)
    if (spentBy === undefined) throw new ChainUnavailable('Missing fixture spend evidence')
    return spentBy
  }

  chainTracker(): ChainTracker {
    const roots = this.roots
    const tip = this.tip
    return {
      async isValidRootForHeight(root: string, height: number): Promise<boolean> {
        return roots.get(height)?.has(root) ?? false
      },
      async currentHeight(): Promise<number> {
        return tip
      },
    }
  }

  async currentHeight(): Promise<number> {
    return this.tip
  }
}
