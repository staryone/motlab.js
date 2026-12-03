import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, verify } from '../src/index.js'
import { MOVE, CUBIC, ARGS } from '../src/core/path.js'
import { trace } from '../src/addons/trace.js'

/**
 * White paper with ink painted by a coverage function, which returns 0..1 for a pixel centre.
 * @param {number} W @param {number} H @param {(x: number, y: number) => number} cover
 */
const drawing = (W, H, cover) => {
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = Math.round(255 * (1 - Math.max(0, Math.min(1, cover(x + 0.5, y + 0.5)))))
      data.set([v, v, v, 255], (y * W + x) * 4)
    }
  }
  return { width: W, height: H, data }
}

/** A ring 4 px thick around (40, 45) with radius 25, and a square outline from (80, 30) to (110, 60), 3 px thick. */
const ringAndSquare = drawing(120, 90, (x, y) => {
  const ring = 2 - Math.abs(Math.hypot(x - 40, y - 45) - 25)
  const square = x >= 80 && x < 110 && y >= 30 && y < 60 && !(x >= 83 && x < 107 && y >= 33 && y < 57) ? 1 : 0
  return Math.max(ring, square)
})

/** The on-curve points of each outline in a path. @param {import('../src/core/path.js').Path} p */
const outlines = p => {
  /** @type {number[][]} */
  const loops = []
  for (let i = 0; i < p.data.length; i += 1 + ARGS[p.data[i]]) {
    if (p.data[i] === MOVE) loops.push([p.data[i + 1], p.data[i + 2]])
    else if (p.data[i] === CUBIC) loops[loops.length - 1].push(p.data[i + 5], p.data[i + 6])
  }
  return loops
}
/** Signed area of a polygon given as x, y pairs. @param {number[]} pts */
const signedArea = pts => {
  let a = 0
  for (let k = 0; k < pts.length; k += 2) {
    const j = (k + 2) % pts.length
    a += pts[k] * pts[j + 1] - pts[j] * pts[k + 1]
  }
  return a / 2
}

test('the ink is traced into outlines, with holes running the other way so a nonzero fill leaves them open', () => {
  const art = trace(ringAndSquare)
  const areas = outlines(art.lines).map(signedArea)
  assert.equal(areas.length, 4)
  // Ring outside and inside, then the square's: about pi * 27^2, pi * 23^2, 30^2 and 24^2.
  const expected = [Math.PI * 27 ** 2, -Math.PI * 23 ** 2, 900, -576]
  areas.forEach((a, k) => assert.ok(Math.abs(a - expected[k]) / Math.abs(expected[k]) < 0.06, `outline ${k}: ${a} vs ${expected[k]}`))
})

test('closed areas are found in reading order, and points pick them', () => {
  const art = trace(ringAndSquare)
  assert.equal(art.regions.length, 3)
  assert.deepEqual(art.regions.map(r => r.outside), [true, false, false])
  assert.equal(art.regionAt(40, 45), 1)
  assert.equal(art.regionAt(95, 45), 2)
  assert.equal(art.regionAt(40, 20), -1, 'on the ring')
  assert.equal(art.regionAt(-5, 10), -1, 'outside the image')
  const inner = art.regions[1]
  assert.ok(Math.abs(inner.area - Math.PI * 23 ** 2) < 120, `${inner.area}`)
  assert.deepEqual(inner.box, [17, 22, 46, 46], 'pixels 17 to 62 across')
})

test('specks of dust and pinholes in the ink are cleaned up, and pale lines are not ink', () => {
  const art = trace(drawing(60, 60, (x, y) => {
    if (Math.hypot(x - 8, y - 8) < 1.2) return 1
    if (Math.abs(y - 50) < 1) return 0.3
    const ring = 3 - Math.abs(Math.hypot(x - 30, y - 30) - 15)
    if (Math.hypot(x - 30, y - 15) < 0.6) return 0
    return ring
  }))
  assert.equal(outlines(art.lines).length, 2, 'the ring alone: no speck, no pinhole, no pale line')
  assert.equal(art.regions.length, 2)
})

