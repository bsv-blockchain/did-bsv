import http from 'node:http'
import { ChainUnavailable, type ChainBackend } from './chain.js'
import { resolve } from './resolve.js'
import { parseDid } from './script.js'
import { VERSION } from './index.js'
import type { DidResolutionResult, Resolution, ResolutionStatus } from './types.js'

const DID_CONTENT_TYPE = 'application/did+ld+json'
const RESULT_TYPE = 'application/did-resolution'
const JSON_CONTENT_TYPE = 'application/json'
const HTML_CONTENT_TYPE = 'text/html; charset=utf-8'
const IDENTIFIERS = '/1.0/identifiers/'
const DOCS_URL = 'https://bsvblockchain.com/docs/did/'
const EXAMPLE_DID = 'did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2'

/**
 * The root page, for a person who opens the service in a browser. Everything
 * a client needs is on the three paths below; this page only points at them
 * and at the method's documentation.
 */
const LANDING = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>did:bsv resolver</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 42rem; margin: 3rem auto; padding: 0 1rem; color: #222; background: #fff; }
  code { font-size: 0.95em; }
  @media (prefers-color-scheme: dark) { body { color: #ddd; background: #111; } a { color: #8ab4f8; } }
</style>
</head>
<body>
<h1>did:bsv resolver</h1>
<p>This service resolves <code>did:bsv</code> identifiers, which live as chains of transactions on the BSV blockchain. It implements section 7 of the <a href="${DOCS_URL}">did:bsv method specification</a>; the <a href="${DOCS_URL}overview/">method documentation</a> explains the method, how to verify an identifier by hand and how to run a resolver of your own.</p>
<h2>Endpoints</h2>
<ul>
<li><code>GET /1.0/identifiers/{did}</code>, for example <a href="/1.0/identifiers/${EXAMPLE_DID}">${EXAMPLE_DID}</a></li>
<li><code>GET /1.0/methods</code> and <code>GET /1.0/properties</code>, for universal resolver routing</li>
<li><code>GET /health</code>, the chain height the service currently sees</li>
</ul>
<p>Reference resolver version ${VERSION}.</p>
</body>
</html>
`

type Reply = {
  status: number
  contentType: string
  body: unknown
  optionError?: 'FEATURE_NOT_SUPPORTED' | 'INVALID_OPTIONS'
}

const failure = (status: ResolutionStatus, error: DidResolutionResult['didResolutionMetadata']['error']): Reply => ({
  status,
  contentType: DID_CONTENT_TYPE,
  body: { didDocument: null, didResolutionMetadata: { error }, didDocumentMetadata: {} } satisfies DidResolutionResult,
})

/**
 * The resolver as an HTTP service, on node:http alone.
 *
 * Supports the method interface and an opt-in DIF driver response.
 * Health checks consult the chain source without walking a DID history.
 */
export function createServer(backend: ChainBackend): http.Server {
  // No completed answer survives the request. Even a versioned result can
  // acquire a deactivation flag between two reads.
  const pending = new Map<string, Promise<Resolution>>()
  const lookup = (did: string): Promise<Resolution> => {
    const existing = pending.get(did)
    if (existing) return existing
    const request = resolve(did, backend).finally(() => pending.delete(did))
    pending.set(did, request)
    return request
  }
  return http.createServer(async (req, res) => {
    const started = Date.now()
    const rawPath = req.url ?? '/'
    let url: URL | null = null
    let reply: Reply
    let payload: string
    const negotiate = (response: Reply) => response.contentType === DID_CONTENT_TYPE && wantsResult(req.headers.accept)
      ? asResult(response, req.headers['x-did-bsv-profile'] === 'dif')
      : response
    try {
      // Node accepts request targets that WHATWG URL parsing rejects, such as
      // `GET http://[ HTTP/1.1`. That is a client error, not a server fault,
      // and it must never escape this handler as an unhandled rejection.
      try {
        url = new URL(rawPath, 'http://localhost')
      } catch {
        url = null
      }
      reply = negotiate(url == null
        ? { status: 400, contentType: JSON_CONTENT_TYPE, body: { error: 'badRequest' } }
        : await route(req.method ?? 'GET', url, backend, lookup))
      payload = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    } catch {
      // The upstream error may contain a request URL or credentials.
      console.error(JSON.stringify({ level: 'error', message: 'Resolver request failed' }))
      reply = negotiate(failure(500, 'internalError'))
      payload = JSON.stringify(reply.body)
    }
    res.writeHead(reply.status, {
      'content-type': reply.contentType,
      'content-length': Buffer.byteLength(payload),
      'cache-control': 'no-store',
      ...(backend.network ? { 'x-did-bsv-network': backend.network } : {}),
      ...(url?.pathname.startsWith(IDENTIFIERS) ? { vary: 'Accept, X-DID-BSV-Profile' } : {}),
      ...(reply.status === 405 ? { allow: 'GET, HEAD' } : {}),
    })
    res.end(payload)
    const routeName = url?.pathname.startsWith(IDENTIFIERS) ? 'resolve' : url?.pathname === '/health' ? 'health' : 'other'
    console.log(JSON.stringify({ level: 'info', method: req.method, route: routeName, status: reply.status, ms: Date.now() - started }))
  })
}

