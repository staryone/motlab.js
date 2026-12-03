/** @typedef {import('./path.js').Path} Path */

/**
 * @template T
 * @typedef {import('./math.js').Value<T>} Value
 */

/**
 * Properties every node takes. Each may be a constant or a function of the node's local time.
 * @typedef {object} CommonProps
 * @property {string} [id] Stable name, unique in a scene; letters, digits, - and _ only.
 * @property {Value<number>} [x] Position in px, relative to the parent.
 * @property {Value<number>} [y]
 * @property {Value<number>} [rotation] Degrees, clockwise.
 * @property {Value<number | [number, number]>} [scale]
 * @property {Value<number>} [skew] Degrees, shearing x along y like CSS skewX, applied between rotation and scale.
 * @property {Value<[number, number]>} [anchor] The point, in px from the node's origin, that x and y place and that
 *   rotation and scale turn around.
 * @property {Value<number>} [opacity] 0..1, multiplied into every child.
 * @property {Value<boolean>} [visible] false skips the node and its children.
 * @property {Value<number>} [z] Draw order within the parent: higher is in front; ties keep code order.
 * @property {Value<BlendMode>} [blend] How the node mixes with what is under it. On a group it blends the group as
 *   one layer.
 */

/**
 * @typedef {'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn'
 *   | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity'
 *   | 'add'} BlendMode
 */

/**
 * A gradient fill or stroke, in the node's own coordinates. The color addon builds these with perceptual colour steps.
 * @typedef {{ type: 'linear', x0: number, y0: number, x1: number, y1: number, stops: [number, string][] }
 *   | { type: 'radial', x0: number, y0: number, r0: number, x1: number, y1: number, r1: number, stops: [number, string][] }
 * } Gradient
 */

/**
 * Props only groups and component instances take.
 * @typedef {object} LayerProps
 * @property {{ node: Node, mode?: 'alpha' | 'alpha-inverted' | 'luma' | 'luma-inverted' }} [matte] Shows the group only
 *   where `node` is drawn (alpha) or bright (luma). The matte node uses the group's coordinates and time and is not
 *   drawn itself.
 * @property {Value<boolean>} [isolate] Composites the children as one layer, so opacity and blend apply to the whole.
 * @property {Value<number>} [time] Remaps time for the children: they see time(t) instead of t, as a precomp does.
 * @property {{ samples?: number | 'auto', shutter?: number, max?: number, step?: number }} [motionBlur] Averages
 *   `samples` (default 8) moments across `shutter` seconds (default 1/60) centred on t, including the group's own
 *   motion. 'auto' takes as many as the fastest point needs for a sample every `step` px (default 2), up to `max`
 *   (default 32), and none while nothing moves.
 * @property {Value<ReadonlyArray<Effect>>} [effects] Image effects applied to the group as one layer, in order, such
 *   as those the fx addon builds.
 */

/**
 * An image effect on a layer. Each parameter may be a Value; missing ones take the defaults in EFFECTS.
 * @typedef {{ type: keyof typeof EFFECTS } & Record<string, any>} Effect
 */

/**
 * Effect types and their parameters' defaults. Sizes are scene px. blur softens; glow adds a blurred copy of what is
 * brighter than `threshold`; diffusion is the soft bloom of anime photography (satsuei); grain adds film noise;
 * para lays a gradient over the layer with a blend mode, inside its shape; vignette darkens toward the edges. The
 * colour effects (levels to chromaKey) change colour that is not premultiplied, so edges keep their shape. shadow lays
 * the layer's shape under it, moved, blurred and coloured, and can be squashed or slanted around `origin` onto a
 * floor; innerShadow shades the inside of the shape along the edges the offset uncovers. pixelate averages blocks of
 * `size` px from the frame's top left; dither quantizes to a palette or to `levels` per channel through a Bayer matrix.
 * lighting lights the layer as a surface: lights, an ambient colour, a bevel or normal map, and shadows from occluders.
 * distort moves pixels (ripples, shockwaves, bulges, swirls, pushes, cracks); cornerPin lays the layer's `box` onto four corners
 * in perspective; lightWrap spills the blurred backdrop over the layer's edges.
 */
