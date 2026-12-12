export const VERSION = '0.2.1'

// The reader: parse identifiers and the four DID output scripts, and the
// signing digest of section 3.5.
export * from './script.js'
// The producer: build and sign the four transaction kinds.
export * from './produce.js'
export * from './document.js'
// The resolver and its chain backend interface.
export * from './resolve.js'
export * from './chain.js'
export * from './types.js'
export { WhatsOnChainBackend, type WhatsOnChainOptions, type WhatsOnChainNetwork } from './chain/whatsonchain.js'
export { FixtureBackend } from './chain/fixture.js'
