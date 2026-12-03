import { at } from './math.js'
import { path as newPath, pathBounds } from './path.js'
import { COMMON, KIND_PROPS, STRIDE, EFFECTS, TRANSITIONS, isNode } from './nodes.js'
import { Timeline, sealTimeline, snap } from './timeline.js'
import { markers as makeMarkers } from './markers.js'
import { guarded, context } from './guard.js'

/** @typedef {import('./nodes.js').Node} Node */
/** @typedef {import('./nodes.js').Gradient} Gradient */
/** @typedef {import('./nodes.js').UnitStyle} UnitStyle */
/** @typedef {import('./nodes.js').UnitFn} UnitFn */
/** @typedef {import('./path.js').Path} Path */
/** @typedef {import('./markers.js').Marker} Marker */
/** @typedef {[number, number, number, number, number, number]} Matrix In setTransform(a, b, c, d, e, f) order. */

/**
 * One thing to draw, with its transform already multiplied down from the root. A `layer` holds items that are
 * composited together first, for blend modes, mattes, isolation and motion blur. `blend` appears only when set. The
 * exact shape stays experimental until the first stable release.
 * @typedef {{ id: string, type: 'shape', matrix: Matrix, opacity: number, path: Path, fill?: string | Gradient,
 *   stroke?: string | Gradient, strokeWidth?: number, lineCap?: string, lineJoin?: string, dash?: number[],
 *   dashOffset?: number, blend?: string }
 *   | { id: string, type: 'text', matrix: Matrix, opacity: number, text: string, font?: string, align?: string,
 *   baseline?: string, fill?: string | Gradient, stroke?: string | Gradient, strokeWidth?: number, lineHeight?: number,
 *   width?: number, units?: string[], offsets?: Required<Omit<UnitStyle, 'fill'>>[] & { fill?: string }[], blend?: string }
 *   | { id: string, type: 'image', matrix: Matrix, opacity: number, src: string, w?: number, h?: number,
 *   crop?: readonly [number, number, number, number], smooth?: false, tint?: string, blend?: string }
 *   | { id: string, type: 'video', matrix: Matrix, opacity: number, src: string, time: number, w?: number, h?: number,
 *   crop?: readonly [number, number, number, number], smooth?: false, blend?: string }
 *   | { id: string, type: 'instances', matrix: Matrix, opacity: number, base: DisplayItem, data: Float32Array | Float64Array,
 *   colors: string[], blend?: string }
 *   | { id: string, type: 'draw', matrix: Matrix, opacity: number, t: number, draw: (ctx: any, t: number) => void,
 *   blend?: string }
 *   | { id: string, type: 'layer', opacity: number, blend?: string, items?: DisplayItem[], samples?: DisplayItem[][],
 *   matte?: { mode: string, items: DisplayItem[] }, effects?: ResolvedEffect[], t?: number }
 *   | { id: string, type: 'mesh', matrix: Matrix, opacity: number, src: string, points: ArrayLike<number>,
 *   uvs: ArrayLike<number>, triangles: ArrayLike<number>, smooth?: false, tint?: string, blend?: string }
 *   | { id: string, type: 'transition', opacity: number, progress: number, effect: string | { glsl: string },
 *   params: Record<string, number | number[]>, from: DisplayItem[], to: DisplayItem[], box?: [number, number, number, number],
 *   blend?: string }
 * } DisplayItem
 */

/** An effect with every parameter filled in and read at the layer's time. @typedef {{ type: string } & Record<string, any>} ResolvedEffect */

/**
 * @typedef {object} Assets
 * @property {{ family: string, src: string, weight?: string, style?: string }[]} [fonts]
 * @property {Record<string, string>} [images] Image URLs by the key an image node's `src` uses.
 * @property {Record<string, string>} [videos] MP4 URLs by the key a video node's `src` uses.
 * @property {Record<string, string>} [audio] Sound files by name, for players and exporters to play or mix in.
 */

/**
 * @typedef {object} SceneSpec
 * @property {number} duration Seconds.
 * @property {[number, number]} size Logical width and height in px.
 * @property {Node} root
 * @property {string} [background] A CSS colour drawn under everything.
 * @property {Assets} [assets] Loaded by a renderer before the first frame.
 * @property {Marker[]} [markers]
 */

/**
 * @typedef {object} Scene
 * @property {number} duration
 * @property {Readonly<[number, number]>} size
 * @property {Readonly<Assets>} assets
 * @property {ReturnType<typeof makeMarkers>} markers The scene's markers plus every timeline label.
 * @property {(fps: number) => number} frameCount
 * @property {(frame: number, fps: number) => number} frameTime
 * @property {(t: number, options?: { overrides?: Record<string, unknown> }) => DisplayItem[]} evaluate
 */

