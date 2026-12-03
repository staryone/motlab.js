import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, verify } from '../src/index.js'
import { xsheet, on, slot, palette, aseprite, spriteSheet, sprite, onion, lightTable, stackSheet, spriteStack } from '../src/addons/cel.js'

const make = (root, extra = {}) => scene({ duration: 2, size: [100, 100], root, ...extra })
const box = (id, extra = {}) => rect({ id, w: 10, h: 10, ...extra })

test('xsheet reads holds, blanks and counts frame by frame at its own rate', () => {
  const sheet = xsheet({ columns: { A: '1 . 2 | 3:3 - x . 4', B: [1, '.', null, 2] } })
  const cells = Array.from({ length: 11 }, (_, f) => sheet.cell('A', f / 24))
  assert.deepEqual(cells, ['1', '1', '2', '2', '3', '3', '3', null, null, null, '4'])
  assert.deepEqual([0, 1, 2, 3].map(f => sheet.cell('B', f / 24)), ['1', '1', null, '2'])
  assert.equal(sheet.frames, 11)
  assert.equal(sheet.duration, 11 / 24)
  // Frame times from other output rates land on the frame they name.
  assert.equal(sheet.cell('A', 5 / 30), '3')
  assert.deepEqual(sheet.keys('A'), [0, 2 / 24, 4 / 24, 7 / 24, 10 / 24])
  assert.equal(sheet.column('A'), sheet.column('A'))
})

test('xsheet end modes decide what shows past the last frame', () => {
  const columns = { A: '1 2 3', B: '7' }
  const hold = xsheet({ rate: 10, columns })
  assert.deepEqual([hold.cell('A', 5), hold.cell('B', 0.2), hold.cell('A', -1)], ['3', '7', '1'])
  const loop = xsheet({ rate: 10, end: 'loop', columns: { A: '1 2 3', B: '7 8' } })
  assert.deepEqual([0.3, 0.4, -0.1].map(t => loop.cell('A', t)), ['1', '2', '3'])
  // Each column repeats at its own length.
  assert.deepEqual([0.2, 0.3].map(t => loop.cell('B', t)), ['7', '8'])
  const blank = xsheet({ rate: 10, end: 'blank', columns })
  assert.deepEqual([blank.cell('A', 0.3), blank.cell('B', 0.1), blank.cell('A', 0.2)], [null, null, '3'])
})

test('xsheet rejects sheets it cannot read', () => {
  assert.throws(() => xsheet({ columns: { A: '. 1' } }), /no drawing yet to hold/)
  assert.throws(() => xsheet({ columns: { A: '1 a:b' } }), /bad cell/)
  assert.throws(() => xsheet({ columns: {} }), /at least one column/)
  assert.throws(() => xsheet({ columns: { A: '1' } }).cell('C', 0), /no column "C"/)
})

test('on(n) steps a group\'s children while the group itself moves on ones', () => {
  const s = make(group({ x: t => t * 240, time: on(2) }, [box('a', { y: t => t * 240 })]))
  const [item] = s.evaluate(1 / 24)
  assert.equal(item.matrix[4], 10)
  assert.equal(item.matrix[5], 0)
  assert.equal(s.evaluate(2 / 24)[0].matrix[5], 20)
})

test('slot shows the drawing an xsheet names, with skins replacing some drawings', () => {
  const sheet = xsheet({ columns: { mouth: '1 . 2 . -' } })
  const drawings = { 1: box('closed'), 2: box('open') }
  const mouth = (skin) => make(slot({ id: 'mouth', x: 5, show: sheet.column('mouth'), drawings, skins: { shout: { 2: box('wide') } }, skin }))
  const plain = mouth(undefined)
  assert.deepEqual([0, 2, 4].map(f => plain.evaluate(f / 24).map(i => i.id)), [['closed'], ['open'], []])
  assert.equal(plain.evaluate(0)[0].matrix[4], 5)
  assert.deepEqual(mouth('shout').evaluate(2 / 24).map(i => i.id), ['wide'])
  assert.deepEqual(mouth('shout').evaluate(0).map(i => i.id), ['closed'])
  assert.throws(() => make(slot({ show: 'nope', drawings })).evaluate(0), /no drawing "nope"/)
  assert.throws(() => slot({ show: 1, drawings, skin: 'gone' }), /no skin "gone"/)
})

