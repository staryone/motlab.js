import { guarded, context } from '../core/guard.js'
import { rand } from '../core/rand.js'
import { layoutText } from './text-layout.js'
import { STRIDE } from '../core/nodes.js'
import { hash } from '../core/hash.js'
import { openVideo } from '../addons/media.js'
import { parse } from '../addons/color.js'
import { makeSurface, pngOf, pixelHash, comparePixels } from './pixels.js'
import {
  MATRIX_EFFECTS, TABLE_EFFECTS, colorMatrix, channelTables, applyMatrix, applyTables, applyCube, applyKey, keyOf, shadowMatrix, harden,
  ditherOf, applyDither, applyPixelate,
} from './grade.js'
import { lightingOf, applyLighting, heightOf } from './lighting.js'
import { packWarps, applyWarp, pinInverse, applyPin, applyLightWrap } from './warp.js'

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').DisplayItem} DisplayItem */
/** @typedef {import('../core/nodes.js').Gradient} Gradient */
/** @typedef {import('../core/path.js').Path} Path */
/** @typedef {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} Context */
/** @typedef {HTMLCanvasElement | OffscreenCanvas} Surface */

/** @typedef {import('../addons/media.js').Video} Video */

/**
 * @typedef {((list: DisplayItem[]) => void) & {
 *   load: (scene: Scene) => Promise<void>,
 *   prepare: (list: DisplayItem[]) => Promise<void>,
 *   dispose: () => void,
 *   readonly canvas: Surface,
 *   readonly context: Context
 * }} Canvas2DRenderer
 * Drawing is synchronous, so a list with video items needs `await draw.prepare(list)` first to decode their frames.
 */

const NO_DASH = /** @type {number[]} */ ([])
const DEG = Math.PI / 180
const DEFAULT_FONT = '10px sans-serif'
const SPACE = /^\s*$/
const NEUTRAL = { x: 0, y: 0, rotation: 0, scale: 1, opacity: 1, fill: undefined }
/** @type {Record<string, GlobalCompositeOperation>} */
const BLEND = { normal: 'source-over', add: 'lighter' }

/** @param {string | undefined} blend */
const composite = blend => (blend === undefined ? 'source-over' : (BLEND[blend] ?? /** @type {GlobalCompositeOperation} */ (blend)))

/**
 * Draws display lists with the Canvas 2D API. Call `await draw.load(scene)` once to size the canvas and load the
 * scene's fonts and images, then `draw(scene.evaluate(t))` for each frame. Works on an HTMLCanvasElement or, in a
 * worker, an OffscreenCanvas.
 * @param {Surface} canvas
 * @param {{ scale?: number, willReadFrequently?: boolean, assets?: { images: Map<string, any>, videos: Map<string, Video> } }} [options]
 *   scale draws at a multiple of the scene's size, for sharper output. willReadFrequently keeps the canvas on the CPU,
 *   for code that reads pixels back. assets shares images and footage another renderer already loaded.
 * @returns {Canvas2DRenderer}
 */
