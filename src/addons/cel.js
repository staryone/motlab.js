// Cel animation as studios time it: exposure sheets, drawing swaps in slots, indexed palettes and Aseprite sprites.
// Onion skin and light table are ordinary nodes, so they render and verify like the rest of the scene.
import { at } from '../core/math.js'
import { step } from '../core/combinators.js'
import { group, image, rect, isNode } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/nodes.js').Gradient} Gradient */
/** @typedef {import('../core/nodes.js').CommonProps & import('../core/nodes.js').LayerProps} GroupProps */

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

// Matches the nudge in step(), so a frame time such as 10 / 30 lands on the frame it names.
const FRAME_EPSILON = 1e-9
const HOLD = new Set(['.', '|'])
const BLANK = new Set(['-', 'x', '×'])
const CELL = /^([^:]+)(?::(\d+))?$/

/**
 * One column's cells, one token per frame: a drawing name, '.' or '|' to hold the drawing before, '-', 'x' or '×' for
 * an empty cel. 'name:3' (or '.:3', '-:3') stands for that token on 3 frames.
 * @param {string} name
 * @param {string | ReadonlyArray<string | number | null>} column
 * @returns {(string | null)[]}
 */
function parseColumn(name, column) {
  const tokens = typeof column === 'string'
    ? column.trim().split(/\s+/).filter(Boolean)
    : Array.isArray(column) ? column.map(c => (c === null ? '-' : String(c))) : null
  if (tokens === null) throw new TypeError(`xsheet: column "${name}" must be a string of cells or an array`)
  /** @type {(string | null)[]} */
  const cells = []
  for (const token of tokens) {
    const match = CELL.exec(token)
    if (!match) throw new SyntaxError(`xsheet: column "${name}" has a bad cell "${token}"`)
    const count = match[2] === undefined ? 1 : Number(match[2])
    if (!(count >= 1)) throw new RangeError(`xsheet: column "${name}": "${token}" must last at least 1 frame`)
    const cell = match[1]
    let value
    if (HOLD.has(cell)) {
      if (cells.length === 0) throw new SyntaxError(`xsheet: column "${name}" starts with "${cell}", but there is no drawing yet to hold`)
      value = cells[cells.length - 1]
    } else value = BLANK.has(cell) ? null : cell
    for (let k = 0; k < count; k++) cells.push(value)
  }
  if (cells.length === 0) throw new RangeError(`xsheet: column "${name}" has no cells`)
  return cells
}

/**
 * @typedef {object} Xsheet
 * @property {number} rate Frames per second the cells are written at.
 * @property {number} frames Length of the longest column.
 * @property {number} duration frames / rate, in seconds.
 * @property {readonly string[]} columns
 * @property {(column: string, t: number) => string | null} cell The drawing a column shows at t, or null for an
 *   empty cel.
 * @property {(column: string) => (t: number) => string | null} column The same as a Value, for slot's `show`.
 * @property {(column: string) => number[]} keys Times where a column changes drawing, for exposure-aware onion skin.
 */

/**
 * An exposure sheet. Each column is one cel layer, written frame by frame at `rate` fps whatever fps the scene renders
 * at, so '1 . 2 . 3 .' is a column on twos.
 * @param {{ rate?: number, end?: 'hold' | 'loop' | 'blank',
 *   columns: Record<string, string | ReadonlyArray<string | number | null>> }} options
 *   After its last cell each column holds it (end 'hold', the default), starts over ('loop', so a 16 frame walk cycle
 *   repeats beside a longer blink column), or shows nothing ('blank'). Before frame 0 the first cell shows, except
 *   when looping.
 * @returns {Xsheet}
 */
