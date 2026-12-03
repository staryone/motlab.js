import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, text, shape, mesh, path, track, verify, ease } from '../src/index.js'
import { camera, plane, vcam, shots, mixViews, follow, trauma, shake, punch, project, cameraSpeed } from '../src/addons/camera.js'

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
  // Halfway in, the point the closer view centres has come half the way to the middle of the frame on screen.
  close(mid.x, 75)
  close(mid.zoom, 2)
  close(mixViews(brain(0), brain(2.5), 0.5, { path: 'linear' }).x, 50)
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

/** @param {Partial<import('../src/addons/camera.js').View>} v */
const view = v => ({ x: 0, y: 0, zoom: 1, rotation: 0, dolly: 0, ox: 0, oy: 0, ...v })

test('a push in brings the point it ends on straight to the middle, never swinging out first, even while rolling', () => {
  const size = /** @type {[number, number]} */ ([1920, 1080])
  for (const rotation of [0, 25]) {
    const a = view({ x: 960, y: 540, zoom: 1 })
    const b = view({ x: 1500, y: 260, zoom: 4, rotation })
    const path = Array.from({ length: 21 }, (_, i) => project(mixViews(a, b, i / 20), [b.x, b.y], { size })(0))
    const [p0, p1] = [path[0], path[20]]
    close(p1[0], 960, 1e-6)
    close(p1[1], 540, 1e-6)
    let last = Infinity
    for (const [x, y] of path) {
      // On the line from where it starts to the middle, and always closer.
      close((p1[0] - p0[0]) * (p0[1] - y) - (p0[0] - x) * (p1[1] - p0[1]), 0, 1e-6)
      const d = Math.hypot(x - 960, y - 540)
      assert.ok(d <= last + 1e-9)
      last = d
    }
  }
})

test('fly pulls out on a long jump and lands on both ends exactly, as van Wijk and Nuij describe', () => {
  const a = view({ x: 0, y: 0, zoom: 2 })
  const b = view({ x: 8000, y: 3000, zoom: 2 })
  const fly = (/** @type {number} */ k) => mixViews(a, b, k, { path: 'fly', width: 1920 })
  assert.deepEqual([fly(0).x, fly(0).y], [0, 0])
  close(fly(0).zoom, 2)
  close(fly(1).x, 8000, 1e-6)
  close(fly(1).zoom, 2, 1e-9)
  assert.ok(fly(0.5).zoom < 0.5, 'far out halfway')
  const further = mixViews(a, b, 0.5, { path: 'fly', rho: 2, width: 1920 })
  assert.notEqual(further.zoom, fly(0.5).zoom)
  const still = mixViews(view({ x: 5, zoom: 1 }), view({ x: 5, zoom: 4 }), 0.5, { path: 'fly' })
  close(still.zoom, 2)
  const brain = shots([{ at: 0, view: { x: 0, zoom: 2 } }, { at: 1, view: { x: 8000, y: 3000, zoom: 2 }, blend: 2, fly: true }], { width: 1920 })
  assert.ok(brain(2).zoom < 0.5)
  assert.throws(() => shots([{ at: 0, view: {} }, { at: 1, view: {}, fly: -1 }]), /fly -1/)
  assert.throws(() => mixViews(a, b, 0.5, /** @type {any} */ ({ path: 'curvy' })), /path must be/)
})

test('project puts a world point where the camera shows it, at any depth', () => {
  const size = /** @type {[number, number]} */ ([200, 100])
  const v = { x: 50, y: 20, zoom: 2 }
  assert.deepEqual(project(v, [50, 20], { size })(0), [100, 50])
  assert.deepEqual(project(v, [60, 20], { size })(0), [120, 50])
  const far = project(v, [60, 20], { size, z: -1000 })(0)
  close(far[0], 110)
  const rolled = project({ x: 0, y: 0, rotation: 90 }, [10, 0], { size })(0)
  close(rolled[0], 100)
  close(rolled[1], 40)
  // The same place camera() draws a child at.
  const s = scene({ duration: 1, size, root: camera({ view: vcam({ x: 50, y: 20, zoom: 2, rotation: 30 }), size }, [box('b', { x: 60, y: 30 })]) })
  const [item] = s.evaluate(0)
  const [px, py] = project({ x: 50, y: 20, zoom: 2, rotation: 30 }, [60, 30], { size })(0)
  if (item.type === 'layer' || item.type === 'transition') throw new Error('expected a shape')
  close(item.matrix[4], px, 1e-9)
  close(item.matrix[5], py, 1e-9)
})

