/**
 * The W3C DID resolution result as this resolver returns it. Names follow DID
 * Core and the ts-stack `@bsv/did` package, so a did:bsv result and a did:key
 * result can be handled by the same consumer.
 */

export type ResolutionError =
  | 'invalidDid'
  | 'methodNotSupported'
  | 'notFound'
  | 'deactivated'
  | 'invalidDidData'
  | 'serviceUnavailable'
  | 'internalError'

/** A finer reason beside `error`, for callers and operators. Never carries chain data. */
export type ResolutionReason =
  | 'unconfirmed'
  | 'issuedWithoutDocument'
  | 'notIssuance'
  | 'notDidTransaction'
  | 'unexpectedKind'
  | 'directUpdate'
  | 'documentNotJson'
  | 'spvFailed'
  | 'chainCycle'
  | 'chainTooLong'

export interface DidResolutionMetadata {
  contentType?: 'application/did+ld+json'
  error?: ResolutionError
  reason?: ResolutionReason
  /** The chain height at which the status was determined. */
  blockHeight?: number
}

export interface MethodMetadata {
  transaction_id: string
  transaction_raw: string
  block: {
    hash: string
    blockheight: number
    blocktime: number
    confirmations: number
  }
}

export interface DidDocumentMetadata {
  /** The txid of the document transaction returned. */
  versionId?: string
  /** The block time of that document transaction. */
  versionTime?: string
  /** The block time of the issuance transaction. */
  created?: string
  /** The block time of the last update, or of the revocation. Absent when never updated. */
  updated?: string
  deactivated?: boolean
  /** The transaction the answer rests on: the document, or the revocation. */
  method?: MethodMetadata
}

export interface DidResolutionResult {
  didDocument: Record<string, unknown> | null
  didResolutionMetadata: DidResolutionMetadata
  didDocumentMetadata: DidDocumentMetadata
}

export type ResolutionStatus = 200 | 400 | 404 | 410 | 500 | 501 | 502 | 503

export interface Resolution {
  status: ResolutionStatus
  result: DidResolutionResult
}
