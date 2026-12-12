import { PublicKey } from '@bsv/sdk'
import { authorisedFunding, sameKeys } from './authority.js'
import { validateDocument } from './document.js'
import { ChainUnavailable, type BlockRef, type ChainBackend, type ChainTransaction } from './chain.js'
import { didFromTxid, parseDid, readDidOutput, verifyDidSpend, type DidOutput } from './script.js'
import type { DidDocumentMetadata, DidResolutionMetadata, DidResolutionResult, MethodMetadata, Resolution, ResolutionReason } from './types.js'

export interface ResolveOptions {
  /** Select the document transaction with this txid instead of the current one. */
  versionId?: string
  /** Deadline for the complete walk, in milliseconds. Defaults to 30 seconds. */
  timeoutMs?: number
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
  const timeout = options.timeoutMs ?? 30_000
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new RangeError('Invalid resolution timeout')
  const controller = new AbortController()
  let timer: NodeJS.Timeout
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new ChainUnavailable('Resolution timed out'))
    }, timeout)
  })
  try {
    const source = backend.forRequest?.(controller.signal) ?? backend
    return await Promise.race([walk(didUrl, source, options, controller.signal), deadline])
  } catch (e) {
    if (e instanceof Stop) return e.resolution
    if (e instanceof ChainUnavailable) return failure(503, { error: 'serviceUnavailable' })
    throw e
  } finally {
    clearTimeout(timer!)
  }
}

