// Elementary functions built from + - * / and sqrt only. IEEE 754 rounds those the same everywhere, while Math.sin,
// Math.exp and the rest differ between JavaScript engines in the last bits, enough to split a simulation apart.

// pi/2 split into parts with trailing zero bits, so k times each part is exact for |k| < 2^20 (Cody and Waite).
const PIO2_1 = 1.5707963267341256
const PIO2_2 = 6.077100506303966e-11
const PIO2_3 = 2.0222662487959506e-21
const INV_PIO2 = 0.6366197723675814
const PIO2 = 1.5707963267948966
const PIO2_LO = 6.123233995736766e-17
const PIO4 = 0.7853981633974483
const PIO4_LO = 3.061616997868383e-17
const PI = 3.141592653589793
const PI_LO = 1.2246467991473532e-16
// ln 2 split the same way, exact times k for |k| < 2^21.
const LN2 = 0.6931471805599453
const LN2_HI = 0.6931471806019545
const LN2_LO = -4.2009150726810846e-11
const INV_LN2 = 1.4426950408889634
const LN10 = 2.302585092994046
const SQRT2 = 1.4142135623730951
const TAN_PI_8 = 0.41421356237309503

const bits = new DataView(new ArrayBuffer(8))

/** 2^k as an exact double, for k from -1022 to 1023. @param {number} k */
function pow2(k) {
  bits.setUint32(0, (k + 1023) << 20)
  bits.setUint32(4, 0)
  return bits.getFloat64(0)
}

/** Taylor coefficients 1 / n!, from 0! up. */
const FACT = Array.from({ length: 22 }, (_, n) => {
  let f = 1
  for (let i = 2; i <= n; i++) f *= i
  return 1 / f
})

/**
 * Sine of r with |r| <= pi/4: r + r z (c1 + c2 z + ...) with z = r^2 and Taylor coefficients up to r^17.
 * @param {number} r
 */
function kernelSin(r) {
  const z = r * r
  let p = 0
  for (let k = 8; k >= 1; k--) p = p * z + (k % 2 ? -FACT[2 * k + 1] : FACT[2 * k + 1])
  return r + r * z * p
}

/** Cosine of r with |r| <= pi/4, up to r^16. @param {number} r */
function kernelCos(r) {
  const z = r * r
  let p = 0
  for (let k = 8; k >= 1; k--) p = p * z + (k % 2 ? -FACT[2 * k] : FACT[2 * k])
  return 1 + z * p
}

/**
 * x reduced to r in [-pi/4, pi/4] with x = r + q * pi/2.
 * @param {number} x
 * @returns {[number, number]} r and q mod 4.
 */
function reduce(x) {
  const k = Math.floor(x * INV_PIO2 + 0.5)
  const r = x - k * PIO2_1 - k * PIO2_2 - k * PIO2_3
  return [r, ((k % 4) + 4) % 4]
}

/** @param {number} x */
function sin(x) {
  if (!Number.isFinite(x)) return NaN
  if (Math.abs(x) < 1e-9) return x
  const [r, q] = reduce(x)
  if (q === 0) return kernelSin(r)
  if (q === 1) return kernelCos(r)
  if (q === 2) return -kernelSin(r)
  return -kernelCos(r)
}

/** @param {number} x */
function cos(x) {
  if (!Number.isFinite(x)) return NaN
  const [r, q] = reduce(x)
  if (q === 0) return kernelCos(r)
  if (q === 1) return -kernelSin(r)
  if (q === 2) return -kernelCos(r)
  return kernelSin(r)
}

/** @param {number} x */
function tan(x) {
  if (!Number.isFinite(x)) return NaN
  const [r, q] = reduce(x)
  const s = kernelSin(r)
  const c = kernelCos(r)
  return q % 2 === 0 ? s / c : -c / s
}

/** @param {number} x */
function exp(x) {
  if (Number.isNaN(x)) return NaN
  if (x > 709.782712893384) return Infinity
  if (x < -745.1332191019412) return 0
  if (Math.abs(x) < 1e-300) return 1 + x
  const k = Math.floor(x * INV_LN2 + 0.5)
  const r = x - k * LN2_HI - k * LN2_LO
  let p = FACT[13]
  for (let n = 12; n >= 0; n--) p = p * r + FACT[n]
  // Scaling in two steps keeps results near the bottom of the range from underflowing early.
  if (k < -1021) return p * pow2(k + 60) * pow2(-60)
  if (k > 1023) return p * pow2(k - 1) * 2
  return p * pow2(k)
}

