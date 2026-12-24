import http from 'node:http'
import { ChainUnavailable, type ChainBackend } from './chain.js'
import { resolve } from './resolve.js'
import { parseDid } from './script.js'
import { resolverPage } from './landing.js'
import type { DidResolutionResult, Resolution, ResolutionStatus } from './types.js'

const DID_CONTENT_TYPE = 'application/did+ld+json'
const RESULT_TYPE = 'application/did-resolution'
const JSON_CONTENT_TYPE = 'application/json'
const HTML_CONTENT_TYPE = 'text/html; charset=utf-8'
const IDENTIFIERS = '/1.0/identifiers/'
const SHORT_DID = /^\/did(?::|%3[aA])bsv(?::|%3[aA])[0-9a-f]{64}$/

type Reply = {
  status: number
  contentType: string | null
  body: unknown
  optionError?: 'FEATURE_NOT_SUPPORTED' | 'INVALID_OPTIONS'
}

function isPublicApi(path: string): boolean {
  return path.startsWith(IDENTIFIERS) || path === '/1.0/methods' || path === '/1.0/properties'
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
        // Keep printed links stable while sharing query handling, headers and validation with the API.
        if (SHORT_DID.test(url.pathname)) url.pathname = IDENTIFIERS + url.pathname.slice(1)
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
    const api = url !== null && isPublicApi(url.pathname)
    res.writeHead(reply.status, {
      ...(reply.contentType ? { 'content-type': reply.contentType, 'content-length': Buffer.byteLength(payload) } : {}),
      'cache-control': 'no-store',
      ...(backend.network ? { 'x-did-bsv-network': backend.network } : {}),
      ...(url?.pathname.startsWith(IDENTIFIERS) ? { vary: 'Accept, X-DID-BSV-Profile' } : {}),
      ...(reply.status === 405 || reply.status === 204 ? { allow: api ? 'GET, HEAD, OPTIONS' : 'GET, HEAD' } : {}),
      // Public reads use the same policy for every origin, including error responses.
      ...(api && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') ? {
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'X-DID-BSV-Network',
      } : {}),
      ...(reply.status === 204 ? {
        'access-control-allow-methods': 'GET, HEAD',
        'access-control-allow-headers': 'Accept, X-DID-BSV-Profile',
      } : {}),
    })
    res.end(payload)
    const routeName = url?.pathname.startsWith(IDENTIFIERS) ? 'resolve' : url?.pathname === '/health' ? 'health' : 'other'
    console.log(JSON.stringify({ level: 'info', method: req.method, route: routeName, status: reply.status, ms: Date.now() - started }))
  })
}

async function route(method: string, url: URL, backend: ChainBackend, lookup: (did: string) => Promise<Resolution>): Promise<Reply> {
  const path = url.pathname
  if (method === 'OPTIONS' && isPublicApi(path)) return { status: 204, contentType: null, body: '' }
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, contentType: JSON_CONTENT_TYPE, body: { error: 'methodNotAllowed' } }

  if (path === '/' || path === '') return { status: 200, contentType: HTML_CONTENT_TYPE, body: resolverPage(backend.network) }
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
