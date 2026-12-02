// Cloners in the Cinema 4D MoGraph sense: a layout places copies of one base node, fields weigh each copy by where it
// is, and effectors move, fade, delay or jitter the copies by that weight. The result is a single instances node.
import { at, clamp } from '../core/math.js'
import { noise } from '../core/noise.js'
import { mixWord, finish, seedOf } from '../core/rand.js'
import { instances, STRIDE, isNode } from '../core/nodes.js'
import { along } from './path.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/path.js').Path} Path */
/** @typedef {import('../core/ease.js').Ease} Ease */

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * One copy while effectors work on it. x, y and rotation start where the layout put it, sx, sy and opacity at 1,
 * color at -1 (the base's own fill) and t at the cloner's time; effectors change them in order.
 * @typedef {{ i: number, n: number, x: number, y: number, rotation: number, sx: number, sy: number, opacity: number,
 *   color: number, t: number }} Clone
 */

/** Changes a copy at the cloner's time t. Any function of this shape works as an effector. @typedef {(clone: Clone, t: number) => void} Effector */

/** How strongly a point is affected at time t, 0..1. @typedef {(x: number, y: number, t: number) => number} Field */

/** Places count copies: x, y and rotation in degrees for each, three numbers a copy. @typedef {{ count: number, place: Float64Array }} Layout */

/**
 * A number an effector reads: a constant, or a function of the copy's time (after any time offset) and the copy.
 * @typedef {number | ((t: number, clone: Clone) => number)} CloneValue
 */

/** @param {number} count @param {string} name */
function checkCount(count, name) {
  if (!(Number.isInteger(count) && count >= 0)) throw new RangeError(`${name}: count must be a whole number of 0 or more, got ${count}`)
}

/**
 * A grid centred on (0, 0), filled row by row.
 * @param {{ count: [number, number], spacing: number | [number, number] }} options count is [columns, rows].
 * @returns {Layout}
 */
export function grid({ count, spacing }) {
  if (!Array.isArray(count)) throw new TypeError('grid: count must be [columns, rows]')
  const [columns, rows] = count
  checkCount(columns, 'grid')
  checkCount(rows, 'grid')
  const [sx, sy] = typeof spacing === 'number' ? [spacing, spacing] : spacing
  const place = new Float64Array(columns * rows * 3)
  for (let r = 0, i = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++, i += 3) {
      place[i] = (c - (columns - 1) / 2) * sx
      place[i + 1] = (r - (rows - 1) / 2) * sy
    }
  }
  return { count: columns * rows, place }
}

/**
 * Copies on a circle around (0, 0), from `start` degrees clockwise (0 is to the right) over `sweep` degrees. With
 * align (the default) each copy's top faces outward.
 * @param {{ count: number, radius: number, start?: number, sweep?: number, align?: boolean }} options sweep defaults
 *   to 360, which spaces the copies evenly around without doubling the first.
 * @returns {Layout}
 */
export function radial({ count, radius, start = 0, sweep = 360, align = true }) {
  checkCount(count, 'radial')
  const place = new Float64Array(count * 3)
  const gaps = Math.abs(sweep) >= 360 ? count : Math.max(1, count - 1)
  for (let i = 0; i < count; i++) {
    const angle = start + (sweep * i) / gaps
    const rad = (angle * Math.PI) / 180
    place[i * 3] = radius * Math.cos(rad)
    place[i * 3 + 1] = radius * Math.sin(rad)
    place[i * 3 + 2] = align ? angle + 90 : 0
  }
  return { count, place }
}

/**
 * Copies evenly from one point to another, both ends included.
 * @param {{ count: number, from: [number, number], to: [number, number] }} options
 * @returns {Layout}
 */
export function line({ count, from, to }) {
  checkCount(count, 'line')
  const place = new Float64Array(count * 3)
  for (let i = 0; i < count; i++) {
    const k = count === 1 ? 0.5 : i / (count - 1)
    place[i * 3] = from[0] + (to[0] - from[0]) * k
    place[i * 3 + 1] = from[1] + (to[1] - from[1]) * k
  }
  return { count, place }
}

/**
 * One copy at each point, with an optional rotation in degrees as a third number.
 * @param {ReadonlyArray<readonly [number, number] | readonly [number, number, number]>} list
 * @returns {Layout}
 */
