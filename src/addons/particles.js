// Particles computed, not simulated: a particle's state at t follows from its birth time, random numbers and age,
// with exact gravity and drag, so any frame can be drawn first and scrubbing backwards costs nothing.
import { at, clamp } from '../core/math.js'
import { noise } from '../core/noise.js'
import { mixWord, finish, seedOf } from '../core/rand.js'
import { instances, STRIDE, isNode } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/** A fixed number, or [min, max] for a random pick per particle. @typedef {number | readonly [number, number]} Range */

/**
 * @typedef {object} ParticleOptions
 * @property {Node} base The shape, text or image drawn for each particle, centred on its anchor.
 * @property {number} [rate] Particles born per second, evenly, from `start` until `end`. Default 0.
 * @property {number} [start] Default 0.
 * @property {number} [end] Default Infinity.
 * @property {ReadonlyArray<{ at: number, count: number }>} [bursts] Particles born all at once.
 * @property {Range} [life] Seconds each particle lives. Default 1.
 * @property {Value<readonly [number, number]>} [origin] The emitter's position, read at each particle's birth, so a
 *   moving emitter leaves a trail. Default [0, 0].
 * @property {{ radius: number } | { w: number, h: number }} [area] Births spread over a disc or a box around the origin.
 * @property {Range} [speed] Start speed in px per second. Default 100.
 * @property {Range} [angle] Start direction in degrees, clockwise from right: -90 is up. Default [0, 360].
 * @property {readonly [number, number]} [gravity] px per second squared. Default [0, 0].
 * @property {number} [drag] Fraction of velocity lost per second, as exponential decay. Default 0.
 * @property {Range} [rotation] Start rotation in degrees. Default 0.
 * @property {Range} [spin] Degrees per second. Default 0.
 * @property {boolean} [align] Turn each particle to its direction of travel, plus its rotation. Default false.
 * @property {Range} [scale] Each particle's size. Default 1.
 * @property {(u: number) => number} [grow] Scale over life, u going 0 to 1 from birth to death.
 * @property {(u: number) => number} [opacity] Opacity over life.
 * @property {{ amount: number, freq?: number }} [turbulence] Smooth wandering of up to `amount` px, `freq` (default
 *   1) wanders a second, growing in over the first part of life.
 * @property {string[]} [colors] Each particle picks one, or `color` chooses.
 * @property {(u: number, random: number) => number} [color] The index into colors over life; random is the
 *   particle's own number in 0..1.
 * @property {string | number} [seed]
 */

const TWO_32 = 4294967296
// Particles born within this of t count as born, so a frame time landing a hair early still shows them.
const BIRTH_EPSILON = 1e-9

/** @param {Range} range @param {string} name */
function checkRange(range, name) {
  const ok = typeof range === 'number' ? Number.isFinite(range) : Array.isArray(range) && range.length === 2 && range.every(Number.isFinite)
  if (!ok) throw new TypeError(`particles: ${name} must be a number or [min, max]`)
}

/** @param {Range} range @param {number} k 0..1 */
const pick = (range, k) => (typeof range === 'number' ? range : range[0] + (range[1] - range[0]) * k)

/**
 * A particle system as one instances node.
 * @param {import('../core/nodes.js').CommonProps & ParticleOptions} options
 * @returns {Node}
 */