export const EFFECTS = Object.freeze({
  blur: Object.freeze({ radius: 4 }),
  glow: Object.freeze({ radius: 12, strength: 1, threshold: 0.6 }),
  diffusion: Object.freeze({ radius: 16, strength: 0.5 }),
  grain: Object.freeze({ amount: 0.08, size: 1.5, seed: 0 }),
  para: Object.freeze({ from: 'rgba(255, 255, 255, 0.5)', to: 'rgba(255, 255, 255, 0)', angle: 90, blend: 'screen', opacity: 1 }),
  vignette: Object.freeze({ strength: 0.4, radius: 0.7 }),
  levels: Object.freeze({ black: 0, white: 1, gamma: 1, outBlack: 0, outWhite: 1 }),
  curves: Object.freeze({ points: null, red: null, green: null, blue: null }),
  adjust: Object.freeze({ exposure: 0, contrast: 1, brightness: 0, saturation: 1, hue: 0 }),
  tint: Object.freeze({ black: '#000000', white: '#ffffff', amount: 1 }),
  colorize: Object.freeze({ multiply: '#ffffff', screen: '#000000' }),
  colorMatrix: Object.freeze({ values: Object.freeze([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]) }),
  lut: Object.freeze({ cube: null, amount: 1 }),
  chromaKey: Object.freeze({ color: '#00b140', tolerance: 0.3, softness: 0.3, spill: 0.6 }),
  shadow: Object.freeze({ x: 0, y: 8, blur: 12, spread: 0, color: 'rgba(0, 0, 0, 0.5)', scale: 1, skew: 0, origin: Object.freeze([0, 0]) }),
  innerShadow: Object.freeze({ x: 4, y: 4, blur: 6, spread: 0, color: 'rgba(0, 0, 0, 0.5)', blend: 'multiply' }),
  pixelate: Object.freeze({ size: 4 }),
  dither: Object.freeze({ palette: null, levels: 4, size: 1, amount: 1, matrix: 4 }),
  lighting: Object.freeze({
    lights: Object.freeze([]), ambient: '#1e1e28', bevel: 6, depth: 1, normals: null, normalY: 'up', specular: 0, shininess: 24,
    occluders: null, softness: 0.3,
  }),
  distort: Object.freeze({ warps: Object.freeze([]) }),
  cornerPin: Object.freeze({ to: null, box: null }),
  lightWrap: Object.freeze({ radius: 12, amount: 0.6 }),
})

/** Built-in transitions; a transition can also run GLSL written for gl-transitions. */
export const TRANSITIONS = Object.freeze(['fade', 'wipe', 'slide', 'circle', 'zoom', 'dissolve'])

/**
 * Offsets for one unit (grapheme, word or line) of a split text, relative to where the text layout puts it.
 * @typedef {object} UnitStyle
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [rotation] Degrees around the unit's centre on the baseline.
 * @property {number} [scale]
 * @property {number} [opacity] Multiplied into the text's opacity.
 * @property {string} [fill]
 */

/**
 * Gives unit i of n its style at time t. `units` is every unit, for functions that skip spaces or look at neighbours.
 * @typedef {(i: number, n: number, t: number, unit: string, units: readonly string[]) => UnitStyle | null | undefined} UnitFn
 */

/**
 * @typedef {object} ShapeStyle
 * @property {Value<string | Gradient>} [fill] A CSS colour or a gradient. Black when neither fill nor stroke is given,
 *   as in SVG.
 * @property {Value<string | Gradient>} [stroke]
 * @property {Value<number>} [strokeWidth]
 * @property {Value<'butt' | 'round' | 'square'>} [lineCap]
 * @property {Value<'miter' | 'round' | 'bevel'>} [lineJoin]
 * @property {Value<number[]>} [dash]
 * @property {Value<number>} [dashOffset]
 */

