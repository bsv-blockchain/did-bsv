import { ChainUnavailable, type ChainBackend, type ChainTransaction } from './chain.js'
import { parseDid, readDidOutput, type DidOutput } from './script.js'
import type { DidDocumentMetadata, DidResolutionMetadata, DidResolutionResult, MethodMetadata, Resolution, ResolutionReason } from './types.js'

export interface ResolveOptions {
  /** Select the document transaction with this txid instead of the current one. */
  versionId?: string
}

const CONTENT_TYPE = 'application/did+ld+json'

/** Longer than any plausible DID history; a bound on what a lying index can make the resolver fetch. */
const MAX_CHAIN_LENGTH = 10_000

interface Step {
  txid: string
  chainTx: ChainTransaction
  out: DidOutput
}

/** A step whose output is a document, with its position in the chain. */
interface DocumentStep extends Step {
  out: Extract<DidOutput, { kind: 'document' }>
  ordinal: number
}

class Stop extends Error {
  constructor(readonly resolution: Resolution) {
    super('resolution stopped')
  }
}

const iso = (unixSeconds: number): string => new Date(unixSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')

function failure(status: Resolution['status'], meta: DidResolutionMetadata): Resolution {
  return { status, result: { didDocument: null, didResolutionMetadata: meta, didDocumentMetadata: {} } }
}

/**
 * Resolve a did:bsv DID or DID URL against a chain backend.
 *
 * Walks from the issuance transaction along the spends of output 0, verifying
 * every transaction under SPV, until the output is unspent or a revocation is
 * reached. Only mined transactions count: an unconfirmed spend leaves the
 * mined state in force. Never throws for a chain-level problem; a backend
 * outage is reported as 503 and anything else propagates as a bug.
 */
export async function resolve(didUrl: string, backend: ChainBackend, options: ResolveOptions = {}): Promise<Resolution> {
  try {
    return await walk(didUrl, backend, options)
  } catch (e) {
    if (e instanceof Stop) return e.resolution
    if (e instanceof ChainUnavailable) {
      // The client only learns that the chain was unavailable. The reason,
      // which names the backend call that failed, goes to the operator's log.
      console.error(JSON.stringify({ level: 'warn', did: didUrl, message: e.message }))
      return failure(503, { error: 'serviceUnavailable' })
    }
    throw e
  }
}

async function walk(didUrl: string, backend: ChainBackend, options: ResolveOptions): Promise<Resolution> {
  const parsed = parseDid(didUrl)
  if ('error' in parsed) return failure(parsed.error === 'invalidDid' ? 400 : 501, { error: parsed.error })
  const versionId = options.versionId ?? parsed.query['versionId']

  const blockHeight = await backend.currentHeight()
  const invalid = (reason: ResolutionReason): never => {
    throw new Stop(failure(502, { error: 'invalidDidData', reason, blockHeight }))
  }

  const issuanceTx = await backend.getTransaction(parsed.txid)
  if (issuanceTx == null) return failure(404, { error: 'notFound', blockHeight })
  if (issuanceTx.block == null) return failure(404, { error: 'notFound', reason: 'unconfirmed', blockHeight })
  const issuanceScript = issuanceTx.tx.outputs[0]?.lockingScript
  const issuanceOut = issuanceScript == null ? null : readDidOutput(issuanceScript)
  if (issuanceOut == null || issuanceOut.kind !== 'issuance') invalid('notIssuance')
  await verify(issuanceTx, backend, invalid)

  let current: Step = { txid: parsed.txid, chainTx: issuanceTx, out: issuanceOut! }
  let lastDocument: DocumentStep | null = null
  let matched: DocumentStep | null = null
  let revocation: Step | null = null
  let documents = 0
  // The chain is read from an external index. A real chain cannot revisit a
  // transaction or grow without bound, but the index can lie, and the walk
  // must end either way.
  const visited = new Set<string>([parsed.txid])

  while (true) {
    const spender = await backend.getSpend(current.txid, 0)
    if (spender == null) break
    if (visited.has(spender)) invalid('chainCycle')
    if (visited.size >= MAX_CHAIN_LENGTH) invalid('chainTooLong')
    visited.add(spender)
    const next = await backend.getTransaction(spender)
    if (next == null) throw new ChainUnavailable(`${current.txid}:0 is reported spent by ${spender}, which the backend cannot supply`)
    if (next.block == null) break
    await verify(next, backend, invalid)
    const script = next.tx.outputs[0]?.lockingScript
    const out = script == null ? null : readDidOutput(script)
    if (out == null) invalid('notDidTransaction')
    const step: Step = { txid: spender, chainTx: next, out: out! }
    switch (out!.kind) {
      case 'document': {
        // A document output is one of two, so a document spending it directly
        // could carry a single party's signature. The method requires every
        // new version to spend a two-of-two output (issuance or funding), and
        // a chain that breaks that rule is reported rather than read.
        if (current.out.kind === 'document') invalid('directUpdate')
        if (typeof out!.document !== 'object' || out!.document === null || Array.isArray(out!.document)) invalid('documentNotJson')
        documents += 1
        const doc: DocumentStep = { ...step, out: out!, ordinal: documents }
        lastDocument = doc
        if (versionId === spender) matched = doc
        break
      }
      case 'funding':
        // A funding transaction spends a document output. One straight after
        // the issuance is not a state the method defines.
        if (current.out.kind !== 'document') invalid('unexpectedKind')
        break
      case 'revocation':
        // A revocation spends a document output. Reporting an issuance that
        // was revoked directly as "issued without document" would invite the
        // producer to write a document against an output that is spent.
        if (current.out.kind !== 'document') invalid('unexpectedKind')
        revocation = step
        break
      default:
        invalid('unexpectedKind')
    }
    if (revocation != null) break
    current = step
  }

  const created = iso(issuanceTx.block.time)
  const method = (s: Step): MethodMetadata => ({
    transaction_id: s.txid,
    transaction_raw: s.chainTx.tx.toHex(),
    block: {
      hash: s.chainTx.block!.hash,
      blockheight: s.chainTx.block!.height,
      blocktime: s.chainTx.block!.time,
      confirmations: Math.max(1, blockHeight - s.chainTx.block!.height + 1),
    },
  })

  if (versionId != null) {
    if (matched == null) return failure(404, { error: 'notFound', blockHeight })
    const meta: DidDocumentMetadata = { versionId: matched.txid, versionTime: iso(matched.chainTx.block!.time), created }
    if (matched.ordinal > 1) meta.updated = iso(matched.chainTx.block!.time)
    if (revocation != null) meta.deactivated = true
    meta.method = method(matched)
    return ok(matched.out.document as Record<string, unknown>, meta, blockHeight)
  }

  if (lastDocument == null) return failure(404, { error: 'notFound', reason: 'issuedWithoutDocument', blockHeight })

  const meta: DidDocumentMetadata = {
    versionId: lastDocument.txid,
    versionTime: iso(lastDocument.chainTx.block!.time),
    created,
  }
  if (revocation != null) {
    meta.updated = iso(revocation.chainTx.block!.time)
    meta.deactivated = true
    meta.method = method(revocation)
    // The last document travels with the deactivated result so that
    // signatures made while the DID was active can still be checked.
    return {
      status: 410,
      result: {
        didDocument: lastDocument.out.document as Record<string, unknown>,
        didResolutionMetadata: { error: 'deactivated', contentType: CONTENT_TYPE, blockHeight },
        didDocumentMetadata: meta,
      },
    }
  }
  if (lastDocument.ordinal > 1) meta.updated = iso(lastDocument.chainTx.block!.time)
  meta.method = method(lastDocument)
  return ok(lastDocument.out.document as Record<string, unknown>, meta, blockHeight)
}

function ok(didDocument: Record<string, unknown>, didDocumentMetadata: DidDocumentMetadata, blockHeight: number): Resolution {
  const result: DidResolutionResult = {
    didDocument,
    didResolutionMetadata: { contentType: CONTENT_TYPE, blockHeight },
    didDocumentMetadata,
  }
  return { status: 200, result }
}

async function verify(chainTx: ChainTransaction, backend: ChainBackend, invalid: (reason: ResolutionReason) => never): Promise<void> {
  let valid = false
  try {
    valid = await chainTx.tx.verify(backend.chainTracker())
  } catch (e) {
    // A header source that cannot be reached says nothing about the DID.
    // Everything else the SDK throws here is a failed proof.
    if (e instanceof ChainUnavailable) throw e
    valid = false
  }
  if (!valid) invalid('spvFailed')
}