async function route(method: string, url: URL, backend: ChainBackend, lookup: (did: string) => Promise<Resolution>): Promise<Reply> {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, contentType: JSON_CONTENT_TYPE, body: { error: 'methodNotAllowed' } }
  const path = url.pathname

  if (path === '/' || path === '') return { status: 200, contentType: HTML_CONTENT_TYPE, body: LANDING }
  if (path === '/health') {
    try {
      return { status: 200, contentType: JSON_CONTENT_TYPE, body: { ok: true, height: await (backend.forRequest?.(AbortSignal.timeout(15_000)) ?? backend).currentHeight() } }
    } catch (e) {
      if (e instanceof ChainUnavailable) return { status: 503, contentType: JSON_CONTENT_TYPE, body: { ok: false, error: 'serviceUnavailable' } }
      throw e
    }
  }
  if (path === '/1.0/methods') return { status: 200, contentType: JSON_CONTENT_TYPE, body: ['bsv'] }
  if (path === '/1.0/properties') return { status: 200, contentType: JSON_CONTENT_TYPE, body: {} }

  if (path.startsWith(IDENTIFIERS)) {
    // The DID may arrive percent-encoded (did%3Absv%3A…) or plain. Its own
    // query, such as versionId, rides on the request URL's search part.
    let did: string
    try {
      did = decodeURIComponent(path.slice(IDENTIFIERS.length))
    } catch {
      return failure(400, 'invalidDid')
    }
    if (did === '' || (url.search && /[?#]/.test(did))) return failure(400, 'invalidDid')
    const target = did + url.search
    const { status, result } = await lookup(target)
    const reply: Reply = { status, contentType: DID_CONTENT_TYPE, body: result }
    if (status === 400) {
      const [bare, query] = target.split('#', 1)[0]!.split('?', 2)
      if (query && 'txid' in parseDid(bare!)) {
        reply.optionError = new URLSearchParams(query).has('versionTime') ? 'FEATURE_NOT_SUPPORTED' : 'INVALID_OPTIONS'
      }
    }
    return reply
  }

  return { status: 404, contentType: JSON_CONTENT_TYPE, body: { error: 'notFound' } }
}

/** Opt in explicitly. Wildcards keep the established method response. */
function wantsResult(accept = ''): boolean {
  let best = 0
  let selected = false
  for (const range of accept.toLowerCase().split(',')) {
    const [type, ...params] = range.split(';').map(part => part.trim())
    if (type !== RESULT_TYPE && type !== DID_CONTENT_TYPE) continue
    const weight = Number(params.find(p => p.startsWith('q='))?.slice(2) ?? 1)
    if (weight > best && weight <= 1) {
      best = weight
      selected = type === RESULT_TYPE
    }
  }
  return selected
}

const problems = {
  invalidDid: 'INVALID_DID',
  methodNotSupported: 'METHOD_NOT_SUPPORTED',
  notFound: 'NOT_FOUND',
  invalidDidData: 'INVALID_DID_DOCUMENT',
  serviceUnavailable: 'INTERNAL_ERROR',
  internalError: 'INTERNAL_ERROR',
} as const

/** The DID Resolution result media type has distinct deactivation and error rules. */
function asResult(reply: Reply, dif: boolean): Reply {
  const { didDocument, didDocumentMetadata, didResolutionMetadata } = reply.body as DidResolutionResult
  const { error, contentType, ...rest } = didResolutionMetadata
  const metadata = { ...rest, retrieved: new Date().toISOString() }
  const result = (status: number, document: typeof didDocument, resolution: object): Reply => ({
    status, contentType: RESULT_TYPE + '; charset=utf-8',
    body: { didDocument: document, didDocumentMetadata, didResolutionMetadata: resolution },
  })
  if (didDocumentMetadata.deactivated || error === 'deactivated') {
    // DIF's Java driver treats a null document as an unknown DID. Retain
    // the document only for operators explicitly selecting that profile.
    return dif ? result(410, didDocument, { ...metadata, contentType }) : result(410, null, metadata)
  }
  if (!error) return result(200, didDocument, { ...metadata, contentType })
  const type = reply.optionError ?? problems[error]
  let status = reply.status
  if (type === 'FEATURE_NOT_SUPPORTED') status = 501
  if (status === 502 || status === 503) status = 500
  // The DIF driver otherwise maps URI-valued errors to 500.
  return result(status, null, { ...metadata, ...(dif ? { _http_code: status } : {}), error: { type: 'https://www.w3.org/ns/did#' + type } })
}
