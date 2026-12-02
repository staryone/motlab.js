import { test } from 'node:test'
import assert from 'node:assert/strict'
import { path, markers, component, text, group } from '../src/index.js'

test('path records Path2D commands as numbers and replays them in order', () => {
  const p = path().moveTo(0, 0).lineTo(10, 0).quadraticCurveTo(1, 2, 3, 4).arc(5, 5, 2, 0, 1, true).roundRect(0, 0, 4, 4, [1, 2]).closePath()
  const calls = []
  const target = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) })
  p.replay(target)
  assert.deepEqual(calls, [
    ['moveTo', 0, 0],
    ['lineTo', 10, 0],
    ['quadraticCurveTo', 1, 2, 3, 4],
    ['arc', 5, 5, 2, 0, 1, true],
    ['roundRect', 0, 0, 4, 4, [1, 2, 1, 2]],
    ['closePath'],
  ])
  assert.throws(() => path().roundRect(0, 0, 1, 1, [1, 2, 3, 4, 5]), RangeError)
})

test('markers answer state, list cues and find markers passed between two times', () => {
  const m = markers([{ at: 2, name: 'door' }, { at: 1, name: 'thud', kind: 'cue' }, { at: 3, name: 'chime', kind: 'cue' }])
  assert.equal(m.state('door', 1.9), false)
  assert.equal(m.state('door', 2), true)
  assert.deepEqual(m.cues().map(c => c.name), ['thud', 'chime'])
  assert.deepEqual(m.between(1, 3).map(c => c.name), ['door', 'chime'])
  assert.throws(() => m.state('window', 0), /no marker named "window"/)
  assert.throws(() => markers([{ at: 1, name: 'x', kind: 'beat' }]), RangeError)
})

test('component params take defaults, overrides and transform props, and reject unknown names', () => {
  const lowerThird = component({
    name: 'lower-third',
    params: { name: 'Jane Doe', accent: '#ff4d00' },
    build: p => group({}, [text({ id: 'name', text: p.name, fill: p.accent })]),
  })
  const node = lowerThird({ id: 'lt1', name: 'Alex Kim', x: 40 })
  assert.equal(node.kind, 'instance')
  assert.equal(node.props.x, 40)
  assert.equal(node.children[0].children[0].props.text, 'Alex Kim')
  assert.throws(() => lowerThird({ name: 'No id' }), /give each instance an id/)
  assert.throws(() => lowerThird({ id: 'x', colour: 'red' }), /unknown param "colour"/)
  assert.throws(() => component({ name: 'bad', params: { x: 1 }, build: () => group() }), /clashes/)
})

test('a variant keeps only its changes and builds like the original', () => {
  const badge = component({ name: 'badge', params: { label: 'New', color: 'red' }, build: p => text({ text: p.label, fill: p.color }) })
  const dark = badge.variant({ color: '#111' })
  assert.deepEqual(dark.overrides, { color: '#111' })
  assert.deepEqual(dark.params, { label: 'New', color: '#111' })
  assert.equal(dark({ id: 'b' }).children[0].props.fill, '#111')
  assert.throws(() => badge.variant({ size: 2 }), /unknown param "size"/)
})
