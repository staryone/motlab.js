// What every adapter for a canvas-drawing library needs: its picture as a layer of a motlab scene, and a motlab scene
// as a picture it can use, such as a texture.
import { draw } from '../core/nodes.js'
import { at } from '../core/math.js'
import { canvas2d } from '../renderer/canvas2d.js'
import { makeSurface } from '../renderer/pixels.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').DisplayItem} DisplayItem */
/** @typedef {HTMLCanvasElement | OffscreenCanvas} Surface */
/**
 * A motlab renderer such as canvas2d or webgl2.
 * @typedef {(canvas: Surface, options: { scale?: number }) => ((list: DisplayItem[]) => void) & {
 *   load: (scene: Scene) => Promise<void>, prepare: (list: DisplayItem[]) => Promise<void>, dispose?: (options?: any) => void }} RendererFactory
 */

// Past this many px a side, a layer is drawn smaller and stretched, as browsers refuse larger canvases.
const MAX_SIDE = 8192

/**
 * A layer drawn by another library onto a canvas of its own. render(t, width, height) draws the moment t at that size
 * in px, which is the size the layer covers on screen, and returns the canvas; the layer shows it at (0, 0, w, h).
 * Like a draw node, it is drawn by the Canvas 2D and WebGL2 renderers, and render must give the same picture for the
 * same t.
 * @param {CommonProps & { w: number, h: number, time?: Value<number>,
 *   render: (t: number, width: number, height: number) => CanvasImageSource }} props time is the moment to draw in
 *   the library's own seconds, default the node's local time.
 * @returns {Node}
 */
export function canvasLayer({ w, h, time, render, ...props }) {
  if (!(w > 0 && h > 0)) throw new RangeError(`canvasLayer: w and h must be above 0, got ${w} and ${h}`)
  if (typeof render !== 'function') throw new TypeError('canvasLayer: render(t, width, height) must draw and return a canvas')
  return draw({
    ...props,
    draw: (ctx, t) => {
      const m = ctx.getTransform()
      const width = Math.min(MAX_SIDE, Math.max(1, Math.round(w * Math.hypot(m.a, m.b))))
      const height = Math.min(MAX_SIDE, Math.max(1, Math.round(h * Math.hypot(m.c, m.d))))
      ctx.drawImage(render(time === undefined ? t : at(time, t), width, height), 0, 0, w, h)
    },
  })
}

/**
 * A motlab scene drawn onto a canvas of its own, for another library to use as a picture or texture. Call at(t) to
 * draw a moment; for a scene with footage, `await prepare(t)` first.
 * @param {Scene} scene
 * @param {{ scale?: number, renderer?: RendererFactory }} [options] renderer defaults to canvas2d; pass webgl2 for
 *   effects drawn on the GPU.
 * @returns {Promise<{ canvas: Surface, prepare: (t: number) => Promise<void>, at: (t: number) => void, dispose: () => void }>}
 */
export async function sceneCanvas(scene, { scale = 1, renderer = canvas2d } = {}) {
  const canvas = makeSurface(1, 1)
  const drawList = renderer(canvas, { scale })
  await drawList.load(scene)
  return {
    canvas,
    prepare: t => drawList.prepare(scene.evaluate(t)),
    at: t => drawList(scene.evaluate(t)),
    dispose: () => drawList.dispose?.({ loseContext: true }),
  }
}
