import { test } from 'node:test'
import assert from 'node:assert/strict'
import RAPIER from '@dimforge/rapier2d-deterministic-compat'
import { scene, group, ellipse, instances, verify, STRIDE } from '../src/index.js'
import { rapier } from '../src/adapters/rapier.js'

await RAPIER.init()

/** A floor and a short stack of boxes and balls dropped onto it. */
const pile = (extra = {}) => rapier(RAPIER, {
  build(world, R) {
    world.createCollider(R.ColliderDesc.cuboid(400, 10).setTranslation(400, 500))
    /** @type {Record<string, import('@dimforge/rapier2d-deterministic-compat').RigidBody>} */
    const bodies = {}
    for (let i = 0; i < 12; i++) {
      const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(320 + (i % 4) * 42, 200 - Math.floor(i / 4) * 42).setRotation(i * 0.2))
      world.createCollider(i % 2 ? R.ColliderDesc.ball(20) : R.ColliderDesc.cuboid(18, 18), body)
      bodies[`b${i}`] = body
    }
    return bodies
  },
  ...extra,
})

test('the world answers any time, in any order, with the same numbers', () => {
  const inOrder = pile()
  const times = Array.from({ length: 90 }, (_, k) => k / 30)
  const expected = times.map(t => Array.from(inOrder.at(t).y))
  const shuffled = pile()
  for (const k of [60, 3, 89, 0, 45, 44, 88, 12, 30, 30, 75]) assert.deepEqual(Array.from(shuffled.at(times[k]).y), expected[k])
})

test('stepping back to a snapshot matches stepping straight through', () => {
  const world = pile({ snapshotEvery: 50 })
  const straight = world.hash(400)
  world.at(1)
  world.at(0.2)
  assert.equal(world.hash(400), straight)
  assert.equal(pile().hash(400), straight)
})

test('bodies fall under gravity and come to rest on the floor', () => {
  const world = pile()
  const start = world.at(0).y[0]
  const later = world.at(3).y[0]
  assert.ok(later > start + 100, `${start} -> ${later}`)
  assert.ok(later < 500, 'stays above the floor')
})

test('body() and instances() give group props and STRIDE data, angles in degrees', () => {
  const world = pile()
  const props = world.body('b2')
  const st = world.at(1.5)
  assert.equal(props.x(1.5), st.x[2])
  assert.equal(props.y(1.5), st.y[2])
  assert.ok(Math.abs(props.rotation(0) - 0.4 * (180 / Math.PI)) < 1e-4)
  const data = world.instances(['b0', 'b1'], { color: i => i })(1.5)
  assert.equal(data.length, 2 * STRIDE)
  assert.equal(data[0], Math.fround(st.x[0]))
  assert.equal(data[STRIDE + 6], 1)
})

test('before() runs ahead of every step with the tick and its scene time', () => {
  /** @type {number[]} */
  const ticks = []
  const world = rapier(RAPIER, {
    hz: 60,
    start: 1,
    gravity: [0, 0],
    build(w, R) {
      return { puck: w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased()) }
    },
    before({ bodies, tick, t }) {
      ticks.push(tick)
      bodies.puck.setNextKinematicTranslation({ x: 100 * (t + 1 / 60 - 1), y: 0 })
    },
  })
  assert.equal(world.at(0.5).x[0], 0, 'still before the start')
  assert.ok(Math.abs(world.body('puck').x(2) - 100) < 1e-3)
  assert.deepEqual(ticks.slice(0, 3), [0, 1, 2])
})

test('a scene drawn from the world passes verify', () => {
  const world = pile()
  const s = scene({
    duration: 2,
    size: [800, 600],
    root: group({}, [
      instances({ base: ellipse({ w: 40, h: 40, anchor: [20, 20] }), data: world.instances(world.names) }),
      group({ ...world.body('b5') }, [ellipse({ w: 10, h: 10 })]),
    ]),
  })
  assert.equal(verify(s, { fps: 30 }).ok, true)
})

test('rapier() checks its inputs', () => {
  assert.throws(() => rapier(/** @type {any} */ ({}), { build: () => ({}) }), /pass the Rapier module/)
  assert.throws(() => rapier(RAPIER, /** @type {any} */ ({})), /build\(world, RAPIER\)/)
  assert.throws(() => rapier(RAPIER, { build: () => ({}) }), /at least one body/)
  assert.throws(() => rapier(RAPIER, { build: () => /** @type {any} */ ({ ball: {} }) }), /"ball" from build is not a rigid body/)
  assert.throws(() => pile().body('nope'), /no followed body "nope"/)
})

test('rapier.dispose() frees the WASM world idempotently and refuses later steps', () => {
  const world = pile()
  world.at(0.5)
  world.dispose()
  world.dispose()
  assert.throws(() => world.at(1.5), /disposed/)
})
