import { mixWord, finish, seedOf } from './rand.js'

// Only +, -, *, /, floor and integer hashing below, so results match on every machine. The skew factors are written
// out instead of computed with Math.sqrt for the same reason.
const F2 = 0.36602540378443865
const G2 = 0.21132486540518713
const F3 = 1 / 3
const G3 = 1 / 6
const F4 = 0.30901699437494745
const G4 = 0.1381966011250105

// Scale each kind into -1..1 from its measured peak, less 0.2%.
const NORM2 = 70
const NORM3 = 76.7
const NORM4 = 62.6
const NORM_LOOP = 0.989

const GRAD2 = new Int8Array([1, 1, -1, 1, 1, -1, -1, -1, 1, 0, -1, 0, 1, 0, -1, 0, 0, 1, 0, -1, 0, 1, 0, -1])
const GRAD3 = new Int8Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1,
])
const GRAD4 = new Int8Array([
  0, 1, 1, 1, 0, 1, 1, -1, 0, 1, -1, 1, 0, 1, -1, -1, 0, -1, 1, 1, 0, -1, 1, -1, 0, -1, -1, 1, 0, -1, -1, -1,
  1, 0, 1, 1, 1, 0, 1, -1, 1, 0, -1, 1, 1, 0, -1, -1, -1, 0, 1, 1, -1, 0, 1, -1, -1, 0, -1, 1, -1, 0, -1, -1,
  1, 1, 0, 1, 1, 1, 0, -1, 1, -1, 0, 1, 1, -1, 0, -1, -1, 1, 0, 1, -1, 1, 0, -1, -1, -1, 0, 1, -1, -1, 0, -1,
  1, 1, 1, 0, 1, 1, -1, 0, 1, -1, 1, 0, 1, -1, -1, 0, -1, 1, 1, 0, -1, 1, -1, 0, -1, -1, 1, 0, -1, -1, -1, 0,
])

// Gradient noise is 0 at every lattice point, which gives 1D noise a zero at every whole x: a beat the eye catches.
// 1D noise therefore reads 2D noise along y = 0.5, a line that never meets a lattice point of the skewed grid.
const LINE_Y = 0.5
// Each fbm layer is shifted so the layers' lattices never line up and share their zeros.
const OCTAVE_SHIFT = 17.31
// Keeps loop2(0, 0, t) off the lattice, where it would be 0 once per cell.
const LOOP_SHIFT_X = 0.371
const LOOP_SHIFT_Y = 0.713

/** @param {number} s @param {number} i @param {number} j */
const hash2 = (s, i, j) => finish(mixWord(mixWord(s, i), j))
/** @param {number} s @param {number} i @param {number} j @param {number} k */
const hash3 = (s, i, j, k) => finish(mixWord(mixWord(mixWord(s, i), j), k))
/** @param {number} s @param {number} i @param {number} j @param {number} k @param {number} l */
const hash4 = (s, i, j, k, l) => finish(mixWord(mixWord(mixWord(mixWord(s, i), j), k), l))

/** @param {number} x @param {number} y @param {number} s */
function simplex2Raw(x, y, s) {
  const skew = (x + y) * F2
  const i = Math.floor(x + skew)
  const j = Math.floor(y + skew)
  const unskew = (i + j) * G2
  const x0 = x - i + unskew
  const y0 = y - j + unskew
  const i1 = x0 > y0 ? 1 : 0
  const j1 = 1 - i1
  const x1 = x0 - i1 + G2
  const y1 = y0 - j1 + G2
  const x2 = x0 - 1 + 2 * G2
  const y2 = y0 - 1 + 2 * G2
  let n = 0
  let t = 0.5 - x0 * x0 - y0 * y0
  if (t > 0) {
    const g = (hash2(s, i, j) % 12) * 2
    t *= t
    n += t * t * (GRAD2[g] * x0 + GRAD2[g + 1] * y0)
  }
  t = 0.5 - x1 * x1 - y1 * y1
  if (t > 0) {
    const g = (hash2(s, i + i1, j + j1) % 12) * 2
    t *= t
    n += t * t * (GRAD2[g] * x1 + GRAD2[g + 1] * y1)
  }
  t = 0.5 - x2 * x2 - y2 * y2
  if (t > 0) {
    const g = (hash2(s, i + 1, j + 1) % 12) * 2
    t *= t
    n += t * t * (GRAD2[g] * x2 + GRAD2[g + 1] * y2)
  }
  return n
}

