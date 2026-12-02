/** @typedef {import('./ease.js').Ease} Ease */

/**
 * @template V
 * @typedef {object} Key
 * @property {number} t Seconds.
 * @property {V} v
 * @property {Ease} [ease] Shapes the segment that ends at this key.
 */

/**
 * @template V
 * @typedef {[number, V] | [number, V, Ease] | Key<V>} KeyInput
 */

/**
 * How to mix a value type that is not a number or an array of numbers.
 * @template V
 * @typedef {object} ValueType
 * @property {(a: V, b: V, k: number) => V} mix
 */

/** @typedef {'hold' | 'cycle' | 'pingpong' | 'extend'} Extrapolation */

/**
 * @template V
 * @typedef {object} TrackOptions
 * @property {Extrapolation} [before] What happens before the first key; defaults to 'hold'.
 * @property {Extrapolation} [after] What happens after the last key; defaults to 'hold'.
 * @property {ValueType<V>} [type]
 */

/**
 * @template V
 * @typedef {((t: number) => V) & { readonly duration: number, readonly velocity: (t: number) => V }} Track
 */

const HOLD = 0
const CYCLE = 1
const PINGPONG = 2
const EXTEND = 3
/** @type {Record<string, number | undefined>} */
const MODES = { hold: HOLD, cycle: CYCLE, pingpong: PINGPONG, extend: EXTEND }

// Step for the numeric slope of an easing; on the built-in easings the error stays below 1e-9.
const H = 1e-6

/** @param {number} a @param {number} b @param {number} k */
const mixNumber = (a, b, k) => a + (b - a) * k

/** @param {number[]} a @param {number[]} b @param {number} k */
function mixArray(a, b, k) {
  const out = a.slice()
  for (let j = 0; j < out.length; j++) out[j] += (b[j] - a[j]) * k
  return out
}

/** (b - a) * scale, the building block of every slope. @param {number} a @param {number} b @param {number} scale */
const slopeNumber = (a, b, scale) => (b - a) * scale

/** @param {number[]} a @param {number[]} b @param {number} scale */
function slopeArray(a, b, scale) {
  const out = b.slice()
  for (let j = 0; j < out.length; j++) out[j] = (b[j] - a[j]) * scale
  return out
}

/** v moved along slope s for d seconds. @param {number} v @param {number} s @param {number} d */
const advanceNumber = (v, s, d) => v + s * d

/** @param {number[]} v @param {number[]} s @param {number} d */
function advanceArray(v, s, d) {
  const out = v.slice()
  for (let j = 0; j < out.length; j++) out[j] += s[j] * d
  return out
}

/**
 * The long form of a key. `[t, v, ease]` means the same.
 * @template V
 * @param {number} t
 * @param {V} v
 * @param {{ ease?: Ease }} [options]
 * @returns {Key<V>}
 */
export function key(t, v, options = {}) {
  return Object.freeze({ t, v, ease: options.ease })
}

/**
 * Slope of an easing at k, one-sided at the ends so a jump at k = 1 (as in ease.hold) does not leak in.
 * @param {Ease | null} e
 * @param {number} k
 */
function easeSlope(e, k) {
  if (e === null) return 1
  if (k + H > 1) return (e(k) - e(k - H)) / H
  if (k - H < 0) return (e(k + H) - e(k)) / H
  return (e(k + H) - e(k - H)) / (2 * H)
}

/** @param {unknown} mode @param {string} name */
function parseMode(mode, name) {
  const code = MODES[String(mode ?? 'hold')]
  if (code === undefined) throw new RangeError(`track: ${name} must be 'hold', 'cycle', 'pingpong' or 'extend', got ${mode}`)
  return code
}

/**
 * Keyframes as a function of time. Each key is `[t, v]`, `[t, v, ease]` or `key(t, v, { ease })`, sorted by time.
 * The ease on a key shapes the segment that ends at it, and the default is linear. Two keys at the same time make an
 * instant jump to the later one. Values are numbers or same-length arrays of numbers, unless `type` says how to mix
 * them.
 *
 * `duration` is the time of the last key, so a track that starts at 0 lasts exactly that long. `cycle` and `pingpong`
 * repeat the span from the first key to the last.
 * @template V
 * @param {ReadonlyArray<KeyInput<V>>} keys
 * @param {TrackOptions<V>} [options]
 * @returns {Track<V>}
 */
