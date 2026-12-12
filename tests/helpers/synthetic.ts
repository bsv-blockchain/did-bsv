import { signDidSpend } from '../../src/produce.js'
import { jwkFor } from '../../src/script.js'
import { randomBytes } from 'node:crypto'
import { LockingScript, OP, P2PKH, PrivateKey, Transaction, UnlockingScript, Utils, type ScriptChunk } from '@bsv/sdk'

/**
 * Builders for synthetic did:bsv transactions. Test-only: they write the
 * shapes the reader in src/script.ts reads, so the resolver can be exercised
 * on chains the vectors do not contain. Only the unrelated fee input is a placeholder.
 */

export const SUBJECT = PrivateKey.fromRandom()
export const CONTROLLER = PrivateKey.fromRandom()

const push = (bytes: number[]): ScriptChunk => ({ op: bytes.length <= 75 ? bytes.length : bytes.length <= 255 ? OP.OP_PUSHDATA1 : OP.OP_PUSHDATA2, data: bytes })
const pushText = (text: string): ScriptChunk => push(Utils.toArray(text, 'utf8'))
const key = (k: PrivateKey): number[] => k.toPublicKey().encode(true) as number[]

export function multisigDidScript(args: { threshold: 1 | 2; identityCode: string; third: ScriptChunk; subject?: PrivateKey; controller?: PrivateKey }): LockingScript {
  return new LockingScript([
    { op: args.threshold === 1 ? OP.OP_1 : OP.OP_2 },
    push(key(args.subject ?? SUBJECT)),
    push(key(args.controller ?? CONTROLLER)),
    { op: OP.OP_2 },
    { op: OP.OP_CHECKMULTISIG },
    { op: OP.OP_RETURN },
    pushText('BSVDID'),
    pushText(args.identityCode),
    args.third,
  ])
}

export const issuanceScript = (identityCode = 'synthetic') => multisigDidScript({ threshold: 2, identityCode, third: { op: OP.OP_1 } })
export const fundingScript = (identityCode = 'synthetic') => multisigDidScript({ threshold: 2, identityCode, third: { op: OP.OP_2 } })
export const documentScript = (documentText: string, identityCode = 'synthetic') =>
  multisigDidScript({ threshold: 1, identityCode, third: pushText(documentText) })
export const revocationScript = (identityCode = 'synthetic') =>
  new LockingScript([{ op: OP.OP_0 }, { op: OP.OP_RETURN }, pushText('BSVDID'), pushText(identityCode), { op: OP.OP_3 }])

export const p2pkhScript = () => new P2PKH().lock(PrivateKey.fromRandom().toPublicKey().toHash() as number[])

/** A transaction spending `prev`:0 (when given) plus a fresh funding input, with one DID output. */
export function spend(prev: Transaction | null, lockingScript: LockingScript, satoshis: number, options: {
  signers?: PrivateKey[]
  inputIndex?: 0 | 1
  omitFee?: boolean
} = {}): Transaction {
  const tx = new Transaction()
  if (prev != null) {
    tx.addInput({ sourceTXID: prev.id('hex'), sourceOutputIndex: 0, unlockingScript: new UnlockingScript([{ op: OP.OP_0 }]), sequence: 0xffffffff })
  }
  // Exactly 32 random bytes: a private key's byte array can be shorter when
  // its leading byte is zero, and the SDK rejects a 31-byte txid.
  if (!options.omitFee) tx.addInput({ sourceTXID: randomBytes(32).toString('hex'), sourceOutputIndex: 1, unlockingScript: new UnlockingScript([{ op: OP.OP_0 }]), sequence: 0xffffffff })
  tx.addOutput({ lockingScript, satoshis })
  if (prev != null) {
    const inputIndex = options.inputIndex ?? 0
    if (inputIndex === 1) tx.inputs.reverse()
    const locked = prev.outputs[0]!
    const signers = options.signers ?? (locked.lockingScript.chunks[0]!.op === OP.OP_2 ? [SUBJECT, CONTROLLER] : [SUBJECT])
    tx.inputs[inputIndex]!.unlockingScript = signDidSpend({
      tx, inputIndex, signers, lockedScript: locked.lockingScript, lockedSatoshis: locked.satoshis!,
    })
  }
  return tx
}

export function documentFor(did: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    '@context': 'https://www.w3.org/ns/did/v1', id: did,
    verificationMethod: [{ id: '#key', type: 'JsonWebKey2020', controller: did, publicKeyJwk: jwkFor(SUBJECT.toPublicKey()) }],
    authentication: ['#key'],
    ...extra,
  })
}
