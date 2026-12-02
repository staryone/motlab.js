import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ease } from '../src/index.js'

const named = Object.entries(ease).filter(([name]) => name !== 'bezier' && name !== 'steps')

test('every named easing starts at 0 and ends at 1', () => {
  for (const [name, fn] of named) {
    assert.ok(Math.abs(fn(0)) < 1e-12, `${name}(0) = ${fn(0)}`)
    assert.ok(Math.abs(fn(1) - 1) < 1e-12, `${name}(1) = ${fn(1)}`)
  }
})

test('easings without overshoot never go backwards', () => {
  const monotonic = named.filter(([name]) => !/Back|Bounce/.test(name))
  for (const [name, fn] of monotonic) {
    let previous = fn(0)
    for (let i = 1; i <= 1000; i++) {
      const value = fn(i / 1000)
      assert.ok(value >= previous - 1e-12, `${name} drops at ${i / 1000}`)
      previous = value
    }
  }
})

/** Solves the bezier by plain bisection, as an independent reference. */
function referenceBezier(x1, y1, x2, y2, k) {
  const coord = (s, a, b) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
  let lo = 0
  let hi = 1
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2
    if (coord(mid, x1, x2) < k) lo = mid
    else hi = mid
  }
  return coord((lo + hi) / 2, y1, y2)
}

test('bezier matches a bisection reference, including flat and overshooting curves', () => {
  const curves = [
    [0.25, 0.1, 0.25, 1],
    [0.42, 0, 1, 1],
    [0, 0, 0.58, 1],
    [0.68, -0.55, 0.27, 1.55],
    [1, 0, 0, 1],
    [0, 1, 1, 0],
  ]
  for (const curve of curves) {
    const fn = ease.bezier(...curve)
    for (let i = 0; i <= 200; i++) {
      const k = i / 200
      const expected = referenceBezier(...curve, k)
      // Where x is flat, as (1, 0, 0, 1) is at its middle, double precision alone moves y by about 3e-6.
      assert.ok(Math.abs(fn(k) - expected) < 1e-5, `bezier(${curve}) at ${k}: ${fn(k)} vs ${expected}`)
    }
  }
})

test('bezier rejects x outside 0..1 and returns linear for the identity curve', () => {
  assert.throws(() => ease.bezier(1.2, 0, 0.5, 1), RangeError)
  assert.throws(() => ease.bezier(0.2, 0, -0.1, 1), RangeError)
  assert.equal(ease.bezier(0.3, 0.3, 0.7, 0.7), ease.linear)
})

test('steps jumps at the end of each step, like CSS jump-end', () => {
  const four = ease.steps(4)
  assert.equal(four(0.24), 0)
  assert.equal(four(0.25), 0.25)
  assert.equal(four(0.99), 0.75)
  assert.equal(four(1), 1)
  assert.throws(() => ease.steps(0), RangeError)
  assert.throws(() => ease.steps(1.5), RangeError)
})

test('hold keeps the start value until the segment ends', () => {
  assert.equal(ease.hold(0.999), 0)
  assert.equal(ease.hold(1), 1)
})

test('the ease table cannot be changed', () => {
  assert.ok(Object.isFrozen(ease))
})