/** @typedef {Map<string, Map<string, unknown>>} Overrides */

/**
 * What one evaluation carries down the tree.
 * @typedef {object} State
 * @property {DisplayItem[]} out
 * @property {Overrides | null} overrides
 * @property {(font: string | undefined, id: string) => void} checkFont
 */

/** @type {Matrix} */
const IDENTITY = [1, 0, 0, 1, 0, 0]
const DEG = Math.PI / 180
const TAU = Math.PI * 2
const BLENDS = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
  'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'add',
]
const SPLITS = ['grapheme', 'word', 'line']
// Families every machine has some font for; anything else must be loaded from the scene's assets.
const GENERIC = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace',
  'ui-rounded', 'emoji', 'math', 'fangsong',
])
const FONT_SIZE = /(?:^|\s)(?:\d*\.?\d+(?:px|pt|pc|in|cm|mm|q|em|rem|ex|ch|%|vw|vh|vmin|vmax)|(?:xx?-|xxx-)?(?:small|large)|medium|larger|smaller)(?:\s*\/\s*\S+)?\s+(.+)$/i

/**
 * Reads a prop at local time t, with an override taking the place of the node's own value.
 * @param {Readonly<Record<string, any>>} props
 * @param {Map<string, unknown> | undefined} override
 * @param {string} name
 * @param {number} t
 */
function read(props, override, name, t) {
  const value = override !== undefined && override.has(name) ? override.get(name) : props[name]
  return value === undefined ? undefined : at(value, t)
}

/**
 * @param {Matrix} p
 * @param {Readonly<Record<string, any>>} props
 * @param {Map<string, unknown> | undefined} o
 * @param {number} t
 * @returns {Matrix}
 */
function transform(p, props, o, t) {
  const x = read(props, o, 'x', t) ?? 0
  const y = read(props, o, 'y', t) ?? 0
  const rotation = read(props, o, 'rotation', t) ?? 0
  const scale = read(props, o, 'scale', t) ?? 1
  const skew = read(props, o, 'skew', t) ?? 0
  const anchor = read(props, o, 'anchor', t)
  if (x === 0 && y === 0 && rotation === 0 && scale === 1 && skew === 0 && anchor === undefined) return p
  const cos = rotation === 0 ? 1 : Math.cos(rotation * DEG)
  const sin = rotation === 0 ? 0 : Math.sin(rotation * DEG)
  const sx = typeof scale === 'number' ? scale : scale[0]
  const sy = typeof scale === 'number' ? scale : scale[1]
  // Rotation times skewX times scale: the second column picks up tan(skew) of the first.
  const k = skew === 0 ? 0 : Math.tan(skew * DEG)
  const a = cos * sx
  const b = sin * sx
  const c = (cos * k - sin) * sy
  const d = (sin * k + cos) * sy
  const ax = anchor ? anchor[0] : 0
  const ay = anchor ? anchor[1] : 0
  const e = x - (a * ax + c * ay)
  const f = y - (b * ax + d * ay)
  return [
    p[0] * a + p[2] * b,
    p[1] * a + p[3] * b,
    p[0] * c + p[2] * d,
    p[1] * c + p[3] * d,
    p[0] * e + p[2] * f + p[4],
    p[1] * e + p[3] * f + p[5],
  ]
}

// Rects and ellipses keep their last Path while their size stays the same, so a renderer can cache what it built.
/** @type {WeakMap<Node, { key: string, path: Path }>} */
const shapeCache = new WeakMap()

/** @param {Node} node @param {string} key @param {() => Path} make */
function cachedPath(node, key, make) {
  const hit = shapeCache.get(node)
  if (hit && hit.key === key) return hit.path
  const path = make()
  shapeCache.set(node, { key, path })
  return path
}

/** @type {Record<string, Intl.Segmenter>} */
const segmenters = {}
/** @type {WeakMap<Node, { text: string, split: string, units: string[] }>} */
const unitCache = new WeakMap()

/**
 * Cuts text into units that together give back the whole text. 'line' keeps each newline as its own unit.
 * @param {Node} node
 * @param {string} text
 * @param {string} split
 */
function unitsOf(node, text, split) {
  const hit = unitCache.get(node)
  if (hit && hit.text === text && hit.split === split) return hit.units
  let units
  if (split === 'line') units = text.split(/(\n)/).filter(u => u !== '')
  else {
    const granularity = /** @type {'grapheme' | 'word'} */ (split)
    segmenters[granularity] ??= new Intl.Segmenter(undefined, { granularity })
    units = Array.from(segmenters[granularity].segment(text), s => s.segment)
  }
  unitCache.set(node, { text, split, units })
  return units
}

