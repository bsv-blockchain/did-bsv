import { LockingScript, OP, PrivateKey, PublicKey, Signature, Transaction, UnlockingScript, Utils } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { KIND_OPCODE, MARKER, didFromTxid, isCompressedKey, jwkFor, keyFromJwk, parseDid, readDidOutput, spendDigest, verifyDidSpend } from '../src/script.js'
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
        if (out.kind !== 'document') throw new Error('expected a document output')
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
    expect(out).not.toHaveProperty('document')
  })

  it('returns null for a P2PKH output', async () => {
    const v = (await loadVectors())[0]!
    expect(readDidOutput(outputScript(v.chain[0]!.hex, 1))).toBeNull()
  })

  it('returns null for an OP_RETURN with a different marker', () => {
    const script = LockingScript.fromASM('OP_1 ' + '02'.padEnd(66, '0') + ' ' + '03'.padEnd(66, '0') + ' OP_2 OP_CHECKMULTISIG OP_RETURN 4f54484552 01')
    expect(readDidOutput(script)).toBeNull()
  })

  it('requires the threshold for each transaction kind', async () => {
    for (const { chain } of await loadVectors()) {
      for (const t of chain) {
        const bytes = outputScript(t.hex).toBinary()
        bytes[0] = bytes[0] === OP.OP_2 ? OP.OP_1 : OP.OP_2
        expect(readDidOutput(LockingScript.fromBinary(bytes)), t.kind).toBeNull()
      }
    }
  })

  it('requires both key pushes to be minimal and contain compressed points on the curve', async () => {
    const script = outputScript((await loadVectors())[0]!.chain[0]!.hex)
    for (const index of [1, 2]) {
      for (const change of [{ op: OP.OP_PUSHDATA1 }, { data: [2, ...Array(32).fill(0)] }, { data: [4, ...Array(32).fill(1)] }]) {
        const chunks = script.chunks.slice()
        chunks[index] = { ...chunks[index]!, ...change }
        expect(readDidOutput(new LockingScript(chunks))).toBeNull()
      }
    }
  })

  it('permits extra complete data pushes only on issuance', async () => {
    for (const { chain } of await loadVectors()) {
      for (const t of chain) {
        const script = outputScript(t.hex)
        const withTail = (tail: number[]) => readDidOutput(LockingScript.fromBinary([...script.toBinary(), ...tail]))
        const extended = withTail([OP.OP_0, 2, 3, 4, OP.OP_1])
        if (t.kind === 'issuance') expect(extended).toEqual(readDidOutput(script))
        else expect(extended).toBeNull()
        expect(withTail([OP.OP_CHECKSIG])).toBeNull()
        expect(withTail([OP.OP_PUSHDATA1])).toBeNull()
        expect(withTail([2, 1])).toBeNull()
      }
    }
  })

  it('rejects missing or malformed UTF-8 identity codes and non-minimal marker or code pushes', () => {
    const marker = Utils.toArray(MARKER, 'utf8')
    for (const payload of [
      [6, ...marker, 0],
      [6, ...marker, 1, 0xff],
      [6, ...marker, OP.OP_PUSHDATA1, 1, 0x61],
      [OP.OP_PUSHDATA1, 6, ...marker, 1, 0x61],
    ]) {
      expect(readDidOutput(LockingScript.fromBinary([OP.OP_0, OP.OP_RETURN, ...payload, OP.OP_3]))).toBeNull()
    }
  })

  it('checks document encoding and length at every push boundary', async () => {
    const bytes = outputScript((await loadVectors())[0]!.chain[0]!.hex).toBinary()
    bytes[0] = OP.OP_1
    const prefix = bytes.slice(0, -1)
    const read = (payload: number[]) => readDidOutput(LockingScript.fromBinary(prefix.concat(payload)))
    for (const [len, head] of [
      [75, [75]], [76, [OP.OP_PUSHDATA1, 76]], [255, [OP.OP_PUSHDATA1, 255]], [256, [OP.OP_PUSHDATA2, 0, 1]],
      [65535, [OP.OP_PUSHDATA2, 255, 255]], [65536, [OP.OP_PUSHDATA4, 0, 0, 1, 0]],
    ] as const) {
      const body = Utils.toArray('{}' + ' '.repeat(len - 2), 'utf8')
      expect(read([...head, ...body])).toMatchObject({ kind: 'document', document: {} })
      expect(read([...head, ...body.slice(1)])).toBeNull()
    }
    for (const bad of [
      [3, 0x22, 0xff, 0x22], [OP.OP_PUSHDATA1, 2, 123, 125],
      [OP.OP_PUSHDATA2, 2, 0, 123, 125], [OP.OP_PUSHDATA4, 2, 0, 0, 0, 123, 125],
      [OP.OP_PUSHDATA2, 0], [OP.OP_PUSHDATA4, 0, 0, 0], [OP.OP_PUSHDATA4, 255, 255, 255, 255],
    ]) expect(read(bad)).toBeNull()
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

  it('refuses an ambiguous version selector, including percent-encoded duplicates', () => {
    expect(parseDid(`did:bsv:${txid}?versionId=first&version%49d=second`)).toEqual({ error: 'invalidDid' })
  })
})

