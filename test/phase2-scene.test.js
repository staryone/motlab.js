import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, text, draw, track, verify } from '../src/index.js'
import { animate, cascade, range, wiggly } from '../src/addons/text.js'
import { bind } from '../src/addons/dom.js'
import { player } from '../src/addons/player.js'

const make = (root, extra = {}) => scene({ duration: 2, size: [100, 100], root, ...extra })
const box = (id, extra = {}) => rect({ id, w: 10, h: 10, ...extra })

test('a blended, isolated or matted group becomes a layer with its opacity applied once', () => {
  const s = make(group({ opacity: 0.5 }, [
    group({ id: 'mult', blend: 'multiply', opacity: 0.5 }, [box('a', { opacity: 0.5 })]),
    group({ id: 'iso', isolate: true }, [box('b')]),
    group({ id: 'cut', matte: { node: box('hole'), mode: 'alpha-inverted' } }, [box('c')]),
    group({ id: 'plain' }, [box('d')]),
  ]))
  const [mult, iso, cut, d] = s.evaluate(0)
  assert.deepEqual([mult.type, mult.blend, mult.opacity, mult.items[0].opacity], ['layer', 'multiply', 0.25, 0.5])
  assert.equal(iso.type, 'layer')
  assert.equal(cut.matte.mode, 'alpha-inverted')
  assert.deepEqual(cut.matte.items.map(i => i.id), ['hole'])
  assert.deepEqual(cut.items.map(i => i.id), ['c'])
  assert.deepEqual([d.type, d.opacity], ['shape', 0.5])
})

test('blend on a leaf marks the item, and unknown modes are rejected', () => {
  const [item] = make(box('glow', { blend: 'add' })).evaluate(0)
  assert.equal(item.blend, 'add')
  assert.equal('blend' in make(box('plain')).evaluate(0)[0], false)
  assert.throws(() => make(box('x', { blend: 'burn' })).evaluate(0), /blend must be one of/)
})

test('time remaps what the children see, like a precomp', () => {
  const x = track([[0, 0], [1, 100]])
  const slow = make(group({ time: t => t / 2 }, [box('a', { x })]))
  assert.equal(slow.evaluate(1)[0].matrix[4], 50)
  const frozen = make(group({ time: 0.5 }, [box('a', { x })]))
  assert.equal(frozen.evaluate(1.9)[0].matrix[4], 50)
})

test('motion blur samples the group and its own motion across the shutter', () => {
  const s = make(group({ x: t => t * 600, motionBlur: { samples: 4, shutter: 0.1 } }, [box('a')]))
  const [layer] = s.evaluate(1)
  assert.equal(layer.samples.length, 4)
  const xs = layer.samples.map(list => list[0].matrix[4])
  assert.ok(Math.abs(xs[0] - 570) < 1e-9 && Math.abs(xs[3] - 630) < 1e-9, String(xs))
  assert.throws(() => group({ motionBlur: { samples: 1 } }), RangeError)
})

test('text split into units carries per-unit offsets from perUnit functions', () => {
  const s = make(text({ id: 'title', text: 'Hi yo', split: 'grapheme', perUnit: [
    (i, n) => ({ y: i * 10, opacity: 0.5 }),
    i => (i === 0 ? { scale: 2, fill: '#f00' } : null),
  ] }))
  const [item] = s.evaluate(0)
  assert.deepEqual(item.units, ['H', 'i', ' ', 'y', 'o'])
  assert.deepEqual(item.offsets[0], { x: 0, y: 0, rotation: 0, scale: 2, opacity: 0.5, fill: '#f00' })
  assert.equal(item.offsets[4].y, 40)
  assert.deepEqual(make(text({ text: 'one two', split: 'word' })).evaluate(0)[0].units, ['one', ' ', 'two'])
  assert.deepEqual(make(text({ text: 'a\nb', split: 'line' })).evaluate(0)[0].units, ['a', '\n', 'b'])
})