/**
 * Combines the styles of every perUnit function: positions and rotation add up, scale and opacity multiply, and the
 * last fill wins.
 * @param {UnitFn[]} fns
 * @param {number} i
 * @param {number} n
 * @param {number} t
 * @param {string} unit
 * @param {readonly string[]} units
 */
function unitStyle(fns, i, n, t, unit, units) {
  let x = 0
  let y = 0
  let rotation = 0
  let scale = 1
  let opacity = 1
  /** @type {string | undefined} */
  let fill
  for (const fn of fns) {
    const s = fn(i, n, t, unit, units)
    if (!s) continue
    x += s.x ?? 0
    y += s.y ?? 0
    rotation += s.rotation ?? 0
    scale *= s.scale ?? 1
    opacity *= s.opacity ?? 1
    if (s.fill !== undefined) fill = s.fill
  }
  return { x, y, rotation, scale, opacity, fill }
}

/**
 * Collects ids and timeline labels from the parts of the tree that do not depend on time, and seals timelines.
 * @param {Node} node
 * @param {string} scope Prefix for ids inside component instances.
 * @param {Map<string, string>} ids Full id to node kind.
 * @param {Marker[]} labels
 * @param {number} offset Scene time where this subtree's time 0 falls.
 * @param {number} rate How fast this subtree's time runs against scene time.
 */
function index(node, scope, ids, labels, offset, rate) {
  const id = node.props.id
  const full = id === undefined ? null : scope + id
  if (full !== null) {
    if (ids.has(full)) throw new Error(`scene: id "${full}" is used twice`)
    ids.set(full, node.kind)
  }
  if (node instanceof Timeline) {
    sealTimeline(node)
    for (const label of node.labels) labels.push({ at: snap(offset + label.at / rate), name: label.name, kind: 'label' })
    for (const item of node.items) index(item.node, scope, ids, labels, offset + item.at / rate, rate * item.speed)
    return
  }
  const inner = node.kind === 'instance' ? `${full}/` : scope
  if (node.props.matte?.node) index(node.props.matte.node, inner, ids, labels, offset, rate)
  if (Array.isArray(node.props.effects)) {
    for (const effect of node.props.effects) {
      if (!effect || typeof effect !== 'object') continue
      for (const value of Object.values(effect)) if (isNode(value)) index(value, inner, ids, labels, offset, rate)
    }
  }
  if (Array.isArray(node.children)) for (const child of node.children) index(child, inner, ids, labels, offset, rate)
}

/**
 * @param {Record<string, unknown>} overrides
 * @param {Map<string, string>} ids
 * @returns {Overrides}
 */
function parseOverrides(overrides, ids) {
  /** @type {Overrides} */
  const parsed = new Map()
  for (const [key, value] of Object.entries(overrides)) {
    const dot = key.indexOf('.')
    const id = key.slice(0, dot)
    const prop = key.slice(dot + 1)
    const kind = ids.get(id)
    if (dot < 1 || kind === undefined) throw new RangeError(`override "${key}": no node with id "${id}" in this scene`)
    const allowed = [...COMMON, ...KIND_PROPS[/** @type {keyof typeof KIND_PROPS} */ (kind)]]
    if (prop === 'id' || !allowed.includes(prop)) throw new RangeError(`override "${key}": a ${kind} has no prop "${prop}"`)
    const props = parsed.get(id) ?? new Map()
    props.set(prop, value)
    parsed.set(id, props)
  }
  return parsed
}

/**
 * The order to draw children in: by z, ties in code order. Null when no child sets z.
 * @param {ReadonlyArray<Node>} nodes
 * @param {(i: number) => number} timeOf
 * @param {string} scope
 * @param {Overrides | null} overrides
 */
function drawOrder(nodes, timeOf, scope, overrides) {
  let any = false
  for (const node of nodes) {
    const id = node.props.id
    if (node.props.z !== undefined || (overrides && id !== undefined && overrides.get(scope + id)?.has('z'))) any = true
  }
  if (!any) return null
  const z = nodes.map((node, i) => {
    const id = node.props.id
    return read(node.props, overrides && id !== undefined ? overrides.get(scope + id) : undefined, 'z', timeOf(i)) ?? 0
  })
  return nodes.map((_, i) => i).sort((a, b) => z[a] - z[b] || a - b)
}

/**
 * Walks a group's children, or a timeline's items, into state.out.
 * @param {Node} node
 * @param {number} t
 * @param {Matrix} matrix
 * @param {number} opacity
 * @param {string} scope
 * @param {string} name
 * @param {State} state
 */
