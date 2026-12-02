import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash, inputTrack, prepare, memoryStore } from '../src/index.js'
import { controls, recorder, fromRecording } from '../src/addons/input.js'
import { game } from '../src/addons/game.js'

/** A plain event shaped like a KeyboardEvent, since Node has EventTarget but no KeyboardEvent. */
const key = (type, code) => Object.assign(new Event(type, { cancelable: true }), { code, repeat: false })

test('controls map keys to named actions, and only active actions appear', () => {
  const target = new EventTarget()
  const pad = controls({ jump: ['Space', 'KeyW'], left: 'ArrowLeft' }, { target })
  assert.deepEqual(pad.read(), {})
  const down = key('keydown', 'KeyW')
  target.dispatchEvent(down)
  assert.deepEqual(pad.read(), { jump: true })
  assert.equal(down.defaultPrevented, true, 'mapped keys do not scroll the page')
  target.dispatchEvent(key('keydown', 'ArrowLeft'))
  target.dispatchEvent(key('keyup', 'KeyW'))
  assert.deepEqual(pad.read(), { left: true })
  target.dispatchEvent(new Event('blur'))
  assert.deepEqual(pad.read(), {})
  pad.destroy()
  target.dispatchEvent(key('keydown', 'Space'))
  assert.deepEqual(pad.read(), {})
})

test('readAt answers for past moments from event times, and keeps taps shorter than a tick', () => {
  const target = new EventTarget()
  const pad = controls({ jump: 'Space', right: 'ArrowRight' }, { target })
  const at = (type, code, time) => target.dispatchEvent(Object.defineProperty(key(type, code), 'timeStamp', { value: time }))
  at('keydown', 'ArrowRight', 100)
  at('keydown', 'Space', 205)
  at('keyup', 'Space', 210)
  at('keyup', 'ArrowRight', 400)
  assert.deepEqual(pad.readAt(90), {})
  assert.deepEqual(pad.readAt(150), { right: true })
  // The five-millisecond tap falls between ticks at 200 and 216.7 ms, so a read that covers it still sees it.
  assert.deepEqual(pad.readAt(216.7, 200), { right: true, jump: true })
  assert.deepEqual(pad.readAt(216.7), { right: true })
  assert.deepEqual(pad.readAt(500), {})
  // Reading an earlier moment again starts over from the log.
  assert.deepEqual(pad.readAt(120), { right: true })
  pad.destroy()
})

/** A fake device: what read() returns depends on how many times it has been read. */
function script(changes) {
  let reads = 0
  return { read: () => changes[reads++] ?? changes.at(-1), count: () => reads }
}

test('the recorder reads each tick once, keeps it, and writes only changes', () => {
  const device = script([{}, {}, { jump: true }, { jump: true }, {}, { left: true }])
  const record = recorder(device.read)
  assert.deepEqual(record(3), { jump: true })
  assert.equal(device.count(), 4)
  assert.deepEqual(record(1), {}, 'an earlier tick comes from the recording')
  assert.equal(device.count(), 4)
  record(5)
  assert.deepEqual(record.entries(), [[0, {}], [2, { jump: true }], [4, {}], [5, { left: true }]])
  record.stop()
  assert.deepEqual(record(9), { left: true })
  assert.equal(record.size, 6)
  const json = JSON.parse(JSON.stringify(record.toJSON()))
  assert.equal(json.hz, 60)
  const replay = fromRecording(json)
  for (let t = 0; t < 8; t++) assert.deepEqual(replay(t), record(t))
})

/** A tiny game: hold right to move, press jump for a hop that emits an event. */
const rules = {
  init: () => ({ x: 0, y: 0, vy: 0, jumps: 0 }),
  step: (s, { held, pressed, released }, { emit, dt }) => {
    if (held.right) s.x += 100 * dt
    if (pressed.jump && s.y === 0) {
      s.vy = -300
      s.jumps++
      emit('jump', { x: s.x })
    }
    if (released.jump) emit('let go')
    s.vy += 900 * dt
    s.y = Math.min(0, s.y + s.vy * dt)
    if (s.y === 0) s.vy = 0
  },
}