test('fonts must be declared unless they are generic families', () => {
  const titled = font => make(text({ id: 't', text: 'x', font }), { assets: { fonts: [{ family: 'Inter', src: 'x.woff2' }] } })
  assert.doesNotThrow(() => titled('700 40px Inter, sans-serif').evaluate(0))
  assert.doesNotThrow(() => titled('italic 12px/1.5 "Inter"').evaluate(0))
  assert.doesNotThrow(() => titled('20px system-ui').evaluate(0))
  assert.throws(() => titled('20px Roboto, sans-serif').evaluate(0), /font family "roboto" is not in the scene's assets\.fonts/)
})

test('cascade selects units until their turn, skipping spaces', () => {
  const pick = cascade({ each: 0.1, duration: 0.2 })
  const units = ['a', ' ', 'b']
  assert.deepEqual(units.map((u, i) => pick(i, 3, 0, u, units)), [1, 0, 1])
  assert.deepEqual(units.map((u, i) => pick(i, 3, 0.2, u, units)), [0, 0, 0.5])
  assert.deepEqual(units.map((u, i) => pick(i, 3, 1, u, units)), [0, 0, 0])
  assert.throws(() => cascade({ duration: 0 }), RangeError)
})

test('range selects by fraction of the text, with partial units at its edges', () => {
  const units = ['a', 'b', 'c', 'd']
  const half = range({ start: 0, end: 0.375 })
  assert.deepEqual(units.map((u, i) => half(i, 4, 0, u, units)), [1, 0.5, 0, 0])
  const moving = range({ start: 0, end: 0.25, offset: t => t })
  assert.equal(moving(3, 4, 0.75, 'd', units), 1)
  const ramp = range({ shape: 'rampUp' })
  assert.deepEqual(units.map((u, i) => ramp(i, 4, 0, u, units)), [0.125, 0.375, 0.625, 0.875])
})

test('animate scales offsets by the amount, and wiggly stays in its range', () => {
  const style = animate(() => 0.5, { y: 40, scale: 0, opacity: 0, rotation: 10 })
  assert.deepEqual(style(0, 1, 0, 'a', ['a']), { x: 0, y: 20, rotation: 5, scale: 0.5, opacity: 0.5 })
  assert.equal(animate(() => 0, { y: 40 })(0, 1, 0, 'a', ['a']), null)
  const w = wiggly({ min: 0.2, max: 0.4, seed: 3 })
  for (let t = 0; t < 3; t += 0.1) {
    const v = w(1, 5, t, 'a', ['a', 'b', 'c', 'd', 'e'])
    assert.ok(v >= 0.2 && v <= 0.4)
  }
})

test('verify records draw nodes inside layers too', () => {
  let n = 0
  const s = make(group({ isolate: true }, [draw({ id: 'inside', draw: ctx => ctx.fillRect(n++ % 2, 0, 1, 1) })]))
  const result = verify(s, { fps: 10 })
  assert.equal(result.ok, false)
  assert.equal(result.diffs[0].id, 'inside')
})

test('bind writes transforms, styles, attributes and text, and only what changed', () => {
  const writes = []
  const element = {
    style: { setProperty: (name, value) => writes.push(['style', name, value]) },
    setAttribute: (name, value) => writes.push(['attr', name, value]),
    textContent: '',
  }
  const apply = bind(element, { x: t => t * 10, opacity: 1, text: t => `${t}s`, style: { '--k': 2 }, attr: { r: t => t } })
  apply(1)
  assert.deepEqual(writes, [
    ['style', 'transform', 'translate(10px, 0px) rotate(0deg) scale(1, 1)'],
    ['style', 'opacity', '1'],
    ['style', '--k', '2'],
    ['attr', 'r', '1'],
  ])
  assert.equal(element.textContent, '1s')
  writes.length = 0
  apply(1)
  assert.deepEqual(writes, [])
  assert.throws(() => bind(element, { x: () => Math.random() })(0), /Math\.random/)
})

test('player draws t = 0 at once, advances with the clock, loops and seeks', () => {
  const frames = []
  let now = 0
  const queue = []
  globalThis.requestAnimationFrame = fn => queue.push(fn)
  globalThis.cancelAnimationFrame = () => queue.splice(0)
  const realNow = performance.now
  performance.now = () => now
  try {
    const p = player(t => frames.push(t), { duration: 2 })
    assert.deepEqual(frames, [0])
    p.play()
    now = 500
    queue.shift()(now)
    now = 2500
    queue.shift()(now)
    assert.deepEqual(frames, [0, 0.5, 0.5])
    p.pause()
    p.seek(1.25)
    assert.equal(p.time, 1.25)
    assert.equal(p.playing, false)
  } finally {
    performance.now = realNow
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  }
})
