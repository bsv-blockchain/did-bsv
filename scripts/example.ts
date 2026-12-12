/** Dry run only. No network requests, persistent keys or signed transaction output. */
import { readFileSync } from 'node:fs'
import { MerklePath, P2PKH, PrivateKey, Transaction, UnlockingScript } from '@bsv/sdk'
import {
  buildDocument, buildFunding, buildIssuance, buildRevocation, didDocument, didFromTxid,
  finaliseDocument, FixtureBackend, prepareDocument, resolve, signDocument, type Utxo,
} from '../src/index.js'
import type { FixtureTransaction } from '../src/chain/fixture.js'

function offlineCoins(): Utxo {
  const key = PrivateKey.fromRandom()
  const tx = new Transaction()
  tx.addInput({ sourceTXID: '11'.repeat(32), sourceOutputIndex: 0, unlockingScript: new UnlockingScript([]) })
  tx.addOutput({ lockingScript: new P2PKH().lock(key.toPublicKey().toHash() as number[]), satoshis: 20_000 })
  tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), 1)
  return { key, tx, vout: 0 }
}

function testnetCoins(): Utxo {
  if (process.stdin.isTTY) throw new Error('expected piped input')
  const { wif, beef, vout } = JSON.parse(readFileSync(0, 'utf8'))
  const key = PrivateKey.fromWif(wif)
  const tx = Transaction.fromHexBEEF(beef)
  if (key.toWif([0xef]) !== wif || tx.merklePath == null || !Number.isSafeInteger(vout) || vout < 0) {
    throw new Error('invalid testnet input')
  }
  return { key, tx, vout }
}

async function example(fee: Utxo) {
  const subject = PrivateKey.fromRandom()
  const controller = PrivateKey.fromRandom()
  const keys = { subjectKey: subject.toPublicKey().toString(), controllerKey: controller.toPublicKey().toString() }
  const issuance = await buildIssuance({ fee, keys, identityCode: 'example' })
  const did = didFromTxid(issuance.tx.id('hex'))
  const first = await prepareDocument({
    previous: issuance.tx,
    document: didDocument({ did, subjectKey: keys.subjectKey }),
    fee: issuance.change!,
  })

  // Each signer gets only the transaction bytes and independently reviews the proposal.
  const request = { tx: first.tx.toHex(), previous: issuance.tx.toHex() }
  function approve(signer: PrivateKey) {
    return signDocument({ tx: Transaction.fromHex(request.tx), previous: Transaction.fromHex(request.previous), did, signer })
  }
  finaliseDocument({ tx: first.tx, previous: issuance.tx, did, signatures: [approve(subject), approve(controller)] })

  const funding = await buildFunding({ previous: first.tx, signer: subject, fee: first.change! })
  const replacement = PrivateKey.fromRandom()
  const rotated = { ...keys, subjectKey: replacement.toPublicKey().toString() }
  const update = await buildDocument({
    previous: funding.tx, keys: rotated, signers: [subject, controller],
    document: didDocument({ did, subjectKey: rotated.subjectKey }), fee: funding.change!,
  })
  const revoked = await buildRevocation({ previous: update.tx, signer: replacement })

  // Exercise the resolver locally with synthetic blocks. Validate scripts before
  // adding simulated proof data, which would otherwise bypass script checks.
  const chain: FixtureTransaction[] = []
  async function record(tx: Transaction) {
    if (!await tx.verify('scripts only')) throw new Error('script verification failed')
    const txid = tx.id('hex')
    const height = chain.length + 2
    const copy = Transaction.fromHex(tx.toHex())
    copy.merklePath = new MerklePath(height, [[{ offset: 0, hash: 'aa'.repeat(32) }, { offset: 1, hash: txid, txid: true }]])
    if (chain.length) chain.at(-1)!.spentBy = txid
    chain.push({ txid, beef: copy.toHexBEEF(), block: { hash: txid, height, time: 1_700_000_000 + height * 600 }, spentBy: null })
  }
  async function show(label: string, expected: number, version: Transaction, flags: { deactivated?: boolean; pendingUpdate?: boolean; versionId?: string } = {}) {
    const { deactivated = false, pendingUpdate = false, versionId } = flags
    const { status, result } = await resolve(did, new FixtureBackend([{ chain }]), { versionId })
    const meta = result.didDocumentMetadata
    if (status !== expected || result.didDocument?.id !== did || meta.versionId !== version.id('hex') ||
        !!meta.deactivated !== deactivated || !!meta.pendingUpdate !== pendingUpdate) throw new Error('unexpected resolution')
    console.log(label, status, 'version', meta.versionId, 'deactivated', deactivated, 'pendingUpdate', pendingUpdate)
  }
  console.log('Simulated DID', did)
  await record(issuance.tx)
  const issued = await resolve(did, new FixtureBackend([{ chain }]))
  if (issued.status !== 404 || issued.result.didDocument !== null ||
      issued.result.didResolutionMetadata.reason !== 'issuedWithoutDocument') throw new Error('unexpected issuance status')
  console.log('Issued', issued.status, issued.result.didResolutionMetadata.reason)
  await record(first.tx)
  await show('Created', 200, first.tx)
  await record(funding.tx)
  await show('Funded', 200, first.tx, { pendingUpdate: true })
  await record(update.tx)
  await show('Updated', 200, update.tx)
  await record(revoked.tx)
  await show('Deactivated', 410, update.tx, { deactivated: true })
  await show('Historical', 200, first.tx, { deactivated: true, versionId: first.tx.id('hex') })
}

const args = process.argv.slice(2)
const testnet = args[0] === '--testnet'
if (args.length > (testnet ? 1 : 0)) {
  console.error('Usage: npm run example [-- --testnet]')
  process.exitCode = 1
} else {
  try {
    console.log(testnet ? 'Testnet dry run' : 'Offline simulation', '(no broadcast)')
    await example(testnet ? testnetCoins() : offlineCoins())
  } catch (error) {
    // An SDK or JSON error can contain user input. Keep wallet details off the console.
    console.error(testnet ? 'Check the testnet WIF, mined BEEF, output index and available funds.' : error)
    process.exitCode = 1
  }
}