function walkChildren(node, t, matrix, opacity, scope, name, state) {
  if (node instanceof Timeline) {
    const items = node.items
    const local = items.map(item => {
      const end = item.at + item.dur
      if (t >= item.at && t < end) return (t - item.at) * item.speed
      if (t < item.at) return item.hold === 'before' || item.hold === 'both' ? 0 : NaN
      return item.hold === 'after' || item.hold === 'both' ? item.dur * item.speed : NaN
    })
    const order = drawOrder(items.map(item => item.node), i => local[i], scope, state.overrides)
    for (let k = 0; k < items.length; k++) {
      const i = order ? order[k] : k
      if (!Number.isNaN(local[i])) walk(items[i].node, local[i], matrix, opacity, scope, `${name}/${i}`, state)
    }
    return
  }
  const children = typeof node.children === 'function' ? node.children(t) : (node.children ?? [])
  if (!Array.isArray(children) || !children.every(isNode)) throw new TypeError(`group "${name}": children(t) must return an array of nodes`)
  const order = drawOrder(children, () => t, scope, state.overrides)
  for (let k = 0; k < children.length; k++) {
    const i = order ? order[k] : k
    walk(children[i], t, matrix, opacity, scope, `${name}/${i}`, state)
  }
}

/**
 * Builds the display list for one node at its local time t.
 * @param {Node} node
 * @param {number} t
 * @param {Matrix} parent
 * @param {number} parentOpacity
 * @param {string} scope
 * @param {string} name Position-based name for nodes without an id, used in messages and as the item id.
 * @param {State} state
 */