export function canvas2d(canvas, { scale = 1, willReadFrequently = false, assets } = {}) {
  const ctx = /** @type {Context | null} */ (canvas.getContext('2d', { willReadFrequently }))
  if (!ctx) throw new Error('canvas2d: this canvas cannot give a 2D context')
  const main = ctx
  /** @type {Map<string, CanvasImageSource & { width: number, height: number }>} */
  const images = assets?.images ?? new Map()
  /** @type {Map<string, Video>} */
  const videos = assets?.videos ?? new Map()
  // A Path2D per path, rebuilt only when commands were added since.
  /** @type {WeakMap<Path, { length: number, path2d: Path2D }>} */
  const built = new WeakMap()
  /** @type {WeakMap<Context, WeakMap<Gradient, CanvasGradient>>} */
  const gradients = new WeakMap()
  /** @type {Map<string, number>} */
  const widths = new Map()
  // Offscreen surfaces for layers: three per nesting level (content, matte, one motion blur sample).
  /** @type {{ canvas: Surface, ctx: Context }[]} */
  const surfaces = []

  /** @param {number} i */
  function surface(i) {
    let s = surfaces[i]
    if (!s || s.canvas.width !== canvas.width || s.canvas.height !== canvas.height) {
      const c = makeSurface(canvas.width, canvas.height)
      s = { canvas: c, ctx: /** @type {Context} */ (c.getContext('2d', { willReadFrequently })) }
      surfaces[i] = s
    }
    s.ctx.setTransform(1, 0, 0, 1, 0, 0)
    s.ctx.globalAlpha = 1
    s.ctx.globalCompositeOperation = 'source-over'
    s.ctx.clearRect(0, 0, canvas.width, canvas.height)
    return s
  }

  // While a lighting effect draws its normal map, pictures turn their normals with them; null otherwise.
  /** @type {{ flipY: boolean } | null} */
  let normalMode = null
  /** @type {Map<string, Surface>} */
  const turnedNormals = new Map()

  /**
   * A normal map as a picture drawn through `m` shows it: each normal turned by the picture's axes, so a sprite that
   * turns or mirrors keeps its light on the side the light is on. Returns the picture itself when it is not turned.
   * @param {string} src @param {CanvasImageSource & { width: number, height: number }} img @param {readonly number[]} m
   */
  function normalsAsDrawn(src, img, m) {
    if (!normalMode) return img
    const xl = Math.hypot(m[0], m[1]) || 1
    const yl = Math.hypot(m[2], m[3]) || 1
    const [ax, ay, bx, by] = [m[0] / xl, m[1] / xl, m[2] / yl, m[3] / yl]
    if (Math.abs(ax - 1) < 1e-6 && Math.abs(ay) < 1e-6 && Math.abs(bx) < 1e-6 && Math.abs(by - 1) < 1e-6) return img
    const key = `${src}
${[ax, ay, bx, by].map(v => v.toFixed(4)).join(' ')}
${normalMode.flipY}`
    let out = turnedNormals.get(key)
    if (out) return out
    out = makeSurface(img.width, img.height)
    const c = /** @type {Context} */ (out.getContext('2d', { willReadFrequently: true }))
    c.drawImage(img, 0, 0)
    const image = c.getImageData(0, 0, img.width, img.height)
    const d = image.data
    const flip = normalMode.flipY ? -1 : 1
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue
      const nx = d[i] / 127.5 - 1
      const ny = (d[i + 1] / 127.5 - 1) * flip
      d[i] = ((ax * nx + bx * ny) * 0.5 + 0.5) * 255
      d[i + 1] = ((ay * nx + by * ny) * flip * 0.5 + 0.5) * 255
    }
    c.putImageData(image, 0, 0)
    if (turnedNormals.size >= 64) turnedNormals.delete(/** @type {string} */ (turnedNormals.keys().next().value))
    turnedNormals.set(key, out)
    return out
  }

  // Tinted copies of whole images, made once per image and colour and reused for every crop of them.
  /** @type {Map<string, Surface>} */
  const tinted = new Map()

  /**
   * The image multiplied by a CSS colour, whose alpha is how much of it applies.
   * @param {string} src @param {CanvasImageSource & { width: number, height: number }} img @param {string} tint
   */
  function tintedImage(src, img, tint) {
    const key = `${src}
${tint}`
    let out = tinted.get(key)
    if (out) return out
    out = makeSurface(img.width, img.height)
    const c = /** @type {Context} */ (out.getContext('2d', { willReadFrequently: true }))
    c.drawImage(img, 0, 0)
    // Per pixel rather than a multiply blend, which would also change the alpha of soft edges.
    const [r, g, b, a] = parse(tint)
    const k = [1 - a + r * a, 1 - a + g * a, 1 - a + b * a]
    const image = c.getImageData(0, 0, img.width, img.height)
    const d = image.data
    for (let i = 0; i < d.length; i += 4) {
      d[i] *= k[0]
      d[i + 1] *= k[1]
      d[i + 2] *= k[2]
    }
    c.putImageData(image, 0, 0)
    if (tinted.size >= 64) tinted.delete(/** @type {string} */ (tinted.keys().next().value))
    tinted.set(key, out)
    return out
  }

  /** @param {Path} path */
  function path2d(path) {
    const hit = built.get(path)
    if (hit && hit.length === path.data.length) return hit.path2d
    const p = new Path2D()
    path.replay(p)
    built.set(path, { length: path.data.length, path2d: p })
    return p
  }

  /** @param {Context} c @param {string | Gradient} style */
  function paint(c, style) {
    if (typeof style === 'string') return style
    let cache = gradients.get(c)
    if (!cache) gradients.set(c, (cache = new WeakMap()))
    let g = cache.get(style)
    if (!g) {
      g = style.type === 'linear'
        ? c.createLinearGradient(style.x0, style.y0, style.x1, style.y1)
        : c.createRadialGradient(style.x0, style.y0, style.r0, style.x1, style.y1, style.r1)
      for (const [offset, color] of style.stops) g.addColorStop(Math.min(1, Math.max(0, offset)), color)
      cache.set(style, g)
    }
    return g
  }

  /** @param {Context} c @param {string} text */
  function measure(c, text) {
    const key = `${c.font}\n${text}`
    let w = widths.get(key)
    if (w === undefined) {
      if (widths.size > 5000) widths.clear()
      w = c.measureText(text).width
      widths.set(key, w)
    }
    return w
  }

  /**
   * @param {Context} c
   * @param {DisplayItem & { type: 'text' }} item
   * @param {string} text
   * @param {number} x
   * @param {number} y
   * @param {string} [fill]
   */
  function fillStroke(c, item, text, x, y, fill) {
    if (item.fill !== undefined || fill !== undefined) {
      c.fillStyle = paint(c, fill ?? /** @type {string | Gradient} */ (item.fill))
      c.fillText(text, x, y)
    }
    if (item.stroke !== undefined) {
      c.strokeStyle = paint(c, item.stroke)
      c.lineWidth = item.strokeWidth ?? 1
      c.setLineDash(NO_DASH)
      c.strokeText(text, x, y)
    }
  }

  /** @param {Context} c @param {DisplayItem & { type: 'text' }} item */
  function drawText(c, item) {
    c.font = item.font ?? DEFAULT_FONT
    c.textBaseline = /** @type {CanvasTextBaseline} */ (item.baseline ?? 'alphabetic')
    if (!item.units && item.width === undefined && !item.text.includes('\n')) {
      c.textAlign = /** @type {CanvasTextAlign} */ (item.align ?? 'start')
      fillStroke(c, item, item.text, 0, 0)
      return
    }
    c.textAlign = 'left'
    const layout = layoutText(item, text => measure(c, text))
    if (!item.units) {
      for (const line of layout.lines) fillStroke(c, item, line.text, line.x, line.y)
      return
    }
    const base = c.getTransform()
    const alpha = c.globalAlpha
    item.units.forEach((unit, i) => {
      const box = layout.boxes[i]
      const style = item.offsets?.[i] ?? NEUTRAL
      if (!box || SPACE.test(unit) || style.opacity <= 0 || style.scale === 0) return
      c.setTransform(base)
      c.translate(box.x + box.w / 2 + style.x, box.y + style.y)
      if (style.rotation) c.rotate(style.rotation * DEG)
      if (style.scale !== 1) c.scale(style.scale, style.scale)
      c.globalAlpha = alpha * style.opacity
      fillStroke(c, item, unit, -box.w / 2, 0, style.fill)
    })
    c.setTransform(base)
    c.globalAlpha = alpha
  }

  /** @param {Context} c @param {DisplayItem & { type: 'layer' }} layer @param {number} depth */
  function drawLayer(c, layer, depth) {
    const content = surface(depth * 3)
    if (layer.samples) {
      // A running average: sample k is laid over the mean of the earlier ones with weight 1 / (k + 1).
      layer.samples.forEach((list, k) => {
        const sample = surface(depth * 3 + 2)
        drawItems(sample.ctx, list, depth + 1)
        content.ctx.setTransform(1, 0, 0, 1, 0, 0)
        content.ctx.globalCompositeOperation = 'source-over'
        content.ctx.globalAlpha = 1 / (k + 1)
        content.ctx.drawImage(sample.canvas, 0, 0)
      })
    } else {
      drawItems(content.ctx, layer.items ?? [], depth + 1)
    }
    if (layer.matte) {
      const mask = surface(depth * 3 + 1)
      drawItems(mask.ctx, layer.matte.items, depth + 1)
      const mode = layer.matte.mode
      if (mode === 'luma' || mode === 'luma-inverted') {
        const image = mask.ctx.getImageData(0, 0, canvas.width, canvas.height)
        const d = image.data
        for (let i = 0; i < d.length; i += 4) {
          const luma = ((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) * d[i + 3]) / 255
          d[i + 3] = mode === 'luma' ? luma : 255 - luma
        }
        mask.ctx.putImageData(image, 0, 0)
      }
      content.ctx.setTransform(1, 0, 0, 1, 0, 0)
      content.ctx.globalAlpha = 1
      content.ctx.globalCompositeOperation = mode === 'alpha-inverted' ? 'destination-out' : 'destination-in'
      content.ctx.drawImage(mask.canvas, 0, 0)
    }
    if (layer.effects) for (const effect of layer.effects) applyEffect(content, effect, layer.t ?? 0, depth, c)
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.globalAlpha = layer.opacity
    c.globalCompositeOperation = composite(layer.blend)
    c.drawImage(content.canvas, 0, 0)
  }

  /**
   * One effect on a layer's surface, as close to the WebGL2 renderer as Canvas 2D allows: blur and the glows use the
   * canvas blur filter, and the glow's threshold is approximated with a contrast filter.
   * @param {{ canvas: Surface, ctx: Context }} target @param {import('../core/scene.js').ResolvedEffect} effect
   * @param {number} t @param {number} depth @param {Context} backdrop What the layer is drawn onto, for light wrap.
   */
  function applyEffect(target, effect, t, depth, backdrop) {
    const temp = surface(depth * 3 + 1)
    const tc = temp.ctx
    const w = canvas.width
    const h = canvas.height
    const put = (/** @type {GlobalCompositeOperation} */ op, /** @type {number} */ alpha) => {
      target.ctx.setTransform(1, 0, 0, 1, 0, 0)
      target.ctx.globalCompositeOperation = op
      target.ctx.globalAlpha = alpha
      target.ctx.drawImage(temp.canvas, 0, 0)
      target.ctx.globalCompositeOperation = 'source-over'
      target.ctx.globalAlpha = 1
    }
    // Paints a full-frame fill into temp, cut to the layer's own shape.
    const masked = (/** @type {string | CanvasGradient | CanvasPattern} */ fill) => {
      tc.fillStyle = fill
      tc.fillRect(0, 0, w, h)
      tc.globalCompositeOperation = 'destination-in'
      tc.drawImage(target.canvas, 0, 0)
      tc.globalCompositeOperation = 'source-over'
    }
    // Colour effects run on the layer's pixels, which getImageData gives without premultiplied alpha.
    const graded = (/** @type {(data: Uint8ClampedArray) => void} */ change) => {
      const image = target.ctx.getImageData(0, 0, w, h)
      change(image.data)
      target.ctx.putImageData(image, 0, 0)
    }
    // The layer's shape into temp through a transform, blurred, then hardened by spread.
    const shape = (/** @type {number[]} */ m, /** @type {number} */ radius, /** @type {number} */ spread) => {
      tc.setTransform(m[0], m[1], m[2], m[3], m[4] * scale, m[5] * scale)
      tc.filter = radius > 0 ? `blur(${radius * scale}px)` : 'none'
      tc.drawImage(target.canvas, 0, 0)
      tc.filter = 'none'
      tc.setTransform(1, 0, 0, 1, 0, 0)
      if (spread > 0) {
        const image = tc.getImageData(0, 0, w, h)
        const d = image.data
        for (let i = 3; i < d.length; i += 4) d[i] = harden(d[i] / 255, spread) * 255
        tc.putImageData(image, 0, 0)
      }
    }
    if (MATRIX_EFFECTS.has(effect.type)) return graded(data => applyMatrix(data, colorMatrix(effect)))
    if (TABLE_EFFECTS.has(effect.type)) return graded(data => applyTables(data, channelTables(effect)))
    switch (effect.type) {
      case 'lut':
        graded(data => applyCube(data, effect.cube, effect.amount))
        break
      case 'chromaKey': {
        const key = keyOf(effect)
        graded(data => applyKey(data, key))
        break
      }
      case 'shadow':
        shape(shadowMatrix(effect), effect.blur, effect.spread)
        tc.globalCompositeOperation = 'source-in'
        tc.fillStyle = effect.color
        tc.fillRect(0, 0, w, h)
        tc.globalCompositeOperation = 'source-over'
        put('destination-over', 1)
        break
      case 'pixelate':
        graded(data => applyPixelate(data, w, h, Math.max(1, Math.round(effect.size * scale))))
        break
      case 'distort': {
        const { packed, count } = packWarps(effect.warps, scale)
        if (count > 0) graded(data => applyWarp(data, w, h, packed, count))
        break
      }
      case 'cornerPin': {
        const size = /** @type {[number, number]} */ ([w / scale, h / scale])
        const inv = pinInverse(effect, scale, size)
        const box = (effect.box ?? [0, 0, size[0], size[1]]).map((/** @type {number} */ v) => v * scale)
        graded(data => applyPin(data, w, h, inv, box))
        break
      }
      case 'lightWrap': {
        // The backdrop and the layer, each blurred by the same radius, read back before temp is reused.
        const softly = (/** @type {Surface} */ source) => {
          tc.clearRect(0, 0, w, h)
          tc.filter = effect.radius > 0 ? `blur(${effect.radius * scale}px)` : 'none'
          tc.drawImage(source, 0, 0)
          tc.filter = 'none'
          return tc.getImageData(0, 0, w, h).data
        }
        const behind = softly(backdrop.canvas)
        const soft = softly(target.canvas)
        graded(data => applyLightWrap(data, behind, soft, effect.amount))
        break
      }
      case 'lighting': {
        const setup = lightingOf(effect, scale)
        // The buffers lighting reads, each drawn into temp and read back before the next.
        const read = () => tc.getImageData(0, 0, w, h).data
        /** @param {DisplayItem[]} items */
        const drawn = items => {
          tc.clearRect(0, 0, w, h)
          drawItems(tc, items, depth + 1)
          tc.setTransform(1, 0, 0, 1, 0, 0)
          tc.globalAlpha = 1
          tc.globalCompositeOperation = 'source-over'
          return read()
        }
        const height = setup.bevel > 0 && setup.depth > 0 ? heightOf(target.ctx.getImageData(0, 0, w, h).data, w, h, setup.bevel) : null
        normalMode = { flipY: setup.flipY }
        let normals = null
        try {
          normals = Array.isArray(effect.normals) ? drawn(effect.normals) : null
        } finally {
          normalMode = null
        }
        const occluders = Array.isArray(effect.occluders) ? drawn(effect.occluders) : null
        graded(data => applyLighting(data, w, h, setup, { height, normals, occluders }))
        break
      }
      case 'dither': {
        const d = ditherOf(effect)
        graded(data => applyDither(data, w, d, Math.max(1, effect.size * scale)))
        break
      }
      case 'innerShadow':
        // Shade is where the moved shape does not reach, inside the layer's own shape.
        shape([1, 0, 0, 1, effect.x, effect.y], effect.blur, effect.spread)
        tc.globalCompositeOperation = 'source-out'
        tc.fillStyle = effect.color
        tc.fillRect(0, 0, w, h)
        tc.globalCompositeOperation = 'destination-in'
        tc.drawImage(target.canvas, 0, 0)
        tc.globalCompositeOperation = 'source-over'
        put(composite(effect.blend), 1)
        break
      case 'blur':
        tc.filter = `blur(${effect.radius * scale}px)`
        tc.drawImage(target.canvas, 0, 0)
        tc.filter = 'none'
        target.ctx.clearRect(0, 0, w, h)
        put('source-over', 1)
        break
      case 'glow':
      case 'diffusion': {
        const contrast = effect.type === 'glow' ? `contrast(${1 + 2 * effect.threshold}) brightness(${1 - effect.threshold / 2}) ` : ''
        tc.filter = `${contrast}blur(${effect.radius * scale}px)`
        tc.drawImage(target.canvas, 0, 0)
        tc.filter = 'none'
        for (let left = effect.strength; left > 0; left -= 1) put('screen', Math.min(1, left))
        break
      }
      case 'grain': {
        masked(/** @type {CanvasPattern} */ (tc.createPattern(noiseTile(effect.seed, t, Math.max(1, effect.size * scale)), 'repeat')))
        put('overlay', Math.min(1, effect.amount * 4))
        break
      }
      case 'para': {
        const a = (effect.angle * Math.PI) / 180
        const r = Math.hypot(w, h) / 2
        const g = tc.createLinearGradient(w / 2 - Math.cos(a) * r, h / 2 - Math.sin(a) * r, w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r)
        g.addColorStop(0, effect.from)
        g.addColorStop(1, effect.to)
        masked(g)
        put(composite(effect.blend), effect.opacity)
        break
      }
      case 'vignette': {
        const r = Math.hypot(w, h) / 2
        const g = tc.createRadialGradient(w / 2, h / 2, r * effect.radius, w / 2, h / 2, r)
        g.addColorStop(0, 'rgba(0, 0, 0, 0)')
        g.addColorStop(1, `rgba(0, 0, 0, ${effect.strength})`)
        masked(g)
        put('source-atop', 1)
        break
      }
    }
  }

  /**
   * Mixes two lists by a built-in transition, across the item's box or the whole frame; GLSL transitions need the
   * WebGL2 renderer.
   * @param {Context} c @param {DisplayItem & { type: 'transition' }} item @param {number} depth
   */
  function drawTransition(c, item, depth) {
    if (typeof item.effect !== 'string') throw new Error(`canvas2d: transition "${item.id}" runs GLSL, which needs the WebGL2 renderer`)
    const from = surface(depth * 3)
    const to = surface(depth * 3 + 2)
    drawItems(from.ctx, item.from, depth + 1)
    drawItems(to.ctx, item.to, depth + 1)
    const p = item.progress
    const [x, y, w, h] = item.box ? item.box.map(v => v * scale) : [0, 0, canvas.width, canvas.height]
    const cx = x + w / 2
    const cy = y + h / 2
    const params = /** @type {Record<string, number>} */ (item.params)
    const mix = surface(depth * 3 + 1)
    const m = mix.ctx
    // Cuts `to` down to where it shows, by an alpha mask painted with destination-in.
    const reveal = (/** @type {string | CanvasGradient} */ fill) => {
      to.ctx.setTransform(1, 0, 0, 1, 0, 0)
      to.ctx.globalCompositeOperation = 'destination-in'
      to.ctx.fillStyle = fill
      to.ctx.fillRect(0, 0, canvas.width, canvas.height)
      to.ctx.globalCompositeOperation = 'source-over'
    }
    switch (item.effect) {
      case 'fade':
        m.globalAlpha = 1 - p
        m.drawImage(from.canvas, 0, 0)
        m.globalAlpha = p
        m.globalCompositeOperation = 'lighter'
        m.drawImage(to.canvas, 0, 0)
        break
      case 'wipe': {
        const a = ((params.angle ?? 0) * Math.PI) / 180
        const soft = params.softness ?? 0.1
        const reach = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2
        const [dx, dy] = [Math.cos(a) * reach, Math.sin(a) * reach]
        const g = m.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy)
        const edge = p * (1 + soft)
        g.addColorStop(Math.min(1, Math.max(0, edge - soft)), 'rgba(0, 0, 0, 1)')
        g.addColorStop(Math.min(1, Math.max(0, edge)), 'rgba(0, 0, 0, 0)')
        reveal(g)
        m.drawImage(from.canvas, 0, 0)
        m.drawImage(to.canvas, 0, 0)
        break
      }
      case 'slide': {
        const a = ((params.angle ?? 0) * Math.PI) / 180
        const [dx, dy] = [Math.cos(a) * w, Math.sin(a) * h]
        m.drawImage(from.canvas, -dx * p, -dy * p)
        m.drawImage(to.canvas, dx * (1 - p), dy * (1 - p))
        break
      }
      case 'circle': {
        const ox = x + (params.x ?? 0.5) * w
        const oy = y + (params.y ?? 0.5) * h
        const soft = (params.softness ?? 0.05) * Math.hypot(w, h)
        const r = p * (Math.hypot(Math.max(ox - x, x + w - ox), Math.max(oy - y, y + h - oy)) + soft)
        const g = m.createRadialGradient(ox, oy, Math.max(0, r - soft), ox, oy, Math.max(r, 1e-3))
        g.addColorStop(0, 'rgba(0, 0, 0, 1)')
        g.addColorStop(1, 'rgba(0, 0, 0, 0)')
        reveal(g)
        m.drawImage(from.canvas, 0, 0)
        m.drawImage(to.canvas, 0, 0)
        break
      }
      case 'zoom': {
        const grow = 1 + (params.strength ?? 0.25) * p
        m.globalAlpha = 1 - p
        m.setTransform(grow, 0, 0, grow, cx * (1 - grow), cy * (1 - grow))
        m.drawImage(from.canvas, 0, 0)
        const shrink = 1 + (params.strength ?? 0.25) * (1 - p)
        m.globalAlpha = p
        m.globalCompositeOperation = 'lighter'
        m.setTransform(shrink, 0, 0, shrink, cx * (1 - shrink), cy * (1 - shrink))
        m.drawImage(to.canvas, 0, 0)
        break
      }
      case 'dissolve': {
        const size = Math.max(1, Math.round((params.size ?? 4) * scale))
        const tile = dissolveMask(p, size, w, h)
        to.ctx.setTransform(1, 0, 0, 1, 0, 0)
        to.ctx.globalCompositeOperation = 'destination-in'
        to.ctx.imageSmoothingEnabled = false
        to.ctx.drawImage(tile, x, y, tile.width * size, tile.height * size)
        to.ctx.globalCompositeOperation = 'source-over'
        m.drawImage(from.canvas, 0, 0)
        m.drawImage(to.canvas, 0, 0)
        break
      }
    }
    c.save()
    c.setTransform(1, 0, 0, 1, 0, 0)
    if (item.box) {
      c.beginPath()
      c.rect(x, y, w, h)
      c.clip()
    }
    c.globalAlpha = item.opacity
    c.globalCompositeOperation = composite(item.blend)
    c.drawImage(mix.canvas, 0, 0)
    c.restore()
  }

  /**
   * An image through a triangle mesh: each triangle is clipped and the image mapped onto it by the affine transform
   * that carries its uv corners to its points. Triangles grow by half a pixel so no seams show between them.
   * @param {Context} c @param {DisplayItem & { type: 'mesh' }} item
   */
  function drawMesh(c, item) {
    const loaded = images.get(item.src)
    if (!loaded) throw new Error(`canvas2d: image "${item.src}" is not loaded; list it in the scene's assets.images`)
    const img = normalsAsDrawn(item.src, item.tint === undefined ? loaded : tintedImage(item.src, loaded, item.tint), item.matrix)
    const { points: P, uvs: U, triangles: T } = item
    const base = c.getTransform()
    c.imageSmoothingEnabled = item.smooth !== false
    for (let k = 0; k < T.length; k += 3) {
      const [i, j, l] = [T[k] * 2, T[k + 1] * 2, T[k + 2] * 2]
      const [x0, y0, x1, y1, x2, y2] = [P[i], P[i + 1], P[j], P[j + 1], P[l], P[l + 1]]
      const [u0, v0, u1, v1, u2, v2] = [U[i], U[i + 1], U[j], U[j + 1], U[l], U[l + 1]]
      const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)
      if (det === 0) continue
      // The affine map with (u, v) to (x, y) at all three corners.
      const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det
      const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det
      const cc = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / det
      const d = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / det
      const e = x0 - a * u0 - cc * v0
      const f = y0 - b * u0 - d * v0
      const cx = (x0 + x1 + x2) / 3
      const cy = (y0 + y1 + y2) / 3
      /** @param {number} x @param {number} y @returns {[number, number]} */
      const grow = (x, y) => {
        const dx = x - cx
        const dy = y - cy
        const len = Math.hypot(dx, dy) || 1
        return [x + (dx / len) * (0.5 / scale), y + (dy / len) * (0.5 / scale)]
      }
      c.save()
      c.beginPath()
      c.moveTo(...grow(x0, y0))
      c.lineTo(...grow(x1, y1))
      c.lineTo(...grow(x2, y2))
      c.closePath()
      c.clip()
      c.transform(a, b, cc, d, e, f)
      c.drawImage(img, 0, 0)
      c.restore()
      c.setTransform(base)
    }
  }

  /**
   * Draws a shape, text or image with the transform already set. `fill` replaces the item's own, for instances.
   * @param {Context} c @param {DisplayItem} item @param {string | undefined} fill
   */
  function drawLeaf(c, item, fill) {
    switch (item.type) {
      case 'shape': {
        const p = path2d(item.path)
        const fillStyle = fill ?? item.fill
        if (fillStyle !== undefined) {
          c.fillStyle = paint(c, fillStyle)
          c.fill(p)
        }
        if (item.stroke !== undefined) {
          c.strokeStyle = paint(c, item.stroke)
          c.lineWidth = item.strokeWidth ?? 1
          c.lineCap = /** @type {CanvasLineCap} */ (item.lineCap ?? 'butt')
          c.lineJoin = /** @type {CanvasLineJoin} */ (item.lineJoin ?? 'miter')
          c.setLineDash(item.dash ?? NO_DASH)
          c.lineDashOffset = item.dashOffset ?? 0
          c.stroke(p)
        }
        break
      }
      case 'text':
        drawText(c, fill === undefined ? item : { ...item, fill })
        break
      case 'image': {
        const loaded = images.get(item.src)
        if (!loaded) throw new Error(`canvas2d: image "${item.src}" is not loaded; list it in the scene's assets.images`)
        const img = normalsAsDrawn(item.src, item.tint === undefined ? loaded : tintedImage(item.src, loaded, item.tint), item.matrix)
        c.imageSmoothingEnabled = item.smooth !== false
        if (item.crop) {
          const [sx, sy, sw, sh] = item.crop
          c.drawImage(img, sx, sy, sw, sh, 0, 0, item.w ?? sw, item.h ?? sh)
        } else c.drawImage(img, 0, 0, item.w ?? img.width, item.h ?? img.height)
        break
      }
      case 'video': {
        const frame = videoFrame(videos, item, 'canvas2d')
        c.imageSmoothingEnabled = item.smooth !== false
        if (item.crop) {
          const [sx, sy, sw, sh] = item.crop
          c.drawImage(frame, sx, sy, sw, sh, 0, 0, item.w ?? sw, item.h ?? sh)
        } else c.drawImage(frame, 0, 0, item.w ?? frame.width, item.h ?? frame.height)
        break
      }
    }
  }

  /**
   * Each copy's transform is the item's, then the copy's own (x, y, rotation, scale), then the base's.
   * @param {Context} c @param {DisplayItem & { type: 'instances' }} item
   */
  function drawInstances(c, item) {
    const { base, data, colors } = item
    if (base.type === 'layer' || base.type === 'instances' || base.type === 'draw' || base.type === 'transition' || base.type === 'mesh') return
    const [m0, m1, m2, m3, m4, m5] = item.matrix
    const [b0, b1, b2, b3, b4, b5] = base.matrix
    for (let k = 0; k < data.length; k += STRIDE) {
      const opacity = data[k + 5]
      if (!(opacity > 0)) continue
      const angle = data[k + 2] * DEG
      const cos = angle === 0 ? 1 : Math.cos(angle)
      const sin = angle === 0 ? 0 : Math.sin(angle)
      const l0 = cos * data[k + 3]
      const l1 = sin * data[k + 3]
      const l2 = -sin * data[k + 4]
      const l3 = cos * data[k + 4]
      const l4 = data[k]
      const l5 = data[k + 1]
      // item × copy
      const a0 = m0 * l0 + m2 * l1
      const a1 = m1 * l0 + m3 * l1
      const a2 = m0 * l2 + m2 * l3
      const a3 = m1 * l2 + m3 * l3
      const a4 = m0 * l4 + m2 * l5 + m4
      const a5 = m1 * l4 + m3 * l5 + m5
      // (item × copy) × base
      c.setTransform(
        (a0 * b0 + a2 * b1) * scale,
        (a1 * b0 + a3 * b1) * scale,
        (a0 * b2 + a2 * b3) * scale,
        (a1 * b2 + a3 * b3) * scale,
        (a0 * b4 + a2 * b5 + a4) * scale,
        (a1 * b4 + a3 * b5 + a5) * scale,
      )
      c.globalAlpha = item.opacity * base.opacity * opacity
      const colour = data[k + 6]
      drawLeaf(c, base, colour >= 0 ? colors[colour] : undefined)
    }
  }

  /** @param {Context} c @param {DisplayItem[]} list @param {number} depth */
  function drawItems(c, list, depth) {
    for (const item of list) {
      if (item.type === 'layer') {
        drawLayer(c, item, depth)
        continue
      }
      if (item.type === 'transition') {
        drawTransition(c, item, depth)
        continue
      }
      const m = item.matrix
      c.setTransform(m[0] * scale, m[1] * scale, m[2] * scale, m[3] * scale, m[4] * scale, m[5] * scale)
      c.globalAlpha = item.opacity
      c.globalCompositeOperation = composite(item.blend)
      switch (item.type) {
        case 'shape':
        case 'text':
        case 'image':
        case 'video':
          drawLeaf(c, item, undefined)
          break
        case 'mesh':
          drawMesh(c, item)
          break
        case 'instances':
          drawInstances(c, item)
          break
        case 'draw':
          c.save()
          c.imageSmoothingEnabled = true
          try {
            guarded(() => {
              context.node = item.id
              context.t = item.t
              item.draw(c, item.t)
            })
          } finally {
            c.restore()
          }
          break
      }
    }
  }

  /** @param {DisplayItem[]} list */
  function render(list) {
    main.setTransform(1, 0, 0, 1, 0, 0)
    main.globalAlpha = 1
    main.globalCompositeOperation = 'source-over'
    main.clearRect(0, 0, canvas.width, canvas.height)
    drawItems(main, list, 0)
  }

  /** @param {Scene} scene */
  async function load(scene) {
    canvas.width = Math.round(scene.size[0] * scale)
    canvas.height = Math.round(scene.size[1] * scale)
    await loadAssets(scene, images, videos)
  }

  function dispose() {
    surfaces.length = 0
    widths.clear()
    tinted.clear()
    turnedNormals.clear()
    if (!assets) {
      images.clear()
      videos.clear()
    }
  }

  return Object.defineProperties(/** @type {Canvas2DRenderer} */ (/** @type {unknown} */ (render)), {
    load: { value: load },
    prepare: { value: (/** @type {DisplayItem[]} */ list) => prepareVideos(videos, list) },
    dispose: { value: dispose },
    canvas: { value: canvas },
    context: { value: ctx },
  })
}

