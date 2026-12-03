// Colour parsing, conversion and mixing in OKLab and OKLCH, where equal steps look equal. The OKLab matrices are Björn
// Ottosson's. Colours come out as hex strings that canvas and SVG both read.

/** @typedef {import('../core/nodes.js').Gradient} Gradient */
/** @typedef {[number, number, number, number]} RGBA sRGB channels and alpha, each 0..1. */
/** @typedef {'oklab' | 'oklch' | 'srgb'} Space */

const NAMED = /** @type {Record<string, string>} */ ({
  black: '#000000', silver: '#c0c0c0', gray: '#808080', grey: '#808080', white: '#ffffff', maroon: '#800000',
  red: '#ff0000', purple: '#800080', fuchsia: '#ff00ff', magenta: '#ff00ff', green: '#008000', lime: '#00ff00',
  olive: '#808000', yellow: '#ffff00', navy: '#000080', blue: '#0000ff', teal: '#008080', aqua: '#00ffff',
  cyan: '#00ffff', orange: '#ffa500', pink: '#ffc0cb', gold: '#ffd700', transparent: '#00000000',
})

const FUNCTION = /^(rgba?|hsla?|oklab|oklch)\(\s*([^)]*)\)$/i

/** Parsed colours by their CSS text; mixes of the same pair of strings repeat every frame. @type {Map<string, RGBA>} */
const cache = new Map()

/** @param {string} part @param {number} full What 100% means for this channel. */
function channel(part, full) {
  return part.endsWith('%') ? (parseFloat(part) / 100) * full : parseFloat(part)
}

/** @param {number} h @param {number} s @param {number} l */
function hslToRgb(h, s, l) {
  /** @param {number} n */
  const f = n => {
    const k = (n + h / 30) % 12
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0), f(8), f(4)]
}

/**
 * Reads a CSS colour: hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb(), hsl(), oklab(), oklch(), or a basic colour name.
 * @param {string} color
 * @returns {RGBA}
 */
export function parse(color) {
  const hit = cache.get(color)
  if (hit) return /** @type {RGBA} */ (hit.slice())
  const text = color.trim().toLowerCase()
  const hex = (NAMED[text] ?? text).match(/^#([0-9a-f]{3,8})$/)
  /** @type {RGBA | undefined} */
  let rgba
  if (hex && [3, 4, 6, 8].includes(hex[1].length)) {
    const h = hex[1].length <= 4 ? [...hex[1]].map(c => c + c).join('') : hex[1]
    rgba = /** @type {RGBA} */ ([0, 2, 4, 6].map(i => (i < h.length ? parseInt(h.slice(i, i + 2), 16) / 255 : 1)))
  } else {
    const fn = FUNCTION.exec(text)
    if (fn) {
      const [values, alphaPart] = fn[2].split('/').map(s => s.trim())
      const parts = values.split(/[\s,]+/).filter(Boolean)
      const alpha = alphaPart ?? parts[3]
      const a = alpha === undefined ? 1 : channel(alpha, 1)
      const kind = fn[1].startsWith('rgb') ? 'rgb' : fn[1].startsWith('hsl') ? 'hsl' : fn[1]
      if (parts.length >= 3) {
        if (kind === 'rgb') rgba = [channel(parts[0], 255) / 255, channel(parts[1], 255) / 255, channel(parts[2], 255) / 255, a]
        else if (kind === 'hsl') {
          const s = channel(parts[1], 1) / (parts[1].endsWith('%') ? 1 : 100)
          const l = channel(parts[2], 1) / (parts[2].endsWith('%') ? 1 : 100)
          rgba = /** @type {RGBA} */ ([...hslToRgb(parseFloat(parts[0]), s, l), a])
        }
        else if (kind === 'oklab') rgba = fromOklab([channel(parts[0], 1), channel(parts[1], 0.4), channel(parts[2], 0.4), a])
        else if (kind === 'oklch') rgba = fromOklch([channel(parts[0], 1), channel(parts[1], 0.4), parseFloat(parts[2]), a])
      }
    }
  }
  if (!rgba || rgba.some(v => !Number.isFinite(v))) {
    throw new TypeError(`color: cannot read "${color}"; use hex, rgb(), hsl(), oklab(), oklch() or a basic colour name`)
  }
  if (cache.size > 2000) cache.clear()
  cache.set(color, /** @type {RGBA} */ (rgba.slice()))
  return /** @type {RGBA} */ (rgba)
}

/** @param {number} c */
const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
/** @param {number} c */
const toGamma = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
/** @param {number} c */
const clamp01 = c => (c < 0 ? 0 : c > 1 ? 1 : c)

/**
 * @param {RGBA} rgba
 * @returns {[number, number, number, number]} L, a, b and alpha.
 */
export function toOklab([r, g, b, alpha]) {
  const lr = toLinear(r)
  const lg = toLinear(g)
  const lb = toLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  ]
}

