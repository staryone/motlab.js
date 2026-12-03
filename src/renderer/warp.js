// Pixel moves shared by the renderers: warps (ripple, shockwave, bulge, swirl, push, crack), a corner pin through a
// homography, and light wrap. The Canvas 2D renderer runs the functions below on pixels; the WebGL2 shaders compute
// the same sums, and the crack's randomness is an integer hash both sides share, so they agree.
import { homography, invert3 } from '../addons/tracking.js'

/** @typedef {import('../core/scene.js').ResolvedEffect} ResolvedEffect */

/** Defaults for each warp, in scene px and seconds; any can be given in the warp. */
export const WARP_DEFAULTS = Object.freeze({
  ripple: Object.freeze({ amp: 6, wavelength: 40, speed: 260, decay: 1.2, rings: 4, shine: 0.15 }),
  shockwave: Object.freeze({ amp: 30, width: 40, speed: 900, decay: 2.5, split: 0.15 }),
  bulge: Object.freeze({ amount: 0.4, radius: 200 }),
  swirl: Object.freeze({ angle: 2, radius: 220 }),
  push: Object.freeze({ dx: 0, dy: 0, radius: 0 }),
  crack: Object.freeze({ radius: 300, shift: 4, cracks: 11, darkness: 0.6, seed: 1 }),
})
const TYPES = Object.keys(WARP_DEFAULTS)
/** The most warps one effect takes, as the WebGL2 shader has room for. */
export const MAX_WARPS = 8

/**
 * Warps packed three vec4s each, positions and lengths in canvas px: type and centre and age, then the type's numbers.
 * @param {ReadonlyArray<Record<string, any>>} warps @param {number} scale
 */
export function packWarps(warps, scale) {
  if (!Array.isArray(warps)) throw new TypeError('distort: warps must be a list, such as [ripple({ x, y, start })]')
  if (warps.length > MAX_WARPS) throw new RangeError(`distort: at most ${MAX_WARPS} warps, got ${warps.length}`)
  const out = new Float32Array(MAX_WARPS * 12)
  warps.forEach((w, i) => {
    const type = TYPES.indexOf(w.type)
    if (type < 0) throw new RangeError(`distort: unknown warp "${w.type}"; use ${TYPES.join(', ')}`)
    const o = { ...WARP_DEFAULTS[/** @type {keyof typeof WARP_DEFAULTS} */ (w.type)], ...w }
    const s = scale
    const numbers = {
      ripple: [o.amp * s, o.wavelength * s, o.speed * s, o.decay, o.rings, o.shine, 0, 0],
      shockwave: [o.amp * s, o.width * s, o.speed * s, o.decay, o.split, 0, 0, 0],
      bulge: [o.amount, o.radius * s, 0, 0, 0, 0, 0, 0],
      swirl: [o.angle, o.radius * s, 0, 0, 0, 0, 0, 0],
      push: [o.dx * s, o.dy * s, o.radius * s, 0, 0, 0, 0, 0],
      crack: [o.radius * s, o.shift * s, o.cracks, o.darkness, Math.round(o.seed), 0, 0, 0],
    }[/** @type {keyof typeof WARP_DEFAULTS} */ (w.type)]
    out.set([type + 1, (o.x ?? 0) * s, (o.y ?? 0) * s, o.age ?? 0, ...numbers], i * 12)
  })
  return { packed: out, count: warps.length }
}

/** @param {number} x */
function mixBits(x) {
  x ^= x >>> 16
  x = Math.imul(x, 0x7feb352d)
  x ^= x >>> 15
  x = Math.imul(x, 0x846ca68b)
  x ^= x >>> 16
  return x >>> 0
}

/** A number from 0 to 1 for two whole numbers, the same in the shader. @param {number} a @param {number} b */
export const hash2 = (a, b) => mixBits((Math.round(a) >>> 0) ^ mixBits((Math.round(b) + 0x9e3779b9) >>> 0)) / 4294967295

