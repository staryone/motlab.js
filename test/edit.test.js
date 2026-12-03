import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, verify } from '../src/index.js'
import { edit, clip, gap, cuts, split, ripple, roll, slip, slide, footage, toOTIO, fromOTIO, captions, captionAt, captionText, transcriptWords } from '../src/addons/edit.js'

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

/** Words spoken one after another from `start`, each `each` s long with `gap` s between, as a transcript gives them. */
function spoken(text, { start = 0, each = 0.3, gap: between = 0.05 } = {}) {
  let t = start
  return text.split(' ').map(word => {
    const w = { word, start: t, end: t + each }
    t += each + between
    return w
  })
}

test('transcriptWords reads Whisper JSON, segments without word times, and plain lists', () => {
  const whisper = { segments: [{ words: [{ word: ' Hi', start: 1, end: 1.2 }, { word: 'there.', start: 1.3, end: 1.6 }] }] }
  assert.deepEqual(transcriptWords(whisper), [{ text: 'Hi', start: 1, end: 1.2 }, { text: 'there.', start: 1.3, end: 1.6 }])
  const rough = transcriptWords({ segments: [{ start: 0, end: 2, text: 'aa bbbb c' }] })
  assert.deepEqual(rough.map(w => w.text), ['aa', 'bbbb', 'c'])
  assert.equal(rough[0].start, 0)
  assert.ok(Math.abs(rough.at(-1).end - 2) < 1e-9)
  assert.ok(rough[1].end - rough[1].start > rough[0].end - rough[0].start, 'longer words get more time')
  assert.deepEqual(transcriptWords([{ text: '', start: 0, end: 1 }, { text: 'x', start: NaN, end: 1 }]), [])
})

test('captions break after clauses and sentences and never leave a weak word at the end of a line when they can help it', () => {
  const words = spoken('We watched people try it, and most of them got stuck at the same place in the timeline. So we started again.')
  const list = captions(words, { maxChars: 32 })
  for (const c of list) assert.ok(c.text.length <= 32, c.text)
  const ends = list.map(c => c.words.at(-1)?.text)
  assert.ok(ends.includes('it,'), 'a caption ends at the comma')
  assert.ok(ends.includes('timeline.'), 'and at the full stop')
  for (const c of list.slice(0, -1)) assert.ok(!['the', 'at', 'of', 'in', 'and'].includes(String(c.words.at(-1)?.text)), `"${c.text}" ends on a weak word`)
  // Captions follow each other without overlapping and cover every word in order.
  assert.deepEqual(list.flatMap(c => c.words.map(w => w.text)), words.map(w => w.word))
  for (let i = 1; i < list.length; i++) assert.ok(list[i].start >= list[i - 1].end - 1e-9)
})

test('two-line captions keep both lines under maxChars and balanced', () => {
  const list = captions(spoken('So today I want to show you how we built the new editor and why it took us almost a year to finish'), { maxChars: 28, maxLines: 2 })
  for (const c of list) {
    assert.ok(c.lines.length <= 2)
    for (const line of c.lines) assert.ok(line.length <= 28, line)
    if (c.lines.length === 2) assert.ok(Math.abs(c.lines[0].length - c.lines[1].length) <= 12, c.text)
    assert.equal(c.text, c.lines.join('\n'))
  }
  assert.throws(() => captions([], { maxLines: 3 }), /maxLines must be 1 or 2/)
})

test('a long pause always starts a new caption, and each caption stays up for minDuration and its hold', () => {
  const words = [...spoken('Hello there', { start: 0 }), ...spoken('friend', { start: 3 })]
  const list = captions(words, { maxGap: 0.6, hold: 0.3, minDuration: 0.8 })
  assert.deepEqual(list.map(c => c.text), ['Hello there', 'friend'])
  assert.ok(Math.abs(list[0].end - (0.65 + 0.3)) < 1e-9)
  assert.ok(Math.abs(list[1].end - 3.8) < 1e-9, 'a short caption is held to minDuration')
  const close = captions([...spoken('one', { start: 0 }), ...spoken('two', { start: 0.9 })], { maxGap: 0.5, minDuration: 2 })
  assert.equal(close[0].end, close[1].start, 'held only until the next one starts')
})

test('given an edit, captions move onto its clock and drop words the cuts took', () => {
  const e = edit({ fps: 10, tracks: [[clip({ media: 'take', in: 0, duration: 1 }), clip({ media: 'take', in: 3, duration: 2 })]] })
  const words = [
    { word: 'kept', start: 0.2, end: 0.5 },
    { word: 'cut', start: 1.5, end: 2 },
    { word: 'mostly', start: 2.9, end: 3.3 },
    { word: 'later', start: 4, end: 4.4 },
  ]
  const list = captions(words, { edit: e, maxGap: 10 })
  const placed = list.flatMap(c => c.words)
  assert.deepEqual(placed.map(w => w.text), ['kept', 'mostly', 'later'])
  assert.ok(Math.abs(placed[1].start - 1) < 1e-9, 'starts with its clip, three quarters of it survived')
  assert.ok(Math.abs(placed[2].start - 2) < 1e-9)
  assert.ok(list.at(-1).end <= e.duration)
})

test('captionAt finds the caption on screen and captionText draws it word by word', () => {
  const list = captions(spoken('Hello there, friend.', { start: 0.5 }), { maxChars: 40 })
  assert.equal(captionAt(list, 0.2), null)
  assert.equal(captionAt(list, 0.6)?.text, 'Hello there, friend.')
  const node = captionText(list, { x: 10, y: 20, font: '20px sans-serif', spoken: '#ffffff', unspoken: '#808080', pop: 0.2 })
  const s = scene({ duration: 2, size: [200, 50], root: node })
  const [item] = s.evaluate(0.95)
  assert.ok(item.type === 'text')
  if (item.type !== 'text') return
  const fills = item.units?.map((u, i) => [u, item.offsets?.[i].fill])
  assert.deepEqual(fills?.filter(([u]) => u === 'Hello' || u === 'friend'), [['Hello', '#ffffff'], ['friend', '#808080']])
  assert.equal(s.evaluate(0.1).length, 0)
  assert.equal(verify(s, { fps: 10 }).ok, true)
})