function walk(node, t, parent, parentOpacity, scope, name, state) {
  const props = node.props
  const full = props.id === undefined ? null : scope + props.id
  const id = full ?? name
  context.node = id
  context.t = t
  const o = full !== null && state.overrides ? state.overrides.get(full) : undefined

  if (read(props, o, 'visible', t) === false) return
  const opacity = parentOpacity * (read(props, o, 'opacity', t) ?? 1)
  if (opacity <= 0) return
  const blend = read(props, o, 'blend', t)
  if (blend !== undefined && !BLENDS.includes(blend)) throw new RangeError(`node "${id}": blend must be one of ${BLENDS.join(', ')}`)
  const out = state.out

  if (node.kind === 'group' || node.kind === 'instance' || node instanceof Timeline) {
    const inner = node.kind === 'instance' ? `${full}/` : scope
    const hasTime = props.time !== undefined || (o !== undefined && o.has('time'))
    /** @param {number} at Local time of this node. @param {DisplayItem[]} into @param {number} childOpacity */
    const children = (at, into, childOpacity) => {
      const matrix = transform(parent, props, o, at)
      const childT = hasTime ? read(props, o, 'time', at) : at
      walkChildren(node, childT, matrix, childOpacity, inner, name, { ...state, out: into })
    }
    const matte = o !== undefined && o.has('matte') ? /** @type {any} */ (o.get('matte')) : props.matte
    const blur = o !== undefined && o.has('motionBlur') ? /** @type {any} */ (o.get('motionBlur')) : props.motionBlur
    const effects = resolveEffects(read(props, o, 'effects', t), t, id)
    const layered = (blend !== undefined && blend !== 'normal') || matte || blur || effects || read(props, o, 'isolate', t) === true
    if (!layered) return children(t, out, opacity)

    /** @type {DisplayItem & { type: 'layer' }} */
    const layer = { id, type: 'layer', opacity }
    if (blend !== undefined && blend !== 'normal') layer.blend = blend
    if (blur) {
      const { samples = 8, shutter = 1 / 60, max = 32, step = 2 } = blur
      /** @type {DisplayItem[]} */
      const first = []
      /** @type {DisplayItem[]} */
      const last = []
      let n = samples
      if (samples === 'auto') {
        children(t - shutter / 2, first, 1)
        children(t + shutter / 2, last, 1)
        n = Math.min(max, Math.ceil(travel(first, last) / step) + 1)
      }
      if (n < 2) {
        layer.items = []
        children(t, layer.items, 1)
      } else {
        layer.samples = Array.from({ length: n }, (_, k) => {
          if (samples === 'auto' && k === 0) return first
          if (samples === 'auto' && k === n - 1) return last
          /** @type {DisplayItem[]} */
          const list = []
          children(t + shutter * (k / (n - 1) - 0.5), list, 1)
          return list
        })
      }
    } else {
      layer.items = []
      children(t, layer.items, 1)
    }
    if (matte) {
      /** @type {DisplayItem[]} */
      const items = []
      const childT = hasTime ? read(props, o, 'time', t) : t
      walk(matte.node, childT, transform(parent, props, o, t), 1, inner, `${name}#matte`, { ...state, out: items })
      layer.matte = { mode: matte.mode ?? 'alpha', items }
    }
    if (effects) {
      // A node given to an effect, such as a normal map or the shapes that cast shadows, is drawn in the group's
      // place and time into a list of its own.
      for (const effect of effects) {
        for (const [key, value] of Object.entries(effect)) {
          if (!isNode(value)) continue
          /** @type {DisplayItem[]} */
          const items = []
          walk(/** @type {Node} */ (value), hasTime ? read(props, o, 'time', t) : t, transform(parent, props, o, t), 1, inner, `${name}#${effect.type}.${key}`, { ...state, out: items })
          effect[key] = items
        }
      }
      layer.effects = effects
      layer.t = t
    }
    out.push(layer)
    return
  }

  if (node.kind === 'transition') {
    const progress = read(props, o, 'progress', t)
    if (!Number.isFinite(progress)) throw new TypeError(`transition "${id}": progress must be a number from 0 to 1`)
    const effect = read(props, o, 'effect', t) ?? 'fade'
    if (typeof effect === 'string' ? !TRANSITIONS.includes(effect) : typeof effect?.glsl !== 'string') {
      throw new RangeError(`transition "${id}": effect must be one of ${TRANSITIONS.join(', ')}, or { glsl }`)
    }
    const matrix = transform(parent, props, o, t)
    const box = read(props, o, 'box', t)
    /** @type {[number, number, number, number] | undefined} */
    let area
    if (box !== undefined) {
      if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || !(box[2] > 0 && box[3] > 0)) {
        throw new TypeError(`transition "${id}": box must be [x, y, w, h] with w and h above 0`)
      }
      // The box's corners in scene px; renderers play the transition across the rectangle around them.
      const [bx, by, bw, bh] = box
      const corners = [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]]
      const xs = corners.map(([x, y]) => matrix[0] * x + matrix[2] * y + matrix[4])
      const ys = corners.map(([x, y]) => matrix[1] * x + matrix[3] * y + matrix[5])
      const x0 = Math.min(...xs)
      const y0 = Math.min(...ys)
      area = [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0]
      if (!(area[2] > 0 && area[3] > 0)) return
    }
    const [first, second] = /** @type {Node[]} */ (node.children)
    /** @type {DisplayItem[]} */
    const from = []
    /** @type {DisplayItem[]} */
    const to = []
    walk(first, t, matrix, 1, scope, `${name}/0`, { ...state, out: from })
    walk(second, t, matrix, 1, scope, `${name}/1`, { ...state, out: to })
    /** @type {DisplayItem & { type: 'transition' }} */
    const item = { id, type: 'transition', opacity, progress: Math.min(1, Math.max(0, progress)), effect, params: read(props, o, 'params', t) ?? {}, from, to }
    if (area) item.box = area
    if (blend !== undefined && blend !== 'normal') item.blend = blend
    out.push(item)
    return
  }

  const matrix = transform(parent, props, o, t)
  /** @type {DisplayItem} */
  let item
  switch (node.kind) {
    case 'shape':
    case 'rect':
    case 'ellipse': {
      let path
      if (node.kind === 'shape') path = read(props, o, 'path', t)
      else {
        const w = read(props, o, 'w', t)
        const h = read(props, o, 'h', t)
        if (node.kind === 'rect') {
          const radius = read(props, o, 'radius', t) ?? 0
          path = cachedPath(node, `${w} ${h} ${radius}`, () =>
            radius === 0 ? newPath().rect(0, 0, w, h) : newPath().roundRect(0, 0, w, h, radius),
          )
        } else {
          path = cachedPath(node, `${w} ${h}`, () => newPath().ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, TAU))
        }
      }
      const fill = read(props, o, 'fill', t)
      const stroke = read(props, o, 'stroke', t)
      item = {
        id,
        type: 'shape',
        matrix,
        opacity,
        path,
        fill: fill === undefined && stroke === undefined ? '#000000' : fill,
        stroke,
        strokeWidth: read(props, o, 'strokeWidth', t),
        lineCap: read(props, o, 'lineCap', t),
        lineJoin: read(props, o, 'lineJoin', t),
        dash: read(props, o, 'dash', t),
        dashOffset: read(props, o, 'dashOffset', t),
      }
      break
    }
    case 'text': {
      const fill = read(props, o, 'fill', t)
      const stroke = read(props, o, 'stroke', t)
      const font = read(props, o, 'font', t)
      state.checkFont(font, id)
      const text = String(read(props, o, 'text', t))
      /** @type {DisplayItem & { type: 'text' }} */
      const textItem = {
        id,
        type: 'text',
        matrix,
        opacity,
        text,
        font,
        align: read(props, o, 'align', t),
        baseline: read(props, o, 'baseline', t),
        fill: fill === undefined && stroke === undefined ? '#000000' : fill,
        stroke,
        strokeWidth: read(props, o, 'strokeWidth', t),
      }
      const lineHeight = read(props, o, 'lineHeight', t)
      const width = read(props, o, 'width', t)
      if (lineHeight !== undefined) textItem.lineHeight = lineHeight
      if (width !== undefined) textItem.width = width
      const split = read(props, o, 'split', t)
      if (split !== undefined) {
        if (!SPLITS.includes(split)) throw new RangeError(`text "${id}": split must be 'grapheme', 'word' or 'line'`)
        const units = unitsOf(node, text, split)
        const perUnit = o !== undefined && o.has('perUnit') ? /** @type {UnitFn | UnitFn[] | undefined} */ (o.get('perUnit')) : props.perUnit
        const fns = perUnit === undefined ? [] : [perUnit].flat()
        textItem.units = units
        textItem.offsets = units.map((unit, i) => unitStyle(fns, i, units.length, t, unit, units))
      }
      item = textItem
      break
    }
    case 'image': {
      /** @type {DisplayItem & { type: 'image' }} */
      const image = { id, type: 'image', matrix, opacity, src: read(props, o, 'src', t), w: read(props, o, 'w', t), h: read(props, o, 'h', t) }
      const crop = read(props, o, 'crop', t)
      if (crop !== undefined) image.crop = crop
      if (read(props, o, 'smooth', t) === false) image.smooth = false
      const tint = read(props, o, 'tint', t)
      if (tint !== undefined) image.tint = tint
      item = image
      break
    }
    case 'mesh': {
      const points = read(props, o, 'points', t)
      const uvs = props.uvs
      const triangles = props.triangles
      if (!points || points.length !== uvs.length || points.length % 2 !== 0) {
        throw new TypeError(`mesh "${id}": points and uvs must be x, y pairs of the same length`)
      }
      if (triangles.length % 3 !== 0) throw new TypeError(`mesh "${id}": triangles must hold three vertex indices each`)
      /** @type {DisplayItem & { type: 'mesh' }} */
      const meshItem = { id, type: 'mesh', matrix, opacity, src: read(props, o, 'src', t), points, uvs, triangles }
      if (read(props, o, 'smooth', t) === false) meshItem.smooth = false
      const tint = read(props, o, 'tint', t)
      if (tint !== undefined) meshItem.tint = tint
      item = meshItem
      break
    }
    case 'video': {
      const time = read(props, o, 'time', t)
      /** @type {DisplayItem & { type: 'video' }} */
      const frame = { id, type: 'video', matrix, opacity, src: read(props, o, 'src', t), time: time ?? t, w: read(props, o, 'w', t), h: read(props, o, 'h', t) }
      const crop = read(props, o, 'crop', t)
      if (crop !== undefined) frame.crop = crop
      if (read(props, o, 'smooth', t) === false) frame.smooth = false
      item = frame
      break
    }
    case 'instances': {
      /** @type {DisplayItem[]} */
      const based = []
      walk(props.base, t, IDENTITY, 1, scope, `${name}#base`, { ...state, out: based })
      const data = read(props, o, 'data', t)
      if (!(data instanceof Float32Array || data instanceof Float64Array) || data.length % STRIDE !== 0) {
        throw new TypeError(`instances "${id}": data must be a Float32Array or Float64Array with ${STRIDE} numbers per copy`)
      }
      if (based.length === 0) return
      if (based.length !== 1 || based[0].type === 'layer' || based[0].type === 'instances' || based[0].type === 'draw') {
        throw new TypeError(`instances "${id}": the base must draw exactly one shape, text or image`)
      }
      item = { id, type: 'instances', matrix, opacity, base: based[0], data, colors: read(props, o, 'colors', t) ?? [] }
      break
    }
    case 'draw':
      item = { id, type: 'draw', matrix, opacity, t, draw: props.draw }
      break
    default:
      throw new TypeError(`scene: unknown node kind "${node.kind}"`)
  }
  if (blend !== undefined && blend !== 'normal') item.blend = blend
  out.push(item)
}

