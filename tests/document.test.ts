import { PrivateKey } from '@bsv/sdk'
import { describe, expect, it } from 'vitest'
import { DID_CONTEXT, hasPrivateKey, validateDocument } from '../src/document.js'
import { didDocument, documentLockingScript } from '../src/produce.js'
import { didFromTxid, jwkFor } from '../src/script.js'

const did = didFromTxid('ab'.repeat(32))
const other = didFromTxid('cd'.repeat(32))
const subject = PrivateKey.fromRandom().toPublicKey()
const alternate = PrivateKey.fromRandom().toPublicKey()
const subjectKey = subject.toString()
const base = didDocument({ did, subjectKey })
const method = (base.verificationMethod as Record<string, unknown>[])[0]!
const jwk = jwkFor(subject)
const valid = (changes: object) => validateDocument({ ...base, ...changes }, did, subject)

describe('DID documents', () => {
  it('writes both JSON-LD contexts and accepts the original single context', () => {
    expect(base['@context']).toEqual(['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/suites/jws-2020/v1'])
    expect(valid({})).toBe(true)
    expect(valid({ '@context': 'https://www.w3.org/ns/did/v1', controller: other })).toBe(true)
    expect(valid({ controller: [other] })).toBe(true)
  })

  it('allows additional keys, embedded authentication and local fragment references', () => {
    const secondary = { ...method, id: '#second', publicKeyJwk: jwkFor(alternate) }
    expect(valid({ verificationMethod: [secondary, method], assertionMethod: ['#second'] })).toBe(true)
    expect(valid({ verificationMethod: [secondary], authentication: [method] })).toBe(true)
    expect(valid({ verificationMethod: undefined, authentication: [method] })).toBe(true)
    expect(valid({ authentication: ['#subject-key'] })).toBe(true)
  })

  it('reads public policy extensions without relaxing producer checks on arbitrary extensions', () => {
    const extension = { privateKeyRotationPolicy: 'annual' }
    expect(valid(extension)).toBe(true)
    expect(hasPrivateKey(extension)).toBe(true)
    expect(valid({ verificationMethod: [{ ...method, publicKeyRotationPolicy: 'annual', publicKeyCreated: '2025-01-01' }] })).toBe(true)
    expect(() => didDocument({ did, subjectKey, extra: extension })).toThrow(/private key/)
  })

  it('checks the serialised document for key material introduced by an extension', () => {
    const document = { ...base, extension: { toJSON: () => ({ nested: [{ ...jwk, d: 'redacted' }] }) } }
    expect(hasPrivateKey(document)).toBe(false)
    expect(() => documentLockingScript({ subjectKey, controllerKey: subjectKey }, 'example', document)).toThrow(/private key/)
    expect(() => didDocument({ did, subjectKey, extra: { extension: document.extension } })).toThrow(/private key/)
  })

  it('accepts public inline terms without treating their names as published key material', () => {
    const terms = {
      privateKeyJwk: 'https://w3id.org/security#privateKeyJwk',
      secretKeyMultibase: { '@id': 'https://w3id.org/security#secretKeyMultibase' },
    }
    expect(valid({ '@context': [DID_CONTEXT, terms] })).toBe(true)
    expect(valid({ extension: terms })).toBe(false)
  })

  it('reads inline URN declarations without relaxing producer or extension checks', () => {
    for (const terms of [
      { privateKeyJwk: 'urn:example:privateKeyJwk', secretKeyMultibase: { '@id': 'URN:ex-1:keys/a%20b' } },
      { kty: 'urn:example:kty', d: { '@id': 'urn:example:d' } },
      { kty: 'https://example.org/kty', d: 'urn:example:d' },
    ]) {
      const context = { '@context': [DID_CONTEXT, terms] }
      expect(valid(context)).toBe(true)
      expect(valid({ extension: terms })).toBe(false)
      expect(hasPrivateKey(context)).toBe(true)
      expect(() => documentLockingScript({ subjectKey, controllerKey: subjectKey }, 'example', { ...base, ...context })).toThrow(/private key/)
    }
  })

  it('still expands a locally declared HTTP prefix named urn', () => {
    const terms = { urn: 'https://example.org/#', privateKeyJwk: 'urn:privateKeyJwk' }
    expect(valid({ '@context': [DID_CONTEXT, terms] })).toBe(true)
  })

  it('requires a URN namespace and a correctly escaped name in an inline declaration', () => {
    const context = (privateKeyJwk: string) => ({ '@context': [DID_CONTEXT, { privateKeyJwk }] })
    expect(valid(context('urn:ab:x'))).toBe(true)
    expect(valid(context(`urn:${'a'.repeat(32)}:%20`))).toBe(true)
    for (const id of [
      'urn:missing', 'urn:x:name', 'urn:-ab:x', 'urn:ab-:x', `urn:${'a'.repeat(33)}:x`,
      'urn:ab:', 'urn:ab:/x', 'urn:ab:bad value', 'urn:ab:bad%Z', 'urn:ab:bad%22%', 'urn:ab:bad|value',
    ]) expect(valid(context(id))).toBe(false)
  })

  it('distinguishes inline JWK term declarations from private key parameters', () => {
    const terms = { kty: 'https://example.org/kty', d: { '@id': 'https://example.org/d' } }
    const context = { '@context': [DID_CONTEXT, terms] }
    expect(valid(context)).toBe(true)
    expect(hasPrivateKey(context)).toBe(false)
    expect(valid({ extension: terms })).toBe(false)
  })

  it('reads compact public term definitions only for locally declared public prefixes', () => {
    const terms = { privateKeyJwk: 'sec:privateKeyJwk', kty: 'sec:kty', d: 'sec:d' }
    const context = (sec: unknown) => ({ '@context': [DID_CONTEXT, { sec, ...terms }] })
    expect(valid(context({ '@id': 'https://w3id.org/security#', '@prefix': true }))).toBe(true)
    expect(valid(context('https://w3id.org/security#'))).toBe(true)
    expect(valid(context({ '@id': 'https://w3id.org/security#', '@prefix': false }))).toBe(false)
    expect(valid(context('data:text/plain,redacted'))).toBe(false)
    expect(valid(context(undefined))).toBe(false)
    expect(valid({ extension: { sec: 'https://w3id.org/security#', ...terms } })).toBe(false)
  })

  it.each([
    { extension: [{ secret_key_hex: 'redacted' }] },
    { extension: JSON.parse('{"private\\u004beyPem":"redacted"}') },
    { extension: { nested: [{ kty: 'oct', k: 'redacted' }] } },
    { extension: { kty: 'RSA', qi: 'redacted' } },
    { privateKeyRotationPolicy: { keys: [{ ...jwk, d: 'redacted' }] } },
    { '@context': [DID_CONTEXT, { privateKeyJwk: 'redacted' }] },
    { '@context': [DID_CONTEXT, { privateKeyJwk: 'data:text/plain,redacted' }] },
    { '@context': [DID_CONTEXT, { kty: 'urn:example:kty', d: 'redacted' }] },
    { '@context': [DID_CONTEXT, { privateKeyJwk: { '@id': 'urn:example:key', ...jwk, d: 'redacted' } }] },
    { '@context': [DID_CONTEXT, { kty: 'https://example.org/kty', d: 'redacted' }] },
    { '@context': [DID_CONTEXT, { kty: 'EC', d: 'https://example.org/d' }] },
    { '@context': [DID_CONTEXT, { kty: 'https://example.org/kty', d: { '@id': 'https://example.org/d', ...jwk, d: 'redacted' } }] },
    { '@context': [DID_CONTEXT, { nested: { '@context': { ...jwk, d: 'redacted' } } }] },
    { '@context': [DID_CONTEXT, { privateKeyJwk: { '@id': 'https://example.org/key', ...jwk, d: 'redacted' } }] },
  ])('rejects private material in nested values or inline terms %#', (changes) => {
    expect(valid(changes)).toBe(false)
    expect(hasPrivateKey(changes)).toBe(true)
  })

  it.each(['#a|b', '#[a]', '#a\\b', '#a\nb', '#a%2', '#a#b', '#'])('rejects invalid URI fragments %j', (fragment) => {
    for (const id of [fragment, did + fragment]) {
      expect(valid({ verificationMethod: [{ ...method, id }], authentication: [id] })).toBe(false)
    }
  })

  it('accepts percent-encoded octets and reserved fragment characters', () => {
    const id = "#a%7Cb!$&'()*+,;=:@/?"
    expect(valid({ verificationMethod: [{ ...method, id }], authentication: [did + id] })).toBe(true)
  })

  it.each([
    ['https://[2001:db8::1]:8443/key#id', true],
    ['https://example.org/a%5Bb%5D', true],
    ['https://example.org/a[b]', false],
    ['https://example.org/key?name=[a]', false],
    ['https://[::1]/[a]', false],
    ['https://[user]@example.org/key', false],
    ['https://[::1]@example.org/key', false],
    ['https://[::1]:80@example.org/key', false],
    ['https://[invalid]/key', false],
    ['urn:example:[key]', false],
  ] as const)('permits raw brackets only in host literals for %s', (id, expected) => {
    expect(valid({ verificationMethod: [{ ...method, id }], authentication: [id] })).toBe(expected)
  })

  it('requires the subject in verificationMethod or authentication and keeps embedded keys local', () => {
    const secondary = { ...method, id: '#second', publicKeyJwk: jwkFor(alternate) }
    expect(valid({ verificationMethod: [secondary], authentication: ['#second'], assertionMethod: [method] })).toBe(false)
    expect(valid({ authentication: [secondary], keyAgreement: ['#second'] })).toBe(false)
  })

  it.each([
    { id: other }, { '@context': undefined }, { '@context': ['https://example.org/', 'https://www.w3.org/ns/did/v1'] },
    { controller: 'did:bsv:wrong' }, { controller: [] }, { controller: [other, false] },
    { authentication: null }, { authentication: [] }, { authentication: ['#absent'] },
    { verificationMethod: undefined }, { verificationMethod: [method, { ...method, publicKeyJwk: jwkFor(alternate) }] },
    { authentication: [{ ...method, publicKeyJwk: jwkFor(alternate) }] },
    { assertionMethod: ['#absent'] }, { capabilityInvocation: [{}] }, { keyAgreement: [false] },
    { extension: [{ privateKeyJwk: {} }] }, { nested: { kty: 'EC', d: 'redacted' } },
  ])('rejects a broken profile %#', (changes) => {
    expect(valid(changes)).toBe(false)
  })

  it.each([
    { id: null }, { controller: 'wrong' }, { type: 'OtherKey' }, { publicKeyJwk: jwkFor(alternate) },
    { publicKeyJwk: { ...jwk, x: 'invalid' } }, { publicKeyJwk: { ...jwk, y: jwkFor(alternate).y } },
    { publicKeyJwk: { ...jwk, kty: 'RSA' } }, { publicKeyJwk: { ...jwk, crv: 'P-256' } },
    { publicKeyJwk: { ...jwk, d: 'redacted' } }, { publicKeyMultibase: 'conflicting-key' },
    { publicKeyPem: 'conflicting-key' }, { publicKeyHex: 'conflicting-key' }, { publicKeyBase58: 'conflicting-key' },
    { publicKeyRotationPolicy: { ...jwk, d: 'redacted' } },
  ])('rejects a malformed method %#', (changes) => {
    expect(valid({ verificationMethod: [{ ...method, ...changes }] })).toBe(false)
  })

  it('keeps extensions from overwriting the core document or adding private keys', () => {
    for (const property of ['id', '@context', 'controller', 'verificationMethod', 'authentication', 'privateKeyBase58']) {
      expect(() => didDocument({ did, subjectKey, extra: { [property]: 'other' } })).toThrow()
    }
    expect(() => didDocument({ did, subjectKey, controllerDid: 'wrong' })).toThrow()
    expect(() => didDocument({ did, subjectKey, extra: { nested: [PrivateKey.fromRandom()] } })).toThrow()
    expect(() => didDocument({ did, subjectKey, extra: { toJSON: () => ({}) } })).toThrow()
    expect(() => didDocument({ did, subjectKey, extra: { service: [{ privateKeyJwk: {} }] } })).toThrow()
  })
})
