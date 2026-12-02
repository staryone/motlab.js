import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, length, trim, along } from '../src/addons/path.js'
import { path } from '../src/index.js'
import { toSVG } from '../src/core/path.js'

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
