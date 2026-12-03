// Image effects for a group's `effects` prop. Each parameter may be a Value, so an effect can be animated. The
// satsuei preset is the finishing pass of anime photography: soft diffusion, a coloured light gradient, a vignette.
// The colour effects are grading as in After Effects or Resolve: levels, curves, adjust, tint, LUTs and keying.

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/** @typedef {import('../core/nodes.js').Effect} Effect */

/** @param {string} type @param {Record<string, unknown>} options @returns {Effect} */
const effect = (type, options) => /** @type {Effect} */ (Object.freeze({ type, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) }))

/** A blur of `radius` px. @param {Value<number>} [radius] Default 4. */
export const blur = (radius = 4) => effect('blur', { radius })

/**
 * Glow: what is brighter than `threshold` (0..1) spreads by `radius` px and is screened back on.
 * @param {{ radius?: Value<number>, strength?: Value<number>, threshold?: Value<number> }} [options] Defaults 12, 1, 0.6.
 */
export const glow = ({ radius, strength, threshold } = {}) => effect('glow', { radius, strength, threshold })

/**
 * Diffusion: a blurred copy of the whole layer screened back on, the soft bloom of anime photography.
 * @param {{ radius?: Value<number>, strength?: Value<number> }} [options] Defaults 16 and 0.5.
 */
export const diffusion = ({ radius, strength } = {}) => effect('diffusion', { radius, strength })

/**
 * Film grain that changes every frame but is the same each time a frame is drawn.
 * @param {{ amount?: Value<number>, size?: Value<number>, seed?: Value<number> }} [options] Defaults 0.08, 1.5 px, 0.
 */
export const grain = ({ amount, size, seed } = {}) => effect('grain', { amount, size, seed })

/**
 * Para: a gradient from one colour to another laid over the layer, inside its own shape, with a blend mode.
 * @param {{ from?: Value<string>, to?: Value<string>, angle?: Value<number>, blend?: Value<string>,
 *   opacity?: Value<number> }} [options] angle is the direction from `from` to `to`, in degrees clockwise from right
 *   (90 runs top to bottom). blend defaults to 'screen'.
 */
export const para = ({ from, to, angle, blend, opacity } = {}) => effect('para', { from, to, angle, blend, opacity })

/**
 * Darkens toward the frame's edges.
 * @param {{ strength?: Value<number>, radius?: Value<number> }} [options] strength defaults to 0.4; radius, the
 *   share of the way to the corners where darkening starts, to 0.7.
 */
export const vignette = ({ strength, radius } = {}) => effect('vignette', { strength, radius })

/**
 * Levels: input black and white points and a gamma, then output black and white. Each is a number, or [r, g, b] for
 * one value per channel.
 * @param {{ black?: Value<number | number[]>, white?: Value<number | number[]>, gamma?: Value<number | number[]>,
 *   outBlack?: Value<number | number[]>, outWhite?: Value<number | number[]> }} [options] Defaults 0, 1, 1, 0, 1.
 */
export const levels = ({ black, white, gamma, outBlack, outWhite } = {}) => effect('levels', { black, white, gamma, outBlack, outWhite })

/**
 * Curves: [x, y] points from 0 to 1 joined by a curve that never overshoots them. `points` shapes all three channels,
 * then `red`, `green` and `blue` shape their own.
 * @param {{ points?: Value<[number, number][]>, red?: Value<[number, number][]>, green?: Value<[number, number][]>,
 *   blue?: Value<[number, number][]> }} [options] A curve left out is a straight line.
 */
export const curves = ({ points, red, green, blue } = {}) => effect('curves', { points, red, green, blue })

/**
 * Exposure in stops, contrast and saturation as multipliers (1 leaves them as they are), brightness added, and the hue
 * turned by degrees, applied in that order.
 * @param {{ exposure?: Value<number>, contrast?: Value<number>, brightness?: Value<number>, saturation?: Value<number>,
 *   hue?: Value<number> }} [options] Defaults 0, 1, 0, 1, 0.
 */
