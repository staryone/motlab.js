import { test } from 'node:test'
import assert from 'node:assert/strict'

test('core imports outside a browser', async () => {
  assert.equal(typeof globalThis.document, 'undefined')
  await import('../src/index.js')
})
