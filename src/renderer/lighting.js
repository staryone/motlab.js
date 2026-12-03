// 2D lighting shared by the renderers: lights in canvas px, a surface normal from a bevel of the layer's shape or from
// a normal map, Lambert diffuse and Blinn-Phong shine, and shadows from occluders through a 1D shadow map per light:
// rays from the light, each keeping how far it got. The WebGL2 shaders compute the same steps.
import { parse } from '../addons/color.js'

/** @typedef {import('../core/scene.js').ResolvedEffect} ResolvedEffect */

/** The most lights one lighting effect takes, as the WebGL2 shader has room for. */
export const MAX_LIGHTS = 8
/** Rays in each light's shadow map. */
export const RAYS = 720
/** Shadow map taps on each side of the ray a pixel falls on, for soft edges. */
export const TAPS = 4

const DEG = Math.PI / 180
const TYPES = ['point', 'sun', 'spot']

/**
 * A light ready to use, in canvas px: `type` 0 point, 1 sun, 2 spot.
 * @typedef {{ type: number, x: number, y: number, z: number, color: [number, number, number], radius: number,
 *   dx: number, dy: number, elevation: number, cosOuter: number, cosInner: number }} Light
 */

/** @param {string} css @param {string} what */
function colourOf(css, what) {
  try {
    return parse(css)
  } catch {
    throw new TypeError(`lighting: cannot read the ${what} colour "${css}"`)
  }
}

/**
 * The lights and surface settings of a lighting effect, with positions and sizes in canvas px.
 * @param {ResolvedEffect} e @param {number} scale
 */
export function lightingOf(e, scale) {
  if (!Array.isArray(e.lights)) throw new TypeError('lighting: lights must be a list, such as [pointLight({ x, y })]')
  if (e.lights.length > MAX_LIGHTS) throw new RangeError(`lighting: at most ${MAX_LIGHTS} lights, got ${e.lights.length}`)
  if (!(e.bevel >= 0) || !(e.depth >= 0)) throw new RangeError('lighting: bevel and depth must be 0 or more')
  if (!(e.specular >= 0) || !(e.shininess > 0)) throw new RangeError('lighting: specular must be 0 or more and shininess above 0')
  if (e.normalY !== 'up' && e.normalY !== 'down') throw new RangeError(`lighting: normalY must be 'up' or 'down', got ${e.normalY}`)
  /** @type {Light[]} */
  const lights = e.lights.map((/** @type {Record<string, any>} */ l, /** @type {number} */ i) => {
    const type = TYPES.indexOf(l.type ?? 'point')
    if (type < 0) throw new RangeError(`lighting: light ${i} has type ${l.type}; use 'point', 'sun' or 'spot'`)
    const [r, g, b] = colourOf(l.color ?? '#ffffff', `light ${i}`)
    const intensity = l.intensity ?? 1
    const angle = (l.angle ?? 90) * DEG
    const cone = (l.cone ?? 30) * DEG
    const edge = (l.edge ?? 10) * DEG
    return {
      type,
      x: (l.x ?? 0) * scale,
      y: (l.y ?? 0) * scale,
      z: (l.z ?? 100) * scale,
      color: [r * intensity, g * intensity, b * intensity],
      radius: Math.max(0, (l.radius ?? 0) * scale),
      dx: Math.cos(angle),
      dy: Math.sin(angle),
      elevation: (l.elevation ?? 45) * DEG,
      cosOuter: Math.cos(Math.min(Math.PI, cone + edge)),
      cosInner: Math.cos(Math.min(Math.PI, cone)),
    }
  })
  const [ar, ag, ab] = colourOf(e.ambient, 'ambient')
  return {
    lights,
    ambient: /** @type {[number, number, number]} */ ([ar, ag, ab]),
    bevel: e.bevel * scale,
    depth: e.depth,
    flipY: e.normalY === 'up',
    specular: e.specular,
    shininess: e.shininess,
    softness: Math.max(0, e.softness),
  }
}

