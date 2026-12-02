import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, ellipse, track, verify, STRIDE, path } from '../src/index.js'
import { cloner, grid, radial, line, points, onPath, radialField, linearField, noiseField, invert, transform, timeOffset, jitter } from '../src/addons/clone.js'
import { particles } from '../src/addons/particles.js'

const close = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const card = rect({ w: 20, h: 30, anchor: [10, 15], fill: '#fff' })
const make = (root, duration = 4) => scene({ duration, size: [400, 300], root })
/** Copy i of an instances item as named fields. */
const copy = (item, i) => {
  const d = item.data.subarray(i * STRIDE, (i + 1) * STRIDE)
  return { x: d[0], y: d[1], rotation: d[2], sx: d[3], sy: d[4], opacity: d[5], color: d[6] }
}

test('layouts place copies on a centred grid, a circle, a line, points and a path', () => {
  const g = grid({ count: [3, 2], spacing: [10, 20] })
  assert.equal(g.count, 6)
  assert.deepEqual([...g.place.subarray(0, 6)], [-10, -10, 0, 0, -10, 0])
  const r = radial({ count: 4, radius: 10 })
  close(r.place[3 * 1], 0)
  close(r.place[3 * 1 + 1], 10)
  assert.equal(r.place[3 * 1 + 2], 180)
  const arc = radial({ count: 3, radius: 1, sweep: 180, align: false })
  close(arc.place[3 * 2], -1)
  assert.deepEqual([...line({ count: 3, from: [0, 0], to: [10, 20] }).place], [0, 0, 0, 5, 10, 0, 10, 20, 0])
  assert.deepEqual([...points([[1, 2], [3, 4, 45]]).place], [1, 2, 0, 3, 4, 45])
  const p = onPath(path().moveTo(0, 0).lineTo(100, 0).lineTo(100, 100), { count: 3 })
  assert.deepEqual([p.place[3], p.place[4], p.place[5]], [100, 0, 0])
  assert.equal(p.place[8], 90)
})

test('fields weigh points by distance, along a line, or by noise', () => {
  const r = radialField({ center: [0, 0], radius: 100, softness: 50 })
  assert.deepEqual([r(10, 0, 0), r(100, 0, 0), r(75, 0, 0)], [1, 0, 0.5])
  const grows = radialField({ radius: t => t * 100 })
  assert.equal(grows(50, 0, 0), 0)
  assert.ok(grows(50, 0, 1) > 0)
  const l = linearField({ from: [0, 0], to: [100, 0] })
  assert.deepEqual([l(-10, 5, 0), l(25, 80, 0), l(200, 0, 0)], [0, 0.25, 1])
  assert.equal(invert(l)(25, 0, 0), 0.75)
  const n = noiseField({ seed: 3 })
  for (let x = 0; x < 2000; x += 97) {
    const w = n(x, x * 0.5, 1)
    assert.ok(w >= 0 && w <= 1)
  }
})

test('a cloner is one instances item, changed by effectors in order', () => {
  const s = make(cloner({
    id: 'cards',
    base: card,
    layout: line({ count: 3, from: [0, 0], to: [200, 0] }),
    colors: ['#f00', '#0f0'],
    effectors: [
      transform({ y: 10, scale: 2, opacity: 0.5, field: linearField({ from: [0, 0], to: [200, 0] }) }),
      (c) => { c.color = c.i % 2 },
    ],
  }))
  const [item] = s.evaluate(0)
  assert.equal(item.type, 'instances')
  assert.deepEqual(item.colors, ['#f00', '#0f0'])
  const [a, b, c] = [0, 1, 2].map(i => copy(item, i))
  assert.deepEqual([a.y, a.sx, a.opacity, a.color], [0, 1, 1, 0])
  assert.deepEqual([b.y, b.sx, b.opacity, b.color], [5, 1.5, 0.75, 1])
  assert.deepEqual([c.x, c.y, c.sx, c.opacity], [200, 10, 2, 0.5])
})

test('timeOffset makes a track play as a wave across the copies', () => {
  const pop = track([[0, 0], [1, 1]])
  const s = make(cloner({
    base: card,
    layout: line({ count: 4, from: [0, 0], to: [300, 0] }),
    effectors: [timeOffset({ each: 0.25 }), transform({ scale: pop, opacity: (t, clone) => (clone.i === 3 ? 0 : 1) })],
  }))
  const [item] = s.evaluate(0.5)
  assert.deepEqual([0, 1, 2].map(i => copy(item, i).sx), [0.5, 0.25, 0])
  assert.equal(copy(item, 3).opacity, 0)
  const byField = cloner({
    base: card,
    layout: line({ count: 3, from: [0, 0], to: [200, 0] }),
    effectors: [timeOffset({ seconds: 1, field: linearField({ from: [0, 0], to: [200, 0] }) }), transform({ x: pop })],
  })
  const [moved] = make(byField).evaluate(1)
  assert.deepEqual([0, 1, 2].map(i => copy(moved, i).x), [1, 100.5, 200])
})

