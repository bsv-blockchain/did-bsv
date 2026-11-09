import http from 'node:http'
import { ChainUnavailable, type ChainBackend } from './chain.js'
import { resolve } from './resolve.js'
import { VERSION } from './index.js'
import type { DidResolutionResult, ResolutionStatus } from './types.js'

const DID_CONTENT_TYPE = 'application/did+ld+json'
const JSON_CONTENT_TYPE = 'application/json'
const HTML_CONTENT_TYPE = 'text/html; charset=utf-8'
const IDENTIFIERS = '/1.0/identifiers/'
const DOCS_URL = 'https://did-bsv.bsvb.net/'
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
<p>This service resolves <code>did:bsv</code> identifiers, which live as chains of transactions on the BSV blockchain. It implements section 7 of the <a href="${DOCS_URL}spec/did-bsv/">did:bsv method specification</a>; the <a href="${DOCS_URL}">method documentation</a> explains the method, how to verify an identifier by hand and how to run a resolver of your own.</p>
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

type Reply = { status: number; contentType: string; body: unknown }

const failure = (status: ResolutionStatus, error: DidResolutionResult['didResolutionMetadata']['error']): Reply => ({
  status,
  contentType: DID_CONTENT_TYPE,
  body: { didDocument: null, didResolutionMetadata: { error }, didDocumentMetadata: {} } satisfies DidResolutionResult,
})

/**
 * The resolver as an HTTP service, on node:http alone.
 *
 * Routes follow the DIF universal-resolver driver contract, so the service
 * can stand behind a universal resolver unchanged: `GET /1.0/identifiers/{did}`,
 * plus `/1.0/methods` and `/1.0/properties`. `/health` is for the host.
 */
export function createServer(backend: ChainBackend): http.Server {
  return http.createServer(async (req, res) => {
    const started = Date.now()
    const rawPath = req.url ?? '/'
    let url: URL | null = null
    let reply: Reply
    try {
      // Node accepts request targets that WHATWG URL parsing rejects, such as
      // `GET http://[ HTTP/1.1`. That is a client error, not a server fault,
      // and it must never escape this handler as an unhandled rejection.
      try {
        url = new URL(rawPath, 'http://localhost')
      } catch {
        url = null
      }
      reply = url == null ? { status: 400, contentType: JSON_CONTENT_TYPE, body: { error: 'badRequest' } } : await route(req.method ?? 'GET', url, backend)
    } catch (e) {
      // Never let an exception's message or stack reach a client. It goes to
      // the operator's log, with the request that triggered it.
      console.error(JSON.stringify({ level: 'error', path: url?.pathname ?? rawPath, message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined }))
      reply = failure(500, 'internalError')
    }
    const payload = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    res.writeHead(reply.status, {
      'content-type': reply.contentType,
      'content-length': Buffer.byteLength(payload),
      'cache-control': 'no-store',
      ...(reply.status === 405 ? { allow: 'GET' } : {}),
    })
    res.end(payload)
    console.log(JSON.stringify({ level: 'info', method: req.method, path: url?.pathname ?? rawPath, status: reply.status, ms: Date.now() - started }))
  })
}

async function route(method: string, url: URL, backend: ChainBackend): Promise<Reply> {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, contentType: JSON_CONTENT_TYPE, body: { error: 'methodNotAllowed' } }
  const path = url.pathname

  if (path === '/' || path === '') return { status: 200, contentType: HTML_CONTENT_TYPE, body: LANDING }
  if (path === '/health') {
    try {
      return { status: 200, contentType: JSON_CONTENT_TYPE, body: { ok: true, height: await backend.currentHeight() } }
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
    if (did === '') return failure(400, 'invalidDid')
    const resolution = await resolve(did + url.search, backend)
    return { status: resolution.status, contentType: DID_CONTENT_TYPE, body: resolution.result }
  }

  return { status: 404, contentType: JSON_CONTENT_TYPE, body: { error: 'notFound' } }
}