/** GLSL's mod: never negative for a positive y. @param {number} x @param {number} y */
const mod = (x, y) => x - y * Math.floor(x / y)
/** @param {number} a @param {number} b @param {number} x */
const smoothstep = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

const TAU = Math.PI * 2

/**
 * How far the warps move the picture at canvas px (px, py), as the WebGL2 shader works it out: where to read from,
 * relative to the pixel, how much brighter or darker, and how far red and blue split apart.
 * @param {number} px @param {number} py @param {Float32Array} w @param {number} count
 * @returns {[number, number, number, number]} dx, dy, shade, split.
 */
export function warpAt(px, py, w, count) {
  let ox = 0
  let oy = 0
  let shade = 0
  let split = 0
  for (let i = 0; i < count; i++) {
    const k = i * 12
    const type = w[k]
    const dx = px - w[k + 1]
    const dy = py - w[k + 2]
    const age = w[k + 3]
    const [b0, b1, b2, b3, c0, c1] = [w[k + 4], w[k + 5], w[k + 6], w[k + 7], w[k + 8], w[k + 9]]
    const r = Math.hypot(dx, dy)
    const ux = r > 1e-4 ? dx / r : 0
    const uy = r > 1e-4 ? dy / r : 0
    if (type === 1) {
      // Ripple: rings behind a front that travels at `speed`, fading with age and distance.
      const x = (b2 * age - r) / b1
      if (age > 0 && x > 0 && x < c0) {
        const env = Math.sin((Math.PI * x) / c0) * Math.exp(-b3 * age) / Math.sqrt(1 + r / b1) * smoothstep(0, b1, r)
        ox -= ux * b0 * env * Math.cos(TAU * x)
        oy -= uy * b0 * env * Math.cos(TAU * x)
        shade += c1 * env * Math.sin(TAU * x)
      }
    } else if (type === 2) {
      // Shockwave: one ring pushing outward, red and blue split along it.
      const x = (r - b2 * age) / b1
      const g = x * Math.exp(-x * x) * Math.exp(-b3 * Math.max(age, 0))
      if (age > 0) {
        ox -= ux * b0 * g * 1.65
        oy -= uy * b0 * g * 1.65
        split += Math.abs(g) * c0
        shade += 0.15 * g
      }
    } else if (type === 3) {
      // Bulge: magnifies (amount above 0) or pinches the middle of a disc.
      const s = r / b1
      if (s < 1) {
        ox -= dx * b0 * (1 - s) * (1 - s)
        oy -= dy * b0 * (1 - s) * (1 - s)
      }
    } else if (type === 4) {
      // Swirl: turns the middle of a disc by `angle` radians, less toward its edge.
      const s = r / b1
      if (s < 1) {
        const th = b0 * (1 - s) * (1 - s)
        const cs = Math.cos(th)
        const sn = Math.sin(th)
        ox += cs * dx - sn * dy - dx
        oy += sn * dx + cs * dy - dy
      }
    } else if (type === 5) {
      // Push: shifts a disc (or everything, radius 0) by dx, dy, most in the middle.
      const s = b2 > 0 ? r / b2 : 0
      if (s < 1) {
        const f = (1 - s * s) ** 2
        ox -= b0 * f
        oy -= b1 * f
      }
    } else if (type === 6) {
      // Crack: straight cracks out from the middle and broken rings across the shards, each shard shifted a little.
      const R = b0
      if (R > 0 && r < R) {
        const n = Math.max(Math.floor(b2), 3)
        const th = Math.atan2(dy, dx) + Math.PI
        const sec = TAU / n
        const s0 = Math.floor(th / sec)
        let best = 1e9
        for (let j = -1; j <= 2; j++) {
          const sk = mod(s0 + j, n)
          let a = (sk + 0.2 + 0.6 * hash2(sk, c0)) * sec
          a += 0.05 * Math.sin((r / R) * (6 + 6 * hash2(sk, c0 + 1)) + sk)
          const da = mod(th - a + Math.PI, TAU) - Math.PI
          if (Math.abs(da) < Math.abs(best)) best = da
        }
        const id = mod(s0 + (best > 0 ? 0 : -1), n)
        let ring = 0
        let rl = 1e9
        for (let j = 1; j <= 3; j++) {
          const rr = R * (0.18 + 0.27 * (j - 1)) * (0.8 + 0.4 * hash2(id + c0, j))
          if (hash2(id * 3 + j, c0) < 0.75) {
            rl = Math.min(rl, Math.abs(r - rr))
            if (r > rr) ring = j
          }
        }
        const lineWidth = 0.9 + 1.3 * (1 - r / R)
        const fade = 1 - smoothstep(0.7, 1, r / R)
        const line = Math.max(1 - smoothstep(0, lineWidth, r * Math.abs(best)), 1 - smoothstep(0, lineWidth, rl)) * fade
        const hx = hash2(id + c0, ring + c0) - 0.5
        const hy = hash2(id + c0 + 19, ring + c0 + 19) - 0.5
        const push = 0.5 + hash2(id + 9, ring)
        const reach = b1 * fade * smoothstep(0, 0.12 * R, r)
        ox -= (ux * push + hx) * reach
        oy -= (uy * push + hy) * reach
        shade -= b3 * line
        shade += 0.35 * b3 * (1 - smoothstep(0, lineWidth * 2.5, r * Math.abs(best - 0.004))) * fade * (best >= 0 ? 1 : 0)
      }
    }
  }
  return [ox, oy, shade, split]
}