// Footage is opened once per URL and shared, so every renderer reuses the frames already decoded.
/** @type {Map<string, Promise<Video>>} */
const openedVideos = new Map()

/**
 * Loads a scene's fonts into the document (or worker), its images into `images` and its footage into `videos`. A
 * missing file throws, naming it.
 * @param {Scene} scene
 * @param {Map<string, any>} images
 * @param {Map<string, Video>} [videos]
 */
export async function loadAssets(scene, images, videos) {
  const g = /** @type {any} */ (globalThis)
  const base = g.document?.baseURI ?? g.location?.href
  const fontSet = g.document?.fonts ?? g.fonts
  const { fonts = [], images: sources = {}, videos: footage = {} } = scene.assets
  await Promise.all([
    ...Object.entries(footage).map(async ([key, src]) => {
      const url = new URL(src, base).href
      let opening = openedVideos.get(url)
      if (!opening) {
        opening = openVideo(url)
        openedVideos.set(url, opening)
        opening.catch(() => openedVideos.delete(url))
      }
      try {
        videos?.set(key, await opening)
      } catch (error) {
        throw new Error(`video "${key}" could not be opened from ${src}: ${error instanceof Error ? error.message : error}`)
      }
    }),
    ...fonts.map(async ({ family, src, weight, style }) => {
      const face = new FontFace(family, `url(${new URL(src, base).href})`, { weight, style })
      try {
        await face.load()
      } catch (error) {
        throw new Error(`font "${family}" could not be loaded from ${src}: ${error instanceof Error ? error.message : error}`)
      }
      fontSet.add(face)
    }),
    ...Object.entries(sources).map(async ([key, src]) => {
      try {
        images.set(key, await loadImage(new URL(src, base).href))
      } catch (error) {
        throw new Error(`image "${key}" could not be loaded from ${src}: ${error instanceof Error ? error.message : error}`)
      }
    }),
  ])
}