export const adjust = ({ exposure, contrast, brightness, saturation, hue } = {}) => effect('adjust', { exposure, contrast, brightness, saturation, hue })

/**
 * Tint: each pixel's luma picks a colour between `black` and `white`, mixed in by `amount`, as After Effects' Tint.
 * @param {{ black?: Value<string>, white?: Value<string>, amount?: Value<number> }} [options] Defaults '#000000',
 *   '#ffffff', 1.
 */
export const tint = ({ black, white, amount } = {}) => effect('tint', { black, white, amount })

/**
 * Multiply and screen colours, as Live2D sets them on a part: the colour is multiplied by `multiply`, then screened
 * with `screen`. Recolours pictures that a palette cannot reach, and a white `screen` flashes a hit. Each colour's
 * alpha is how much of it applies.
 * @param {{ multiply?: Value<string>, screen?: Value<string> }} [options] Defaults '#ffffff' and '#000000', no change.
 */
export const colorize = ({ multiply, screen } = {}) => effect('colorize', { multiply, screen })

/**
 * Any colour matrix: 20 numbers, four rows (r, g, b, a) of r, g, b, a and an offset from 0 to 1, as in feColorMatrix.
 * @param {Value<number[]>} values
 */
export const colorMatrix = values => effect('colorMatrix', { values })

/**
 * A LUT from a .cube file, read by parseCube, mixed in by `amount`.
 * @param {import('../renderer/grade.js').Cube} cube @param {{ amount?: Value<number> }} [options] amount defaults to 1.
 */
export function lut(cube, { amount } = {}) {
  if (!cube || !(cube.data instanceof Float32Array) || (cube.type !== '1d' && cube.type !== '3d')) {
    throw new TypeError('lut: pass a cube from parseCube(text)')
  }
  return effect('lut', { cube, amount })
}

/**
 * Chroma key: pixels whose colour is near `color` turn transparent, and what is left of that colour on the edges
 * (spill) is taken out. Pick `color` from the screen itself. tolerance and softness are distances in units of the
 * key's own colourfulness, so a dim part of the screen keys as well as a bright one.
 * @param {{ color?: Value<string>, tolerance?: Value<number>, softness?: Value<number>, spill?: Value<number> }}
 *   [options] Defaults '#00b140', 0.3, 0.3, 0.6.
 */
export const chromaKey = ({ color, tolerance, softness, spill } = {}) => effect('chromaKey', { color, tolerance, softness, spill })

/**
 * A drop shadow: the layer's shape under it, moved by x and y, blurred and coloured. scale and skew squash or slant the
 * shape around `origin` first, for shadows on a floor (see contactShadow and castShadow). spread, 0 to 1, hardens the
 * blurred edge outward.
 * @param {{ x?: Value<number>, y?: Value<number>, blur?: Value<number>, spread?: Value<number>, color?: Value<string>,
 *   scale?: Value<number | [number, number]>, skew?: Value<number>, origin?: Value<[number, number]> }} [options]
 *   Defaults 0, 8, 12 px, 0, 'rgba(0, 0, 0, 0.5)', 1, 0 degrees, [0, 0]. origin is in scene px.
 */
export const shadow = ({ x, y, blur, spread, color, scale, skew, origin } = {}) => effect('shadow', { x, y, blur, spread, color, scale, skew, origin })

/**
 * The squashed, soft shadow right under something that stands on the floor at `ground` (a y in scene px).
 * @param {{ ground: Value<number>, height?: Value<number>, blur?: Value<number>, color?: Value<string>, x?: Value<number> }}
 *   options height is how tall the shadow is against the shape, 0.12 by default; blur 10 px; color 'rgba(0, 0, 0, 0.45)'.
 */
export function contactShadow({ ground, height = 0.12, blur = 10, color = 'rgba(0, 0, 0, 0.45)', x = 0 }) {
  if (ground === undefined) throw new TypeError('contactShadow: give ground, the y of the floor in scene px')
  return shadow({ x, y: 0, blur, color, scale: mapValue(height, h => [1, h]), origin: mapValue(ground, g => [0, g]) })
}

