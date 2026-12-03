// Edits in the OpenTimelineIO model: tracks of clips and gaps, each clip a range of some media. Ranges are whole frames
// at the edit's rate, so every cut lands on a frame, and every operation returns a new edit.
import { video, text } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/nodes.js').UnitFn} UnitFn */

/** @typedef {{ kind: 'clip', media: string, in: number, duration: number, name?: string }} Clip In and duration in frames. */
/** @typedef {{ kind: 'gap', duration: number }} Gap */
/** @typedef {Clip | Gap} Item */
/** @typedef {{ kind: 'video' | 'audio', items: readonly Item[] }} Track */

/**
 * @typedef {object} Edit
 * @property {number} fps
 * @property {readonly Track[]} tracks
 * @property {Readonly<Record<string, { duration: number }>>} media Source lengths in seconds, for checking ranges.
 * @property {number} frames The longest track, in frames.
 * @property {number} duration The same in seconds.
 * @property {(t: number, track?: number) => Shot | null} at What a track shows at scene time t; null in a gap or
 *   past the end.
 */

/**
 * @typedef {object} Shot
 * @property {number} item Index of the clip in its track.
 * @property {string} media
 * @property {number} source Seconds into the media: the frame to show.
 * @property {number} start When the clip starts on the edit, in seconds.
 * @property {number} local Seconds since the clip started.
 */

/**
 * A clip of media from `in` for `duration`, both in seconds of the source; the edit rounds them to whole frames.
 * @param {{ media: string, in?: number, duration: number, name?: string }} spec
 */
export const clip = ({ media, in: from = 0, duration, name }) => {
  if (typeof media !== 'string') throw new TypeError('clip: media must name the footage, such as a key of assets.videos')
  if (!(duration > 0)) throw new RangeError(`clip: duration must be above 0 seconds, got ${duration}`)
  return Object.freeze({ kind: 'clip', media, in: from, duration, ...(name ? { name } : {}) })
}

/** Empty time on a track, in seconds. @param {number} duration */
export const gap = duration => {
  if (!(duration > 0)) throw new RangeError(`gap: duration must be above 0 seconds, got ${duration}`)
  return Object.freeze({ kind: 'gap', duration })
}

/**
 * Clips back to back from source ranges, such as the cuts an agent picked from a transcript.
 * @param {string} media
 * @param {ReadonlyArray<readonly [number, number]>} ranges [in, out] pairs in source seconds.
 */
export const cuts = (media, ranges) => ranges.map(([from, to], i) => {
  if (!(to > from)) throw new RangeError(`cuts: range ${i} must end after it starts, got ${from} to ${to}`)
  return clip({ media, in: from, duration: to - from })
})

/** @typedef {ReturnType<typeof clip> | ReturnType<typeof gap>} SpecItem Seconds, before the edit rounds to frames. */
/** @typedef {{ kind?: 'video' | 'audio', items: ReadonlyArray<SpecItem> }} TrackSpec */

/**
 * @param {{ fps: number, tracks: ReadonlyArray<ReadonlyArray<SpecItem> | TrackSpec>,
 *   media?: Record<string, { duration: number }> }} spec Each track is a list of clips and gaps, or { kind, items }
 *   for an audio track. With media lengths, ranges past the end of their media are refused.
 * @returns {Edit}
 */
export function edit({ fps, tracks, media = {} }) {
  if (!(fps > 0)) throw new RangeError(`edit: fps must be above 0, got ${fps}`)
  const frame = (/** @type {number} */ seconds) => Math.round(seconds * fps + 1e-9)
  /** @type {Track[]} */
  const built = tracks.map(track => {
    const spec = /** @type {TrackSpec} */ (Array.isArray(track) ? { kind: 'video', items: track } : track)
    return {
      kind: spec.kind ?? 'video',
      items: spec.items.map(item => item.kind === 'clip'
        ? { kind: /** @type {const} */ ('clip'), media: item.media, in: frame(item.in), duration: frame(item.duration), ...(item.name ? { name: item.name } : {}) }
        : { kind: /** @type {const} */ ('gap'), duration: frame(item.duration) }),
    }
  })
  return make(fps, built, media)
}

/**
 * Builds an edit from tracks already in frames, checking every range.
 * @param {number} fps @param {Track[]} tracks @param {Record<string, { duration: number }>} media
 * @returns {Edit}
 */
