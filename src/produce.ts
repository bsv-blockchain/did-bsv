import { LockingScript, OP, P2PKH, PrivateKey, PublicKey, Transaction, TransactionSignature, UnlockingScript, Utils, type ScriptChunk } from '@bsv/sdk'
import { authorisedFunding, sameKeys } from './authority.js'
import { DID_CONTEXT, JWS_CONTEXT, hasPrivateKey, validateDocument } from './document.js'
import { KIND_OPCODE, MARKER, SPEND_SCOPE, didFromTxid, isCompressedKey, jwkFor, readDidOutput, spendDigest, verifyDidSpend } from './script.js'

/**
 * Producer functions for sections 3 and 5. The build helpers sign locally.
 * The prepare, sign and finalise helpers let the two keyholders work separately.
 * None of these functions accesses a network.
 *
 * Fees are paid from a separate P2PKH output the caller controls, so a DID
 * output never has to carry more than a nominal value, and the change comes
 * back as the fee source for the next transaction.
 */

/** Both keys of a DID output, compressed secp256k1 points in hex. */
export interface DidKeys {
  subjectKey: string
  controllerKey: string
}

/** A P2PKH output the caller can spend, used to pay fees. */
export interface Utxo {
  tx: Transaction
  vout: number
  key: PrivateKey
}

export interface Built {
  tx: Transaction
  /** The change output as the fee source for the next transaction, when there is one. */
  change: Utxo | null
}

/** Nominal value carried by issuance, document and funding outputs. */
export const DID_OUTPUT_VALUE = 300
/** Satoshis per byte. Generous for BSV, and the amounts involved are tiny. */
export const DEFAULT_FEE_RATE = 1

const push = (bytes: number[]): ScriptChunk => {
  if (bytes.length <= 75) return { op: bytes.length, data: bytes }
  if (bytes.length <= 0xff) return { op: OP.OP_PUSHDATA1, data: bytes }
  if (bytes.length <= 0xffff) return { op: OP.OP_PUSHDATA2, data: bytes }
  return { op: OP.OP_PUSHDATA4, data: bytes }
}
const pushText = (text: string): ScriptChunk => push(Utils.toArray(text, 'utf8'))
const pushIdentity = (code: string): ScriptChunk => {
  if (!code || Buffer.from(code, 'utf8').toString('utf8') !== code) throw new Error('expected a non-empty UTF-8 identity code')
  return pushText(code)
}
const pushKey = (hex: string): ScriptChunk => {
  if (!isCompressedKey(hex)) throw new Error('expected a compressed secp256k1 public key')
  return push(Utils.toArray(hex, 'hex'))
}

function multisig(threshold: 1 | 2, keys: DidKeys, identityCode: string, third: ScriptChunk): LockingScript {
  return new LockingScript([
    { op: threshold === 1 ? OP.OP_1 : OP.OP_2 },
    pushKey(keys.subjectKey),
    pushKey(keys.controllerKey),
    { op: OP.OP_2 },
    { op: OP.OP_CHECKMULTISIG },
    { op: OP.OP_RETURN },
    pushText(MARKER),
    pushIdentity(identityCode),
    third,
  ])
}

/** Section 3.1. */
export function issuanceLockingScript(keys: DidKeys, identityCode: string): LockingScript {
  return multisig(2, keys, identityCode, { op: KIND_OPCODE.issuance })
}

/** Section 3.3. */
export function fundingLockingScript(keys: DidKeys, identityCode: string): LockingScript {
  return multisig(2, keys, identityCode, { op: KIND_OPCODE.funding })
}

function serialiseDocument(document: Record<string, unknown>) {
  // Check SDK keys before serialisation and inspect the bytes produced by any custom toJSON.
  if (hasPrivateKey(document)) throw new Error('private key material in document')
  const text = JSON.stringify(document)
  const value = JSON.parse(text) as Record<string, unknown>
  if (hasPrivateKey(value)) throw new Error('private key material in document')
  return { text, value }
}

/** Section 3.2. The document is serialised without whitespace. */
export function documentLockingScript(keys: DidKeys, identityCode: string, document: Record<string, unknown>): LockingScript {
  const { text } = serialiseDocument(document)
  return multisig(1, keys, identityCode, pushText(text))
}

/** Section 3.4. */
export function revocationLockingScript(identityCode: string): LockingScript {
  return new LockingScript([{ op: OP.OP_0 }, { op: OP.OP_RETURN }, pushText(MARKER), pushIdentity(identityCode), { op: KIND_OPCODE.revocation }])
}

/**
 * A DID document in the section 4 profile: the subject key as the one
 * verification method, used for authentication, and the controller named
 * when it is another party.
 */
