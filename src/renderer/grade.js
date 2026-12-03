// Colour grading shared by the renderers. Every colour effect becomes a colour matrix, a table per channel, a 3D LUT
// or a key; the Canvas 2D renderer applies them to pixels with the functions below, and the WebGL2 shaders and SVG
// filters compute the same sums.
import { parse, toOklab } from '../addons/color.js'

/** @typedef {import('../core/scene.js').ResolvedEffect} ResolvedEffect */
/**
 * A LUT read from a .cube file: `size` samples per axis over min..max, RGB triples with red changing fastest.
 * @typedef {{ type: '1d' | '3d', size: number, min: readonly number[], max: readonly number[], data: Float32Array }} Cube
 */

// Rec. 709 luma, the weights SVG's saturate and luminanceToAlpha use.
const LR = 0.2126
const LG = 0.7152
const LB = 0.0722

/** Effects that reduce to a colour matrix. */
export const MATRIX_EFFECTS = new Set(['adjust', 'tint', 'colorize', 'colorMatrix'])
/** Effects that reduce to a table per channel. */
export const TABLE_EFFECTS = new Set(['levels', 'curves'])

/** @returns {number[]} */
const identity = () => [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]

/**
 * `next` after `first`, both 4 by 5 matrices in feColorMatrix order (rows r, g, b, a; columns r, g, b, a, offset).
 * @param {number[]} first @param {number[]} next
 */
function then(first, next) {
  const out = new Array(20).fill(0)
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 5; col++) {
      let sum = col === 4 ? next[row * 5 + 4] : 0
      for (let k = 0; k < 4; k++) sum += next[row * 5 + k] * first[k * 5 + col]
      out[row * 5 + col] = sum
    }
  }
  return out
}

/** @param {number} r @param {number} g @param {number} b @param {number} [offset] */
const diagonal = (r, g, b, offset = 0) => [r, 0, 0, 0, offset, 0, g, 0, 0, offset, 0, 0, b, 0, offset, 0, 0, 0, 1, 0]

/** Saturation around Rec. 709 luma: 0 is grey, 1 unchanged. @param {number} s */
function saturation(s) {
  return [
    LR + (1 - LR) * s, LG - LG * s, LB - LB * s, 0, 0,
    LR - LR * s, LG + (1 - LG) * s, LB - LB * s, 0, 0,
    LR - LR * s, LG - LG * s, LB + (1 - LB) * s, 0, 0,
    0, 0, 0, 1, 0,
  ]
}

/** A turn of the hue by `degrees`, with the coefficients of SVG's hueRotate so every renderer agrees. @param {number} degrees */
function hueTurn(degrees) {
  const a = (degrees * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0, 0,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0, 0,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0, 0,
    0, 0, 0, 1, 0,
  ]
}

/** @param {string} css @param {string} what */
function rgbaOf(css, what) {
  try {
    return parse(css)
  } catch {
    throw new TypeError(`${what}: cannot read the colour "${css}"; use hex, rgb(), hsl(), oklab(), oklch() or a basic name`)
  }
}

/**
 * The 4 by 5 colour matrix of an adjust, tint, colorize or colorMatrix effect, on colour that is not premultiplied.
 * @param {ResolvedEffect} e
 * @returns {number[]}
 */