/**
 * Back to sRGB, clipping each channel into 0..1 where the colour falls outside sRGB.
 * @param {[number, number, number, number]} lab
 * @returns {RGBA}
 */
export function fromOklab([L, a, b, alpha]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    clamp01(toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    clamp01(toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    clamp01(toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
    alpha,
  ]
}

/** @param {RGBA} rgba @returns {[number, number, number, number]} L, C, hue in degrees, and alpha. */
export function toOklch(rgba) {
  const [L, a, b, alpha] = toOklab(rgba)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  return [L, Math.hypot(a, b), hue < 0 ? hue + 360 : hue, alpha]
}

/** @param {[number, number, number, number]} lch @returns {RGBA} */
export function fromOklch([L, C, hue, alpha]) {
  const h = (hue * Math.PI) / 180
  return fromOklab([L, C * Math.cos(h), C * Math.sin(h), alpha])
}

/** @param {RGBA} rgba */
export function format([r, g, b, a]) {
  /** @param {number} v */
  const hex = v => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}${a < 1 ? hex(a) : ''}`
}

/**
 * The colour k of the way from a to b, mixed in `space` with premultiplied alpha as CSS color-mix does. In oklch the
 * hue takes the shorter way round, and a grey borrows the other colour's hue.
 * @param {string} a
 * @param {string} b
 * @param {number} k
 * @param {Space} [space]
 */
export function mix(a, b, k, space = 'oklab') {
  const ca = parse(a)
  const cb = parse(b)
  const alpha = ca[3] + (cb[3] - ca[3]) * k
  if (alpha <= 0) return '#00000000'
  if (space === 'srgb') {
    const out = [0, 1, 2].map(i => (ca[i] * ca[3] + (cb[i] * cb[3] - ca[i] * ca[3]) * k) / alpha)
    return format([out[0], out[1], out[2], alpha])
  }
  if (space === 'oklch') {
    const [L1, C1, H1] = toOklch(ca)
    const [L2, C2, H2] = toOklch(cb)
    let h1 = C1 < 1e-4 ? H2 : H1
    const h2 = C2 < 1e-4 ? h1 : H2
    if (h2 - h1 > 180) h1 += 360
    else if (h1 - h2 > 180) h1 -= 360
    const L = (L1 * ca[3] + (L2 * cb[3] - L1 * ca[3]) * k) / alpha
    const C = (C1 * ca[3] + (C2 * cb[3] - C1 * ca[3]) * k) / alpha
    return format(fromOklch([L, C, h1 + (h2 - h1) * k, alpha]))
  }
  const la = toOklab(ca)
  const lb = toOklab(cb)
  const out = [0, 1, 2].map(i => (la[i] * ca[3] + (lb[i] * cb[3] - la[i] * ca[3]) * k) / alpha)
  return format(fromOklab([out[0], out[1], out[2], alpha]))
}

/** Track types that blend colour strings: `track(keys, { type: oklch })`. */
export const oklab = Object.freeze({ mix: (/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ k) => mix(a, b, k, 'oklab') })
export const oklch = Object.freeze({ mix: (/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ k) => mix(a, b, k, 'oklch') })
export const srgb = Object.freeze({ mix: (/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ k) => mix(a, b, k, 'srgb') })

/**
 * Renderers blend gradient stops in sRGB, so for other spaces this adds `steps` stops inside every pair.
 * @param {[number, string][]} stops
 * @param {Space} space
 * @param {number} steps
 * @returns {[number, string][]}
 */
function expandStops(stops, space, steps) {
  if (stops.length < 2) throw new RangeError('gradient: give at least two stops, like [[0, "#000"], [1, "#fff"]]')
  const sorted = [...stops].sort((x, y) => x[0] - y[0])
  if (space === 'srgb') return sorted.map(([o, c]) => [o, format(parse(c))])
  /** @type {[number, string][]} */
  const out = []
  for (let i = 0; i < sorted.length - 1; i++) {
    const [o0, c0] = sorted[i]
    const [o1, c1] = sorted[i + 1]
    for (let s = 0; s < steps; s++) out.push([o0 + ((o1 - o0) * s) / steps, mix(c0, c1, s / steps, space)])
  }
  const [oLast, cLast] = sorted[sorted.length - 1]
  out.push([oLast, format(parse(cLast))])
  return out
}

/**
 * A linear gradient from `from` to `to`, in the coordinates of the node it fills.
 * @param {{ from: [number, number], to: [number, number], stops: [number, string][], space?: Space, steps?: number }} spec
 *   stops are [offset 0..1, colour]. space defaults to 'oklch'; steps (default 16) is how finely it is sampled.
 * @returns {Gradient}
 */
export function linearGradient({ from, to, stops, space = 'oklch', steps = 16 }) {
  return Object.freeze({ type: 'linear', x0: from[0], y0: from[1], x1: to[0], y1: to[1], stops: expandStops(stops, space, steps) })
}

/**
 * A radial gradient from a circle at `from` with radius r0 to a circle at `to` with radius r1.
 * @param {{ from: [number, number], r0?: number, to?: [number, number], r1: number, stops: [number, string][],
 *   space?: Space, steps?: number }} spec
 * @returns {Gradient}
 */
export function radialGradient({ from, r0 = 0, to = from, r1, stops, space = 'oklch', steps = 16 }) {
  return Object.freeze({
    type: 'radial', x0: from[0], y0: from[1], r0, x1: to[0], y1: to[1], r1, stops: expandStops(stops, space, steps),
  })
}

/**
 * A pixel artist's colour ramp around `color`: darker steps turn toward cool blue and violet, lighter steps toward warm
 * yellow, chroma stays rich in the middle and shadows and goes pale at the top, so a shape shaded with it reads as lit.
 * `color` itself is the middle step.
 * @param {string} color
 * @param {{ steps?: number, hueShift?: number, dark?: number, light?: number }} [options] steps defaults to 5;
 *   hueShift, the degrees the ends turn, to 24; dark and light, the OKLab lightness of the ends, to 0.22 and 0.95.
 * @returns {string[]} Darkest first, as hex.
 */
export function ramp(color, { steps = 5, hueShift = 24, dark = 0.22, light = 0.95 } = {}) {
  if (!Number.isInteger(steps) || steps < 2) throw new RangeError(`ramp: steps must be a whole number of 2 or more, got ${steps}`)
  const [L, C, H, alpha] = toOklch(parse(color))
  const middle = Math.floor((steps - 1) / 2)
  /** Turns h toward `to` by at most `by` degrees, the short way round. @param {number} h @param {number} to @param {number} by */
  const toward = (h, to, by) => {
    const gap = ((to - h + 540) % 360) - 180
    return h + Math.sign(gap) * Math.min(Math.abs(gap), by)
  }
  return Array.from({ length: steps }, (_, i) => {
    if (i === middle) return format(fromOklch([L, C, H, alpha]))
    const below = i < middle
    const u = below ? (middle - i) / middle : (i - middle) / (steps - 1 - middle)
    const lightness = below ? L + (Math.min(dark, L) - L) * u : L + (Math.max(light, L) - L) * u
    const chroma = C * (below ? 1 - 0.25 * u : 1 - 0.7 * u)
    // Greys have no hue to turn.
    const hue = C < 1e-4 ? H : toward(H, below ? 265 : 95, hueShift * u)
    return format(fromOklch([lightness, chroma, hue, alpha]))
  })
}
