import { at } from './math.js'
import { noise } from './noise.js'

/**
 * @template T
 * @typedef {import('./math.js').Value<T>} Value
 */

/** @typedef {number | number[]} Numeric */

// Frame times such as 10 / 30 land a hair below a step boundary in floating point; this nudges them onto it.
const STEP_EPSILON = 1e-9

/**
 * Holds f for `on` frames at `rate` fps, like animating on twos or threes, whatever fps the output uses.
 * @template T
 * @param {Value<T>} f
 * @param {{ rate?: number, on?: number }} [options] rate defaults to 24 and on to 1.
 * @returns {(t: number) => T}
 */
export function step(f, { rate = 24, on = 1 } = {}) {
  if (!(rate > 0) || !(on > 0)) throw new RangeError(`step: rate and on must be above 0, got ${rate} and ${on}`)
  const perSecond = rate / on
  return t => at(f, Math.floor(t * perSecond + STEP_EPSILON) / perSecond)
}

/**
 * Repeats the first `period` seconds of f.
 * @template T
 * @param {Value<T>} f
 * @param {{ period: number, mode?: 'cycle' | 'pingpong' }} options
 * @returns {(t: number) => T}
 */
export function loop(f, { period, mode = 'cycle' }) {
  if (!(period > 0) || period === Infinity) throw new RangeError(`loop: period must be a positive number of seconds, got ${period}`)
  if (mode !== 'cycle' && mode !== 'pingpong') throw new RangeError(`loop: mode must be 'cycle' or 'pingpong', got ${mode}`)
  const pingpong = mode === 'pingpong'
  return t => {
    const u = t / period
    const repeats = Math.floor(u)
    const local = (u - repeats) * period
    return at(f, pingpong && repeats % 2 !== 0 ? period - local : local)
  }
}

/**
 * Starts f `seconds` later.
 * @template T
 * @param {Value<T>} f
 * @param {number} seconds
 * @returns {(t: number) => T}
 */
export const delay = (f, seconds) => t => at(f, t - seconds)

/**
 * Plays f `factor` times as fast.
 * @template T
 * @param {Value<T>} f
 * @param {number} factor
 * @returns {(t: number) => T}
 */
export const speed = (f, factor) => t => at(f, t * factor)

/**
 * @param {Numeric} a
 * @param {Numeric} b
 * @param {(x: number, y: number) => number} op
 * @param {string} name
 * @returns {Numeric}
 */
function combine(a, b, op, name) {
  if (typeof a === 'number' && typeof b === 'number') return op(a, b)
  if (typeof a === 'number') return /** @type {number[]} */ (b).map(y => op(a, y))
  if (typeof b === 'number') return a.map(x => op(x, b))
  if (a.length !== b.length) throw new RangeError(`${name}: arrays of length ${a.length} and ${b.length} cannot be combined`)
  return a.map((x, j) => op(x, b[j]))
}

/** @param {number} x @param {number} y */
const plus = (x, y) => x + y
/** @param {number} x @param {number} y */
const times = (x, y) => x * y

/**
 * Sums values element by element; a number is added to every element of an array.
 * @template {Numeric} T
 * @param {...Value<T>} values
 * @returns {(t: number) => T}
 */
export function add(...values) {
  return t => {
    let total = /** @type {Numeric} */ (at(values[0], t))
    for (let i = 1; i < values.length; i++) total = combine(total, /** @type {Numeric} */ (at(values[i], t)), plus, 'add')
    return /** @type {T} */ (total)
  }
}

/**
 * Multiplies values element by element; a number scales every element of an array.
 * @template {Numeric} T
 * @param {...Value<T>} values
 * @returns {(t: number) => T}
 */
export function mul(...values) {
  return t => {
    let total = /** @type {Numeric} */ (at(values[0], t))
    for (let i = 1; i < values.length; i++) total = combine(total, /** @type {Numeric} */ (at(values[i], t)), times, 'mul')
    return /** @type {T} */ (total)
  }
}

/**
 * @template A, B
 * @param {Value<A>} f
 * @param {(value: A, t: number) => B} fn
 * @returns {(t: number) => B}
 */
export const map = (f, fn) => t => fn(at(f, t), t)

/**
 * Smooth random motion around 0, like wiggle() in After Effects. Same seed, same motion.
 * @param {{ freq?: number, amp?: number, octaves?: number, seed?: string | number }} [options]
 *   freq is wiggles per second and amp the largest swing; they default to 1, octaves to 1 and seed to 0.
 * @returns {(t: number) => number}
 */
export function wiggle({ freq = 1, amp = 1, octaves = 1, seed = 0 } = {}) {
  const options = { octaves, seed }
  return t => amp * noise.fbm1(t * freq, options)
}
