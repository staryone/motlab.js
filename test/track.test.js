import { test } from 'node:test'
import assert from 'node:assert/strict'
import { track, key, ease } from '../src/index.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`)

test('hits every key and is linear between them by default', () => {
  const y = track([[0, 0], [1, 100], [3, 0]])
  assert.equal(y(0), 0)
  assert.equal(y(1), 100)
  assert.equal(y(3), 0)
  assert.equal(y(0.25), 25)
  assert.equal(y(2), 50)
})

test('the ease on a key shapes the segment that ends at it', () => {
  const y = track([[0, 0], [1, 100, ease.inQuad], [2, 0]])
  assert.equal(y(0.5), 25)
  assert.equal(y(1.5), 50)
})

test('ease.hold keeps the value until the next key', () => {
  const y = track([[0, 0], [1, 120], [2, 120], [2.6, 0, ease.hold]])
  assert.equal(y(2.59), 120)
  assert.equal(y(2.6), 0)
})

test('two keys at the same time jump to the later one', () => {
  const y = track([[0, 0], [1, 10], [1, 50], [2, 50]])
  close(y(0.999), 9.99)
  assert.equal(y(1), 50)
})

test('arrays interpolate per element and every call returns a new array', () => {
  const p = track([[0, [0, 0]], key(1, [10, 20])])
  assert.deepEqual(p(0.5), [5, 10])
  const first = p(0.5)
  first[0] = 999
  assert.deepEqual(p(0.5), [5, 10])
})

test('duration is the time of the last key', () => {
  assert.equal(track([[0.5, 0], [2, 1]]).duration, 2)
  assert.equal(track([[0, 3]]).duration, 0)
})

test('a single key is a constant', () => {
  const y = track([[1, 7]])
  for (const t of [-5, 1, 9]) assert.equal(y(t), 7)
  assert.equal(y.velocity(3), 0)
})

test('holds before the first key and after the last by default', () => {
  const y = track([[1, 10], [2, 20]])
  assert.equal(y(-3), 10)
  assert.equal(y(50), 20)
})

test('cycle repeats the span between the first and last key', () => {
  const y = track([[0, 0], [1, 10]], { before: 'cycle', after: 'cycle' })
  close(y(1.25), 2.5)
  assert.equal(y(1), 0)
  close(y(-0.25), 7.5)
})

test('pingpong runs every other repeat backwards', () => {
  const y = track([[0, 0], [1, 10]], { after: 'pingpong' })
  close(y(1.25), 7.5)
  close(y(2.25), 2.5)
  close(y.velocity(1.5), -10, 1e-6)
  close(y.velocity(2.5), 10, 1e-6)
})

test('extend continues the slope at the edge', () => {
  const linear = track([[0, 0], [1, 10]], { before: 'extend', after: 'extend' })
  close(linear(3), 30, 1e-6)
  close(linear(-1), -10, 1e-6)
  const eased = track([[0, 0], [1, 10, ease.outCubic]], { after: 'extend' })
  close(eased(3), 10, 1e-4)
})

test('velocity is the derivative of the value', () => {
  const y = track([[0, 0], [1, 100, ease.inOutSine], [2, 0]])
  for (const t of [0.1, 0.5, 0.9, 1.3]) {
    const numeric = (y(t + 1e-5) - y(t - 1e-5)) / 2e-5
    close(y.velocity(t), numeric, 1e-3)
  }
  assert.equal(y.velocity(5), 0)
  assert.deepEqual(track([[0, [0, 0]], [2, [4, -2]]]).velocity(1), [2, -1])
})

test('a custom type mixes values that are not numbers', () => {
  const label = track([[0, 'a'], [1, 'b']], { type: { mix: (a, b, k) => (k < 0.5 ? a : b) } })
  assert.equal(label(0.4), 'a')
  assert.equal(label(0.6), 'b')
  assert.throws(() => label.velocity(0.5), TypeError)
})

test('rejects keys it cannot interpolate', () => {
  assert.throws(() => track([]), TypeError)
  assert.throws(() => track([[1, 0], [0, 1]]), RangeError)
  assert.throws(() => track([[0, 0], [1, [1, 2]]]), TypeError)
  assert.throws(() => track([[0, [1, 2]], [1, [1, 2, 3]]]), TypeError)
  assert.throws(() => track([[0, 0], [1, 1, 'outCubic']]), TypeError)
  assert.throws(() => track([[0, 0], [1, 1]], { after: 'bounce' }), RangeError)
  assert.throws(() => track([[0, 'a'], [1, 'b']], { type: { mix: a => a }, after: 'extend' }), TypeError)
})

test('extend after duplicate end keys keeps a finite slope, and endpoint arrays are cloned', () => {
  const jump = track([[0, 0], [1, 10], [1, 50]], { after: 'extend' })
  assert.ok(Number.isFinite(jump(2)))
  close(jump(2), 60, 1e-6)
  close(jump.velocity(1.5), 10, 1e-6)
  const arr = track([[1, [1, 2]], [2, [3, 4]]])
  const before = arr(0)
  before[0] = 999
  assert.deepEqual(arr(0), [1, 2])
  const after = arr(5)
  after[1] = 888
  assert.deepEqual(arr(5), [3, 4])
})
