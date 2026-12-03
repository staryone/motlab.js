import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, image, video, draw, track, verify } from '../src/index.js'
import { videoItems } from '../src/renderer/canvas2d.js'
import { lighting, pointLight, sunLight, spotLight } from '../src/addons/fx.js'
import { EFFECTS } from '../src/core/nodes.js'
import { lightingOf, shadowMap, visibility, sunLine, applyLighting, heightOf, boxRadii, RAYS } from '../src/renderer/lighting.js'

/** @param {Record<string, any>} options */
const setupOf = (options, scale = 1) => lightingOf({ type: 'lighting', ...EFFECTS.lighting, ...options }, scale)

/** W by H RGBA, every pixel `rgba`. @param {number} W @param {number} H @param {number[]} rgba */
const flat = (W, H, rgba) => {
  const data = new Uint8ClampedArray(W * H * 4)
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i)
  return data
}

test('lightingOf reads lights into canvas px and checks them', () => {
  const s = setupOf({ lights: [pointLight({ x: 10, y: 20, z: 30, intensity: 2, radius: 50 }), sunLight({ angle: 0, elevation: 90 }), spotLight({ cone: 20, edge: 0 })] }, 2)
  assert.deepEqual([s.lights[0].x, s.lights[0].y, s.lights[0].z, s.lights[0].radius], [20, 40, 60, 100])
  assert.deepEqual(s.lights[0].color, [2, 2, 2])
  assert.equal(s.lights[1].type, 1)
  assert.equal(s.lights[2].cosOuter, s.lights[2].cosInner)
  assert.equal(s.bevel, 12)
  assert.throws(() => setupOf({ lights: [{ type: 'laser' }] }), /type laser/)
  assert.throws(() => setupOf({ lights: Array(9).fill(pointLight()) }), /at most 8 lights/)
  assert.throws(() => setupOf({ lights: [pointLight({ color: 'nope' })] }), /cannot read the light 0 colour/)
  assert.throws(() => lighting(/** @type {any} */ ({})), /give lights/)
})

test('a flat surface under a lamp straight above gets its full light; ambient alone lights the rest', () => {
  const W = 21
  const H = 21
  const data = flat(W, H, [200, 100, 50, 255])
  applyLighting(data, W, H, setupOf({ lights: [pointLight({ x: 10.5, y: 10.5, z: 100 })], ambient: '#000000', bevel: 0 }), { height: null, normals: null, occluders: null })
  assert.deepEqual([...data.subarray((10 * W + 10) * 4, (10 * W + 10) * 4 + 4)], [200, 100, 50, 255])
  // Off to the side the light arrives slanted: less of it.
  assert.ok(data[0] < 200 && data[0] > 150)
  const dark = flat(2, 1, [200, 100, 50, 255])
  applyLighting(dark, 2, 1, setupOf({ lights: [], ambient: '#808080', bevel: 0 }), { height: null, normals: null, occluders: null })
  assert.deepEqual([...dark.subarray(0, 4)], [100, 50, 25, 255])
})

test('falloff fades a lamp to nothing at its radius, and a spot lights only its cone', () => {
  const W = 40
  const H = 1
  const data = flat(W, H, [255, 255, 255, 255])
  applyLighting(data, W, H, setupOf({ lights: [pointLight({ x: 0.5, y: 0.5, z: 1e6, radius: 20 })], ambient: '#000000', bevel: 0 }), { height: null, normals: null, occluders: null })
  assert.equal(data[0], 255)
  assert.ok(data[10 * 4] > 50 && data[10 * 4] < 80, 'a quarter at half the radius')
  assert.equal(data[25 * 4], 0)
  const spot = flat(41, 1, [255, 255, 255, 255])
  applyLighting(spot, 41, 1, setupOf({ lights: [spotLight({ x: 20.5, y: 0.5, z: 30, angle: 0, cone: 10, edge: 0 })], ambient: '#000000', bevel: 0 }), { height: null, normals: null, occluders: null })
  assert.ok(spot[30 * 4] > 0, 'lit to the right, where it points')
  assert.equal(spot[10 * 4], 0, 'dark behind it')
})

test('a bevel tilts the surface toward the light on the near edge and away on the far one', () => {
  const W = 60
  const H = 20
  const shape = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 15; x < 45; x++) shape.set([255, 255, 255, 255], (y * W + x) * 4)
  const height = heightOf(shape, W, H, 4)
  const data = shape.slice()
  applyLighting(data, W, H, setupOf({ lights: [sunLight({ angle: 0, elevation: 45 })], ambient: '#000000', bevel: 4, depth: 2 }), { height, normals: null, occluders: null })
  const row = (/** @type {number} */ x) => data[(10 * W + x) * 4]
  // The sun's rays travel right, so they come from the left: the left edge faces them.
  assert.ok(row(16) > row(30), 'the left edge turns toward the light')
  assert.ok(row(43) < row(30), 'the right edge turns away')
})

test('a normal map sets the surface direction, with green up by default', () => {
  const normals = flat(1, 1, [128, 255, 128, 255])
  const data = flat(1, 1, [255, 255, 255, 255])
  // A sun from the top: rays travel down.
  const up = setupOf({ lights: [sunLight({ angle: 90, elevation: 0 })], ambient: '#000000', bevel: 0 })
  applyLighting(data, 1, 1, up, { height: null, normals, occluders: null })
  assert.ok(data[0] > 250, 'a surface facing up meets light from the top')
  const flipped = flat(1, 1, [255, 255, 255, 255])
  applyLighting(flipped, 1, 1, setupOf({ lights: [sunLight({ angle: 90, elevation: 0 })], ambient: '#000000', bevel: 0, normalY: 'down' }), { height: null, normals, occluders: null })
  assert.equal(flipped[0], 0)
})