export function colorMatrix(e) {
  switch (e.type) {
    case 'adjust': {
      let m = identity()
      if (e.exposure !== 0) m = then(m, diagonal(2 ** e.exposure, 2 ** e.exposure, 2 ** e.exposure))
      if (e.contrast !== 1) m = then(m, diagonal(e.contrast, e.contrast, e.contrast, 0.5 * (1 - e.contrast)))
      if (e.brightness !== 0) m = then(m, diagonal(1, 1, 1, e.brightness))
      if (e.saturation !== 1) m = then(m, saturation(e.saturation))
      if (e.hue !== 0) m = then(m, hueTurn(e.hue))
      return m
    }
    case 'tint': {
      // Luma picks a colour between black and white, mixed in by amount.
      const b = rgbaOf(e.black, 'tint')
      const w = rgbaOf(e.white, 'tint')
      const k = e.amount
      const out = identity()
      for (let row = 0; row < 3; row++) {
        const span = w[row] - b[row]
        out[row * 5] = (row === 0 ? 1 - k : 0) + k * span * LR
        out[row * 5 + 1] = (row === 1 ? 1 - k : 0) + k * span * LG
        out[row * 5 + 2] = (row === 2 ? 1 - k : 0) + k * span * LB
        out[row * 5 + 4] = k * b[row]
      }
      return out
    }
    case 'colorize': {
      // Live2D's multiply and screen colours: c * M, then screened with S. Each colour's alpha is how much of it applies.
      const m = rgbaOf(e.multiply, 'colorize')
      const s = rgbaOf(e.screen, 'colorize')
      const out = identity()
      for (let c = 0; c < 3; c++) {
        const screen = s[c] * s[3]
        out[c * 6] = (1 + (m[c] - 1) * m[3]) * (1 - screen)
        out[c * 5 + 4] = screen
      }
      return out
    }
    case 'colorMatrix': {
      const v = e.values
      if (!Array.isArray(v) || v.length !== 20 || !v.every(Number.isFinite)) {
        throw new TypeError('colorMatrix: values must be 20 numbers, four rows of r, g, b, a and an offset, as in feColorMatrix')
      }
      return [...v]
    }
  }
  throw new RangeError(`colorMatrix: ${e.type} is not a colour matrix effect`)
}

/**
 * A monotone cubic through points sorted by x (Fritsch and Carlson), so a curve never overshoots between its points.
 * Outside the first and last point it holds their values.
 * @param {ReadonlyArray<readonly [number, number]>} points
 * @returns {(x: number) => number}
 */
export function monotoneCurve(points) {
  if (!Array.isArray(points) || points.length < 2) throw new TypeError('curves: give at least two points, like [[0, 0], [1, 1]]')
  const p = [...points].map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0])
  for (let i = 1; i < p.length; i++) {
    if (!(p[i][0] > p[i - 1][0])) throw new RangeError(`curves: two points share x = ${p[i][0]}; every point needs its own x`)
  }
  const n = p.length
  const slope = Array.from({ length: n - 1 }, (_, i) => (p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]))
  const tangent = p.map((_, i) => (i === 0 ? slope[0] : i === n - 1 ? slope[n - 2] : (slope[i - 1] + slope[i]) / 2))
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tangent[i] = 0
      tangent[i + 1] = 0
      continue
    }
    const a = tangent[i] / slope[i]
    const b = tangent[i + 1] / slope[i]
    const h = Math.hypot(a, b)
    if (a < 0 || b < 0) {
      if (a < 0) tangent[i] = 0
      if (b < 0) tangent[i + 1] = 0
    } else if (h > 3) {
      tangent[i] = (3 / h) * a * slope[i]
      tangent[i + 1] = (3 / h) * b * slope[i]
    }
  }
  return x => {
    if (x <= p[0][0]) return p[0][1]
    if (x >= p[n - 1][0]) return p[n - 1][1]
    let i = 0
    while (x > p[i + 1][0]) i++
    const dx = p[i + 1][0] - p[i][0]
    const u = (x - p[i][0]) / dx
    const u2 = u * u
    const u3 = u2 * u
    return (2 * u3 - 3 * u2 + 1) * p[i][1] + (u3 - 2 * u2 + u) * dx * tangent[i] + (-2 * u3 + 3 * u2) * p[i + 1][1] + (u3 - u2) * dx * tangent[i + 1]
  }
}

/** @param {number | readonly number[]} v @param {number} channel @param {string} what */
function perChannel(v, channel, what) {
  const out = typeof v === 'number' ? v : v?.[channel]
  if (!Number.isFinite(out)) throw new TypeError(`levels: ${what} must be a number or [r, g, b]`)
  return /** @type {number} */ (out)
}

/**
 * The tables of a levels or curves effect, or of a 1D LUT: 256 samples from 0 to 1 for red, green and blue,
 * interleaved as RGBA with alpha left at 1, ready to upload as a 256 by 1 texture.
 * @param {ResolvedEffect | { type: 'cube', cube: Cube }} e
 */
