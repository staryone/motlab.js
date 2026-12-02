import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spring } from '../src/index.js'

/** Integrates the spring numerically with RK4, as an independent check of the closed form. */
function simulate({ stiffness = 100, damping = 10, mass = 1, velocity = 0 }, until, dt = 1e-4) {
  const accel = (x, v) => (-stiffness * (x - 1) - damping * v) / mass
  const samples = []
  let x = 0
  let v = velocity
  for (let t = 0; t <= until + dt / 2; t += dt) {
    samples.push([t, x])
    const k1x = v
    const k1v = accel(x, v)
    const k2x = v + (k1v * dt) / 2
    const k2v = accel(x + (k1x * dt) / 2, k2x)
    const k3x = v + (k2v * dt) / 2
    const k3v = accel(x + (k2x * dt) / 2, k3x)
    const k4x = v + k3v * dt
    const k4v = accel(x + k3x * dt, k4x)
    x += ((k1x + 2 * k2x + 2 * k3x + k4x) * dt) / 6
    v += ((k1v + 2 * k2v + 2 * k3v + k4v) * dt) / 6
  }
  return samples
}

const physical = {
  underdamped: { stiffness: 100, damping: 10 },
  critical: { stiffness: 100, damping: 20 },
  overdamped: { stiffness: 100, damping: 40 },
  'with start velocity': { stiffness: 170, damping: 12, mass: 1.5, velocity: 6 },
}

for (const [name, options] of Object.entries(physical)) {
  test(`closed form matches numeric integration: ${name}`, () => {
    const s = spring(options)
    const samples = simulate(options, s.duration + 1)
    let worstAfterSettle = 0
    for (let i = 0; i < samples.length; i += 50) {
      const [t, x] = samples[i]
      if (t < s.duration) assert.ok(Math.abs(s(t) - x) < 1e-6, `t=${t}: ${s(t)} vs ${x}`)
      else worstAfterSettle = Math.max(worstAfterSettle, Math.abs(x - 1))
    }
    assert.ok(worstAfterSettle <= 0.001 + 1e-6, `moves ${worstAfterSettle} after its duration`)
  })
}

test('is 0 before it starts and exactly 1 from its duration on', () => {
  const s = spring()
  assert.equal(s(-1), 0)
  assert.equal(s(0), 0)
  assert.equal(s(s.duration), 1)
  assert.equal(s(1e6), 1)
})

test('the critically damped duration is the exact settle time, not a loose bound', () => {
  const s = spring({ stiffness: 100, damping: 20 })
  assert.ok(Math.abs(1 - s(s.duration * 0.999)) > 0.0009)
})

test('duration and bounce: duration is exact and locking to 1 moves it by at most 0.1%', () => {
  for (const bounce of [0, 0.3, 0.7]) {
    const s = spring({ duration: 0.6, bounce })
    assert.equal(s.duration, 0.6)
    assert.ok(Math.abs(1 - s(0.6 - 1e-9)) <= 0.001 + 1e-9, `bounce ${bounce} jumps at the end`)
  }
})

test('bounce 0 never overshoots and a higher bounce does', () => {
  const calm = spring({ duration: 1, bounce: 0 })
  const lively = spring({ duration: 1, bounce: 0.5 })
  let calmMax = 0
  let livelyMax = 0
  for (let i = 0; i <= 1000; i++) {
    calmMax = Math.max(calmMax, calm(i / 1000))
    livelyMax = Math.max(livelyMax, lively(i / 1000))
  }
  assert.ok(calmMax <= 1)
  assert.ok(livelyMax > 1.05)
})

test('no damping oscillates forever', () => {
  const s = spring({ stiffness: 100, damping: 0 })
  assert.equal(s.duration, Infinity)
  assert.ok(Math.abs(s(Math.PI / 10) - 2) < 1e-9)
})

test('rejects mixed forms and invalid settings', () => {
  assert.throws(() => spring({ duration: 1, stiffness: 100 }), TypeError)
  assert.throws(() => spring({ bounce: 1 }), RangeError)
  assert.throws(() => spring({ duration: 0 }), RangeError)
  assert.throws(() => spring({ stiffness: 0 }), RangeError)
  assert.throws(() => spring({ damping: -1 }), RangeError)
})
