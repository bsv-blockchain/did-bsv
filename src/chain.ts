import type { ChainTracker, Transaction } from '@bsv/sdk'

/** Where a mined transaction sits. */
export interface BlockRef {
  hash: string
  height: number
  time: number
}

/** A transaction as a backend returns it: parsed, with its merkle path when mined. */
export interface ChainTransaction {
  tx: Transaction
  /** Null while the transaction is unconfirmed. */
  block: BlockRef | null
}

/**
 * What a resolver needs from a chain. Implementations exist for WhatsOnChain
 * and for recorded fixtures; an overlay backend fits the same shape.
 *
 * A backend reports what it knows. It does not interpret did:bsv outputs and
 * it does not decide anything about a DID. When it cannot answer at all, it
 * throws `ChainUnavailable` so the caller can say so rather than guess.
 */
export interface ChainBackend {
  /** The transaction, or null when the backend has never seen it. */
  getTransaction(txid: string): Promise<ChainTransaction | null>
  /** The txid spending this output, or null when it is unspent or unspendable. */
  getSpend(txid: string, vout: number): Promise<string | null>
  /** A tracker that answers whether a merkle root belongs to a height. */
  chainTracker(): ChainTracker
  /** The height of the chain tip as this backend sees it. */
  currentHeight(): Promise<number>
}

/** The backend could not be reached or refused to answer. Not a statement about the DID. */
export class ChainUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ChainUnavailable'
  }
}
