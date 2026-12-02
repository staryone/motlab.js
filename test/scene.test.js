import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, ellipse, shape, text, image, draw, path, track, component, timeline } from '../src/index.js'

const close = (actual, expected) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9, `${actual} vs ${expected}`))

const make = (root, extra = {}) => scene({ duration: 2, size: [100, 50], root, ...extra })

test('a rect becomes a shape item with its transform and default black fill', () => {
  const s = make(rect({ id: 'box', x: 10, y: 20, w: 30, h: 40 }))
  const [item] = s.evaluate(0)
  assert.equal(item.id, 'box')
  assert.equal(item.type, 'shape')
  assert.deepEqual(item.matrix, [1, 0, 0, 1, 10, 20])
  assert.equal(item.fill, '#000000')
  assert.deepEqual(item.path.data, [7, 0, 0, 30, 40])
})

test('anchor, rotation and scale compose around the anchor point', () => {
  const s = make(rect({ id: 'card', x: 50, y: 25, w: 20, h: 10, anchor: [10, 5], rotation: 90, scale: 2 }))
  const [item] = s.evaluate(0)
  close(item.matrix, [0, 2, -2, 0, 60, 5])
})

test('groups multiply transforms and opacity, and skip hidden children', () => {
  const s = make(
    group({ x: 100, opacity: 0.5 }, [
      rect({ id: 'a', x: 1, w: 1, h: 1, opacity: 0.5 }),
      rect({ id: 'b', w: 1, h: 1, visible: false }),
    ]),
  )
  const list = s.evaluate(0)
  assert.equal(list.length, 1)
  assert.deepEqual(list[0].matrix, [1, 0, 0, 1, 101, 0])
  assert.equal(list[0].opacity, 0.25)
})

test('props read their Value at the node time', () => {
  const s = make(rect({ id: 'r', w: 1, h: 1, x: track([[0, 0], [2, 100]]), fill: t => (t < 1 ? 'red' : 'blue') }))
  assert.equal(s.evaluate(0.5)[0].matrix[4], 25)
  assert.equal(s.evaluate(1.5)[0].fill, 'blue')
})

test('z orders siblings, ties keep code order', () => {
  const s = make(group({}, [rect({ id: 'back', w: 1, h: 1, z: 1 }), rect({ id: 'front', w: 1, h: 1 }), rect({ id: 'mid', w: 1, h: 1 })]))
  assert.deepEqual(s.evaluate(0).map(i => i.id), ['front', 'mid', 'back'])
})

test('nodes without an id are named by position', () => {
  const s = make(group({}, [rect({ w: 1, h: 1 }), group({}, [rect({ w: 1, h: 1 })])]))
  assert.deepEqual(s.evaluate(0).map(i => i.id), ['root/0', 'root/1/0'])
})

test('a background comes first and covers the scene', () => {
  const [bg] = make(group(), { background: '#111111' }).evaluate(0)
  assert.equal(bg.id, '#background')
  assert.equal(bg.fill, '#111111')
  assert.deepEqual(bg.path.data, [7, 0, 0, 100, 50])
})

test('text, image, ellipse, shape and draw nodes produce their items', () => {
  const p = path().moveTo(0, 0).lineTo(5, 5)
  const fn = () => {}
  const s = make(
    group({}, [
      text({ id: 'title', text: 'Hi', font: '700 20px Inter', stroke: '#fff' }),
      image({ id: 'logo', src: 'logo', w: 10 }),
      ellipse({ id: 'dot', w: 4, h: 2 }),
      shape({ id: 'line', path: p, stroke: '#0af', strokeWidth: 3 }),
      draw({ id: 'free', draw: fn }),
    ]),
    { assets: { fonts: [{ family: 'Inter', src: './Inter.woff2' }] } },
  )
  const [title, logo, dot, line, free] = s.evaluate(1.25)
  assert.equal(title.text, 'Hi')
  assert.equal(title.fill, undefined)
  assert.equal(logo.src, 'logo')
  assert.equal(dot.path.data[0], 6)
  assert.equal(line.path, p)
  assert.equal(line.fill, undefined)
  assert.equal(free.t, 1.25)
  assert.equal(free.draw, fn)
})

test('a rect keeps its Path while its size stays the same', () => {
  const s = make(rect({ id: 'r', w: 10, h: t => (t < 1 ? 10 : 20) }))
  assert.equal(s.evaluate(0.1)[0].path, s.evaluate(0.2)[0].path)
  assert.notEqual(s.evaluate(0.2)[0].path, s.evaluate(1.5)[0].path)
})

test('children can be a function of time', () => {
  const s = make(group({}, t => Array.from({ length: Math.floor(t) + 1 }, () => rect({ w: 1, h: 1 }))))
  assert.equal(s.evaluate(0.5).length, 1)
  assert.equal(s.evaluate(1.5).length, 2)
})