export function points(list) {
  const place = new Float64Array(list.length * 3)
  list.forEach((p, i) => {
    place[i * 3] = p[0]
    place[i * 3 + 1] = p[1]
    place[i * 3 + 2] = p[2] ?? 0
  })
  return { count: list.length, place }
}

/**
 * Copies spaced evenly by length along a path, turned to its direction unless align is false. With closed, the last
 * copy stops one gap short of the start, so a loop has no doubled copy.
 * @param {Path} path
 * @param {{ count: number, align?: boolean, closed?: boolean }} options
 * @returns {Layout}
 */
export function onPath(path, { count, align = true, closed = false }) {
  checkCount(count, 'onPath')
  const place = new Float64Array(count * 3)
  const gaps = closed ? count : Math.max(1, count - 1)
  for (let i = 0; i < count; i++) {
    const p = along(path, count === 1 && !closed ? 0 : i / gaps)
    place[i * 3] = p.x
    place[i * 3 + 1] = p.y
    place[i * 3 + 2] = align ? p.angle : 0
  }
  return { count, place }
}

/** @param {number} k */
const smooth = k => k * k * (3 - 2 * k)

/**
 * Full strength within `radius - softness` of the centre, fading to nothing at `radius`. Animate the radius for a
 * wave that spreads.
 * @param {{ center?: Value<readonly [number, number]>, radius: Value<number>, softness?: Value<number>, ease?: Ease }}
 *   options softness defaults to the whole radius; ease shapes the fade (smoothstep by default).
 * @returns {Field}
 */
export function radialField({ center = [0, 0], radius, softness, ease = smooth }) {
  return (x, y, t) => {
    const [cx, cy] = at(center, t)
    const r = at(radius, t)
    const soft = softness === undefined ? r : at(softness, t)
    const d = Math.hypot(x - cx, y - cy)
    if (d >= r) return 0
    if (soft <= 0 || d <= r - soft) return 1
    return ease((r - d) / soft)
  }
}

/**
 * Nothing at `from`, full strength at `to`, along the line between them; flat across it.
 * @param {{ from: Value<readonly [number, number]>, to: Value<readonly [number, number]>, ease?: Ease }} options
 * @returns {Field}
 */
export function linearField({ from, to, ease = k => k }) {
  return (x, y, t) => {
    const [x0, y0] = at(from, t)
    const [x1, y1] = at(to, t)
    const dx = x1 - x0
    const dy = y1 - y0
    const length2 = dx * dx + dy * dy
    return length2 === 0 ? 1 : ease(clamp(((x - x0) * dx + (y - y0) * dy) / length2))
  }
}

/**
 * Smooth noise over the plane, drifting with time.
 * @param {{ scale?: number, speed?: number, seed?: string | number }} [options] scale is noise cycles per px
 *   (default 0.005), speed how fast it drifts (default 0.3).
 * @returns {Field}
 */
export function noiseField({ scale = 0.005, speed = 0.3, seed = 0 } = {}) {
  const options = { octaves: 2, seed }
  return (x, y, t) => clamp(0.5 + 0.5 * noise.fbm3(x * scale, y * scale, t * speed, options))
}

/** @param {Field} field @returns {Field} */
export const invert = field => (x, y, t) => 1 - field(x, y, t)

/**
 * @param {CloneValue} value
 * @param {Clone} clone
 */
const valueAt = (value, clone) => (typeof value === 'function' ? value(clone.t, clone) : value)

/**
 * Moves, turns, scales and fades copies by the field's weight. Values are read at each copy's own time, so after a
 * timeOffset the same track plays as a wave.
 * @param {{ x?: CloneValue, y?: CloneValue, rotation?: CloneValue, scale?: CloneValue, opacity?: CloneValue,
 *   field?: Field }} options scale and opacity multiply, the rest add. Without a field every copy gets the full amount.
 * @returns {Effector}
 */
export function transform({ x, y, rotation, scale, opacity, field }) {
  return (clone, t) => {
    const w = field ? field(clone.x, clone.y, t) : 1
    if (w === 0) return
    if (x !== undefined) clone.x += w * valueAt(x, clone)
    if (y !== undefined) clone.y += w * valueAt(y, clone)
    if (rotation !== undefined) clone.rotation += w * valueAt(rotation, clone)
    if (scale !== undefined) {
      const s = 1 + w * (valueAt(scale, clone) - 1)
      clone.sx *= s
      clone.sy *= s
    }
    if (opacity !== undefined) clone.opacity *= 1 + w * (valueAt(opacity, clone) - 1)
  }
}

