import { LockingScript, PublicKey, Signature, Transaction, Utils } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { KIND_OPCODE, MARKER, didFromTxid, parseDid, readDidOutput, spendDigest } from '../src/script.js'
import { loadVectors, type Vector } from './helpers/vectors.js'

const outputScript = (hex: string, index = 0): LockingScript =>
  Transaction.fromHex(hex).outputs[index]!.lockingScript

const outputSatoshis = (hex: string, index = 0): number => Transaction.fromHex(hex).outputs[index]!.satoshis!

describe('constants', () => {
  it('fixes the marker and the kind opcodes as seen on chain', () => {
    expect(MARKER).toBe('BSVDID')
    expect(KIND_OPCODE).toEqual({ issuance: 0x51, funding: 0x52, revocation: 0x53 })
  })
})

describe('readDidOutput', () => {
  it('reads every vector output 0 with the kind the vector records', async () => {
    for (const v of await loadVectors()) {
      for (const t of v.chain) {
        const out = readDidOutput(outputScript(t.hex))
        expect(out, `${v.name} ${t.txid}`).not.toBeNull()
        expect(out!.kind, `${v.name} ${t.txid}`).toBe(t.kind)
        if (out!.kind === 'revocation') continue
        expect(out!.subjectKey).toMatch(/^0[23][0-9a-f]{64}$/)
        expect(out!.controllerKey).toMatch(/^0[23][0-9a-f]{64}$/)
      }
    }
  })

  it('carries the identity code of each deployment', async () => {
    const byName = Object.fromEntries((await loadVectors()).map((v) => [v.name, v])) as Record<string, Vector>
    const code = (v: Vector) => readDidOutput(outputScript(v.chain[0]!.hex))!.identityCode
    expect(code(byName['mainnet-controller']!)).toBe('bsva')
    expect(code(byName['mainnet-updated']!)).toBe('bsva')
    expect(code(byName['mainnet-deactivated']!)).toBe('bsva')
  })

  it('keeps the same keys across every transaction of a chain', async () => {
    // Keys carry forward unchanged, except that a document spending a funding
    // output may rotate one: that is the update form, and the only place a key
    // can change. The identity code never changes.
    for (const v of await loadVectors()) {
      let previous = readDidOutput(outputScript(v.chain[0]!.hex))!
      let rotations = 0
      for (const t of v.chain.slice(1)) {
        const out = readDidOutput(outputScript(t.hex))!
        expect(out.identityCode, `${v.name} ${t.txid}`).toBe(previous.identityCode)
        if (out.kind === 'revocation') break
        if (previous.kind !== 'revocation') {
          const same = out.subjectKey === previous.subjectKey && out.controllerKey === previous.controllerKey
          if (!same) {
            expect(out.kind, `${v.name} ${t.txid} changed keys`).toBe('document')
            expect(previous.kind, `${v.name} ${t.txid} changed keys without a funding transaction`).toBe('funding')
            rotations += 1
          }
        }
        previous = out
      }
      if (v.name === 'mainnet-updated') expect(rotations).toBe(1)
    }
  })

  it('parses the document of a document output and its id is the DID', async () => {
    for (const v of await loadVectors()) {
      for (const t of v.chain.filter((t) => t.kind === 'document')) {
        const out = readDidOutput(outputScript(t.hex))!
        expect(out.document, `${v.name} ${t.txid}`).toMatchObject({ id: v.did })
        expect(out.documentText).toContain('"@context"')
      }
    }
  })

  it('reads a revocation as zero-valued and provably unspendable', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-deactivated')!
    const t = v.chain[v.chain.length - 1]!
    expect(t.kind).toBe('revocation')
    expect(outputSatoshis(t.hex)).toBe(0)
    const script = outputScript(t.hex)
    expect(script.chunks[0]?.op).toBe(0x00)
    const out = readDidOutput(script)!
    expect(out.kind).toBe('revocation')
    expect(out.identityCode).toBe('bsva')
    expect(out.document).toBeUndefined()
  })

  it('returns null for a P2PKH output', async () => {
    const v = (await loadVectors())[0]!
    expect(readDidOutput(outputScript(v.chain[0]!.hex, 1))).toBeNull()
  })

  it('returns null for an OP_RETURN with a different marker', () => {
    const script = LockingScript.fromASM('OP_1 ' + '02'.padEnd(66, '0') + ' ' + '03'.padEnd(66, '0') + ' OP_2 OP_CHECKMULTISIG OP_RETURN 4f54484552 01')
    expect(readDidOutput(script)).toBeNull()
  })
})

