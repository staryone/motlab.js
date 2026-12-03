import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, verify } from '../src/index.js'
import { svgParts } from '../src/addons/parts.js'
import { rig } from '../src/addons/rig.js'

const SVG = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 200" width="50" height="100">
  <!-- a comment with <g id="torso"> in it -->
  <defs><linearGradient id="shade"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
  <rect id="ground" x="10" y="200" width="100" height="20" fill="#333"/>
  <g id="torso" fill="url(#shade)"><rect x="40" y="100" width="40" height="80"/><g id="inner"><circle cx="60" cy="120" r="4"/></g></g>
  <g id="head" display="inline"><circle cx="60" cy="80" r="20" fill="#f2c9a0"/></g>
</svg>`
const RIG = { parts: [{ id: 'torso', pivot: [60, 180] }, { id: 'head', pivot: [60, 100], parent: 'torso' }] }

/** @param {string} url */
const text = url => decodeURIComponent(url.slice(url.indexOf(',') + 1))

test('svgParts makes one picture per part with the others hidden, at the raster size, plus what no part names', () => {
  const kit = svgParts(SVG, RIG, { res: 3, prefix: 'kiko' })
  assert.deepEqual(kit.viewBox, [10, 20, 100, 200])
  assert.deepEqual(Object.keys(kit.images), ['kiko:rest', 'kiko:torso', 'kiko:head'])
  const head = text(kit.images['kiko:head'])
  assert.match(head, /<svg width="300" height="600"/)
  assert.match(head, /<g id="torso" fill="url\(#shade\)" display="none">/)
  assert.doesNotMatch(head, /<g id="head" display="none">/)
  assert.match(text(kit.images['kiko:torso']), /<g id="head" display="none">/, 'an existing display is replaced')
  assert.match(text(kit.images['kiko:rest']), /<rect id="ground"/)
  assert.throws(() => svgParts(SVG, { parts: [{ id: 'tail' }] }), /no top-level <g id="tail">/)
  assert.throws(() => svgParts(SVG, { parts: [{ id: 'head', parent: 'neck' }] }), /parent "neck"/)
  assert.throws(() => svgParts('<svg></svg>', RIG), /needs a viewBox/)
})

test('a pose turns a part about its pivot after its parent, back to front as rig.json lists them', () => {
  const kit = svgParts(SVG, RIG)
  const s = scene({ duration: 1, size: [200, 300], root: kit.node({ pose: { torso: { rotation: 90 }, head: { rotation: t => 90 * t } } }) })
  const [rest, torso, head] = /** @type {any[]} */ (s.evaluate(0))
  assert.equal(rest.src, 'part:rest')
  assert.equal(torso.src, 'part:torso')
  assert.equal(head.src, 'part:head')
  // The torso turned a quarter about (60, 180): the viewBox corner (10, 20) lands at (220, 130).
  const corner = (/** @type {any} */ it) => [it.matrix[4], it.matrix[5]].map(v => Math.round(v * 1e9) / 1e9)
  assert.deepEqual(corner(torso), [220, 130])
  assert.deepEqual(corner(head), [220, 130], 'the head follows its parent')
  const [, , turned] = /** @type {any[]} */ (s.evaluate(1))
  assert.ok(Math.abs(turned.matrix[1] + 0) < 1e-9 && Math.abs(turned.matrix[0] + 1) < 1e-9, 'half a turn in all')
  assert.equal(verify(s, { fps: 10 }).ok, true)
  assert.throws(() => kit.node({ pose: { tail: {} } }), /no part "tail"/)
})

test('a part bound to a rig bone moves as the bone has moved since the bind time', () => {
  const kit = svgParts(SVG, RIG)
  const r = rig({ bones: { neck: { x: 60, y: 100, length: 30, rotation: t => 45 * t } } })
  const s = scene({ duration: 1, size: [200, 300], root: kit.node({ rig: r, bind: { head: 'neck' } }) })
  const at = (/** @type {number} */ t) => /** @type {any[]} */ (s.evaluate(t))[2].matrix
  const still = at(0)
  assert.deepEqual([still[0], still[1], still[4], still[5]].map(v => Math.round(v * 1e9) / 1e9), [1, 0, 10, 20])
  const moved = at(1)
  assert.ok(Math.abs(moved[1] - Math.SQRT1_2) < 1e-9, 'turned 45 degrees with the bone')
  assert.throws(() => kit.node({ bind: { head: 'neck' } }), /bind needs the rig/)
})

test('svgParts rejects unclosed SVG comments or declarations and parent cycles', () => {
  assert.throws(() => svgParts('<svg viewBox="0 0 10 10"><!-- unclosed', { parts: [{ id: 'a' }] }), /unclosed comment/)
  assert.throws(() => svgParts('<svg viewBox="0 0 10 10"><![CDATA[ unclosed', { parts: [{ id: 'a' }] }), /unclosed CDATA/)
  assert.throws(() => svgParts('<svg viewBox="0 0 10 10"><?xml unclosed', { parts: [{ id: 'a' }] }), /unclosed declaration/)
  assert.throws(() => svgParts(SVG, { parts: [{ id: 'torso', parent: 'head' }, { id: 'head', parent: 'torso' }] }), /parent cycle/)
})