async function walk(didUrl: string, backend: ChainBackend, options: ResolveOptions, signal: AbortSignal): Promise<Resolution> {
  const parsed = parseDid(didUrl)
  if ('error' in parsed) return failure(parsed.error === 'invalidDid' ? 400 : 501, { error: parsed.error })
  const versionId = options.versionId ?? parsed.query.versionId
  if (parsed.query.versionTime !== undefined ||
    (parsed.query.versionId != null && parsed.query.versionId !== versionId) ||
    (versionId != null && !/^[0-9a-f]{64}$/.test(versionId))) return failure(400, { error: 'invalidDid' })

  const did = didFromTxid(parsed.txid)
  const blockHeight = await backend.currentHeight()
  if (!Number.isSafeInteger(blockHeight) || blockHeight < 0) throw new ChainUnavailable('Invalid chain height')
  const invalid = (reason: ResolutionReason): never => {
    throw new Stop(failure(502, { error: 'invalidDidData', reason, blockHeight }))
  }

  const issuanceTx = await backend.getTransaction(parsed.txid)
  if (issuanceTx === undefined) throw new ChainUnavailable('Missing transaction status')
  if (issuanceTx === null) return failure(404, { error: 'notFound', blockHeight })
  checkEvidence(issuanceTx, parsed.txid, blockHeight)
  if (issuanceTx.block == null) return failure(404, { error: 'notFound', reason: 'unconfirmed', blockHeight })
  await verify(issuanceTx, backend, invalid)
  const issuanceScript = issuanceTx.tx.outputs[0]?.lockingScript
  const issuanceOut = issuanceScript == null ? null : readDidOutput(issuanceScript)
  if (issuanceOut == null || issuanceOut.kind !== 'issuance') invalid('notIssuance')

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
    signal.throwIfAborted()
    const spender = await backend.getSpend(current.txid, 0)
    if (spender === null) break
    if (typeof spender !== 'string' || !/^[0-9a-f]{64}$/.test(spender)) throw new ChainUnavailable('Invalid spend reference')
    if (visited.has(spender)) invalid('chainCycle')
    if (visited.size >= MAX_CHAIN_LENGTH) invalid('chainTooLong')
    visited.add(spender)
    const next = await backend.getTransaction(spender)
    if (next == null) throw new ChainUnavailable('Missing spending transaction')
    checkEvidence(next, spender, blockHeight, current.chainTx.block!)
    const inputs = next.tx.inputs
    const matches = inputs.flatMap((input, i) => {
      const source = input.sourceTXID ?? input.sourceTransaction?.id('hex')
      return source === current.txid && input.sourceOutputIndex === 0 ? [i] : []
    })
    if (matches.length !== 1) throw new ChainUnavailable('Inconsistent spend reference')
    if (next.block == null) break
    await verify(next, backend, invalid)
    const output = next.tx.outputs[0]
    const out = output && readDidOutput(output.lockingScript)
    if (out == null) return invalid('notDidTransaction')
    const step: Step = { txid: spender, chainTx: next, out }

    const inputIndex = matches[0]!
    const locked = current.chainTx.tx.outputs[0]!
    if (out.kind !== 'funding' && inputIndex !== 0) invalid('invalidSpend')
    const signers = verifyDidSpend({ tx: next.tx, inputIndex, lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis! })
    if (!signers) return invalid('invalidSpend')
    switch (out.kind) {
      case 'document': {
        if (current.out.kind === 'document') invalid('directUpdate')
        if (current.out.kind !== 'issuance' && current.out.kind !== 'funding') return invalid('unexpectedKind')
        // Rotation normally occurs on publication, signed by both outgoing
        // keys. A handover at funding has already selected the incoming pair.
        if ((current.out.kind === 'issuance' || (lastDocument && !sameKeys(current.out, lastDocument.out))) &&
            !sameKeys(current.out, out)) invalid('invalidKeyChange')
        if (typeof out.document !== 'object' || out.document === null || Array.isArray(out.document)) invalid('documentNotJson')
        if (!validateDocument(out.document, did, PublicKey.fromString(out.subjectKey))) invalid('invalidDocument')
        const doc: DocumentStep = { ...step, out, ordinal: ++documents }
        lastDocument = doc
        if (versionId === spender) matched = doc
        break
      }
      case 'funding': {
        if (current.out.kind !== 'document') return invalid('unexpectedKind')
        if (inputs.length < 2) invalid('invalidSpend')
        if (!authorisedFunding(current.out, out, signers[0]!)) invalid('invalidKeyChange')
        break
      }
      case 'revocation':
        if (current.out.kind !== 'document') invalid('unexpectedKind')
        if (output!.satoshis !== 0) invalid('invalidSpend')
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
      confirmations: blockHeight - s.chainTx.block!.height + 1,
    },
  })

  if (versionId != null) {
    if (matched == null) return failure(404, { error: 'notFound', blockHeight })
    const meta: DidDocumentMetadata = { versionId: matched.txid, versionTime: iso(matched.chainTx.block!.time), created }
    if (matched.ordinal > 1) meta.updated = iso(matched.chainTx.block!.time)
    if (revocation != null) meta.deactivated = true
    if (current.out.kind === 'funding') meta.pendingUpdate = true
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
  if (current.out.kind === 'funding') meta.pendingUpdate = true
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

function checkEvidence({ tx, block }: ChainTransaction, txid: string, tip: number, previous?: BlockRef): void {
  if (tx.id('hex') !== txid) throw new ChainUnavailable('Transaction ID mismatch')
  const proof = tx.merklePath
  if (block === undefined) throw new ChainUnavailable('Missing confirmation status')
  if (block === null) {
    if (proof) throw new ChainUnavailable('Unconfirmed transaction has a proof')
    return
  }
  if (!Number.isSafeInteger(block.height) || block.height < (previous?.height ?? 0) || block.height > tip ||
      (block.height === previous?.height && (block.hash !== previous.hash || block.time !== previous.time)) ||
      !/^[0-9a-f]{64}$/.test(block.hash) || !Number.isInteger(block.time) || block.time < 0 || block.time > 0xffffffff ||
      proof?.blockHeight !== block.height || !proof.path[0]?.some(leaf => leaf.hash === txid)) {
    throw new ChainUnavailable('Inconsistent or missing block evidence')
  }
}

async function verify(chainTx: ChainTransaction, backend: ChainBackend, invalid: (reason: ResolutionReason) => never): Promise<void> {
  const tracker = backend.chainTracker()
  // The SDK calls the tracker during proof verification. Preserve errors
  // from that boundary so a service fault cannot invalidate a DID.
  let trackerFailed = false
  const track = async <T>(lookup: () => Promise<T>) => {
    try {
      return await lookup()
    } catch (error) {
      trackerFailed = true
      throw error
    }
  }
  let valid = false
  try {
    valid = await chainTx.tx.merklePath!.verify(chainTx.tx.id('hex'), {
      currentHeight: () => track(() => tracker.currentHeight()),
      isValidRootForHeight: (root, height) => track(() => tracker.isValidRootForHeight(root, height)),
    })
  } catch (e) {
    if (trackerFailed || e instanceof ChainUnavailable) throw e
  }
  if (!valid) invalid('spvFailed')
}
