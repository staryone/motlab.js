import test from 'node:test'
import assert from 'node:assert/strict'
import { ramp, parse, toOklch } from '../src/addons/color.js'
import { pixelate, dither } from '../src/addons/fx.js'
import { EFFECTS } from '../src/core/nodes.js'
import { bayer, ditherOf, applyDither, applyPixelate, nearestColor } from '../src/renderer/grade.js'

/** @param {Record<string, any>} options */
const resolved = options => ({ type: 'dither', ...EFFECTS.dither, ...options })

test('ramp keeps the colour in the middle, gets lighter step by step, and turns cool below and warm above', () => {
  const steps = ramp('#3f8f4f', { steps: 5 })
  assert.equal(steps.length, 5)
  assert.equal(steps[2], '#3f8f4f')
  const lch = steps.map(c => toOklch(parse(c)))
  for (let i = 1; i < 5; i++) assert.ok(lch[i][0] > lch[i - 1][0], `step ${i} is lighter`)
  const hue = lch[2][2]
  /** @param {number} h @param {number} target */
  const gap = (h, target) => Math.abs(((target - h + 540) % 360) - 180)
  assert.ok(gap(lch[0][2], 265) < gap(hue, 265), 'the darkest step turns toward blue')
  assert.ok(gap(lch[4][2], 95) < gap(hue, 95), 'the lightest step turns toward yellow')
  assert.ok(lch[4][1] < lch[2][1], 'the top goes pale')
  assert.equal(ramp('#808080', { steps: 3 }).length, 3)
  assert.throws(() => ramp('#808080', { steps: 1 }), /steps must be a whole number of 2 or more/)
})

test('bayer matches the classic matrices, ranks every cell once, and centres on 0', () => {
  const two = [0, 1].flatMap(y => [0, 1].map(x => (bayer(x, y, 2) + 0.5) * 4 - 0.5))
  assert.deepEqual(two, [0, 2, 3, 1])
  const four = [0, 1, 2, 3].flatMap(y => [0, 1, 2, 3].map(x => (bayer(x, y, 4) + 0.5) * 16 - 0.5))
  assert.deepEqual(four, [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5])
  for (const n of [2, 4, 8]) {
    const ranks = new Set()
    let sum = 0
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const t = bayer(x, y, n)
      ranks.add(Math.round((t + 0.5) * n * n - 0.5))
      sum += t
    }
    assert.equal(ranks.size, n * n)
    assert.ok(Math.abs(sum) < 1e-9)
  }
  assert.equal(bayer(5, 6, 4), bayer(1, 2, 4), 'the matrix repeats')
})

test('dither with levels keeps the mean of a flat grey across a cell', () => {
  const d = ditherOf(resolved({ levels: 2, matrix: 4 }))
  const data = new Uint8ClampedArray(4 * 4 * 4)
  for (let i = 0; i < data.length; i += 4) data.set([64, 128, 191, 255], i)
  applyDither(data, 4, d, 1)
  for (let c = 0; c < 3; c++) {
    let on = 0
    for (let i = c; i < data.length; i += 4) {
      assert.ok(data[i] === 0 || data[i] === 255)
      if (data[i] === 255) on++
    }
    assert.ok(Math.abs(on / 16 - [64, 128, 191][c] / 255) <= 1 / 16 + 1e-9, `channel ${c} keeps its mean`)
  }
})

test('dither with a palette uses only palette colours and amount 0 snaps to the nearest', () => {
  const palette = ['#000000', '#ff004d', '#29adff', '#fff1e8']
  const data = new Uint8ClampedArray([250, 10, 70, 255, 30, 160, 250, 255, 5, 5, 5, 0])
  applyDither(data, 3, ditherOf(resolved({ palette, amount: 0 })), 1)
  assert.deepEqual([...data.subarray(0, 8)], [255, 0, 77, 255, 41, 173, 255, 255])
  assert.deepEqual([...data.subarray(8)], [5, 5, 5, 0], 'empty pixels stay')
  const lab = ditherOf(resolved({ palette })).lab
  assert.equal(nearestColor(1, 0.95, 0.9, /** @type {number[][]} */ (lab)), 3)
  assert.throws(() => ditherOf(resolved({ palette: ['#000'] })), /2 to 64 colours/)
  assert.throws(() => ditherOf(resolved({ matrix: 3 })), /matrix must be 2, 4 or 8/)
})

test('pixelate gives every block its alpha-weighted mean, starting at the top left', () => {
  const data = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 0, 255, 255, 9, 9, 9, 255,
    0, 0, 0, 0, 255, 0, 0, 255, 9, 9, 9, 255,
  ])
  applyPixelate(data, 3, 2, 2)
  // The 2 by 2 block: three opaque pixels (two red, one blue) and an empty one.
  assert.deepEqual([...data.subarray(0, 4)], [170, 0, 85, 191])
  assert.deepEqual([...data.subarray(12, 16)], [170, 0, 85, 191])
  assert.deepEqual([...data.subarray(8, 12)], [9, 9, 9, 255], 'the partial block at the right edge')
  assert.throws(() => applyPixelate(data, 3, 2, 0), /block must be above 0/)
})

test('the pixel art builders leave out what is not given', () => {
  assert.deepEqual(pixelate(), { type: 'pixelate', size: 4 })
  assert.deepEqual(dither({ levels: 3 }), { type: 'dither', levels: 3 })
})
