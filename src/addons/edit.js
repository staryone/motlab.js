// Edits in the OpenTimelineIO model: tracks of clips and gaps, each clip a range of some media. Ranges are whole frames
// at the edit's rate, so every cut lands on a frame, and every operation returns a new edit.
import { video } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */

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
