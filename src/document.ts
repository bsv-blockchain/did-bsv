import { PrivateKey, type PublicKey } from '@bsv/sdk'
import { keyFromJwk } from './script.js'

export const DID_CONTEXT = 'https://www.w3.org/ns/did/v1'
export const JWS_CONTEXT = 'https://w3id.org/security/suites/jws-2020/v1'

type ObjectValue = Record<string, unknown>
const object = (value: unknown): value is ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value)
const bsvDid = (value: unknown): value is string => typeof value === 'string' && /^did:bsv:[0-9a-f]{64}$/.test(value)
const relationships = ['authentication', 'assertionMethod', 'keyAgreement', 'capabilityInvocation', 'capabilityDelegation']

/** Producers reject even unfamiliar key fields before writing to a permanent ledger. */
export function hasPrivateKey(value: unknown): boolean {
  return containsPrivateKey(value, 'produce')
}

const keyPrefix = /^(private|secret)[_-]?key/i
const keyField = /^(private|secret)[_-]?key(?:[_-]?(?:jwk|pem|der|hex|base58|base64(?:url)?|multibase|wif|bytes|raw|pkcs8))?$/i
// Other properties can describe a key without providing a second encoding.
const alternativeKey = /^publicKey(?:Pem|Der|Hex|Base58|Base64(?:Url)?|Multibase|Bytes|Raw|Cose|Gpg|Pgp)?$/i
const privateParameters = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth']

type KeyCheck = 'produce' | 'read'

// RFC 8141 assigned names have a 2 to 32 character namespace and a non-empty name.
const urnName = /^urn:[a-z0-9][a-z0-9-]{0,30}[a-z0-9]:(?!\/)[a-z0-9._~!$&'()*+,;=:@%/-]+$/i

function publicTerm(value: unknown, terms: ObjectValue, mode: KeyCheck): boolean {
  let id = object(value) ? value['@id'] : value
  // Only readers accept URN declarations. A local prefix named "urn" can still expand below.
  if (mode === 'read' && typeof id === 'string' && urnName.test(id) && !/%(?![0-9a-f]{2})/i.test(id)) return true
  // Expand only locally declared HTTP(S) prefixes, without fetching contexts.
  if (typeof id === 'string' && !/^https?:\/\//i.test(id)) {
    const match = /^([a-z_][\w.-]*):([\w.-]+)$/i.exec(id)
    if (!match || !Object.hasOwn(terms, match[1]!)) return false
    const prefix = terms[match[1]!]
    const base = object(prefix) && prefix['@prefix'] === true ? prefix['@id'] : prefix
    if (typeof base !== 'string' || !/[#/]$/.test(base)) return false
    id = base + match[2]
  }
  if (typeof id !== 'string' || !/^https?:\/\/[^\s]+$/i.test(id) || !URL.canParse(id)) return false
  const url = new URL(id)
  return !url.username && !url.password
}

/** Inspect extensions too. Walk iteratively so deep JSON cannot overflow the call stack. */
function containsPrivateKey(value: unknown, mode: KeyCheck): boolean {
  const pending = [{ node: value, context: false }]
  const seen = new Set<object>()
  const seenContexts = new Set<object>()
  while (pending.length > 0) {
    const { node, context } = pending.pop()!
    const visited = context ? seenContexts : seen
    if (node === null || typeof node !== 'object' || visited.has(node)) continue
    if (node instanceof PrivateKey) return true
    visited.add(node)
    if (object(node) && 'kty' in node) {
      const termDefinitions = context && publicTerm(node.kty, node, mode)
      if (node.kty === 'oct' || privateParameters.some(name => name in node && !(termDefinitions && publicTerm(node[name], node, mode)))) return true
    }
    for (const [name, child] of Object.entries(node)) {
      // A context can define a key term without publishing a key. Still scan its contents.
      if (mode === 'produce' && keyPrefix.test(name)) return true
      if (mode === 'read' && keyField.test(name) && !(context && object(node) && publicTerm(child, node, mode))) return true
      if (child !== null && typeof child === 'object') {
        pending.push({ node: child, context: name === '@context' || (context && Array.isArray(node)) })
      }
    }
  }
  return false
}

function methodId(value: unknown, did: string): string | undefined {
  // URL parsers can silently escape invalid URI characters. Check the original spelling.
  if (typeof value !== 'string' || /[^A-Za-z0-9._~!$&'()*+,;=:@/?%#\[\]-]|%(?![0-9a-fA-F]{2})/.test(value)) return
  const hash = value.indexOf('#')
  if (hash !== -1 && (hash === value.length - 1 || value.includes('#', hash + 1))) return
  // Only a host literal can contain raw brackets. The URL parser validates the address.
  const withoutHost = value.replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@\[\]]*@)?\[[a-f0-9:.]+\](?::\d*)?(?=[/?#]|$)/i, '')
  if (/[\[\]]/.test(withoutHost)) return
  if (value.startsWith('#')) return did + value
  if (URL.canParse(value)) return value
}

function methodController(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.startsWith('did:bsv:')) return bsvDid(value)
  return /^did:[a-z0-9]+:(?:[A-Za-z0-9._:-]|%[0-9a-fA-F]{2})+$/.test(value) && !value.endsWith(':')
}

/**
 * Check the local section 4 profile without fetching contexts or trusting a
 * claim of external control. The supplied key comes from the document script.
 */
export function validateDocument(doc: unknown, did: string, subject: PublicKey): boolean {
  if (!object(doc) || !bsvDid(did) || doc.id !== did || containsPrivateKey(doc, 'read')) return false
  const context = doc['@context']
  if (context !== DID_CONTEXT && !(Array.isArray(context) && context[0] === DID_CONTEXT &&
    context.every(c => object(c) || (typeof c === 'string' && URL.canParse(c))))) return false
  if ('controller' in doc) {
    const controllers = Array.isArray(doc.controller) ? doc.controller : [doc.controller]
    if (controllers.length === 0 || !controllers.every(bsvDid)) return false
  }

  const methods = new Map<string, string>()
  const record = (method: unknown): boolean => {
    if (!object(method) || method.type !== 'JsonWebKey2020' || !methodController(method.controller)) return false
    const id = methodId(method.id, did)
    if (id == null || methods.has(id)) return false
    if (Object.keys(method).some(name => alternativeKey.test(name))) return false
    const jwk = method.publicKeyJwk
    if (!object(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'secp256k1' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return false
    try {
      methods.set(id, keyFromJwk({ x: jwk.x, y: jwk.y }))
    } catch {
      return false
    }
    return true
  }

  if (doc.verificationMethod !== undefined && (!Array.isArray(doc.verificationMethod) || !doc.verificationMethod.every(record))) return false
  // Only top-level definitions can be referenced from other relationships.
  const referenceable = new Set(methods.keys())
  if (!Array.isArray(doc.authentication) || doc.authentication.length === 0) return false
  for (const name of relationships) {
    if (!(name in doc)) continue
    const entries = doc[name]
    if (!Array.isArray(entries)) return false
    for (const entry of entries) {
      if (typeof entry === 'string') {
        const id = methodId(entry, did)
        if (id == null || !referenceable.has(id)) return false
      } else if (!record(entry)) return false
    }
    if (name === 'authentication' && ![...methods.values()].includes(subject.toString())) return false
  }
  return true
}
