import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadVectors } from './helpers/vectors.js'

const SPEC = join(import.meta.dirname, '..', 'spec', 'did-bsv.md')

const REQUIRED_HEADINGS = [
  'Abstract',
  'Status',
  'Conformance',
  'Terminology',
  'DID syntax',
  'Verifiable data registry',
  'Transactions',
  'Issuance',
  'Document',
  'Funding',
  'Revocation',
  'Signing',
  'Operations',
  'Create',
  'Read',
  'Update',
  'Deactivate',
  'Resolution algorithm',
  'Resolver HTTP interface',
  'DID document profile',
  'Interoperability',
  'Security considerations',
  'Privacy considerations',
  'History and acknowledgements',
  'References',
]

const HEX64 = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g

describe('specification', () => {
  it('has every required section heading', async () => {
    const text = await readFile(SPEC, 'utf8')
    const headings = [...text.matchAll(/^#{1,4}\s+(?:\d+(?:\.\d+)*\.?\s+)?(.+?)\s*$/gm)].map((m) => m[1]!)
    for (const h of REQUIRED_HEADINGS) {
      expect(headings.some((x) => x.toLowerCase().startsWith(h.toLowerCase())), `heading: ${h}`).toBe(true)
    }
  })

  it('cites only transactions and blocks that are in the vectors', async () => {
    const text = await readFile(SPEC, 'utf8')
    const known = new Set<string>()
    for (const v of await loadVectors()) {
      for (const t of v.chain) {
        known.add(t.txid)
        known.add(t.block.hash)
      }
    }
    const cited = [...new Set([...text.matchAll(HEX64)].map((m) => m[0]))]
    expect(cited.length).toBeGreaterThan(0)
    for (const h of cited) expect(known.has(h), `uncited hex in spec: ${h}`).toBe(true)
  })

  it('cites at least one transaction of every kind the vectors contain', async () => {
    const text = await readFile(SPEC, 'utf8')
    for (const v of await loadVectors()) {
      for (const kind of ['issuance', 'document', 'funding', 'revocation'] as const) {
        const t = v.chain.find((t) => t.kind === kind)
        if (t != null) expect(text, `${v.name} ${kind}`).toContain(t.txid)
      }
    }
  })

  it('uses no em dashes', async () => {
    const text = await readFile(SPEC, 'utf8')
    expect(text).not.toContain('—')
  })
})