/**
 * The shadow a light throws along the floor: the shape flipped down at `ground`, squashed to `length` of its height and
 * slanted by `angle` degrees (positive leans right).
 * @param {{ ground: Value<number>, angle?: Value<number>, length?: Value<number>, blur?: Value<number>,
 *   color?: Value<string> }} options Defaults 40 degrees, 0.6, 6 px, 'rgba(0, 0, 0, 0.4)'.
 */
export function castShadow({ ground, angle = 40, length = 0.6, blur = 6, color = 'rgba(0, 0, 0, 0.4)' }) {
  if (ground === undefined) throw new TypeError('castShadow: give ground, the y of the floor in scene px')
  return shadow({ x: 0, y: 0, blur, color, scale: mapValue(length, l => [1, -l]), skew: angle, origin: mapValue(ground, g => [0, g]) })
}

/**
 * Shade inside the layer's shape along the edges its offset uncovers, as Photoshop's inner shadow.
 * @param {{ x?: Value<number>, y?: Value<number>, blur?: Value<number>, spread?: Value<number>, color?: Value<string>,
 *   blend?: Value<string> }} [options] Defaults 4, 4, 6 px, 0, 'rgba(0, 0, 0, 0.5)', 'multiply'.
 */
export const innerShadow = ({ x, y, blur, spread, color, blend } = {}) => effect('innerShadow', { x, y, blur, spread, color, blend })

/**
 * Cel shading for a part: the side away from the light, cut by the part's own outline moved `distance` px toward the
 * light, as a toon tone. `angle` is the direction the light travels, in degrees clockwise from right (45 comes from
 * the top left). softness blurs the terminator.
 * @param {{ angle?: Value<number>, distance?: Value<number>, softness?: Value<number>, color?: Value<string>,
 *   blend?: Value<string> }} [options] Defaults 45, 16 px, 0, 'rgba(60, 40, 120, 0.4)', 'multiply'.
 */
export function tone({ angle = 45, distance = 16, softness = 0, color = 'rgba(60, 40, 120, 0.4)', blend = 'multiply' } = {}) {
  return innerShadow({ ...along(angle, distance, -1), blur: softness, color, blend })
}

/**
 * The lit rim of a part: the side the light hits, cut the same way as tone and screened on.
 * @param {{ angle?: Value<number>, distance?: Value<number>, softness?: Value<number>, color?: Value<string>,
 *   blend?: Value<string> }} [options] Defaults 45, 6 px, 0, 'rgba(255, 244, 214, 0.6)', 'screen'.
 */
export function highlight({ angle = 45, distance = 6, softness = 0, color = 'rgba(255, 244, 214, 0.6)', blend = 'screen' } = {}) {
  return innerShadow({ ...along(angle, distance, 1), blur: softness, color, blend })
}

/**
 * x and y `sign * distance` along `angle`, each a Value when either input is.
 * @param {Value<number>} angle @param {Value<number>} distance @param {number} sign
 */
function along(angle, distance, sign) {
  /** @param {number} t @param {(a: number) => number} trig */
  const part = (t, trig) => sign * read(distance, t) * trig((read(angle, t) * Math.PI) / 180)
  if (typeof angle !== 'function' && typeof distance !== 'function') return { x: part(0, Math.cos), y: part(0, Math.sin) }
  return { x: (/** @type {number} */ t) => part(t, Math.cos), y: (/** @type {number} */ t) => part(t, Math.sin) }
}

/**
 * @template T
 * @param {Value<T>} v @param {number} t @returns {T}
 */
const read = (v, t) => (typeof v === 'function' ? /** @type {(t: number) => T} */ (v)(t) : v)

/**
 * A Value made from another, staying constant when the input is.
 * @template T, U
 * @param {Value<T>} v @param {(value: T) => U} fn @returns {Value<U>}
 */
const mapValue = (v, fn) => (typeof v === 'function' ? (/** @type {number} */ t) => fn(read(v, t)) : fn(v))