/**
 * Bilinear read of premultiplied colour from RGBA bytes that are not premultiplied, with what lies outside clear.
 * @param {Uint8ClampedArray} src @param {number} W @param {number} H @param {number} x @param {number} y
 * @param {Float64Array} out [r, g, b, a] premultiplied, 0 to 255.
 */
function sample(src, W, H, x, y, out) {
  const fx = x - 0.5
  const fy = y - 0.5
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const u = fx - x0
  const v = fy - y0
  out.fill(0)
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 2; i++) {
      const px = x0 + i
      const py = y0 + j
      if (px < 0 || py < 0 || px >= W || py >= H) continue
      const w = (i ? u : 1 - u) * (j ? v : 1 - v)
      const k = (py * W + px) * 4
      const a = src[k + 3] / 255
      out[0] += src[k] * a * w
      out[1] += src[k + 1] * a * w
      out[2] += src[k + 2] * a * w
      out[3] += src[k + 3] * w
    }
  }
}

/**
 * Warps RGBA bytes, W by H, that are not premultiplied: each pixel reads from where the warps send it.
 * @param {Uint8ClampedArray} data @param {number} W @param {number} H @param {Float32Array} packed @param {number} count
 */
export function applyWarp(data, W, H, packed, count) {
  const src = data.slice()
  const c = new Float64Array(4)
  const r = new Float64Array(4)
  const b = new Float64Array(4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const [ox, oy, shade, split] = warpAt(px, py, packed, count)
      sample(src, W, H, px + ox, py + oy, c)
      if (split > 0.001) {
        sample(src, W, H, px + ox * (1 + split), py + oy * (1 + split), r)
        sample(src, W, H, px + ox * (1 - split), py + oy * (1 - split), b)
        c[0] = r[0]
        c[2] = b[2]
      }
      const k = (y * W + x) * 4
      const a = c[3]
      const lift = 1 + shade
      data[k] = a > 0 ? Math.min(255, Math.max(0, (c[0] / (a / 255)) * lift)) : 0
      data[k + 1] = a > 0 ? Math.min(255, Math.max(0, (c[1] / (a / 255)) * lift)) : 0
      data[k + 2] = a > 0 ? Math.min(255, Math.max(0, (c[2] / (a / 255)) * lift)) : 0
      data[k + 3] = a
    }
  }
}

/**
 * The map from canvas px of a pinned layer back to where it reads: the box's corners go to `to`, through a
 * homography, and everything is scaled to canvas px.
 * @param {ResolvedEffect} e @param {number} scale @param {readonly [number, number]} size The scene's size, for a
 *   missing box.
 * @returns {import('../addons/tracking.js').Matrix3}
 */