/**
 * An <img> where there is a document, because it also decodes SVG; createImageBitmap in workers.
 * @param {string} url
 * @returns {Promise<CanvasImageSource & { width: number, height: number }>}
 */
async function loadImage(url) {
  if (typeof Image !== 'undefined') {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return createImageBitmap(await response.blob())
}

/** @type {Map<string, OffscreenCanvas | HTMLCanvasElement>} */
const noiseTiles = new Map()

/**
 * A grey noise tile for grain, the same for the same seed and moment: each frame of grain differs, but redrawing a
 * frame gives the same grain.
 * @param {number} seed @param {number} t @param {number} size Pixels per grain.
 */
function noiseTile(seed, t, size) {
  const key = `${seed}:${Math.round(t * 1000)}:${size}`
  let tile = noiseTiles.get(key)
  if (tile) return tile
  if (noiseTiles.size > 64) noiseTiles.clear()
  const n = 128
  tile = makeSurface(Math.round(n * size), Math.round(n * size))
  const small = makeSurface(n, n)
  const sc = /** @type {Context} */ (small.getContext('2d'))
  const image = sc.createImageData(n, n)
  for (let i = 0; i < n * n; i++) {
    const v = Math.round(rand('grain', seed, Math.round(t * 1000), i) * 255)
    image.data.set([v, v, v, 255], i * 4)
  }
  sc.putImageData(image, 0, 0)
  const tc = /** @type {Context} */ (tile.getContext('2d'))
  tc.imageSmoothingEnabled = false
  tc.drawImage(small, 0, 0, tile.width, tile.height)
  noiseTiles.set(key, tile)
  return tile
}

/** @type {Map<string, Float32Array>} */
const dissolveNoise = new Map()
/** @type {{ canvas: Surface, ctx: Context, image: ImageData } | null} */
let dissolveScratch = null

/**
 * An alpha mask for a dissolve: a fixed field of random values per block, shown where they fall below progress.
 * @param {number} p @param {number} size @param {number} w @param {number} h
 */
function dissolveMask(p, size, w, h) {
  const cols = Math.ceil(w / size)
  const rows = Math.ceil(h / size)
  const key = `${cols}x${rows}`
  let field = dissolveNoise.get(key)
  if (!field) {
    if (dissolveNoise.size > 32) dissolveNoise.clear()
    dissolveNoise.set(key, (field = Float32Array.from({ length: cols * rows }, (_, i) => rand('dissolve', i))))
  }
  if (!dissolveScratch || dissolveScratch.canvas.width !== cols || dissolveScratch.canvas.height !== rows) {
    const canvas = makeSurface(cols, rows)
    const ctx = /** @type {Context} */ (canvas.getContext('2d'))
    dissolveScratch = { canvas, ctx, image: ctx.createImageData(cols, rows) }
  }
  const { canvas, ctx, image } = dissolveScratch
  for (let i = 0; i < field.length; i++) image.data[i * 4 + 3] = field[i] < p ? 255 : 0
  ctx.putImageData(image, 0, 0)
  return canvas
}

/**
 * Every video item in a display list, layers included.
 * @param {DisplayItem[]} list
 * @param {(DisplayItem & { type: 'video' })[]} [out]
 */
export function videoItems(list, out = []) {
  for (const item of list) {
    if (item.type === 'video') out.push(item)
    else if (item.type === 'layer') {
      if (item.items) videoItems(item.items, out)
      for (const sample of item.samples ?? []) videoItems(sample, out)
      if (item.matte) videoItems(item.matte.items, out)
      for (const effect of item.effects ?? []) {
        for (const value of Object.values(effect)) {
          if (Array.isArray(value) && value.length > 0 && value[0] && typeof value[0].type === 'string') {
            videoItems(/** @type {DisplayItem[]} */ (value), out)
          }
        }
      }
    } else if (item.type === 'transition') {
      videoItems(item.from, out)
      videoItems(item.to, out)
    }
  }
  return out
}

/**
 * Decodes the frames a display list shows.
 * @param {Map<string, Video>} videos @param {DisplayItem[]} list
 */
export async function prepareVideos(videos, list) {
  const items = videoItems(list)
  if (items.length === 0) return
  await Promise.all(items.map(item => {
    const video = videos.get(item.src)
    if (!video) throw new Error(`video "${item.src}" is not loaded; list it in the scene's assets.videos`)
    return video.frame(video.frameIndexAt(item.time))
  }))
}

/**
 * The decoded frame a video item shows; it must have been prepared.
 * @param {Map<string, Video>} videos @param {DisplayItem & { type: 'video' }} item @param {string} who
 */
export function videoFrame(videos, item, who) {
  const video = videos.get(item.src)
  if (!video) throw new Error(`${who}: video "${item.src}" is not loaded; list it in the scene's assets.videos`)
  const index = video.frameIndexAt(item.time)
  const frame = video.cached(index)
  if (!frame) throw new Error(`${who}: frame ${index} of video "${item.src}" is not decoded yet; await prepare(list) before drawing`)
  return frame
}

/**
 * Prepares and draws one display list.
 * @param {Canvas2DRenderer} render @param {DisplayItem[]} list
 */
async function drawReady(render, list) {
  await render.prepare(list)
  render(list)
}

/**
 * One frame as a PNG, drawn on a canvas of its own.
 * @param {Scene} scene
 * @param {number} t
 * @param {{ scale?: number }} [options]
 * @returns {Promise<Blob>}
 */
export async function toPNG(scene, t, { scale = 1 } = {}) {
  const render = canvas2d(makeSurface(1, 1), { scale })
  try {
    await render.load(scene)
    await drawReady(render, scene.evaluate(t))
    return await pngOf(render.canvas)
  } finally {
    render.dispose()
  }
}

/**
 * Every frame from `from` to `to` as PNGs, one at a time, so long ranges never sit in memory together.
 * @param {Scene} scene
 * @param {{ from?: number, to?: number, fps?: number, scale?: number }} [options]
 * @returns {AsyncGenerator<{ frame: number, t: number, png: Blob }>}
 */
export async function* toPNGSequence(scene, { from = 0, to = scene.duration, fps = 30, scale = 1 } = {}) {
  const render = canvas2d(makeSurface(1, 1), { scale })
  try {
    await render.load(scene)
    for (let frame = Math.ceil(from * fps - 1e-9); frame / fps < to - 1e-9; frame++) {
      const t = scene.frameTime(frame, fps)
      await drawReady(render, scene.evaluate(t))
      yield { frame, t, png: await pngOf(render.canvas) }
    }
  } finally {
    render.dispose()
  }
}

/**
 * @typedef {object} SpriteSheetPlan
 * @property {number[]} cells The time drawn into each cell, left to right and top to bottom.
 * @property {{ x: number, y: number, w: number, h: number }[]} rects Where each cell sits in the sheet, in px.
 * @property {[number, number]} size The whole sheet in px.
 * @property {object} json Aseprite's sprite sheet JSON (array form), which cel's aseprite() and game engines read.
 */

/**
 * Works out a sprite sheet without drawing it: which frames get a cell, where the cells go, and the JSON. With dedupe
 * (the default) a frame whose display list matches an earlier one reuses its cell, and a run of matching frames
 * becomes one frame that shows longer, so a cycle animated on twos needs half the cells.
 * @param {Scene} scene
 * @param {{ from?: number, to?: number, fps?: number, columns?: number, scale?: number, padding?: number,
 *   dedupe?: boolean, image?: string, tags?: { name: string, from: number, to: number, direction?: string }[] }} [options]
 *   fps defaults to 24; columns to a near-square layout; padding is px between cells; image is the PNG's file name
 *   written into the JSON; tag times are seconds.
 * @returns {SpriteSheetPlan}
 */
export function planSpriteSheet(scene, {
  from = 0, to = scene.duration, fps = 24, columns, scale = 1, padding = 0, dedupe = true, image = 'sheet.png', tags = [],
} = {}) {
  const w = Math.round(scene.size[0] * scale)
  const h = Math.round(scene.size[1] * scale)
  /** @type {number[]} */
  const cells = []
  /** @type {Map<string, number>} */
  const seen = new Map()
  /** @type {{ cell: number, start: number, frames: number }[]} */
  const runs = []
  const first = Math.ceil(from * fps - 1e-9)
  for (let frame = first; frame / fps < to - 1e-9; frame++) {
    const t = scene.frameTime(frame, fps)
    const key = dedupe ? hash(scene.evaluate(t)) : String(frame)
    let cell = seen.get(key)
    if (cell === undefined) {
      cell = cells.length
      cells.push(t)
      seen.set(key, cell)
    }
    const last = runs[runs.length - 1]
    if (dedupe && last && last.cell === cell) last.frames++
    else runs.push({ cell, start: frame - first, frames: 1 })
  }
  if (cells.length === 0) throw new RangeError(`planSpriteSheet: no frames between ${from} and ${to} s`)
  const across = columns ?? Math.ceil(Math.sqrt(cells.length))
  if (!(Number.isInteger(across) && across > 0)) throw new RangeError(`planSpriteSheet: columns must be a whole number above 0, got ${columns}`)
  const down = Math.ceil(cells.length / across)
  const rects = cells.map((_, i) => ({ x: (i % across) * (w + padding), y: Math.floor(i / across) * (h + padding), w, h }))
  /** @type {[number, number]} */
  const size = [Math.min(across, cells.length) * (w + padding) - padding, down * (h + padding) - padding]
  // Rounding each run's end rather than its length keeps the total exact to the millisecond.
  const ms = (/** @type {number} */ frames) => Math.round((frames * 1000) / fps)
  const frames = runs.map((run, i) => ({
    filename: `frame ${i}`,
    frame: rects[run.cell],
    rotated: false,
    trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w, h },
    sourceSize: { w, h },
    duration: ms(run.start + run.frames) - ms(run.start),
  }))
  /** @param {number} t */
  const runAt = t => {
    const frame = Math.floor(t * fps + 1e-9) - first
    const index = runs.findIndex(run => frame < run.start + run.frames)
    return index === -1 ? runs.length - 1 : index
  }
  const frameTags = tags.map(tag => ({ name: tag.name, from: runAt(tag.from), to: runAt(tag.to), direction: tag.direction ?? 'forward' }))
  const json = {
    frames,
    meta: { app: 'motlab.js', image, format: 'RGBA8888', size: { w: size[0], h: size[1] }, scale: String(scale), frameTags },
  }
  return { cells, rects, size, json }
}