export function channelTables(e) {
  const out = new Float32Array(256 * 4)
  /** @type {((x: number) => number)[]} */
  let fns
  if (e.type === 'levels') {
    fns = [0, 1, 2].map(c => {
      const black = perChannel(e.black, c, 'black')
      const white = perChannel(e.white, c, 'white')
      const gamma = perChannel(e.gamma, c, 'gamma')
      const outBlack = perChannel(e.outBlack, c, 'outBlack')
      const outWhite = perChannel(e.outWhite, c, 'outWhite')
      if (!(gamma > 0)) throw new RangeError(`levels: gamma must be above 0, got ${gamma}`)
      if (white === black) throw new RangeError('levels: black and white must differ')
      return (/** @type {number} */ x) => outBlack + (outWhite - outBlack) * Math.min(1, Math.max(0, (x - black) / (white - black))) ** (1 / gamma)
    })
  } else if (e.type === 'curves') {
    const master = e.points ? monotoneCurve(e.points) : (/** @type {number} */ x) => x
    fns = [e.red, e.green, e.blue].map(points => {
      const own = points ? monotoneCurve(points) : null
      return own ? (/** @type {number} */ x) => own(master(x)) : master
    })
  } else if (e.type === 'cube') {
    const { cube } = /** @type {{ cube: Cube }} */ (e)
    fns = [0, 1, 2].map(c => (/** @type {number} */ x) => sample1d(cube, x, c))
  } else throw new RangeError(`channelTables: ${e.type} has no tables`)
  for (let i = 0; i < 256; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.min(1, Math.max(0, fns[c](i / 255)))
    out[i * 4 + 3] = 1
  }
  return out
}

/**
 * The tables of a 1D LUT mixed in by amount.
 * @param {Cube} cube @param {number} amount
 */
export function cubeTables(cube, amount) {
  const tables = channelTables({ type: 'cube', cube })
  if (amount !== 1) for (let i = 0; i < 256 * 4; i++) if (i % 4 !== 3) tables[i] = ((i >> 2) / 255) * (1 - amount) + tables[i] * amount
  return tables
}

/** @param {Cube} cube @param {number} x @param {number} channel */
function sample1d(cube, x, channel) {
  const n = cube.size
  const u = Math.min(1, Math.max(0, (x - cube.min[channel]) / (cube.max[channel] - cube.min[channel]))) * (n - 1)
  const i = Math.min(n - 2, Math.floor(u))
  const f = u - i
  return cube.data[i * 3 + channel] * (1 - f) + cube.data[(i + 1) * 3 + channel] * f
}

/**
 * A 3D LUT at one colour, by trilinear interpolation between its samples, as a GPU filters a 3D texture.
 * @param {Cube} cube @param {number} r @param {number} g @param {number} b
 * @returns {[number, number, number]}
 */
export function sampleCube(cube, r, g, b) {
  const n = cube.size
  const d = cube.data
  const at = [r, g, b].map((v, c) => Math.min(1, Math.max(0, (v - cube.min[c]) / (cube.max[c] - cube.min[c]))) * (n - 1))
  const i = at.map(u => Math.min(n - 2, Math.floor(u)))
  const f = at.map((u, c) => u - i[c])
  /** @type {[number, number, number]} */
  const out = [0, 0, 0]
  for (let corner = 0; corner < 8; corner++) {
    const dr = corner & 1
    const dg = (corner >> 1) & 1
    const db = corner >> 2
    const w = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2])
    if (w === 0) continue
    const k = (((i[2] + db) * n + i[1] + dg) * n + i[0] + dr) * 3
    out[0] += d[k] * w
    out[1] += d[k + 1] * w
    out[2] += d[k + 2] * w
  }
  return out
}

/** BT.709 chroma of a colour: Cb and Cr. @param {number} r @param {number} g @param {number} b */
function chroma(r, g, b) {
  const y = LR * r + LG * g + LB * b
  return [(b - y) / 1.8556, (r - y) / 1.5748]
}

/**
 * The numbers a chromaKey effect needs: the key colour's chroma, its length and direction, and the ramp from tolerance to
 * tolerance plus softness.
 * @param {ResolvedEffect} e
 */
