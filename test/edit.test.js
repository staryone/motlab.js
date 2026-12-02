import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene } from '../src/index.js'
import { edit, clip, gap, cuts, split, ripple, roll, slip, slide, footage, toOTIO, fromOTIO } from '../src/addons/edit.js'

const media = { a: { duration: 10 }, b: { duration: 4 } }
const base = () => edit({ fps: 30, media, tracks: [[clip({ media: 'a', in: 1, duration: 1 }), gap(0.5), clip({ media: 'b', in: 2, duration: 1 })]] })
/** [in, duration] of every item on track 0, in frames. */
const ranges = e => e.tracks[0].items.map(i => (i.kind === 'clip' ? [i.media, i.in, i.duration] : ['gap', i.duration]))

test('an edit keeps ranges in whole frames and says which frame of which media shows', () => {
  const e = base()
  assert.deepEqual(ranges(e), [['a', 30, 30], ['gap', 15], ['b', 60, 30]])
  assert.equal(e.frames, 75)
  assert.equal(e.duration, 2.5)
  assert.deepEqual(e.at(0), { item: 0, media: 'a', source: 1, start: 0, local: 0 })
  assert.equal(e.at(29 / 30).source, 59 / 30)
  assert.equal(e.at(1.2), null)
  assert.deepEqual([e.at(1.5).media, e.at(1.5).source], ['b', 2])
  assert.equal(e.at(2.5), null)
  // Frame times from floating point land on the frame they name.
  assert.equal(e.at(0.1).source * 30, 33)
  assert.deepEqual(edit({ fps: 24, tracks: [[clip({ media: 'a', in: 0.51, duration: 0.33 })]] }).tracks[0].items[0], { kind: 'clip', media: 'a', in: 12, duration: 8 })
})

test('split cuts a clip in two at a time on the edit', () => {
  const e = split(base(), { at: 0.5 })
  assert.deepEqual(ranges(e), [['a', 30, 15], ['a', 45, 15], ['gap', 15], ['b', 60, 30]])
  assert.equal(e.at(0.5).source, e.at(0.5 - 1 / 30).source + 1 / 30)
  assert.throws(() => split(base(), { at: 1 }), /not inside an item/)
})

test('ripple trims one edge and moves everything after; roll moves a cut; slip and slide keep the length', () => {
  const trimmed = ripple(base(), { item: 0, edge: 'in', by: 6 })
  assert.deepEqual(ranges(trimmed), [['a', 36, 24], ['gap', 15], ['b', 60, 30]])
  assert.equal(trimmed.frames, 69)
  assert.deepEqual(ranges(ripple(base(), { item: 2, edge: 'out', by: -10 })).at(-1), ['b', 60, 20])

  const rolled = roll(base(), { item: 1, by: 5 })
  assert.deepEqual(ranges(rolled), [['a', 30, 30], ['gap', 20], ['b', 65, 25]])
  assert.equal(rolled.frames, 75)

  const slipped = slip(base(), { item: 0, by: -12 })
  assert.deepEqual(ranges(slipped)[0], ['a', 18, 30])
  assert.equal(slipped.frames, 75)

  const slid = slide(base(), { item: 1, by: 4 })
  assert.deepEqual(ranges(slid), [['a', 30, 34], ['gap', 15], ['b', 64, 26]])
  assert.equal(slid.frames, 75)
})

test('operations that would leave the media or empty an item are refused', () => {
  assert.throws(() => slip(base(), { item: 2, by: 40 }), /past the end of "b"/)
  assert.throws(() => slip(base(), { item: 0, by: -31 }), /before its media/)
  assert.throws(() => roll(base(), { item: 0, by: 15 }), /at least one frame/)
  assert.throws(() => slide(base(), { item: 0, by: 1 }), /no item -1/)
  assert.throws(() => slip(base(), { item: 1, by: 1 }), /only clips can slip/)
})

test('cuts lays source ranges back to back, and footage shows them as a video node', () => {
  const e = edit({ fps: 30, tracks: [[...cuts('a', [[2, 2.5], [0, 0.2]]), gap(0.1)]] })
  assert.deepEqual(ranges(e), [['a', 60, 15], ['a', 0, 6], ['gap', 3]])
  const s = scene({ duration: e.duration, size: [100, 100], assets: { videos: { a: './a.mp4' } }, root: footage(e, { id: 'cut', x: 5 }) })
  const [first] = s.evaluate(0.2)
  assert.deepEqual([first.type, first.src, first.time, first.matrix[4]], ['video', 'a', 2.2, 5])
  assert.equal(s.evaluate(0.5)[0].time, 0)
  assert.equal(s.evaluate(0.72).length, 0)
})

test('OpenTimelineIO JSON goes out and comes back as the same edit', () => {
  const e = edit({ fps: 30, tracks: [base().tracks[0].items.map(i => (i.kind === 'clip' ? clip({ media: i.media, in: i.in / 30, duration: i.duration / 30 }) : gap(i.duration / 30))), { kind: 'audio', items: [clip({ media: 'music', duration: 2.5 })] }] })
  const otio = toOTIO(e, { urls: { a: 'shots/a.mp4' } })
  assert.equal(otio.OTIO_SCHEMA, 'Timeline.1')
  const [v, audio] = otio.tracks.children
  assert.deepEqual([v.kind, audio.kind], ['Video', 'Audio'])
  assert.deepEqual(v.children.map(c => c.OTIO_SCHEMA), ['Clip.2', 'Gap.1', 'Clip.2'])
  assert.equal(v.children[0].media_references.DEFAULT_MEDIA.target_url, 'shots/a.mp4')
  assert.deepEqual(v.children[2].source_range.start_time, { OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 60 })
  const back = fromOTIO(JSON.parse(JSON.stringify(otio)))
  assert.deepEqual(ranges(back), ranges(e))
  assert.equal(back.tracks[1].kind, 'audio')
  assert.throws(() => fromOTIO({ OTIO_SCHEMA: 'Clip.2' }), /expected a Timeline/)
})