export function xsheet({ rate = 24, end = 'hold', columns }) {
  if (!(rate > 0) || rate === Infinity) throw new RangeError(`xsheet: rate must be a positive number of frames per second, got ${rate}`)
  if (end !== 'hold' && end !== 'loop' && end !== 'blank') throw new RangeError(`xsheet: end must be 'hold', 'loop' or 'blank', got ${end}`)
  if (columns === null || typeof columns !== 'object') throw new TypeError('xsheet: columns must be an object of column name to cells')
  /** @type {Map<string, (string | null)[]>} */
  const sheet = new Map()
  for (const [name, column] of Object.entries(columns)) sheet.set(name, parseColumn(name, column))
  if (sheet.size === 0) throw new RangeError('xsheet: give at least one column')
  const frames = Math.max(...[...sheet.values()].map(cells => cells.length))

  /** @param {string} column */
  const cellsOf = column => {
    const cells = sheet.get(column)
    if (!cells) throw new RangeError(`xsheet: no column "${column}". The sheet has ${[...sheet.keys()].join(', ')}`)
    return cells
  }

  /** @param {string} column @param {number} t */
  const cell = (column, t) => {
    const cells = cellsOf(column)
    const length = cells.length
    let frame = Math.floor(t * rate + FRAME_EPSILON)
    if (end === 'loop') frame -= Math.floor(frame / length) * length
    else if (frame < 0) frame = 0
    else if (frame >= length) {
      if (end === 'blank') return null
      frame = length - 1
    }
    return cells[frame]
  }

  /** @type {Map<string, (t: number) => string | null>} */
  const values = new Map()
  return Object.freeze({
    rate,
    frames,
    duration: frames / rate,
    columns: Object.freeze([...sheet.keys()]),
    cell,
    /** @param {string} column */
    column(column) {
      cellsOf(column)
      let value = values.get(column)
      if (!value) values.set(column, (value = t => cell(column, t)))
      return value
    },
    /** @param {string} column */
    keys(column) {
      const cells = cellsOf(column)
      /** @type {number[]} */
      const times = []
      for (let i = 0; i < cells.length; i++) if (i === 0 || cells[i] !== cells[i - 1]) times.push(i / rate)
      return times
    },
  })
}

/**
 * A time remap for a group's `time` that holds each moment for n frames at `rate` fps: group({ time: on(2) }) animates
 * its children on twos, while the group's own x, y and the rest still move on ones.
 * @param {number} n
 * @param {{ rate?: number }} [options] rate defaults to 24.
 */
export const on = (n, { rate = 24 } = {}) => step(t => t, { rate, on: n })

/**
 * @param {unknown} drawings
 * @param {string} where
 * @returns {Record<string, Node>}
 */
function checkDrawings(drawings, where) {
  if (drawings === null || typeof drawings !== 'object') throw new TypeError(`${where} must be an object of drawing name to node`)
  for (const [name, node] of Object.entries(drawings)) {
    if (!isNode(node)) throw new TypeError(`${where}: drawing "${name}" is not a node`)
  }
  return /** @type {Record<string, Node>} */ (drawings)
}

/**
 * One place in a character that shows one drawing at a time, like a column in Harmony or a slot in Spine. Its
 * transform stays put while the drawing swaps, so whatever moves the slot moves every drawing in it.
 * @param {GroupProps & {
 *   show: Value<string | number | null | undefined>,
 *   drawings: Record<string, Node>,
 *   skins?: Record<string, Record<string, Node>>,
 *   skin?: Value<string>,
 * }} props `show` names the drawing (null shows nothing), for example an xsheet column. A skin replaces some drawings
 *   by name, for costumes or variants; drawings it lacks come from `drawings`.
 * @returns {Node}
 */
export function slot({ show, drawings, skins = {}, skin, ...props }) {
  checkDrawings(drawings, 'slot: drawings')
  if (skins === null || typeof skins !== 'object') throw new TypeError('slot: skins must be an object of skin name to drawings')
  for (const [name, set] of Object.entries(skins)) checkDrawings(set, `slot: skin "${name}"`)
  if (skin !== undefined && typeof skin !== 'function' && !(skin in skins)) {
    throw new RangeError(`slot: no skin "${skin}". It has ${Object.keys(skins).join(', ') || 'none'}`)
  }
  /** @type {Map<Node, readonly Node[]>} */
  const single = new Map()
  /** @type {readonly Node[]} */
  const none = Object.freeze([])
  return group(props, t => {
    const name = at(show, t)
    if (name === null || name === undefined) return none
    const key = String(name)
    const skinName = skin === undefined ? undefined : at(skin, t)
    if (skinName !== undefined && !(skinName in skins)) {
      throw new RangeError(`slot: no skin "${skinName}". It has ${Object.keys(skins).join(', ') || 'none'}`)
    }
    const node = (skinName === undefined ? undefined : skins[skinName][key]) ?? drawings[key]
    if (!node) throw new RangeError(`slot: no drawing "${key}". It has ${Object.keys(drawings).join(', ')}`)
    let list = single.get(node)
    if (!list) single.set(node, (list = Object.freeze([node])))
    return list
  })
}