/**
 * Big pixels: each block of `size` px, counted from the frame's top left, becomes its mean colour.
 * @param {Value<number>} [size] Default 4.
 */
export const pixelate = (size = 4) => effect('pixelate', { size })

/**
 * Ordered dithering: each pixel moves by a Bayer threshold, then snaps to the nearest `palette` colour (in OKLab), or
 * to `levels` steps per channel when there is no palette. size is the dither cell in px; match it to pixelate's size
 * so each big pixel dithers as one. amount 0 snaps without dithering.
 * @param {{ palette?: Value<string[]>, levels?: Value<number>, size?: Value<number>, amount?: Value<number>,
 *   matrix?: Value<2 | 4 | 8> }} [options] Defaults no palette, 4 levels, 1 px, 1, a 4 by 4 matrix. A palette holds 2 to
 *   64 colours.
 */
export const dither = ({ palette, levels: steps, size, amount, matrix } = {}) => effect('dither', { palette, levels: steps, size, amount, matrix })

/**
 * A light for lighting(): a lamp at (x, y), `z` px above the layer, whose pool fades out at `radius` px (0 never fades).
 * Each part may be a Value.
 * @param {{ x?: Value<number>, y?: Value<number>, z?: Value<number>, color?: Value<string>, intensity?: Value<number>,
 *   radius?: Value<number> }} [options] Defaults 0, 0, 100 px, '#ffffff', 1, 0.
 */
export const pointLight = (options = {}) => Object.freeze({ type: 'point', ...options })

/**
 * A light for lighting() from far away, as the sun: its rays travel at `angle` degrees clockwise from right (90 comes
 * from the top) and arrive `elevation` degrees above the layer (90 is straight on).
 * @param {{ angle?: Value<number>, elevation?: Value<number>, color?: Value<string>, intensity?: Value<number> }}
 *   [options] Defaults 90, 45, '#ffffff', 1.
 */
export const sunLight = (options = {}) => Object.freeze({ type: 'sun', ...options })

/**
 * A light for lighting() that points `angle` degrees clockwise from right, lighting a cone `cone` degrees to each side
 * with an edge `edge` degrees soft, as a stage light seen from above.
 * @param {{ x?: Value<number>, y?: Value<number>, z?: Value<number>, angle?: Value<number>, cone?: Value<number>,
 *   edge?: Value<number>, color?: Value<string>, intensity?: Value<number>, radius?: Value<number> }} [options]
 *   Defaults 0, 0, 100 px, 90, 30, 10, '#ffffff', 1, 0.
 */
export const spotLight = (options = {}) => Object.freeze({ type: 'spot', ...options })

/**
 * Lights the layer as a surface, as 2D lights in Godot or Unity do: each light adds diffuse light where the surface
 * faces it, and shine when `specular` is above 0, over an `ambient` colour that lights everything. The surface bulges
 * along the layer's edges by `bevel` px (its shape, blurred, read as height; `depth` sets how steep), or follows
 * `normals`, a node drawn in the layer's place as a normal map (red right, green up unless normalY is 'down', blue
 * toward the viewer). `occluders`, a node drawn the same way, casts shadows from every light that has no line of sight
 * past it; softness, 0 to 1, widens their edges. Everything is computed the same way in Canvas 2D and WebGL2; SVG has
 * no normal maps or shadows and lights the bevel only.
 * @param {{ lights: Value<ReadonlyArray<Record<string, any>>>, ambient?: Value<string>, bevel?: Value<number>,
 *   depth?: Value<number>, normals?: import('../core/nodes.js').Node, normalY?: 'up' | 'down', specular?: Value<number>,
 *   shininess?: Value<number>, occluders?: import('../core/nodes.js').Node, softness?: Value<number> }} options
 *   Defaults '#1e1e28', 6 px, 1, no normal map, 'up', 0, 24, no occluders, 0.3. At most 8 lights.
 */
export function lighting({ lights, ambient, bevel, depth, normals, normalY, specular, shininess, occluders, softness }) {
  if (lights === undefined) throw new TypeError('lighting: give lights, such as [pointLight({ x, y })]')
  return effect('lighting', { lights, ambient, bevel, depth, normals, normalY, specular, shininess, occluders, softness })
}