export function didDocument(args: { did: string; subjectKey: string; controllerDid?: string; extra?: Record<string, unknown> }): Record<string, unknown> {
  if (!isCompressedKey(args.subjectKey)) throw new Error('expected a compressed subject public key')
  const keyId = `${args.did}#subject-key`
  for (const name of ['@context', 'id', 'controller', 'verificationMethod', 'authentication', 'toJSON']) {
    if (args.extra != null && Object.hasOwn(args.extra, name)) throw new Error('extra cannot replace document fields')
  }
  const { value: document } = serialiseDocument({
    '@context': [DID_CONTEXT, JWS_CONTEXT],
    id: args.did,
    ...(args.controllerDid == null ? {} : { controller: args.controllerDid }),
    verificationMethod: [{ id: keyId, type: 'JsonWebKey2020', controller: args.did, publicKeyJwk: jwkFor(args.subjectKey) }],
    authentication: [keyId],
    ...(args.extra ?? {}),
  })
  if (!validateDocument(document, args.did, PublicKey.fromString(args.subjectKey))) throw new Error('invalid DID document')
  return document
}

/**
 * Section 3.5. Signs input `inputIndex`, which spends a DID output, with the
 * given keys in the order the output names them: the subject's signature
 * first, then the controller's. One signer suffices for a one-of-two output.
 */
export function signDidSpend(args: { tx: Transaction; inputIndex: number; lockedScript: LockingScript; lockedSatoshis: number; signers: PrivateKey[] }): UnlockingScript {
  const digest = spendDigest({ tx: args.tx, inputIndex: args.inputIndex, lockedScript: args.lockedScript, lockedSatoshis: args.lockedSatoshis })
  const sigs = args.signers.map((k) => [...(k.sign(digest).toDER() as number[]), SPEND_SCOPE])
  return new UnlockingScript([{ op: OP.OP_0 }, ...sigs.map((s) => push(s))])
}

interface Plan {
  /** Inputs in order: the DID output being spent (when any), then the fee source. */
  didInput: { tx: Transaction; signer?: PrivateKey } | null
  fee: Utxo | null
  output: { lockingScript: LockingScript; satoshis: number }
  feeRate: number
}

const P2PKH_UNLOCK_SIZE = 1 + 73 + 1 + 33

/** Builds, funds and signs one DID transaction from a plan. */
async function assemble(plan: Plan): Promise<Built> {
  if (!Number.isFinite(plan.feeRate) || plan.feeRate < 0) throw new RangeError('expected a finite non-negative fee rate')
  const tx = new Transaction()
  let inputValue = 0

  if (plan.didInput != null) {
    const prev = plan.didInput.tx
    const prevOut = prev.outputs[0]
    if (prevOut?.satoshis == null) throw new Error('the previous transaction has no output 0')
    tx.addInput({
      sourceTXID: prev.id('hex'),
      sourceTransaction: prev,
      sourceOutputIndex: 0,
      // Placeholder of the final size, so the fee estimate is right.
      unlockingScript: new UnlockingScript([{ op: OP.OP_0 }, ...Array.from({ length: plan.didInput.signer == null ? 2 : 1 }, () => push(new Array<number>(72).fill(0)))]),
      sequence: 0xffffffff,
    })
    inputValue += prevOut.satoshis
  }

  if (plan.fee != null) {
    const feeOut = plan.fee.tx.outputs[plan.fee.vout]
    if (feeOut?.satoshis == null) throw new Error(`the fee source has no output ${plan.fee.vout}`)
    const expected = new P2PKH().lock(plan.fee.key.toPublicKey().toHash() as number[])
    if (feeOut.lockingScript.toHex() !== expected.toHex()) throw new Error('fee key does not control the supplied P2PKH output')
    tx.addInput({
      sourceTXID: plan.fee.tx.id('hex'),
      sourceTransaction: plan.fee.tx,
      sourceOutputIndex: plan.fee.vout,
      unlockingScript: new UnlockingScript([push(new Array<number>(P2PKH_UNLOCK_SIZE - 2).fill(0))]),
      sequence: 0xffffffff,
    })
    inputValue += feeOut.satoshis
  }

  tx.addOutput({ lockingScript: plan.output.lockingScript, satoshis: plan.output.satoshis })

  // Size with a change output present, then decide whether to keep it.
  let change: Utxo | null = null
  if (plan.fee != null) {
    const changeScript = new P2PKH().lock(plan.fee.key.toPublicKey().toHash() as number[])
    tx.addOutput({ lockingScript: changeScript, satoshis: 0 })
    const fee = Math.ceil(tx.toBinary().length * plan.feeRate)
    const remainder = inputValue - plan.output.satoshis - fee
    if (remainder > 0) {
      tx.outputs[1]!.satoshis = remainder
      change = { tx, vout: 1, key: plan.fee.key }
    } else {
      tx.outputs.pop()
      if (inputValue - plan.output.satoshis < Math.ceil(tx.toBinary().length * plan.feeRate)) throw new Error('the fee source does not cover the fee')
    }
  } else {
    const fee = Math.ceil(tx.toBinary().length * plan.feeRate)
    if (inputValue - plan.output.satoshis < fee) throw new Error(`the spent output (${inputValue} sat) does not cover the fee (${fee} sat)`)
  }

  // Sign. The fee input through the SDK's P2PKH template; the DID input by
  // the method's own rules, after the outputs are final.
  if (plan.fee != null) {
    const i = plan.didInput == null ? 0 : 1
    tx.inputs[i]!.unlockingScriptTemplate = new P2PKH().unlock(plan.fee.key)
    tx.inputs[i]!.unlockingScript = undefined
    await tx.sign()
  }
  if (plan.didInput != null) {
    const prevOut = plan.didInput.tx.outputs[0]!
    const signer = plan.didInput.signer
    if (signer == null) {
      // Leave the DID input blank for two independent document signatures.
      tx.inputs[0]!.unlockingScript = new UnlockingScript([])
    } else {
      const prev = readPrevious(plan.didInput.tx)
      requireSigner(prev, signer)
      tx.inputs[0]!.unlockingScript = signDidSpend({ tx, inputIndex: 0, lockedScript: prevOut.lockingScript, lockedSatoshis: prevOut.satoshis!, signers: [signer] })
    }
  }
  return { tx, change }
}