/**
 * An indexed palette: shapes name a style instead of a colour, and the palette in use decides the colour, so a day
 * and a night version of a shot differ only in `use`. Every set must name the same styles.
 * @template {string} S
 * @param {Record<string, Record<S, string | Gradient>>} sets
 * @param {{ use: Value<string> }} options Which set to read; a function switches sets over time, as a hit flash does.
 * @returns {((style: S) => Value<string | Gradient>) & { styles: readonly S[], sets: readonly string[] }}
 */
export function palette(sets, { use }) {
  if (sets === null || typeof sets !== 'object') throw new TypeError('palette: sets must be an object of set name to styles')
  const names = Object.keys(sets)
  if (names.length === 0) throw new RangeError('palette: give at least one set')
  const styles = /** @type {S[]} */ (Object.keys(sets[names[0]]))
  for (const name of names) {
    const own = Object.keys(sets[name])
    const missing = styles.filter(s => !own.includes(s))
    const extra = own.filter(s => !(/** @type {string[]} */ (styles)).includes(s))
    if (missing.length || extra.length) {
      throw new RangeError(
        `palette: set "${name}" must name the same styles as "${names[0]}"` +
          (missing.length ? `; it lacks ${missing.join(', ')}` : '') + (extra.length ? `; it adds ${extra.join(', ')}` : ''),
      )
    }
  }
  /** @param {string} name */
  const setOf = name => {
    const set = sets[name]
    if (!set) throw new RangeError(`palette: no set "${name}". It has ${names.join(', ')}`)
    return set
  }
  if (typeof use !== 'function') setOf(use)

  /** @param {S} style */
  const colour = style => {
    if (!styles.includes(style)) throw new RangeError(`palette: no style "${style}". It has ${styles.join(', ')}`)
    if (typeof use !== 'function') return setOf(use)[style]
    return /** @param {number} t */ t => setOf(use(t))[style]
  }
  return Object.assign(colour, { styles: Object.freeze(styles), sets: Object.freeze(names) })
}

/**
 * One frame of a sprite sheet: where it sits in the image (x, y, w, h), where that trimmed box sits in the full frame
 * (ox, oy), the full frame's size (sw, sh) and how long it shows in milliseconds.
 * @typedef {{ x: number, y: number, w: number, h: number, ox: number, oy: number, sw: number, sh: number, ms: number,
 *   crop: readonly [number, number, number, number] }} SheetFrame
 */

/**
 * @typedef {object} Sheet
 * @property {readonly SheetFrame[]} frames
 * @property {readonly string[]} tags
 * @property {readonly [number, number]} size The full frame's width and height.
 * @property {number} duration Seconds to play every frame once.
 * @property {boolean} smooth Whether sprites from this sheet smooth when scaled; Aseprite sheets are pixel art, so not.
 * @property {(t: number, tag?: string) => number} frameAt The frame shown t seconds into a tag, or into all frames
 *   looping.
 */

/**
 * @typedef {object} Playback
 * @property {Int32Array} list Frame indices in play order.
 * @property {Float64Array} ends When each entry stops showing, in ms from the start.
 * @property {boolean} loop
 */

/**
 * The frames a tag plays, by Aseprite's rules: pingpong shows each end once a round, and `repeat` (a count of passes,
 * a pingpong pass being one way) plays that many then holds the last frame. Without `repeat` the tag loops.
 * @param {{ from: number, to: number, direction?: string, repeat?: string | number }} tag
 * @param {readonly SheetFrame[]} frames
 * @returns {Playback}
 */