/**
 * The farthest any drawn point moves between two lists of the same items, in scene px: each item's box corners
 * through both matrices. Lists whose items do not line up count as moving without limit.
 * @param {DisplayItem[]} a @param {DisplayItem[]} b
 * @returns {number}
 */
function travel(a, b) {
  if (a.length !== b.length) return Infinity
  let most = 0
  for (let i = 0; i < a.length; i++) {
    const p = a[i]
    const q = b[i]
    if (p.type !== q.type) return Infinity
    if (p.type === 'layer' && q.type === 'layer') {
      most = Math.max(most, travel(p.items ?? p.samples?.[0] ?? [], q.items ?? q.samples?.at(-1) ?? []))
      continue
    }
    if (p.type === 'transition' && q.type === 'transition') {
      most = Math.max(most, travel(p.from, q.from), travel(p.to, q.to))
      continue
    }
    if (p.type === 'layer' || p.type === 'transition' || q.type === 'layer' || q.type === 'transition') return Infinity
    const m = p.matrix
    const n = q.matrix
    if (p.type === 'mesh' && q.type === 'mesh') {
      if (p.points.length !== q.points.length) return Infinity
      for (let k = 0; k < p.points.length; k += 2) {
        const [x0, y0, x1, y1] = [p.points[k], p.points[k + 1], q.points[k], q.points[k + 1]]
        most = Math.max(most, Math.hypot(n[0] * x1 + n[2] * y1 + n[4] - (m[0] * x0 + m[2] * y0 + m[4]), n[1] * x1 + n[3] * y1 + n[5] - (m[1] * x0 + m[3] * y0 + m[5])))
      }
      continue
    }
    if (p.type === 'draw' && q.type === 'draw') {
      if (m[0] !== n[0] || m[1] !== n[1] || m[2] !== n[2] || m[3] !== n[3]) return Infinity
      most = Math.max(most, Math.hypot(n[4] - m[4], n[5] - m[5]))
      continue
    }
    const bp = boxOf(p)
    const bq = boxOf(q)
    const cornersP = [[bp[0], bp[1]], [bp[2], bp[1]], [bp[0], bp[3]], [bp[2], bp[3]]]
    const cornersQ = [[bq[0], bq[1]], [bq[2], bq[1]], [bq[0], bq[3]], [bq[2], bq[3]]]
    for (let c = 0; c < 4; c++) {
      const [x0, y0] = cornersP[c]
      const [x1, y1] = cornersQ[c]
      most = Math.max(most, Math.hypot(n[0] * x1 + n[2] * y1 + n[4] - (m[0] * x0 + m[2] * y0 + m[4]), n[1] * x1 + n[3] * y1 + n[5] - (m[1] * x0 + m[3] * y0 + m[5])))
    }
    if (p.type === 'text' && q.type === 'text') {
      if (p.text !== q.text) return Infinity
      if (p.offsets && q.offsets) {
        if (p.offsets.length !== q.offsets.length) return Infinity
        const scale = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]), Math.hypot(n[0], n[1]), Math.hypot(n[2], n[3]))
        for (let k = 0; k < p.offsets.length; k++) {
          const [u, v] = [p.offsets[k], q.offsets[k]]
          most = Math.max(most, Math.hypot(v.x - u.x, v.y - u.y) * scale)
        }
      }
    }
    if (p.type === 'instances' && q.type === 'instances') {
      if (p.data.length !== q.data.length) return Infinity
      for (let k = 0; k < p.data.length; k += STRIDE) {
        const [x0, y0, x1, y1] = [p.data[k], p.data[k + 1], q.data[k], q.data[k + 1]]
        most = Math.max(most, Math.hypot(n[0] * x1 + n[2] * y1 + n[4] - (m[0] * x0 + m[2] * y0 + m[4]), n[1] * x1 + n[3] * y1 + n[5] - (m[1] * x0 + m[3] * y0 + m[5])))
      }
    }
  }
  return most
}

