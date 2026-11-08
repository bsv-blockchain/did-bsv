/**
 * Reading did:bsv outputs, and the signing digest their spends are made over.
 *
 * Every byte here was established by decoding mainnet transactions, which are
 * held in `vectors/` and pinned in `tests/script.test.ts`. The functions are
 * pure: bytes in, facts out. Nothing here touches a network or a key.
 *
 * Extracted from the BSV Association's Digital Product Passport service, which
 * paid for the signing rules below with a mainnet broadcast that was refused.
 */

import { Hash, LockingScript, OP, PublicKey, Transaction, TransactionSignature, Utils } from '@bsv/sdk'

/** The protocol marker, six bytes, no space. */
export const MARKER = 'BSVDID'

/**
 * The kind of a transaction, as the opcode in the third OP_RETURN segment.
 * A document output carries the document JSON there instead of an opcode.
 */
export const KIND_OPCODE = {
  issuance: OP.OP_1,
  funding: OP.OP_2,
  revocation: OP.OP_3,
} as const

export type DidKind = 'issuance' | 'document' | 'funding' | 'revocation'

/** What a did:bsv output says. A revocation names no keys: its output is unspendable. */
export type DidOutput =
  | {
      kind: 'issuance' | 'funding'
      subjectKey: string
      controllerKey: string
      identityCode: string
    }
  | {
      kind: 'document'
      subjectKey: string
      controllerKey: string
      identityCode: string
      /** The parsed document, or the raw text when it is not JSON. */
      document: unknown
      documentText: string
    }
  | {
      kind: 'revocation'
      identityCode: string
    }

interface Segment {
  op: number
  data?: number[]
}

/**
 * The pushes inside an OP_RETURN payload.
 *
 * The SDK's binary parser hands everything after OP_RETURN back as one blob on
 * that chunk, so the pushes are read here with the same minimal-push rules the
 * writer used. An opcode with no payload, which is how the kind is written, is
 * returned as a segment with no data.
 */
function segments(payload: number[]): Segment[] {
  const out: Segment[] = []
  let i = 0
  while (i < payload.length) {
    const op = payload[i]!
    i += 1
    if (op > 0 && op < OP.OP_PUSHDATA1) {
      out.push({ op, data: payload.slice(i, i + op) })
      i += op
    } else if (op === OP.OP_PUSHDATA1) {
      const n = payload[i]!
      i += 1
      out.push({ op, data: payload.slice(i, i + n) })
      i += n
    } else if (op === OP.OP_PUSHDATA2) {
      const n = payload[i]! | (payload[i + 1]! << 8)
      i += 2
      out.push({ op, data: payload.slice(i, i + n) })
      i += n
    } else if (op === OP.OP_PUSHDATA4) {
      const n = (payload[i]! | (payload[i + 1]! << 8) | (payload[i + 2]! << 16) | (payload[i + 3]! << 24)) >>> 0
      i += 4
      out.push({ op, data: payload.slice(i, i + n) })
      i += n
    } else {
      out.push({ op })
    }
  }
  return out
}

/** The OP_RETURN payload segments from the chunk at `index`, whichever way the parser split them. */
function payloadAfter(chunks: LockingScript['chunks'], index: number): Segment[] {
  const head = chunks[index]
  if (head?.op !== OP.OP_RETURN) return []
  if (head.data != null && head.data.length > 0) return segments(head.data)
  return chunks.slice(index + 1).map((c) => (c.data != null && c.data.length > 0 ? { op: c.op, data: c.data } : { op: c.op }))
}

function markedPayload(chunks: LockingScript['chunks'], index: number): { identityCode: string; third: Segment | undefined } | null {
  const parts = payloadAfter(chunks, index)
  if (parts.length < 2) return null
  if (parts[0]?.data == null || Utils.toUTF8(parts[0].data) !== MARKER) return null
  if (parts[1]?.data == null) return null
  return { identityCode: Utils.toUTF8(parts[1].data), third: parts[2] }
}

/**
 * Read a did:bsv output, or null when the script is somebody else's.
 *
 * Issuance, funding and document outputs are `<m> <subject> <controller> OP_2
 * OP_CHECKMULTISIG OP_RETURN BSVDID <identityCode> <kind or document>`, with
 * `m` of 2 on issuance and funding and 1 on a document. A revocation output is
 * `OP_FALSE OP_RETURN BSVDID <identityCode> OP_3`. Tolerant of the threshold,
 * because both are valid to read; intolerant of anything else.
 */
