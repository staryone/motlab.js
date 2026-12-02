import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, rect } from '../src/index.js'
import { xsheet, slot, aseprite } from '../src/addons/cel.js'
import { planSpriteSheet } from '../src/renderer/canvas2d.js'

const walk = () => {
  const sheet = xsheet({ columns: { A: '1 . 2 . 3 . 2 . 1 .' } })
  const drawings = Object.fromEntries([1, 2, 3].map(n => [n, rect({ w: 10 * n, h: 8 })]))
  return scene({ duration: sheet.duration, size: [32, 16], root: slot({ show: sheet.column('A'), drawings }) })
}

test('a cycle on twos packs into one cell per drawing, played back by aseprite() as written', () => {
  const plan = planSpriteSheet(walk(), { fps: 24, tags: [{ name: 'walk', from: 0, to: 9 / 24, direction: 'pingpong' }] })
  assert.equal(plan.cells.length, 3)
  assert.deepEqual(plan.rects.map(r => [r.x, r.y]), [[0, 0], [32, 0], [0, 16]])
  assert.deepEqual(plan.size, [64, 32])
  const json = /** @type {any} */ (plan.json)
  assert.deepEqual(json.frames.map(f => f.frame.x + ',' + f.frame.y), ['0,0', '32,0', '0,16', '32,0', '0,0'])
  // Two frames at 24 fps is 83.33 ms; rounding the ends keeps the total at 417 ms.
  assert.deepEqual(json.frames.map(f => f.duration), [83, 84, 83, 83, 84])
  assert.deepEqual(json.meta.frameTags, [{ name: 'walk', from: 0, to: 4, direction: 'pingpong' }])

  const played = aseprite(json)
  assert.deepEqual([0, 0.09, 0.17, 0.26, 0.34].map(t => played.frameAt(t)), [0, 1, 2, 3, 4])
})

test('without dedupe every frame gets its own cell, laid out in the columns asked for', () => {
  const plan = planSpriteSheet(walk(), { fps: 12, dedupe: false, columns: 5, scale: 2, padding: 2 })
  assert.equal(plan.cells.length, 5)
  assert.deepEqual(plan.size, [5 * 64 + 4 * 2, 32])
  assert.deepEqual(plan.rects[4], { x: 4 * 66, y: 0, w: 64, h: 32 })
  assert.throws(() => planSpriteSheet(walk(), { from: 0.2, to: 0.2 }), /no frames/)
})
