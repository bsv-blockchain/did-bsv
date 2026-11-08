import { Transaction } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { loadVectors } from './helpers/vectors.js'

const EXPECTED_NAMES = ['mainnet-controller', 'mainnet-deactivated', 'mainnet-updated']

describe('mainnet vectors', () => {
  it('ships the three named chains', async () => {
    const vectors = await loadVectors()
    expect(vectors.map((v) => v.name)).toEqual(EXPECTED_NAMES)
  })

  it('every vector transaction hashes to its txid', async () => {
    for (const v of await loadVectors()) {
      for (const t of v.chain) {
        expect(Transaction.fromHex(t.hex).id('hex'), `${v.name} ${t.txid}`).toBe(t.txid)
      }
    }
  })

  it('every BEEF parses to the same transaction with a merkle path', async () => {
    for (const v of await loadVectors()) {
      for (const t of v.chain) {
        const tx = Transaction.fromHexBEEF(t.beef)
        expect(tx.id('hex'), `${v.name} ${t.txid}`).toBe(t.txid)
        expect(tx.merklePath?.blockHeight, `${v.name} ${t.txid} height`).toBe(t.block.height)
      }
    }
  })

  it('every chain starts at the issuance that names the DID', async () => {
    for (const v of await loadVectors()) {
      expect(v.chain[0]?.kind).toBe('issuance')
      expect(v.did).toBe(`did:bsv:${v.chain[0]?.txid}`)
    }
  })

  it('every chain ends at an unspent tip or a revocation', async () => {
    for (const v of await loadVectors()) {
      const last = v.chain[v.chain.length - 1]!
      expect(last.spentBy, `${v.name} tip`).toBeNull()
      expect(['document', 'revocation']).toContain(last.kind)
    }
  })

  it('every link in a chain spends the previous output 0', async () => {
    for (const v of await loadVectors()) {
      for (let i = 1; i < v.chain.length; i++) {
        const prev = v.chain[i - 1]!
        const cur = v.chain[i]!
        expect(prev.spentBy, `${v.name} step ${i}`).toBe(cur.txid)
        const spendsPrev = Transaction.fromHex(cur.hex).inputs.some(
          (input) => input.sourceTXID === prev.txid && input.sourceOutputIndex === 0
        )
        expect(spendsPrev, `${v.name} ${cur.txid} spends ${prev.txid}:0`).toBe(true)
      }
    }
  })
})