function playback({ from, to, direction = 'forward', repeat }, frames) {
  if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from && to < frames.length)) {
    throw new RangeError(`sprite: a tag runs from frame ${from} to ${to}, outside the ${frames.length} frames`)
  }
  const up = []
  const down = []
  for (let i = from; i <= to; i++) up.push(i)
  for (let i = to; i >= from; i--) down.push(i)
  const passes = Number(repeat) > 0 ? Number(repeat) : 0
  /** @type {number[]} */
  let list
  if (direction === 'forward' || direction === 'reverse') {
    const one = direction === 'forward' ? up : down
    list = passes ? Array.from({ length: passes }, () => one).flat() : one
  } else if (direction === 'pingpong' || direction === 'pingpong_reverse') {
    const [a, b] = direction === 'pingpong' ? [up, down] : [down, up]
    if (!passes) list = up.length < 2 ? a : [...a, ...b.slice(1, -1)]
    else {
      list = [...a]
      for (let p = 1; p < passes; p++) list.push(...(p % 2 ? b : a).slice(1))
    }
  } else throw new RangeError(`sprite: unknown tag direction "${direction}"`)
  const ends = new Float64Array(list.length)
  let total = 0
  list.forEach((f, i) => (ends[i] = total += frames[f].ms))
  return { list: Int32Array.from(list), ends, loop: passes === 0 }
}

/** @param {Playback} play @param {number} t */
function frameIn({ list, ends, loop }, t) {
  const total = ends[ends.length - 1]
  let ms = t * 1000 + 1e-6
  if (loop) ms -= Math.floor(ms / total) * total
  else if (ms >= total) return list[list.length - 1]
  else if (ms < 0) ms = 0
  let lo = 0
  let hi = ends.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ends[mid] > ms) hi = mid
    else lo = mid + 1
  }
  return list[lo]
}

/**
 * @param {SheetFrame[]} frames
 * @param {Record<string, { from: number, to: number, direction?: string, repeat?: string | number }>} tags
 * @param {boolean} smooth
 * @returns {Sheet}
 */
function makeSheet(frames, tags, smooth) {
  for (const f of frames) {
    if (!(f.ms > 0)) throw new RangeError(`sprite: every frame must show for more than 0 ms, got ${f.ms}`)
    f.crop = Object.freeze(/** @type {[number, number, number, number]} */ ([f.x, f.y, f.w, f.h]))
    Object.freeze(f)
  }
  const all = playback({ from: 0, to: frames.length - 1 }, frames)
  /** @type {Map<string, Playback>} */
  const plays = new Map(Object.entries(tags).map(([name, tag]) => [name, playback(tag, frames)]))
  return Object.freeze({
    frames: Object.freeze(frames),
    tags: Object.freeze([...plays.keys()]),
    size: Object.freeze(/** @type {[number, number]} */ ([frames[0].sw, frames[0].sh])),
    duration: frames.reduce((sum, f) => sum + f.ms, 0) / 1000,
    smooth,
    /** @param {number} t @param {string} [tag] */
    frameAt(t, tag) {
      if (tag === undefined) return frameIn(all, t)
      const play = plays.get(tag)
      if (!play) throw new RangeError(`sprite: no tag "${tag}". The sheet has ${[...plays.keys()].join(', ') || 'no tags'}`)
      return frameIn(play, t)
    },
  })
}

/**
 * Reads Aseprite's sprite sheet JSON (File > Export Sprite Sheet, with JSON data, as a hash or an array), with its
 * frame durations, trimmed frames and tags. The image itself goes in the scene's assets.images.
 * @param {any} json The parsed JSON.
 * @returns {Sheet}
 */