test('overrides replace props by id, and unknown ids or props are errors', () => {
  const s = make(group({}, [rect({ id: 'box', w: 1, h: 1, x: 5 })]))
  const list = s.evaluate(0, { overrides: { 'box.x': 9, 'box.fill': t => (t > 1 ? 'red' : 'blue') } })
  assert.equal(list[0].matrix[4], 9)
  assert.equal(list[0].fill, 'blue')
  assert.throws(() => s.evaluate(0, { overrides: { 'nope.x': 1 } }), RangeError)
  assert.throws(() => s.evaluate(0, { overrides: { 'box.text': 'x' } }), RangeError)
})

test('component instances prefix the ids inside them', () => {
  const tag = component({ name: 'tag', params: { label: 'A' }, build: p => text({ id: 'label', text: p.label }) })
  const s = make(group({}, [tag({ id: 't1', x: 10 }), tag({ id: 't2', label: 'B' })]))
  const list = s.evaluate(0)
  assert.deepEqual(list.map(i => i.id), ['t1/label', 't2/label'])
  assert.equal(list[0].matrix[4], 10)
  assert.equal(list[1].text, 'B')
  assert.equal(s.evaluate(0, { overrides: { 't2/label.text': 'C' } })[1].text, 'C')
})

test('rejects duplicate ids and bad settings', () => {
  assert.throws(() => make(group({}, [rect({ id: 'a', w: 1, h: 1 }), rect({ id: 'a', w: 1, h: 1 })])), /used twice/)
  assert.throws(() => rect({ id: 'a.b', w: 1, h: 1 }), TypeError)
  assert.throws(() => rect({ w: 1 }), TypeError)
  assert.throws(() => rect({ w: 1, h: 1, colour: 'red' }), /unknown prop "colour"/)
  assert.throws(() => scene({ duration: 0, size: [1, 1], root: group() }), RangeError)
  assert.throws(() => make(group()).evaluate(NaN), TypeError)
})

test('frame helpers count frames and time them as f / fps', () => {
  const s = scene({ duration: 4, size: [1, 1], root: group() })
  assert.equal(s.frameCount(30), 120)
  assert.equal(s.frameTime(45, 30), 1.5)
})

test('markers include timeline labels at scene time, through nesting and speed', () => {
  const inner = timeline().label('hit', 1)
  const outer = timeline().add(inner, { at: 2, dur: 4, speed: 2 }).label('end', 6)
  const s = scene({ duration: 6, size: [1, 1], root: outer, markers: [{ at: 0.5, name: 'door', kind: 'cue' }] })
  assert.deepEqual(
    s.markers.list.map(m => [m.name, m.at, m.kind]),
    [['door', 0.5, 'cue'], ['hit', 2.5, 'label'], ['end', 6, 'label']],
  )
})

test('mutable overrides update immediately and override time, matte, perUnit and matte children', () => {
  const s = make(group({ id: 'g', matte: { node: rect({ id: 'mask', w: 10, h: 10, x: 0 }) } }, [
    rect({ id: 'box', w: 10, h: 10, x: t => t * 100 }),
    text({ id: 't', text: 'ab', split: 'grapheme' }),
  ]))
  const live = { 'box.x': 10 }
  assert.equal(s.evaluate(1, { overrides: live })[0].items[0].matrix[4], 10)
  live['box.x'] = 42
  assert.equal(s.evaluate(1, { overrides: live })[0].items[0].matrix[4], 42)

  const timed = s.evaluate(1, { overrides: { 'g.time': t => t * 0.5, 'mask.x': 25, 't.perUnit': i => ({ x: i * 5 }) } })
  assert.equal(timed[0].items[0].matrix[4], 50)
  assert.equal(timed[0].matte.items[0].matrix[4], 25)
  assert.equal(timed[0].items[1].offsets[1].x, 5)
  assert.throws(() => make(group({ matte: { node: rect({ id: 'dup', w: 1, h: 1 }) } }, [rect({ id: 'dup', w: 1, h: 1 })])), /used twice/)
})

test('component instances accept layer props and reject params that clash with them', () => {
  assert.throws(() => component({ name: 'bad', params: { effects: [] }, build: () => group() }), /clashes/)
  const card = component({ name: 'card', params: { label: 'A' }, build: p => text({ id: 'label', text: p.label }) })
  const s = make(card({ id: 'c1', isolate: true, time: t => t * 2 }))
  const [layer] = s.evaluate(0.5)
  assert.equal(layer.type, 'layer')
  assert.equal(layer.id, 'c1')
  assert.equal(layer.items[0].id, 'c1/label')
})

test('instances skips cleanly when its base is hidden', async () => {
  const { instances } = await import('../src/index.js')
  const s = make(instances({ base: rect({ w: 4, h: 4, visible: false }), data: new Float32Array(7) }))
  assert.deepEqual(s.evaluate(0), [])
})