/** @typedef {CommonProps & ShapeStyle & { path: Value<Path> }} ShapeProps */
/** @typedef {CommonProps & ShapeStyle & { w: Value<number>, h: Value<number>, radius?: Value<number | number[]> }} RectProps */
/** @typedef {CommonProps & ShapeStyle & { w: Value<number>, h: Value<number> }} EllipseProps */
/**
 * @typedef {CommonProps & {
 *   text: Value<string>, font?: Value<string>, align?: Value<'left' | 'right' | 'center' | 'start' | 'end'>,
 *   baseline?: Value<'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom'>,
 *   fill?: Value<string | Gradient>, stroke?: Value<string | Gradient>, strokeWidth?: Value<number>,
 *   lineHeight?: Value<number>, width?: Value<number>,
 *   split?: Value<'grapheme' | 'word' | 'line'>, perUnit?: UnitFn | UnitFn[]
 * }} TextProps
 * lineHeight is in px (default 1.2 times the font size); width wraps lines at spaces. split cuts the text into units
 * and perUnit gives each unit its offsets at time t.
 */
/**
 * @typedef {CommonProps & { src: Value<string>, w?: Value<number>, h?: Value<number>,
 *   crop?: Value<readonly [number, number, number, number]>, smooth?: Value<boolean>, tint?: Value<string> }} ImageProps
 * crop is [x, y, w, h] of the source image to draw, for sprite sheets; w and h default to the crop's size. smooth: false
 * keeps pixel art sharp when scaled. tint multiplies the picture's colours by a CSS colour, as Pixi's and Spine's tint
 * do, for a hit flash or a darker copy without a layer.
 */

/**
 * @typedef {CommonProps & { src: Value<string>, time?: Value<number>, w?: Value<number>, h?: Value<number>,
 *   crop?: Value<readonly [number, number, number, number]>, smooth?: Value<boolean> }} VideoProps
 * src names a key of the scene's assets.videos; time is the moment of the footage to show, in its own seconds, and
 * defaults to the node's local time.
 */

/**
 * Numbers per copy in an instances node's data: x, y, rotation in degrees, scale x, scale y, opacity, and an index
 * into `colors` (-1 keeps the base's own fill).
 */
export const STRIDE = 7

/**
 * @typedef {CommonProps & { base: Node, data: Value<Float32Array | Float64Array>, colors?: string[] }} InstancesProps
 * base is drawn once per copy. data must be a new array on every call, never one reused between frames.
 */
/** @typedef {CommonProps & { draw: (ctx: any, t: number) => void }} DrawProps */

/**
 * @typedef {object} Node
 * @property {string} kind
 * @property {Readonly<Record<string, any>>} props
 * @property {ReadonlyArray<Node> | ((t: number) => ReadonlyArray<Node>)} [children]
 */

export const COMMON = ['id', 'x', 'y', 'rotation', 'scale', 'skew', 'anchor', 'opacity', 'visible', 'z', 'blend']
const STYLE = ['fill', 'stroke', 'strokeWidth', 'lineCap', 'lineJoin', 'dash', 'dashOffset']
const LAYER = ['matte', 'isolate', 'time', 'motionBlur', 'effects']

/** Properties each kind of node accepts besides COMMON. */
export const KIND_PROPS = Object.freeze({
  group: LAYER,
  timeline: [],
  instance: LAYER,
  shape: ['path', ...STYLE],
  rect: ['w', 'h', 'radius', ...STYLE],
  ellipse: ['w', 'h', ...STYLE],
  text: ['text', 'font', 'align', 'baseline', 'fill', 'stroke', 'strokeWidth', 'lineHeight', 'width', 'split', 'perUnit'],
  image: ['src', 'w', 'h', 'crop', 'smooth', 'tint'],
  video: ['src', 'time', 'w', 'h', 'crop', 'smooth'],
  mesh: ['src', 'points', 'uvs', 'triangles', 'smooth', 'tint'],
  transition: ['progress', 'effect', 'params', 'box'],
  draw: ['draw'],
  instances: ['base', 'data', 'colors'],
})

/** @type {Record<string, string[]>} */
const REQUIRED = {
  shape: ['path'], rect: ['w', 'h'], ellipse: ['w', 'h'], text: ['text'], image: ['src'], video: ['src'], mesh: ['src', 'points', 'uvs', 'triangles'], transition: ['progress'], draw: ['draw'], instances: ['base', 'data'],
}
const INSTANCE_BASES = ['shape', 'rect', 'ellipse', 'text', 'image']

