import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export type VectorKind = 'issuance' | 'document' | 'revocation' | 'funding'

export interface VectorBlock {
  hash: string
  height: number
  time: number
  confirmations: number
}

export interface VectorTransaction {
  txid: string
  kind: VectorKind
  hex: string
  beef: string
  block: VectorBlock
  spentBy: string | null
}

export interface Vector {
  name: string
  did: string
  description: string
  chain: VectorTransaction[]
  expected: {
    status: number
    result: Record<string, unknown>
  }
}

export const VECTORS_DIR = join(import.meta.dirname, '..', '..', 'vectors')

export async function loadVectors(): Promise<Vector[]> {
  const files = (await readdir(VECTORS_DIR)).filter((f) => f.endsWith('.json')).sort()
  return Promise.all(
    files.map(async (f) => {
      const raw = await readFile(join(VECTORS_DIR, f), 'utf8')
      return { name: f.replace(/\.json$/, ''), ...(JSON.parse(raw) as Omit<Vector, 'name'>) }
    })
  )
}
