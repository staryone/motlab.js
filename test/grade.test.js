import test from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, track } from '../src/index.js'
import { levels, curves, adjust, tint, colorize, colorMatrix, lut, chromaKey, parseCube, shadow, innerShadow, contactShadow, castShadow, tone, highlight } from '../src/addons/fx.js'
import { EFFECTS } from '../src/core/nodes.js'
import {
  colorMatrix as matrixOf, channelTables, monotoneCurve, sampleCube, cubeTables, keyOf, keyPixel, applyMatrix, applyTables, applyCube, applyKey,
  shadowMatrix, harden,
} from '../src/renderer/grade.js'

/** @param {string} type @param {Record<string, any>} [options] Fills in the defaults, as scene.evaluate does. */
const resolved = (type, options = {}) => ({ type, ...EFFECTS[/** @type {keyof typeof EFFECTS} */ (type)], ...options })

/** @param {number[]} m @param {number[]} rgba */
function run(m, [r, g, b, a = 1]) {
  return [0, 1, 2, 3].map(row => m[row * 5] * r + m[row * 5 + 1] * g + m[row * 5 + 2] * b + m[row * 5 + 3] * a + m[row * 5 + 4])
}

/** @param {number[]} actual @param {number[]} expected @param {number} [eps] */
function near(actual, expected, eps = 1e-6) {
  assert.equal(actual.length, expected.length)
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= eps, `index ${i}: ${v} is not ${expected[i]}`))
}

test('adjust with its defaults is the identity, and each part does what it names', () => {
  near(matrixOf(resolved('adjust')), [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0])
  near(run(matrixOf(resolved('adjust', { exposure: 1 })), [0.2, 0.3, 0.4]), [0.4, 0.6, 0.8, 1])
  near(run(matrixOf(resolved('adjust', { contrast: 0 })), [0.2, 0.9, 0.4]), [0.5, 0.5, 0.5, 1])
  near(run(matrixOf(resolved('adjust', { brightness: 0.1 })), [0.2, 0.3, 0.4]), [0.3, 0.4, 0.5, 1])
  // Saturation 0 keeps Rec. 709 luma in every channel.
  near(run(matrixOf(resolved('adjust', { saturation: 0 })), [1, 0, 0]), [0.2126, 0.2126, 0.2126, 1])
  near(run(matrixOf(resolved('adjust', { hue: 360 })), [0.7, 0.2, 0.1]), [0.7, 0.2, 0.1, 1], 1e-9)
  // A half turn of hue keeps grey grey.
  near(run(matrixOf(resolved('adjust', { hue: 180 })), [0.5, 0.5, 0.5]), [0.5, 0.5, 0.5, 1], 1e-3)
})

test('the parts of adjust apply in order: exposure, contrast, brightness, saturation, hue', () => {
  const both = matrixOf(resolved('adjust', { exposure: 1, brightness: 0.1 }))
  // Doubled first, then lifted: 0.2 becomes 0.5, not 0.6.
  near(run(both, [0.2, 0.2, 0.2]), [0.5, 0.5, 0.5, 1])
})

test('tint maps luma between its two colours, and amount mixes it in', () => {
  const grey = matrixOf(resolved('tint'))
  near(run(grey, [1, 0, 0]), [0.2126, 0.2126, 0.2126, 1])
  const sepia = matrixOf(resolved('tint', { black: '#200000', white: '#ffe0a0' }))
  near(run(sepia, [0, 0, 0]), [0x20 / 255, 0, 0, 1])
  near(run(sepia, [1, 1, 1]), [1, 0xe0 / 255, 0xa0 / 255, 1])
  near(run(matrixOf(resolved('tint', { amount: 0 })), [0.3, 0.6, 0.9]), [0.3, 0.6, 0.9, 1])
})

test('colorize multiplies, then screens, and each colour alpha says how much applies', () => {
  near(run(matrixOf(resolved('colorize', { multiply: '#ff0000' })), [1, 1, 1]), [1, 0, 0, 1])
  near(run(matrixOf(resolved('colorize', { screen: '#ffffff' })), [0.2, 0.4, 0.6]), [1, 1, 1, 1])
  near(run(matrixOf(resolved('colorize', { multiply: '#808080', screen: '#202020' })), [1, 1, 1]), Array(3).fill(0x80 / 255 + 0x20 / 255 - (0x80 * 0x20) / 255 ** 2).concat(1))
  near(run(matrixOf(resolved('colorize', { screen: 'rgba(255, 255, 255, 0.5)' })), [0, 0, 0]), [0.5, 0.5, 0.5, 1])
})

