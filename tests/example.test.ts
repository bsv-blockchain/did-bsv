import { spawnSync } from 'node:child_process'
import { MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'

function run(args: string[] = [], input = '') {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/example.ts', ...args], {
    cwd: new URL('..', import.meta.url), input, encoding: 'utf8', timeout: 10_000,
  })
}

describe('producer quick start', () => {
  it('runs the full offline example without configuration', () => {
    const example = run()
    expect(example.status, example.stderr).toBe(0)
    expect(example.stdout).toContain('Offline simulation')
    expect(example.stdout).toMatch(/Issued 404 issuedWithoutDocument[\s\S]*Created 200[\s\S]*Funded 200 .*pendingUpdate true[\s\S]*Updated 200 .*pendingUpdate false[\s\S]*Deactivated 410[\s\S]*Historical 200 .*deactivated true/)
  })

  it('can use a testnet fee output locally, rejects a mainnet WIF and never prints either key', () => {
    const key = PrivateKey.fromRandom()
    const tx = new Transaction()
    tx.addInput({ sourceTXID: '11'.repeat(32), sourceOutputIndex: 0, unlockingScript: new UnlockingScript([]) })
    tx.addOutput({ lockingScript: new P2PKH().lock(key.toPublicKey().toHash() as number[]), satoshis: 50_000 })
    tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), 1)
    for (const testnet of [true, false]) {
      const wif = key.toWif([testnet ? 0xef : 0x80])
      const example = run(['--testnet'], JSON.stringify({ wif, beef: tx.toHexBEEF(), vout: 0 }))
      expect(example.status).toBe(testnet ? 0 : 1)
      expect(example.stdout + example.stderr).not.toContain(wif)
      if (testnet) {
        expect(example.stdout).toContain('Testnet dry run')
        expect(example.stdout).toContain('Issued 404 issuedWithoutDocument')
        expect(example.stdout).toMatch(/Funded 200 .*pendingUpdate true/)
      }
      else expect(example.stderr).toContain('testnet')
    }
  })

  it('rejects unknown options and redacts malformed input', () => {
    expect(run(['--unknown']).status).toBe(1)
    const example = run(['--testnet'], 'malformed input')
    expect(example.status).toBe(1)
    expect(example.stderr).not.toContain('malformed input')
  })
})
