import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, ellipse, rect, instances, verify, STRIDE } from '../src/index.js'
import { physics, circle, box, pin, link, simParticles } from '../src/addons/physics.js'

const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const floor = [{ point: [0, 500], normal: [0, -1] }]
const angleOf = (st, i) => (Math.atan2(st.s[i], st.c[i]) * 180) / Math.PI

test('a falling ball follows gravity, bounces off a plane and comes to rest on it', () => {
  const w = physics({ bodies: [{ id: 'ball', shape: circle(20), x: 0, y: 100, restitution: 0.6 }], planes: floor })
  close(w.at(0.5).y[0], 100 + 0.5 * 980 * 0.25, 1)
  const ys = Array.from({ length: 40 }, (_, i) => w.at(0.6 + i * 0.05).y[0])
  assert.ok(Math.max(...ys) <= 480.5, 'never sinks into the floor')
  assert.ok(ys.some((y, i) => i > 0 && y < ys[i - 1]), 'it bounces back up')
  close(w.at(6).y[0], 480, 0.5)
})

test('boxes land flat, stack, and keep still', () => {
  const w = physics({
    bodies: [{ shape: box(80, 30), x: 0, y: 300, angle: 15 }, { shape: box(60, 30), x: 10, y: 200, angle: -10 }],
    planes: floor,
  })
  const st = w.at(5)
  close(st.y[0], 485, 1)
  close(angleOf(st, 0), 0, 0.5)
  close(st.y[1], 455, 1.5)
  close(angleOf(st, 1), 0, 1)
  close(w.at(5.5).y[1], st.y[1], 0.05)
  close(w.at(5.5).x[1], st.x[1], 0.5)
})

test('pins spring back, turn back, and break when pulled too far', () => {
  const springy = physics({ gravity: [0, 0], bodies: [{ id: 'card', shape: box(40, 28), x: 100, y: 100, vx: 300, spin: 200 }], joints: [pin({ body: 'card', hz: 2, angleHz: 2 })] })
  assert.ok(springy.at(0.1).x[0] > 110)
  close(springy.at(3).x[0], 100, 3)
  const hard = physics({ gravity: [0, 0], bodies: [{ id: 'card', shape: box(40, 28), x: 100, y: 100, vx: 3000 }], joints: [pin({ body: 'card', hz: 2, breakAt: 30 })] })
  assert.equal(hard.at(0.5).broken[0], 1)
  assert.ok(hard.at(0.5).x[0] > 800, 'free once broken')
  const chain = physics({ bodies: [{ id: 'a', shape: circle(8), x: 0, y: 0 }, { id: 'b', shape: circle(8), x: 0, y: 60 }], joints: [pin({ body: 'a' }), link({ a: 'a', b: 'b' })] })
  const st = chain.at(2)
  close(Math.hypot(st.x[1] - st.x[0], st.y[1] - st.y[0]), 60, 0.5)
  close(st.x[0], 0, 0.5)
})

test('a heavy ball knocks pinned cards loose and a kinematic paddle pushes without being pushed', () => {
  const cards = Array.from({ length: 6 }, (_, i) => ({ shape: box(40, 28), x: 100 + i * 50, y: 0 }))
  const w = physics({
    gravity: [0, 0],
    bodies: [{ id: 'ball', shape: circle(30), x: -100, y: 0, vx: 1500, density: 8 }, ...cards],
    joints: cards.map((_, i) => pin({ body: i + 1, hz: 3, breakAt: 25 })),
  })
  const st = w.at(1)
  assert.ok(st.broken.reduce((a, b) => a + b, 0) >= 3)
  assert.ok(st.x[0] > 400, 'the ball goes through')
  const paddle = physics({
    gravity: [0, 0],
    bodies: [{ id: 'paddle', shape: box(20, 100), kinematic: t => [t * 200, 0] }, { id: 'puck', shape: circle(10), x: 60, y: 0 }],
  })
  close(paddle.at(1).x[0], 200, 1e-9)
  assert.ok(paddle.at(1).x[1] > 210)
})