test('colorMatrix takes 20 numbers and nothing else', () => {
  const swap = [0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]
  near(run(matrixOf(resolved('colorMatrix', { values: swap })), [0.1, 0.9, 0.5]), [0.9, 0.1, 0.5, 1])
  assert.throws(() => matrixOf(resolved('colorMatrix', { values: [1, 2, 3] })), /20 numbers/)
})

test('applyMatrix works on bytes that are not premultiplied and can give alpha to empty pixels', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0])
  applyMatrix(data, matrixOf(resolved('adjust', { saturation: 0 })))
  assert.deepEqual([...data], [54, 54, 54, 255, 0, 0, 0, 0])
  const fill = new Uint8ClampedArray([0, 0, 0, 0])
  applyMatrix(fill, [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1])
  assert.equal(fill[3], 255)
})

test('levels maps the input range to the output range with a gamma, per channel when given lists', () => {
  const tables = channelTables(resolved('levels', { black: 0.2, white: 0.8 }))
  const at = (/** @type {number} */ i, /** @type {number} */ c) => tables[i * 4 + c]
  assert.equal(at(0, 0), 0)
  assert.equal(at(51, 0), 0)
  assert.equal(at(204, 0), 1)
  assert.ok(Math.abs(at(128, 1) - (128 / 255 - 0.2) / 0.6) < 1e-6)
  const gamma = channelTables(resolved('levels', { gamma: [2, 1, 1] }))
  assert.ok(Math.abs(gamma[128 * 4] - Math.sqrt(128 / 255)) < 1e-6)
  assert.ok(Math.abs(gamma[128 * 4 + 1] - 128 / 255) < 1e-6)
  const out = channelTables(resolved('levels', { outBlack: 0.1, outWhite: 0.9 }))
  assert.ok(Math.abs(out[0] - 0.1) < 1e-6 && Math.abs(out[255 * 4] - 0.9) < 1e-6)
  assert.throws(() => channelTables(resolved('levels', { gamma: 0 })), /gamma must be above 0/)
  assert.throws(() => channelTables(resolved('levels', { black: 'x' })), /black must be a number/)
})

test('a monotone curve passes through its points and never overshoots between them', () => {
  const steps = [[0, 0], [0.3, 0], [0.31, 1], [1, 1]]
  const f = monotoneCurve(/** @type {[number, number][]} */ (steps))
  for (const [x, y] of steps) assert.ok(Math.abs(f(x) - y) < 1e-9)
  let last = -Infinity
  for (let x = 0; x <= 1; x += 0.001) {
    const y = f(x)
    assert.ok(y >= -1e-12 && y <= 1 + 1e-12, `overshoot at ${x}: ${y}`)
    assert.ok(y >= last - 1e-12, `not monotone at ${x}`)
    last = y
  }
  assert.equal(f(-1), 0)
  assert.equal(f(2), 1)
  assert.throws(() => monotoneCurve([[0, 0]]), /at least two points/)
  assert.throws(() => monotoneCurve([[0, 0], [0, 1]]), /share x/)
})

test('curves apply the master curve, then each channel curve', () => {
  const tables = channelTables(resolved('curves', { points: [[0, 0], [1, 0.5]], red: [[0, 0], [0.5, 1], [1, 1]] }))
  assert.ok(Math.abs(tables[255 * 4] - 1) < 1e-6, 'red: master gives 0.5, then the red curve gives 1')
  assert.ok(Math.abs(tables[255 * 4 + 1] - 0.5) < 1e-6, 'green: only the master curve')
  const straight = channelTables(resolved('curves'))
  for (let i = 0; i < 256; i++) assert.ok(Math.abs(straight[i * 4 + 2] - i / 255) < 1e-6)
})

