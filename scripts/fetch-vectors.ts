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
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Transaction } from '@bsv/sdk'
import { didFromTxid, readDidOutput } from '../src/script.js'

const BASE = 'https://api.whatsonchain.com/v1/bsv/main'
const OUT = join(import.meta.dirname, '..', 'vectors')
const PAUSE_MS = 350

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get(path: string): Promise<string | null> {
  await sleep(PAUSE_MS)
  const res = await fetch(`${BASE}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (res.status === 404 && path.endsWith('/spent')) {
    if (res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'text/plain' &&
        (await res.text()).trim().toLowerCase() === 'not found') return null
    throw new Error('ambiguous spend response')
  }
  if (res.status === 404) return null
  if (res.status !== 200) throw new Error(`${path}: HTTP ${res.status}`)
  return res.text()
}

export async function fetchChain(start: string, read = get) {
  const chain = []
  const seen = new Set<string>()
  let txid: string | null = start
  while (txid != null) {
    didFromTxid(txid)
    if (seen.has(txid)) throw new Error('spend cycle in vector')
    seen.add(txid)
    const hex = await read(`/tx/${txid}/hex`)
    if (hex == null) throw new Error(`${txid} not found`)
    const beef = await read(`/tx/${txid}/beef`)
    if (beef == null) throw new Error(`${txid} has no BEEF`)
    const tx = Transaction.fromHexBEEF(beef.trim(), txid)
    if (tx.id('hex') !== txid || tx.toHex() !== hex.trim().toLowerCase()) throw new Error('transaction does not match the requested id and BEEF')
    const output = tx.outputs[0]
    const kind = output && readDidOutput(output.lockingScript)?.kind
    if (!kind || (chain.length === 0 && kind !== 'issuance')) throw new Error('unexpected transaction in vector')
    const info = JSON.parse((await read(`/tx/hash/${txid}`)) ?? '{}') as {
      txid: string
      blockhash: string
      blockheight: number
      blocktime: number
      confirmations: number
    }
    if (info?.txid !== txid || !/^[0-9a-f]{64}$/.test(info.blockhash) || !Number.isSafeInteger(info.blockheight) ||
        !Number.isSafeInteger(info.blocktime) || !Number.isSafeInteger(info.confirmations) || info.confirmations < 1 ||
        tx.merklePath?.blockHeight !== info.blockheight) throw new Error('missing or inconsistent block evidence')
    // A revocation output is OP_FALSE OP_RETURN with zero value: provably
    // unspendable, and WhatsOnChain answers HTTP 400 if asked who spent it.
    const spent: string | null = kind === 'revocation' ? null : await read(`/tx/${txid}/0/spent`)
    const spentBy: string | null = spent == null ? null : (JSON.parse(spent) as { txid: string }).txid
    if (spent != null && typeof spentBy !== 'string') throw new Error('missing spending transaction id')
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
    txid = spentBy
  }
  return chain
}

async function main() {
  const [name, start, description = ''] = process.argv.slice(2)
  if (name == null || !/^[a-zA-Z0-9_-]+$/.test(name) || start == null) {
    console.error('usage: fetch-vectors.ts <name> <issuance-txid> [description]')
    process.exit(2)
  }
  await mkdir(OUT, { recursive: true })
  const file = join(OUT, `${name}.json`)
  let existing: { description?: string; expected?: unknown } = {}
  try {
    existing = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
