import { MerklePath, Transaction, type ChainTracker } from '@bsv/sdk'
import { ChainUnavailable, type BlockRef, type ChainBackend, type ChainTransaction } from '../../src/chain.js'

/**
 * A backend for synthetic chains. Each mined transaction gets a two-transaction
 * block with a synthetic coinbase sibling. The tracker accepts exactly
 * those roots unless told to reject everything.
 */
export class StubBackend implements ChainBackend {
  private readonly txs = new Map<string, ChainTransaction>()
  private readonly spends = new Map<string, string>()
  private readonly roots = new Map<number, string>()
  rejectRoots = false
  unavailable = false
  trackerDown = false
  tip = 1_000_000

  /** Make the backend claim `txid:vout` is spent by `by`, whatever the transactions say. */
  lie(txid: string, vout: number, by: string): void {
    this.spends.set(`${txid}:${vout}`, by)
  }

  /** Record a transaction. `height` null leaves it unconfirmed. */
  add(tx: Transaction, height: number | null, time = 1_700_000_000): string {
    const txid = tx.id('hex')
    let block: BlockRef | null = null
    if (height != null) {
      tx.merklePath = new MerklePath(height, [[{ offset: 0, hash: 'ff'.repeat(32) }, { offset: 1, hash: txid, txid: true }]])
      this.roots.set(height, tx.merklePath.computeRoot(txid))
      block = { hash: height.toString(16).padStart(64, '0'), height, time }
    }
    this.txs.set(txid, { tx, block })
    for (const input of tx.inputs) {
      if (input.sourceTXID != null) this.spends.set(`${input.sourceTXID}:${input.sourceOutputIndex}`, txid)
    }
    return txid
  }

  async getTransaction(txid: string): Promise<ChainTransaction | null> {
    if (this.unavailable) throw new ChainUnavailable('stub is down')
    return this.txs.get(txid) ?? null
  }

  async getSpend(txid: string, vout: number): Promise<string | null> {
    if (this.unavailable) throw new ChainUnavailable('stub is down')
    return this.spends.get(`${txid}:${vout}`) ?? null
  }

  chainTracker(): ChainTracker {
    const self = this
    return {
      async isValidRootForHeight(root: string, height: number) {
        if (self.trackerDown) throw new ChainUnavailable('header source is down')
        return !self.rejectRoots && self.roots.get(height) === root
      },
      async currentHeight() {
        return self.tip
      },
    }
  }

  async currentHeight(): Promise<number> {
    if (this.unavailable) throw new ChainUnavailable('stub is down')
    return this.tip
  }
}