describe('parseDid', () => {
  const txid = '665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2'

  it('accepts a lowercase 64-hex method-specific id', () => {
    expect(parseDid(`did:bsv:${txid}`)).toEqual({ txid, query: {} })
  })

  it('rejects uppercase hex as invalidDid', () => {
    expect(parseDid(`did:bsv:${txid.toUpperCase()}`)).toEqual({ error: 'invalidDid' })
  })

  it('rejects a short or non-hex id as invalidDid', () => {
    expect(parseDid('did:bsv:abc')).toEqual({ error: 'invalidDid' })
    expect(parseDid('did:bsv:' + 'zz'.repeat(32))).toEqual({ error: 'invalidDid' })
    expect(parseDid('did:bsv:')).toEqual({ error: 'invalidDid' })
    expect(parseDid('bsv:' + txid)).toEqual({ error: 'invalidDid' })
  })

  it('rejects another method as methodNotSupported', () => {
    expect(parseDid('did:web:example.com')).toEqual({ error: 'methodNotSupported' })
    expect(parseDid('did:key:z6Mk')).toEqual({ error: 'methodNotSupported' })
  })

  it('strips a fragment and keeps the query', () => {
    expect(parseDid(`did:bsv:${txid}#subject-key`)).toEqual({ txid, query: {} })
    expect(parseDid(`did:bsv:${txid}?versionId=abc#frag`)).toEqual({ txid, query: { versionId: 'abc' } })
  })

  it('rejects a path on the DID URL', () => {
    expect(parseDid(`did:bsv:${txid}/path`)).toEqual({ error: 'invalidDid' })
  })
})

describe('didFromTxid', () => {
  it('builds the DID from a lowercase txid and refuses anything else', () => {
    const txid = '0d6f42636685629677c10e3f3c081a1c9f1e796911d2f1623ae6ff156575a8d9'
    expect(didFromTxid(txid)).toBe(`did:bsv:${txid}`)
    expect(() => didFromTxid(txid.toUpperCase())).toThrow()
    expect(() => didFromTxid('abc')).toThrow()
  })
})

describe('spendDigest', () => {
  it('reproduces the digest both mainnet signatures on the reference document spend were made over', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const issuance = v.chain[0]!
    const document = v.chain[1]!
    const tx = Transaction.fromHex(document.hex)
    const lockedScript = outputScript(issuance.hex)
    const digest = spendDigest({ tx, inputIndex: 0, lockedScript, lockedSatoshis: outputSatoshis(issuance.hex) })

    const keys = readDidOutput(lockedScript)!
    const chunks = tx.inputs[0]!.unlockingScript!.chunks
    expect(chunks[0]?.op).toBe(0x00)
    const [subjectSig, controllerSig] = [chunks[1]!.data!, chunks[2]!.data!]
    expect(subjectSig[subjectSig.length - 1]).toBe(0x41)
    expect(controllerSig[controllerSig.length - 1]).toBe(0x41)

    const verify = (sig: number[], keyHex: string) =>
      PublicKey.fromString(keyHex).verify(digest, Signature.fromDER(sig.slice(0, -1)))
    expect(verify(subjectSig, keys.subjectKey)).toBe(true)
    expect(verify(controllerSig, keys.controllerKey)).toBe(true)
    expect(verify(subjectSig, keys.controllerKey)).toBe(false)
  })

  it('does not verify when the scriptCode is truncated at OP_RETURN', async () => {
    const v = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const issuance = v.chain[0]!
    const tx = Transaction.fromHex(v.chain[1]!.hex)
    const full = outputScript(issuance.hex)
    const truncated = new LockingScript(full.chunks.slice(0, full.chunks.findIndex((c) => c.op === 0x6a)))
    const digest = spendDigest({ tx, inputIndex: 0, lockedScript: truncated, lockedSatoshis: outputSatoshis(issuance.hex) })
    const keys = readDidOutput(full)!
    const sig = tx.inputs[0]!.unlockingScript!.chunks[1]!.data!
    expect(PublicKey.fromString(keys.subjectKey).verify(digest, Signature.fromDER(sig.slice(0, -1)))).toBe(false)
    expect(Utils.toHex(digest)).toHaveLength(64)
  })
})