test('the world is a pure function of time and its state hashes the same on every engine', () => {
  const world = () => physics({
    gravity: [0, 900],
    planes: [{ point: [0, 400], normal: [0, -1] }, { point: [-300, 0], normal: [1, 0] }, { point: [300, 0], normal: [-1, 0] }],
    bodies: [
      { id: 'ball', shape: circle(24), x: -250, y: 0, vx: 600, vy: -200, restitution: 0.7, density: 3 },
      ...Array.from({ length: 12 }, (_, i) => ({ shape: box(40, 30), x: -100 + (i % 4) * 60, y: 200 + Math.floor(i / 4) * -40, angle: i * 7 })),
      { id: 'a', shape: circle(12), x: 0, y: -100 }, { id: 'b', shape: circle(12), x: 60, y: -100 },
    ],
    joints: [pin({ body: 'a', hz: 3 }), link({ a: 'a', b: 'b' }), pin({ body: 1, hz: 2, angleHz: 1, breakAt: 40 })],
  })
  // Node (V8) and Bun (JavaScriptCore) both reach this state at tick 600.
  assert.equal(world().hash(600), 'd000b4f4127fe3d2')
  const a = world()
  const b = world()
  const times = [4.9, 0.3, 2.2, 4.1, 0.05]
  for (const t of times) assert.deepEqual(b.at(t), a.at(t))
})

test('simulated particles bounce off planes and off bodies, and render as one instances item', () => {
  const ball = physics({ gravity: [0, 0], bodies: [{ id: 'ball', shape: circle(60), x: 0, y: 200, fixed: true }] })
  const sparks = simParticles({
    base: ellipse({ w: 4, h: 4 }), bursts: [{ at: 0, count: 40 }], origin: [0, 0], speed: [300, 400], angle: [80, 100],
    life: 3, planes: floor, world: ball, restitution: 0.5, colors: ['#fff', '#fd0'], seed: 1,
  })
  const s = scene({ duration: 3, size: [400, 600], root: group({ x: 200 }, [sparks]) })
  const [item] = s.evaluate(1.5)
  assert.equal(item.type, 'instances')
  const n = item.data.length / STRIDE
  assert.equal(n, 40)
  for (let i = 0; i < n; i++) {
    const [x, y] = [item.data[i * STRIDE], item.data[i * STRIDE + 1]]
    assert.ok(y <= 500.01, 'never below the floor')
    assert.ok(Math.hypot(x, y - 200) >= 59.9, 'never inside the ball')
  }
  assert.equal(verify(s, { fps: 30 }).ok, true)
  assert.equal(s.evaluate(3.5)[0].data.length, 0)
})

test('a scene drawn from a physics world verifies, bodies and instances alike', () => {
  const w = physics({ bodies: [{ id: 'ball', shape: circle(20), x: 0, y: 0, vx: 200 }, { shape: box(40, 20), x: 50, y: -100 }], planes: floor })
  const root = group({}, [
    group({ ...w.body('ball') }, [ellipse({ x: -20, y: -20, w: 40, h: 40 })]),
    instances({ base: rect({ w: 40, h: 20, anchor: [20, 10] }), data: w.instances([1]) }),
  ])
  assert.equal(verify(scene({ duration: 2, size: [400, 600], root }), { fps: 30 }).ok, true)
})

test('off-center pin and link anchors apply torque, lerp isolates arrays, and simParticles rejects zero plane normals', () => {
  const sign = physics({
    bodies: [{ id: 'board', shape: box(100, 20), x: 50, y: 0 }],
    joints: [pin({ body: 'board', local: [-50, 0] })],
  })
  // Pinned at its left edge under gravity, the horizontal board swings clockwise around (0, 0).
  const st = sign.at(0.25)
  assert.ok(angleOf(st, 0) > 20, `expected swing > 20 deg, got ${angleOf(st, 0)}`)
  const pinnedX = st.x[0] + st.c[0] * -50
  const pinnedY = st.y[0] + st.s[0] * -50
  close(pinnedX, 0, 1)
  close(pinnedY, 0, 1)
  assert.equal(sign.hash(60), physics({
    bodies: [{ id: 'board', shape: box(100, 20), x: 50, y: 0 }],
    joints: [pin({ body: 'board', local: [-50, 0] })],
  }).hash(60))

  // Mutating arrays returned between ticks must not corrupt internal snapshots.
  const tickBefore = sign.sim.tick(14).vx[0]
  const mid = sign.at(14.5 / 120)
  mid.vx[0] = 999999
  assert.equal(sign.sim.tick(14).vx[0], tickBefore)

  assert.throws(() => simParticles({ base: ellipse({ w: 4, h: 4 }), planes: [{ point: [0, 0], normal: [0, 0] }] }), /needs a normal/)
})