/**
 * Moves the layer's pixels by a list of warps, such as ripple() and shockwave(), each centred at a scene point. Canvas
 * 2D and WebGL2 compute the same moves; SVG moves pixels through a displacement map, without shading or colour split.
 * @param {Value<ReadonlyArray<Record<string, any>>>} warps At most 8.
 */
export const distort = warps => effect('distort', { warps })

/**
 * A warp that starts at `start` seconds, or whose `age` is given.
 * @param {string} type @param {Record<string, any>} options
 */
function timed(type, { start, age, ...rest }) {
  if (age === undefined && start === undefined) return Object.freeze({ type, ...rest })
  return Object.freeze({ type, ...rest, age: age ?? ((/** @type {number} */ t) => t - /** @type {number} */ (start)) })
}

/**
 * Water rings from (x, y), starting at `start` s: amp px high, wavelength px apart, travelling at speed px/s,
 * fading by `decay` a second; `rings` of them, with `shine` lighting their slopes.
 * @param {{ x: Value<number>, y: Value<number>, start?: number, age?: Value<number>, amp?: Value<number>,
 *   wavelength?: Value<number>, speed?: Value<number>, decay?: Value<number>, rings?: Value<number>,
 *   shine?: Value<number> }} options Defaults 6, 40, 260, 1.2, 4, 0.15.
 */
export const ripple = options => timed('ripple', options)

/**
 * One ring pushing out from (x, y), as a blast's, with red and blue split along it.
 * @param {{ x: Value<number>, y: Value<number>, start?: number, age?: Value<number>, amp?: Value<number>,
 *   width?: Value<number>, speed?: Value<number>, decay?: Value<number>, split?: Value<number> }} options Defaults
 *   30, 40, 900, 2.5, 0.15.
 */
export const shockwave = options => timed('shockwave', options)

/**
 * Magnifies a disc of `radius` around (x, y) by `amount` (below 0 pinches it).
 * @param {{ x: Value<number>, y: Value<number>, amount?: Value<number>, radius?: Value<number> }} options Defaults
 *   0.4, 200.
 */
export const bulge = options => Object.freeze({ type: 'bulge', ...options })

/**
 * Turns a disc of `radius` around (x, y) by `angle` radians in its middle, less toward its edge.
 * @param {{ x: Value<number>, y: Value<number>, angle?: Value<number>, radius?: Value<number> }} options Defaults 2,
 *   220.
 */
export const swirl = options => Object.freeze({ type: 'swirl', ...options })

/**
 * Shifts a disc of `radius` around (x, y) by dx, dy, most in its middle; radius 0 shifts everything.
 * @param {{ x?: Value<number>, y?: Value<number>, dx: Value<number>, dy: Value<number>, radius?: Value<number> }}
 *   options
 */
export const push = options => Object.freeze({ type: 'push', ...options })

/**
 * Cracks out from (x, y) as in broken glass: `cracks` straight lines and broken rings within `radius`, each shard
 * shifted up to `shift` px, the lines darkened by `darkness`. The same `seed` always breaks the same way.
 * @param {{ x: Value<number>, y: Value<number>, radius?: Value<number>, shift?: Value<number>, cracks?: Value<number>,
 *   darkness?: Value<number>, seed?: number }} options Defaults 300, 4, 11, 0.6, 1.
 */
export const crack = options => Object.freeze({ type: 'crack', ...options })

/**
 * Corner pin: lays the layer's `box` (x, y, w, h in scene px, the whole frame by default) onto four corners `to`, in
 * perspective, as a picture laid on a tracked screen. Use tracking().plane() for corners that follow footage.
 * @param {{ to: Value<ReadonlyArray<readonly [number, number]>>, box?: Value<readonly [number, number, number, number]> }}
 *   options to holds the corners clockwise from the top left.
 */
