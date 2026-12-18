import { describe, expect, it } from 'vitest'

import { claimReload, isChunkError, RELOAD_KEY, toReport } from './navegador'

function memory(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }
}

describe('isChunkError', () => {
  it('knows the errors of a tab left on an older version', () => {
    expect(isChunkError(Object.assign(new Error('Loading chunk 4821 failed.'), { name: 'ChunkLoadError' }))).toBe(true)
    expect(isChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/_next/a.js'))).toBe(true)
    expect(isChunkError(new Error('Loading CSS chunk 12 failed'))).toBe(true)
    expect(isChunkError(new TypeError('Importing a module script failed.'))).toBe(true)
  })

  it('leaves real bugs alone', () => {
    expect(isChunkError(new TypeError("Cannot read properties of undefined (reading 'name')"))).toBe(false)
    expect(isChunkError(null)).toBe(false)
  })
})

describe('claimReload', () => {
  it('reloads once a minute at most', () => {
    const s = memory()
    expect(claimReload(s, 1_000_000)).toBe(true)
    expect(s.data.get(RELOAD_KEY)).toBe('1000000')
    expect(claimReload(s, 1_030_000)).toBe(false)
    expect(claimReload(s, 1_061_000)).toBe(true)
  })

  it('does nothing without storage', () => {
    expect(claimReload(null, 1)).toBe(false)
  })
})

describe('toReport', () => {
  it('keeps the path without the query and cuts long text', () => {
    const r = toReport(Object.assign(new Error('x'.repeat(900)), { digest: 'abc' }), 'shell:topbar', '/inbox?c=123')
    expect(r.path).toBe('/inbox')
    expect(r.message).toHaveLength(500)
    expect(r.digest).toBe('abc')
    expect(r.where).toBe('shell:topbar')
  })
})