/**
 * An item's box in its own space, as far as the scene knows it without measuring text or loading pictures.
 * @param {Exclude<DisplayItem, { type: 'layer' | 'transition' }>} item
 * @returns {[number, number, number, number]}
 */
function boxOf(item) {
  switch (item.type) {
    case 'shape':
      return pathBounds(item.path) ?? [0, 0, 0, 0]
    case 'image':
    case 'video':
      return [0, 0, item.w ?? item.crop?.[2] ?? 0, item.h ?? item.crop?.[3] ?? 0]
    case 'text': {
      const size = /(\d+(?:\.\d+)?)px/i.exec(item.font ?? '')?.[1]
      const h = size ? Number(size) : 16
      const w = item.width ?? Math.max(1, item.text.length) * h * 0.6
      return [-w / 2, -h, w / 2, h]
    }
    case 'mesh': {
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
      for (let k = 0; k < item.points.length; k += 2) {
        x0 = Math.min(x0, item.points[k])
        y0 = Math.min(y0, item.points[k + 1])
        x1 = Math.max(x1, item.points[k])
        y1 = Math.max(y1, item.points[k + 1])
      }
      return x0 <= x1 ? [x0, y0, x1, y1] : [0, 0, 0, 0]
    }
    default:
      return [0, 0, 0, 0]
  }
}

/**
 * Effects with their defaults filled in and every parameter read at t, or null when there are none.
 * @param {ReadonlyArray<Record<string, any>> | undefined} effects @param {number} t @param {string} id
 * @returns {ResolvedEffect[] | null}
 */
