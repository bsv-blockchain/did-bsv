import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadVectors } from './helpers/vectors.js'

const ROOT = join(import.meta.dirname, '..')
const REQUIRED_DOCS = ['docs/dif.md', 'docs/compatibility.md', 'docs/producing.md', 'docs/self-hosting.md', 'docs/hosted-resolver.md', 'docs/verify-by-hand.md']

async function markdownFiles(): Promise<string[]> {
  const docs = (await readdir(join(ROOT, 'docs'))).filter((f) => f.endsWith('.md')).map((f) => join('docs', f))
  return ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', 'vectors/README.md', ...docs]
}

const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g

describe('documentation', () => {
  it('ships the operator and reader guides', async () => {
    for (const f of REQUIRED_DOCS) await expect(access(join(ROOT, f)), f).resolves.toBeUndefined()
  })

  it('has no broken relative links', async () => {
    for (const file of await markdownFiles()) {
      const text = await readFile(join(ROOT, file), 'utf8')
      for (const m of text.matchAll(LINK)) {
        const target = m[1]!
        if (/^(https?:|mailto:|#)/.test(target)) continue
        const path = resolve(join(ROOT, dirname(file)), target.split('#')[0]!)
        await expect(access(path), `${file} links to ${target}`).resolves.toBeUndefined()
      }
    }
  })

  it('README links the spec, the vectors and every guide', async () => {
    const text = await readFile(join(ROOT, 'README.md'), 'utf8')
    for (const target of ['spec/did-bsv.md', 'vectors/README.md', ...REQUIRED_DOCS]) expect(text, target).toContain(`(${target})`)
  })

  it('verify-by-hand walks only transactions that are in the vectors', async () => {
    const text = await readFile(join(ROOT, 'docs/verify-by-hand.md'), 'utf8')
    const known = new Set<string>()
    for (const v of await loadVectors()) for (const t of v.chain) { known.add(t.txid); known.add(t.block.hash) }
    const cited = [...new Set([...text.matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g)].map((m) => m[0]))]
    expect(cited.length).toBeGreaterThanOrEqual(3)
    for (const h of cited) expect(known.has(h), `uncited hex: ${h}`).toBe(true)
  })

  it('self-hosting names every environment variable main.ts reads', async () => {
    const text = await readFile(join(ROOT, 'docs/self-hosting.md'), 'utf8')
    const main = await readFile(join(ROOT, 'src/main.ts'), 'utf8')
    const vars = [...new Set([...main.matchAll(/process\.env\['([A-Z_]+)'\]/g)].map((m) => m[1]!))]
    expect(vars.length).toBeGreaterThan(0)
    for (const v of vars) expect(text, v).toContain(`\`${v}\``)
  })

  it('uses no em dashes', async () => {
    for (const file of await markdownFiles()) expect(await readFile(join(ROOT, file), 'utf8'), file).not.toContain('—')
  })
})
