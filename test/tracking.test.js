import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, verify } from '../src/index.js'
import { tracking, homography, applyHomography, quad, grow, invert3 } from '../src/addons/tracking.js'
import { distort, ripple, shockwave, bulge, swirl, push, crack, cornerPin, lightWrap } from '../src/addons/fx.js'
import { EFFECTS } from '../src/core/nodes.js'
import { packWarps, warpAt, applyWarp, pinInverse, applyPin, applyLightWrap, hash2 } from '../src/renderer/warp.js'

const close = (/** @type {number} */ a, /** @type {number} */ b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`)

/** A track file as track.py writes it: 10 fps, a points track that loses frames 2 and 3, and a plane. */
const file = {
  width: 1000, height: 500, fps: 10,
  times: Array.from({ length: 6 }, (_, i) => i / 10),
  tracks: {
    dot: { kind: 'points', first: 0, points: [[100, 100, 200, 100], [110, 100, 210, 100], null, null, [140, 100, 240, 100], [150, 100, 250, 100]], confidence: [1, 1, 0, 0, 1, 1] },
    screen: { kind: 'plane', first: 1, corners: [[0, 0, 100, 0, 100, 50, 0, 50], [10, 0, 110, 0, 110, 50, 10, 50], [20, 0, 120, 0, 120, 50, 20, 50], [30, 0, 130, 0, 130, 50, 30, 50], [40, 0, 140, 0, 140, 50, 40, 50]], confidence: [1, 1, 1, 1, 1] },
    spin: { kind: 'points', first: 0, points: [[0, 0, 10, 0], [0, 0, 0, 20]], confidence: [1, 1] },
  },
}

test('a homography maps the corners it was made from, and quad and grow shape corners', () => {
  const from = /** @type {import('../src/addons/tracking.js').Quad} */ ([[0, 0], [100, 0], [100, 50], [0, 50]])
  const to = /** @type {import('../src/addons/tracking.js').Quad} */ ([[10, 20], [200, 30], [180, 160], [5, 120]])
  const h = homography(from, to)
  from.forEach((p, i) => {
    const [x, y] = applyHomography(h, p[0], p[1])
    close(x, to[i][0])
    close(y, to[i][1])
  })
  const back = applyHomography(invert3(h), 200, 30)
  close(back[0], 100)
  close(back[1], 0)
  assert.deepEqual(quad(50, 50, 20, 10), [[40, 45], [60, 45], [60, 55], [40, 55]])
  const out = grow(from, 2)
  close(out[0][0], -2)
  close(out[0][1], -2)
  close(out[2][0], 102)
  assert.throws(() => invert3([1, 2, 3, 2, 4, 6, 0, 0, 0]), /in a line/)
})

test('tracking holds the frame shown, fills lost frames between kept ones, and maps into the scene', () => {
  const tk = tracking(file)
  const dot = tk.point('dot')
  assert.deepEqual(dot(0.15), [110, 100], 'holds frame 1 until frame 2 shows')
  assert.deepEqual(dot(0.2), [120, 100], 'frame 2 was lost: a third of the way from frame 1 to frame 4')
  assert.deepEqual(dot(0.3), [130, 100])
  assert.deepEqual(tk.point('dot', 1)(0.4), [240, 100])
  const blended = tk.point('dot', 0, { mode: 'blend' })
  close(blended(0.05)[0], 105)
  const fitted = tk.point('dot', 0, { fit: [0, 0, 500, 250] })
  assert.deepEqual(fitted(0), [50, 50])
  const shifted = tk.point('dot', 0, { time: t => t + 0.5 })
  assert.deepEqual(shifted(0), [150, 100])
  assert.deepEqual(tk.plane('screen')(0), [[0, 0], [100, 0], [100, 50], [0, 50]], 'before its first frame, the first')
  assert.deepEqual(tk.plane('screen')(0.3)[0], [20, 0])
  assert.equal(tk.confidence('dot')(0.25), 0)
  assert.throws(() => tk.point('nope')(0), /no track "nope"/)
})

test('tracking follow turns a group with the track, and carry moves points from the first frame', () => {
  const tk = tracking(file)
  const f = tk.follow('spin')
  assert.equal(f.x(0.1), 0)
  close(f.rotation(0.1), 90)
  close(f.scale(0.1), 2)
  const carried = tk.carry('screen', [[50, 25]])(0.4)
  close(carried[0][0], 80)
  const smooth = tracking(file, { smooth: 1 }).point('dot')(0.1)
  assert.ok(smooth[0] > 100 && smooth[0] < 120, 'smoothed toward its neighbours')
  const s = scene({ duration: 0.5, size: [100, 100], root: group({ ...tk.follow('dot') }, [rect({ w: 5, h: 5 })]) })
  assert.equal(verify(s, { fps: 10 }).ok, true)
})

test('warps move pixels as their types say, and the crack hash is a fixed sequence', () => {
  const { packed, count } = packWarps([bulge({ x: 50, y: 50, amount: 0.5, radius: 40 })], 1)
  const [ox] = warpAt(60, 50, packed, count)
  assert.ok(ox < 0, 'a bulge reads from nearer the middle, so it magnifies')
  assert.deepEqual(warpAt(200, 50, packed, count), [0, 0, 0, 0], 'nothing outside its radius')
  const turned = packWarps([swirl({ x: 0, y: 0, angle: Math.PI / 2, radius: 1e9 })], 1)
  const [sx, sy] = warpAt(10, 0, turned.packed, turned.count)
  close(10 + sx, 0, 1e-3)
  close(sy, 10, 1e-3)
  const shoved = packWarps([push({ x: 0, y: 0, dx: 5, dy: -3 })], 1)
  // The picture moves by dx, dy, so each pixel reads from the other way.
  assert.deepEqual(warpAt(7, 7, shoved.packed, shoved.count).slice(0, 2), [-5, 3])
  const young = packWarps([ripple({ x: 0, y: 0, age: 0 })], 1)
  assert.deepEqual(warpAt(10, 0, young.packed, young.count), [0, 0, 0, 0], 'a ripple that has not started moves nothing')
  assert.equal(hash2(3, 7), hash2(3, 7))
  assert.notEqual(hash2(3, 7), hash2(7, 3))
  assert.ok(hash2(1, 2) >= 0 && hash2(1, 2) <= 1)
  const broken = packWarps([crack({ x: 0, y: 0, radius: 100, seed: 4 })], 1)
  assert.deepEqual(warpAt(30, 20, broken.packed, broken.count), warpAt(30, 20, broken.packed, broken.count))
  assert.throws(() => packWarps([{ type: 'melt' }], 1), /unknown warp "melt"/)
  assert.throws(() => packWarps(Array(9).fill(push({ dx: 1, dy: 1 })), 1), /at most 8 warps/)
})

test('a warp built with start ages with t, and the effect reads it per frame', () => {
  const w = /** @type {any} */ (shockwave({ x: 10, y: 10, start: 1 }))
  assert.equal(w.age(3), 2)
  const s = scene({ duration: 2, size: [20, 20], root: group({ effects: [distort([w])] }, [rect({ w: 20, h: 20 })]) })
  const [layer] = s.evaluate(1.5)
  assert.ok(layer.type === 'layer' && layer.effects?.[0].warps[0].age === 0.5)
})

test('applyWarp with a push moves the picture, and applyPin lays a box onto corners', () => {
  const W = 8
  const data = new Uint8ClampedArray(W * W * 4)
  data.set([255, 0, 0, 255], (2 * W + 2) * 4)
  const { packed, count } = packWarps([push({ dx: 3, dy: 0 })], 1)
  const moved = data.slice()
  applyWarp(moved, W, W, packed, count)
  assert.deepEqual([...moved.subarray((2 * W + 5) * 4, (2 * W + 5) * 4 + 4)], [255, 0, 0, 255], 'what was at x 2 shows at x 5')
  const pinned = data.slice()
  const effect = { ...EFFECTS.cornerPin, type: 'cornerPin', box: [0, 0, 8, 8], to: [[4, 0], [12, 0], [12, 8], [4, 8]] }
  applyPin(pinned, W, W, pinInverse(effect, 1, [8, 8]), [0, 0, 8, 8])
  assert.equal(pinned[(2 * W + 6) * 4 + 3], 255, 'the dot moved 4 px right')
  assert.equal(pinned[(2 * W + 2) * 4 + 3], 0)
  assert.throws(() => pinInverse({ ...effect, to: [[0, 0]] }, 1, [8, 8]), /four corners/)
  assert.throws(() => cornerPin(/** @type {any} */ ({})), /give to/)
})

test('light wrap screens the blurred backdrop on where the layer\'s edge is soft', () => {
  const layer = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0])
  const behind = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255])
  const soft = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0])
  applyLightWrap(layer, behind, soft, 0.5)
  assert.equal(layer[0], 0, 'deep inside, no wrap')
  assert.ok(layer[4] > 120, 'at the edge the light comes in')
  assert.deepEqual([...layer.subarray(8)], [0, 0, 0, 0], 'outside stays empty')
  assert.deepEqual(lightWrap({ radius: 4 }), { type: 'lightWrap', radius: 4 })
})

test('tracking guards degenerate homographies, missing frames, duplicate timestamps and perspective scale', () => {
  assert.throws(() => homography([[0, 0], [10, 0], [10, 10], [0, 10]], [[0, 0], [5, 0], [10, 0], [15, 0]]), /in a line/)
  assert.throws(() => applyHomography([1, 0, 0, 0, 1, 0, 1, 0, -1], 1, 0), /vanishing line/)
  assert.throws(() => tracking({ width: 100, height: 100, fps: 10, times: [], tracks: {} }), /non-empty times/)
  assert.throws(() => tracking({ width: 0, height: 100, fps: 10, times: [0], tracks: {} }), /width and height/)

  const edge = tracking({
    width: 1000, height: 500, fps: 10,
    times: [0, 0, 0.1],
    tracks: {
      empty: { kind: 'points', first: 0, points: [null, null], confidence: [0, 0] },
      dup: { kind: 'points', first: 0, points: [[10, 20, 10, 20], [30, 40, 30, 40], [50, 60, 50, 60]], confidence: [1, 1, 1] },
      persp: {
        kind: 'plane', first: 0,
        corners: [[400, 200, 500, 200, 500, 300, 400, 300], [350, 150, 550, 150, 600, 350, 300, 350]],
        confidence: [1, 1],
      },
      mask: { kind: 'matte', first: 0, file: './m.mp4', confidence: [] },
    },
  })
  assert.throws(() => edge.point('empty')(0), /no valid frames/)
  assert.deepEqual(edge.point('dup', 0, { mode: 'blend' })(-0.1), [10, 20])
  assert.equal(Number.isFinite(edge.follow('dup').scale(0.1)), true)
  // Perspective plane at frame 1 widens from 100x100 to trapezoid ~250 wide by 200 tall (~5x area -> scale ~2.2).
  const pScale = edge.follow('persp').scale(0.05)
  assert.ok(pScale > 2.0 && pScale < 2.5, `expected local Jacobian scale ~2.2, got ${pScale}`)
  assert.ok(edge.matte('mask').time(0) >= 0)
})