test('a gap in a line leaks unless close seals it', () => {
  const broken = drawing(80, 80, (x, y) => {
    const ring = 2 - Math.abs(Math.hypot(x - 40, y - 40) - 25)
    return y > 38 && y < 42 && x > 60 ? 0 : ring
  })
  assert.equal(trace(broken).regions.length, 1)
  const sealed = trace(broken, { close: 3 })
  assert.equal(sealed.regions.length, 2)
  assert.equal(sealed.regionAt(40, 40), 1)
})

test('fill covers the chosen areas and reaches under the lines', () => {
  const art = trace(ringAndSquare)
  const [ring] = outlines(art.fill([[40, 45]]))
  // The inside of the ring has radius 23; trap 1.5 grows it by 2 whole px, and the softened edge adds about half a px.
  const radius = Math.sqrt(signedArea(ring) / Math.PI)
  assert.ok(radius > 24.5 && radius < 26, `${radius}`)
  assert.equal(outlines(art.fill([1, 2])).length, 2)
})

test('node draws the coloured areas under the lines, and it verifies', () => {
  const art = trace(ringAndSquare)
  const node = art.node({ id: 'art', fills: { gold: [[40, 45]], teal: [2] }, paint: style => (style === 'gold' ? '#f0b030' : '#20a0a0'), line: '#222222' })
  const s = scene({ duration: 1, size: [120, 90], root: node })
  const list = s.evaluate(0)
  assert.deepEqual(list.map(item => item.type === 'shape' && item.fill), ['#f0b030', '#20a0a0', '#222222'])
  assert.equal(verify(s, { fps: 10 }).ok, true)
})

test('trace explains bad input and points off the areas', () => {
  assert.throws(() => trace(/** @type {any} */ ({ width: 2, height: 2, data: [] })), /RGBA pixels/)
  assert.throws(() => trace(ringAndSquare, { threshold: 1 }), /threshold/)
  const art = trace(ringAndSquare)
  assert.throws(() => art.fill([[40, 20]]), /on a line/)
  assert.throws(() => art.fill([9]), /area 9/)
  assert.throws(() => art.node({ fills: { skin: [[40, 20]] } }), /fill "skin" point \(40, 20\)/)
  assert.deepEqual(art.fill([]).data, [])
})

test('colour lines split areas without being ink, and their pixels go to the nearest area', () => {
  // A black ring around (40, 40), a red pencil line across its inside, and a pale blue construction line.
  const W = 80
  const H = 80
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r = Math.hypot(x + 0.5 - 40, y + 0.5 - 40)
      let px = [255, 255, 255]
      if (Math.abs(y + 0.5 - 30) < 3) px = [205, 225, 245]
      if (r < 27 && Math.abs(x + y + 1 - 80) < 2) px = [225, 50, 40]
      if (Math.abs(r - 28) < 2) px = [0, 0, 0]
      data.set([...px, 255], (y * W + x) * 4)
    }
  }
  const t = trace({ width: W, height: H, data }, { colorLines: { shadow: '#e0392b' } })
  const above = t.regionAt(30, 30)
  const below = t.regionAt(50, 50)
  assert.ok(above >= 0 && below >= 0 && above !== below, 'the red line splits the inside in two')
  assert.equal(t.regionAt(40, 40) === above || t.regionAt(40, 40) === below, true, 'a red pixel belongs to one side')
  assert.equal(t.regionAt(40, 12), -1, 'the black ring is still ink')
  assert.equal(t.regionAt(20, 30), above, 'the pale construction line is paper')
  assert.ok(outlines(t.colorLines.shadow).length > 0, 'the red line is traced on its own')
  // Without colour lines the red counts as ink, so it still splits, but it is drawn as a line.
  const plain = trace({ width: W, height: H, data })
  assert.equal(plain.regionAt(40, 40), -1)
  assert.throws(() => trace({ width: W, height: H, data }, { colorLines: { grey: '#777777' } }), /too little colour/)
})