describe('secp256k1 keys', () => {
  it('checks the complete public point and the canonical encoding of both JWK coordinates', () => {
    const key = PrivateKey.fromRandom().toPublicKey()
    const jwk = jwkFor(key)
    expect(keyFromJwk(jwk)).toBe(key.toString())
    expect(keyFromJwk({ x: jwk.x, y: jwk.y })).toBe(key.toString())
    const wrongY = Buffer.from(jwk.y, 'base64url')
    wrongY[0] = wrongY[0]! ^ 1
    for (const change of [
      { kty: 'RSA' }, { crv: 'P-256' }, { x: jwk.x + '=' }, { y: jwk.y + '=' }, { x: '' },
      { x: jwk.x.slice(1) }, { y: jwk.y.slice(1) }, { y: wrongY.toString('base64url') },
    ]) expect(() => keyFromJwk({ ...jwk, ...change })).toThrow()
  })

  it('rejects invalid and out-of-field compressed points', () => {
    expect(isCompressedKey(PrivateKey.fromRandom().toPublicKey().toString())).toBe(true)
    expect(isCompressedKey('02' + '00'.repeat(32))).toBe(false)
    expect(isCompressedKey('02' + 'ff'.repeat(27) + 'fefffffc30')).toBe(false)
  })
})

describe('verifyDidSpend', () => {
  it('identifies the signers of every method spend, including the repeated self-controlled key', async () => {
    for (const { chain } of await loadVectors()) {
      for (const [i, next] of chain.slice(1).entries()) {
        const prev = chain[i]!
        const lockedScript = outputScript(prev.hex)
        const out = readDidOutput(lockedScript)
        if (out == null || out.kind === 'revocation') throw new Error('expected a spendable output')
        const tx = Transaction.fromHex(next.hex)
        const signers = verifyDidSpend({ tx, inputIndex: 0, lockedScript, lockedSatoshis: outputSatoshis(prev.hex) })
        expect(signers, next.txid).toEqual(out.kind === 'document' ? [out.subjectKey] : [out.subjectKey, out.controllerKey])
      }
    }
  })

  it('refuses incorrect signature counts, order, pushes, scope, digest or DER', async () => {
    const { chain } = (await loadVectors()).find((v) => v.name === 'mainnet-updated')!
    const tx = Transaction.fromHex(chain[1]!.hex)
    const args = { tx, inputIndex: 0, lockedScript: outputScript(chain[0]!.hex), lockedSatoshis: outputSatoshis(chain[0]!.hex) }
    const [dummy, first, second] = tx.inputs[0]!.unlockingScript!.chunks
    expect(verifyDidSpend({ ...args, lockedSatoshis: args.lockedSatoshis + 1 })).toBeNull()
    expect(verifyDidSpend({ ...args, inputIndex: 2 })).toBeNull()
    for (const chunks of [
      [first!, second!], [dummy!, first!], [dummy!, second!, first!], [dummy!, first!, second!, first!],
      [{ op: OP.OP_1 }, first!, second!], [dummy!, { ...first!, op: OP.OP_PUSHDATA1 }, second!],
      [dummy!, { ...first!, data: [...first!.data!.slice(0, -1), 0x01] }, second!],
      [dummy!, { ...first!, data: [0, ...first!.data!.slice(1)] }, second!],
    ]) {
      tx.inputs[0]!.unlockingScript = new UnlockingScript(chunks)
      expect(verifyDidSpend(args)).toBeNull()
    }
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
    if (keys.kind !== 'issuance') throw new Error('expected an issuance')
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
    if (keys.kind !== 'issuance') throw new Error('expected an issuance')
    const sig = tx.inputs[0]!.unlockingScript!.chunks[1]!.data!
    expect(PublicKey.fromString(keys.subjectKey).verify(digest, Signature.fromDER(sig.slice(0, -1)))).toBe(false)
    expect(Utils.toHex(digest)).toHaveLength(64)
  })
})
