import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, draw, verify, hash, rand, track, wiggle, timeline } from '../src/index.js'

test('the guard throws on clock and Math.random calls inside a scene, with the node and time', () => {
  const s = scene({ duration: 1, size: [10, 10], root: rect({ id: 'card', w: 1, h: 1, x: () => Math.random() }) })
  assert.throws(() => s.evaluate(0.5), /Math\.random\(\) was called while evaluating node "card" at t=0\.5\.\nUse rand/)
  const clock = scene({ duration: 1, size: [10, 10], root: rect({ id: 'c', w: 1, h: 1, x: () => Date.now() }) })
  assert.throws(() => clock.evaluate(0), /Date\.now\(\)/)
  const perf = scene({ duration: 1, size: [10, 10], root: rect({ id: 'p', w: 1, h: 1, x: () => performance.now() }) })
  assert.throws(() => perf.evaluate(0), /performance\.now\(\)/)
})

test('the guard puts everything back afterwards, even after an error', () => {
  const random = Math.random
  const s = scene({ duration: 1, size: [10, 10], root: rect({ id: 'r', w: 1, h: 1, x: () => Math.random() }) })
  assert.throws(() => s.evaluate(0))
  assert.equal(Math.random, random)
  assert.equal(typeof performance.now(), 'number')
  assert.equal(Object.hasOwn(performance, 'now'), false)
})

test('a pure scene passes, including draw nodes', () => {
  const x = track([[0, 0], [1, 300]])
  const root = timeline()
    .add(rect({ id: 'slide', w: 10, h: 10, x, rotation: wiggle({ amp: 5, seed: 's' }) }), { at: 0, dur: 1, hold: 'after' })
    .add(draw({ id: 'stars', draw: (ctx, t) => {
      for (let i = 0; i < 5; i++) ctx.fillRect(rand('star', i) * 100, t * 10, 2, 2)
    } }), { at: 0, dur: 2 })
  const result = verify(scene({ duration: 2, size: [100, 100], root }), { fps: 30 })
  assert.deepEqual(result, { ok: true, frames: 60, mismatches: [], diffs: [] })
})

test('hidden state in a Value is caught and named', () => {
  let calls = 0
  const s = scene({ duration: 1, size: [10, 10], root: rect({ id: 'leaky', w: 1, h: 1, x: t => t + (calls++ % 2) }) })
  const result = verify(s, { fps: 10 })
  assert.equal(result.ok, false)
  assert.ok(result.mismatches.length > 0)
  assert.equal(result.diffs[0].id, 'leaky')
  assert.equal(result.diffs[0].prop, 'matrix')
})

test('hidden state in a draw node is caught through what it draws', () => {
  let n = 0
  const root = group({}, [draw({ id: 'counter', draw: ctx => ctx.fillRect(n++ % 3, 0, 1, 1) })])
  const result = verify(scene({ duration: 1, size: [10, 10], root }), { fps: 10 })
  assert.equal(result.ok, false)
  assert.equal(result.diffs[0].id, 'counter')
  assert.equal(result.diffs[0].prop, 'draw')
})

test('draw code that reads canvas results keeps running on the recorder', () => {
  const root = draw({
    id: 'measure',
    draw: (ctx, t) => {
      const width = ctx.measureText('hello').width
      const gradient = ctx.createLinearGradient(0, 0, ctx.canvas.width, 0)
      gradient.addColorStop(0, '#000')
      ctx.fillStyle = gradient
      ctx.fillRect(width, t, 1, 1)
    },
  })
  assert.equal(verify(scene({ duration: 1, size: [64, 32], root }), { fps: 10 }).ok, true)
})

test('hash is stable and sees every value', () => {
  assert.equal(hash([1, 'a', { b: true }]), hash([1, 'a', { b: true }]))
  assert.notEqual(hash([1, 'a']), hash(['a', 1]))
  assert.notEqual(hash(0.1 + 0.2), hash(0.3))
})

test('hash golden values stay the same, so saved checks stay comparable', () => {
  assert.equal(hash({ x: [1, 2, 3] }), 'bb0cc06415e1308a')
  assert.equal(hash('motlab'), '0f4f99b69dc9903c')
})

test('verify checks draw nodes nested inside transitions', async () => {
  const { transition } = await import('../src/index.js')
  let count = 0
  const s = scene({
    duration: 1,
    size: [20, 20],
    root: transition({ progress: t => t }, [
      draw({ id: 'leaky-from', draw: ctx => ctx.fillRect(count++ % 3, 0, 1, 1) }),
      rect({ w: 10, h: 10 }),
    ]),
  })
  const result = verify(s, { fps: 10 })
  assert.equal(result.ok, false)
  assert.equal(result.diffs[0].id, 'leaky-from')
  assert.equal(result.diffs[0].prop, 'draw')
})

test('the guard also catches new Date(), Date(), and crypto randomness while allowing explicit Date(ms)', async () => {
  const { guarded, withClock } = await import('../src/core/guard.js')
  const makeBad = fn => scene({ duration: 1, size: [10, 10], root: rect({ id: 'bad', w: 1, h: 1, x: fn }) })
  assert.throws(() => makeBad(() => new Date().getTime()).evaluate(0), /new Date\(\)/)
  assert.throws(() => makeBad(() => Date().length).evaluate(0), /Date\(\)/)
  assert.throws(() => makeBad(() => crypto.getRandomValues(new Uint8Array(1))[0]).evaluate(0), /crypto\.getRandomValues\(\)/)
  assert.throws(() => makeBad(() => crypto.randomUUID().length).evaluate(0), /crypto\.randomUUID\(\)/)
  // An explicit timestamp does not read the system clock and keeps working.
  assert.equal(makeBad(() => new Date(1000).getTime()).evaluate(0)[0].matrix[4], 1000)
  guarded(() => {
    assert.equal(withClock(() => new Date().getTime(), 4200), 4200)
    assert.equal(withClock(() => new Date() instanceof Date, 4200), true)
    assert.equal(typeof withClock(() => new Date().getTime()), 'number')
  })
  assert.equal(new Date() instanceof Date, true)
  assert.equal(typeof crypto.randomUUID(), 'string')
})
