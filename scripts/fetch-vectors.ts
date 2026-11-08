/**
 * Pull a did:bsv transaction chain from WhatsOnChain into vectors/<name>.json.
 *
 *   npx tsx scripts/fetch-vectors.ts <name> <issuance-txid>
 *
 * Writes the chain only. The `expected` resolution result is written by hand
 * afterwards, so the vectors are not a second copy of the resolver's logic.
 * Re-running on an existing file refreshes the chain and keeps `expected`.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const BASE = 'https://api.whatsonchain.com/v1/bsv/main'
const OUT = join(import.meta.dirname, '..', 'vectors')
const PAUSE_MS = 350

type Kind = 'issuance' | 'document' | 'funding' | 'revocation'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get(path: string): Promise<string | null> {
  await sleep(PAUSE_MS)
  const res = await fetch(`${BASE}${path}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return res.text()
}

/** Kind from the raw output-0 script: the last byte is the kind opcode, or `}` for a document. */
function classify(hex: string): Kind {
  const tx = hex
  // Parse enough of the transaction to find output 0's script.
  const b = Buffer.from(tx, 'hex')
  let i = 4
  const [nIn, i1] = varint(b, i)
  i = i1
  for (let k = 0; k < nIn; k++) {
    i += 36
    const [sl, i2] = varint(b, i)
    i = i2 + sl + 4
  }
  const [, i3] = varint(b, i)
  i = i3 + 8
  const [sl, i4] = varint(b, i)
  const script = b.subarray(i4, i4 + sl)
  const last = script[script.length - 1]
  if (last === 0x51) return 'issuance'
  if (last === 0x52) return 'funding'
  if (last === 0x53) return 'revocation'
  return 'document'
}

function varint(b: Buffer, i: number): [number, number] {
  const v = b[i]!
  if (v < 0xfd) return [v, i + 1]
  if (v === 0xfd) return [b.readUInt16LE(i + 1), i + 3]
  if (v === 0xfe) return [b.readUInt32LE(i + 1), i + 5]
  return [Number(b.readBigUInt64LE(i + 1)), i + 9]
}

async function fetchChain(start: string) {
  const chain = []
  let txid: string | null = start
  while (txid != null) {
    const hex = await get(`/tx/${txid}/hex`)
    if (hex == null) throw new Error(`${txid} not found`)
    const beef = await get(`/tx/${txid}/beef`)
    if (beef == null) throw new Error(`${txid} has no BEEF`)
    const info = JSON.parse((await get(`/tx/hash/${txid}`)) ?? '{}') as {
      blockhash: string
      blockheight: number
      blocktime: number
      confirmations: number
    }
    const kind = classify(hex)
    // A revocation output is OP_FALSE OP_RETURN with zero value: provably
    // unspendable, and WhatsOnChain answers HTTP 400 if asked who spent it.
    const spent = kind === 'revocation' ? null : await get(`/tx/${txid}/0/spent`)
    const spentBy: string | null = spent == null ? null : (JSON.parse(spent) as { txid: string }).txid
    chain.push({
      txid,
      kind,
      hex: hex.trim(),
      beef: beef.trim(),
      block: {
        hash: info.blockhash,
        height: info.blockheight,
        time: info.blocktime,
        confirmations: info.confirmations,
      },
      spentBy,
    })
    console.error(`${txid} ${chain[chain.length - 1]!.kind} spentBy=${spentBy ?? 'none'}`)
    txid = spentBy
  }
  return chain
}

async function main() {
  const [name, start, description = ''] = process.argv.slice(2)
  if (name == null || start == null) {
    console.error('usage: fetch-vectors.ts <name> <issuance-txid> [description]')
    process.exit(2)
  }
  await mkdir(OUT, { recursive: true })
  const file = join(OUT, `${name}.json`)
  let existing: { description?: string; expected?: unknown } = {}
  try {
    existing = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    /* new vector */
  }
  const chain = await fetchChain(start)
  const out = {
    did: `did:bsv:${start}`,
    description: description || existing.description || '',
    chain,
    expected: existing.expected ?? null,
  }
  await writeFile(file, JSON.stringify(out, null, 2) + '\n')
  console.error(`wrote ${file} (${chain.length} transactions)`)
}

await main()
