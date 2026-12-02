import { test } from 'node:test'
import assert from 'node:assert/strict'
import { path, track, scene, group, shape, verify } from '../src/index.js'
import { Path, MOVE, LINE, CUBIC, CLOSE, ARGS } from '../src/core/path.js'
import { toCurves, length } from '../src/addons/path.js'
import { keyform, blendShapes, shapeType, lattice, warp, skin } from '../src/addons/deform.js'
import { rig } from '../src/addons/rig.js'

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const closeAll = (a, b, tol = 1e-9) => {
  assert.equal(a.length, b.length)
  a.forEach((v, i) => close(v, b[i], tol))
}
/** Every x, y a curves-only path draws through or pulls toward. */
const pointsOf = p => {
  const out = []
  for (let i = 0; i < p.data.length; i += 1 + ARGS[p.data[i]]) out.push(...p.data.slice(i + 1, i + 1 + ARGS[p.data[i]]))
  return out
}
const tri = (dx = 0) => path().moveTo(0 + dx, 0).lineTo(10 + dx, 0).lineTo(5 + dx, 8).closePath()

test('toCurves keeps the shape but draws it with moves, lines and cubics only', () => {
  const p = path().ellipse(50, 50, 40, 20, 0.3, 0, Math.PI * 2).roundRect(0, 0, 30, 20, 5).rect(5, 5, 3, 3).arc(0, 0, 10, 0, 1)
  const curves = toCurves(p)
  for (let i = 0; i < curves.data.length; i += 1 + ARGS[curves.data[i]]) assert.ok([MOVE, LINE, CUBIC, CLOSE].includes(curves.data[i]))
  close(length(curves), length(p), 1e-9)
})

test('keyform blends numbers, arrays, paths and objects across its keys, holding past the ends', () => {
  const turn = t => t
  const k = keyform(turn, [[-1, { x: -10, p: tri(-5), c: [0, 0] }], [0, { x: 0, p: tri(), c: [1, 1] }], [1, { x: 30, p: tri(5), c: [3, 1] }]])
  assert.equal(k(0.5).x, 15)
  assert.deepEqual(k(0.5).c, [2, 1])
  closeAll(pointsOf(k(-0.5).p), pointsOf(tri(-2.5)))
  assert.equal(k(5).x, 30)
  assert.equal(k(-5), k(-5))
  assert.throws(() => keyform(turn, [[0, tri()], [1, path().moveTo(0, 0)]])(0.5), /same commands/)
})

test('a two-input keyform interpolates its grid bilinearly and needs every corner', () => {
  const k = keyform([t => t, () => 0.5], [[[0, 0], 0], [[1, 0], 10], [[0, 1], 100], [[1, 1], 110]])
  close(k(0.25), 0.25 * 10 + 0.5 * 100)
  assert.throws(() => keyform([() => 0, () => 0], [[[0, 0], 0], [[1, 0], 1], [[0, 1], 2]]), /1 key combination is missing/)
  assert.throws(() => keyform(() => 0, [[[0, 1], 0]]), /needs 1 key value/)
})

test('blendShapes adds each target\'s difference from the base by its weight', () => {
  const smile = blendShapes([0, 0, 10, 0], [[[0, -4, 10, -4], t => t], [[0, 2, 10, 2], 0.5]])
  closeAll(smile(1), [0, -3, 10, -3])
  closeAll(smile(0), [0, 1, 10, 1])
})

test('shapeType tweens paths point by point in a track', () => {
  const morph = track([[0, tri()], [1, tri(10)]], { type: shapeType })
  closeAll(pointsOf(morph(0.5)), pointsOf(tri(5)))
})

test('a lattice at rest leaves a shape alone, and moving its points warps the shape smoothly', () => {
  const grid = lattice({ box: [0, 0, 100, 100], columns: 2, rows: 2 })
  assert.equal(grid.rest.length, 18)
  const circle = path().ellipse(50, 50, 40, 40, 0, 0, Math.PI * 2)
  closeAll(pointsOf(warp(circle, grid, grid.rest)(0)), pointsOf(toCurves(circle)))
  const lean = grid.map((x, y, u, v) => [x + 20 * (1 - v), y])
  const leaned = /** @type {Path} */ (warp(circle, grid, lean)(0))
  const top = pointsOf(toCurves(circle))
  const moved = pointsOf(leaned)
  for (let i = 0; i < top.length; i += 2) close(moved[i], top[i] + 20 * (1 - top[i + 1] / 100), 1e-9)
  // Outside the box the edge cells carry on.
  closeAll(/** @type {number[]} */ (warp([0, -50], grid, lean)(0)), [30, -50])
  assert.throws(() => warp(circle, grid, [0, 0])(0), /has 9 points, got 1/)
})

test('skin leaves the bind pose alone and bends a shape with its bones, blending at the joint', () => {
  const r = rig({ bones: {
    upper: { x: 0, y: 0, length: 100 },
    lower: { parent: 'upper', x: 100, rotation: t => 90 * t, length: 100 },
  } })
  const limb = path().moveTo(0, -10).lineTo(200, -10).lineTo(200, 10).lineTo(0, 10).closePath()
  const bent = skin(limb, r, { falloff: 20 })
  closeAll(pointsOf(bent(0)), pointsOf(toCurves(limb)), 1e-9)
  const p = pointsOf(bent(1))
  // The far end rides on the lower bone, turned 90 degrees about the joint at (100, 0).
  closeAll([p[2], p[3]], [110, 100], 1e-6)
  closeAll([p[0], p[1]], [0, -10], 1e-6)
  const points = skin([100, -10], r)(1)
  assert.ok(points[0] > 100 && points[1] < 0, 'a point at the joint blends between both bones')
})

test('a scene with keyforms, warps and skins verifies', () => {
  const r = rig({ bones: { a: { length: 80 }, b: { parent: 'a', x: 80, rotation: t => 40 * Math.sin(t * 4), length: 80 } } })
  const grid = lattice({ box: [0, -20, 160, 40], columns: 4, rows: 1 })
  const wave = keyform(t => Math.sin(t * 3), [[-1, grid.map((x, y) => [x, y - 10])], [1, grid.map((x, y) => [x, y + 10])]])
  const band = path().moveTo(0, -8).lineTo(160, -8).lineTo(160, 8).lineTo(0, 8).closePath()
  const root = group({ x: 100, y: 100 }, [
    shape({ path: skin(band, r), fill: '#f80' }),
    shape({ path: warp(band, grid, wave), fill: '#08f', y: 60 }),
  ])
  assert.equal(verify(scene({ duration: 2, size: [400, 300], root }), { fps: 30 }).ok, true)
})