/**
 * Draws a sprite sheet as planSpriteSheet lays it out: one PNG plus Aseprite-style JSON, from a whole scene or a
 * component placed in one.
 * @param {Scene} scene
 * @param {Parameters<typeof planSpriteSheet>[1]} [options]
 * @returns {Promise<{ png: Blob, json: object }>}
 */
export async function toSpriteSheet(scene, options = {}) {
  const plan = planSpriteSheet(scene, options)
  const render = canvas2d(makeSurface(1, 1), { scale: options.scale ?? 1 })
  try {
    await render.load(scene)
    const sheet = makeSurface(plan.size[0], plan.size[1])
    const c = /** @type {Context} */ (sheet.getContext('2d'))
    for (const [i, t] of plan.cells.entries()) {
      await drawReady(render, scene.evaluate(t))
      c.drawImage(render.canvas, plan.rects[i].x, plan.rects[i].y)
    }
    return { png: await pngOf(sheet), json: plan.json }
  } finally {
    render.dispose()
  }
}

/**
 * Like verify, but compares pixels: draws every frame in order, then in a shuffled order twice each, and lists the
 * times whose pixels changed. It draws on a canvas of its own that stays on the CPU, because Chrome moves a canvas
 * from the GPU to the CPU after a few pixel reads and the two smooth edges slightly differently.
 * @param {Scene} scene
 * @param {{ fps?: number, seed?: string | number, scale?: number }} [options]
 */
export async function verifyPixels(scene, { fps = 30, seed = 'verify', scale = 1 } = {}) {
  const render = canvas2d(makeSurface(1, 1), { scale, willReadFrequently: true })
  try {
    await render.load(scene)
    const { canvas, context: c } = render
    return await comparePixels(scene, async t => {
      await drawReady(render, scene.evaluate(t))
      return pixelHash(c.getImageData(0, 0, canvas.width, canvas.height).data)
    }, { fps, seed })
  } finally {
    render.dispose()
  }
}