/** Section 5.1, first transaction. The txid of the result is the DID. */
export async function buildIssuance(args: { keys: DidKeys; identityCode: string; fee: Utxo; value?: number; feeRate?: number }): Promise<Built> {
  return assemble({
    didInput: null,
    fee: args.fee,
    output: { lockingScript: issuanceLockingScript(args.keys, args.identityCode), satoshis: args.value ?? DID_OUTPUT_VALUE },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

export interface DocumentPlan {
  previous: Transaction
  document: Record<string, unknown>
  /** Supply the original DID when the funding transaction has no attached parent. */
  did?: string
  keys?: DidKeys
  identityCode?: string
  fee: Utxo
  value?: number
  feeRate?: number
}

function requireSigner(keys: DidKeys, signer: PrivateKey): void {
  const key = signer.toPublicKey().toString()
  if (key !== keys.subjectKey && key !== keys.controllerKey) throw new Error('unexpected DID signer')
}

/** Check the funding spend when the caller has retained the source document. */
function fundingDid(tx: Transaction, funding: DidKeys, output: DidKeys): string | undefined {
  if (tx.inputs.length < 2) throw new Error('funding requires a fee input')
  // The DID input can follow the fee input.
  for (const [inputIndex, input] of tx.inputs.entries()) {
    const parent = input.sourceTransaction
    if (parent == null || input.sourceOutputIndex !== 0) continue
    if (input.sourceTXID != null && input.sourceTXID !== parent.id('hex')) throw new Error('funding parent ID mismatch')
    const locked = parent.outputs[0]
    const source = locked == null ? null : readDidOutput(locked.lockingScript)
    if (source?.kind !== 'document' || locked?.satoshis == null) continue
    const signers = verifyDidSpend({ tx, inputIndex, lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis })
    if (!signers || !authorisedFunding(source, funding, signers[0]!)) {
      throw new Error('invalid funding signer or key change')
    }
    if (!sameKeys(source, funding) && !sameKeys(funding, output)) throw new Error('a handover must retain both funding keys')
    const did = (source.document as Record<string, unknown> | null)?.id
    if (typeof did !== 'string') throw new Error('missing parent document ID')
    return did
  }
  // A detached funding output alone cannot establish whether its keys
  // already changed during a handover. Never sign a second rotation blindly.
  if (!sameKeys(funding, output)) throw new Error('attach the funding parent document before rotating keys')
}

function checkDocument(previous: Transaction, script: LockingScript, did?: string) {
  const prev = readPrevious(previous)
  if (prev.kind !== 'issuance' && prev.kind !== 'funding') throw new Error(`a document may only spend an issuance or funding output, not ${prev.kind}`)
  const output = readDidOutput(script)
  if (output?.kind !== 'document') throw new Error('expected a document output')
  // Remote proposals may have been assembled without our producer checks.
  if (hasPrivateKey(output.document)) throw new Error('private key material in document')
  if (prev.kind === 'issuance' && !sameKeys(output, prev)) throw new Error('initial document must preserve the issuance keys')
  const expectedDid = prev.kind === 'issuance' ? didFromTxid(previous.id('hex')) : fundingDid(previous, prev, output) ?? did
  if (expectedDid == null || (did != null && did !== expectedDid) ||
      !validateDocument(output.document, expectedDid, PublicKey.fromString(output.subjectKey))) throw new Error('invalid DID document or missing original DID')
  return prev
}

/** Set the amounts, sign the fee input and leave the two-of-two DID input blank. */
export async function prepareDocument(args: DocumentPlan): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind === 'document') throw new Error('a document may only spend an issuance or funding output')
  const lockingScript = documentLockingScript(args.keys ?? prev, args.identityCode ?? prev.identityCode, args.document)
  checkDocument(args.previous, lockingScript, args.did)
  return assemble({
    didInput: { tx: args.previous },
    fee: args.fee,
    output: { lockingScript, satoshis: args.value ?? DID_OUTPUT_VALUE },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

interface DocumentSpend {
  tx: Transaction
  previous: Transaction
  did?: string
}

function documentSpend({ tx, previous, did }: DocumentSpend) {
  const input = tx.inputs[0]
  const locked = previous.outputs[0]
  if (input?.sourceTXID !== previous.id('hex') || input.sourceOutputIndex !== 0 || locked?.satoshis == null || tx.outputs[0] == null) {
    throw new Error('document must spend output 0 of the supplied transaction')
  }
  const keys = checkDocument(previous, tx.outputs[0].lockingScript, did)
  return { keys, tx, inputIndex: 0, lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis }
}

/** Sign a reviewed proposal locally. Only the hex signature needs to leave the signer. */
export function signDocument(args: DocumentSpend & { signer: PrivateKey }): string {
  const spend = documentSpend(args)
  requireSigner(spend.keys, args.signer)
  const signature = args.signer.sign(spendDigest(spend)).toDER() as number[]
  return Utils.toHex([...signature, SPEND_SCOPE])
}

/** Verify subject and controller signatures before completing the proposal in place. */
export function finaliseDocument(args: DocumentSpend & { signatures: [string, string] }): Transaction {
  const tx = Transaction.fromHex(args.tx.toHex())
  const spend = documentSpend({ ...args, tx })
  const chunks = args.signatures.map(signature => {
    if (!/^(?:[a-f0-9]{2}){9,73}$/.test(signature)) throw new Error('invalid signature encoding')
    return push(Utils.toArray(signature, 'hex'))
  })
  tx.inputs[0]!.unlockingScript = new UnlockingScript([{ op: OP.OP_0 }, ...chunks])
  if (verifyDidSpend(spend) == null) throw new Error('invalid document signatures')
  if (chunks.some(chunk => !TransactionSignature.fromChecksigFormat(chunk.data!).hasLowS())) {
    throw new Error('document signatures must use low-S encoding')
  }
  args.tx.inputs[0]!.unlockingScript = tx.inputs[0]!.unlockingScript
  return args.tx
}

/** Sections 3.2 and 5.3. Convenience builder for a single custodian of both keys. */
export async function buildDocument(args: DocumentPlan & { signers: [PrivateKey, PrivateKey] }): Promise<Built> {
  const built = await prepareDocument(args)
  const spend = { tx: built.tx, previous: args.previous, did: args.did }
  const first = signDocument({ ...spend, signer: args.signers[0] })
  const second = signDocument({ ...spend, signer: args.signers[1] })
  finaliseDocument({ ...spend, signatures: [first, second] })
  return built
}

/** Section 3.3. Spends a document output with one signature; the output is two of two under the same keys. */
export async function buildFunding(args: { previous: Transaction; signer: PrivateKey; fee: Utxo; value?: number; feeRate?: number }): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind !== 'document') throw new Error(`a funding transaction may only spend a document output, not ${prev.kind}`)
  return assemble({
    didInput: { tx: args.previous, signer: args.signer },
    fee: args.fee,
    output: { lockingScript: fundingLockingScript({ subjectKey: prev.subjectKey, controllerKey: prev.controllerKey }, prev.identityCode), satoshis: args.value ?? DID_OUTPUT_VALUE },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

/**
 * Section 3.4. One DID key signs input 0. By default the entire document
 * output pays the fee. Supply a P2PKH input to supplement it and allow change.
 */
export async function buildRevocation(args: { previous: Transaction; signer: PrivateKey; fee?: Utxo; feeRate?: number }): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind !== 'document') throw new Error(`a revocation may only spend a document output, not ${prev.kind}`)
  return assemble({
    didInput: { tx: args.previous, signer: args.signer },
    fee: args.fee ?? null,
    output: { lockingScript: revocationLockingScript(prev.identityCode), satoshis: 0 },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

function readPrevious(tx: Transaction) {
  const script = tx.outputs[0]?.lockingScript
  const out = script == null ? null : readDidOutput(script)
  if (out == null) throw new Error('the previous transaction does not carry a DID output at index 0')
  if (out.kind === 'revocation') throw new Error('a revocation output cannot be spent')
  return out
}