/**
 * @param {number} s @param {number} i @param {number} j @param {number} k
 * @param {number} x @param {number} y @param {number} z
 */
function corner3(s, i, j, k, x, y, z) {
  let t = 0.5 - x * x - y * y - z * z
  if (t <= 0) return 0
  const g = (hash3(s, i, j, k) % 12) * 3
  t *= t
  return t * t * (GRAD3[g] * x + GRAD3[g + 1] * y + GRAD3[g + 2] * z)
}

/** @param {number} x @param {number} y @param {number} z @param {number} s */
function simplex3Raw(x, y, z, s) {
  const skew = (x + y + z) * F3
  const i = Math.floor(x + skew)
  const j = Math.floor(y + skew)
  const k = Math.floor(z + skew)
  const unskew = (i + j + k) * G3
  const x0 = x - i + unskew
  const y0 = y - j + unskew
  const z0 = z - k + unskew
  let i1, j1, k1, i2, j2, k2
  if (x0 >= y0) {
    if (y0 >= z0) (i1 = 1), (j1 = 0), (k1 = 0), (i2 = 1), (j2 = 1), (k2 = 0)
    else if (x0 >= z0) (i1 = 1), (j1 = 0), (k1 = 0), (i2 = 1), (j2 = 0), (k2 = 1)
    else (i1 = 0), (j1 = 0), (k1 = 1), (i2 = 1), (j2 = 0), (k2 = 1)
  } else if (y0 < z0) (i1 = 0), (j1 = 0), (k1 = 1), (i2 = 0), (j2 = 1), (k2 = 1)
  else if (x0 < z0) (i1 = 0), (j1 = 1), (k1 = 0), (i2 = 0), (j2 = 1), (k2 = 1)
  else (i1 = 0), (j1 = 1), (k1 = 0), (i2 = 1), (j2 = 1), (k2 = 0)
  return (
    corner3(s, i, j, k, x0, y0, z0) +
    corner3(s, i + i1, j + j1, k + k1, x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3) +
    corner3(s, i + i2, j + j2, k + k2, x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3) +
    corner3(s, i + 1, j + 1, k + 1, x0 - 1 + 3 * G3, y0 - 1 + 3 * G3, z0 - 1 + 3 * G3)
  )
}

/**
 * @param {number} s @param {number} i @param {number} j @param {number} k @param {number} l
 * @param {number} x @param {number} y @param {number} z @param {number} w
 */
function corner4(s, i, j, k, l, x, y, z, w) {
  let t = 0.5 - x * x - y * y - z * z - w * w
  if (t <= 0) return 0
  const g = (hash4(s, i, j, k, l) & 31) * 4
  t *= t
  return t * t * (GRAD4[g] * x + GRAD4[g + 1] * y + GRAD4[g + 2] * z + GRAD4[g + 3] * w)
}

/** @param {number} x @param {number} y @param {number} z @param {number} w @param {number} s */
function simplex4Raw(x, y, z, w, s) {
  const skew = (x + y + z + w) * F4
  const i = Math.floor(x + skew)
  const j = Math.floor(y + skew)
  const k = Math.floor(z + skew)
  const l = Math.floor(w + skew)
  const unskew = (i + j + k + l) * G4
  const x0 = x - i + unskew
  const y0 = y - j + unskew
  const z0 = z - k + unskew
  const w0 = w - l + unskew
  // Rank the coordinates to find which simplex of the hypercube holds the point.
  let rx = 0
  let ry = 0
  let rz = 0
  let rw = 0
  if (x0 > y0) rx++
  else ry++
  if (x0 > z0) rx++
  else rz++
  if (x0 > w0) rx++
  else rw++
  if (y0 > z0) ry++
  else rz++
  if (y0 > w0) ry++
  else rw++
  if (z0 > w0) rz++
  else rw++
  let sum = corner4(s, i, j, k, l, x0, y0, z0, w0)
  for (let c = 1; c <= 3; c++) {
    const di = rx >= 4 - c ? 1 : 0
    const dj = ry >= 4 - c ? 1 : 0
    const dk = rz >= 4 - c ? 1 : 0
    const dl = rw >= 4 - c ? 1 : 0
    const o = c * G4
    sum += corner4(s, i + di, j + dj, k + dk, l + dl, x0 - di + o, y0 - dj + o, z0 - dk + o, w0 - dl + o)
  }
  return sum + corner4(s, i + 1, j + 1, k + 1, l + 1, x0 - 1 + 4 * G4, y0 - 1 + 4 * G4, z0 - 1 + 4 * G4, w0 - 1 + 4 * G4)
}