export function readDidOutput(script: LockingScript): DidOutput | null {
  const c = script.chunks
  if (c.length >= 2 && c[0]?.op === OP.OP_0 && c[1]?.op === OP.OP_RETURN) {
    const payload = markedPayload(c, 1)
    if (payload == null) return null
    if (payload.third?.op !== KIND_OPCODE.revocation || payload.third.data != null) return null
    return { kind: 'revocation', identityCode: payload.identityCode }
  }

  if (c.length < 6) return null
  if (c[0]?.op !== OP.OP_1 && c[0]?.op !== OP.OP_2) return null
  if (c[3]?.op !== OP.OP_2 || c[4]?.op !== OP.OP_CHECKMULTISIG) return null
  const subject = c[1]?.data
  const controller = c[2]?.data
  if (subject?.length !== 33 || controller?.length !== 33) return null

  const payload = markedPayload(c, 5)
  if (payload == null) return null
  const keys = { subjectKey: Utils.toHex(subject), controllerKey: Utils.toHex(controller), identityCode: payload.identityCode }
  const third = payload.third
  if (third == null) return null
  if (third.data != null && third.data.length > 0) {
    // A document output. Returned unparsed when it is not JSON rather than
    // refused: the method fixes no schema, so a document we cannot read is
    // still an output we can identify.
    const documentText = Utils.toUTF8(third.data)
    let document: unknown = documentText
    try {
      document = JSON.parse(documentText)
    } catch {
      /* left as text */
    }
    return { kind: 'document', ...keys, document, documentText }
  }
  if (third.op === KIND_OPCODE.issuance) return { kind: 'issuance', ...keys }
  if (third.op === KIND_OPCODE.funding) return { kind: 'funding', ...keys }
  return null
}

const METHOD_SPECIFIC_ID = /^[0-9a-f]{64}$/

/**
 * The DID an issuance transaction names: `did:bsv:` and its 64-hex txid in
 * lowercase. The document transaction's id is the version, not the DID.
 */
export function didFromTxid(txid: string): string {
  if (!METHOD_SPECIFIC_ID.test(txid)) {
    throw new Error('a did:bsv identifier is the lowercase 64-character hex id of the issuance transaction')
  }
  return `did:bsv:${txid}`
}

export type ParsedDid = { txid: string; query: Record<string, string> } | { error: 'invalidDid' | 'methodNotSupported' }

/**
 * Parse a DID or DID URL. The fragment is dropped, the query is kept for the
 * resolver, and a path is refused because the method defines none.
 */
export function parseDid(didUrl: string): ParsedDid {
  const noFragment = didUrl.split('#', 1)[0]!
  const [beforeQuery, ...queryParts] = noFragment.split('?')
  const match = /^did:([a-z0-9]+):(.*)$/.exec(beforeQuery!)
  if (match == null) return { error: 'invalidDid' }
  const [, method, rest] = match
  if (method !== 'bsv') return { error: 'methodNotSupported' }
  if (!METHOD_SPECIFIC_ID.test(rest!)) return { error: 'invalidDid' }
  const query: Record<string, string> = {}
  for (const [k, v] of new URLSearchParams(queryParts.join('?'))) query[k] = v
  return { txid: rest!, query }
}

/** A secp256k1 public key as the JWK the documents carry: unpadded base64url of x and y. */
export function jwkFor(key: PublicKey | string): { kty: 'EC'; crv: 'secp256k1'; x: string; y: string } {
  const parsed = typeof key === 'string' ? PublicKey.fromString(key) : key
  const point = parsed.encode(false) as number[]
  if (point.length !== 65 || point[0] !== 0x04) throw new Error('expected an uncompressed secp256k1 point')
  const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64url')
  return { kty: 'EC', crv: 'secp256k1', x: b64(point.slice(1, 33)), y: b64(point.slice(33, 65)) }
}

/** The compressed key a document's JWK names, `jwkFor` inverted. */
export function keyFromJwk(jwk: { x: string; y: string }): string {
  const y = Buffer.from(jwk.y, 'base64url')
  const x = Buffer.from(jwk.x, 'base64url')
  return Utils.toHex([y[y.length - 1]! % 2 === 0 ? 0x02 : 0x03, ...x])
}

export const SPEND_SCOPE = TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_FORKID

/**
 * The digest a did:bsv output's spend is signed over.
 *
 * Two rules, both verified against mainnet signatures and both easy to get
 * wrong: the scriptCode is the entire locked
 * script, OP_RETURN and payload included; and the value returned is a single
 * SHA-256 of the BIP143 preimage, because the SDK's `PrivateKey.sign` and
 * `PublicKey.verify` apply the second hash themselves.
 */
export function spendDigest(args: { tx: Transaction; inputIndex: number; lockedScript: LockingScript; lockedSatoshis: number }): number[] {
  const { tx, inputIndex } = args
  const input = tx.inputs[inputIndex]
  if (input == null) throw new Error(`no input at ${inputIndex} to sign`)
  const sourceTXID = input.sourceTXID ?? input.sourceTransaction?.id('hex')
  if (sourceTXID == null) throw new Error('the input names no source transaction')

  const preimage = TransactionSignature.formatBip143({
    sourceTXID,
    sourceOutputIndex: input.sourceOutputIndex,
    sourceSatoshis: args.lockedSatoshis,
    transactionVersion: tx.version,
    otherInputs: tx.inputs.filter((_, i) => i !== inputIndex),
    inputIndex,
    outputs: tx.outputs,
    inputSequence: input.sequence ?? 0xffffffff,
    subscript: args.lockedScript,
    lockTime: tx.lockTime,
    scope: SPEND_SCOPE,
  })
  const bytes = typeof preimage === 'string' ? Utils.toArray(preimage, 'hex') : preimage
  return Hash.sha256(bytes)
}
