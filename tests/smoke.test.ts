import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { VERSION } from '../src/index.js'

describe('package', () => {
  it('pins the build and runtime base image to the same digest and ships the licence', () => {
    const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8')
    const stages = [...dockerfile.matchAll(/^FROM (node:[^ ]+@sha256:[a-f0-9]{64})/gm)]
    expect(stages.length).toBe(2)
    expect(stages[0]![1]).toBe(stages[1]![1])
    expect(dockerfile).toContain('COPY package.json LICENSE ./')
  })

  it('uses the package version in the public API and lockfile', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
    expect(VERSION).toBe(manifest.version)
    expect(VERSION).toBe(lock.version)
    expect(VERSION).toBe(lock.packages[''].version)
  })

  it('exports a semantic version', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