/** @param {number} t */
const fade = t => t * t * t * (t * (t * 6 - 15) + 10)

/** @param {number} h @param {number} x @param {number} y @param {number} z */
function dot3(h, x, y, z) {
  const g = (h % 12) * 3
  return GRAD3[g] * x + GRAD3[g + 1] * y + GRAD3[g + 2] * z
}

/**
 * Gradient noise whose third axis repeats every `period` cells, so it loops without any sin or cos.
 * @param {number} x @param {number} y @param {number} z @param {number} s @param {number} period A whole number.
 */
function periodic3Raw(x, y, z, s, period) {
  const X = Math.floor(x)
  const Y = Math.floor(y)
  const Z = Math.floor(z)
  const fx = x - X
  const fy = y - Y
  const fz = z - Z
  const z0 = ((Z % period) + period) % period
  const z1 = (z0 + 1) % period
  const n000 = dot3(hash3(s, X, Y, z0), fx, fy, fz)
  const n100 = dot3(hash3(s, X + 1, Y, z0), fx - 1, fy, fz)
  const n010 = dot3(hash3(s, X, Y + 1, z0), fx, fy - 1, fz)
  const n110 = dot3(hash3(s, X + 1, Y + 1, z0), fx - 1, fy - 1, fz)
  const n001 = dot3(hash3(s, X, Y, z1), fx, fy, fz - 1)
  const n101 = dot3(hash3(s, X + 1, Y, z1), fx - 1, fy, fz - 1)
  const n011 = dot3(hash3(s, X, Y + 1, z1), fx, fy - 1, fz - 1)
  const n111 = dot3(hash3(s, X + 1, Y + 1, z1), fx - 1, fy - 1, fz - 1)
  const u = fade(fx)
  const v = fade(fy)
  const w = fade(fz)
  const a = n000 + u * (n100 - n000)
  const b = n010 + u * (n110 - n010)
  const c = n001 + u * (n101 - n001)
  const d = n011 + u * (n111 - n011)
  const near = a + v * (b - a)
  return near + w * (c + v * (d - c) - near)
}

/**
 * @typedef {object} NoiseOptions
 * @property {string | number} [seed] Defaults to 0.
 */

/**
 * @typedef {object} FbmOptions
 * @property {string | number} [seed] Defaults to 0.
 * @property {number} [octaves] Layers of detail; defaults to 4.
 * @property {number} [lacunarity] Frequency step between layers; defaults to 2.
 * @property {number} [gain] Amplitude step between layers; defaults to 0.5.
 */

/**
 * @typedef {object} LoopOptions
 * @property {number} period Seconds after which the noise repeats exactly.
 * @property {number} [freq] Changes per second along t; rounded so a whole number fits in one period. Defaults to 1.
 * @property {string | number} [seed] Defaults to 0.
 */

/** @type {FbmOptions} */
const NO_OPTIONS = Object.freeze({})

// Loops almost always pass the same seed, so remembering the last one skips most seed hashing.
/** @type {string | number} */
let lastSeed = 0
let lastSeedHash = seedOf(0)

/** @param {string | number | undefined} seed */
function seedHash(seed = 0) {
  if (seed !== lastSeed) {
    lastSeedHash = seedOf(seed)
    lastSeed = seed
  }
  return lastSeedHash
}

/** @param {number} base @param {number} octave */
const octaveSeed = (base, octave) => (octave === 0 ? base : finish(mixWord(base, octave)))

/** @param {number} octaves @param {string} name */
function checkOctaves(octaves, name) {
  if (!(octaves >= 1)) throw new RangeError(`noise.${name}: octaves must be 1 or more, got ${octaves}`)
}

/**
 * Seeded noise. simplex1 to simplex4 return about -1..1 and are smooth. fbm1 to fbm4 add finer layers of the same
 * noise for natural detail. loop2 repeats exactly every `period` seconds along t.
 */