test('applyTables changes each channel through its table', () => {
  const data = new Uint8ClampedArray([10, 128, 250, 77])
  applyTables(data, channelTables(resolved('levels', { outWhite: [0.5, 1, 0] })))
  assert.deepEqual([...data], [5, 128, 0, 77])
})

/** A 3D cube of `size` with `fn` at every sample, as a .cube file. @param {number} size @param {(r: number, g: number, b: number) => number[]} fn */
function cubeText(size, fn) {
  const lines = ['TITLE "test"', '# a comment', `LUT_3D_SIZE ${size}`]
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    lines.push(fn(r / (size - 1), g / (size - 1), b / (size - 1)).join(' '))
  }
  return lines.join('\n')
}

test('parseCube reads 3D and 1D files, and a cube samples trilinearly with red changing fastest', () => {
  const identity = parseCube(cubeText(2, (r, g, b) => [r, g, b]))
  assert.equal(identity.type, '3d')
  assert.equal(identity.size, 2)
  near(sampleCube(identity, 0.25, 0.5, 0.75), [0.25, 0.5, 0.75])
  const invert = parseCube(cubeText(5, (r, g, b) => [1 - r, 1 - g, 1 - b]))
  near(sampleCube(invert, 0.1, 0.6, 0.93), [0.9, 0.4, 0.07], 1e-6)
  // Only red changes along the first rows: a cube that outputs its red input in every channel.
  const red = parseCube(cubeText(3, r => [r, r, r]))
  near(sampleCube(red, 0.5, 0, 1), [0.5, 0.5, 0.5])
  const one = parseCube('LUT_1D_SIZE 3\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n0 0 0\n0.25 0.5 1\n1 1 1')
  assert.equal(one.type, '1d')
  const tables = cubeTables(one, 1)
  assert.ok(Math.abs(tables[128 * 4] - (0.25 + (128 / 255 - 0.5) * 2 * 0.75)) < 1e-5)
  assert.throws(() => parseCube('LUT_3D_SIZE 2\n0 0 0'), /needs 8 rows, got 1/)
  assert.throws(() => parseCube('0 0 0'), /no LUT_1D_SIZE or LUT_3D_SIZE/)
  assert.throws(() => parseCube('LUT_1D_SIZE 2\n0 0\n1 1 1'), /cannot read the line/)
  assert.throws(() => parseCube('LUT_1D_SIZE 2\nDOMAIN_MIN 1 0 0\n0 0 0\n1 1 1'), /DOMAIN_MIN must be below/)
})

test('applyCube mixes a LUT in by amount', () => {
  const invert = parseCube(cubeText(2, (r, g, b) => [1 - r, 1 - g, 1 - b]))
  const data = new Uint8ClampedArray([255, 0, 102, 255, 9, 9, 9, 0])
  applyCube(data, invert, 0.5)
  assert.deepEqual([...data], [128, 128, 128, 255, 9, 9, 9, 0])
})

test('chromaKey clears the key colour, keeps far colours, and takes spill out without changing luma', () => {
  const key = keyOf(resolved('chromaKey', { color: 'rgb(51, 178, 64)' }))
  assert.equal(keyPixel(51 / 255, 178 / 255, 64 / 255, key)[3], 0)
  // A darker part of the same screen still keys.
  assert.ok(keyPixel(0.1, 0.45, 0.15, key)[3] < 0.05)
  assert.equal(keyPixel(0.9, 0.7, 0.6, key)[3], 1, 'skin stays')
  assert.equal(keyPixel(0.5, 0.5, 0.5, key)[3], 1, 'grey stays')
  const [r, g, b, keep] = keyPixel(0.75, 0.85, 0.7, key)
  assert.equal(keep, 1)
  assert.ok(g < 0.85, 'green spill is taken out')
  assert.ok(Math.abs(0.2126 * r + 0.7152 * g + 0.0722 * b - (0.2126 * 0.75 + 0.7152 * 0.85 + 0.0722 * 0.7)) < 1e-9)
  const data = new Uint8ClampedArray([51, 178, 64, 255, 230, 180, 150, 255])
  applyKey(data, key)
  assert.equal(data[3], 0)
  assert.equal(data[7], 255)
  assert.throws(() => keyOf(resolved('chromaKey', { color: '#808080' })), /no colour to key out/)
})