export function cornerPin({ to, box }) {
  if (to === undefined) throw new TypeError('cornerPin: give to, four corners clockwise from the top left')
  return effect('cornerPin', { to, box })
}

/**
 * Light wrap: where the layer's edge meets what is behind it, the backdrop, blurred by `radius` px, is screened on, as
 * light spills round a real object in front of a bright background. It needs what is behind the layer, which SVG
 * cannot read, so SVG leaves the layer as it is.
 * @param {{ radius?: Value<number>, amount?: Value<number> }} [options] Defaults 12, 0.6.
 */
export const lightWrap = ({ radius, amount } = {}) => effect('lightWrap', { radius, amount })

/**
 * Reads a .cube LUT file (Adobe's format, which Resolve and most grading tools write), 1D or 3D.
 * @param {string} text
 * @returns {import('../renderer/grade.js').Cube}
 */
export function parseCube(text) {
  if (typeof text !== 'string') throw new TypeError('parseCube: pass the text of a .cube file')
  /** @type {'1d' | '3d' | null} */
  let type = null
  let size = 0
  let min = [0, 0, 0]
  let max = [1, 1, 1]
  /** @type {number[]} */
  const values = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const [word, ...rest] = line.split(/\s+/)
    const numbers = rest.map(Number)
    switch (word.toUpperCase()) {
      case 'TITLE':
        continue
      case 'LUT_1D_SIZE':
      case 'LUT_3D_SIZE':
        type = word.toUpperCase() === 'LUT_1D_SIZE' ? '1d' : '3d'
        size = numbers[0]
        continue
      case 'DOMAIN_MIN':
        min = numbers
        continue
      case 'DOMAIN_MAX':
        max = numbers
        continue
      case 'LUT_1D_INPUT_RANGE':
      case 'LUT_3D_INPUT_RANGE':
        min = [numbers[0], numbers[0], numbers[0]]
        max = [numbers[1], numbers[1], numbers[1]]
        continue
    }
    const row = line.split(/\s+/).map(Number)
    if (row.length !== 3 || !row.every(Number.isFinite)) throw new TypeError(`parseCube: cannot read the line "${line}"`)
    values.push(...row)
  }
  if (!type || !Number.isInteger(size) || size < 2) throw new TypeError('parseCube: the file names no LUT_1D_SIZE or LUT_3D_SIZE of 2 or more')
  const expected = (type === '3d' ? size ** 3 : size) * 3
  if (values.length !== expected) throw new TypeError(`parseCube: a ${type.toUpperCase()} LUT of size ${size} needs ${expected / 3} rows, got ${values.length / 3}`)
  if (min.length !== 3 || max.length !== 3 || [0, 1, 2].some(c => !(max[c] > min[c]))) throw new TypeError('parseCube: DOMAIN_MIN must be below DOMAIN_MAX on every channel')
  return Object.freeze({ type, size, min: Object.freeze(min), max: Object.freeze(max), data: Float32Array.from(values) })
}

/**
 * The satsuei finishing look as one list: diffusion, a warm light from above, a vignette and fine grain. Pass false
 * for any part to leave it out, or options to change it.
 * @param {{ diffusion?: false | Parameters<typeof diffusion>[0], light?: false | Parameters<typeof para>[0],
 *   vignette?: false | Parameters<typeof vignette>[0], grain?: false | Parameters<typeof grain>[0] }} [parts]
 * @returns {Effect[]}
 */
export function satsuei(parts = {}) {
  /** @type {Effect[]} */
  const out = []
  if (parts.diffusion !== false) out.push(diffusion({ radius: 16, strength: 0.3, ...parts.diffusion }))
  if (parts.light !== false) out.push(para({ from: 'rgba(255, 236, 200, 0.45)', to: 'rgba(255, 236, 200, 0)', angle: 90, blend: 'screen', ...parts.light }))
  if (parts.vignette !== false) out.push(vignette({ strength: 0.35, radius: 0.65, ...parts.vignette }))
  if (parts.grain !== false) out.push(grain({ amount: 0.05, size: 1.2, ...parts.grain }))
  return out
}
