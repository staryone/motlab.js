import { toSVG } from '../core/path.js'
import { layoutText } from './text-layout.js'
import { loadAssets, prepareVideos, videoFrame, videoItems } from './canvas2d.js'
import { STRIDE } from '../core/nodes.js'
import { parse } from '../addons/color.js'
import { lightingOf } from './lighting.js'
import { packWarps, warpAt } from './warp.js'
import { homography, applyHomography } from '../addons/tracking.js'
import { MATRIX_EFFECTS, TABLE_EFFECTS, colorMatrix, channelTables, cubeTables, sampleCube, keyOf, shadowMatrix, ditherOf } from './grade.js'

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').DisplayItem} DisplayItem */
/** @typedef {import('../core/nodes.js').Gradient} Gradient */
/** @typedef {import('../core/path.js').Path} Path */

/**
 * @typedef {((list: DisplayItem[]) => void) & {
 *   load: (scene: Scene) => Promise<void>,
 *   prepare: (list: DisplayItem[]) => Promise<void>,
 *   toString: () => string,
 *   dispose: () => void,
 *   readonly element: SVGSVGElement
 * }} SVGRenderer
 */

const NS = 'http://www.w3.org/2000/svg'
const DEG = 180 / Math.PI
const SPACE = /^\s*$/
const NEUTRAL = { x: 0, y: 0, rotation: 0, scale: 1, opacity: 1, fill: undefined }
const ANCHOR = /** @type {Record<string, string>} */ ({ center: 'middle', right: 'end', end: 'end' })
// Sets the alpha to 1 - alpha and the colour to white, which turns an alpha mask inside out.
const INVERT_ALPHA = '0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 -1 1'
// Black with the same alpha: the shape of what was drawn.
const ALPHA_ONLY = '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'
let instances = 0

/** @typedef {import('../core/scene.js').Matrix} Matrix */

/** @param {number[]} m */
const matrixAttr = m => `matrix(${m.map(v => Math.round(v * 1e6) / 1e6).join(' ')})`

/** @param {Matrix} p @param {Matrix} q @returns {Matrix} */
const multiply = (p, q) => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
]

/**
 * Draws display lists as SVG elements, for crisp vector output and for saving a frame as an SVG file. Draw nodes use
 * the canvas API and throw here. Text is placed with canvas font metrics, so it lines up with the Canvas 2D renderer.
 * @param {SVGSVGElement} target
 * @returns {SVGRenderer}
 */