function resolveEffects(effects, t, id) {
  if (effects === undefined || effects === null || effects.length === 0) return null
  if (!Array.isArray(effects)) throw new TypeError(`node "${id}": effects must be a list, such as [glow(), grain()]`)
  return effects.map(effect => {
    const defaults = /** @type {Record<string, any> | undefined} */ (EFFECTS[/** @type {keyof typeof EFFECTS} */ (effect?.type)])
    if (!defaults) throw new RangeError(`node "${id}": unknown effect "${effect?.type}". Effects are ${Object.keys(EFFECTS).join(', ')}`)
    /** @type {ResolvedEffect} */
    const out = { type: effect.type }
    for (const key of Object.keys(effect)) {
      if (key !== 'type' && !(key in defaults)) throw new RangeError(`node "${id}": effect ${effect.type} has no "${key}". It takes ${Object.keys(defaults).join(', ')}`)
    }
    for (const [key, fallback] of Object.entries(defaults)) {
      const value = at(effect[key] ?? fallback, t)
      // A list of plain objects, such as lights, has its own Values read too.
      out[key] = Array.isArray(value) && value.some(v => v !== null && typeof v === 'object' && !Array.isArray(v) && !isNode(v))
        ? value.map(v => (v !== null && typeof v === 'object' && !Array.isArray(v) && !isNode(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, at(x, t)])) : v))
        : value
    }
    return out
  })
}

/**
 * The families a CSS font string names, after its size.
 * @param {string} font
 */
function familiesOf(font) {
  const match = FONT_SIZE.exec(font)
  if (!match) return []
  return match[1].split(',').map(f => f.trim().replace(/^["']|["']$/g, '').toLowerCase())
}

/**
 * A whole animation: a tree of nodes and how long it runs. `evaluate(t)` turns it into a display list for any time,
 * synchronously and without side effects, so frames can be computed in any order or in parallel.
 * @param {SceneSpec} spec
 * @returns {Scene}
 */
export function scene({ duration, size, root, background, assets = {}, markers = [] }) {
  if (!(duration > 0) || duration === Infinity) throw new RangeError(`scene: duration must be a positive number of seconds, got ${duration}`)
  if (!Array.isArray(size) || size.length !== 2 || !(size[0] > 0) || !(size[1] > 0)) {
    throw new TypeError('scene: size must be [width, height] in px')
  }
  if (!isNode(root)) throw new TypeError('scene: root must be a node, such as group({}, [...])')

  /** @type {Map<string, string>} */
  const ids = new Map()
  /** @type {Marker[]} */
  const labels = []
  index(root, '', ids, labels, 0, 1)

  const declared = new Set((assets.fonts ?? []).map(f => f.family.toLowerCase()))
  /** @type {Map<string, string | null>} */
  const fontVerdicts = new Map()
  /** @param {string | undefined} font @param {string} id */
  const checkFont = (font, id) => {
    if (font === undefined) return
    let missing = fontVerdicts.get(font)
    if (missing === undefined) {
      missing = familiesOf(font).find(f => !GENERIC.has(f) && !declared.has(f)) ?? null
      fontVerdicts.set(font, missing)
    }
    if (missing !== null) {
      throw new RangeError(
        `text "${id}": font family "${missing}" is not in the scene's assets.fonts. Declare it there, or use a generic ` +
          'family such as sans-serif, so every machine draws the same text.',
      )
    }
  }

  /** @type {WeakMap<object, Overrides>} */
  const parsed = new WeakMap()
  const backdrop = background === undefined ? null : newPath().rect(0, 0, size[0], size[1])

  return Object.freeze({
    duration,
    size: Object.freeze(/** @type {[number, number]} */ ([size[0], size[1]])),
    assets: Object.freeze({ ...assets }),
    markers: makeMarkers([...markers, ...labels]),
    /** @param {number} fps */
    frameCount: fps => Math.round(duration * fps),
    /** @param {number} frame @param {number} fps */
    frameTime: (frame, fps) => frame / fps,
    /**
     * @param {number} t
     * @param {{ overrides?: Record<string, unknown> }} [options] Values by 'id.prop', for tools that tweak a scene
     *   without editing its code.
     */
    evaluate(t, { overrides } = {}) {
      if (!Number.isFinite(t)) throw new TypeError(`evaluate: t must be a finite number of seconds, got ${t}`)
      let o = null
      if (overrides) {
        // Cache only frozen override maps so tools can mutate a live overrides object in place.
        if (Object.isFrozen(overrides)) {
          o = parsed.get(overrides) ?? parseOverrides(overrides, ids)
          parsed.set(overrides, o)
        } else {
          o = parseOverrides(overrides, ids)
        }
      }
      /** @type {DisplayItem[]} */
      const out = []
      if (backdrop) out.push({ id: '#background', type: 'shape', matrix: IDENTITY, opacity: 1, path: backdrop, fill: background })
      return guarded(() => {
        walk(root, t, IDENTITY, 1, '', 'root', { out, overrides: o, checkFont })
        return out
      })
    },
  })
}