export function pinInverse(e, scale, size) {
  const [x, y, w, h] = e.box ?? [0, 0, size[0], size[1]]
  if (!Array.isArray(e.to) || e.to.length !== 4) throw new TypeError('cornerPin: to must be four corners [x, y], clockwise from the top left')
  /** @type {import('../addons/tracking.js').Quad} */
  const from = [[x * scale, y * scale], [(x + w) * scale, y * scale], [(x + w) * scale, (y + h) * scale], [x * scale, (y + h) * scale]]
  const to = /** @type {import('../addons/tracking.js').Quad} */ (e.to.map((/** @type {number[]} */ p) => [p[0] * scale, p[1] * scale]))
  return invert3(homography(from, to))
}

/**
 * Where a pinned pixel reads, through the inverse homography, or null behind the camera.
 * @param {import('../addons/tracking.js').Matrix3} inv @param {number} qx @param {number} qy
 */
function through(inv, qx, qy) {
  const w = inv[6] * qx + inv[7] * qy + inv[8]
  return w > 0 ? [(inv[0] * qx + inv[1] * qy + inv[2]) / w, (inv[3] * qx + inv[4] * qy + inv[5]) / w] : null
}

/**
 * Pins RGBA bytes, W by H, that are not premultiplied: each pixel reads where the inverse homography sends it, from
 * inside the box only. Where the picture shrinks, so one pixel covers more than one of the source, it reads four
 * times and averages; elsewhere once, so a pin onto the box itself changes nothing.
 * @param {Uint8ClampedArray} data @param {number} W @param {number} H @param {import('../addons/tracking.js').Matrix3} inv
 * @param {readonly number[]} box The box in canvas px: x, y, w, h.
 */
export function applyPin(data, W, H, inv, box) {
  const src = data.slice()
  const c = new Float64Array(4)
  const sum = new Float64Array(4)
  const one = [[0, 0]]
  const four = [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      sum.fill(0)
      const centre = through(inv, x + 0.5, y + 0.5)
      const right = through(inv, x + 1.5, y + 0.5)
      const down = through(inv, x + 0.5, y + 1.5)
      const shrinks = centre && right && down && Math.max(Math.hypot(right[0] - centre[0], right[1] - centre[1]), Math.hypot(down[0] - centre[0], down[1] - centre[1])) > 1.25
      const taps = shrinks ? four : one
      for (const [tx, ty] of taps) {
        const s = through(inv, x + 0.5 + tx, y + 0.5 + ty)
        if (!s) continue
        const [sx, sy] = s
        if (sx < box[0] || sy < box[1] || sx > box[0] + box[2] || sy > box[1] + box[3]) continue
        sample(src, W, H, sx, sy, c)
        for (let i = 0; i < 4; i++) sum[i] += c[i] / taps.length
      }
      const k = (y * W + x) * 4
      const a = sum[3]
      data[k] = a > 0 ? sum[0] / (a / 255) : 0
      data[k + 1] = a > 0 ? sum[1] / (a / 255) : 0
      data[k + 2] = a > 0 ? sum[2] / (a / 255) : 0
      data[k + 3] = a
    }
  }
}

/**
 * Light wrap on RGBA bytes that are not premultiplied: where the layer's edge meets what is behind it, the blurred
 * backdrop is screened on, as light spills round a real object in front of a bright background.
 * @param {Uint8ClampedArray} data The layer. @param {Uint8ClampedArray} backdrop Blurred backdrop.
 * @param {Uint8ClampedArray} soft The layer blurred by the same radius. @param {number} amount
 */
export function applyLightWrap(data, backdrop, soft, amount) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const edge = 1 - soft[i + 3] / 255
    const k = Math.min(1, Math.max(0, amount * edge * 2))
    if (k === 0) continue
    for (let c = 0; c < 3; c++) {
      const s = data[i + c] / 255
      const bg = backdrop[i + c] / 255
      data[i + c] = (s + (1 - (1 - s) * (1 - bg) - s) * k) * 255
    }
  }
}
