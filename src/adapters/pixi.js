// PixiJS and motlab.js together: a Pixi stage as a layer of a motlab scene, and a motlab scene as a Pixi texture, such
// as a cut-scene or an animated title inside a Pixi game. Pass PixiJS in rather than letting this file import it, so
// one copy is shared with your code.
import { canvasLayer, sceneCanvas } from './canvas.js'
import { withClock } from '../core/guard.js'

/** @typedef {typeof import('pixi.js')} Pixi */
/** @typedef {import('pixi.js').Renderer} Renderer */
/** @typedef {import('pixi.js').Container} Container */
/** @typedef {import('pixi.js').Texture} Texture */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('./canvas.js').RendererFactory} RendererFactory */

/**
 * A Pixi stage drawn as a layer at (0, 0, w, h), in a stage space w by h px. Each frame calls update(t), renders, and
 * shows the picture, so update must set everything that moves from t alone; leave Pixi's ticker out of it. Make the
 * renderer with `backgroundAlpha: 0` to see what lies under the layer, and `preference: 'webgl'`.
 * @param {CommonProps & { w: number, h: number, renderer: Renderer, stage: Container, update?: (t: number) => void,
 *   time?: import('../core/math.js').Value<number> }} props
 * @returns {import('../core/nodes.js').Node}
 */
export function pixiLayer({ renderer, stage, update, ...props }) {
  if (typeof renderer?.render !== 'function' || typeof renderer.resize !== 'function') throw new TypeError('pixiLayer: renderer must be a PixiJS renderer, as from autoDetectRenderer()')
  if (!stage || typeof (/** @type {any} */ (stage)).addChild !== 'function') throw new TypeError('pixiLayer: stage must be a PixiJS Container')
  return canvasLayer({
    ...props,
    render(t, width, height) {
      update?.(t)
      const canvas = /** @type {HTMLCanvasElement} */ (renderer.canvas)
      if (canvas.width !== width || canvas.height !== height) renderer.resize(props.w, props.h, width / props.w)
      // Pixi reads the clock to free GPU resources left unused for a while; that never changes the pixels.
      withClock(() => renderer.render({ container: stage }))
      return canvas
    },
  })
}

/**
 * A motlab scene as a Pixi texture. Call at(t) before Pixi renders to show that moment.
 * @param {Pixi} PIXI The pixi.js module.
 * @param {Scene} scene
 * @param {{ scale?: number, renderer?: RendererFactory }} [options] renderer defaults to canvas2d.
 * @returns {Promise<{ texture: Texture, prepare: (t: number) => Promise<void>, at: (t: number) => void, dispose: () => void }>}
 */
export async function pixiTexture(PIXI, scene, options) {
  if (typeof PIXI?.Texture?.from !== 'function') throw new TypeError('pixiTexture: pass the pixi.js module, as in import * as PIXI from \'pixi.js\'')
  const picture = await sceneCanvas(scene, options)
  const texture = PIXI.Texture.from(/** @type {any} */ (picture.canvas), true)
  return {
    texture,
    prepare: picture.prepare,
    at(t) {
      picture.at(t)
      texture.source.update()
    },
    dispose() {
      texture.destroy(true)
      picture.dispose()
    },
  }
}
