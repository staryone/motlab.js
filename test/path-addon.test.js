import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, length, trim, along, brush } from '../src/addons/path.js'
import { path, scene, shape, verify } from '../src/index.js'
import { toSVG, pathBounds, ARGS, ELLIPSE, MOVE, LINE } from '../src/core/path.js'

const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}`)

test('parse reads absolute and relative commands, shorthand curves and compact numbers', () => {
  assert.deepEqual(parse('M10 20 L30 40 Z').data, [0, 10, 20, 1, 30, 40, 9])
  assert.deepEqual(parse('m10 20 l5 5 h10 v-5').data, [0, 10, 20, 1, 15, 25, 1, 25, 25, 1, 25, 20])
  assert.deepEqual(parse('M0 0 C0 10 10 10 10 0 S20-10 20 0').data, [0, 0, 0, 2, 0, 10, 10, 10, 10, 0, 2, 10, -10, 20, -10, 20, 0])
  assert.deepEqual(parse('M0 0Q5 10 10 0T20 0').data, [0, 0, 0, 3, 5, 10, 10, 0, 3, 15, -10, 20, 0])
  assert.deepEqual(parse('M1e1,.5-.5.5').data, [0, 10, 0.5, 1, -0.5, 0.5])
  assert.throws(() => parse('10 10'), SyntaxError)
  assert.throws(() => parse('M0 0 Z 5'), SyntaxError)
})

test('parse turns arcs into exact ellipse commands, including compact flags', () => {
  const p = parse('M0 50 A50 50 0 0 1 100 50')
  assert.equal(p.data[3], 6)
  // Cubic arcs stay within 0.03% of a true circle.
  close(length(p), Math.PI * 50, Math.PI * 50 * 3e-4)
  assert.deepEqual(parse('M0 50 a50 50 0 0110 0').data.slice(3, 4), [6])
  // Degenerate zero-length arcs must be skipped rather than emitting NaN.
  const degenerate = parse('M10 10 A5 5 0 0 1 10 10 L20 10')
  assert.ok(degenerate.data.every(Number.isFinite))
  assert.deepEqual(degenerate.data, [0, 10, 10, 1, 20, 10])
})

test('length measures lines, rects, curves and circles', () => {
  close(length(path().moveTo(0, 0).lineTo(30, 40)), 50)
  close(length(path().rect(0, 0, 10, 20)), 60)
  close(length(path().arc(0, 0, 50, 0, Math.PI * 2)), Math.PI * 100, 0.05)
  close(length(path().roundRect(0, 0, 100, 100, 10)), 400 - 80 + Math.PI * 20, 0.02)
  close(length(path().moveTo(0, 0).quadraticCurveTo(50, 0, 100, 0)), 100, 1e-6)
})

test('trim keeps the part between two fractions of the length', () => {
  const line = path().moveTo(0, 0).lineTo(100, 0)
  const half = trim(line, 0.25, 0.75)
  close(length(half), 50)
  assert.deepEqual(half.data, [0, 25, 0, 1, 75, 0])
  const curve = path().moveTo(0, 0).bezierCurveTo(0, 100, 100, 100, 100, 0)
  close(length(trim(curve, 0, 0.5)), length(curve) / 2, 1e-3)
  assert.equal(trim(line, 0.8, 0.2).data.length, 0)
})

test('trim across subpaths starts a new subpath where the source does', () => {
  const two = path().moveTo(0, 0).lineTo(10, 0).moveTo(0, 10).lineTo(10, 10)
  assert.deepEqual(trim(two, 0, 1).data, [0, 0, 0, 1, 10, 0, 0, 0, 10, 1, 10, 10])
})

test('along gives the point and the direction of travel in degrees', () => {
  const line = path().moveTo(0, 0).lineTo(0, 100)
  const mid = along(line, 0.5)
  close(mid.x, 0)
  close(mid.y, 50)
  close(mid.angle, 90)
  const quarter = along(path().arc(0, 0, 10, 0, Math.PI * 2), 0.25)
  close(quarter.x, 0, 0.01)
  close(quarter.y, 10, 0.01)
  close(quarter.angle, 180, 0.5)
})

test('toSVG writes path data that draws what the canvas commands draw', () => {
  assert.equal(toSVG(path().rect(0, 0, 10, 20)), 'M0 0h10v20h-10Z')
  assert.equal(toSVG(path().moveTo(1, 2).lineTo(3, 4).closePath()), 'M1 2L3 4Z')
  const circle = toSVG(path().arc(50, 50, 10, 0, Math.PI * 2))
  assert.equal(circle, 'M60 50A10 10 0 0 1 40 50A10 10 0 0 1 60 50')
  assert.match(toSVG(path().roundRect(0, 0, 100, 50, 10)), /^M10 0H90A10 10 0 0 1 100 10V40/)
})

/** The round dabs of a brush path: centre and radius of each ellipse command. @param {import('../src/core/path.js').Path} p */
function dabs(p) {
  /** @type {[number, number, number][]} */
  const out = []
  for (let i = 0; i < p.data.length; i += 1 + ARGS[p.data[i]]) if (p.data[i] === ELLIPSE) out.push([p.data[i + 1], p.data[i + 2], p.data[i + 3]])
  return out
}

test('brush lays round dabs along the line at the given width, and pieces between them wound the same way', () => {
  const stroke = brush(path().moveTo(0, 0).lineTo(100, 0), { width: 10 })
  assert.deepEqual(pathBounds(stroke), [-5, -5, 105, 5])
  const d = dabs(stroke)
  assert.ok(d.length >= 40)
  for (const [, y, r] of d) {
    assert.equal(y, 0)
    assert.equal(r, 5)
  }
  // Every quad between dabs runs clockwise on screen, as the dabs do.
  for (let i = 0; i < stroke.data.length; i += 1 + ARGS[stroke.data[i]]) {
    if (stroke.data[i] !== MOVE || stroke.data[i + 1 + 2] !== LINE) continue
    const pts = []
    for (let k = i, n = 0; n < 4; k += 1 + ARGS[stroke.data[k]], n++) pts.push(stroke.data[k + 1], stroke.data[k + 2])
    let area = 0
    for (let k = 0; k < 8; k += 2) area += pts[k] * pts[(k + 3) % 8] - pts[(k + 2) % 8] * pts[k + 1]
    assert.ok(area > 0)
  }
})

test('brush tapers its ends, follows pressure, and draws part of itself with a narrowing tip', () => {
  const line = path().moveTo(0, 0).lineTo(200, 0)
  const tapered = dabs(brush(line, { width: 20, taper: 50 }))
  // The very end has no width at all, so the first dab drawn is the next one, already a little open.
  assert.ok(tapered[0][2] < 2 && tapered[0][0] > 0, 'thin at the start')
  assert.ok((tapered.at(-1)?.[2] ?? 0) < 2, 'and at the end')
  assert.equal(Math.max(...tapered.map(d => d[2])), 10)
  const pressed = dabs(brush([[0, 0, 0.2], [100, 0, 1], [200, 0, 0.2]], { width: 20 }))
  const mid = pressed.reduce((best, dab) => (Math.abs(dab[0] - 100) < Math.abs(best[0] - 100) ? dab : best))
  assert.ok(Math.abs(mid[2] - 10) < 0.5, 'full at the middle point')
  assert.ok(Math.abs(pressed[0][2] - 2) < 1e-9, 'light at the first point')
  const half = brush(line, { width: 20, end: 0.5, tip: 30 })
  assert.ok(Math.abs(pathBounds(half)[2] - 100) < 1e-6, 'drawn to halfway')
  // The point being drawn has no width, so the last dab is just behind it, and narrow.
  const last = dabs(half).at(-1)
  assert.ok(last && last[2] < 2 && last[0] < 100, 'the tip being drawn is narrow')
})

test('brush jitter wavers the width the same way every time, by seed', () => {
  const line = path().moveTo(0, 0).bezierCurveTo(50, 80, 150, -80, 200, 0)
  const a = brush(line, { width: 12, jitter: 0.4, seed: 1 })
  assert.deepEqual(brush(line, { width: 12, jitter: 0.4, seed: 1 }).data, a.data)
  assert.notDeepEqual(brush(line, { width: 12, jitter: 0.4, seed: 2 }).data, a.data)
  assert.throws(() => brush(line, { width: 0 }), /width must be above 0/)
  assert.throws(() => brush(/** @type {any} */ ('M0 0'), {}), /give a path, or points/)
  assert.equal(verify(scene({ duration: 1, size: [200, 100], root: shape({ path: t => brush(line, { width: 8, end: t, tip: 20 }), fill: '#123' }) }), { fps: 10 }).ok, true)
})
