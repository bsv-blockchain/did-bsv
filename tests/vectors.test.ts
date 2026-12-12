import { LockingScript, MerklePath, Transaction } from '@bsv/sdk'
import { describe, expect, it, vi } from 'vitest'
import { fetchChain } from '../scripts/fetch-vectors.js'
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

describe('vector refresh', () => {
  it('does not truncate the recorded history on an ambiguous spend response', async () => {
    const first = (await loadVectors())[0]!.chain[0]!
    const replies = new Map([
      ['hex', first.hex], ['beef', first.beef],
      [first.txid, JSON.stringify({ txid: first.txid, blockhash: first.block.hash, blockheight: first.block.height, blocktime: first.block.time, confirmations: 1 })],
    ])
    vi.stubGlobal('fetch', async (url: string) => {
      const data = replies.get(url.split('/').at(-1)!)
      return data ? new Response(data) : new Response('<html>Unknown route</html>', { status: 404 })
    })
    try {
      await expect(fetchChain(first.txid)).rejects.toThrow(/spend/)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('recognises an issuance with an extra push even when the final byte looks like revocation', async () => {
    const first = (await loadVectors())[0]!.chain[0]!
    const tx = Transaction.fromHex(first.hex)
    const output = tx.outputs[0]!
    output.lockingScript = LockingScript.fromBinary([...output.lockingScript.toBinary(), 1, 0x53])
    const id = tx.id('hex')
    tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(id, 1)
    const responses = new Map([
      [`/tx/${id}/hex`, tx.toHex()],
      [`/tx/${id}/beef`, tx.toHexBEEF()],
      [`/tx/hash/${id}`, JSON.stringify({ txid: id, blockhash: 'ab'.repeat(32), blockheight: 1, blocktime: 1, confirmations: 1 })],
    ])
    const read = async (path: string) => responses.get(path) ?? null
    const chain = await fetchChain(id, read)
    expect(chain[0]!.kind).toBe('issuance')
    responses.set(`/tx/${id}/hex`, first.hex)
    await expect(fetchChain(id, read)).rejects.toThrow(/transaction/)
    responses.set(`/tx/${id}/hex`, tx.toHex())
    responses.delete(`/tx/hash/${id}`)
    await expect(fetchChain(id, read)).rejects.toThrow(/block/)
  })
})
