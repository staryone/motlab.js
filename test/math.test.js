import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clamp, lerp, prog, at } from '../src/index.js'

test('clamp defaults to 0..1', () => {
  assert.equal(clamp(-2), 0)
  assert.equal(clamp(0.3), 0.3)
  assert.equal(clamp(7), 1)
  assert.equal(clamp(7, 0, 10), 7)
})

test('lerp extrapolates outside 0..1', () => {
  assert.equal(lerp(10, 20, 0.5), 15)
  assert.equal(lerp(10, 20, 2), 30)
})

test('prog is clamped progress between two times', () => {
  assert.equal(prog(0.5, 1, 2), 0)
  assert.equal(prog(1.5, 1, 2), 0.5)
  assert.equal(prog(9, 1, 2), 1)
})

test('at reads constants and functions of time', () => {
  assert.equal(at(4, 1), 4)
  assert.equal(at(t => t * 2, 3), 6)
  assert.deepEqual(at([1, 2], 9), [1, 2])
})