test('occluders cast shadows away from each light, and an occluder is lit itself', () => {
  const W = 50
  const H = 11
  const occluders = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 20; x < 23; x++) occluders[(y * W + x) * 4 + 3] = 255
  const setup = setupOf({ lights: [pointLight({ x: 5.5, y: 5.5, z: 10 })], ambient: '#000000', bevel: 0, softness: 0 })
  const map = shadowMap(setup.lights[0], occluders, W, H)
  assert.equal(map.length, RAYS)
  assert.ok(map[0] >= 14 && map[0] <= 16, 'the ray going right stops at the wall')
  const line = sunLine(setup.lights[0], W, H)
  assert.equal(visibility(setup.lights[0], map, 10.5, 5.5, 0, line), 1)
  assert.equal(visibility(setup.lights[0], map, 35.5, 5.5, 0, line), 0)
  const data = flat(W, H, [255, 255, 255, 255])
  applyLighting(data, W, H, setup, { height: null, normals: null, occluders })
  assert.ok(data[(5 * W + 10) * 4] > 0)
  assert.equal(data[(5 * W + 35) * 4], 0)
  assert.ok(data[(5 * W + 21) * 4] > 0, 'the wall itself')
  const sun = setupOf({ lights: [sunLight({ angle: 0, elevation: 30 })], ambient: '#000000', bevel: 0, softness: 0 })
  const sunMap = shadowMap(sun.lights[0], occluders, W, H)
  assert.equal(visibility(sun.lights[0], sunMap, 35.5, 5.5, 0, sunLine(sun.lights[0], W, H)), 0)
  assert.equal(visibility(sun.lights[0], sunMap, 10.5, 5.5, 0, sunLine(sun.lights[0], W, H)), 1)
})

test('heightOf blurs alpha in floats with three boxes that add up to the asked Gaussian', () => {
  const W = 101
  const rgba = new Uint8ClampedArray(W * W * 4)
  rgba[(50 * W + 50) * 4 + 3] = 255
  const h = heightOf(rgba, W, W, 6)
  const total = h.reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(total - 1) < 1e-4, 'nothing lost away from the edges')
  let mean = 0
  let spread = 0
  for (let i = 0; i < W * W; i++) mean += ((i % W) * h[i]) / total
  for (let i = 0; i < W * W; i++) spread += ((i % W) - mean) ** 2 * h[i] / total
  assert.ok(Math.abs(mean - 50) < 1e-4)
  assert.ok(Math.abs(Math.sqrt(spread) - 6) < 0.6, `spread ${Math.sqrt(spread)}`)
  const radii = boxRadii(6)
  assert.equal(radii.length, 3)
  assert.ok(radii.every(r => Number.isInteger(r)))
})

test('lighting reads each light\'s Values at t and draws the nodes it is given in the layer\'s place', () => {
  const s = scene({
    duration: 2, size: [100, 100],
    root: group({ x: 10, effects: [lighting({ lights: [pointLight({ x: track([[0, 0], [2, 100]]) })], occluders: rect({ w: 5, h: 5 }), normals: group({}, [rect({ w: 1, h: 1 })]) })] }, [rect({ w: 10, h: 10 })]),
  })
  const [layer] = s.evaluate(1)
  assert.ok(layer.type === 'layer')
  if (layer.type !== 'layer' || !layer.effects) return
  const fx = layer.effects[0]
  assert.equal(fx.lights[0].x, 50)
  assert.ok(Array.isArray(fx.occluders) && fx.occluders[0].type === 'shape')
  assert.equal(fx.occluders[0].matrix[4], 10, 'drawn where the group is')
  assert.ok(Array.isArray(fx.normals))
})

test('effect nodes participate in scene indexing, overrides, verify() draw checks and video preparation', () => {
  assert.throws(() => scene({
    duration: 1, size: [50, 50],
    root: group({ effects: [lighting({ lights: [], occluders: rect({ id: 'dup', w: 5, h: 5 }) })] }, [rect({ id: 'dup', w: 10, h: 10 })]),
  }), /used twice/)

  const s = scene({
    duration: 1, size: [50, 50],
    assets: { videos: { mask: './mask.mp4' } },
    root: group({ effects: [lighting({ lights: [], occluders: group({}, [rect({ id: 'wall', x: 5, w: 5, h: 5 }), video({ src: 'mask', w: 10, h: 10 })]) })] }, [rect({ w: 10, h: 10 })]),
  })
  const list = s.evaluate(0.5, { overrides: { 'wall.x': 25 } })
  const fx = list[0].type === 'layer' ? list[0].effects?.[0] : null
  assert.equal(fx?.occluders[0].matrix[4], 25)
  assert.equal(videoItems(list).length, 1, 'videoItems finds videos nested inside effect nodes')

  let counter = 0
  const impure = scene({
    duration: 1, size: [50, 50],
    root: group({ effects: [lighting({ lights: [], normals: draw({ id: 'bad', draw: ctx => ctx.fillRect(++counter, 0, 1, 1) }) })] }, [rect({ w: 10, h: 10 })]),
  })
  assert.equal(verify(impure, { fps: 10 }).ok, false)

  assert.throws(() => setupOf({ lights: [], shininess: 0 }), /shininess above 0/)
  assert.throws(() => setupOf({ lights: [], specular: -1 }), /specular must be 0 or more/)
})