export function keyOf(e) {
  const [r, g, b] = rgbaOf(e.color, 'chromaKey')
  const [cb, cr] = chroma(r, g, b)
  const len = Math.hypot(cb, cr)
  if (len < 1e-3) throw new RangeError(`chromaKey: "${e.color}" has no colour to key out; pick a saturated colour such as a green screen's`)
  if (!(e.tolerance >= 0) || !(e.softness >= 0)) throw new RangeError('chromaKey: tolerance and softness must be 0 or more')
  return { cb, cr, len, dir: [cb / len, cr / len], tolerance: e.tolerance, softness: Math.max(e.softness, 1e-4), spill: e.spill }
}

/** @param {number} a @param {number} b @param {number} x */
const smoothstep = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

/**
 * Applies a 4 by 5 colour matrix to RGBA bytes that are not premultiplied, as getImageData gives them.
 * @param {Uint8ClampedArray} data @param {readonly number[]} m
 */
export function applyMatrix(data, m) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0 && m[19] === 0) continue
    const r = data[i] / 255
    const g = data[i + 1] / 255
    const b = data[i + 2] / 255
    const a = data[i + 3] / 255
    data[i] = (m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4]) * 255
    data[i + 1] = (m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9]) * 255
    data[i + 2] = (m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14]) * 255
    data[i + 3] = (m[15] * r + m[16] * g + m[17] * b + m[18] * a + m[19]) * 255
  }
}

/**
 * Applies tables from channelTables to RGBA bytes, interpolating between samples as the shader does.
 * @param {Uint8ClampedArray} data @param {Float32Array} tables
 */
export function applyTables(data, tables) {
  // Byte inputs land exactly on samples, so each channel is one lookup.
  const lookup = [0, 1, 2].map(c => Uint8ClampedArray.from({ length: 256 }, (_, i) => tables[i * 4 + c] * 255))
  const [r, g, b] = lookup
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r[data[i]]
    data[i + 1] = g[data[i + 1]]
    data[i + 2] = b[data[i + 2]]
  }
}

/**
 * Applies a LUT to RGBA bytes, mixed in by amount.
 * @param {Uint8ClampedArray} data @param {Cube} cube @param {number} amount
 */
export function applyCube(data, cube, amount) {
  if (cube.type === '1d') return applyTables(data, cubeTables(cube, amount))
  // Many pixels share a colour, so the last few results are kept by the colour's bytes.
  /** @type {Map<number, [number, number, number]>} */
  const seen = new Map()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
    let c = seen.get(key)
    if (!c) {
      if (seen.size > 65536) seen.clear()
      c = sampleCube(cube, data[i] / 255, data[i + 1] / 255, data[i + 2] / 255)
      seen.set(key, c)
    }
    data[i] = (data[i] / 255 + (c[0] - data[i] / 255) * amount) * 255
    data[i + 1] = (data[i + 1] / 255 + (c[1] - data[i + 1] / 255) * amount) * 255
    data[i + 2] = (data[i + 2] / 255 + (c[2] - data[i + 2] / 255) * amount) * 255
  }
}

/**
 * Keys out a colour: alpha falls where a pixel's chroma is near the key's, and what is left of the key colour in the
 * edges (spill) is taken out along the key's chroma direction, keeping luma.
 * @param {Uint8ClampedArray} data @param {ReturnType<typeof keyOf>} key
 */
export function applyKey(data, key) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]
    const out = keyPixel(r, g, b, key)
    data[i] = out[0] * 255
    data[i + 1] = out[1] * 255
    data[i + 2] = out[2] * 255
    data[i + 3] = data[i + 3] * out[3]
  }
}

/**
 * One pixel through a key: its colour with spill taken out, and how much of it stays.
 * @param {number} r @param {number} g @param {number} b @param {ReturnType<typeof keyOf>} key
 * @returns {[number, number, number, number]}
 */