function make(fps, tracks, media) {
  tracks.forEach((track, ti) => track.items.forEach((item, ii) => {
    const where = `edit: track ${ti} item ${ii}`
    if (!(Number.isInteger(item.duration) && item.duration >= 1)) throw new RangeError(`${where} must last at least one frame`)
    if (item.kind !== 'clip') return
    if (item.in < 0) throw new RangeError(`${where} would start before its media does`)
    const length = media[item.media]?.duration
    if (length !== undefined && item.in + item.duration > Math.round(length * fps + 1e-9)) {
      throw new RangeError(`${where} would run past the end of "${item.media}" (${length} s)`)
    }
  }))
  const starts = tracks.map(track => {
    const out = new Int32Array(track.items.length + 1)
    track.items.forEach((item, i) => (out[i + 1] = out[i] + item.duration))
    return out
  })
  const frames = Math.max(0, ...starts.map(s => s[s.length - 1]))
  const frozen = Object.freeze(tracks.map(t => Object.freeze({ kind: t.kind, items: Object.freeze(t.items.map(i => Object.freeze({ ...i }))) })))
  return Object.freeze({
    fps,
    tracks: frozen,
    media: Object.freeze({ ...media }),
    frames,
    duration: frames / fps,
    at(t, track = 0) {
      const list = frozen[track]
      if (!list) throw new RangeError(`edit: no track ${track}`)
      const f = Math.floor(t * fps + 1e-6)
      const s = starts[track]
      if (f < 0 || f >= s[s.length - 1]) return null
      let lo = 0
      let hi = list.items.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (s[mid] <= f) lo = mid
        else hi = mid - 1
      }
      const item = list.items[lo]
      if (item.kind !== 'clip') return null
      return { item: lo, media: item.media, source: (item.in + f - s[lo]) / fps, start: s[lo] / fps, local: t - s[lo] / fps }
    },
  })
}

/**
 * A copy of an edit with one track's items replaced.
 * @param {Edit} e @param {number} track @param {(items: Item[]) => Item[]} change
 */
function withItems(e, track, change) {
  if (!e.tracks[track]) throw new RangeError(`edit: no track ${track}`)
  const tracks = e.tracks.map((t, i) => (i === track ? { kind: t.kind, items: change(t.items.map(item => ({ ...item }))) } : { kind: t.kind, items: [...t.items] }))
  return make(e.fps, tracks, { ...e.media })
}

/** @param {Item[]} items @param {number} index @param {string} name */
function itemAt(items, index, name) {
  const item = items[index]
  if (!item) throw new RangeError(`${name}: no item ${index} on that track`)
  return item
}

/**
 * Cuts the clip under scene time `at` into two, as a blade does.
 * @param {Edit} e @param {{ at: number, track?: number }} options
 */
export function split(e, { at, track = 0 }) {
  return withItems(e, track, items => {
    let start = 0
    const f = Math.round(at * e.fps + 1e-9)
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (f > start && f < start + item.duration) {
        const head = f - start
        const tail = { ...item, duration: item.duration - head }
        if (tail.kind === 'clip') tail.in += head
        return [...items.slice(0, i), { ...item, duration: head }, tail, ...items.slice(i + 1)]
      }
      start += item.duration
    }
    throw new RangeError(`split: ${at} s is not inside an item; it is on a cut or past the end`)
  })
}

/**
 * Ripple trim: moves one edge of an item by `by` frames and shifts everything after it, so the track gets longer or
 * shorter. A positive `by` on the in edge trims the start away; on the out edge it extends the end.
 * @param {Edit} e @param {{ item: number, edge: 'in' | 'out', by: number, track?: number }} options
 */
export function ripple(e, { item, edge, by, track = 0 }) {
  return withItems(e, track, items => {
    const target = itemAt(items, item, 'ripple')
    if (edge === 'in') {
      target.duration -= by
      if (target.kind === 'clip') target.in += by
    } else if (edge === 'out') target.duration += by
    else throw new RangeError(`ripple: edge must be 'in' or 'out', got ${edge}`)
    return items
  })
}

/**
 * Roll: moves the cut between item and the next by `by` frames. One gets longer and the other shorter, so the track
 * keeps its length.
 * @param {Edit} e @param {{ item: number, by: number, track?: number }} options
 */
export function roll(e, { item, by, track = 0 }) {
  return withItems(e, track, items => {
    const left = itemAt(items, item, 'roll')
    const right = itemAt(items, item + 1, 'roll')
    left.duration += by
    right.duration -= by
    if (right.kind === 'clip') right.in += by
    return items
  })
}