export function particles({
  base, rate = 0, start = 0, end = Infinity, bursts = [], life = 1, origin = [0, 0], area, speed = 100,
  angle = [0, 360], gravity = [0, 0], drag = 0, rotation = 0, spin = 0, align = false, scale = 1, grow, opacity,
  turbulence, colors, color, seed = 0, ...props
}) {
  if (!isNode(base)) throw new TypeError('particles: base must be a node')
  if (!(rate >= 0 && rate !== Infinity)) throw new RangeError(`particles: rate must be 0 or a positive number per second, got ${rate}`)
  if (!(drag >= 0)) throw new RangeError(`particles: drag must be 0 or more, got ${drag}`)
  for (const [name, range] of Object.entries({ life, speed, angle, rotation, spin, scale })) checkRange(range, name)
  const maxLife = typeof life === 'number' ? life : Math.max(life[0], life[1])
  if (!(maxLife > 0)) throw new RangeError('particles: life must be above 0')
  bursts.forEach((b, i) => {
    if (!Number.isFinite(b.at) || !(Number.isInteger(b.count) && b.count >= 0)) throw new TypeError(`particles: burst ${i} needs a time at and a whole count`)
  })
  if (colors === undefined && color !== undefined) throw new TypeError('particles: color picks from colors, so give colors too')
  const s = seedOf(seed)
  const [gx, gy] = gravity
  const wander = turbulence ? { amount: turbulence.amount, freq: turbulence.freq ?? 1, options: { seed } } : null
  const shades = colors?.length ?? 0

  /**
   * Writes one particle into out at slot n if it is alive, and returns the next free slot.
   * @param {Float32Array} out @param {number} n @param {number} source 0 for the stream, burst index + 1 otherwise
   * @param {number} index @param {number} born @param {number} t
   */
  const emit = (out, n, source, index, born, t) => {
    const key = mixWord(mixWord(s, source), index)
    /** @param {number} channel */
    const r = channel => finish(mixWord(key, channel)) / TWO_32
    const age = t - born
    const span = pick(life, r(0))
    if (age < -BIRTH_EPSILON || age >= span) return n
    const u = clamp(age / span)
    const fade = opacity ? opacity(u) : 1
    if (!(fade > 0)) return n

    const [ox, oy] = at(origin, born)
    let x0 = ox
    let y0 = oy
    if (area && 'radius' in area) {
      const a = r(1) * 2 * Math.PI
      const d = area.radius * Math.sqrt(r(2))
      x0 += d * Math.cos(a)
      y0 += d * Math.sin(a)
    } else if (area) {
      x0 += (r(1) - 0.5) * area.w
      y0 += (r(2) - 0.5) * area.h
    }
    const direction = (pick(angle, r(3)) * Math.PI) / 180
    const v = pick(speed, r(4))
    const vx0 = v * Math.cos(direction)
    const vy0 = v * Math.sin(direction)
    let x
    let y
    let vx
    let vy
    if (drag === 0) {
      x = x0 + vx0 * age + 0.5 * gx * age * age
      y = y0 + vy0 * age + 0.5 * gy * age * age
      vx = vx0 + gx * age
      vy = vy0 + gy * age
    } else {
      // v(age) = g/k + (v0 - g/k) e^(-k age), and x is its integral.
      const e = Math.exp(-drag * age)
      const tx = gx / drag
      const ty = gy / drag
      x = x0 + tx * age + ((vx0 - tx) * (1 - e)) / drag
      y = y0 + ty * age + ((vy0 - ty) * (1 - e)) / drag
      vx = tx + (vx0 - tx) * e
      vy = ty + (vy0 - ty) * e
    }
    if (wander) {
      const ramp = Math.min(1, age * wander.freq)
      const lane = (source * 7919 + index) * 0.618
      x += wander.amount * ramp * noise.simplex2(age * wander.freq, lane, wander.options)
      y += wander.amount * ramp * noise.simplex2(age * wander.freq, lane + 57.3, wander.options)
    }
    let turn = pick(rotation, r(5)) + pick(spin, r(6)) * age
    if (align) turn += (Math.atan2(vy, vx) * 180) / Math.PI
    const size = pick(scale, r(7)) * (grow ? grow(u) : 1)

    const k = n * STRIDE
    out[k] = x
    out[k + 1] = y
    out[k + 2] = turn
    out[k + 3] = size
    out[k + 4] = size
    out[k + 5] = clamp(fade)
    out[k + 6] = shades === 0 ? -1 : color ? clamp(Math.floor(color(u, r(8))), 0, shades - 1) : Math.floor(r(8) * shades)
    return n + 1
  }

  /** @param {number} t */
  const data = t => {
    // Stream particle k is born at start + k / rate; only those born within the longest life before t can be alive.
    let first = 0
    let last = -1
    if (rate > 0 && t >= start - BIRTH_EPSILON) {
      first = Math.max(0, Math.ceil((t - maxLife - start) * rate - BIRTH_EPSILON))
      last = Math.floor((Math.min(t, end) - start) * rate + BIRTH_EPSILON)
      if (start + last / rate >= end) last--
    }
    let capacity = Math.max(0, last - first + 1)
    for (const b of bursts) if (b.at <= t + BIRTH_EPSILON && t - b.at < maxLife) capacity += b.count
    const out = new Float32Array(capacity * STRIDE)
    let n = 0
    for (let k = first; k <= last; k++) n = emit(out, n, 0, k, start + k / rate, t)
    bursts.forEach((b, j) => {
      if (b.at > t + BIRTH_EPSILON || t - b.at >= maxLife) return
      for (let m = 0; m < b.count; m++) n = emit(out, n, j + 1, m, b.at, t)
    })
    return out.subarray(0, n * STRIDE)
  }

  return instances({ ...props, base, data, ...(colors ? { colors } : {}) })
}
