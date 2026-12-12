import type { DidKeys } from './produce.js'

export function sameKeys(a: DidKeys, b: DidKeys): boolean {
  return a.subjectKey === b.subjectKey && a.controllerKey === b.controllerKey
}

/** A verified one-of-two signer may hand over only their own slot at funding. */
export function authorisedFunding(previous: DidKeys, funding: DidKeys, signer: string): boolean {
  if (sameKeys(previous, funding)) return true
  if (previous.subjectKey === funding.subjectKey) return signer === previous.controllerKey
  if (previous.controllerKey === funding.controllerKey) return signer === previous.subjectKey
  return false
}
