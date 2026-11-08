import { LockingScript, OP, P2PKH, PrivateKey, Transaction, UnlockingScript, Utils, type ScriptChunk } from '@bsv/sdk'
import { KIND_OPCODE, MARKER, SPEND_SCOPE, jwkFor, readDidOutput, spendDigest } from './script.js'

/**
 * Builders for did:bsv transactions: the producer side of the method, as the
 * specification's sections 3 and 5 describe it. Each builder returns a fully
 * signed transaction ready to broadcast; nothing here talks to the network.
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
const pushKey = (hex: string): ScriptChunk => {
  if (!/^0[23][0-9a-f]{64}$/.test(hex)) throw new Error(`not a compressed public key: ${hex}`)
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
    pushText(identityCode),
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

/** Section 3.2. The document is serialised without whitespace. */
export function documentLockingScript(keys: DidKeys, identityCode: string, document: Record<string, unknown>): LockingScript {
  return multisig(1, keys, identityCode, pushText(JSON.stringify(document)))
}

/** Section 3.4. */
export function revocationLockingScript(identityCode: string): LockingScript {
  return new LockingScript([{ op: OP.OP_0 }, { op: OP.OP_RETURN }, pushText(MARKER), pushText(identityCode), { op: KIND_OPCODE.revocation }])
}

/**
 * A DID document in the section 4 profile: the subject key as the one
 * verification method, used for authentication, and the controller named
 * when it is another party.
 */
export function didDocument(args: { did: string; subjectKey: string; controllerDid?: string; extra?: Record<string, unknown> }): Record<string, unknown> {
  const keyId = `${args.did}#subject-key`
  return {
    '@context': 'https://www.w3.org/ns/did/v1',
    id: args.did,
    ...(args.controllerDid == null ? {} : { controller: args.controllerDid }),
    verificationMethod: [{ id: keyId, type: 'JsonWebKey2020', controller: args.did, publicKeyJwk: jwkFor(args.subjectKey) }],
    authentication: [keyId],
    ...(args.extra ?? {}),
  }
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
  didInput: { tx: Transaction; signers: PrivateKey[] } | null
  fee: Utxo | null
  output: { lockingScript: LockingScript; satoshis: number }
  feeRate: number
}

const P2PKH_UNLOCK_SIZE = 1 + 73 + 1 + 33

/** Builds, funds and signs one DID transaction from a plan. */
async function assemble(plan: Plan): Promise<Built> {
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
      unlockingScript: new UnlockingScript([{ op: OP.OP_0 }, ...plan.didInput.signers.map(() => push(new Array<number>(72).fill(0)))]),
      sequence: 0xffffffff,
    })
    inputValue += prevOut.satoshis
  }

  if (plan.fee != null) {
    const feeOut = plan.fee.tx.outputs[plan.fee.vout]
    if (feeOut?.satoshis == null) throw new Error(`the fee source has no output ${plan.fee.vout}`)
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
    if (remainder > fee) {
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
    tx.inputs[0]!.unlockingScript = signDidSpend({ tx, inputIndex: 0, lockedScript: prevOut.lockingScript, lockedSatoshis: prevOut.satoshis!, signers: plan.didInput.signers })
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

/**
 * Sections 3.2 and 5.3. Spends output 0 of `previous`, which must be an
 * issuance or funding output, with both signatures. The new output carries
 * `keys`, which equal the previous keys unless this document rotates one.
 */
export async function buildDocument(args: {
  previous: Transaction
  signers: [PrivateKey, PrivateKey]
  document: Record<string, unknown>
  keys?: DidKeys
  identityCode?: string
  fee: Utxo
  value?: number
  feeRate?: number
}): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind !== 'issuance' && prev.kind !== 'funding') throw new Error(`a document may only spend an issuance or funding output, not ${prev.kind}`)
  const keys = args.keys ?? { subjectKey: prev.subjectKey, controllerKey: prev.controllerKey }
  return assemble({
    didInput: { tx: args.previous, signers: args.signers },
    fee: args.fee,
    output: { lockingScript: documentLockingScript(keys, args.identityCode ?? prev.identityCode, args.document), satoshis: args.value ?? DID_OUTPUT_VALUE },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

/** Section 3.3. Spends a document output with one signature; the output is two of two under the same keys. */
export async function buildFunding(args: { previous: Transaction; signer: PrivateKey; fee: Utxo; value?: number; feeRate?: number }): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind !== 'document') throw new Error(`a funding transaction may only spend a document output, not ${prev.kind}`)
  return assemble({
    didInput: { tx: args.previous, signers: [args.signer] },
    fee: args.fee,
    output: { lockingScript: fundingLockingScript({ subjectKey: prev.subjectKey, controllerKey: prev.controllerKey }, prev.identityCode), satoshis: args.value ?? DID_OUTPUT_VALUE },
    feeRate: args.feeRate ?? DEFAULT_FEE_RATE,
  })
}

/** Section 3.4. Spends a document output with one signature into a zero-value unspendable output; the fee is the document output's value. */
export async function buildRevocation(args: { previous: Transaction; signer: PrivateKey; feeRate?: number }): Promise<Built> {
  const prev = readPrevious(args.previous)
  if (prev.kind !== 'document') throw new Error(`a revocation may only spend a document output, not ${prev.kind}`)
  return assemble({
    didInput: { tx: args.previous, signers: [args.signer] },
    fee: null,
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