test('palette swaps every colour by naming another set', () => {
  const sets = { day: { sky: '#8cf', skin: '#fdb' }, night: { sky: '#123', skin: '#768' } }
  const day = palette(sets, { use: 'day' })
  assert.equal(day('sky'), '#8cf')
  const flash = palette(sets, { use: t => (t < 1 ? 'day' : 'night') })
  const sky = /** @type {(t: number) => string} */ (flash('sky'))
  assert.deepEqual([sky(0), sky(1)], ['#8cf', '#123'])
  assert.deepEqual([...day.styles], ['sky', 'skin'])
  assert.throws(() => day(/** @type {any} */ ('sea')), /no style "sea"/)
  assert.throws(() => palette({ a: { x: '#000' }, b: { y: '#fff' } }, { use: 'a' }), /lacks x; it adds y/)
  assert.throws(() => palette(sets, { use: 'dusk' }), /no set "dusk"/)
})

const asepriteJson = {
  frames: {
    'hero 0.aseprite': { frame: { x: 0, y: 0, w: 10, h: 12 }, spriteSourceSize: { x: 3, y: 4, w: 10, h: 12 }, sourceSize: { w: 16, h: 16 }, duration: 100 },
    'hero 1.aseprite': { frame: { x: 10, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 200 },
    'hero 2.aseprite': { frame: { x: 26, y: 0, w: 16, h: 16 }, sourceSize: { w: 16, h: 16 }, duration: 100 },
  },
  meta: {
    frameTags: [
      { name: 'bounce', from: 0, to: 2, direction: 'pingpong' },
      { name: 'once', from: 1, to: 2, direction: 'forward', repeat: '1' },
    ],
  },
}

test('aseprite plays frame durations and tags by Aseprite\'s rules', () => {
  const sheet = aseprite(asepriteJson)
  assert.deepEqual(sheet.size, [16, 16])
  assert.equal(sheet.duration, 0.4)
  assert.deepEqual(sheet.tags, ['bounce', 'once'])
  assert.deepEqual([0, 0.1, 0.29, 0.3, 0.4].map(t => sheet.frameAt(t)), [0, 1, 1, 2, 0])
  // pingpong goes 0 1 2 1, then loops.
  assert.deepEqual([0, 0.1, 0.3, 0.4, 0.6].map(t => sheet.frameAt(t, 'bounce')), [0, 1, 2, 1, 0])
  assert.deepEqual([0, 0.2, 5].map(t => sheet.frameAt(t, 'once')), [1, 2, 2])
  assert.throws(() => sheet.frameAt(0, 'run'), /no tag "run"/)
  assert.throws(() => aseprite({ frames: [] }), /no frames/)
})

test('spriteSheet lays equal frames out in rows', () => {
  const sheet = spriteSheet({ count: 5, columns: 2, size: [8, 6], fps: 10 })
  assert.deepEqual(sheet.frames.map(f => [f.x, f.y]), [[0, 0], [8, 0], [0, 6], [8, 6], [0, 12]])
  assert.equal(sheet.frameAt(0.25), 2)
  assert.equal(sheet.smooth, true)
})

test('sprite draws the current frame cropped, at its trimmed place, sharp for Aseprite sheets', () => {
  const sheet = aseprite(asepriteJson)
  const s = make(sprite({ id: 'hero', sheet, src: 'hero', x: 50, anchor: [8, 16] }))
  const [first] = s.evaluate(0)
  assert.deepEqual([...first.crop], [0, 0, 10, 12])
  assert.deepEqual([first.matrix[4], first.matrix[5], first.w, first.h, first.smooth], [45, -12, 10, 12, false])
  const [second] = s.evaluate(0.15)
  assert.deepEqual([...second.crop, second.matrix[4]], [10, 0, 16, 16, 42])
  const picked = make(sprite({ sheet, src: 'hero', frame: 2, smooth: true })).evaluate(0)[0]
  assert.deepEqual([picked.crop[0], 'smooth' in picked], [26, false])
})

test('onion adds tinted copies before and after, stepping by drawing with keys', () => {
  const sheet = xsheet({ columns: { A: '1 . 2 . 3 .' } })
  const drawing = slot({ show: sheet.column('A'), drawings: { 1: box('one'), 2: box('two'), 3: box('three') } })
  const s = make(onion(drawing, { keys: sheet.keys('A'), before: 1, after: 1 }))
  const ids = t => s.evaluate(t).map(i => (i.type === 'layer' ? `ghost:${i.items[0].id}` : i.id))
  assert.deepEqual(ids(2 / 24), ['ghost:one', 'ghost:three', 'two'])
  assert.deepEqual(ids(3 / 24), ['ghost:one', 'ghost:three', 'two'])
  assert.deepEqual(ids(0), ['ghost:two', 'one'])
  const [before] = s.evaluate(2 / 24)
  assert.equal(before.opacity, 0.4)
  assert.equal(before.matte.mode, 'alpha')
  assert.equal(before.items[1].blend, 'screen')

  const timed = make(onion(box('b', { x: t => t * 12 }), { before: 2, after: 0, step: 0.5, colors: [null, null] }))
  // Untinted copies need no layer, so they come out as plain faded items.
  const [far, near, now] = timed.evaluate(1)
  assert.deepEqual([far.matrix[4], near.matrix[4], now.matrix[4]], [0, 6, 12])
  assert.ok(Math.abs(far.opacity - 0.24) < 1e-12)
})

test('lightTable pins copies at fixed times, and ids inside them are not counted twice', () => {
  const s = make(lightTable(box('ball', { x: t => t * 10 }), { at: [0, 2], color: null }))
  const list = s.evaluate(1)
  assert.deepEqual(list.map(i => i.matrix[4]), [0, 20, 10])
  assert.equal(s.evaluate(1, { overrides: { 'ball.y': 3 } }).at(-1).matrix[5], 3)
})

test('a cel scene with sheet, slots, palette and onion verifies', () => {
  const sheet = xsheet({ end: 'loop', columns: { body: '1 . 2 . 3 . 2 .' } })
  const colours = palette({ day: { fill: '#fa0' }, night: { fill: '#05a' } }, { use: t => (t < 1 ? 'day' : 'night') })
  const drawings = Object.fromEntries([1, 2, 3].map(n => [n, rect({ w: 10 * n, h: 10, fill: colours('fill') })]))
  const body = slot({ show: sheet.column('body'), drawings, x: t => t * 30 })
  const root = group({}, [onion(body, { keys: sheet.keys('body') })])
  assert.equal(verify(make(root), { fps: 24 }).ok, true)
})

test('stackSheet reads the .stack.json slices.py writes and any image of slices', () => {
  const sheet = stackSheet({ image: 'car.stack.png', slices: 3, width: 16, depth: 10, layout: 'row', order: 'bottom-first' })
  assert.deepEqual(sheet.crops, [[0, 0, 16, 10], [16, 0, 16, 10], [32, 0, 16, 10]])
  assert.deepEqual(stackSheet({ slices: 2, size: [8, 4], layout: 'column', order: 'top-first' }).crops, [[0, 4, 8, 4], [0, 0, 8, 4]])
  assert.throws(() => stackSheet({ slices: 0, size: [1, 1] }), /slices must be a whole number/)
  assert.throws(() => stackSheet({ slices: 2 }), /size of one slice/)
})

test('spriteStack lifts each slice up the screen, turns it in its own plane, and shades the bottom', () => {
  const sheet = stackSheet({ slices: 3, size: [10, 6] })
  const stack = spriteStack({ sheet, src: 'car', x: 50, y: 80, scale: 1, angle: 90, shade: 0.4 })
  const items = make(stack).evaluate(0)
  assert.equal(items.length, 3)
  const [bottom, middle, top] = /** @type {any[]} */ (items)
  // The middle of each slice: one px up the screen per slice, whatever the turn.
  const centre = (/** @type {any} */ it) => [it.matrix[0] * 5 + it.matrix[2] * 3 + it.matrix[4], it.matrix[1] * 5 + it.matrix[3] * 3 + it.matrix[5]]
  assert.deepEqual(centre(bottom).map(v => Math.round(v * 1e9) / 1e9), [50, 80])
  assert.deepEqual(centre(top).map(v => Math.round(v * 1e9) / 1e9), [50, 78])
  assert.ok(Math.abs(bottom.matrix[1] - 1) < 1e-9, 'turned a quarter')
  assert.equal(bottom.tint, 'rgba(0, 0, 0, 0.4)')
  assert.equal(middle.tint, 'rgba(0, 0, 0, 0.2)')
  assert.equal(top.tint, undefined)
  assert.deepEqual(bottom.crop, [0, 0, 10, 6])
})

test('spriteStack fills the gaps when scaled up, and pitch flattens and spaces slices as seen from that height', () => {
  const sheet = stackSheet({ slices: 2, size: [10, 10] })
  assert.equal(make(spriteStack({ sheet, src: 'car', scale: 4 })).evaluate(0).length, 8)
  assert.equal(make(spriteStack({ sheet, src: 'car', scale: 4, fill: 1 })).evaluate(0).length, 2)
  const [low, high] = /** @type {any[]} */ (make(spriteStack({ sheet, src: 'car', pitch: 30, fill: 1 })).evaluate(0))
  assert.ok(Math.abs(low.matrix[3] - 0.5) < 1e-9, 'flattened by sin 30')
  assert.ok(Math.abs((low.matrix[5] - high.matrix[5]) - Math.cos(Math.PI / 6)) < 1e-9, 'a slice steps up by cos 30')
  assert.equal(verify(make(spriteStack({ sheet, src: 'car', angle: t => t * 90, scale: 3 }))).ok, true)
  assert.throws(() => spriteStack({ sheet: /** @type {any} */ ({}), src: 'x' }), /stackSheet/)
})
