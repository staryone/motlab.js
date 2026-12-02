import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dmath, hash, VERSION } from '../src/index.js'

const ulpsApart = (a, b) => {
  if (a === b) return 0
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(b))
  const bits = view.getBigUint64(0)
  view.setBigUint64(0, bits + 1n)
  return Math.abs(a - b) / (view.getFloat64(0) - Math.abs(b))
}

test('dmath agrees with Math to within a few units in the last place', () => {
  const cases = [
    ['sin', x => x, 1], ['cos', x => x, 1], ['tan', x => x / 3, 3], ['exp', x => x / 5, 1], ['atan', x => x * 7, 2],
    ['log', x => Math.abs(x) + 1e-3, 2], ['asin', x => x / 40, 3], ['acos', x => x / 40, 3],
  ]
  for (const [name, input, limit] of cases) {
    let worst = 0
    for (let i = 0; i < 20000; i++) {
      const x = input((i - 10000) * 0.00377 + Math.sin(i) * 1e-4)
      worst = Math.max(worst, ulpsApart(dmath[name](x), Math[name](x)))
    }
    assert.ok(worst <= limit, `${name} is ${worst} ulps off`)
  }
  for (let i = 0; i < 2000; i++) {
    const y = (i - 1000) * 0.013
    const x = Math.cos(i) * 2
    assert.ok(ulpsApart(dmath.atan2(y, x), Math.atan2(y, x)) <= 2)
  }
  assert.ok(Math.abs(dmath.pow(2.5, 3.7) / Math.pow(2.5, 3.7) - 1) < 1e-14)
})

test('dmath handles the edges as Math does', () => {
  assert.deepEqual([dmath.sin(0), dmath.cos(0), dmath.exp(0), dmath.log(1), dmath.atan(0)], [0, 1, 1, 0, 0])
  assert.equal(dmath.atan2(0, -1), Math.PI)
  assert.equal(dmath.atan2(-0, -1), -Math.PI)
  assert.equal(dmath.atan2(1, 0), Math.PI / 2)
  assert.equal(dmath.exp(1000), Infinity)
  assert.equal(dmath.exp(-1000), 0)
  assert.equal(dmath.log(0), -Infinity)
  assert.ok(Number.isNaN(dmath.log(-1)))
  assert.ok(Number.isNaN(dmath.sin(Infinity)))
  assert.equal(dmath.pow(-2, 3), -8)
  assert.equal(dmath.pow(2, -2), 0.25)
  assert.equal(dmath.hypot(3, 4), 5)
})

test('dmath gives the same bits on every engine: its results hash to a fixed value', () => {
  // Node (V8) and Bun (JavaScriptCore) both produce this hash; Math.sin and friends do not agree between them.
  const samples = []
  for (let i = 0; i < 2000; i++) {
    const x = (i - 1000) * 0.0377
    samples.push(dmath.sin(x), dmath.cos(x), dmath.tan(x / 3), dmath.exp(x / 5), dmath.log(Math.abs(x) + 0.01), dmath.atan(x),
      dmath.atan2(x, 1 - x / 40), dmath.pow(Math.abs(x) + 0.5, 1.7), dmath.asin(x / 40), dmath.tanh(x / 8))
  }
  assert.equal(hash(samples), '0115b5d07301d70e')
})

test('VERSION matches package.json, since it is part of every bake key', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, pkg.version)
})