/**
 * Slip: shows a different part of the media in the same place and for the same length.
 * @param {Edit} e @param {{ item: number, by: number, track?: number }} options
 */
export function slip(e, { item, by, track = 0 }) {
  return withItems(e, track, items => {
    const target = itemAt(items, item, 'slip')
    if (target.kind !== 'clip') throw new TypeError('slip: only clips can slip')
    target.in += by
    return items
  })
}

/**
 * Slide: moves a clip along the track by `by` frames, keeping its content. The item before gets longer and the one
 * after shorter (or the other way), so the track keeps its length.
 * @param {Edit} e @param {{ item: number, by: number, track?: number }} options
 */
export function slide(e, { item, by, track = 0 }) {
  return withItems(e, track, items => {
    const before = itemAt(items, item - 1, 'slide')
    itemAt(items, item, 'slide')
    const after = itemAt(items, item + 1, 'slide')
    before.duration += by
    after.duration -= by
    if (after.kind === 'clip') after.in += by
    return items
  })
}

/**
 * A video node that shows a track of the edit: the right media at the right frame, and nothing in gaps.
 * @param {Edit} e
 * @param {import('../core/nodes.js').CommonProps & { track?: number, w?: number, h?: number }} [props]
 * @returns {Node}
 */
export function footage(e, { track = 0, ...props } = {}) {
  const first = e.tracks[track]?.items.find(i => i.kind === 'clip')
  if (!first || first.kind !== 'clip') throw new RangeError(`footage: track ${track} has no clips`)
  return video({
    ...props,
    src: t => e.at(t, track)?.media ?? first.media,
    time: t => e.at(t, track)?.source ?? 0,
    visible: t => e.at(t, track) !== null,
  })
}

/** @param {number} value @param {number} rate */
const rational = (value, rate) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value })

/**
 * The edit as OpenTimelineIO JSON (Timeline.1), for editors and tools that read .otio files.
 * @param {Edit} e
 * @param {{ name?: string, urls?: Record<string, string> }} [options] urls maps media names to file paths or URLs.
 */
export function toOTIO(e, { name = 'motlab.js edit', urls = {} } = {}) {
  const common = { metadata: {}, effects: [], markers: [], enabled: true }
  const range = (/** @type {number} */ start, /** @type {number} */ duration) => ({
    OTIO_SCHEMA: 'TimeRange.1', start_time: rational(start, e.fps), duration: rational(duration, e.fps),
  })
  return {
    OTIO_SCHEMA: 'Timeline.1',
    metadata: {},
    name,
    global_start_time: null,
    tracks: {
      OTIO_SCHEMA: 'Stack.1', name: 'tracks', source_range: null, ...common,
      children: e.tracks.map((track, i) => ({
        OTIO_SCHEMA: 'Track.1', name: `${track.kind === 'audio' ? 'A' : 'V'}${i + 1}`, kind: track.kind === 'audio' ? 'Audio' : 'Video',
        source_range: null, ...common,
        children: track.items.map(item => (item.kind === 'gap'
          ? { OTIO_SCHEMA: 'Gap.1', name: '', source_range: range(0, item.duration), ...common }
          : {
              OTIO_SCHEMA: 'Clip.2', name: item.name ?? item.media, source_range: range(item.in, item.duration), ...common,
              media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', name: item.media, metadata: {}, available_range: null, available_image_bounds: null, target_url: urls[item.media] ?? item.media } },
              active_media_reference_key: 'DEFAULT_MEDIA',
            })),
      })),
    },
  }
}

/**
 * Reads OpenTimelineIO JSON: tracks of clips and gaps, at the edit's own rate.
 * @param {any} json A parsed .otio file.
 * @param {{ fps?: number, media?: (reference: { name: string, url: string }) => string }} [options] fps defaults to
 *   the first clip's rate; media names each clip's media, by default the reference's name or else its URL.
 * @returns {Edit}
 */