test('jitter is fixed per copy unless it drifts, and the same on every evaluation', () => {
  const effectors = [jitter({ x: 10, rotation: 30, scale: 0.5, seed: 'cards' })]
  const s = make(cloner({ base: card, layout: grid({ count: [5, 5], spacing: 40 }), effectors }))
  const [early] = s.evaluate(0)
  const [late] = s.evaluate(3)
  assert.deepEqual([...early.data], [...late.data])
  const xs = Array.from({ length: 25 }, (_, i) => copy(early, i).x - grid({ count: [5, 5], spacing: 40 }).place[i * 3])
  assert.ok(xs.every(dx => Math.abs(dx) <= 10) && new Set(xs.map(dx => dx.toFixed(3))).size > 20)
  const drifting = make(cloner({ base: card, layout: grid({ count: [2, 1], spacing: 40 }), effectors: [jitter({ y: 10, freq: 2 })] }))
  assert.notDeepEqual([...drifting.evaluate(0)[0].data], [...drifting.evaluate(0.3)[0].data])
})

test('particles follow exact gravity and drag from their birth, with nothing alive past their life', () => {
  const dot = ellipse({ w: 4, h: 4, anchor: [2, 2] })
  const fall = make(particles({ base: dot, bursts: [{ at: 1, count: 1 }], speed: 100, angle: 0, gravity: [0, 200], life: 2 }))
  assert.equal(fall.evaluate(0.5)[0].data.length, 0)
  const p = copy(fall.evaluate(2)[0], 0)
  close(p.x, 100)
  close(p.y, 100)
  assert.equal(fall.evaluate(3)[0].data.length, 0)

  const k = 1.5
  const slowed = make(particles({ base: dot, bursts: [{ at: 0, count: 1 }], speed: 100, angle: 0, gravity: [0, 90], drag: k, life: 5 }))
  const q = copy(slowed.evaluate(2)[0], 0)
  const e = Math.exp(-k * 2)
  close(q.x, (100 * (1 - e)) / k, 1e-3)
  close(q.y, (90 / k) * 2 - (90 / k) * ((1 - e) / k), 1e-3)
})

test('a particle stream keeps rate births alive for their life, with per-particle randomness from the seed', () => {
  const dot = ellipse({ w: 4, h: 4 })
  const options = { base: dot, rate: 50, life: [0.5, 1], speed: [50, 150], colors: ['#fff', '#fd0', '#f80'], seed: 7, opacity: u => 1 - u, end: 3 }
  const s = make(particles(options))
  const [item] = s.evaluate(2)
  const n = item.data.length / STRIDE
  assert.ok(n > 25 && n <= 51, `${n} alive`)
  for (let i = 0; i < n; i++) {
    const p = copy(item, i)
    assert.ok(p.opacity > 0 && p.opacity <= 1 && [0, 1, 2].includes(p.color))
  }
  assert.deepEqual([...make(particles(options)).evaluate(2)[0].data], [...item.data])
  assert.notDeepEqual([...make(particles({ ...options, seed: 8 })).evaluate(2)[0].data], [...item.data])
  // Births stop at end, so nothing is left once the longest life has passed.
  assert.equal(s.evaluate(4.01)[0].data.length, 0)
  assert.throws(() => particles({ base: dot, color: () => 0 }), /give colors too/)
})

test('a 300 card grid with time offset, a radial field and particles verifies', () => {
  const field = radialField({ center: [0, 0], radius: t => 50 + t * 150, softness: 120 })
  const cards = cloner({
    base: card,
    layout: grid({ count: [20, 15], spacing: [22, 32] }),
    effectors: [
      timeOffset({ seconds: 0.8, field: invert(field) }),
      transform({ scale: track([[0, 0.2], [0.6, 1]]), rotation: track([[0, 90], [0.6, 0]]), field }),
      jitter({ rotation: 4, seed: 'deck' }),
    ],
  })
  const sparks = particles({ base: ellipse({ w: 4, h: 4, anchor: [2, 2] }), rate: 120, life: [0.4, 0.9], speed: [80, 200], gravity: [0, 300], drag: 0.8, seed: 'spark' })
  const result = verify(make(group({ x: 200, y: 150 }, [cards, sparks]), 2), { fps: 30 })
  assert.equal(result.ok, true)
  assert.equal(result.frames, 60)
})

