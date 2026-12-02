// three.js and motlab.js together: a three.js scene as a layer of a motlab scene, such as a 3D product shot under 2D
// titles, and a motlab scene as a texture in three.js. Pass three.js in rather than letting this file import it, so
// one copy is shared with your code.
import { canvasLayer, sceneCanvas } from './canvas.js'

/** @typedef {typeof import('three')} Three */
/** @typedef {import('three').WebGLRenderer} WebGLRenderer */
/** @typedef {import('three').Object3D} Object3D */
/** @typedef {import('three').Camera} Camera */
/** @typedef {import('three').CanvasTexture} CanvasTexture */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('./canvas.js').RendererFactory} RendererFactory */

/**
 * A three.js scene drawn as a layer at (0, 0, w, h). Each frame calls update(t), renders, and shows the picture, so
 * update must set everything that moves from t alone, as `mixer.setTime(t)` does for glTF clips. A perspective
 * camera gets the layer's aspect ratio. Make the renderer with `alpha: true` to see what lies under the layer.
 * three.js names every new texture, material and mesh with Math.random(), so make them all before the layer, never
 * in update. The layer renders once when it is made, so three.js builds its own lookup textures then.
 * @param {CommonProps & { w: number, h: number, renderer: WebGLRenderer, scene: Object3D, camera: Camera,
 *   update?: (t: number) => void, time?: import('../core/math.js').Value<number> }} props
 * @returns {import('../core/nodes.js').Node}
 */
export function threeLayer({ renderer, scene, camera, update, ...props }) {
  if (typeof renderer?.render !== 'function' || !renderer.domElement) throw new TypeError('threeLayer: renderer must be a three.js WebGLRenderer')
  if (!scene?.isObject3D || !(/** @type {any} */ (camera))?.isCamera) throw new TypeError('threeLayer: give the three.js scene and camera to render')
  const aspect = props.w / props.h
  const perspective = /** @type {import('three').PerspectiveCamera} */ (camera)
  if (perspective.isPerspectiveCamera && perspective.aspect !== aspect) {
    perspective.aspect = aspect
    perspective.updateProjectionMatrix()
  }
  renderer.render(scene, camera)
  return canvasLayer({
    ...props,
    render(t, width, height) {
      const canvas = renderer.domElement
      try {
        update?.(t)
        if (canvas.width !== width || canvas.height !== height) {
          renderer.setPixelRatio(1)
          renderer.setSize(width, height, false)
        }
        renderer.render(scene, camera)
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Math.random()')) {
          throw new Error(`threeLayer: three.js made something new while drawing, and it names new things with Math.random(). Make meshes, materials and textures before the layer, not in update.\n${error.message}`)
        }
        throw error
      }
      return canvas
    },
  })
}

/**
 * A motlab scene as a three.js texture. Call at(t) before rendering three.js to show that moment.
 * @param {Three} THREE The three module.
 * @param {Scene} scene
 * @param {{ scale?: number, renderer?: RendererFactory }} [options] renderer defaults to canvas2d.
 * @returns {Promise<{ texture: CanvasTexture, prepare: (t: number) => Promise<void>, at: (t: number) => void, dispose: () => void }>}
 */
export async function threeTexture(THREE, scene, options) {
  if (typeof THREE?.CanvasTexture !== 'function') throw new TypeError('threeTexture: pass the three module, as in import * as THREE from \'three\'')
  const picture = await sceneCanvas(scene, options)
  const texture = new THREE.CanvasTexture(/** @type {any} */ (picture.canvas))
  texture.colorSpace = THREE.SRGBColorSpace
  return {
    texture,
    prepare: picture.prepare,
    at(t) {
      picture.at(t)
      texture.needsUpdate = true
    },
    dispose() {
      texture.dispose()
      picture.dispose()
    },
  }
}