export const ID_PATTERN = /^[A-Za-z0-9_-]+$/

/**
 * Checks a node's props and returns them frozen.
 * @param {keyof typeof KIND_PROPS} kind
 * @param {Record<string, any>} props
 */
export function checkProps(kind, props) {
  if (props === null || typeof props !== 'object') throw new TypeError(`${kind}: props must be an object`)
  const allowed = /** @type {readonly string[]} */ (KIND_PROPS[kind])
  for (const name of Object.keys(props)) {
    if (!COMMON.includes(name) && !allowed.includes(name)) {
      throw new TypeError(`${kind}: unknown prop "${name}". It takes ${[...COMMON, ...allowed].join(', ')}`)
    }
  }
  for (const name of REQUIRED[kind] ?? []) {
    if (props[name] === undefined) throw new TypeError(`${kind}: "${name}" is required`)
  }
  if (props.id !== undefined && (typeof props.id !== 'string' || !ID_PATTERN.test(props.id))) {
    throw new TypeError(`${kind}: id "${props.id}" may only use letters, digits, - and _`)
  }
  if (kind === 'draw' && typeof props.draw !== 'function') throw new TypeError('draw: "draw" must be a function (ctx, t) => void')
  const { matte, motionBlur, perUnit } = props
  if (matte !== undefined) {
    if (!matte || !isNode(matte.node)) throw new TypeError(`${kind}: matte must be { node, mode }, with a node to cut by`)
    if (!MATTE_MODES.includes(matte.mode ?? 'alpha')) {
      throw new RangeError(`${kind}: matte mode must be ${MATTE_MODES.join(', ')}, got ${matte.mode}`)
    }
  }
  if (motionBlur !== undefined) {
    const { samples = 8, shutter = 1 / 60, max = 32, step = 2 } = motionBlur ?? {}
    if (samples !== 'auto' && (!Number.isInteger(samples) || samples < 2)) throw new RangeError(`${kind}: motionBlur samples must be 'auto' or a whole number of 2 or more`)
    if (!(shutter >= 0)) throw new RangeError(`${kind}: motionBlur shutter must be 0 or more seconds`)
    if (!Number.isInteger(max) || max < 2) throw new RangeError(`${kind}: motionBlur max must be a whole number of 2 or more`)
    if (!(step > 0)) throw new RangeError(`${kind}: motionBlur step must be above 0 px`)
  }
  if (kind === 'instances' && !(isNode(props.base) && INSTANCE_BASES.includes(props.base.kind))) {
    throw new TypeError(`instances: base must be a ${INSTANCE_BASES.join(', ')} node`)
  }
  if (perUnit !== undefined && ![perUnit].flat().every(f => typeof f === 'function')) {
    throw new TypeError(`${kind}: perUnit must be a function (i, n, t, unit) => style, or a list of them`)
  }
  return Object.freeze({ ...props })
}

const MATTE_MODES = ['alpha', 'alpha-inverted', 'luma', 'luma-inverted']

/** @param {unknown} value */
export const isNode = value =>
  value !== null && typeof value === 'object' && typeof (/** @type {any} */ (value).kind) === 'string' && 'props' in value

/**
 * @param {ReadonlyArray<Node> | ((t: number) => ReadonlyArray<Node>)} children
 * @param {string} owner
 */
function checkChildren(children, owner) {
  if (typeof children === 'function') return children
  if (!Array.isArray(children)) throw new TypeError(`${owner}: children must be an array of nodes or a function of t`)
  children.forEach((child, i) => {
    if (!isNode(child)) throw new TypeError(`${owner}: child ${i} is not a node`)
  })
  return Object.freeze([...children])
}

/**
 * Holds other nodes and moves, turns, scales or fades them together. Children may also be a function of time that
 * returns nodes, for structure that changes; it must be pure like every other Value.
 * @param {CommonProps & LayerProps} [props]
 * @param {ReadonlyArray<Node> | ((t: number) => ReadonlyArray<Node>)} [children]
 * @returns {Node}
 */
export function group(props = {}, children = []) {
  return Object.freeze({ kind: 'group', props: checkProps('group', props), children: checkChildren(children, 'group') })
}

