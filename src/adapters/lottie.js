// Lottie animations inside a motlab scene, drawn by lottie-web's canvas renderer. Lottie keyframes are a function of
// the frame number, so every moment is a seek: t becomes a frame and goToAndStop draws it.
import { canvasLayer } from './canvas.js'

/** @typedef {import('lottie-web').LottiePlayer} LottiePlayer */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/nodes.js').Node} Node */
/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * The frame to show `seconds` into an animation of `total` frames at `fps`, counted from its first frame. Frames
 * between whole numbers tween, as lottie-web's subframes do.
 * @param {number} seconds @param {number} fps @param {number} total @param {boolean} loop
 */
export function frameAt(seconds, fps, total, loop) {
  const frame = Math.max(0, seconds) * fps
  if (loop) return frame % total
  return Math.min(frame, total - 1)
}

/**
 * lottie-web's canvas renderer caches the context state it last set, such as the fill colour, and skips setting it
 * again. Resizing a canvas resets that state, so the cache has to be cleared with it.
 * @param {import('lottie-web').AnimationItem} anim
 */
function forgetContextState(anim) {
  const data = /** @type {any} */ (anim).renderer?.contextData
  if (!data) return
  for (const key of Object.keys(data)) if (key.startsWith('applied')) data[key] = ''
  if ('currentOpacity' in data) data.currentOpacity = 1
}

/**
 * Loads a Lottie animation to place in scenes. Its nodes share one player, which seeks and draws for each node in
 * turn, so the same animation can show different moments at once.
 * @param {LottiePlayer | { default: LottiePlayer }} lottieWeb lottie-web, from 'lottie-web' or its canvas build: the
 *   default export, or the whole module.
 * @param {{ data: Record<string, any> }} options data is the Lottie JSON, parsed.
 * @returns {Promise<{ duration: number, frameRate: number, size: [number, number],
 *   node: (props?: CommonProps & { w?: number, h?: number, time?: Value<number>, loop?: boolean }) => Node,
 *   dispose: () => void }>}
 *   duration is in seconds. A node is w by h px (default: the animation's size) and plays from its local time, or
 *   from `time`; loop repeats it, otherwise the last frame holds.
 */
export async function lottie(lottieWeb, { data }) {
  const player = lottieWeb && 'loadAnimation' in lottieWeb ? lottieWeb : lottieWeb?.default
  if (typeof player?.loadAnimation !== 'function') throw new TypeError('lottie: pass lottie-web, as in import lottieWeb from \'lottie-web\'')
  if (!data || !(data.fr > 0) || !(data.op > data.ip) || !(data.w > 0 && data.h > 0)) throw new TypeError('lottie: data must be a parsed Lottie JSON with fr, ip, op, w and h')
  const fps = data.fr
  const total = data.op - data.ip
  /** @type {[number, number]} */
  const size = [data.w, data.h]
  // lottie-web expects a page, so a canvas element rather than an OffscreenCanvas.
  const canvas = document.createElement('canvas')
  canvas.width = data.w
  canvas.height = data.h
  const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))
  // The typings ask for a container element, which the canvas renderer does without when it gets a context.
  const config = /** @type {import('lottie-web').AnimationConfigWithData<'canvas'>} */ (/** @type {unknown} */ ({
    renderer: 'canvas', loop: false, autoplay: false, animationData: data,
    rendererSettings: { context, clearCanvas: true, preserveAspectRatio: 'xMidYMid meet', dpr: 1 },
  }))
  const anim = player.loadAnimation(config)
  // Fonts and images load in the background, and drawing is synchronous, so wait for them here.
  if (!anim.isLoaded) {
    await new Promise((done, reject) => {
      anim.addEventListener('DOMLoaded', () => done(undefined))
      anim.addEventListener('data_failed', () => reject(new Error('lottie: animation assets failed to load')))
    })
  }

  let disposed = false
  return {
    duration: total / fps,
    frameRate: fps,
    size,
    dispose() {
      if (disposed) return
      disposed = true
      anim.destroy?.()
    },
    node({ w = size[0], h = size[1], loop = false, ...props } = {}) {
      return canvasLayer({
        ...props,
        w,
        h,
        render(t, width, height) {
          if (canvas.width !== width || canvas.height !== height) {
            // Before resizing, since the resize ends by redrawing the last frame.
            forgetContextState(anim)
            anim.resize(width, height)
          }
          anim.goToAndStop(frameAt(t, fps, total, loop), true)
          return canvas
        },
      })
    },
  }
}
