/** @typedef {(k: number) => number} Ease Maps progress 0..1 to eased progress; 0 gives 0 and 1 gives 1. */

const { PI, cos, sin, pow } = Math

/** @param {number} k */
function outBounce(k) {
  const n = 7.5625
  const d = 2.75
  if (k < 1 / d) return n * k * k
  if (k < 2 / d) return n * (k -= 1.5 / d) * k + 0.75
  if (k < 2.5 / d) return n * (k -= 2.25 / d) * k + 0.9375
  return n * (k -= 2.625 / d) * k + 0.984375
}

const BACK = 1.70158
const BACK_IN_OUT = BACK * 1.525

/** @type {Ease} */
const linear = k => k

// Samples of x(s) seed Newton's method, so most inputs converge in two or three steps.
const SAMPLES = 11
const SAMPLE_STEP = 1 / (SAMPLES - 1)

/**
 * The CSS cubic-bezier(x1, y1, x2, y2) curve as an easing.
 * @param {number} x1 Must be within 0..1.
 * @param {number} y1
 * @param {number} x2 Must be within 0..1.
 * @param {number} y2
 * @returns {Ease}
 */
function bezier(x1, y1, x2, y2) {
  if (!(x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1)) {
    throw new RangeError(`ease.bezier: x1 and x2 must be within 0..1, got ${x1} and ${x2}`)
  }
  if (x1 === y1 && x2 === y2) return linear

  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  /** @param {number} s */
  const curveX = s => ((ax * s + bx) * s + cx) * s
  /** @param {number} s */
  const slopeX = s => (3 * ax * s + 2 * bx) * s + cx

  const table = new Float64Array(SAMPLES)
  for (let i = 0; i < SAMPLES; i++) table[i] = curveX(i * SAMPLE_STEP)

  /** @param {number} x */
  function solve(x) {
    let i = 1
    while (i < SAMPLES - 1 && table[i] <= x) i++
    i--
    let s = (i + (x - table[i]) / (table[i + 1] - table[i])) * SAMPLE_STEP
    const slope = slopeX(s)
    if (slope >= 0.001) {
      for (let n = 0; n < 4; n++) {
        const d = slopeX(s)
        if (d === 0) break
        s -= (curveX(s) - x) / d
      }
      return s
    }
    if (slope === 0) return s
    // Flat stretches defeat Newton's method, so bisect within the sample interval instead.
    let lo = i * SAMPLE_STEP
    let hi = lo + SAMPLE_STEP
    for (let n = 0; n < 30; n++) {
      s = (lo + hi) / 2
      const err = curveX(s) - x
      if (Math.abs(err) < 1e-9) break
      if (err > 0) hi = s
      else lo = s
    }
    return s
  }

  return k => {
    if (k <= 0) return 0
    if (k >= 1) return 1
    const s = solve(k)
    return ((ay * s + by) * s + cy) * s
  }
}

/**
 * Jumps in n equal steps, like CSS steps(n, jump-end).
 * @param {number} n
 * @returns {Ease}
 */
function steps(n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`ease.steps: n must be a whole number of 1 or more, got ${n}`)
  return k => (k >= 1 ? 1 : Math.floor(k * n) / n)
}

/**
 * Named easings plus the bezier and steps builders. Easings that use pow, sin or cos match exactly on one machine,
 * not across machines.
 */
export const ease = Object.freeze({
  linear,
  inSine: /** @type {Ease} */ (k => 1 - cos((k * PI) / 2)),
  outSine: /** @type {Ease} */ (k => sin((k * PI) / 2)),
  inOutSine: /** @type {Ease} */ (k => 0.5 - 0.5 * cos(PI * k)),
  inQuad: /** @type {Ease} */ (k => k * k),
  outQuad: /** @type {Ease} */ (k => 1 - (1 - k) * (1 - k)),
  inOutQuad: /** @type {Ease} */ (k => (k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) * (-2 * k + 2)) / 2)),
  inCubic: /** @type {Ease} */ (k => k * k * k),
  outCubic: /** @type {Ease} */ (k => 1 - (1 - k) * (1 - k) * (1 - k)),
  inOutCubic: /** @type {Ease} */ (k => (k < 0.5 ? 4 * k * k * k : 1 - pow(-2 * k + 2, 3) / 2)),
  inQuart: /** @type {Ease} */ (k => k * k * k * k),
  outQuart: /** @type {Ease} */ (k => 1 - pow(1 - k, 4)),
  inOutQuart: /** @type {Ease} */ (k => (k < 0.5 ? 8 * k * k * k * k : 1 - pow(-2 * k + 2, 4) / 2)),
  inExpo: /** @type {Ease} */ (k => (k <= 0 ? 0 : pow(2, 10 * k - 10))),
  outExpo: /** @type {Ease} */ (k => (k >= 1 ? 1 : 1 - pow(2, -10 * k))),
  inOutExpo: /** @type {Ease} */ (
    k => (k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? pow(2, 20 * k - 10) / 2 : (2 - pow(2, -20 * k + 10)) / 2)
  ),
  inBack: /** @type {Ease} */ (k => (BACK + 1) * k * k * k - BACK * k * k),
  outBack: /** @type {Ease} */ (k => 1 + (BACK + 1) * pow(k - 1, 3) + BACK * pow(k - 1, 2)),
  inOutBack: /** @type {Ease} */ (
    k =>
      k < 0.5
        ? (pow(2 * k, 2) * ((BACK_IN_OUT + 1) * 2 * k - BACK_IN_OUT)) / 2
        : (pow(2 * k - 2, 2) * ((BACK_IN_OUT + 1) * (k * 2 - 2) + BACK_IN_OUT) + 2) / 2
  ),
  outBounce,
  /** Holds the start value for the whole segment, then jumps at its end. @type {Ease} */
  hold: k => (k >= 1 ? 1 : 0),
  bezier,
  steps,
})
