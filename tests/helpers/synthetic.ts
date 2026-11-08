import { randomBytes } from 'node:crypto'
import { LockingScript, OP, P2PKH, PrivateKey, Transaction, UnlockingScript, Utils, type ScriptChunk } from '@bsv/sdk'

/**
 * Builders for synthetic did:bsv transactions. Test-only: they write the
 * shapes the reader in src/script.ts reads, so the resolver can be exercised
 * on chains the vectors do not contain. Signatures are not checked by the
 * resolver, so unlocking scripts are placeholders.
 */

export const SUBJECT = PrivateKey.fromRandom()
export const CONTROLLER = PrivateKey.fromRandom()

const push = (bytes: number[]): ScriptChunk => ({ op: bytes.length, data: bytes })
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
  multisigDidScript({ threshold: 1, identityCode, third: { op: OP.OP_PUSHDATA2, data: Utils.toArray(documentText, 'utf8') } })
export const revocationScript = (identityCode = 'synthetic') =>
  new LockingScript([{ op: OP.OP_0 }, { op: OP.OP_RETURN }, pushText('BSVDID'), pushText(identityCode), { op: OP.OP_3 }])

export const p2pkhScript = () => new P2PKH().lock(PrivateKey.fromRandom().toPublicKey().toHash() as number[])

/** A transaction spending `prev`:0 (when given) plus a fresh funding input, with one DID output. */
export function spend(prev: Transaction | null, lockingScript: LockingScript, satoshis: number): Transaction {
  const tx = new Transaction()
  if (prev != null) {
    tx.addInput({ sourceTXID: prev.id('hex'), sourceOutputIndex: 0, unlockingScript: new UnlockingScript([{ op: OP.OP_0 }]), sequence: 0xffffffff })
  }
  // Exactly 32 random bytes: a private key's byte array can be shorter when
  // its leading byte is zero, and the SDK rejects a 31-byte txid.
  tx.addInput({ sourceTXID: randomBytes(32).toString('hex'), sourceOutputIndex: 1, unlockingScript: new UnlockingScript([{ op: OP.OP_0 }]), sequence: 0xffffffff })
  tx.addOutput({ lockingScript, satoshis })
  return tx
}

export function documentFor(did: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ '@context': 'https://www.w3.org/ns/did/v1', id: did, ...extra })
}