test('the colour builders leave out what is not given, and the effects read their Values at t', () => {
  assert.deepEqual(adjust(), { type: 'adjust' })
  assert.deepEqual(levels({ gamma: 2 }), { type: 'levels', gamma: 2 })
  assert.deepEqual(curves({ points: [[0, 0], [1, 1]] }), { type: 'curves', points: [[0, 0], [1, 1]] })
  assert.deepEqual(tint({ amount: 0.5 }), { type: 'tint', amount: 0.5 })
  assert.deepEqual(colorize({ screen: '#fff' }), { type: 'colorize', screen: '#fff' })
  assert.equal(colorMatrix([1]).type, 'colorMatrix')
  assert.deepEqual(chromaKey(), { type: 'chromaKey' })
  assert.throws(() => lut(/** @type {any} */ ({})), /pass a cube from parseCube/)
  const cube = parseCube(cubeText(2, (r, g, b) => [r, g, b]))
  const s = scene({
    duration: 2, size: [10, 10],
    root: group({ id: 'g', effects: [adjust({ exposure: track([[0, 0], [2, 2]]) }), lut(cube, { amount: 0.5 }), chromaKey({ color: '#00ff00' })] }, [rect({ w: 1, h: 1 })]),
  })
  const [layer] = s.evaluate(1)
  assert.equal(layer.type, 'layer')
  if (layer.type !== 'layer') return
  assert.deepEqual(layer.effects?.[0], { type: 'adjust', exposure: 1, contrast: 1, brightness: 0, saturation: 1, hue: 0 })
  assert.equal(layer.effects?.[1].cube, cube)
  assert.equal(layer.effects?.[2].tolerance, 0.3)
})

test('shadowMatrix moves, squashes and slants around origin', () => {
  /** @param {number[]} m @param {number} x @param {number} y */
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
  near(shadowMatrix(resolved('shadow', { x: 3, y: 5 })), [1, 0, 0, 1, 3, 5])
  const contact = /** @type {any} */ (contactShadow({ ground: 500 }))
  const m = shadowMatrix(resolved('shadow', contact))
  near(apply(m, 40, 500), [40, 500])
  near(apply(m, 40, 400), [40, 488])
  const cast = shadowMatrix(resolved('shadow', /** @type {any} */ (castShadow({ ground: 500, angle: 45, length: 0.5 }))))
  const [hx, hy] = apply(cast, 100, 300)
  assert.ok(Math.abs(hy - 600) < 1e-9, 'a point 200 px up lands 100 px below the floor')
  assert.ok(Math.abs(hx - 200) < 1e-9, 'and leans right by the angle')
  assert.throws(() => contactShadow(/** @type {any} */ ({})), /give ground/)
})

test('harden pushes a soft edge outward and spread 1 makes it hard', () => {
  assert.equal(harden(0.25, 0), 0.25)
  assert.equal(harden(0.25, 0.5), 0.5)
  assert.equal(harden(0.75, 0.5), 1)
  assert.equal(harden(0.01, 1), 1)
  assert.equal(harden(0, 1), 0)
})

test('tone shades the side away from the light and highlight the side it hits', () => {
  const shade = /** @type {any} */ (tone({ angle: 0, distance: 10 }))
  assert.equal(shade.type, 'innerShadow')
  assert.ok(Math.abs(shade.x + 10) < 1e-9 && Math.abs(shade.y) < 1e-9)
  const lit = /** @type {any} */ (highlight({ angle: 90, distance: 4 }))
  assert.ok(Math.abs(lit.x) < 1e-9 && Math.abs(lit.y - 4) < 1e-9)
  const moving = /** @type {any} */ (tone({ angle: t => t * 90, distance: 10 }))
  assert.equal(typeof moving.x, 'function')
  assert.ok(Math.abs(moving.y(1) + 10) < 1e-9)
  const s = scene({ duration: 1, size: [10, 10], root: group({ effects: [shadow(), innerShadow({ blend: 'screen' })] }, [rect({ w: 1, h: 1 })]) })
  const [layer] = s.evaluate(0)
  assert.equal(layer.type === 'layer' && layer.effects?.[1].blend, 'screen')
})