export function svg(target) {
  const doc = target.ownerDocument
  const prefix = `m${++instances}`
  /** @type {Map<string, HTMLImageElement>} */
  const images = new Map()
  /** @type {Map<string, import('../addons/media.js').Video>} */
  const videos = new Map()
  // Each decoded frame becomes a PNG blob URL once; dispose() revokes them.
  /** @type {WeakMap<ImageBitmap, string>} */
  const frameUrls = new WeakMap()
  /** @type {Set<string>} */
  const blobUrls = new Set()
  /** @type {WeakMap<Path, { length: number, d: string }>} */
  const pathData = new WeakMap()
  const measurer = /** @type {CanvasRenderingContext2D} */ (doc.createElement('canvas').getContext('2d'))
  /** @type {Map<string, number>} */
  const widths = new Map()
  /** @type {Map<string, number>} */
  const shifts = new Map()
  let size = [0, 0]

  /** @param {string} name @param {Record<string, string | number | undefined>} [attrs] */
  function el(name, attrs = {}) {
    const node = doc.createElementNS(NS, name)
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined) node.setAttribute(key, String(value))
    return node
  }

  /** @param {Path} path */
  function d(path) {
    const hit = pathData.get(path)
    if (hit && hit.length === path.data.length) return hit.d
    const out = toSVG(path)
    pathData.set(path, { length: path.data.length, d: out })
    return out
  }

  /** @param {string} font @param {string} text */
  function measure(font, text) {
    const key = `${font}\n${text}`
    let w = widths.get(key)
    if (w === undefined) {
      measurer.font = font
      w = measurer.measureText(text).width
      widths.set(key, w)
    }
    return w
  }

  /**
   * How far below the line a canvas textBaseline names the alphabetic baseline lies, so SVG text can sit on the
   * alphabetic baseline and still land where canvas puts it. Taken from the font box ascents, because browsers
   * disagree on the sign of TextMetrics.alphabeticBaseline.
   * @param {string} font @param {string} baseline
   */
  function baselineShift(font, baseline) {
    const key = `${font}\n${baseline}`
    let shift = shifts.get(key)
    if (shift === undefined) {
      measurer.font = font
      measurer.textBaseline = 'alphabetic'
      const alphabetic = measurer.measureText('Hg').fontBoundingBoxAscent
      measurer.textBaseline = /** @type {CanvasTextBaseline} */ (baseline)
      shift = alphabetic - measurer.measureText('Hg').fontBoundingBoxAscent
      shifts.set(key, shift)
    }
    return shift
  }

  /**
   * @param {SVGElement} defs
   * @param {() => string} nextId
   * @param {string | Gradient | undefined} style
   */
  function paint(defs, nextId, style) {
    if (style === undefined) return 'none'
    if (typeof style === 'string') return style
    const id = nextId()
    const g = style.type === 'linear'
      ? el('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: style.x0, y1: style.y0, x2: style.x1, y2: style.y1 })
      : el('radialGradient', { id, gradientUnits: 'userSpaceOnUse', fx: style.x0, fy: style.y0, fr: style.r0, cx: style.x1, cy: style.y1, r: style.r1 })
    for (const [offset, color] of style.stops) g.append(el('stop', { offset: Math.min(1, Math.max(0, offset)), 'stop-color': color }))
    defs.append(g)
    return `url(#${id})`
  }

  /**
   * @param {DisplayItem & { type: 'text' }} item
   * @param {SVGElement} defs
   * @param {() => string} nextId
   * @param {string} text
   * @param {Record<string, string | number | undefined>} attrs
   * @param {string} [fill]
   */
  function textElement(item, defs, nextId, text, attrs, fill) {
    const node = el('text', {
      ...attrs,
      style: `font: ${item.font ?? '10px sans-serif'}; white-space: pre`,
      fill: fill ?? paint(defs, nextId, item.fill),
      stroke: item.stroke === undefined ? undefined : paint(defs, nextId, item.stroke),
      'stroke-width': item.stroke === undefined ? undefined : (item.strokeWidth ?? 1),
      'dominant-baseline': 'alphabetic',
    })
    node.textContent = text
    return node
  }

  /**
   * @param {SVGElement} parent
   * @param {DisplayItem[]} list
   * @param {SVGElement} defs
   * @param {() => string} nextId
   */
  function draw(parent, list, defs, nextId) {
    for (const item of list) {
      const blend = item.blend === undefined ? undefined : `mix-blend-mode: ${item.blend === 'add' ? 'plus-lighter' : item.blend}`
      if (item.type === 'layer') {
        const group = el('g', { opacity: item.opacity, style: `isolation: isolate${blend ? `; ${blend}` : ''}` })
        if (item.samples) {
          item.samples.forEach((sample, k) => {
            const g = el('g', { opacity: 1 / (k + 1) })
            draw(g, sample, defs, nextId)
            group.append(g)
          })
        } else draw(group, item.items ?? [], defs, nextId)
        if (item.matte) {
          const id = nextId()
          const mode = item.matte.mode
          const mask = el('mask', { id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: size[0], height: size[1], style: `mask-type: ${mode === 'luma' ? 'luminance' : 'alpha'}` })
          let holder = mask
          if (mode !== 'alpha' && mode !== 'luma') {
            const filterId = nextId()
            const filter = el('filter', { id: filterId, filterUnits: 'userSpaceOnUse', x: 0, y: 0, width: size[0], height: size[1] })
            if (mode === 'luma-inverted') filter.append(el('feColorMatrix', { type: 'luminanceToAlpha' }))
            filter.append(el('feColorMatrix', { type: 'matrix', values: INVERT_ALPHA }))
            defs.append(filter)
            holder = el('g', { filter: `url(#${filterId})` })
            mask.append(holder)
          }
          draw(holder, item.matte.items, defs, nextId)
          defs.append(mask)
          const wrapped = el('g', { mask: `url(#${id})` })
          wrapped.append(...group.childNodes)
          group.append(wrapped)
        }
        if (item.effects) applyEffects(group, item.effects, item.t ?? 0, defs, nextId)
        parent.append(group)
        continue
      }
      if (item.type === 'transition') {
        parent.append(transitionGroup(item, defs, nextId, blend))
        continue
      }
      const transform = matrixAttr(item.matrix)
      switch (item.type) {
        case 'shape':
          parent.append(el('path', {
            d: d(item.path),
            transform,
            fill: paint(defs, nextId, item.fill),
            stroke: item.stroke === undefined ? undefined : paint(defs, nextId, item.stroke),
            'stroke-width': item.stroke === undefined ? undefined : (item.strokeWidth ?? 1),
            'stroke-linecap': item.lineCap,
            'stroke-linejoin': item.lineJoin,
            'stroke-miterlimit': item.stroke === undefined ? undefined : 10,
            'stroke-dasharray': item.dash?.length ? item.dash.join(' ') : undefined,
            'stroke-dashoffset': item.dashOffset,
            // Canvas applies alpha to fill and stroke separately; whole-element opacity would hide the fill under the stroke.
            'fill-opacity': item.opacity,
            'stroke-opacity': item.opacity,
            style: blend,
          }))
          break
        case 'text': {
          const font = item.font ?? '10px sans-serif'
          const shift = baselineShift(font, item.baseline ?? 'alphabetic')
          const common = { 'fill-opacity': item.opacity, 'stroke-opacity': item.opacity }
          if (!item.units && item.width === undefined && !item.text.includes('\n')) {
            const node = textElement(item, defs, nextId, item.text, { ...common, transform, y: shift, 'text-anchor': ANCHOR[item.align ?? 'start'] ?? 'start' })
            if (blend) node.setAttribute('style', `${node.getAttribute('style')}; ${blend}`)
            parent.append(node)
            break
          }
          const layout = layoutText(item, text => measure(font, text))
          const group = el('g', { transform, style: blend })
          if (!item.units) {
            for (const line of layout.lines) group.append(textElement(item, defs, nextId, line.text, { ...common, x: line.x, y: line.y + shift }))
          } else {
            item.units.forEach((unit, i) => {
              const box = layout.boxes[i]
              const style = item.offsets?.[i] ?? NEUTRAL
              if (!box || SPACE.test(unit) || style.opacity <= 0 || style.scale === 0) return
              const opacity = item.opacity * style.opacity
              const place = `translate(${box.x + box.w / 2 + style.x} ${box.y + style.y}) rotate(${style.rotation}) scale(${style.scale})`
              group.append(textElement(item, defs, nextId, unit, { transform: place, x: -box.w / 2, y: shift, 'fill-opacity': opacity, 'stroke-opacity': opacity }, style.fill))
            })
          }
          parent.append(group)
          break
        }
        case 'image': {
          const img = images.get(item.src)
          if (!img) throw new Error(`svg: image "${item.src}" is not loaded; list it in the scene's assets.images`)
          const pixelated = item.smooth === false ? 'pixelated' : undefined
          const filter = item.tint === undefined ? undefined : tintFilter(item.tint, defs, nextId)
          if (item.crop) {
            // A nested viewport shows only the cropped part of the source, stretched to w by h.
            const [sx, sy, sw, sh] = item.crop
            const box = el('svg', { viewBox: `${sx} ${sy} ${sw} ${sh}`, width: item.w ?? sw, height: item.h ?? sh, preserveAspectRatio: 'none' })
            box.append(el('image', { href: img.src, width: img.naturalWidth, height: img.naturalHeight, 'image-rendering': pixelated, filter }))
            const holder = el('g', { transform, opacity: item.opacity, style: blend })
            holder.append(box)
            parent.append(holder)
            break
          }
          parent.append(el('image', {
            href: img.src,
            transform,
            width: item.w ?? img.naturalWidth,
            height: item.h ?? img.naturalHeight,
            preserveAspectRatio: 'none',
            'image-rendering': pixelated,
            opacity: item.opacity,
            style: blend,
            filter,
          }))
          break
        }
        case 'video': {
          const frame = videoFrame(videos, item, 'svg')
          const url = frameUrls.get(frame)
          if (!url) throw new Error(`svg: a frame of video "${item.src}" is not ready; await prepare(list) before drawing`)
          const pixelated = item.smooth === false ? 'pixelated' : undefined
          const vw = videos.get(item.src)?.width ?? frame.width
          const vh = videos.get(item.src)?.height ?? frame.height
          if (item.crop) {
            const [sx, sy, sw, sh] = item.crop
            const box = el('svg', { viewBox: `${sx} ${sy} ${sw} ${sh}`, width: item.w ?? sw, height: item.h ?? sh, preserveAspectRatio: 'none' })
            box.append(el('image', { href: url, width: vw, height: vh, 'image-rendering': pixelated }))
            const holder = el('g', { transform, opacity: item.opacity, style: blend })
            holder.append(box)
            parent.append(holder)
            break
          }
          parent.append(el('image', {
            href: url, transform, width: item.w ?? vw, height: item.h ?? vh, preserveAspectRatio: 'none',
            'image-rendering': pixelated, opacity: item.opacity, style: blend,
          }))
          break
        }
        case 'mesh': {
          const img = images.get(item.src)
          if (!img) throw new Error(`svg: image "${item.src}" is not loaded; list it in the scene's assets.images`)
          const group = el('g', { transform, opacity: item.opacity, style: blend, filter: item.tint === undefined ? undefined : tintFilter(item.tint, defs, nextId) })
          const { points: P, uvs: U, triangles: T } = item
          for (let k = 0; k < T.length; k += 3) {
            const [i, j, l] = [T[k] * 2, T[k + 1] * 2, T[k + 2] * 2]
            const [x0, y0, x1, y1, x2, y2] = [P[i], P[i + 1], P[j], P[j + 1], P[l], P[l + 1]]
            const [u0, v0, u1, v1, u2, v2] = [U[i], U[i + 1], U[j], U[j + 1], U[l], U[l + 1]]
            const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)
            if (det === 0) continue
            const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det
            const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det
            const c = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / det
            const dd = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / det
            const clipId = nextId()
            const cx = (x0 + x1 + x2) / 3
            const cy = (y0 + y1 + y2) / 3
            // Grown by half a unit, as the Canvas 2D renderer does, so neighbouring triangles leave no seam.
            const grown = [[x0, y0], [x1, y1], [x2, y2]].map(([x, y]) => {
              const len = Math.hypot(x - cx, y - cy) || 1
              return `${x + ((x - cx) / len) * 0.5},${y + ((y - cy) / len) * 0.5}`
            })
            const clip = el('clipPath', { id: clipId })
            clip.append(el('polygon', { points: grown.join(' ') }))
            defs.append(clip)
            const piece = el('g', { 'clip-path': `url(#${clipId})` })
            piece.append(el('image', {
              href: img.src, width: img.naturalWidth, height: img.naturalHeight,
              transform: matrixAttr([a, b, c, dd, x0 - a * u0 - c * v0, y0 - b * u0 - dd * v0]),
              'image-rendering': item.smooth === false ? 'pixelated' : undefined,
            }))
            group.append(piece)
          }
          parent.append(group)
          break
        }
        case 'instances': {
          const { base, data, colors } = item
          if (base.type === 'layer' || base.type === 'instances' || base.type === 'draw' || base.type === 'transition' || base.type === 'mesh') break
          /** @type {DisplayItem[]} */
          const copies = []
          for (let k = 0; k < data.length; k += STRIDE) {
            if (!(data[k + 5] > 0)) continue
            const angle = (data[k + 2] * Math.PI) / 180
            const cos = Math.cos(angle)
            const sin = Math.sin(angle)
            const copy = /** @type {Matrix} */ ([cos * data[k + 3], sin * data[k + 3], -sin * data[k + 4], cos * data[k + 4], data[k], data[k + 1]])
            const colour = data[k + 6]
            copies.push({
              ...base,
              matrix: multiply(multiply(item.matrix, copy), base.matrix),
              opacity: item.opacity * base.opacity * data[k + 5],
              ...(colour >= 0 ? { fill: colors[colour] } : {}),
            })
          }
          const group = el('g', { style: blend })
          draw(group, copies, defs, nextId)
          parent.append(group)
          break
        }
        case 'draw':
          throw new Error(`svg: node "${item.id}" draws with the canvas API, which SVG cannot run; use the canvas2d renderer`)
      }
    }
  }

  /** Filters for tints in the frame being drawn, by colour. @type {Map<string, string>} */
  let tints = new Map()

  /**
   * A filter that multiplies colour by a tint whose alpha is how much of it applies, shared by every item with it.
   * @param {string} tint @param {SVGElement} defs @param {() => string} nextId
   */
  function tintFilter(tint, defs, nextId) {
    let id = tints.get(tint)
    if (!id) {
      id = nextId()
      const [r, g, b, a] = parse(tint)
      const k = [1 - a + r * a, 1 - a + g * a, 1 - a + b * a]
      const filter = el('filter', { id, 'color-interpolation-filters': 'sRGB' })
      filter.append(el('feColorMatrix', { type: 'matrix', values: `${k[0]} 0 0 0 0  0 ${k[1]} 0 0 0  0 0 ${k[2]} 0 0  0 0 0 1 0` }))
      defs.append(filter)
      tints.set(tint, id)
    }
    return `url(#${id})`
  }

  /** @param {DisplayItem[]} list */
  function render(list) {
    tints = new Map()
    let count = 0
    const nextId = () => `${prefix}-${++count}`
    const defs = el('defs')
    const content = el('g')
    draw(content, list, defs, nextId)
    target.replaceChildren(defs, content)
  }

  /**
   * Wraps a layer's content in its effects. Each run of effects between shadows is one SVG filter. A filter cannot
   * move pixels by a matrix, so a shadow repeats the content through a <use> with the shadow's transform, under a
   * filter that blurs and colours it.
   * @param {SVGElement} group @param {import('../core/scene.js').ResolvedEffect[]} effects @param {number} t
   * @param {SVGElement} defs @param {() => string} nextId
   */
  function applyEffects(group, effects, t, defs, nextId) {
    /** @type {import('../core/scene.js').ResolvedEffect[]} */
    let run = []
    const flush = () => {
      if (run.length === 0) return
      const filterId = nextId()
      defs.append(effectFilter(filterId, run, t))
      const filtered = el('g', { filter: `url(#${filterId})` })
      filtered.append(...group.childNodes)
      group.append(filtered)
      run = []
    }
    for (const effect of effects) {
      if (effect.type === 'cornerPin') {
        flush()
        pinned(group, effect, defs, nextId)
        continue
      }
      if (effect.type !== 'shadow') {
        run.push(effect)
        continue
      }
      flush()
      const id = nextId()
      const content = el('g', { id })
      content.append(...group.childNodes)
      const filterId = nextId()
      const filter = el('filter', { id: filterId, filterUnits: 'userSpaceOnUse', x: 0, y: 0, width: size[0], height: size[1], 'color-interpolation-filters': 'sRGB' })
      filter.append(el('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: effect.blur, result: 'b' }), spreadNode('b', effect.spread, 's'))
      filter.append(el('feFlood', { 'flood-color': effect.color, result: 'f' }), el('feComposite', { in: 'f', in2: 's', operator: 'in' }))
      defs.append(filter)
      const shade = el('g', { filter: `url(#${filterId})` })
      shade.append(el('use', { href: `#${id}`, transform: matrixAttr(shadowMatrix(effect)) }))
      group.append(shade, content)
    }
    flush()
  }

  /**
   * A corner pin as SVG: the content repeated through a grid of triangles, each mapped by the affine transform that
   * takes its corners where the homography takes them, so the picture bends in perspective to within a fraction of a
   * px. Triangles grow by half a unit so no seam shows between them.
   * @param {SVGElement} group @param {import('../core/scene.js').ResolvedEffect} effect @param {SVGElement} defs
   * @param {() => string} nextId
   */
  function pinned(group, effect, defs, nextId) {
    const [bx, by, bw, bh] = effect.box ?? [0, 0, size[0], size[1]]
    if (!(bw > 0 && bh > 0)) throw new RangeError('cornerPin: box width and height must be above 0')
    if (!Array.isArray(effect.to) || effect.to.length !== 4) {
      throw new TypeError('cornerPin: to must be four corners [x, y], clockwise from the top left')
    }
    const to = /** @type {import('../addons/tracking.js').Quad} */ (effect.to.map((/** @type {number[]} */ p) => [p[0], p[1]]))
    const h = homography([[bx, by], [bx + bw, by], [bx + bw, by + bh], [bx, by + bh]], to)
    const id = nextId()
    const content = el('g', { id })
    content.append(...group.childNodes)
    const holder = el('defs')
    holder.append(content)
    group.append(holder)
    const N = 8
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const src = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([u, v]) => [bx + (bw * u) / N, by + (bh * v) / N])
        const dst = src.map(([x, y]) => applyHomography(h, x, y))
        for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) {
          const [[u0, v0], [u1, v1], [u2, v2]] = [src[a], src[b], src[c]]
          const [[x0, y0], [x1, y1], [x2, y2]] = [dst[a], dst[b], dst[c]]
          const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)
          if (det === 0) continue
          const m = [
            ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det,
            ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det,
            ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / det,
            ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / det,
          ]
          m.push(x0 - m[0] * u0 - m[2] * v0, y0 - m[1] * u0 - m[3] * v0)
          const cx = (x0 + x1 + x2) / 3
          const cy = (y0 + y1 + y2) / 3
          const grown = [[x0, y0], [x1, y1], [x2, y2]].map(([x, y]) => {
            const len = Math.hypot(x - cx, y - cy) || 1
            return `${x + ((x - cx) / len) * 0.5},${y + ((y - cy) / len) * 0.5}`
          })
          const clipId = nextId()
          const clip = el('clipPath', { id: clipId })
          clip.append(el('polygon', { points: grown.join(' ') }))
          defs.append(clip)
          const piece = el('g', { 'clip-path': `url(#${clipId})` })
          piece.append(el('use', { href: `#${id}`, transform: matrixAttr(m) }))
          group.append(piece)
        }
      }
    }
  }

  /**
   * An feComponentTransfer that pushes a blurred edge outward by spread, 0 to 1, as the other renderers' harden does.
   * @param {string} input @param {number} spread @param {string} result
   */
  function spreadNode(input, spread, result) {
    const node = el('feComponentTransfer', { in: input, result })
    node.append(el('feFuncA', { type: 'linear', slope: spread >= 1 ? 1e6 : 1 / (1 - spread) }))
    return node
  }

  /**
   * One SVG filter for a layer's effects, applied in order. Para and vignette use a gradient picture of the frame,
   * cut to the layer's own alpha.
   * @param {string} id @param {import('../core/scene.js').ResolvedEffect[]} effects @param {number} t
   */
  function effectFilter(id, effects, t) {
    const filter = el('filter', { id, filterUnits: 'userSpaceOnUse', x: 0, y: 0, width: size[0], height: size[1], 'color-interpolation-filters': 'sRGB' })
    let input = 'SourceGraphic'
    effects.forEach((effect, k) => {
      const out = `e${k}`
      /** @param {string} name @param {Record<string, string | number | undefined>} attrs */
      const add = (name, attrs) => {
        const node = el(name, attrs)
        filter.append(node)
        return node
      }
      /** @param {string} into @param {number} amount Multiplies every channel. */
      const scaleAll = (into, amount) => {
        const node = add('feComponentTransfer', { in: into, result: `${into}s` })
        for (const channel of ['R', 'G', 'B', 'A']) node.append(el(`feFunc${channel}`, { type: 'linear', slope: amount }))
        return `${into}s`
      }
      /** Tables from channelTables as an feComponentTransfer, which reads them between samples as the shader does. @param {Float32Array} tables */
      const transfer = tables => {
        const node = add('feComponentTransfer', { in: input, result: out })
        ;['R', 'G', 'B'].forEach((channel, c) => {
          const values = Array.from({ length: 256 }, (_, i) => Math.round(tables[i * 4 + c] * 1e5) / 1e5)
          node.append(el(`feFunc${channel}`, { type: 'table', tableValues: values.join(' ') }))
        })
      }
      /** A picture of the whole frame from SVG markup, as filter input. @param {string} markup @param {string} name */
      const picture = (markup, name) => {
        const svgText = `<svg xmlns="${NS}" width="${size[0]}" height="${size[1]}">${markup}</svg>`
        add('feImage', { href: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`, x: 0, y: 0, width: size[0], height: size[1], preserveAspectRatio: 'none', result: name })
        add('feComposite', { in: name, in2: input, operator: 'in', result: `${name}c` })
        return `${name}c`
      }
      if (MATRIX_EFFECTS.has(effect.type)) {
        add('feColorMatrix', { in: input, type: 'matrix', values: colorMatrix(effect).map(v => Math.round(v * 1e6) / 1e6).join(' '), result: out })
        input = out
        return
      }
      if (TABLE_EFFECTS.has(effect.type)) {
        transfer(channelTables(effect))
        input = out
        return
      }
      switch (effect.type) {
        case 'blur':
          add('feGaussianBlur', { in: input, stdDeviation: effect.radius, result: out })
          break
        case 'lut': {
          const cube = /** @type {import('./grade.js').Cube} */ (effect.cube)
          if (cube.type === '1d') transfer(cubeTables(cube, effect.amount))
          else {
            // SVG filters have no 3D lookup, so the LUT's grey axis stands in for it: its tone curve per channel.
            const tables = new Float32Array(256 * 4)
            for (let i = 0; i < 256; i++) {
              const v = i / 255
              const g = sampleCube(cube, v, v, v)
              for (let c = 0; c < 3; c++) tables[i * 4 + c] = Math.min(1, Math.max(0, v + (g[c] - v) * effect.amount))
            }
            transfer(tables)
          }
          break
        }
        case 'pixelate': {
          // A filter cannot average a block, so each block takes the colour at its middle: dots tiled one per block,
          // cut from the graphic, then grown back to blocks.
          const b = Math.max(1, effect.size)
          add('feFlood', { x: b / 2 - 0.5, y: b / 2 - 0.5, width: 1, height: 1, 'flood-color': '#000000', result: `${out}d` })
          add('feComposite', { in: `${out}d`, in2: `${out}d`, x: 0, y: 0, width: b, height: b, result: `${out}u` })
          add('feTile', { in: `${out}u`, result: `${out}t` })
          add('feComposite', { in: input, in2: `${out}t`, operator: 'in', result: `${out}p` })
          add('feMorphology', { in: `${out}p`, operator: 'dilate', radius: b / 2, result: out })
          break
        }
        case 'dither': {
          // No dithering in SVG: colour snaps to steps per channel, as many as a palette of this size spans.
          const d = ditherOf(effect)
          const steps = d.lab ? Math.max(2, Math.round(Math.cbrt(d.lab.length)) + 1) : d.levels
          const node = add('feComponentTransfer', { in: input, result: out })
          const values = Array.from({ length: steps }, (_, i) => i / (steps - 1)).join(' ')
          for (const channel of ['R', 'G', 'B']) node.append(el(`feFunc${channel}`, { type: 'discrete', tableValues: values }))
          break
        }
        case 'lighting': {
          // SVG lights the bevel only, from the layer's blurred alpha: diffuse and shine per lamp, with the falloff as a
          // picture. Normal maps and shadows need the Canvas 2D or WebGL2 renderer.
          const setup = lightingOf(effect, 1)
          add('feGaussianBlur', { in: input, stdDeviation: setup.bevel, result: `${out}h` })
          // Sobel over a quarter, as feDiffuseLighting reads height, gives twice the slope, so the scale is halved.
          const surface = (setup.bevel * setup.depth) / 2
          const hex = (/** @type {number[]} */ c) => `rgb(${c.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(', ')})`
          add('feFlood', { 'flood-color': hex(setup.ambient), result: `${out}s` })
          let sum = `${out}s`
          setup.lights.forEach((l, k) => {
            const brightest = Math.max(1, ...l.color)
            /** @param {string} name */
            const source = name => {
              if (l.type === 1) return el('feDistantLight', { azimuth: (Math.atan2(-l.dy, -l.dx) * 180) / Math.PI, elevation: (l.elevation * 180) / Math.PI })
              if (l.type === 2) {
                return el('feSpotLight', {
                  x: l.x, y: l.y, z: l.z, pointsAtX: l.x + l.dx * 100, pointsAtY: l.y + l.dy * 100, pointsAtZ: 0,
                  limitingConeAngle: (Math.acos(l.cosOuter) * 180) / Math.PI,
                })
              }
              return el(name, { x: l.x, y: l.y, z: l.z })
            }
            const lit = add('feDiffuseLighting', { in: `${out}h`, surfaceScale: surface, diffuseConstant: 1, 'lighting-color': hex(l.color.map(v => v / brightest)), result: `${out}l${k}` })
            lit.append(source('fePointLight'))
            let light = `${out}l${k}`
            if (brightest > 1) light = scaleAll(light, brightest)
            if (l.type !== 1 && l.radius > 0) {
              const stops = Array.from({ length: 9 }, (_, i) => `<stop offset="${i / 8}" stop-color="${hex(Array(3).fill((1 - i / 8) ** 2))}"/>`).join('')
              const markup = `<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${l.x}" cy="${l.y}" r="${l.radius}">${stops}</radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`
              const svgText = `<svg xmlns="${NS}" width="${size[0]}" height="${size[1]}">${markup}</svg>`
              add('feImage', { href: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`, x: 0, y: 0, width: size[0], height: size[1], preserveAspectRatio: 'none', result: `${out}f${k}` })
              add('feComposite', { in: light, in2: `${out}f${k}`, operator: 'arithmetic', k1: 1, k2: 0, k3: 0, k4: 0, result: `${out}m${k}` })
              light = `${out}m${k}`
            }
            add('feComposite', { in: sum, in2: light, operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: `${out}a${k}` })
            sum = `${out}a${k}`
          })
          add('feComposite', { in: input, in2: sum, operator: 'arithmetic', k1: 1, k2: 0, k3: 0, k4: 0, result: `${out}p` })
          if (setup.specular > 0) {
            let shine = ''
            setup.lights.forEach((l, k) => {
              const node = add('feSpecularLighting', {
                in: `${out}h`, surfaceScale: surface, specularConstant: setup.specular, specularExponent: Math.min(128, Math.max(1, setup.shininess)),
                'lighting-color': hex(l.color), result: `${out}g${k}`,
              })
              node.append(l.type === 1
                ? el('feDistantLight', { azimuth: (Math.atan2(-l.dy, -l.dx) * 180) / Math.PI, elevation: (l.elevation * 180) / Math.PI })
                : el('fePointLight', { x: l.x, y: l.y, z: l.z }))
              if (shine) add('feComposite', { in: shine, in2: `${out}g${k}`, operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: `${out}t${k}` })
              shine = shine ? `${out}t${k}` : `${out}g${k}`
            })
            add('feComposite', { in: shine, in2: input, operator: 'in', result: `${out}q` })
            add('feComposite', { in: `${out}p`, in2: `${out}q`, operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: out })
          } else add('feComposite', { in: `${out}p`, in2: input, operator: 'in', result: out })
          break
        }
        case 'distort': {
          // A displacement map drawn here from the same warps: offsets only, without shading or colour split.
          const { packed, count } = packWarps(effect.warps, 1)
          const W = Math.ceil(size[0])
          const H = Math.ceil(size[1])
          const offsets = new Float32Array(W * H * 2)
          let most = 0
          for (let y = 0; y < H && count > 0; y++) {
            for (let x = 0; x < W; x++) {
              const [ox, oy] = warpAt(x + 0.5, y + 0.5, packed, count)
              offsets[(y * W + x) * 2] = ox
              offsets[(y * W + x) * 2 + 1] = oy
              most = Math.max(most, Math.abs(ox), Math.abs(oy))
            }
          }
          if (most === 0) {
            add('feOffset', { in: input, dx: 0, dy: 0, result: out })
            break
          }
          const canvas = doc.createElement('canvas')
          canvas.width = W
          canvas.height = H
          const c = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))
          const map = c.createImageData(W, H)
          for (let i = 0; i < W * H; i++) {
            map.data[i * 4] = Math.round((0.5 + offsets[i * 2] / (2 * most)) * 255)
            map.data[i * 4 + 1] = Math.round((0.5 + offsets[i * 2 + 1] / (2 * most)) * 255)
            map.data[i * 4 + 3] = 255
          }
          c.putImageData(map, 0, 0)
          add('feImage', { href: canvas.toDataURL('image/png'), x: 0, y: 0, width: size[0], height: size[1], preserveAspectRatio: 'none', result: `${out}m` })
          add('feDisplacementMap', { in: input, in2: `${out}m`, scale: 2 * most, xChannelSelector: 'R', yChannelSelector: 'G', result: out })
          break
        }
        case 'lightWrap':
          // A filter cannot see what lies behind the layer, so SVG leaves it as it is.
          add('feOffset', { in: input, dx: 0, dy: 0, result: out })
          break
        case 'innerShadow': {
          add('feColorMatrix', { in: input, type: 'matrix', values: ALPHA_ONLY, result: `${out}a` })
          add('feOffset', { in: `${out}a`, dx: effect.x, dy: effect.y, result: `${out}o` })
          add('feGaussianBlur', { in: `${out}o`, stdDeviation: effect.blur, result: `${out}b` })
          filter.append(spreadNode(`${out}b`, effect.spread, `${out}s`))
          add('feFlood', { 'flood-color': effect.color, result: `${out}f` })
          add('feComposite', { in: `${out}f`, in2: `${out}s`, operator: 'out', result: `${out}k` })
          add('feComposite', { in: `${out}k`, in2: input, operator: 'in', result: `${out}c` })
          add('feBlend', { in: `${out}c`, in2: input, mode: effect.blend === 'add' ? 'plus-lighter' : effect.blend, result: out })
          break
        }
        case 'chromaKey': {
          // A straight line stands in for the distance to the key: how far each pixel's chroma lies along the key's.
          const key = keyOf(effect)
          const [dx, dy] = key.dir
          const cb = [-0.2126 / 1.8556, -0.7152 / 1.8556, (1 - 0.0722) / 1.8556]
          const cr = [(1 - 0.2126) / 1.5748, -0.7152 / 1.5748, -0.0722 / 1.5748]
          const along = [0, 1, 2].map(c => (dx * cb[c] + dy * cr[c]) / key.len)
          // keep = (1 - along - tolerance) / softness, into the alpha of a picture the graphic is then cut by.
          const k = 1 / key.softness
          const row = [...along.map(v => -v * k), 0, (1 - key.tolerance) * k]
          add('feColorMatrix', { in: input, type: 'matrix', values: `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${row.join(' ')}`, result: `${out}k` })
          add('feComposite', { in: input, in2: `${out}k`, operator: 'in', result: out })
          break
        }
        case 'glow':
        case 'diffusion': {
          let from = input
          if (effect.type === 'glow') {
            const th = Math.min(0.99, effect.threshold)
            const bright = add('feComponentTransfer', { in: input, result: `${out}b` })
            for (const channel of ['R', 'G', 'B']) bright.append(el(`feFunc${channel}`, { type: 'linear', slope: 1 / (1 - th), intercept: -th / (1 - th) }))
            from = `${out}b`
          }
          add('feGaussianBlur', { in: from, stdDeviation: effect.radius, result: `${out}g` })
          add('feBlend', { in: scaleAll(`${out}g`, effect.strength), in2: input, mode: 'screen', result: out })
          break
        }
        case 'grain': {
          add('feTurbulence', { type: 'fractalNoise', baseFrequency: 1 / Math.max(0.5, effect.size), numOctaves: 1, seed: Math.round(effect.seed * 1000 + t * 1000) % 100000, result: `${out}n` })
          add('feColorMatrix', { in: `${out}n`, type: 'saturate', values: 0, result: `${out}m` })
          add('feComposite', { in: `${out}m`, in2: input, operator: 'in', result: `${out}k` })
          add('feBlend', { in: scaleAll(`${out}k`, Math.min(1, effect.amount * 4)), in2: input, mode: 'overlay', result: out })
          break
        }
        case 'para': {
          const a = (effect.angle * Math.PI) / 180
          const [x1, y1, x2, y2] = [0.5 - Math.cos(a) / 2, 0.5 - Math.sin(a) / 2, 0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2]
          const markup = `<defs><linearGradient id="g" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${effect.from}"/><stop offset="1" stop-color="${effect.to}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`
          const cut = picture(markup, `${out}p`)
          add('feBlend', { in: scaleAll(cut, effect.opacity), in2: input, mode: effect.blend === 'add' ? 'plus-lighter' : effect.blend, result: out })
          break
        }
        case 'vignette': {
          const markup = `<defs><radialGradient id="g" r="${0.5 * Math.SQRT2}"><stop offset="${effect.radius}" stop-color="black" stop-opacity="0"/><stop offset="1" stop-color="black" stop-opacity="${effect.strength}"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`
          add('feComposite', { in: picture(markup, `${out}v`), in2: input, operator: 'atop', result: out })
          break
        }
      }
      input = out
    })
    return filter
  }

  /**
   * A transition as SVG: masks and transforms for the built-in ones; GLSL needs the WebGL2 renderer.
   * @param {DisplayItem & { type: 'transition' }} item @param {SVGElement} defs @param {() => string} nextId
   * @param {string | undefined} blend
   */
  function transitionGroup(item, defs, nextId, blend) {
    if (typeof item.effect !== 'string') throw new Error(`svg: transition "${item.id}" runs GLSL, which needs the WebGL2 renderer`)
    const p = item.progress
    const [x, y, w, h] = item.box ?? [0, 0, size[0], size[1]]
    const cx = x + w / 2
    const cy = y + h / 2
    const params = /** @type {Record<string, number>} */ (item.params)
    const group = el('g', { opacity: item.opacity, style: `isolation: isolate${blend ? `; ${blend}` : ''}` })
    if (item.box) {
      const clipId = nextId()
      const clip = el('clipPath', { id: clipId, clipPathUnits: 'userSpaceOnUse' })
      clip.append(el('rect', { x, y, width: w, height: h }))
      defs.append(clip)
      group.setAttribute('clip-path', `url(#${clipId})`)
    }
    const from = el('g', {})
    const to = el('g', {})
    draw(from, item.from, defs, nextId)
    draw(to, item.to, defs, nextId)
    /** Shows `to` only where a mask drawn with `paint` is opaque. @param {SVGElement} paint */
    const masked = paint => {
      const id = nextId()
      const mask = el('mask', { id, maskUnits: 'userSpaceOnUse', x, y, width: w, height: h, style: 'mask-type: alpha' })
      mask.append(paint)
      defs.append(mask)
      to.setAttribute('mask', `url(#${id})`)
    }
    switch (item.effect) {
      case 'fade':
      case 'zoom': {
        const grow = item.effect === 'zoom' ? 1 + (params.strength ?? 0.25) * p : 1
        const shrink = item.effect === 'zoom' ? 1 + (params.strength ?? 0.25) * (1 - p) : 1
        from.setAttribute('opacity', String(1 - p))
        from.setAttribute('transform', matrixAttr([grow, 0, 0, grow, cx * (1 - grow), cy * (1 - grow)]))
        to.setAttribute('opacity', String(p))
        to.setAttribute('transform', matrixAttr([shrink, 0, 0, shrink, cx * (1 - shrink), cy * (1 - shrink)]))
        to.setAttribute('style', 'mix-blend-mode: plus-lighter')
        break
      }
      case 'slide': {
        const a = ((params.angle ?? 0) * Math.PI) / 180
        from.setAttribute('transform', `translate(${-Math.cos(a) * w * p} ${-Math.sin(a) * h * p})`)
        to.setAttribute('transform', `translate(${Math.cos(a) * w * (1 - p)} ${Math.sin(a) * h * (1 - p)})`)
        break
      }
      case 'wipe': {
        const a = ((params.angle ?? 0) * Math.PI) / 180
        const soft = params.softness ?? 0.1
        const edge = p * (1 + soft)
        const id = nextId()
        const gradient = el('linearGradient', { id, x1: 0.5 - Math.cos(a) / 2, y1: 0.5 - Math.sin(a) / 2, x2: 0.5 + Math.cos(a) / 2, y2: 0.5 + Math.sin(a) / 2 })
        gradient.append(el('stop', { offset: Math.min(1, Math.max(0, edge - soft)), 'stop-color': 'black', 'stop-opacity': 1 }))
        gradient.append(el('stop', { offset: Math.min(1, Math.max(0, edge)), 'stop-color': 'black', 'stop-opacity': 0 }))
        defs.append(gradient)
        masked(el('rect', { x, y, width: w, height: h, fill: `url(#${id})` }))
        break
      }
      case 'circle': {
        const ox = x + (params.x ?? 0.5) * w
        const oy = y + (params.y ?? 0.5) * h
        const soft = (params.softness ?? 0.05) * Math.hypot(w, h)
        const r = p * (Math.hypot(Math.max(ox - x, x + w - ox), Math.max(oy - y, y + h - oy)) + soft)
        const id = nextId()
        const gradient = el('radialGradient', { id, gradientUnits: 'userSpaceOnUse', cx: ox, cy: oy, r: Math.max(r, 1e-3) })
        gradient.append(el('stop', { offset: Math.max(0, r - soft) / Math.max(r, 1e-3), 'stop-color': 'black', 'stop-opacity': 1 }))
        gradient.append(el('stop', { offset: 1, 'stop-color': 'black', 'stop-opacity': 0 }))
        defs.append(gradient)
        masked(el('rect', { x, y, width: w, height: h, fill: `url(#${id})` }))
        break
      }
      case 'dissolve': {
        // Turbulence noise turned into alpha, kept where it falls below progress.
        const filterId = nextId()
        const filter = el('filter', { id: filterId, filterUnits: 'userSpaceOnUse', x, y, width: w, height: h })
        filter.append(el('feTurbulence', { type: 'fractalNoise', baseFrequency: 1 / (params.size ?? 4), numOctaves: 1, seed: 7, result: 'n' }))
        filter.append(el('feColorMatrix', { in: 'n', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0', result: 'a' }))
        const steps = 32
        const table = Array.from({ length: steps }, (_, k) => ((k + 0.5) / steps < 0.3 + p * 0.4 ? 1 : 0)).join(' ')
        const transfer = el('feComponentTransfer', { in: 'a' })
        transfer.append(el('feFuncA', { type: 'discrete', tableValues: p >= 1 ? '1' : p <= 0 ? '0' : table }))
        filter.append(transfer)
        defs.append(filter)
        masked(el('rect', { x, y, width: w, height: h, fill: 'black', filter: `url(#${filterId})` }))
        break
      }
    }
    group.append(from, to)
    return group
  }

  /** @param {Scene} scene */
  async function load(scene) {
    size = [scene.size[0], scene.size[1]]
    target.setAttribute('viewBox', `0 0 ${size[0]} ${size[1]}`)
    if (!target.hasAttribute('width')) target.setAttribute('width', String(size[0]))
    if (!target.hasAttribute('height')) target.setAttribute('height', String(size[1]))
    await loadAssets(scene, images, videos)
  }

  /** @param {DisplayItem[]} list */
  async function prepare(list) {
    await prepareVideos(videos, list)
    for (const item of videoItems(list)) {
      const frame = videoFrame(videos, item, 'svg')
      if (frameUrls.has(frame)) continue
      const canvas = new OffscreenCanvas(frame.width, frame.height)
      const c = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'))
      c.drawImage(frame, 0, 0)
      const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
      frameUrls.set(frame, url)
      blobUrls.add(url)
    }
  }

  function dispose() {
    for (const url of blobUrls) URL.revokeObjectURL(url)
    blobUrls.clear()
    widths.clear()
    shifts.clear()
    images.clear()
    videos.clear()
  }

  return Object.defineProperties(/** @type {SVGRenderer} */ (/** @type {unknown} */ (render)), {
    load: { value: load },
    prepare: { value: prepare },
    toString: { value: () => new XMLSerializer().serializeToString(target) },
    dispose: { value: dispose },
    element: { value: target },
  })
}