/** @param {ShapeProps} props @returns {Node} */
export const shape = props => Object.freeze({ kind: 'shape', props: checkProps('shape', props) })

/** A rectangle from (0, 0) to (w, h), with an optional corner radius. @param {RectProps} props @returns {Node} */
export const rect = props => Object.freeze({ kind: 'rect', props: checkProps('rect', props) })

/** An ellipse filling the box from (0, 0) to (w, h). @param {EllipseProps} props @returns {Node} */
export const ellipse = props => Object.freeze({ kind: 'ellipse', props: checkProps('ellipse', props) })

/** @param {TextProps} props @returns {Node} */
export const text = props => Object.freeze({ kind: 'text', props: checkProps('text', props) })

/** `src` names a key of the scene's `assets.images`. @param {ImageProps} props @returns {Node} */
export const image = props => Object.freeze({ kind: 'image', props: checkProps('image', props) })

/**
 * @typedef {CommonProps & { src: Value<string>, points: Value<ArrayLike<number>>, uvs: ArrayLike<number>,
 *   triangles: ArrayLike<number>, smooth?: Value<boolean>, tint?: Value<string> }} MeshProps
 * points are the vertices as x, y pairs in node space, uvs the matching places in the image in px, and triangles
 * three vertex indices each. Moving the points bends the image, as an ArtMesh in Live2D or a mesh in Spine does.
 */

/**
 * An image drawn through a triangle mesh whose points can move, for rigs made from cut-out pictures.
 * @param {MeshProps} props
 * @returns {Node}
 */
export const mesh = props => Object.freeze({ kind: 'mesh', props: checkProps('mesh', props) })

/**
 * @typedef {CommonProps & { progress: Value<number>, effect?: Value<string | { glsl: string }>,
 *   params?: Value<Record<string, number | number[]>>, box?: Value<readonly [number, number, number, number]> }} TransitionProps
 * progress runs 0 (all `from`) to 1 (all `to`). effect is one of TRANSITIONS, default 'fade', or GLSL written for
 * gl-transitions (a `vec4 transition(vec2 uv)` using getFromColor, getToColor, progress and ratio), which only the
 * WebGL2 renderer runs; params sets the effect's own uniforms or options. Without `box` the transition plays across
 * the whole frame, as a cut between shots does; box (x, y, w, h in node space) plays it across that area instead,
 * such as a phone screen, and draws nothing outside it.
 */

/**
 * Two nodes mixed by a transition, such as a wipe from one shot to the next.
 * @param {TransitionProps} props
 * @param {[Node, Node]} children from, then to.
 * @returns {Node}
 */
export function transition(props, children) {
  if (!Array.isArray(children) || children.length !== 2 || !children.every(isNode)) {
    throw new TypeError('transition: give two nodes, [from, to]')
  }
  const effect = props.effect
  if (typeof effect === 'string' && !TRANSITIONS.includes(effect)) {
    throw new RangeError(`transition: effect must be one of ${TRANSITIONS.join(', ')}, or { glsl }`)
  }
  return Object.freeze({ kind: 'transition', props: checkProps('transition', props), children: Object.freeze([...children]) })
}

/**
 * A frame of footage from the scene's `assets.videos`, chosen by `time`. Renderers decode frames ahead of drawing,
 * so the exact frame for every time is shown.
 * @param {VideoProps} props
 * @returns {Node}
 */
export const video = props => Object.freeze({ kind: 'video', props: checkProps('video', props) })

/**
 * Many copies of one base node in a single display item, for cloners and particles: each copy is STRIDE numbers in
 * `data`. Drawing hundreds of copies this way costs one item instead of hundreds of nodes.
 * @param {InstancesProps} props
 * @returns {Node}
 */
export const instances = props => Object.freeze({ kind: 'instances', props: checkProps('instances', props) })

/**
 * Free drawing with the canvas API. `ctx` already carries the node's transform and opacity, and the function must
 * draw the same thing every time it gets the same t.
 * @param {DrawProps} props
 * @returns {Node}
 */
export const draw = props => Object.freeze({ kind: 'draw', props: checkProps('draw', props) })