test('cameraSpeed measures how fast the picture moves', () => {
  const size = /** @type {[number, number]} */ ([200, 100])
  close(cameraSpeed({ x: 0 }, { size })(1), 0)
  close(cameraSpeed(t => ({ x: 100 * t }), { size })(1), 100, 1e-6)
  close(cameraSpeed(t => ({ x: 100 * t, zoom: 2 }), { size })(1), 200, 1e-6)
  assert.ok(cameraSpeed(t => ({ rotation: 90 * t }), { size })(1) > 0)
})

test('motionBlur samples: auto takes as many moments as the fastest point needs, and none while still', () => {
  const blurred = (/** @type {import('../src/core/math.js').Value<number>} */ x, /** @type {any} */ blur) =>
    make(group({ id: 'g', motionBlur: { samples: 'auto', ...blur } }, [rect({ x, w: 10, h: 10 })])).evaluate(1)[0]
  const still = blurred(10, {})
  assert.ok(still.type === 'layer' && still.items && !still.samples)
  // 600 px a second over a 1/60 s shutter is 10 px: a moment every 2 px, ends included.
  const moving = blurred(t => 600 * t, {})
  assert.ok(moving.type === 'layer' && moving.samples?.length === 6)
  const capped = blurred(t => 60000 * t, { max: 12 })
  assert.ok(capped.type === 'layer' && capped.samples?.length === 12)
  const fine = blurred(t => 600 * t, { step: 0.5 })
  assert.ok(fine.type === 'layer' && fine.samples?.length === 21)
  if (moving.type !== 'layer' || !moving.samples) return
  const xs = moving.samples.map(list => list[0].type === 'shape' ? list[0].matrix[4] : NaN)
  close(xs[0], 595)
  close(xs[5], 605)
  assert.throws(() => group({ motionBlur: { samples: 'some' } }), /'auto' or a whole number/)
  assert.throws(() => group({ motionBlur: { samples: 'auto', step: 0 } }), /step must be above 0/)
  assert.equal(verify(make(group({ motionBlur: { samples: 'auto' } }, [rect({ x: t => 300 * Math.sin(t * 3), w: 10, h: 10 })])), { fps: 10 }).ok, true)

  const rotatingText = make(group({ motionBlur: { samples: 'auto' } }, [text({ text: 'MOTION', font: '700 40px sans-serif', rotation: t => 360 * t })])).evaluate(1)[0]
  assert.ok(rotatingText.type === 'layer' && (rotatingText.samples?.length ?? 0) > 2, 'rotating text triggers auto motion blur')
  const stillText = make(group({ motionBlur: { samples: 'auto' } }, [text({ text: 'STILL', font: '700 40px sans-serif' })])).evaluate(1)[0]
  assert.ok(stillText.type === 'layer' && stillText.items && !stillText.samples, 'still text needs no extra samples')

  const morphingShape = make(group({ motionBlur: { samples: 'auto' } }, [shape({ path: t => path().rect(0, 0, 10 + 600 * t, 10) })])).evaluate(1)[0]
  assert.ok(morphingShape.type === 'layer' && (morphingShape.samples?.length ?? 0) > 2, 'in-place shape growth triggers auto motion blur')

  const deformingMesh = make(group({ motionBlur: { samples: 'auto' } }, [mesh({ src: 'a', points: t => [0, 0, 600 * t, 0, 0, 10], uvs: [0, 0, 10, 0, 0, 10], triangles: [0, 1, 2] })])).evaluate(1)[0]
  assert.ok(deformingMesh.type === 'layer' && (deformingMesh.samples?.length ?? 0) > 2, 'deforming mesh vertices trigger auto motion blur')
})
