// Text animators in the After Effects sense: a selector says how much each unit of a split text is affected (0..1),
// and animate turns that amount into offsets from the unit's resting place.
import { ease as easing } from '../core/ease.js'
import { at, clamp, prog } from '../core/math.js'
import { stagger } from '../core/timeline.js'
import { noise } from '../core/noise.js'

/** @typedef {import('../core/nodes.js').UnitFn} UnitFn */
/** @typedef {import('../core/ease.js').Ease} Ease */
/** @typedef {import('../core/math.js').Value<number>} NumberValue */

/**
 * How strongly unit i of n is affected at time t, from 0 (at rest) to 1 (fully moved by the animator).
 * @typedef {(i: number, n: number, t: number, unit: string, units: readonly string[]) => number} Selector
 */

const SPACE = /^\s+$/

/** Each unit's place among the units that are not whitespace, -1 for whitespace. @type {WeakMap<readonly string[], { index: Int32Array, count: number }>} */
const visibleCache = new WeakMap()

/** @param {readonly string[]} units */
function visible(units) {
  let hit = visibleCache.get(units)
  if (!hit) {
    const index = new Int32Array(units.length)
    let count = 0
    units.forEach((u, i) => (index[i] = SPACE.test(u) ? -1 : count++))
    hit = { index, count }
    visibleCache.set(units, hit)
  }
  return hit
}

/**
 * Unit i's place and the count to use, skipping whitespace when asked. Null for a skipped unit.
 * @param {boolean} skipSpaces @param {number} i @param {number} n @param {readonly string[]} units
 */
function place(skipSpaces, i, n, units) {
  if (!skipSpaces) return { index: i, count: n }
  const v = visible(units)
  return v.index[i] < 0 ? null : { index: v.index[i], count: v.count }
}

/**
 * Turns a selector into a perUnit function. Each prop is where a fully selected unit goes: x, y and rotation are
 * offsets, scale and opacity are the values at amount 1.
 * @param {Selector} selector
 * @param {{ x?: number, y?: number, rotation?: number, scale?: number, opacity?: number }} props
 * @returns {UnitFn}
 */
export function animate(selector, { x = 0, y = 0, rotation = 0, scale = 1, opacity = 1 }) {
  return (i, n, t, unit, units) => {
    const k = selector(i, n, t, unit, units)
    if (!(k > 0)) return null
    return { x: x * k, y: y * k, rotation: rotation * k, scale: 1 + (scale - 1) * k, opacity: 1 + (opacity - 1) * k }
  }
}

/**
 * Units arrive one after another: each is fully selected until its turn, then eases to rest over `duration`. With
 * direction 'out' they leave instead.
 * @param {{ each?: number, duration?: number, ease?: Ease, from?: 'start' | 'end' | 'center' | number, delay?: number,
 *   direction?: 'in' | 'out', skipSpaces?: boolean }} [options]
 *   each (default 0.05 s) is the gap between units, duration (default 0.5 s) each unit's move.
 * @returns {Selector}
 */
export function cascade({ each = 0.05, duration = 0.5, ease = easing.linear, from = 'start', delay = 0, direction = 'in', skipSpaces = true } = {}) {
  if (!(duration > 0)) throw new RangeError(`cascade: duration must be above 0, got ${duration}`)
  return (i, n, t, _unit, units) => {
    const p = place(skipSpaces, i, n, units)
    if (!p) return 0
    const start = delay + stagger(p.index, { each, from, n: p.count })
    const k = ease(prog(t, start, start + duration))
    return direction === 'out' ? k : 1 - k
  }
}

/**
 * Selects the units between `start` and `end`, fractions of the text that may change over time, shifted by `offset`.
 * 'square' selects whole units and partly covered ones in part; the other shapes weight units by where their centre
 * falls in the range.
 * @param {{ start?: NumberValue, end?: NumberValue, offset?: NumberValue,
 *   shape?: 'square' | 'rampUp' | 'rampDown' | 'triangle' | 'round' | 'smooth', skipSpaces?: boolean }} [options]
 * @returns {Selector}
 */
export function range({ start = 0, end = 1, offset = 0, shape = 'square', skipSpaces = true } = {}) {
  return (i, n, t, _unit, units) => {
    const p = place(skipSpaces, i, n, units)
    if (!p || p.count === 0) return 0
    const shift = at(offset, t)
    const s = at(start, t) + shift
    const e = at(end, t) + shift
    const lo = Math.min(s, e)
    const hi = Math.max(s, e)
    const a = p.index / p.count
    const b = (p.index + 1) / p.count
    if (shape === 'square') return clamp((Math.min(b, hi) - Math.max(a, lo)) * p.count)
    const centre = (a + b) / 2
    if (hi === lo || centre < lo || centre > hi) return 0
    const x = (centre - lo) / (hi - lo)
    const peak = 1 - Math.abs(2 * x - 1)
    switch (shape) {
      case 'rampUp':
        return x
      case 'rampDown':
        return 1 - x
      case 'triangle':
        return peak
      case 'round':
        return Math.sqrt(1 - (2 * x - 1) ** 2)
      case 'smooth':
        return peak * peak * (3 - 2 * peak)
      default:
        throw new RangeError(`range: unknown shape "${shape}"`)
    }
  }
}

/**
 * A smoothly changing random amount per unit. correlation 1 moves every unit together, 0 lets each go its own way.
 * @param {{ min?: number, max?: number, freq?: number, seed?: string | number, correlation?: number, skipSpaces?: boolean }} [options]
 * @returns {Selector}
 */
export function wiggly({ min = 0, max = 1, freq = 2, seed = 0, correlation = 0, skipSpaces = true } = {}) {
  const options = { seed }
  return (i, n, t, _unit, units) => {
    const p = place(skipSpaces, i, n, units)
    if (!p) return 0
    const v = (noise.simplex2(t * freq, p.index * (1 - correlation) * 1.7 + 0.5, options) + 1) / 2
    return min + (max - min) * v
  }
}
