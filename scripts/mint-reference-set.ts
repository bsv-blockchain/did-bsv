/**
 * Mints the BSV Association's reference identifiers on mainnet.
 *
 *   npx tsx scripts/mint-reference-set.ts --dry-run
 *   npx tsx scripts/mint-reference-set.ts
 *
 * Nine transactions in three chains, built with src/produce.ts and broadcast
 * through WhatsOnChain:
 *
 *   controller   issuance, document                       self-controlled
 *   a            issuance, document, funding, document    two-party, updated with a subject key rotation
 *   b            issuance, document, revocation           two-party, deactivated by the subject
 *
 * Keys come from ~/.config/did-bsv/reference-keys.json and fees from the
 * funding key's unspent outputs. Progress is written to
 * ~/.config/did-bsv/reference-set.json after every broadcast, so a run that
 * stops part way resumes where it left off and never issues twice.
 * `--dry-run` builds and signs everything against the real funding output
 * and prints what would be sent, without sending.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PrivateKey, Transaction } from '@bsv/sdk'
import { buildDocument, buildFunding, buildIssuance, buildRevocation, didDocument, type Built, type Utxo } from '../src/produce.js'
import { didFromTxid } from '../src/script.js'

const DIR = join(homedir(), '.config', 'did-bsv')
const KEYS_FILE = join(DIR, 'reference-keys.json')
const STATE_FILE = join(DIR, 'reference-set.json')
const WOC = 'https://api.whatsonchain.com/v1/bsv/main'
const PAUSE_MS = 400

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const codeIndex = args.indexOf('--identity-code')
const IDENTITY_CODE = codeIndex >= 0 ? args[codeIndex + 1]! : 'bsva'

interface KeyFile {
  keys: Record<'funding' | 'controller' | 'subjectA' | 'subjectA2' | 'subjectB', { wif: string; publicKey: string; address: string }>
}
interface State {
  identityCode: string
  steps: Record<string, { txid: string; hex: string; broadcastAt: string }>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function woc(path: string, init?: RequestInit): Promise<string> {
  await sleep(PAUSE_MS)
  const res = await fetch(`${WOC}${path}`, init)
  const text = await res.text()
  if (!res.ok) throw new Error(`WhatsOnChain ${path}: HTTP ${res.status} ${text.slice(0, 200)}`)
  return text
}

async function broadcast(tx: Transaction): Promise<string> {
  const txid = tx.id('hex')
  if (dryRun) return txid
  const answer = await woc('/tx/raw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ txhex: tx.toHex() }) })
  const returned = answer.replace(/"/g, '').trim()
  if (returned !== txid) throw new Error(`broadcast returned ${returned}, expected ${txid}`)
  return txid
}

async function loadState(): Promise<State> {
  try {
    const s = JSON.parse(await readFile(STATE_FILE, 'utf8')) as State
    if (s.identityCode !== IDENTITY_CODE) throw new Error(`state file was started with identity code ${s.identityCode}, not ${IDENTITY_CODE}`)
    return s
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { identityCode: IDENTITY_CODE, steps: {} }
    throw e
  }
}

async function main(): Promise<void> {
  const keyFile = JSON.parse(await readFile(KEYS_FILE, 'utf8')) as KeyFile
  const k = Object.fromEntries(Object.entries(keyFile.keys).map(([name, v]) => [name, PrivateKey.fromWif(v.wif)])) as Record<keyof KeyFile['keys'], PrivateKey>
  const pub = (key: PrivateKey): string => key.toPublicKey().toString()
  const state = await loadState()

  // The fee source: the newest change output of the last broadcast step, or
  // the funding address's unspent output when nothing has been sent yet.
  let fee: Utxo
  const done = Object.values(state.steps)
  const last = done.length === 0 ? null : done[done.length - 1]!
  if (last != null) {
    const tx = Transaction.fromHex(last.hex)
    if (tx.outputs.length < 2) throw new Error(`the last step ${last.txid} left no change output to pay the next fee from`)
    fee = { tx, vout: 1, key: k.funding }
  } else {
    const unspent = JSON.parse(await woc(`/address/${keyFile.keys.funding.address}/unspent`)) as Array<{ tx_hash: string; tx_pos: number; value: number }>
    if (unspent.length === 0) throw new Error(`nothing to spend at ${keyFile.keys.funding.address}; fund it first`)
    const u = unspent.sort((a, b) => b.value - a.value)[0]!
    const hex = await woc(`/tx/${u.tx_hash}/hex`)
    fee = { tx: Transaction.fromHex(hex), vout: u.tx_pos, key: k.funding }
    console.log(`fee source ${u.tx_hash}:${u.tx_pos} with ${u.value} sat`)
  }

  const startingFee = fee.tx.outputs[fee.vout]!.satoshis!
  const built: Record<string, Transaction> = Object.fromEntries(Object.entries(state.steps).map(([n, s]) => [n, Transaction.fromHex(s.hex)]))

  /** Runs one step unless the state file already has it. */
  async function step(name: string, make: (fee: Utxo) => Promise<Built>): Promise<Transaction> {
    if (built[name] != null) {
      console.log(`${name.padEnd(22)} already broadcast as ${state.steps[name]!.txid}`)
      return built[name]!
    }
    const result = await make(fee)
    const txid = await broadcast(result.tx)
    built[name] = result.tx
    if (result.change != null) fee = result.change
    const size = result.tx.toBinary().length
    console.log(`${name.padEnd(22)} ${txid}  ${size} bytes${dryRun ? '  (not sent)' : ''}`)
    if (!dryRun) {
      state.steps[name] = { txid, hex: result.tx.toHex(), broadcastAt: new Date().toISOString() }
      await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
    }
    return result.tx
  }

  // Controller DID: self-controlled, the one key in both slots.
  const controllerKeys = { subjectKey: pub(k.controller), controllerKey: pub(k.controller) }
  const cIssuance = await step('controller-issuance', (f) => buildIssuance({ keys: controllerKeys, identityCode: IDENTITY_CODE, fee: f }))
  const controllerDid = didFromTxid(cIssuance.id('hex'))
  await step('controller-document', (f) =>
    buildDocument({
      previous: cIssuance,
      signers: [k.controller, k.controller],
      document: didDocument({ did: controllerDid, subjectKey: controllerKeys.subjectKey, extra: { assertionMethod: [`${controllerDid}#subject-key`] } }),
      fee: f,
    }),
  )

  // DID A: two-party, then updated through a funding transaction with a subject key rotation.
  const aKeys = { subjectKey: pub(k.subjectA), controllerKey: pub(k.controller) }
  const aIssuance = await step('a-issuance', (f) => buildIssuance({ keys: aKeys, identityCode: IDENTITY_CODE, fee: f }))
  const aDid = didFromTxid(aIssuance.id('hex'))
  const aDoc1 = await step('a-document-1', (f) =>
    buildDocument({ previous: aIssuance, signers: [k.subjectA, k.controller], document: didDocument({ did: aDid, subjectKey: aKeys.subjectKey, controllerDid }), fee: f }),
  )
  const aFunding = await step('a-funding', (f) => buildFunding({ previous: aDoc1, signer: k.subjectA, fee: f }))
  const aKeys2 = { subjectKey: pub(k.subjectA2), controllerKey: pub(k.controller) }
  await step('a-document-2', (f) =>
    buildDocument({ previous: aFunding, signers: [k.subjectA, k.controller], keys: aKeys2, document: didDocument({ did: aDid, subjectKey: aKeys2.subjectKey, controllerDid }), fee: f }),
  )

  // DID B: two-party, deactivated by its subject.
  const bKeys = { subjectKey: pub(k.subjectB), controllerKey: pub(k.controller) }
  const bIssuance = await step('b-issuance', (f) => buildIssuance({ keys: bKeys, identityCode: IDENTITY_CODE, fee: f }))
  const bDid = didFromTxid(bIssuance.id('hex'))
  const bDoc = await step('b-document', (f) =>
    buildDocument({ previous: bIssuance, signers: [k.subjectB, k.controller], document: didDocument({ did: bDid, subjectKey: bKeys.subjectKey, controllerDid }), fee: f }),
  )
  await step('b-revocation', () => buildRevocation({ previous: bDoc, signer: k.subjectB }))

  const remaining = fee.tx.outputs[fee.vout]?.satoshis ?? 0
  console.log('')
  console.log(`controller  ${controllerDid}`)
  console.log(`a           ${aDid}`)
  console.log(`b           ${bDid}`)
  console.log(`spent ${startingFee - remaining} sat in fees and outputs; ${remaining} sat remain at the funding key`)
  if (dryRun) console.log('dry run: nothing was broadcast')
  else console.log('wait for a block, then: npx tsx scripts/fetch-vectors.ts <name> <issuance-txid> for each chain')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