export function track(keys, options = {}) {
  if (!Array.isArray(keys) || keys.length === 0) throw new TypeError('track: give at least one key, like [[0, 0], [1, 100]]')
  const n = keys.length
  const times = new Float64Array(n)
  /** @type {any[]} */
  const values = new Array(n)
  /** @type {(Ease | null)[]} */
  const eases = new Array(n)
  for (let i = 0; i < n; i++) {
    const input = keys[i]
    const [t, v, e] = Array.isArray(input) ? input : [input.t, input.v, input.ease]
    if (!Number.isFinite(t)) throw new TypeError(`track: key ${i} needs a finite time, got ${t}`)
    if (i > 0 && t < times[i - 1]) throw new RangeError(`track: key ${i} at ${t}s comes before key ${i - 1} at ${times[i - 1]}s`)
    if (e !== undefined && typeof e !== 'function') throw new TypeError(`track: key ${i} has an ease that is not a function`)
    times[i] = t
    values[i] = v
    eases[i] = e ?? null
  }

  const custom = options.type
  const isArray = !custom && Array.isArray(values[0])
  if (!custom) {
    const width = isArray ? values[0].length : 0
    for (let i = 0; i < n; i++) {
      const v = values[i]
      const ok = isArray
        ? Array.isArray(v) && v.length === width && v.every(x => typeof x === 'number')
        : typeof v === 'number'
      if (!ok) {
        const wanted = isArray ? `an array of ${width} numbers` : 'a number'
        throw new TypeError(`track: key ${i} must hold ${wanted}, or pass a type that can mix other values`)
      }
    }
  }

  const before = parseMode(options.before, 'before')
  const after = parseMode(options.after, 'after')
  if (custom && (before === EXTEND || after === EXTEND)) {
    throw new TypeError("track: 'extend' needs number or array values, because it continues the slope")
  }

  /** @type {(a: any, b: any, k: number) => any} */
  const mix = custom ? custom.mix : isArray ? mixArray : mixNumber
  /** @type {(a: any, b: any, scale: number) => any} */
  const slope = isArray ? slopeArray : slopeNumber
  /** @type {(v: any, s: any, d: number) => any} */
  const advance = isArray ? advanceArray : advanceNumber

  const t0 = times[0]
  const tN = times[n - 1]
  const span = tN - t0
  const first = values[0]
  const last = values[n - 1]
  const zero = isArray ? slopeArray(first, first, 0) : 0
  const zeroCopy = () => (Array.isArray(zero) ? zero.slice() : zero)

  /** Index i of the segment [times[i], times[i + 1]) that holds t, for t0 <= t < tN. @param {number} t */
  function segment(t) {
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (times[mid] <= t) lo = mid
      else hi = mid
    }
    return lo
  }

  /** @param {number} t A time within [t0, tN]. */
  function inside(t) {
    if (t >= tN) return isArray ? last.slice() : last
    const i = segment(t)
    const k = (t - times[i]) / (times[i + 1] - times[i])
    const e = eases[i + 1]
    return mix(values[i], values[i + 1], e === null ? k : e(k))
  }

  /** @param {number} t A time within [t0, tN]; at tN this is the slope arriving at the last key. */
  function slopeInside(t) {
    let i = t >= tN ? n - 2 : segment(t)
    // Duplicate keys at tN form a zero-length jump, so step back to the last real segment.
    while (i > 0 && times[i + 1] === times[i]) i--
    const length = times[i + 1] - times[i]
    if (length === 0) return zeroCopy()
    const k = t >= tN ? 1 : (t - times[i]) / length
    return slope(values[i], values[i + 1], easeSlope(eases[i + 1], k) / length)
  }

  /**
   * Maps a time outside the keys onto them for cycle and pingpong. Pingpong runs backwards on odd repeats.
   * @param {number} t
   * @param {number} mode
   */
  function wrap(t, mode) {
    const u = (t - t0) / span
    const repeats = Math.floor(u)
    const local = (u - repeats) * span
    return mode === PINGPONG && repeats % 2 !== 0 ? tN - local : t0 + local
  }

  /** @param {number} t @param {number} mode */
  const isBackwards = (t, mode) => mode === PINGPONG && Math.floor((t - t0) / span) % 2 !== 0

  /** @param {number} t */
  function value(t) {
    if (t >= t0 && t < tN) return inside(t)
    const mode = t < t0 ? before : after
    if (mode === HOLD || span === 0) {
      const edge = t < t0 ? first : last
      return isArray ? edge.slice() : edge
    }
    if (mode === EXTEND) {
      const edge = t < t0 ? t0 : tN
      return advance(inside(edge), slopeInside(edge), t - edge)
    }
    return inside(wrap(t, mode))
  }

  /** @param {number} t */
  function velocity(t) {
    if (custom) throw new TypeError('track: velocity needs number or array values')
    if (span === 0) return zeroCopy()
    if (t >= t0 && t < tN) return slopeInside(t)
    const mode = t < t0 ? before : after
    if (mode === HOLD) return zeroCopy()
    if (mode === EXTEND) return slopeInside(t < t0 ? t0 : tN)
    const s = slopeInside(wrap(t, mode))
    return isBackwards(t, mode) ? slope(zero, s, -1) : s
  }

  return /** @type {Track<V>} */ (
    Object.defineProperties(value, {
      duration: { value: tN, enumerable: true },
      velocity: { value: velocity, enumerable: true },
    })
  )
}