/**
 * Delays each copy's time, so later effectors play their animation on it later: by `seconds` times the field's
 * weight, plus `each` seconds per index.
 * @param {{ seconds?: number, each?: number, field?: Field }} options
 * @returns {Effector}
 */
export function timeOffset({ seconds = 0, each = 0, field }) {
  return (clone, t) => {
    const w = field ? field(clone.x, clone.y, t) : 1
    clone.t -= seconds * w + each * clone.i
  }
}

/**
 * Random offsets per copy, from -amount to +amount, the same on every frame. With freq above 0 they drift smoothly
 * instead, that many times a second. time jitters the copy's time.
 * @param {{ x?: number, y?: number, rotation?: number, scale?: number, opacity?: number, time?: number, freq?: number,
 *   seed?: string | number, field?: Field }} options scale and opacity jitter around 1, never below 0.
 * @returns {Effector}
 */
export function jitter({ x = 0, y = 0, rotation = 0, scale = 0, opacity = 0, time = 0, freq = 0, seed = 0, field }) {
  const s = seedOf(seed)
  const options = { seed }
  /** @param {Clone} clone @param {number} channel */
  const draw = (clone, channel) => {
    if (freq > 0) return noise.simplex2(clone.t * freq, clone.i * 7.13 + channel * 101.7, options)
    return (finish(mixWord(mixWord(s, clone.i), channel)) / 4294967296) * 2 - 1
  }
  return (clone, t) => {
    const w = field ? field(clone.x, clone.y, t) : 1
    if (w === 0) return
    if (time) clone.t += w * time * draw(clone, 0)
    if (x) clone.x += w * x * draw(clone, 1)
    if (y) clone.y += w * y * draw(clone, 2)
    if (rotation) clone.rotation += w * rotation * draw(clone, 3)
    if (scale) {
      const k = Math.max(0, 1 + w * scale * draw(clone, 4))
      clone.sx *= k
      clone.sy *= k
    }
    if (opacity) clone.opacity *= Math.max(0, 1 + w * opacity * draw(clone, 5))
  }
}

/**
 * Copies of `base` placed by a layout and changed by effectors in order, as one instances node: hundreds of copies
 * cost one display item. Props such as x, y and opacity move the whole cloner.
 * @param {import('../core/nodes.js').CommonProps & { base: Node, layout: Layout, effectors?: ReadonlyArray<Effector>,
 *   colors?: string[] }} props A copy's color is an index into colors; set it from an effector.
 * @returns {Node}
 */
export function cloner({ base, layout, effectors = [], colors, ...props }) {
  if (!isNode(base)) throw new TypeError('cloner: base must be a node')
  if (!layout || !(layout.place instanceof Float64Array)) throw new TypeError('cloner: layout must come from grid, radial, line, points or onPath')
  if (!effectors.every(e => typeof e === 'function')) throw new TypeError('cloner: each effector must be a function (clone, t) => void')
  const { count, place } = layout
  /** @type {Clone} */
  const clone = { i: 0, n: count, x: 0, y: 0, rotation: 0, sx: 1, sy: 1, opacity: 1, color: -1, t: 0 }
  /** @param {number} t */
  const data = t => {
    const out = new Float32Array(count * STRIDE)
    for (let i = 0; i < count; i++) {
      clone.i = i
      clone.x = place[i * 3]
      clone.y = place[i * 3 + 1]
      clone.rotation = place[i * 3 + 2]
      clone.sx = 1
      clone.sy = 1
      clone.opacity = 1
      clone.color = -1
      clone.t = t
      for (const effector of effectors) effector(clone, t)
      const k = i * STRIDE
      out[k] = clone.x
      out[k + 1] = clone.y
      out[k + 2] = clone.rotation
      out[k + 3] = clone.sx
      out[k + 4] = clone.sy
      out[k + 5] = clamp(clone.opacity)
      out[k + 6] = clone.color
    }
    return out
  }
  return instances({ ...props, base, data, ...(colors ? { colors } : {}) })
}