/** @param {number} a @param {number} b @param {number} x */
const smoothstep = (a, b, x) => {
  if (a === b) return x < a ? 0 : 1
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

/**
 * Where a sun's parallel rays start: a line across the frame on the side the light comes from, as an origin, the
 * direction along it, and its length.
 * @param {Light} light @param {number} W @param {number} H
 */
export function sunLine(light, W, H) {
  const diagonal = Math.hypot(W, H)
  return { ox: W / 2 - light.dx * diagonal / 2, oy: H / 2 - light.dy * diagonal / 2, px: -light.dy, py: light.dx, diagonal }
}

/**
 * The shadow map of one light: for each ray, how far it travels before an occluder pixel (alpha above half) stops
 * it, or the full reach. Point and spot rays fan out from the light; a sun's rays run parallel across the frame.
 * @param {Light} light @param {Uint8ClampedArray} occluders RGBA of the occluders, W by H. @param {number} W @param {number} H
 * @returns {Float32Array}
 */
export function shadowMap(light, occluders, W, H) {
  const out = new Float32Array(RAYS)
  const blocked = (/** @type {number} */ x, /** @type {number} */ y) => {
    const px = Math.floor(x)
    const py = Math.floor(y)
    return px >= 0 && py >= 0 && px < W && py < H && occluders[(py * W + px) * 4 + 3] > 127
  }
  if (light.type === 1) {
    const line = sunLine(light, W, H)
    for (let k = 0; k < RAYS; k++) {
      const across = ((k + 0.5) / RAYS - 0.5) * line.diagonal
      const sx = line.ox + line.px * across
      const sy = line.oy + line.py * across
      let d = 0
      while (d < line.diagonal && !blocked(sx + light.dx * d, sy + light.dy * d)) d += 1
      out[k] = d
    }
    return out
  }
  const reach = light.radius > 0 ? light.radius : Math.hypot(W, H) * 2
  for (let k = 0; k < RAYS; k++) {
    const a = (2 * Math.PI * (k + 0.5)) / RAYS
    const ux = Math.cos(a)
    const uy = Math.sin(a)
    let d = 0
    while (d < reach && !blocked(light.x + ux * d, light.y + uy * d)) d += 1
    out[k] = d
  }
  return out
}

/**
 * How much of a light reaches canvas px (x, y), 0 to 1, from its shadow map: taps on rays around the one the pixel
 * lies on, spread by softness, so a shadow's edge widens with distance as under a real lamp.
 * @param {Light} light @param {Float32Array} map @param {number} x @param {number} y @param {number} softness
 * @param {ReturnType<typeof sunLine>} line Where a sun's rays start; any value for other lights.
 * @param {ReturnType<typeof shadowRange>} [range] Settles pixels that are plainly lit or plainly shadowed early.
 */
export function visibility(light, map, x, y, softness, line, range) {
  let ray
  let d
  if (light.type === 1) {
    ray = (((x - line.ox) * line.px + (y - line.oy) * line.py) / line.diagonal + 0.5) * RAYS - 0.5
    d = (x - line.ox) * light.dx + (y - line.oy) * light.dy
  } else {
    const dx = x - light.x
    const dy = y - light.y
    let a = Math.atan2(dy, dx)
    if (a < 0) a += 2 * Math.PI
    ray = (a / (2 * Math.PI)) * RAYS - 0.5
    d = Math.sqrt(dx * dx + dy * dy)
  }
  // Every tap lies on a ray within the window around the nearest one, so its extremes settle most pixels at once.
  // The ray is never below -0.5, so adding a half and truncating rounds as Math.round does.
  if (range) {
    let k = (ray + 0.5) | 0
    if (k >= RAYS) k = light.type === 1 ? RAYS - 1 : k - RAYS
    else if (k < 0) k = 0
    if (d <= range.low[k] + 0.5) return 1
    if (d > range.high[k] + 0.5) return 0
  }
  const spread = softness * 4
  let lit = 0
  for (let t = -TAPS; t <= TAPS; t++) {
    let k = Math.round(ray + t * spread)
    if (light.type === 1) k = Math.min(RAYS - 1, Math.max(0, k))
    else k = ((k % RAYS) + RAYS) % RAYS
    if (d <= map[k] + 0.5) lit++
  }
  return lit / (2 * TAPS + 1)
}

/**
 * The least and most of a shadow map over the rays any tap of a pixel near each ray can reach, for visibility's
 * shortcut.
 * @param {Light} light @param {Float32Array} map @param {number} softness
 */
export function shadowRange(light, map, softness) {
  const reach = Math.ceil(TAPS * softness * 4) + 1
  const low = new Float32Array(RAYS)
  const high = new Float32Array(RAYS)
  for (let k = 0; k < RAYS; k++) {
    let lo = Infinity
    let hi = -Infinity
    for (let j = -reach; j <= reach; j++) {
      const i = light.type === 1 ? Math.min(RAYS - 1, Math.max(0, k + j)) : (((k + j) % RAYS) + RAYS) % RAYS
      if (map[i] < lo) lo = map[i]
      if (map[i] > hi) hi = map[i]
    }
    low[k] = lo
    high[k] = hi
  }
  return { low, high }
}

/**
 * The layer's alpha blurred into a height field from 0 to 1, in floats so a bevel's slope has no steps: three box
 * blurs whose widths add up to a Gaussian of `sigma` px (Kovesi's widths), each a running sum, so the cost does not
 * grow with the blur.
 * @param {Uint8ClampedArray} rgba @param {number} W @param {number} H @param {number} sigma
 * @returns {Float32Array}
 */
export function heightOf(rgba, W, H, sigma) {
  const a = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) a[i] = rgba[i * 4 + 3] / 255
  const b = new Float32Array(W * H)
  for (const r of boxRadii(sigma)) {
    if (r < 1) continue
    boxPass(a, b, W, H, r, 1, W)
    boxPass(b, a, H, W, r, W, 1)
  }
  return a
}