test('a game sees presses and releases between ticks and logs the events it emits', () => {
  const input = inputTrack([[0, {}], [10, { right: true }], [30, { right: true, jump: true }], [40, { right: true }], [90, {}]], { initial: {} })
  const g = game({ ...rules, input })
  const end = g.at(2)
  assert.equal(end.jumps, 1, 'holding jump for ten ticks is one press')
  assert.ok(Math.abs(end.x - 100 * (80 / 60)) < 1e-9)
  const events = g.events(0, 2)
  assert.deepEqual(events.map(e => [e.name, e.tick]), [['jump', 30], ['let go', 40]])
  assert.ok(Math.abs(events[0].t - 31 / 60) < 1e-12)
  assert.deepEqual(g.events(0.6, 2).map(e => e.name), ['let go'])
  assert.deepEqual(g.events(0, 0.5), [])
})

test('an action written as false is not down, so it neither presses nor releases', () => {
  const input = inputTrack([[0, { jump: false }], [5, { jump: true }], [8, { jump: false }]], { initial: {} })
  const g = game({ ...rules, input })
  assert.deepEqual(g.events(0, 1).map(e => [e.name, e.tick]), [['jump', 5], ['let go', 8]])
})

test('a live session replays exactly from its recording, tick for tick', () => {
  // The fake player holds right, taps jump twice, and lets go late in the round.
  const device = script([...Array(20).fill({}), ...Array(30).fill({ right: true }), ...Array(5).fill({ right: true, jump: true }),
    ...Array(40).fill({ right: true }), ...Array(3).fill({ jump: true }), ...Array(30).fill({})])
  const record = recorder(device.read)
  const live = game({ ...rules, input: record })
  // Live play asks for each frame in order; a seek back in the middle must not read the device again.
  for (let f = 0; f <= 60; f++) live.at(f / 30)
  const reads = device.count()
  live.at(0.4)
  assert.equal(device.count(), reads)
  record.stop()
  const replay = game({ ...rules, input: record.track() })
  for (let tick = 0; tick <= 120; tick++) assert.equal(hash(replay.sim.tick(tick)), hash(live.sim.tick(tick)), `tick ${tick}`)
  assert.deepEqual(replay.events(0, 2), live.events(0, 2))
})

test('a replay bakes under a key that covers its recording', async () => {
  const one = game({ ...rules, input: inputTrack([[0, {}], [5, { right: true }]], { initial: {} }) })
  const two = game({ ...rules, input: inputTrack([[0, {}], [6, { right: true }]], { initial: {} }) })
  assert.notEqual(one.sim.key(), two.sim.key())
  const store = memoryStore()
  assert.equal((await prepare(one.sim, { until: 1, store })).cached, false)
  const again = game({ ...rules, input: inputTrack([[0, {}], [5, { right: true }]], { initial: {} }) })
  assert.equal((await prepare(again.sim, { until: 1, store })).cached, true)
  assert.deepEqual(again.at(0.9), one.at(0.9))
})

test('game.events() still reports events after loading a cached bake', async () => {
  const input = inputTrack([[0, {}], [10, { jump: true }], [15, {}]], { initial: {} })
  const store = memoryStore()
  const first = game({ ...rules, input })
  await prepare(first.sim, { until: 1, store })
  const cached = game({ ...rules, input })
  assert.equal((await prepare(cached.sim, { until: 1, store })).cached, true)
  assert.deepEqual(cached.events(0, 1), first.events(0, 1))
  assert.deepEqual(cached.events(0, 1).map(e => [e.name, e.tick]), [['jump', 10], ['let go', 15]])
})

test('controls logs pointer positions by timeStamp and read() works inside guarded simulation steps', async () => {
  const { guarded } = await import('../src/core/guard.js')
  const target = new EventTarget()
  const element = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) })
  const pad = controls({ fire: 'pointer' }, { target, element, size: [200, 100] })
  const move = (x, y, time) => element.dispatchEvent(Object.defineProperties(new Event('pointermove'), {
    clientX: { value: x }, clientY: { value: y }, timeStamp: { value: time },
  }))
  const base = performance.now() - 200
  move(10, 20, base)
  move(50, 80, base + 100)
  assert.deepEqual(pad.readAt(base + 50).pointer, [20, 20])
  assert.deepEqual(pad.readAt(base + 150).pointer, [100, 80])
  assert.deepEqual(guarded(() => pad.read()).pointer, [100, 80])
  pad.destroy()
})
