const { sqrt, exp, cos, sin, log, abs } = Math

/** The spring counts as settled once it stays within this distance of 1. */
const SETTLED = 0.001

/**
 * @typedef {object} PhysicalSpring
 * @property {number} [stiffness] Defaults to 100.
 * @property {number} [damping] Defaults to 10. 0 never settles.
 * @property {number} [mass] Defaults to 1.
 * @property {number} [velocity] Start velocity in units per second, where the whole move is 1 unit.
 */

/**
 * @typedef {object} TimedSpring
 * @property {number} [duration] Seconds until it settles; defaults to 0.5.
 * @property {number} [bounce] 0 (no overshoot, the default) up to but not including 1 (very bouncy).
 */

/**
 * @typedef {((t: number) => number) & { readonly duration: number }} Spring
 */

/**
 * Solves the damped spring from 0 to 1 in closed form. Returns the offset from 1 and an upper bound of its size
 * that only decreases once past its peak, used to find the settle time.
 * @param {number} w0 Natural frequency in radians per second.
 * @param {number} zeta Damping ratio.
 * @param {number} v0 Start velocity.
 * @returns {{ offset: (t: number) => number, bound: (t: number) => number, settle?: number }}
 */
function solve(w0, zeta, v0) {
  if (zeta === 0) {
    const b = v0 / w0
    return { offset: t => -cos(w0 * t) + b * sin(w0 * t), bound: () => Infinity, settle: Infinity }
  }
  if (abs(zeta - 1) < 1e-9) {
    const b = v0 - w0
    return { offset: t => exp(-w0 * t) * (b * t - 1), bound: t => exp(-w0 * t) * (1 + abs(b) * t) }
  }
  if (zeta < 1) {
    const wd = w0 * sqrt(1 - zeta * zeta)
    const decay = zeta * w0
    const b = (v0 - decay) / wd
    const amplitude = sqrt(1 + b * b)
    return {
      offset: t => exp(-decay * t) * (b * sin(wd * t) - cos(wd * t)),
      bound: t => amplitude * exp(-decay * t),
      settle: Math.max(0, log(amplitude / SETTLED) / decay),
    }
  }
  const r = sqrt(zeta * zeta - 1)
  const s1 = -w0 * (zeta - r)
  const s2 = -w0 * (zeta + r)
  const c2 = (v0 + s1) / (s2 - s1)
  const c1 = -1 - c2
  return {
    offset: t => c1 * exp(s1 * t) + c2 * exp(s2 * t),
    bound: t => abs(c1) * exp(s1 * t) + abs(c2) * exp(s2 * t),
  }
}

/**
 * First time after which bound(t) stays within SETTLED. Each bound starts at 1 or more, rises at most once and then
 * decays, so it is above SETTLED on one interval from 0 and bisection finds that interval's end.
 * @param {(t: number) => number} bound
 * @param {number} w0
 */
function settleTime(bound, w0) {
  let hi = 1 / w0
  while (bound(hi) > SETTLED) hi *= 2
  let lo = 0
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (bound(mid) > SETTLED) lo = mid
    else hi = mid
  }
  return hi
}

/**
 * A damped spring from 0 to 1 in closed form, so any frame can be computed on its own. Before t = 0 it is 0, and from
 * its `duration` on it is exactly 1.
 *
 * Pass either `duration` and `bounce`, or the physical `stiffness`, `damping`, `mass` and `velocity`.
 * With `duration`, the returned spring's `duration` equals it.
 * @param {PhysicalSpring & TimedSpring} [options]
 * @returns {Spring}
 */
export function spring(options = {}) {
  const timed = options.duration !== undefined || options.bounce !== undefined
  const physical =
    options.stiffness !== undefined || options.damping !== undefined || options.mass !== undefined || options.velocity !== undefined
  if (timed && physical) {
    throw new TypeError('spring: pass either duration and bounce, or stiffness, damping, mass and velocity, not both')
  }

  let w0
  let zeta
  let v0 = 0
  /** @type {number | undefined} */
  let duration
  if (timed) {
    const { duration: d = 0.5, bounce = 0 } = options
    if (!(d > 0) || d === Infinity) throw new RangeError(`spring: duration must be a positive number of seconds, got ${d}`)
    if (!(bounce >= 0 && bounce < 1)) throw new RangeError(`spring: bounce must be at least 0 and below 1, got ${bounce}`)
    zeta = 1 - bounce
    // With no start velocity the settle time scales as 1 / w0, so solve once at w0 = 1 and rescale.
    const unit = solve(1, zeta, 0)
    w0 = (unit.settle ?? settleTime(unit.bound, 1)) / d
    duration = d
  } else {
    const { stiffness = 100, damping = 10, mass = 1, velocity = 0 } = options
    if (!(stiffness > 0) || !(mass > 0) || !(damping >= 0) || !Number.isFinite(velocity)) {
      throw new RangeError('spring: stiffness and mass must be above 0, damping at least 0 and velocity finite')
    }
    w0 = sqrt(stiffness / mass)
    zeta = damping / (2 * sqrt(stiffness * mass))
    v0 = velocity
  }

  const { offset, bound, settle } = solve(w0, zeta, v0)
  duration ??= settle ?? settleTime(bound, w0)
  const end = duration

  /** @param {number} t */
  const value = t => (t <= 0 ? 0 : t >= end ? 1 : 1 + offset(t))
  return /** @type {Spring} */ (Object.defineProperty(value, 'duration', { value: end, enumerable: true }))
}
