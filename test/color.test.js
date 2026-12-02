import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, format, toOklab, fromOklab, toOklch, mix, oklch, linearGradient, radialGradient } from '../src/addons/color.js'
import { track } from '../src/index.js'

const near = (a, b, tolerance = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tolerance, `${a} vs ${b}`))

test('parse reads hex, rgb, hsl, oklab, oklch and basic names', () => {
  near(parse('#f80'), [1, 0x88 / 255, 0, 1])
  near(parse('#ff880080'), [1, 0x88 / 255, 0, 0x80 / 255])
  near(parse('rgb(255, 136, 0)'), [1, 0x88 / 255, 0, 1])
  near(parse('rgb(100% 0% 0% / 50%)'), [1, 0, 0, 0.5])
  near(parse('hsl(120 100% 50%)'), [0, 1, 0, 1])
  near(parse('oklch(62.8% 0.2577 29.23)'), [1, 0, 0, 1], 2e-3)
  near(parse('navy'), [0, 0, 0x80 / 255, 1])
  near(parse('transparent'), [0, 0, 0, 0])
  assert.throws(() => parse('tomato'), /cannot read "tomato"/)
  assert.throws(() => parse('#12345'), TypeError)
  assert.throws(() => parse('rgb(10, 20)'), /cannot read "rgb\(10, 20\)"/)
  assert.throws(() => parse('hsl(120 50%)'), /cannot read/)
  const first = parse('#ff8800')
  first[0] = 0
  near(parse('#ff8800'), [1, 0x88 / 255, 0, 1])
})

test('OKLab matches the published reference values and converts back', () => {
  near(toOklab(parse('#ff0000')), [0.627955, 0.224863, 0.125846, 1])
  near(toOklab(parse('#ffffff')), [1, 0, 0, 1], 1e-6)
  near(toOklch(parse('#ff0000')).slice(0, 3), [0.627955, 0.257683, 29.2339], 1e-4)
  for (const c of ['#ff8800', '#123456', '#7f7f7f', '#00ff99']) assert.equal(format(fromOklab(toOklab(parse(c)))), c)
})

test('mix hits both ends exactly and blends alpha premultiplied, as CSS color-mix does', () => {
  assert.equal(mix('#ff0000', '#0000ff', 0), '#ff0000')
  assert.equal(mix('#ff0000', '#0000ff', 1), '#0000ff')
  assert.equal(mix('#ff000000', '#0000ff', 0.5, 'srgb'), '#0000ff80')
  assert.equal(mix('#ff0000', '#0000ff', 0.5, 'srgb'), '#800080')
})

test('oklch keeps colour where sRGB goes muddy, takes the short way round the hue circle and lets grey borrow a hue', () => {
  const chroma = c => toOklch(parse(c))[1]
  // Measured: 0.260 in oklch against 0.193 in sRGB.
  assert.ok(chroma(mix('#ff0000', '#0000ff', 0.5, 'oklch')) > chroma(mix('#ff0000', '#0000ff', 0.5, 'srgb')) * 1.25)
  const a = 'oklch(0.6 0.15 350)'
  const b = 'oklch(0.6 0.15 10)'
  const hue = toOklch(parse(mix(a, b, 0.5, 'oklch')))[2]
  assert.ok(hue < 5 || hue > 355, `hue ${hue}`)
  const greyToRed = toOklch(parse(mix('#808080', '#ff0000', 0.5, 'oklch')))[2]
  assert.ok(Math.abs(greyToRed - 29.2) < 3, `hue ${greyToRed}`)
})

test('oklch works as a track type for colour keys', () => {
  const fill = track([[0, '#0b1020'], [2, '#ff4d00']], { type: oklch })
  assert.equal(fill(0), '#0b1020')
  assert.equal(fill(2), '#ff4d00')
  assert.match(fill(1), /^#[0-9a-f]{6}$/)
})

test('gradients add perceptual steps between stops, or pass sRGB stops through', () => {
  const g = linearGradient({ from: [0, 0], to: [100, 0], stops: [[0, '#ff0000'], [1, '#0000ff']], steps: 4 })
  assert.equal(g.type, 'linear')
  assert.deepEqual(g.stops.map(s => s[0]), [0, 0.25, 0.5, 0.75, 1])
  assert.equal(g.stops[2][1], mix('#ff0000', '#0000ff', 0.5, 'oklch'))
  const plain = radialGradient({ from: [50, 50], r1: 50, stops: [[1, 'blue'], [0, 'red']], space: 'srgb' })
  assert.deepEqual(plain.stops, [[0, '#ff0000'], [1, '#0000ff']])
  assert.throws(() => linearGradient({ from: [0, 0], to: [1, 0], stops: [[0, '#000']] }), RangeError)
})
