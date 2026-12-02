import { test } from 'node:test'
import assert from 'node:assert/strict'
import { step, loop, delay, speed, add, mul, map, wiggle, track } from '../src/index.js'

const identity = t => t

test('step holds each drawing for `on` frames of `rate`, whatever the output fps', () => {
  const onTwos = step(identity, { rate: 24, on: 2 })
  const fps = 30
  const changes = new Set()
  for (let frame = 0; frame < fps; frame++) changes.add(onTwos(frame / fps))
  assert.equal(changes.size, 12)
  assert.equal(onTwos(0.05), 0)
  assert.equal(onTwos(1 / 12), 1 / 12)
})

test('step puts frame times that land just below a boundary on it', () => {
  // 10 / 30 is 0.33333333333333331, a hair below 4 / 12 when multiplied out.
  assert.equal(step(identity, { rate: 12 })(10 / 30), 4 / 12)
})

test('loop repeats a period, forwards or pingpong', () => {
  const cycle = loop(identity, { period: 2 })
  assert.equal(cycle(2.5), 0.5)
  assert.equal(cycle(-0.5), 1.5)
  const pingpong = loop(identity, { period: 2, mode: 'pingpong' })
  assert.equal(pingpong(2.5), 1.5)
  assert.equal(pingpong(4.5), 0.5)
  assert.throws(() => loop(identity, { period: 0 }), RangeError)
  assert.throws(() => loop(identity, { period: 1, mode: 'bounce' }), RangeError)
})

test('delay and speed remap time', () => {
  assert.equal(delay(identity, 0.5)(2), 1.5)
  assert.equal(speed(identity, 2)(3), 6)
  const late = delay(track([[0, 0], [1, 10]]), 1)
  assert.equal(late(1.5), 5)
})

test('add and mul combine numbers, arrays and functions of time', () => {
  assert.equal(add(1, identity, 10)(2), 13)
  assert.deepEqual(add([1, 2], [10, 20])(0), [11, 22])
  assert.deepEqual(add([1, 2], 5)(0), [6, 7])
  assert.deepEqual(mul(2, [1, 2, 3])(0), [2, 4, 6])
  assert.equal(mul(identity, identity)(3), 9)
  assert.throws(() => add([1, 2], [1, 2, 3])(0), RangeError)
})

test('map transforms the value and also gets the time', () => {
  assert.equal(map(identity, (v, t) => v * 10 + t)(2), 22)
})

test('wiggle is smooth, bounded by amp and set by its seed', () => {
  const a = wiggle({ freq: 3, amp: 8, seed: 'card' })
  const b = wiggle({ freq: 3, amp: 8, seed: 'other' })
  let biggest = 0
  let differs = false
  for (let i = 0; i < 2000; i++) {
    const t = i / 100
    biggest = Math.max(biggest, Math.abs(a(t)))
    if (a(t) !== b(t)) differs = true
    assert.ok(Math.abs(a(t + 1e-4) - a(t)) < 0.05)
  }
  assert.ok(biggest <= 8 && biggest > 2, `largest swing ${biggest}`)
  assert.ok(differs)
  assert.equal(a(1.234), wiggle({ freq: 3, amp: 8, seed: 'card' })(1.234))
})

test('wiggle does not return to 0 once per wiggle', () => {
  const w = wiggle({ freq: 2, amp: 1 })
  let zeros = 0
  for (let i = 0; i <= 200; i++) if (Math.abs(w(i / 2)) < 1e-3) zeros++
  assert.ok(zeros <= 5, `${zeros} zeros at multiples of 1 / freq`)
})