export function fromOTIO(json, { fps, media = ref => ref.name || ref.url } = {}) {
  if (json?.OTIO_SCHEMA?.split('.')[0] !== 'Timeline') throw new TypeError('fromOTIO: expected a Timeline')
  const trackList = (json.tracks?.children ?? []).filter((/** @type {any} */ c) => String(c.OTIO_SCHEMA).startsWith('Track'))
  const firstRange = trackList.flatMap((/** @type {any} */ t) => t.children).find((/** @type {any} */ c) => c.source_range)?.source_range
  const rate = fps ?? firstRange?.duration?.rate ?? 24
  const seconds = (/** @type {any} */ time) => time.value / time.rate
  return edit({
    fps: rate,
    tracks: trackList.map((/** @type {any} */ track) => ({
      kind: track.kind === 'Audio' ? 'audio' : 'video',
      items: track.children.flatMap((/** @type {any} */ child) => {
        const type = String(child.OTIO_SCHEMA).split('.')[0]
        if (type === 'Gap') return [gap(seconds(child.source_range.duration))]
        if (type !== 'Clip') return []
        const ref = child.media_references?.[child.active_media_reference_key ?? 'DEFAULT_MEDIA'] ?? child.media_reference ?? {}
        return [clip({
          media: media({ name: ref.name ?? '', url: ref.target_url ?? '' }),
          in: seconds(child.source_range.start_time),
          duration: seconds(child.source_range.duration),
          ...(child.name ? { name: child.name } : {}),
        })]
      }),
    })),
  })
}

/** @typedef {{ text: string, start: number, end: number }} Word Times in seconds. */
/**
 * One caption on screen: up to maxLines lines, from the start of its first word to a little after its last.
 * @typedef {{ text: string, lines: string[], start: number, end: number, words: Word[] }} Caption
 */