/** @param {number} x */
function log(x) {
  if (Number.isNaN(x) || x < 0) return NaN
  if (x === 0) return -Infinity
  if (x === Infinity) return Infinity
  let e = 0
  let m = x
  if (m < 2.2250738585072014e-308) {
    m *= 18014398509481984
    e -= 54
  }
  bits.setFloat64(0, m)
  const hi = bits.getUint32(0)
  e += ((hi >>> 20) & 0x7ff) - 1023
  bits.setUint32(0, (hi & 0x800fffff) | (1023 << 20))
  m = bits.getFloat64(0)
  if (m > SQRT2) {
    m /= 2
    e += 1
  }
  // log(m) = 2 atanh(s) with s = (m - 1) / (m + 1), |s| <= 0.1716.
  const f = m - 1
  const s = f / (2 + f)
  const z = s * s
  let p = 0
  for (let n = 25; n >= 3; n -= 2) p = (p + 1 / n) * z
  const logm = 2 * s + 2 * s * p
  return e * LN2_HI + (logm + e * LN2_LO)
}

/** @param {number} x @param {number} y */
function pow(x, y) {
  if (y === 0) return 1
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN
  if (Number.isInteger(y) && Math.abs(y) <= 2 ** 31) {
    // Square and multiply: the same sequence of roundings on every machine.
    let n = Math.abs(y)
    let base = x
    let out = 1
    while (n > 0) {
      if (n % 2 === 1) out *= base
      base *= base
      n = Math.floor(n / 2)
    }
    return y < 0 ? 1 / out : out
  }
  if (x < 0) return NaN
  if (x === 0) return y > 0 ? 0 : Infinity
  return exp(y * log(x))
}

/** atan for 0 <= x <= tan(pi/8) by its series. @param {number} x */
function kernelAtan(x) {
  const z = x * x
  let p = 0
  for (let n = 45; n >= 3; n -= 2) p = (((n - 1) / 2) % 2 ? -1 / n : 1 / n) + p * z
  return x + x * z * p
}

/** @param {number} x */
function atan(x) {
  if (Number.isNaN(x)) return NaN
  const sign = x < 0 ? -1 : 1
  let a = Math.abs(x)
  if (a === Infinity) return sign * PIO2
  let base = 0
  let lo = 0
  let flip = false
  if (a > 1) {
    a = 1 / a
    flip = true
  }
  if (a > TAN_PI_8) {
    a = (a - 1) / (a + 1)
    base = PIO4
    lo = PIO4_LO
  }
  let r = base + (kernelAtan(a) + lo)
  if (flip) r = PIO2 - r + PIO2_LO
  return sign * r
}

/** @param {number} y @param {number} x */
function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN
  if (y === 0) {
    if (x > 0 || Object.is(x, 0)) return y
    return Object.is(y, -0) ? -PI : PI
  }
  if (x === 0) return y > 0 ? PIO2 : -PIO2
  if (x === Infinity) return y === Infinity ? PIO4 : y === -Infinity ? -PIO4 : y > 0 ? 0 : -0
  if (x === -Infinity) return y === Infinity ? 3 * PIO4 : y === -Infinity ? -3 * PIO4 : y > 0 ? PI : -PI
  if (y === Infinity) return PIO2
  if (y === -Infinity) return -PIO2
  const a = atan(Math.abs(y / x))
  if (x > 0) return y > 0 ? a : -a
  return y > 0 ? PI - a + PI_LO : -(PI - a + PI_LO)
}

/** @param {number} x */
const asin = x => (Math.abs(x) > 1 ? NaN : atan2(x, Math.sqrt((1 - x) * (1 + x))))

/** @param {number} x */
const acos = x => (Math.abs(x) > 1 ? NaN : atan2(Math.sqrt((1 - x) * (1 + x)), x))

/**
 * Elementary functions that give bit-identical results on every machine and JavaScript engine, for simulations whose
 * state must hash the same everywhere. They agree with Math to within a few units in the last place.
 */
export const dmath = Object.freeze({
  PI,
  sin,
  cos,
  tan,
  atan,
  atan2,
  asin,
  acos,
  exp,
  log,
  /** @param {number} x */
  log2: x => log(x) / LN2,
  /** @param {number} x */
  log10: x => log(x) / LN10,
  pow,
  /** IEEE 754 requires sqrt to be correctly rounded, so the built-in one is already exact everywhere. */
  sqrt: Math.sqrt,
  /** Unlike Math.hypot, which engines approximate differently. @param {number} x @param {number} y */
  hypot: (x, y) => Math.sqrt(x * x + y * y),
  /** @param {number} x */
  sinh: x => (exp(x) - exp(-x)) / 2,
  /** @param {number} x */
  cosh: x => (exp(x) + exp(-x)) / 2,
  /** @param {number} x */
  tanh: x => {
    if (x > 20) return 1
    if (x < -20) return -1
    const e = exp(2 * x)
    return (e - 1) / (e + 1)
  },
})
