import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rand } from '../src/index.js'

test('golden values stay the same, because changing them changes every scene', () => {
  assert.equal(rand('motlab', 0), 0.7234200410951418)
  assert.equal(rand('motlab', 1), 0.226845233595392)
  assert.equal(rand(42), 0.2628996395529438)
  assert.equal(rand('42'), 0.8469039590793253)
  assert.equal(rand('promo', 'star', 7, 'x'), 0.9575693232948642)
  assert.equal(rand(0.5), 0.7620668558648404)
  assert.equal(rand(-3), 0.40243368260808876)
})

test('keys are kept apart by type, length and position', () => {
  assert.notEqual(rand('ab', 'c'), rand('a', 'bc'))
  assert.notEqual(rand(1), rand('1'))
  assert.notEqual(rand('a', 'b'), rand('b', 'a'))
  assert.equal(rand(0), rand(-0))
})

test('values are in [0, 1) and spread evenly', () => {
  const buckets = new Array(10).fill(0)
  const count = 100000
  for (let i = 0; i < count; i++) {
    const r = rand('spread', i)
    assert.ok(r >= 0 && r < 1)
    buckets[Math.floor(r * 10)]++
  }
  for (const b of buckets) assert.ok(Math.abs(b - count / 10) < count / 10 * 0.05, `bucket of ${b}`)
})

test('range, int and pick stay within their bounds', () => {
  const seen = new Set()
  for (let i = 0; i < 2000; i++) {
    const r = rand.range(-20, 20, 's', i)
    assert.ok(r >= -20 && r < 20)
    const n = rand.int(0, 9, 'digit', i)
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 9)
    seen.add(n)
  }
  assert.equal(seen.size, 10)
  assert.ok(['a', 'b', 'c'].includes(rand.pick(['a', 'b', 'c'], 'pick', 3)))
})

test('rejects calls that would give the same value everywhere or make no sense', () => {
  assert.throws(() => rand(), TypeError)
  assert.throws(() => rand({}), TypeError)
  assert.throws(() => rand(null), TypeError)
  assert.throws(() => rand.int(0.5, 3, 'k'), RangeError)
  assert.throws(() => rand.int(5, 1, 'k'), RangeError)
  assert.throws(() => rand.pick([], 'k'), RangeError)
})