/**
 * The radii of three box blurs that together come close to a Gaussian of `sigma`, after Kovesi.
 * @param {number} sigma
 * @returns {[number, number, number]}
 */
export function boxRadii(sigma) {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1)
  let lower = Math.floor(ideal)
  if (lower % 2 === 0) lower--
  const upper = lower + 2
  const count = Math.round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4))
  return /** @type {[number, number, number]} */ ([0, 1, 2].map(pass => ((pass < count ? lower : upper) - 1) / 2))
}

/**
 * One box blur of radius r along lines: `n` lines of `length` cells, `step` apart within a line and `stride` apart
 * between lines. What lies past the ends counts as empty, as transparent pixels do.
 * @param {Float32Array} from @param {Float32Array} to @param {number} length @param {number} n @param {number} r
 * @param {number} step @param {number} stride
 */
function boxPass(from, to, length, n, r, step, stride) {
  const k = Math.round(r)
  const width = 2 * k + 1
  for (let line = 0; line < n; line++) {
    const base = line * stride
    let sum = 0
    for (let i = 0; i <= Math.min(k, length - 1); i++) sum += from[base + i * step]
    for (let i = 0; i < length; i++) {
      to[base + i * step] = sum / width
      const add = i + k + 1
      const drop = i - k
      if (add < length) sum += from[base + add * step]
      if (drop >= 0) sum -= from[base + drop * step]
    }
  }
}

/**
 * Lights RGBA bytes of a layer that are not premultiplied, W by H, in place.
 * @param {Uint8ClampedArray} data The layer.
 * @param {number} W @param {number} H
 * @param {ReturnType<typeof lightingOf>} setup
 * @param {{ height: Float32Array | null, normals: Uint8ClampedArray | null, occluders: Uint8ClampedArray | null }}
 *   buffers The height from heightOf, and RGBA of the normal map and the occluders, each W by H, or null.
 */