export function keyPixel(r, g, b, key) {
  const y = LR * r + LG * g + LB * b
  let [cb, cr] = chroma(r, g, b)
  // Distance from the key's chroma, in units of the key's own chroma, so a dim screen keys as well as a bright one.
  const keep = smoothstep(key.tolerance, key.tolerance + key.softness, Math.hypot(cb - key.cb, cr - key.cr) / key.len)
  const along = cb * key.dir[0] + cr * key.dir[1]
  if (along > 0) {
    cb -= key.spill * along * key.dir[0]
    cr -= key.spill * along * key.dir[1]
  }
  const nr = y + 1.5748 * cr
  const nb = y + 1.8556 * cb
  const ng = (y - LR * nr - LB * nb) / LG
  return [nr, ng, nb, keep]
}

/**
 * Where a shadow effect moves the layer's shape, in scene px as setTransform takes it: scaled and slanted around
 * `origin`, then moved by x and y.
 * @param {ResolvedEffect} e
 * @returns {[number, number, number, number, number, number]}
 */
export function shadowMatrix(e) {
  const [sx, sy] = typeof e.scale === 'number' ? [e.scale, e.scale] : e.scale
  const [ox, oy] = e.origin
  const k = Math.tan((e.skew * Math.PI) / 180)
  if (![sx, sy, ox, oy, k, e.x, e.y].every(Number.isFinite)) throw new TypeError('shadow: x, y, scale, skew and origin must be numbers')
  return [sx, 0, k * sy, sy, e.x + ox - sx * ox - k * sy * oy, e.y + oy - sy * oy]
}

/**
 * How much of the shadow shows where its blurred shape has coverage `a`: spread pushes the soft edge outward, so 1
 * gives a hard shape the size of the blur.
 * @param {number} a @param {number} spread
 */
export const harden = (a, spread) => (spread >= 1 ? (a > 0 ? 1 : 0) : Math.min(1, a / (1 - spread)))

/** Bayer matrix sizes dither takes. */
export const BAYER_SIZES = [2, 4, 8]

/**
 * The ordered dither threshold at cell (x, y) of a Bayer matrix n cells across, from -0.5 to 0.5. The bits of x xor y
 * and y interleave into the cell's rank, the closed form of the recursive matrix.
 * @param {number} x @param {number} y @param {number} n
 */
export function bayer(x, y, n) {
  const bits = Math.log2(n)
  const u = (x % n) ^ (y % n)
  const v = y % n
  let rank = 0
  for (let i = 0; i < bits; i++) rank |= (((u >> i) & 1) << (2 * (bits - 1 - i) + 1)) | (((v >> i) & 1) << (2 * (bits - 1 - i)))
  return (rank + 0.5) / (n * n) - 0.5
}

/** The most colours a dither palette may hold, as the WebGL2 shader has room for. */
export const MAX_PALETTE = 64

/**
 * What a dither effect needs: its palette in sRGB and OKLab with how far apart its colours lie, or levels per channel.
 * @param {ResolvedEffect} e
 */
export function ditherOf(e) {
  if (!BAYER_SIZES.includes(e.matrix)) throw new RangeError(`dither: matrix must be 2, 4 or 8, got ${e.matrix}`)
  if (!(e.size > 0)) throw new RangeError(`dither: size must be above 0, got ${e.size}`)
  if (e.palette === null || e.palette === undefined) {
    if (!Number.isInteger(e.levels) || e.levels < 2) throw new RangeError(`dither: levels must be a whole number of 2 or more, got ${e.levels}`)
    return { matrix: e.matrix, amount: e.amount, levels: e.levels, rgb: null, lab: null, spread: 0 }
  }
  if (!Array.isArray(e.palette) || e.palette.length < 2 || e.palette.length > MAX_PALETTE) {
    throw new RangeError(`dither: palette must hold 2 to ${MAX_PALETTE} colours`)
  }
  const rgb = e.palette.map((/** @type {string} */ c) => rgbaOf(c, 'dither').slice(0, 3))
  const lab = rgb.map((/** @type {number[]} */ c) => toOklab([c[0], c[1], c[2], 1]).slice(0, 3))
  // The dither swings each pixel by about the gap between neighbouring colours, measured in sRGB.
  let sum = 0
  for (let i = 0; i < rgb.length; i++) {
    let nearest = Infinity
    for (let j = 0; j < rgb.length; j++) {
      if (i !== j) nearest = Math.min(nearest, Math.hypot(rgb[i][0] - rgb[j][0], rgb[i][1] - rgb[j][1], rgb[i][2] - rgb[j][2]))
    }
    sum += nearest
  }
  return { matrix: e.matrix, amount: e.amount, levels: 0, rgb, lab, spread: sum / rgb.length / Math.sqrt(3) }
}