export function aseprite(json) {
  const list = Array.isArray(json?.frames) ? json.frames : Object.values(json?.frames ?? {})
  if (list.length === 0) throw new RangeError('aseprite: the JSON has no frames; export the sheet from Aseprite with JSON data')
  /** @type {SheetFrame[]} */
  const frames = list.map((/** @type {any} */ f, /** @type {number} */ i) => {
    if (!f?.frame) throw new TypeError(`aseprite: frame ${i} has no "frame" box`)
    const { x, y, w, h } = f.frame
    return /** @type {SheetFrame} */ ({
      x, y, w, h,
      ox: f.spriteSourceSize?.x ?? 0,
      oy: f.spriteSourceSize?.y ?? 0,
      sw: f.sourceSize?.w ?? w,
      sh: f.sourceSize?.h ?? h,
      ms: f.duration ?? 100,
    })
  })
  /** @type {Record<string, any>} */
  const tags = {}
  for (const tag of json.meta?.frameTags ?? []) tags[tag.name] = tag
  return makeSheet(frames, tags, false)
}

/**
 * A sheet of equal frames in rows, left to right and top to bottom.
 * @param {{ count: number, columns?: number, size: [number, number], fps?: number,
 *   tags?: Record<string, { from: number, to: number, direction?: string, repeat?: number }>, smooth?: boolean }} options
 *   columns defaults to count (one row) and fps to 12; size is one frame's width and height in px.
 * @returns {Sheet}
 */
export function spriteSheet({ count, columns = count, size, fps = 12, tags = {}, smooth = true }) {
  if (!(Number.isInteger(count) && count > 0)) throw new RangeError(`spriteSheet: count must be a whole number above 0, got ${count}`)
  if (!(Number.isInteger(columns) && columns > 0)) throw new RangeError(`spriteSheet: columns must be a whole number above 0, got ${columns}`)
  if (!Array.isArray(size) || !(size[0] > 0) || !(size[1] > 0)) throw new TypeError('spriteSheet: size must be [width, height] of one frame')
  if (!(fps > 0)) throw new RangeError(`spriteSheet: fps must be above 0, got ${fps}`)
  const [w, h] = size
  const frames = Array.from({ length: count }, (_, i) => /** @type {SheetFrame} */ ({
    x: (i % columns) * w, y: Math.floor(i / columns) * h, w, h, ox: 0, oy: 0, sw: w, sh: h, ms: 1000 / fps,
  }))
  return makeSheet(frames, tags, smooth)
}

/**
 * Plays a sprite sheet: the frame at the node's local time, from a tag or all frames looping, or the frame you name.
 * Its box is the full frame from (0, 0), so trimmed frames keep their place; set anchor to place the feet.
 * @param {GroupProps & { sheet: Sheet, src: string, tag?: Value<string>, frame?: Value<number>, smooth?: boolean }} props
 *   src is the key of the sheet's image in the scene's assets.images.
 * @returns {Node}
 */
export function sprite({ sheet, src, tag, frame, smooth = sheet?.smooth, ...props }) {
  if (!sheet || !Array.isArray(sheet.frames)) throw new TypeError('sprite: sheet must come from aseprite() or spriteSheet()')
  if (typeof tag === 'string') sheet.frameAt(0, tag)
  let lastT = NaN
  let last = sheet.frames[0]
  /** @param {number} t */
  const current = t => {
    if (t !== lastT) {
      const index = frame === undefined ? sheet.frameAt(t, at(tag, t)) : at(frame, t)
      const found = sheet.frames[index]
      if (!found) throw new RangeError(`sprite: no frame ${index}; the sheet has ${sheet.frames.length}`)
      last = found
      lastT = t
    }
    return last
  }
  return group(props, [
    image({
      src,
      crop: t => current(t).crop,
      x: t => current(t).ox,
      y: t => current(t).oy,
      w: t => current(t).w,
      h: t => current(t).h,
      smooth,
    }),
  ])
}

/**
 * A sheet of sprite stack slices: each slice's crop in the image, bottom slice first, each `width` by `depth` px.
 * @typedef {{ slices: number, width: number, depth: number, crops: ReadonlyArray<readonly [number, number, number, number]> }} StackSheet
 */

