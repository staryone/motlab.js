import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, track, verify, ease } from '../src/index.js'
import { camera, plane, vcam, shots, mixViews, follow, trauma, shake, punch } from '../src/addons/camera.js'

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const box = (id, extra = {}) => rect({ id, w: 10, h: 10, ...extra })
const make = root => scene({ duration: 4, size: [200, 100], root })

test('camera centres its view and moves far planes less, as a multiplane stand does', () => {
  const root = camera({ view: vcam({ x: 100, y: 50 }), size: [200, 100] }, [
    group({ id: 'sky', z: -1000 }, [box('cloud', { x: 100, y: 50 })]),
    box('hero', { x: 100, y: 50 }),
    box('grass', { x: 120, y: 50, z: 500 }),
  ])
  const [sky, hero, grass] = make(root).evaluate(0)
  assert.deepEqual([hero.matrix[4], hero.matrix[5], hero.matrix[0]], [100, 50, 1])
  assert.deepEqual([sky.matrix[4], sky.matrix[0]], [100, 0.5])
  // 20 px right of the view centre, at twice the scale.
  assert.deepEqual([grass.matrix[4], grass.matrix[0]], [140, 2])

  const panned = make(camera({ view: vcam({ x: 200, y: 50 }), size: [200, 100] }, [
    group({ z: -1000 }, [box('far', { x: 100, y: 50 })]),
    box('near', { x: 100, y: 50 }),
  ])).evaluate(0)
  assert.deepEqual(panned.map(i => i.matrix[4]), [50, 0])
})

test('dolly grows near planes faster than far ones; zoom scales all alike; planes behind the camera hide', () => {
  const planes = () => [group({ z: -1000 }, [box('far')]), box('mid'), group({ z: 800 }, [box('near')])]
  const dolly = make(camera({ view: { dolly: 500 }, size: [200, 100] }, planes())).evaluate(0)
  close(dolly[0].matrix[0], 1000 / 1500)
  close(dolly[1].matrix[0], 2)
  assert.equal(dolly.length, 2)
  const zoom = make(camera({ view: { zoom: 2 }, size: [200, 100] }, planes())).evaluate(0)
  assert.deepEqual(zoom.map(i => i.matrix[0]), [1, 2, 10])
})

test('plane draws a far layer at its painted size while it still pans at its depth speed', () => {
  const s = view => make(camera({ view, size: [200, 100] }, [plane(-3000, [box('hill', { x: 20, y: 10 })])])).evaluate(0)[0]
  const rest = s(vcam())
  close(rest.matrix[0], 1)
  close(rest.matrix[4], 120)
  close(rest.matrix[5], 60)
  close(s(vcam({ x: 400 })).matrix[4], 20)
  assert.throws(() => plane(1000, []), /behind the camera/)
})

test('vcam adds shake as screen offset and roll', () => {
  const v = vcam({ position: [5, 6], zoom: 2, shake: { x: 3, y: -4, rotation: 1 }, rotation: 10 })(0)
  assert.deepEqual(v, { x: 5, y: 6, zoom: 2, rotation: 11, dolly: 0, ox: 3, oy: -4 })
  assert.throws(() => vcam({ position: [0, 0], x: 3 }), /position or x and y/)
})

test('shots cut, and blend from what was showing with zoom mixed on a log scale', () => {
  const brain = shots([
    { at: 0, view: { x: 0, zoom: 1 } },
    { at: 1, view: { x: 100, zoom: 4 }, blend: 1, ease: ease.linear },
    { at: 3, view: { x: -50 } },
  ])
  assert.equal(brain(0.5).x, 0)
  const mid = brain(1.5)
  assert.equal(mid.x, 50)
  close(mid.zoom, 2)
  assert.equal(brain(2.5).x, 100)
  assert.equal(brain(3).x, -50)
  assert.equal(brain(-1).x, 0)
  assert.deepEqual(mixViews(brain(0), brain(2.5), 0), brain(0))
  assert.throws(() => shots([{ at: 1, view: {} }, { at: 0, view: {} }]), /in order/)
  assert.throws(() => mixViews({ x: 0, y: 0, zoom: 0, rotation: 0, dolly: 0, ox: 0, oy: 0 }, brain(0), 0.5), /zoom must be above 0/)
})

test('follow trails a jump like a critically damped spring: no overshoot, settled by its duration', () => {
  const target = t => (t < 1 ? 0 : 100)
  const f = follow(target, { duration: 0.5 })
  assert.equal(f(0.99), 0)
  let previous = 0
  for (let t = 1; t <= 2; t += 1 / 60) {
    const y = f(t)
    assert.ok(y >= previous - 1e-9 && y <= 100 + 1e-9, `at ${t}: ${y}`)
    previous = y
  }
  close(f(1.5 + 1 / 120), 100, 0.15)
  // The grid turns the jump into a ramp over the 1/120 s before it, so it acts like a step half a grid step early.
  const w = 9.233413476451586 / 0.5
  const exact = tau => 100 * (1 - (1 + w * tau) * Math.exp(-w * tau))
  for (const tau of [0.05, 0.1, 0.2]) close(f(1 + tau), exact(tau + 1 / 240), 0.05)
})