/** @param {number} c 0..1 */
const linear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

/**
 * The palette colour nearest to (r, g, b) in OKLab.
 * @param {number} r @param {number} g @param {number} b @param {readonly number[][]} lab
 */
export function nearestColor(r, g, b, lab) {
  const lr = linear(r)
  const lg = linear(g)
  const lb = linear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < lab.length; i++) {
    const d = (L - lab[i][0]) ** 2 + (A - lab[i][1]) ** 2 + (B - lab[i][2]) ** 2
    if (d < bestDistance) {
      bestDistance = d
      best = i
    }
  }
  return best
}

/**
 * Ordered dithering of RGBA bytes laid out `width` px across: each pixel moves by its Bayer threshold, then snaps to
 * the nearest palette colour or to the nearest of `levels` steps per channel. Cells are `cell` px from the top left.
 * @param {Uint8ClampedArray} data @param {number} width @param {ReturnType<typeof ditherOf>} d @param {number} cell
 */
export function applyDither(data, width, d, cell) {
  const n = d.matrix
  const thresholds = Float32Array.from({ length: n * n }, (_, k) => bayer(k % n, Math.floor(k / n), n) * d.amount)
  /** @type {Map<number, number>} */
  const seen = new Map()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const p = i >> 2
    const x = Math.floor((p % width) / cell) % n
    const y = Math.floor(Math.floor(p / width) / cell) % n
    const t = thresholds[y * n + x]
    if (d.lab) {
      // Snapped to bytes first, as the shader does, so a colour always finds the same palette entry.
      const r = Math.round(Math.min(1, Math.max(0, data[i] / 255 + t * d.spread)) * 255)
      const g = Math.round(Math.min(1, Math.max(0, data[i + 1] / 255 + t * d.spread)) * 255)
      const b = Math.round(Math.min(1, Math.max(0, data[i + 2] / 255 + t * d.spread)) * 255)
      const key = (r << 16) | (g << 8) | b
      let k = seen.get(key)
      if (k === undefined) {
        if (seen.size > 65536) seen.clear()
        k = nearestColor(r / 255, g / 255, b / 255, d.lab)
        seen.set(key, k)
      }
      const c = /** @type {number[][]} */ (d.rgb)[k]
      data[i] = c[0] * 255
      data[i + 1] = c[1] * 255
      data[i + 2] = c[2] * 255
      continue
    }
    const steps = d.levels - 1
    for (let c = 0; c < 3; c++) data[i + c] = (Math.floor((data[i + c] / 255) * steps + 0.5 + t) / steps) * 255
  }
}

/**
 * Replaces each block of `block` px, counted from the top left, by its mean colour, weighted by alpha so edges do not
 * darken.
 * @param {Uint8ClampedArray} data @param {number} width @param {number} height @param {number} block
 */
export function applyPixelate(data, width, height, block) {
  if (!(block > 0)) throw new RangeError(`pixelate: block must be above 0, got ${block}`)
  const step = Math.max(1, Math.round(block))
  for (let by = 0; by < height; by += step) {
    for (let bx = 0; bx < width; bx += step) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      const yEnd = Math.min(height, by + step)
      const xEnd = Math.min(width, bx + step)
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const i = (y * width + x) * 4
          const alpha = data[i + 3]
          r += data[i] * alpha
          g += data[i + 1] * alpha
          b += data[i + 2] * alpha
          a += alpha
          count++
        }
      }
      const outR = a > 0 ? r / a : 0
      const outG = a > 0 ? g / a : 0
      const outB = a > 0 ? b / a : 0
      const outA = a / count
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const i = (y * width + x) * 4
          data[i] = outR
          data[i + 1] = outG
          data[i + 2] = outB
          data[i + 3] = outA
        }
      }
    }
  }
}