export const noise = Object.freeze({
  /** @param {number} x @param {NoiseOptions} [options] */
  simplex1: (x, options) => simplex2Raw(x, LINE_Y, seedHash(options?.seed)) * NORM2,
  /** @param {number} x @param {number} y @param {NoiseOptions} [options] */
  simplex2: (x, y, options) => simplex2Raw(x, y, seedHash(options?.seed)) * NORM2,
  /** @param {number} x @param {number} y @param {number} z @param {NoiseOptions} [options] */
  simplex3: (x, y, z, options) => simplex3Raw(x, y, z, seedHash(options?.seed)) * NORM3,
  /** @param {number} x @param {number} y @param {number} z @param {number} w @param {NoiseOptions} [options] */
  simplex4: (x, y, z, w, options) => simplex4Raw(x, y, z, w, seedHash(options?.seed)) * NORM4,

  /** @param {number} x @param {FbmOptions} [options] */
  fbm1(x, options = NO_OPTIONS) {
    const { octaves = 4, lacunarity = 2, gain = 0.5, seed = 0 } = options
    checkOctaves(octaves, 'fbm1')
    const base = seedHash(seed)
    let sum = 0
    let norm = 0
    for (let o = 0, amp = 1, f = 1; o < octaves; o++, amp *= gain, f *= lacunarity) {
      sum += amp * simplex2Raw(x * f + o * OCTAVE_SHIFT, LINE_Y, octaveSeed(base, o))
      norm += amp
    }
    return (sum / norm) * NORM2
  },
  /** @param {number} x @param {number} y @param {FbmOptions} [options] */
  fbm2(x, y, options = NO_OPTIONS) {
    const { octaves = 4, lacunarity = 2, gain = 0.5, seed = 0 } = options
    checkOctaves(octaves, 'fbm2')
    const base = seedHash(seed)
    let sum = 0
    let norm = 0
    for (let o = 0, amp = 1, f = 1; o < octaves; o++, amp *= gain, f *= lacunarity) {
      const shift = o * OCTAVE_SHIFT
      sum += amp * simplex2Raw(x * f + shift, y * f + shift, octaveSeed(base, o))
      norm += amp
    }
    return (sum / norm) * NORM2
  },
  /** @param {number} x @param {number} y @param {number} z @param {FbmOptions} [options] */
  fbm3(x, y, z, options = NO_OPTIONS) {
    const { octaves = 4, lacunarity = 2, gain = 0.5, seed = 0 } = options
    checkOctaves(octaves, 'fbm3')
    const base = seedHash(seed)
    let sum = 0
    let norm = 0
    for (let o = 0, amp = 1, f = 1; o < octaves; o++, amp *= gain, f *= lacunarity) {
      const shift = o * OCTAVE_SHIFT
      sum += amp * simplex3Raw(x * f + shift, y * f + shift, z * f + shift, octaveSeed(base, o))
      norm += amp
    }
    return (sum / norm) * NORM3
  },
  /** @param {number} x @param {number} y @param {number} z @param {number} w @param {FbmOptions} [options] */
  fbm4(x, y, z, w, options = NO_OPTIONS) {
    const { octaves = 4, lacunarity = 2, gain = 0.5, seed = 0 } = options
    checkOctaves(octaves, 'fbm4')
    const base = seedHash(seed)
    let sum = 0
    let norm = 0
    for (let o = 0, amp = 1, f = 1; o < octaves; o++, amp *= gain, f *= lacunarity) {
      const shift = o * OCTAVE_SHIFT
      sum += amp * simplex4Raw(x * f + shift, y * f + shift, z * f + shift, w * f + shift, octaveSeed(base, o))
      norm += amp
    }
    return (sum / norm) * NORM4
  },

  /**
   * Noise over x and y that changes with t and repeats exactly every `period` seconds, for seamless loops.
   * @param {number} x @param {number} y @param {number} t @param {LoopOptions} options
   */
  loop2(x, y, t, options) {
    const { period, freq = 1, seed = 0 } = options
    if (!(period > 0) || period === Infinity) {
      throw new RangeError(`noise.loop2: period must be a positive number of seconds, got ${period}`)
    }
    const cells = Math.max(1, Math.round(period * freq))
    return periodic3Raw(x + LOOP_SHIFT_X, y + LOOP_SHIFT_Y, (t / period) * cells, seedHash(seed), cells) * NORM_LOOP
  },
})
