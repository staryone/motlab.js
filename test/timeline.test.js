import { test } from 'node:test'
import assert from 'node:assert/strict'
import { timeline, stagger, scene, rect, group, component, track } from '../src/index.js'

const box = id => rect({ id, w: 1, h: 1, x: t => t })
const starts = tl => tl.items.map(item => item.at)

test('position grammar: seconds, previous item, timeline end and labels', () => {
  const tl = timeline()
    .add(box('a'), { at: 0, dur: 1 })
    .add(box('b'), { at: '<0.3', dur: 1 })
    .add(box('c'), { at: '>', dur: 1 })
    .label('hit', '+=0.4')
    .add(box('d'), { at: 'hit+=0.2', dur: 1 })
    .add(box('e'), { at: '>-0.5', dur: 1 })
    .add(box('f'), { dur: 1 })
  assert.deepEqual(starts(tl), [0, 0.3, 1.3, 2.9, 3.4, 4.4])
  assert.deepEqual(tl.labels, [{ name: 'hit', at: 2.7 }])
  assert.equal(tl.duration, 5.4)
})

test('children see local time, scaled by speed', () => {
  const tl = timeline().add(box('a'), { at: 1, dur: 2, speed: 0.5 })
  const s = scene({ duration: 4, size: [10, 10], root: tl })
  assert.equal(s.evaluate(2)[0].matrix[4], 0.5)
  assert.equal(s.evaluate(0.5).length, 0)
  assert.equal(s.evaluate(3).length, 0)
})

test('hold keeps the first or last frame outside the span', () => {
  const tl = timeline()
    .add(box('early'), { at: 1, dur: 1, hold: 'before' })
    .add(box('late'), { at: 1, dur: 1, hold: 'after' })
  const s = scene({ duration: 4, size: [10, 10], root: tl })
  assert.deepEqual(s.evaluate(0).map(i => [i.id, i.matrix[4]]), [['early', 0]])
  assert.deepEqual(s.evaluate(3).map(i => [i.id, i.matrix[4]]), [['late', 1]])
})

test('dur defaults to the child duration, divided by speed', () => {
  const inner = timeline().add(box('a'), { at: 0, dur: 3 })
  const card = component({ name: 'card', duration: 1.5, build: () => box('face') })
  const tl = timeline().add(inner, { at: 0, speed: 2 }).add(card({ id: 'c1' }), { at: 0 })
  assert.deepEqual(tl.items.map(item => item.dur), [1.5, 1.5])
  assert.throws(() => timeline().add(box('x')), /give dur/)
})

test('each staggers its nodes and then counts as one item for < and >', () => {
  const tl = timeline().each([box('a'), box('b'), box('c')], { at: 1, dur: 1, stagger: 0.1, from: 'end' })
  assert.deepEqual(starts(tl), [1.2, 1.1, 1])
  tl.add(box('d'), { at: '>', dur: 1 })
  assert.equal(tl.items[3].at, 2.2)
})

test('stagger computes delays from either end, the center or an index', () => {
  assert.equal(stagger(2, { each: 0.1 }), 0.2)
  assert.equal(stagger(0, { each: 0.1, from: 'end', n: 5 }), 0.4)
  assert.equal(stagger(4, { each: 0.1, from: 'center', n: 5 }), 0.2)
  assert.equal(stagger(1, { each: 0.1, from: 3 }), 0.2)
  assert.throws(() => stagger(1, { each: 1, from: 'center' }), TypeError)
})

test('rejects positions it cannot read and changes after joining a scene', () => {
  assert.throws(() => timeline().add(box('a'), { at: 'nowhere', dur: 1 }), /no label "nowhere"/)
  assert.throws(() => timeline().add(box('a'), { at: '1.5s', dur: 1 }), RangeError)
  assert.throws(() => timeline().add(box('a'), { dur: 1, speed: 0 }), RangeError)
  assert.throws(() => timeline().label('x').label('x'), /already exists/)
  const tl = timeline().add(box('a'), { dur: 1 })
  scene({ duration: 1, size: [1, 1], root: tl })
  assert.throws(() => tl.add(box('b'), { dur: 1 }), /already in a scene/)
})

test('a timeline can sit in a group next to nodes that run for the whole scene', () => {
  const story = timeline().add(box('late'), { at: 1, dur: 1 }).label('mid', 1.5)
  const s = scene({ duration: 3, size: [10, 10], root: group({}, [box('always'), story]) })
  assert.deepEqual(s.evaluate(0.5).map(i => i.id), ['always'])
  assert.deepEqual(s.evaluate(1.5).map(i => [i.id, i.matrix[4]]), [['always', 1.5], ['late', 0.5]])
  assert.deepEqual(s.markers.list.map(m => [m.name, m.at]), [['mid', 1.5]])
})

test('a track inside a placed child starts at the item start', () => {
  const x = track([[0, 0], [1, 100]])
  const tl = timeline().add(rect({ id: 'r', w: 1, h: 1, x }), { at: 2, dur: 1, hold: 'after' })
  const s = scene({ duration: 4, size: [10, 10], root: tl })
  assert.equal(s.evaluate(2.5)[0].matrix[4], 50)
  assert.equal(s.evaluate(3.5)[0].matrix[4], 100)
})