// Words a line should not end on, as subtitle guidelines ask: articles, short prepositions and conjunctions in
// English and Indonesian.
const WEAK = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'and', 'or', 'but', 'nor', 'so', 'if',
  'as', 'than', 'that', 'my', 'your', 'our', 'their', 'his', 'her', 'its', 'this', 'these', 'those', 'is', 'are', 'was',
  'who', 'which', 'whose', 'it', 'i', 'we', 'they', 'he', 'she',
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'dengan', 'atau', 'tapi', 'tetapi', 'karena', 'pada', 'oleh', 'akan', 'si',
  'para', 'sang', 'kalau', 'jika', 'agar', 'supaya', 'bahwa', 'ini', 'itu', 'saat', 'ketika',
])
// Object pronouns belong with the verb before them, so a line should not start on one.
const OBJECT = new Set(['us', 'me', 'him', 'them'])
const SENTENCE_END = /[.?!\u2026]["')\]\u00bb\u201d]*$/
const CLAUSE_END = /[,;:\u2013\u2014]["')\]\u00bb\u201d]*$/

/**
 * The words of a transcript in order: Whisper's JSON with word times, Whisper segments without them (their time is
 * shared among their words by length), or a list of { word or text, start, end }.
 * @param {any} transcript
 * @returns {Word[]}
 */
export function transcriptWords(transcript) {
  /** @type {any[]} */
  let list
  if (Array.isArray(transcript)) list = transcript
  else if (Array.isArray(transcript?.segments)) {
    list = transcript.segments.flatMap((/** @type {any} */ seg) => {
      if (Array.isArray(seg.words) && seg.words.length > 0) return seg.words
      const parts = String(seg.text ?? '').trim().split(/\s+/).filter(Boolean)
      const total = parts.reduce((sum, w) => sum + w.length + 1, 0)
      let at = Number(seg.start)
      const span = Number(seg.end) - Number(seg.start)
      return parts.map(w => {
        const start = at
        at += (span * (w.length + 1)) / total
        return { word: w, start, end: at }
      })
    })
  } else list = transcript?.words ?? []
  return list
    .map(w => ({ text: String(w.word ?? w.text ?? '').trim(), start: Number(w.start), end: Number(w.end) }))
    .filter(w => w.text !== '' && Number.isFinite(w.start) && Number.isFinite(w.end))
    .sort((a, b) => a.start - b.start)
}

/**
 * Moves words from source time onto an edit's clock: each word goes where most of it survives the cuts, starting no
 * earlier than its clip, and a word that lost more than half of itself is left out.
 * @param {Word[]} words @param {Edit} e @param {number} track @param {string | undefined} media
 * @returns {Word[]}
 */
function onEdit(words, e, track, media) {
  const list = e.tracks[track]
  if (!list) throw new RangeError(`captions: the edit has no track ${track}`)
  /** @type {{ from: number, to: number, at: number }[]} */
  const clips = []
  let f = 0
  for (const item of list.items) {
    if (item.kind === 'clip' && (media === undefined || item.media === media)) {
      clips.push({ from: item.in / e.fps, to: (item.in + item.duration) / e.fps, at: f / e.fps })
    }
    f += item.duration
  }
  /** @type {Word[]} */
  const out = []
  for (const w of words) {
    let best = null
    let kept = 0
    for (const c of clips) {
      const overlap = Math.min(w.end, c.to) - Math.max(w.start, c.from)
      if (overlap > kept) {
        kept = overlap
        best = c
      }
    }
    const length = Math.max(w.end - w.start, 1e-6)
    if (!best || kept < length / 2) continue
    const start = best.at + Math.max(w.start, best.from) - best.from
    out.push({ text: w.text, start, end: Math.max(start, best.at + Math.min(w.end, best.to) - best.from) })
  }
  return out.sort((a, b) => a.start - b.start)
}

/** @param {string} word */
const bare = word => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')

/**
 * The cost of ending a line or caption after `word`, with `next` starting the next one: good after a sentence or
 * clause, bad after a weak word or before an object pronoun.
 * @param {string} word @param {string} [next]
 */
function breakCost(word, next) {
  if (SENTENCE_END.test(word)) return -40
  if (CLAUSE_END.test(word)) return -15
  return (WEAK.has(bare(word)) ? 35 : 0) + (next !== undefined && OBJECT.has(bare(next)) ? 15 : 0)
}

/**
 * The best way to set words as up to `maxLines` lines of at most `maxChars`: two lines balanced, the lower one at least
 * as long, the break where breakCost likes it. Null when the words do not fit.
 * @param {Word[]} words @param {number} maxChars @param {number} maxLines
 * @returns {{ lines: string[], cost: number } | null}
 */
function setLines(words, maxChars, maxLines) {
  const all = words.map(w => w.text).join(' ')
  // A word longer than a line still gets a caption of its own.
  if (all.length <= maxChars || words.length === 1) return { lines: [all], cost: 0 }
  if (maxLines < 2) return null
  let best = null
  for (let k = 1; k < words.length; k++) {
    const top = words.slice(0, k).map(w => w.text).join(' ')
    const bottom = words.slice(k).map(w => w.text).join(' ')
    if (top.length > maxChars || bottom.length > maxChars) continue
    const cost = ((top.length - bottom.length) / maxChars) ** 2 * 20 + (top.length > bottom.length ? 4 : 0) + breakCost(words[k - 1].text, words[k].text) / 2
    if (!best || cost < best.cost) best = { lines: [top, bottom], cost }
  }
  return best
}

/**
 * Captions from a transcript, set the way subtitle guidelines ask rather than by filling each line: the words are
 * split into captions and lines all at once, so lines end after a sentence or a clause when they can and never on a
 * weak word such as "the" or "yang" when they need not; two lines stay balanced; a pause longer than maxGap always
 * starts a new caption. Given an edit, words move onto its clock, so captions follow a cut talking head.
 * @param {any} transcript Whisper's JSON, or a list of { word or text, start, end } in seconds of the recording.
 * @param {{ edit?: Edit, track?: number, media?: string, shift?: number, maxChars?: number, maxLines?: number,
 *   maxGap?: number, hold?: number, minDuration?: number }} [options] shift moves every word (some transcripts run
 *   early). Defaults: 32 characters a line, 1 line, 0.6 s gap, 0.3 s hold after the last word, 0.8 s on screen at least.
 * @returns {Caption[]} In time order, never overlapping.
 */
export function captions(transcript, { edit: e, track = 0, media, shift = 0, maxChars = 32, maxLines = 1, maxGap = 0.6, hold = 0.3, minDuration = 0.8 } = {}) {
  if (!(maxChars >= 4)) throw new RangeError(`captions: maxChars must be 4 or more, got ${maxChars}`)
  if (!(maxLines === 1 || maxLines === 2)) throw new RangeError(`captions: maxLines must be 1 or 2, got ${maxLines}`)
  let words = transcriptWords(transcript).map(w => ({ text: w.text, start: w.start + shift, end: w.end + shift }))
  if (e) words = onEdit(words, e, track, media)
  /** @type {Caption[]} */
  const out = []
  // Runs of words with no long pause inside; each run is set on its own.
  let begin = 0
  for (let i = 1; i <= words.length; i++) {
    if (i < words.length && words[i].start - words[i - 1].end <= maxGap) continue
    out.push(...setRun(words.slice(begin, i), maxChars, maxLines, minDuration))
    begin = i
  }
  const end = e ? e.duration : Infinity
  out.forEach((c, i) => {
    const next = out[i + 1]?.start ?? end
    c.end = Math.min(Math.max(c.end + hold, c.start + minDuration), next, end)
  })
  return out
}

/**
 * Splits a run of words into captions at the least total cost: each caption costs a little, a short or loose one
 * more, and its last word's breakCost counts. Dynamic programming over where each caption ends.
 * @param {Word[]} words @param {number} maxChars @param {number} maxLines @param {number} minDuration
 * @returns {Caption[]}
 */
function setRun(words, maxChars, maxLines, minDuration) {
  const n = words.length
  if (n === 0) return []
  const best = new Float64Array(n + 1).fill(Infinity)
  const from = new Int32Array(n + 1)
  /** @type {(string[] | null)[]} */
  const linesOf = new Array(n + 1).fill(null)
  best[0] = 0
  const capacity = maxChars * maxLines
  for (let j = 1; j <= n; j++) {
    for (let i = j - 1; i >= 0; i--) {
      const set = setLines(words.slice(i, j), maxChars, maxLines)
      if (!set) {
        if (j - i > 1) break
        continue
      }
      const length = set.lines.join(' ').length
      const duration = words[j - 1].end - words[i].start
      const loose = ((capacity - length) / capacity) ** 2 * 12
      const short = duration < minDuration ? (minDuration - duration) * 30 : 0
      const last = j === n ? Math.min(0, breakCost(words[j - 1].text)) : breakCost(words[j - 1].text, words[j].text)
      const cost = best[i] + 20 + loose + short + set.cost + last
      if (cost < best[j]) {
        best[j] = cost
        from[j] = i
        linesOf[j] = set.lines
      }
    }
  }
  /** @type {Caption[]} */
  const out = []
  for (let j = n; j > 0; j = from[j]) {
    const i = from[j]
    const lines = /** @type {string[]} */ (linesOf[j])
    out.unshift({ text: lines.join('\n'), lines, start: words[i].start, end: words[j - 1].end, words: words.slice(i, j) })
  }
  return out
}

/**
 * The caption showing at t, or null.
 * @param {ReadonlyArray<Caption>} list @param {number} t
 */
export function captionAt(list, t) {
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].end <= t) lo = mid + 1
    else if (list[mid].start > t) hi = mid - 1
    else return list[mid]
  }
  return null
}