export function applyLighting(data, W, H, setup, buffers) {
  const { lights, ambient, bevel, depth, flipY, specular, shininess, softness } = setup
  const { height, normals, occluders } = buffers
  const maps = occluders ? lights.map(light => shadowMap(light, occluders, W, H)) : null
  const ranges = maps ? lights.map((light, k) => shadowRange(light, maps[k], softness)) : null
  const lift = bevel * depth
  // The pixels to light, with their surface normals, gathered once; then each light runs over them all, its own
  // numbers held outside the loop, and adds in the same order as one pixel at a time would.
  const count = countOpaque(data)
  const at = new Int32Array(count)
  const nxs = new Float32Array(count)
  const nys = new Float32Array(count)
  const nzs = new Float32Array(count)
  const self = new Uint8Array(count)
  let n = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      if (data[i + 3] === 0) continue
      let nx = 0
      let ny = 0
      let nz = 1
      if (normals && normals[i + 3] > 127) {
        nx = normals[i] / 127.5 - 1
        ny = (normals[i + 1] / 127.5 - 1) * (flipY ? -1 : 1)
        nz = normals[i + 2] / 127.5 - 1
      } else if (height && lift > 0) {
        const row = y * W
        nx = (-lift * (height[row + Math.min(W - 1, x + 1)] - height[row + Math.max(0, x - 1)])) / 2
        ny = (-lift * (height[Math.min(H - 1, y + 1) * W + x] - height[Math.max(0, y - 1) * W + x])) / 2
      }
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      at[n] = i
      nxs[n] = nx / nl
      nys[n] = ny / nl
      nzs[n] = nz / nl
      self[n] = occluders !== null && occluders[i + 3] > 127 ? 1 : 0
      n++
    }
  }
  const dr = new Float32Array(count).fill(ambient[0])
  const dg = new Float32Array(count).fill(ambient[1])
  const db = new Float32Array(count).fill(ambient[2])
  const sr = new Float32Array(count)
  const sg = new Float32Array(count)
  const sb = new Float32Array(count)
  for (let k = 0; k < lights.length; k++) {
    const l = lights[k]
    const [cr, cg, cb] = l.color
    const sun = l.type === 1
    const spot = l.type === 2
    const sunX = -l.dx * Math.cos(l.elevation)
    const sunY = -l.dy * Math.cos(l.elevation)
    const sunZ = Math.sin(l.elevation)
    const map = maps ? maps[k] : null
    const range = ranges ? ranges[k] : undefined
    const line = sunLine(l, W, H)
    for (let p = 0; p < count; p++) {
      const i = at[p] >> 2
      const px = (i % W) + 0.5
      const py = Math.floor(i / W) + 0.5
      let lx = sunX
      let ly = sunY
      let lz = sunZ
      let fade = 1
      if (!sun) {
        lx = l.x - px
        ly = l.y - py
        lz = l.z
        const flat = Math.sqrt(lx * lx + ly * ly)
        if (l.radius > 0) fade = (1 - Math.min(1, flat / l.radius)) ** 2
        if (spot) fade *= smoothstep(l.cosOuter, l.cosInner, flat > 0 ? -(lx * l.dx + ly * l.dy) / flat : 1)
        const len = Math.sqrt(flat * flat + lz * lz) || 1
        lx /= len
        ly /= len
        lz /= len
      }
      if (fade <= 0) continue
      if (map && !self[p]) fade *= visibility(l, map, px, py, softness, line, range)
      if (fade <= 0) continue
      const nx = nxs[p]
      const ny = nys[p]
      const nz = nzs[p]
      const diffuse = Math.max(0, nx * lx + ny * ly + nz * lz) * fade
      dr[p] += cr * diffuse
      dg[p] += cg * diffuse
      db[p] += cb * diffuse
      if (specular > 0) {
        const hz = lz + 1
        const hl = Math.sqrt(lx * lx + ly * ly + hz * hz) || 1
        const ndoth = (nx * lx + ny * ly + nz * hz) / hl
        if (ndoth > 0) {
          const shine = specular * fade * ndoth ** shininess
          sr[p] += cr * shine
          sg[p] += cg * shine
          sb[p] += cb * shine
        }
      }
    }
  }
  for (let p = 0; p < count; p++) {
    const i = at[p]
    data[i] = (data[i] / 255) * dr[p] * 255 + sr[p] * 255
    data[i + 1] = (data[i + 1] / 255) * dg[p] * 255 + sg[p] * 255
    data[i + 2] = (data[i + 2] / 255) * db[p] * 255 + sb[p] * 255
  }
}

/** How many pixels of RGBA bytes are not fully transparent. @param {Uint8ClampedArray} data */
function countOpaque(data) {
  let n = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) n++
  return n
}
