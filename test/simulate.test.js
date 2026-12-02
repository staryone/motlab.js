import { test } from 'node:test'
import assert from 'node:assert/strict'
import { simulate, prepare, memoryStore, inputTrack, scene, rect, verify } from '../src/index.js'

/** A falling ball with a bounce, counted in steps so tests can see how much work a query took. */
const faller = (counter = { steps: 0 }, extra = {}) => simulate({
  hz: 100,
  snapshotEvery: 50,
  init: () => ({ y: 0, v: 0, bounces: 0 }),
  step: (s, input, dt) => {
    counter.steps++
    s.v += dt * (input?.gravity ?? 1000)
    s.y += dt * s.v
    if (s.y > 300) {
      s.y = 300 - (s.y - 300)
      s.v = -0.8 * s.v
      s.bounces++
    }
  },
  ...extra,
})

test('a simulation answers any time, in any order, with the same state', () => {
  const inOrder = faller()
  const times = Array.from({ length: 60 }, (_, i) => i * 0.05)
  const forward = times.map(t => inOrder.at(t))
  const shuffled = faller()
  for (const i of times.map((_, i) => (i * 37) % times.length)) assert.deepEqual(shuffled.at(times[i]), forward[i])
  assert.equal(forward[0].y, 0)
  assert.ok(forward.at(-1).bounces >= 1)
})

test('seeking backwards restores the nearest snapshot instead of starting over', () => {
  const counter = { steps: 0 }
  const sim = faller(counter)
  sim.at(10)
  const before = counter.steps
  sim.at(9.73)
  assert.ok(counter.steps - before <= 50, `stepped ${counter.steps - before} times`)
})

test('times between ticks mix the two ticks unless lerp is false; before start the first state holds', () => {
  const sim = faller()
  const a = sim.tick(10)
  const b = sim.tick(11)
  const mid = sim.at(0.105)
  assert.ok(Math.abs(mid.y - (a.y + b.y) / 2) < 1e-9)
  assert.equal(mid.bounces, a.bounces)
  const stepped = faller(undefined, { lerp: false })
  assert.deepEqual(stepped.at(0.105), a)
  const late = faller(undefined, { start: 2 })
  assert.deepEqual(late.at(1), { y: 0, v: 0, bounces: 0 })
  assert.equal(late.tickAt(2.5), 50)
})

test('inputTrack holds each entry until the next, and steps read it per tick', () => {
  const input = inputTrack([[0, { gravity: 0 }], [50, { gravity: 2000 }]])
  assert.deepEqual([input(0), input(49), input(50), input(99)].map(i => i.gravity), [0, 0, 2000, 2000])
  assert.equal(inputTrack([[5, 'x']], { initial: 'none' })(4), 'none')
  const sim = faller(undefined, { input })
  assert.equal(sim.at(0.5).y, 0)
  assert.ok(sim.at(0.6).y > 0)
  assert.throws(() => inputTrack([[3, 1], [3, 2]]), /must come after/)
})

test('prepare bakes once per key; a change to code or params gives a new key', async () => {
  const store = memoryStore()
  const counter = { steps: 0 }
  const first = faller(counter)
  const a = await prepare(first, { until: 2, store })
  assert.equal(a.cached, false)
  const reference = first.at(1.234)
  const second = faller(counter)
  const before = counter.steps
  const b = await prepare(second, { until: 2, store })
  assert.equal(b.cached, true)
  assert.equal(b.key, a.key)
  assert.deepEqual(second.at(1.234), reference)
  assert.equal(counter.steps, before, 'the cached bake needs no stepping')
  assert.notEqual(faller(undefined, { params: { wind: 1 } }).key(), a.key)
  assert.notEqual(faller(undefined, { hz: 120 }).key(), a.key)
  assert.notEqual(first.key('other input'), a.key)
})

test('simulation steps run guarded, and a scene reading a simulation verifies', () => {
  const cheat = simulate({ init: { x: 0 }, step: s => { s.x = Math.random() } })
  assert.throws(() => cheat.at(1), /Math.random\(\) was called/)
  const sim = faller()
  const s = scene({ duration: 3, size: [100, 400], root: rect({ id: 'ball', w: 10, h: 10, y: t => sim.at(t).y }) })
  assert.equal(verify(s, { fps: 30 }).ok, true)
  assert.throws(() => simulate({ init: () => ({ f: () => 1 }), step: () => {} }).at(0), /plain data/)
})

test('withClock lets a library read the clock inside a guarded call, but not Math.random', async () => {
  const { guarded, withClock } = await import('../src/core/guard.js')
  guarded(() => {
    assert.throws(() => performance.now(), /performance\.now\(\) was called/)
    assert.equal(typeof withClock(() => performance.now() + Date.now()), 'number')
    assert.throws(() => withClock(() => Math.random()), /Math\.random\(\) was called/)
    assert.throws(() => Date.now(), /Date\.now\(\) was called/, 'banned again afterwards')
  })
  assert.equal(typeof performance.now(), 'number')
})

test('withClock with ms stops the clock there, inside a guarded call or not', async () => {
  const { guarded, withClock } = await import('../src/core/guard.js')
  assert.deepEqual(withClock(() => [Date.now(), performance.now()], 1500), [1500, 1500])
  guarded(() => {
    assert.deepEqual(withClock(() => [Date.now(), performance.now()], 250), [250, 250])
    assert.throws(() => performance.now(), /performance\.now\(\) was called/, 'banned again afterwards')
  })
  assert.notEqual(Date.now(), 1500)
  assert.equal(Object.hasOwn(performance, 'now'), false, 'the inherited performance.now is back')
})

test('mixState handles dynamic array lengths without NaN or throwing, and rejects non-finite t', () => {
  const sim = simulate({
    hz: 10,
    init: () => ({ items: [{ x: 0 }, { x: 10 }], vec: new Float64Array([1, 2]) }),
    step: (s, _in, _dt, tick) => {
      if (tick === 0) {
        s.items = [{ x: 5 }]
        s.vec = new Float64Array([3])
      } else {
        s.items.push({ x: 20 })
      }
    },
  })
  const mid = sim.at(0.05)
  assert.deepEqual(mid.items, [{ x: 0 }, { x: 10 }])
  assert.deepEqual(Array.from(mid.vec), [1, 2])
  assert.throws(() => sim.at(NaN), TypeError)
  assert.throws(() => sim.at(Infinity), TypeError)
})

test('prepare caches across calls without an explicit store and continues stepping past a bake', async () => {
  const first = faller(undefined, { params: { tag: 'default-store-check' } })
  const second = faller(undefined, { params: { tag: 'default-store-check' } })
  assert.equal((await prepare(first, { until: 1 })).cached, false)
  assert.equal((await prepare(second, { until: 1 })).cached, true)
  const fresh = faller(undefined, { params: { tag: 'default-store-check' } })
  assert.deepEqual(second.at(2.5), fresh.at(2.5))
})
