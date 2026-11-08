import { describe, expect, it } from 'vitest'
import { FixtureBackend } from '../src/chain/fixture.js'
import { loadVectors } from './helpers/vectors.js'

describe('FixtureBackend', () => {
  it('returns every vector transaction with its merkle path and block', async () => {
    const vectors = await loadVectors()
    const backend = new FixtureBackend(vectors)
    for (const v of vectors) {
      for (const t of v.chain) {
        const got = await backend.getTransaction(t.txid)
        expect(got, `${v.name} ${t.txid}`).not.toBeNull()
        expect(got!.tx.id('hex')).toBe(t.txid)
        expect(got!.tx.merklePath?.blockHeight).toBe(t.block.height)
        expect(got!.block).toEqual({ hash: t.block.hash, height: t.block.height, time: t.block.time })
      }
    }
  })

  it('returns null for an unknown transaction', async () => {
    const backend = new FixtureBackend(await loadVectors())
    expect(await backend.getTransaction('00'.repeat(32))).toBeNull()
  })

  it('answers spend lookups from the recorded chain', async () => {
    const vectors = await loadVectors()
    const backend = new FixtureBackend(vectors)
    for (const v of vectors) {
      for (const t of v.chain) {
        expect(await backend.getSpend(t.txid, 0), `${v.name} ${t.txid}`).toBe(t.spentBy)
        expect(await backend.getSpend(t.txid, 1)).toBeNull()
      }
    }
  })

  it('verifies every vector transaction under SPV with its own tracker', async () => {
    const vectors = await loadVectors()
    const backend = new FixtureBackend(vectors)
    for (const v of vectors) {
      for (const t of v.chain) {
        const got = (await backend.getTransaction(t.txid))!
        expect(await got.tx.verify(backend.chainTracker()), `${v.name} ${t.txid}`).toBe(true)
      }
    }
  })

  it('rejects a merkle root it has not recorded', async () => {
    const backend = new FixtureBackend(await loadVectors())
    expect(await backend.chainTracker().isValidRootForHeight('ff'.repeat(32), 1)).toBe(false)
  })

  it('reports a current height at or past every recorded block', async () => {
    const vectors = await loadVectors()
    const backend = new FixtureBackend(vectors)
    const height = await backend.currentHeight()
    for (const v of vectors) for (const t of v.chain) expect(height).toBeGreaterThanOrEqual(t.block.height)
  })
})