/**
 * Describes an image of sprite stack slices: a JSON descriptor ({ slices, width, depth, layout, order }) or an image
 * of `slices` equal slices in a row (layout 'column' for one under another), bottom first (order 'top-first' for
 * exporters that start at the top). Put the slices image in the scene's assets.images.
 * @param {{ slices: number, width?: number, depth?: number, size?: readonly [number, number], layout?: 'row' | 'column',
 *   order?: 'bottom-first' | 'top-first' }} spec width and depth, or size, are one slice's size in px.
 * @returns {StackSheet}
 */
export function stackSheet({ slices, width, depth, size, layout = 'row', order = 'bottom-first' }) {
  const [w, d] = size ?? [width, depth]
  if (!(Number.isInteger(slices) && slices > 0)) throw new RangeError(`stackSheet: slices must be a whole number above 0, got ${slices}`)
  if (!(Number(w) > 0 && Number(d) > 0)) throw new TypeError('stackSheet: give the size of one slice, as width and depth or size: [w, d]')
  if (layout !== 'row' && layout !== 'column') throw new RangeError(`stackSheet: layout must be 'row' or 'column', got ${layout}`)
  if (order !== 'bottom-first' && order !== 'top-first') throw new RangeError(`stackSheet: order must be 'bottom-first' or 'top-first', got ${order}`)
  const crops = Array.from({ length: slices }, (_, i) => {
    const k = order === 'top-first' ? slices - 1 - i : i
    return Object.freeze(/** @type {const} */ ([layout === 'row' ? k * Number(w) : 0, layout === 'row' ? 0 : k * Number(d), Number(w), Number(d)]))
  })
  return Object.freeze({ slices, width: Number(w), depth: Number(d), crops: Object.freeze(crops) })
}

/**
 * A sprite stack: an object drawn as slices from bottom to top, each turned by `angle` and lifted up the screen, so a
 * flat picture reads as solid while it turns. The node's origin is the middle of the bottom slice, and its scale is px
 * per voxel. `pitch`, degrees above the horizon, sets how the stack is seen: slices flatten by its sine and step up by
 * its cosine. Without it, `squash` and `spacing` set those apart (1 and 1, the usual stacked look). `shade` darkens the
 * bottom slice by that fraction and the ones above less, so the height reads. Each slice is drawn `fill` times between
 * steps so no gap shows when it is scaled up; by default, enough for the node's own scale.
 * @param {GroupProps & { sheet: StackSheet, src: string, angle?: Value<number>, pitch?: Value<number>,
 *   spacing?: Value<number>, squash?: Value<number>, shade?: number, fill?: number, smooth?: boolean }} props src is
 *   the key of the slices' image in the scene's assets.images.
 * @returns {Node}
 */
export function spriteStack({ sheet, src, angle = 0, pitch, spacing = 1, squash = 1, shade = 0, fill, smooth = false, ...props }) {
  if (!sheet || !Array.isArray(sheet.crops)) throw new TypeError('spriteStack: sheet must come from stackSheet()')
  if (!(shade >= 0 && shade <= 1)) throw new RangeError(`spriteStack: shade must be from 0 to 1, got ${shade}`)
  const n = sheet.slices
  /** @param {number} t */
  const flatten = t => Math.max(1e-3, pitch === undefined ? at(squash, t) : Math.sin(at(pitch, t) * (Math.PI / 180)))
  /** @param {number} t */
  const step = t => (pitch === undefined ? at(spacing, t) : Math.cos(at(pitch, t) * (Math.PI / 180)))
  const own = typeof props.scale === 'number' ? Math.abs(props.scale) : Array.isArray(props.scale) ? Math.max(...props.scale.map(Math.abs)) : 1
  const copies = fill ?? Math.min(8, Math.max(1, Math.ceil(own * (typeof spacing === 'number' && pitch === undefined ? spacing : 1))))
  if (!(Number.isInteger(copies) && copies > 0)) throw new RangeError(`spriteStack: fill must be a whole number above 0, got ${fill}`)
  const slices = []
  for (let i = 0; i < n; i++) {
    const dark = n > 1 ? shade * (1 - i / (n - 1)) : shade
    for (let k = 0; k < copies; k++) {
      const lift = i + k / copies
      slices.push(image({
        src,
        crop: sheet.crops[i],
        w: sheet.width,
        h: sheet.depth,
        anchor: [sheet.width / 2, sheet.depth / 2],
        rotation: angle,
        // Inside the flattened group, so the lift is divided back out to stay `step` px a slice on screen.
        y: t => (-lift * step(t)) / flatten(t),
        smooth,
        ...(dark > 0 ? { tint: `rgba(0, 0, 0, ${dark})` } : {}),
      }))
    }
  }
  return group(props, [group({ scale: t => [1, flatten(t)] }, slices)])
}

