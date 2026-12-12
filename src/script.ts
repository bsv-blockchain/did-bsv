/**
 * Reading did:bsv outputs, and the signing digest their spends are made over.
 *
 * Every byte here is pinned by the reference transactions in `vectors/` and
 * checked in `tests/script.test.ts`. The functions are pure: bytes in, facts
 * out. Nothing here touches a network or a private key.
 */

import { Hash, LockingScript, OP, PublicKey, Signature, Transaction, TransactionSignature, Utils, type ScriptChunk } from '@bsv/sdk'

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

/** Check the encoding as well as the bytes. The SDK can return a short push with invalidLength set. */
function minimalPush(chunk: ScriptChunk): boolean {
  if (chunk.invalidLength) return false
  if (chunk.data == null) return chunk.op === OP.OP_0 || chunk.op === OP.OP_1NEGATE || (chunk.op >= OP.OP_1 && chunk.op <= OP.OP_16)
  const n = chunk.data.length
  if (n < OP.OP_PUSHDATA1) return chunk.op === n
  if (n <= 0xff) return chunk.op === OP.OP_PUSHDATA1
  return chunk.op === (n <= 0xffff ? OP.OP_PUSHDATA2 : OP.OP_PUSHDATA4)
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function readText(chunk: ScriptChunk): string | null {
  if (!chunk.data?.length) return null
  try {
    return utf8.decode(Uint8Array.from(chunk.data))
  } catch {
    return null
  }
}

/**
 * An SDK script built from chunks has separate pushes. A deserialised script
 * holds the remaining bytes on OP_RETURN, so parse those bytes as pushes too.
 */
function markedPayload(chunks: ScriptChunk[], index: number) {
  const head = chunks[index]
  if (head?.op !== OP.OP_RETURN) return null
  if (head.data != null && chunks.length !== index + 1) return null
  const parts = head.data == null ? chunks.slice(index + 1) : LockingScript.fromBinary(head.data).chunks
  const [marker, identity, third] = parts
  if (!marker || !identity || !third || !parts.every(minimalPush)) return null
  if (readText(marker) !== MARKER) return null
  const identityCode = readText(identity)
  if (identityCode == null) return null
  if (third.op !== KIND_OPCODE.issuance && parts.length !== 3) return null
  return { identityCode, third }
}

/** Check the encoding round trip because the SDK reduces x modulo the field prime. */
export function isCompressedKey(hex: string): boolean {
  if (!/^0[23][0-9a-f]{64}$/.test(hex)) return false
  try {
    return PublicKey.fromString(hex).toString() === hex
  } catch {
    return false
  }
}

function readKey(chunk: ScriptChunk | undefined): string | null {
  if (chunk?.data?.length !== 33 || !minimalPush(chunk)) return null
  const key = Utils.toHex(chunk.data)
  return isCompressedKey(key) ? key : null
}

/** Parse the four section 3 script forms, retaining non-JSON text for a precise resolution error. */
export function readDidOutput(script: LockingScript): DidOutput | null {
  const c = script.chunks
  if (c[0]?.op === OP.OP_0) {
    const payload = markedPayload(c, 1)
    if (payload?.third.op !== KIND_OPCODE.revocation) return null
    return { kind: 'revocation', identityCode: payload.identityCode }
  }

  if (c[0]?.op !== OP.OP_1 && c[0]?.op !== OP.OP_2) return null
  if (c[3]?.op !== OP.OP_2 || c[4]?.op !== OP.OP_CHECKMULTISIG) return null
  const payload = markedPayload(c, 5)
  if (payload == null) return null
  const subjectKey = readKey(c[1])
  const controllerKey = readKey(c[2])
  if (subjectKey == null || controllerKey == null) return null
  const keys = { subjectKey, controllerKey, identityCode: payload.identityCode }
  const { third } = payload
  if (c[0].op === OP.OP_2) {
    if (third.op === KIND_OPCODE.issuance) return { kind: 'issuance', ...keys }
    if (third.op === KIND_OPCODE.funding) return { kind: 'funding', ...keys }
    return null
  }
  const documentText = readText(third)
  if (documentText == null) return null
  let document: unknown
  try {
    document = JSON.parse(documentText)
  } catch {
    document = documentText
  }
  return { kind: 'document', ...keys, document, documentText }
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
  const query = new URLSearchParams(queryParts.join('?'))
  if (query.getAll('versionId').length > 1) return { error: 'invalidDid' }
  return { txid: rest!, query: Object.fromEntries(query) }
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
export function keyFromJwk(jwk: { x: string; y: string; kty?: string; crv?: string }): string {
  if (('kty' in jwk && jwk.kty !== 'EC') || ('crv' in jwk && jwk.crv !== 'secp256k1')) throw new Error('expected an EC secp256k1 key')
  const coordinate = (s: string) => {
    if (typeof s !== 'string' || s.length !== 43) throw new Error('expected a 32-byte JWK coordinate')
    const bytes = Buffer.from(s, 'base64url')
    if (bytes.length !== 32 || bytes.toString('base64url') !== s) throw new Error('expected unpadded base64url')
    return bytes
  }
  const point = [0x04, ...coordinate(jwk.x), ...coordinate(jwk.y)]
  const key = PublicKey.fromDER(point)
  if (key.encode(false, 'hex') !== Utils.toHex(point)) throw new Error('expected a canonical secp256k1 point')
  return key.toString()
}

export const SPEND_SCOPE = TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_FORKID

interface Spend {
  tx: Transaction
  inputIndex: number
  lockedScript: LockingScript
  lockedSatoshis: number
}

/**
 * The digest a did:bsv output's spend is signed over.
 *
 * Two rules, both verified against mainnet signatures and both easy to get
 * wrong: the scriptCode is the entire locked
 * script, OP_RETURN and payload included; and the value returned is a single
 * SHA-256 of the BIP143 preimage, because the SDK's `PrivateKey.sign` and
 * `PublicKey.verify` apply the second hash themselves.
 */
export function spendDigest(args: Spend): number[] {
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

/**
 * Verify the method signatures and return the signing keys in script order.
 * The caller establishes that the supplied output is the input's outpoint.
 * This checks section 3.5 independently of the transaction's inclusion proof.
 */
export function verifyDidSpend(args: Spend): string[] | null {
  const chunks = args.tx.inputs[args.inputIndex]?.unlockingScript?.chunks
  if (chunks?.[0]?.op !== OP.OP_0 || !minimalPush(chunks[0])) return null
  if (!Number.isSafeInteger(args.lockedSatoshis) || args.lockedSatoshis < 0) return null
  const locked = readDidOutput(args.lockedScript)
  if (locked == null || locked.kind === 'revocation') return null
  const single = locked.kind === 'document'
  if (chunks.length !== (single ? 2 : 3)) return null
  const keys = [locked.subjectKey, locked.controllerKey]
  try {
    const digest = spendDigest(args)
    const signers: string[] = []
    for (const [i, chunk] of chunks.slice(1).entries()) {
      const bytes = chunk.data
      if (!bytes || bytes.length > 73 || bytes.at(-1) !== SPEND_SCOPE || !minimalPush(chunk)) return null
      const der = bytes.slice(0, -1)
      const signature = Signature.fromDER(der)
      if (signature.toDER('hex') !== Utils.toHex(der)) return null
      const candidates = single ? keys : [keys[i]!]
      const signer = candidates.find((key) => PublicKey.fromString(key).verify(digest, signature))
      if (signer == null) return null
      signers.push(signer)
    }
    return signers
  } catch {
    // No valid digest or DER signature could be read.
    return null
  }
}
