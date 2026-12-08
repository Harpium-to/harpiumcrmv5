import assert from 'node:assert/strict'
import { test } from 'node:test'

import { makeCipher, sameSecret } from './cripto.js'

test('seal and open round-trip; tampering fails', () => {
  const c = makeCipher('0'.repeat(64))
  const sealed = c.seal('{"a":1}')
  assert.ok(sealed.startsWith('v1:'))
  assert.equal(c.open(sealed), '{"a":1}')
  const bad = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA')
  assert.throws(() => c.open(bad))
})

test('the key must be 32 bytes', () => {
  assert.throws(() => makeCipher('short'))
})

test('sameSecret', () => {
  assert.equal(sameSecret('a', 'a'), true)
  assert.equal(sameSecret('a', 'b'), false)
})
