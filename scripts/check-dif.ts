/** Run the actual DIF HTTP driver against the three public examples. See docs/dif.md. */
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { FixtureBackend } from '../src/chain/fixture.js'
import { createServer } from '../src/http.js'
import { loadVectors } from '../tests/helpers/vectors.js'

const image = 'universalresolver/uni-resolver-web@sha256:ac9b083a39bc51e3d639a4b0a7d5c9868b32aa6cfb22c074cc3f516a0fb62fdb'
const vectors = await loadVectors()
const example = (name: string) => vectors.find(v => v.name === 'mainnet-' + name)!
const active = example('updated')
const revoked = example('deactivated')
const controller = example('controller')
const stop = new AbortController()

async function check(base: string) {
  const url = new URL(base)
  assert(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) &&
    !url.username && !url.password && !url.search && !url.hash, 'expected a loopback HTTP URL')

  // Distinguish the document version from the evidence transaction on a revocation.
  const first = active.chain[1]!.txid
  const last = revoked.chain[1]!.txid
  const cases = [
    ['controller', controller, '', 200, controller.chain[1]!.txid, 1],
    ['active', active, '', 200, active.chain[3]!.txid, 3],
    ['historical', active, '?versionId=' + first, 200, first, 1],
    ['deactivated', revoked, '', 410, last, 2],
    ['deactivated history', revoked, '?versionId=' + last, 410, last, 1],
    ['missing version', active, '?versionId=' + active.chain[0]!.txid, 404, 'NOT_FOUND', null],
    ['unsupported time', active, '?versionTime=2026-11-08T02:48:34Z', 501, 'FEATURE_NOT_SUPPORTED', null],
  ] as const

  for (const [label, vector, query, status, expected, evidence] of cases) {
    const path = '/1.0/identifiers/' + encodeURIComponent(vector.did) + query
    const response = await fetch(base.replace(/\/+$/, '') + path, {
      headers: { Accept: 'application/did-resolution' }, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(35_000)]),
    })
    assert.equal(response.status, status, label + ' status')
    assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/did-resolution', label + ' media type')
    const { didDocument, didResolutionMetadata, didDocumentMetadata } = await response.json()
    if (evidence === null) {
      assert.equal(didDocument, null, label + ' unexpected document')
      assert.equal(didResolutionMetadata.error?.type, 'https://www.w3.org/ns/did#' + expected, label + ' error')
    } else {
      assert.equal(didDocument?.id, vector.did, label + ' identifier')
      assert.equal(didResolutionMetadata.error, undefined, label + ' unexpected resolution error')
      assert.equal(didDocumentMetadata.versionId, expected, label + ' version')
      assert.equal(didDocumentMetadata.deactivated ?? false, status === 410, label + ' deactivation')
      assert.equal(didDocumentMetadata.method?.transaction_id, vector.chain[evidence]!.txid, label + ' transaction')
    }
    console.log('DIF', label, response.status)
  }
}

const run = promisify(execFile)
const docker = async (...args: string[]) => (await run('docker', args, { timeout: 30_000 })).stdout.trim()

async function withDocker() {
  const fixture = createServer(new FixtureBackend(vectors))
  const name = 'did-bsv-dif-' + randomUUID()
  await new Promise<void>((ready, reject) => fixture.once('error', reject).listen(0, '127.0.0.1', ready))
  try {
    const { port } = fixture.address() as AddressInfo
    const config = { uniresolver: { drivers: [{
      pattern: '^(did:bsv:.+)$', url: `http://host.docker.internal:${port}/`,
      supportsOptions: true, httpHeaders: { 'X-DID-BSV-Profile': 'dif' },
    }] } }
    await docker('run', '--pull=never', '--rm', '--detach', '--name', name, '--publish', '127.0.0.1::8080',
      '--env', 'SPRING_APPLICATION_JSON=' + JSON.stringify(config), image)
    const base = 'http://' + await docker('port', name, '8080/tcp')
    const deadline = Date.now() + 30_000
    while (true) {
      stop.signal.throwIfAborted()
      const ready = await fetch(base + '/1.0/methods', { redirect: 'error', signal: AbortSignal.timeout(1_000) }).catch(() => null)
      if (ready?.ok) {
        await ready.body?.cancel()
        break
      }
      if (Date.now() >= deadline) throw new Error('DIF startup timed out')
      await delay(250)
    }
    await check(base)
  } finally {
    fixture.close()
    fixture.closeAllConnections()
    await docker('rm', '--force', name)
  }
}

const abort = () => stop.abort()
process.on('SIGINT', abort)
process.on('SIGTERM', abort)
try {
  if (process.argv.length === 2) await withDocker()
  else if (process.argv.length === 3) await check(process.argv[2]!)
  else throw new Error('usage: npm run check:dif -- [loopback-url]')
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : 'DIF check failed. Check the local endpoint or pinned image in docs/dif.md.')
  process.exitCode = 1
}
