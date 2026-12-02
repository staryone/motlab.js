import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, mesh, transition, track, EFFECTS, TRANSITIONS } from '../src/index.js'
import { gridMesh } from '../src/addons/deform.js'
import { blur, glow, diffusion, grain, para, vignette, satsuei } from '../src/addons/fx.js'

const make = (/** @type {any} */ root) => scene({ duration: 2, size: [200, 100], root })
const close = (/** @type {number[]} */ a, /** @type {number[]} */ b) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} vs ${b}`))

const cards = () => [rect({ id: 'a', w: 10, h: 10 }), rect({ id: 'b', w: 10, h: 10, fill: 'red' })]

test('effects turn a group into a layer with every parameter filled in and read at t', () => {
  const s = make(group({ id: 'fx', effects: [glow({ radius: track([[0, 4], [2, 20]]) }), grain()] }, [rect({ w: 1, h: 1 })]))
  const [layer] = s.evaluate(1)
  assert.equal(layer.type, 'layer')
  assert.equal(layer.t, 1)
  assert.equal(layer.items.length, 1)
  assert.deepEqual(layer.effects, [
    { type: 'glow', radius: 12, strength: EFFECTS.glow.strength, threshold: EFFECTS.glow.threshold },
    { type: 'grain', ...EFFECTS.grain },
  ])
})

test('an empty effects list draws the children straight into the list', () => {
  const [item] = make(group({ effects: [] }, [rect({ id: 'r', w: 1, h: 1 })])).evaluate(0)
  assert.equal(item.id, 'r')
})

test('effects reject unknown types, unknown parameters and a non-list', () => {
  assert.throws(() => make(group({ effects: [{ type: 'bloom' }] }, [])).evaluate(0), /unknown effect "bloom"/)
  assert.throws(() => make(group({ effects: [{ type: 'blur', size: 3 }] }, [])).evaluate(0), /blur has no "size"/)
  assert.throws(() => make(group({ effects: /** @type {any} */ (blur()) }, [])).evaluate(0), /effects must be a list/)
})

test('the fx builders leave out what is not given, so the defaults apply', () => {
  assert.deepEqual(blur(), { type: 'blur', radius: 4 })
  assert.deepEqual(glow(), { type: 'glow' })
  assert.deepEqual(diffusion({ strength: 0.2 }), { type: 'diffusion', strength: 0.2 })
  assert.deepEqual(grain({ seed: 3 }), { type: 'grain', seed: 3 })
  assert.deepEqual(para({ angle: 0 }), { type: 'para', angle: 0 })
  assert.deepEqual(vignette({ radius: 0.5 }), { type: 'vignette', radius: 0.5 })
  assert.ok(Object.isFrozen(glow()))
})

test('satsuei lists diffusion, light, vignette and grain, and each part can be changed or left out', () => {
  assert.deepEqual(satsuei().map(e => e.type), ['diffusion', 'para', 'vignette', 'grain'])
  const [light, grainPart] = satsuei({ diffusion: false, vignette: false, light: { angle: 45 }, grain: { amount: 0.2 } })
  assert.equal(light.angle, 45)
  assert.equal(light.blend, 'screen')
  assert.equal(grainPart.amount, 0.2)
  assert.equal(grainPart.size, 1.2)
  assert.equal(satsuei({ diffusion: false, light: false, vignette: false, grain: false }).length, 0)
  // Every part resolves against EFFECTS without error.
  make(group({ effects: satsuei() }, [rect({ w: 1, h: 1 })])).evaluate(0)
})

test('a transition item carries both sides, clamped progress and its effect', () => {
  const s = make(transition({ id: 'cut', progress: t => t, effect: 'wipe', params: { softness: 0.1 } }, cards()))
  const [item] = s.evaluate(1.5)
  assert.equal(item.type, 'transition')
  assert.equal(item.progress, 1)
  assert.equal(item.effect, 'wipe')
  assert.deepEqual(item.params, { softness: 0.1 })
  assert.deepEqual([item.from[0].id, item.to[0].id], ['a', 'b'])
  assert.equal(item.box, undefined)
  assert.equal(make(transition({ progress: 0.3 }, cards())).evaluate(0)[0].effect, 'fade')
  assert.deepEqual(TRANSITIONS, ['fade', 'wipe', 'slide', 'circle', 'zoom', 'dissolve'])
})

test('a transition takes GLSL and refuses unknown effects or a missing progress', () => {
  const glsl = 'vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress); }'
  assert.equal(make(transition({ progress: 0.5, effect: { glsl } }, cards())).evaluate(0)[0].effect.glsl, glsl)
  assert.throws(() => transition({ progress: 0, effect: 'spin' }, cards()), /effect must be one of/)
  assert.throws(() => make(transition({ progress: 0, effect: () => 'spin' }, cards())).evaluate(0), /effect must be one of/)
  assert.throws(() => make(transition({ progress: () => NaN }, cards())).evaluate(0), /progress must be a number/)
  assert.throws(() => transition({ progress: 0 }, /** @type {any} */ ([cards()[0]])), /two nodes/)
})

test('a transition box becomes the scene px rectangle around its corners', () => {
  const at = (/** @type {any} */ node) => make(group({ x: 30, y: 20 }, [node])).evaluate(0)[0].box
  assert.deepEqual(at(transition({ progress: 0.5, box: [10, 5, 40, 30] }, cards())), [40, 25, 40, 30])
  // Turned a quarter around its own corner, the box stands up and to the left of it.
  close(at(group({ rotation: 90, scale: 2 }, [transition({ progress: 0.5, box: [0, 0, 40, 30] }, cards())])), [-30, 20, 60, 80])
})

test('a transition box must be four numbers with a size, and one squashed flat draws nothing', () => {
  assert.throws(() => make(transition({ progress: 0, box: /** @type {any} */ ([0, 0, 10]) }, cards())).evaluate(0), /box must be/)
  assert.throws(() => make(transition({ progress: 0, box: [0, 0, 0, 10] }, cards())).evaluate(0), /box must be/)
  assert.deepEqual(make(group({ scale: [1, 0] }, [transition({ progress: 0, box: [0, 0, 10, 10] }, cards())])).evaluate(0), [])
})

test('a mesh item reads its points at t and keeps its uvs and triangles', () => {
  const grid = gridMesh({ box: [0, 0, 20, 10], columns: 2, rows: 1, crop: [0, 0, 64, 32] })
  const s = make(mesh({ id: 'm', src: 'cloth', points: t => grid.points.map(v => v + t), uvs: grid.uvs, triangles: grid.triangles, smooth: false }))
  const [item] = s.evaluate(1)
  assert.equal(item.type, 'mesh')
  assert.equal(item.src, 'cloth')
  assert.equal(item.smooth, false)
  assert.deepEqual(item.points, grid.points.map(v => v + 1))
  assert.equal(item.uvs, grid.uvs)
  assert.equal(item.triangles, grid.triangles)
})

test('a mesh refuses points and uvs that do not pair up, and triangles that are not whole', () => {
  const uvs = [0, 0, 1, 0, 0, 1]
  assert.throws(() => make(mesh({ src: 'x', points: [0, 0, 1, 0], uvs, triangles: [0, 1, 2] })).evaluate(0), /same length/)
  assert.throws(() => make(mesh({ src: 'x', points: [0, 0, 1, 0, 0], uvs: [0, 0, 1, 0, 0], triangles: [0, 1, 2] })).evaluate(0), /x, y pairs/)
  assert.throws(() => make(mesh({ src: 'x', points: uvs, uvs, triangles: [0, 1] })).evaluate(0), /three vertex indices/)
})

test('gridMesh lays points over the box and uvs over the crop, row by row', () => {
  const { points, uvs, triangles } = gridMesh({ box: [10, 20, 40, 10], columns: 2, rows: 1, crop: [0, 0, 100, 50] })
  assert.deepEqual(points, [10, 20, 30, 20, 50, 20, 10, 30, 30, 30, 50, 30])
  assert.deepEqual(uvs, [0, 0, 50, 0, 100, 0, 0, 50, 50, 50, 100, 50])
  // Diagonals alternate: the first cell splits from top left to bottom right, the second from top right.
  assert.deepEqual(triangles, [0, 1, 4, 0, 4, 3, 1, 2, 4, 2, 5, 4])
  assert.ok(Object.isFrozen(points) && Object.isFrozen(uvs) && Object.isFrozen(triangles))
})

test('gridMesh defaults to an 8 by 8 grid with uvs equal to the box', () => {
  const { points, uvs, triangles } = gridMesh({ box: [0, 0, 8, 8] })
  assert.equal(points.length, 9 * 9 * 2)
  assert.equal(triangles.length, 8 * 8 * 6)
  assert.deepEqual(uvs, points)
  assert.ok(triangles.every(i => i >= 0 && i < 81))
})

test('gridMesh checks its box, crop and counts', () => {
  assert.throws(() => gridMesh({ box: /** @type {any} */ ([0, 0, 10]) }), /box must be/)
  assert.throws(() => gridMesh({ box: [0, 0, 10, 0] }), /box must be/)
  assert.throws(() => gridMesh({ box: [0, 0, 10, 10], crop: /** @type {any} */ ([0, 0]) }), /crop must be/)
  assert.throws(() => gridMesh({ box: [0, 0, 10, 10], columns: 1.5 }), /whole numbers/)
  assert.throws(() => gridMesh({ box: [0, 0, 10, 10], rows: 0 }), /whole numbers/)
})