const BIG = 1e5

/**
 * The node at another time, faded and tinted: screen blending turns dark lines into the tint and leaves light fills
 * pale, and the node's own alpha cuts the tint to its shape.
 * @param {Node} node
 * @param {(t: number) => number} time
 * @param {Value<boolean>} visible
 * @param {number} opacity
 * @param {string | null} tint
 */
function ghost(node, time, visible, opacity, tint) {
  if (tint === null) return group({ time, visible, opacity }, [node])
  return group({ time, visible, opacity, matte: { node } }, [
    node,
    rect({ x: -BIG, y: -BIG, w: 2 * BIG, h: 2 * BIG, fill: tint, blend: 'screen' }),
  ])
}

/**
 * Onion skin: the node plus faded, tinted copies of it from just before (red) and just after (green). With `keys`,
 * such as an xsheet column's keys(), the copies are the neighbouring drawings rather than the neighbouring moments,
 * so a drawing held on twos does not ghost itself.
 * @param {Node} node
 * @param {GroupProps & { before?: number, after?: number, step?: number, keys?: readonly number[], opacity?: number,
 *   colors?: [string | null, string | null] }} [options] before and after default to 1, step to 1/12 s and opacity to
 *   0.4 for the nearest copy; each copy further out is fainter. A null colour shows that side untinted.
 * @returns {Node}
 */
export function onion(node, { before = 1, after = 1, step: every = 1 / 12, keys, opacity = 0.4, colors = ['#e5484d', '#30a46c'], ...props } = {}) {
  if (!isNode(node)) throw new TypeError('onion: the first argument must be a node')
  const sorted = keys === undefined ? null : Float64Array.from(keys).sort()
  /** @param {number} t @param {number} j */
  const keyTime = (t, j) => {
    const list = /** @type {Float64Array} */ (sorted)
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid] <= t + FRAME_EPSILON) lo = mid + 1
      else hi = mid
    }
    const k = lo - 1 + j
    return k >= 0 && k < list.length ? list[k] : NaN
  }
  /** @param {number} j */
  const copy = j => ghost(
    node,
    sorted ? t => keyTime(t, j) : t => t + j * every,
    sorted ? t => !Number.isNaN(keyTime(t, j)) : true,
    opacity * 0.6 ** (Math.abs(j) - 1),
    colors[j < 0 ? 0 : 1],
  )
  /** @type {Node[]} */
  const ghosts = []
  for (let j = before; j >= 1; j--) ghosts.push(copy(-j))
  for (let j = 1; j <= after; j++) ghosts.push(copy(j))
  // Returned from a function so the scene does not index the copies' ids a second time.
  return group(props, [group({}, () => ghosts), node])
}

/**
 * Light table: the node plus faded copies of it pinned at fixed times, such as the key drawings an inbetween sits
 * between, whatever the current time is.
 * @param {Node} node
 * @param {GroupProps & { at: readonly number[], opacity?: number, color?: string | null }} options opacity defaults to
 *   0.3 and color to blue; null shows the copies untinted.
 * @returns {Node}
 */
export function lightTable(node, { at: times, opacity = 0.3, color = '#3e63dd', ...props }) {
  if (!isNode(node)) throw new TypeError('lightTable: the first argument must be a node')
  if (!Array.isArray(times)) throw new TypeError('lightTable: at must be a list of times in seconds')
  const ghosts = times.map(time => ghost(node, () => time, true, opacity, color))
  return group(props, [group({}, () => ghosts), node])
}