test('follow gives the same answer in any order, moves smoothly, and keeps the target\'s shape', () => {
  const target = t => [Math.sin(t * 3) * 200, t * 50]
  const times = Array.from({ length: 50 }, (_, i) => i * 0.0731)
  const inOrder = times.map(follow(target, { duration: 0.4 }))
  const shuffled = follow(target, { duration: 0.4 })
  const order = times.map((_, i) => i).sort((a, b) => ((a * 7919) % 50) - ((b * 7919) % 50))
  for (const i of order) assert.deepEqual(shuffled(times[i]), inOrder[i])
  const f = follow(target, { duration: 0.4 })
  for (const t of [0.3, 1.234567, 2.5]) {
    const [a, b] = [f(t), f(t + 1e-6)]
    close(a[0], b[0], 1e-3)
    close(a[1], b[1], 1e-3)
  }
  // A steady ramp is trailed by a fixed lag of 2 / w seconds.
  const ramp = follow(t => t * 60, { duration: 0.5 })
  close(ramp(3), 60 * (3 - 2 / (9.233413476451586 / 0.5)), 1e-6)
  close(follow(t => t * 60, { duration: 0.5, lead: 2 / (9.233413476451586 / 0.5) })(3), 180, 1e-6)
})

test('trauma adds hits, caps at 1 and drains at its decay', () => {
  const level = trauma([{ at: 1, amount: 0.6 }, { at: 1.2, amount: 0.8 }, { at: 3, amount: 0.3 }], { decay: 1 })
  assert.equal(level(0.5), 0)
  close(level(1), 0.6)
  close(level(1.1), 0.5)
  close(level(1.2), 1)
  close(level(1.7), 0.5)
  assert.equal(level(2.5), 0)
  close(level(3.1), 0.2)
})

test('shake is still at zero trauma and stays inside its amplitudes', () => {
  const still = shake({ trauma: 0 })
  assert.deepEqual(still(1), { x: 0, y: 0, rotation: 0 })
  const s = shake({ trauma: 1, x: 10, y: 20, rotation: 3, seed: 'cam' })
  let moved = 0
  for (let t = 0; t < 2; t += 0.01) {
    const v = s(t)
    assert.ok(Math.abs(v.x) <= 10 && Math.abs(v.y) <= 20 && Math.abs(v.rotation) <= 3)
    moved += Math.abs(v.x)
  }
  assert.ok(moved > 50)
  assert.deepEqual(s(0.37), shake({ trauma: 1, x: 10, y: 20, rotation: 3, seed: 'cam' })(0.37))
})

test('punch jumps to its amount, rings and is gone after its duration', () => {
  const p = punch([{ at: 1, amount: 0.2 }, { at: 1.1, amount: 0.1 }], { duration: 0.4, freq: 2 })
  assert.equal(p(0.9), 0)
  close(p(1), 0.2)
  assert.equal(p(1.6), 0)
  close(p(1.1), 0.2 * 0.75 ** 2 * Math.cos(2 * Math.PI * 0.2) + 0.1)
})

test('a camera scene with shots, follow, trauma and punch verifies', () => {
  const hero = track([[0, 0], [2, 300], [4, 300]])
  const hits = [{ at: 2, amount: 0.7 }]
  const view = shots([
    { at: 0, view: vcam({ position: follow(t => [hero(t), 0]), zoom: t => 1 + punch(hits)(t), shake: shake({ trauma: trauma(hits) }) }) },
    { at: 3, view: { x: 150, zoom: 0.5 }, blend: 0.5 },
  ])
  const root = camera({ view, size: [200, 100] }, [
    group({ z: -2000 }, [rect({ w: 4000, h: 400, x: -2000, fill: '#123' })]),
    box('hero', { x: hero }),
  ])
  assert.equal(verify(make(root), { fps: 30 }).ok, true)
})

test('follow caches target grid samples across consecutive frames without losing order independence', () => {
  let calls = 0
  const target = t => {
    calls++
    return Math.sin(t * 2) * 100
  }
  const f = follow(target, { duration: 0.6 })
  f(1)
  const afterFirst = calls
  for (let i = 1; i <= 10; i++) f(1 + i / 30)
  // Ten 30 fps frames advance only ~40 new 120 Hz grid ticks instead of 10 * 150 re-evaluations.
  assert.ok(calls - afterFirst <= 50, `expected <= 50 new samples, got ${calls - afterFirst}`)
  const fresh = follow(t => Math.sin(t * 2) * 100, { duration: 0.6 })
  assert.equal(f(1 + 10 / 30), fresh(1 + 10 / 30))
})
