/**
 * A property value: a constant, or a function of time in seconds.
 * @template T
 * @typedef {T | ((t: number) => T)} Value
 */

/**
 * @template T
 * @typedef {(t: number) => T} Evaluator
 */

/**
 * @param {number} x
 * @param {number} [min]
 * @param {number} [max]
 */
export const clamp = (x, min = 0, max = 1) => (x < min ? min : x > max ? max : x)

/**
 * @param {number} a
 * @param {number} b
 * @param {number} k 0 gives a, 1 gives b; values outside 0..1 extrapolate.
 */
export const lerp = (a, b, k) => a + (b - a) * k

/**
 * Progress of t between seconds a and b, clamped to 0..1.
 * @param {number} t
 * @param {number} a
 * @param {number} b
 */
export const prog = (t, a, b) => clamp((t - a) / (b - a))

/**
 * Reads a Value at time t.
 * @template T
 * @param {Value<T>} value
 * @param {number} t
 * @returns {T}
 */
export function at(value, t) {
  return typeof value === 'function' ? /** @type {(t: number) => T} */ (value)(t) : value
}
