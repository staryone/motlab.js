import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inputTrack, scene, rect, verify } from '../src/index.js'
import { machine, blendTree } from '../src/addons/machine.js'
import { rig, pendulum } from '../src/addons/rig.js'

const controls = inputTrack([[0, {}], [60, { walk: true }], [61, {}], [150, { jump: true }], [151, {}], [240, { stop: true }], [241, {}]])
const make = (extra = {}) => machine({
  initial: 'idle',
  hz: 60,
  input: controls,
  fade: 0.25,
  states: {
    idle: { on: { walk: 'walk', jump: 'jump' } },
    walk: { on: { jump: 'jump', stop: 'idle' } },
    jump: { after: 0.5, to: 'walk', fade: 0.1 },
  },
  ...extra,
})

test('a machine moves on inputs and timers, and logs every transition', () => {
  const m = make()
  assert.deepEqual([0.5, 1.2, 2.6, 3.2, 4.5].map(m.state), ['idle', 'walk', 'jump', 'walk', 'idle'])
  assert.deepEqual(m.log(10).map(e => [e.at, e.from, e.to]), [[1, 'idle', 'walk'], [2.5, 'walk', 'jump'], [3, 'jump', 'walk'], [4, 'walk', 'idle']])
  assert.deepEqual(m.log(2.7).length, 2)
})

test('reading a machine in any order gives the same states, since drawing only searches the log', () => {
  const a = make()
  const b = make()
  const times = Array.from({ length: 50 }, (_, i) => i * 0.1)
  const forward = times.map(t => a.at(t))
  for (const i of times.map((_, i) => (i * 31) % 50)) assert.deepEqual(b.at(times[i]), forward[i])
})

test('blend plays each state\'s clip from its entry and crossfades by the fade', () => {
  const m = make()
  const clip = m.blend({ idle: { arm: 0 }, walk: { arm: t => 100 + t * 10 }, jump: { arm: 50 } })
  assert.equal(clip.arm(0.5), 0)
  assert.equal(clip.arm(1.125), 0.5 * (100 + 1.25) + 0.5 * 0)
  assert.equal(clip.arm(2), 100 + 10)
  const s = m.at(2.55)
  assert.deepEqual([s.state, s.from, Math.round(s.k * 100) / 100], ['jump', 'walk', 0.5])
})

test('when conditions read input and time in state; unknown targets are refused', () => {
  const m = machine({
    initial: 'calm',
    states: { calm: { when: [[(_, { t }) => t >= 1, 'alert']] }, alert: { when: [[(_, { time }) => time >= 0.5, 'calm']] } },
  })
  assert.deepEqual([0.9, 1, 1.49, 1.5].map(m.state), ['calm', 'alert', 'alert', 'calm'])
  assert.throws(() => machine({ initial: 'a', states: { a: { on: { go: 'b' } } } }), /unknown state "b"/)
  assert.throws(() => machine({ initial: 'x', states: { a: {} } }), /initial must name/)
})

test('blendTree mixes clips by one or two params', () => {
  const speed = t => t
  const tree = blendTree(speed, [[0, { leg: 0, arm: [0, 0] }], [1, { leg: 10, arm: [2, 4] }], [3, { leg: 40 }]])
  assert.equal(tree.leg(0.5), 5)
  assert.equal(tree.leg(2), 25)
  assert.deepEqual(tree.arm(0.5), [1, 2])
  assert.equal(tree.leg(9), 40)
  const grid = blendTree([t => t, () => 1], [[[0, 0], { v: 0 }], [[1, 0], { v: 10 }], [[0, 2], { v: 100 }], [[1, 2], { v: 110 }]])
  assert.equal(grid.v(0.5), 5 + 50)
  assert.throws(() => blendTree([() => 0, () => 0], [[[0, 0], {}], [[1, 1], {}]]), /every combination/)
  assert.throws(() => blendTree([() => 0, () => 0], [[[0, 0], {}], [[0, 0], {}], [[1, 1], {}], [[1, 1], {}]]), /given twice/)
})

test('a pendulum bone lags behind what it hangs from, then settles back to its pose', () => {
  const r = rig({
    bones: {
      head: { x: t => (t < 1 ? 0 : Math.min(200, (t - 1) * 1000)), y: 100 },
      hair: { parent: 'head', rotation: -90, length: 40 },
    },
    constraints: [pendulum({ bone: 'hair', stiffness: 120, damping: 5 })],
  })
  assert.equal(r.angle('hair')(0.9), -90)
  assert.ok(r.angle('hair')(1.1) < -120, 'swings back as the head darts right')
  assert.ok(r.angle('hair')(1.5) > -90, 'then overshoots')
  assert.ok(Math.abs(r.angle('hair')(4) + 90) < 0.5)
  const again = rig({
    bones: { head: { x: t => (t < 1 ? 0 : Math.min(200, (t - 1) * 1000)), y: 100 }, hair: { parent: 'head', rotation: -90, length: 40 } },
    constraints: [pendulum({ bone: 'hair', stiffness: 120, damping: 5 })],
  })
  for (const t of [3.3, 1.2, 2.05, 1.6]) assert.equal(again.angle('hair')(t), r.angle('hair')(t))
  const s = scene({ duration: 3, size: [400, 300], root: rect({ ...r.bone('hair'), w: 40, h: 4 }) })
  assert.equal(verify(s, { fps: 30 }).ok, true)
  assert.throws(() => rig({ bones: { a: {} }, constraints: [pendulum({ bone: 'a' })] }), /needs a length to swing/)
})