/** Where each unit of a caption's text starts, by character. @type {WeakMap<readonly string[], Int32Array>} */
const offsets = new WeakMap()

/**
 * Captions as one text node: the caption showing at t, split into words so each word can change as it is spoken.
 * `spoken` and `unspoken` colour the words said and not yet said (karaoke style); `pop` makes each word rise into place
 * over that many seconds as it is said.
 * @param {ReadonlyArray<Caption>} list
 * @param {Omit<import('../core/nodes.js').TextProps, 'text' | 'split' | 'perUnit'> & { spoken?: string, unspoken?: string,
 *   pop?: number }} props The text node's props, without text, split or perUnit, which this sets.
 * @returns {Node}
 */
export function captionText(list, { spoken, unspoken, pop = 0, ...props }) {
  /** @type {UnitFn} */
  const perUnit = (i, n, t, unit, units) => {
    const caption = captionAt(list, t)
    if (!caption || /^\s+$/.test(unit)) return null
    let starts = offsets.get(units)
    if (!starts) {
      starts = new Int32Array(units.length)
      let at = 0
      units.forEach((u, k) => {
        /** @type {Int32Array} */ (starts)[k] = at
        at += u.length
      })
      offsets.set(units, starts)
    }
    // The word this unit belongs to: count the words whose text starts before the unit, lines joined as text is.
    let chars = 0
    let word = caption.words[0]
    for (const w of caption.words) {
      if (chars > starts[i]) break
      word = w
      chars += w.text.length + 1
    }
    const age = t - word.start
    /** @type {import('../core/nodes.js').UnitStyle} */
    const style = {}
    if (spoken !== undefined || unspoken !== undefined) {
      const fill = age >= 0 ? spoken : unspoken
      if (fill !== undefined) style.fill = fill
    }
    if (pop > 0 && age < pop) {
      const k = age < 0 ? 0 : age / pop
      style.y = (1 - k) * (1 - k) * 12
      style.opacity = k
    }
    return style
  }
  return text({
    ...props,
    text: t => captionAt(list, t)?.text ?? '',
    visible: t => captionAt(list, t) !== null,
    split: 'word',
    perUnit,
  })
}
