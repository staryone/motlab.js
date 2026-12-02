// Helpers shared by the renderers that output pixels.
import { mixWord, finish, rand } from '../core/rand.js'

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {HTMLCanvasElement | OffscreenCanvas} Surface */

/**
 * An OffscreenCanvas where there is one, else a detached canvas element.
 * @param {number} width @param {number} height
 * @returns {Surface}
 */
export function makeSurface(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  return Object.assign(document.createElement('canvas'), { width, height })
}

/** @param {Surface} surface @returns {Promise<Blob>} */
export function pngOf(surface) {
  if ('convertToBlob' in surface) return surface.convertToBlob({ type: 'image/png' })
  return new Promise((resolve, reject) =>
    surface.toBlob(blob => (blob ? resolve(blob) : reject(new Error('the canvas gave no PNG'))), 'image/png'),
  )
}

/** A hash of RGBA pixels. @param {Uint8Array | Uint8ClampedArray} pixels */
export function pixelHash(pixels) {
  const words = new Int32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >> 2)
  let a = 0x243f6a88
  for (let i = 0; i < words.length; i++) a = mixWord(a, words[i])
  return finish(a)
}

/**
 * Draws every frame in order, then in a shuffled order twice each, and lists the times whose pixels changed.
 * @param {Scene} scene
 * @param {(t: number) => Promise<number>} shot Draws the frame at t and returns its pixelHash.
 * @param {{ fps?: number, seed?: string | number }} [options]
 */
export async function comparePixels(scene, shot, { fps = 30, seed = 'verify' } = {}) {
  const frames = scene.frameCount(fps)
  /** @type {number[]} */
  const first = []
  for (let f = 0; f < frames; f++) first.push(await shot(scene.frameTime(f, fps)))
  const order = Array.from({ length: frames }, (_, i) => i)
  for (let i = frames - 1; i > 0; i--) {
    const j = Math.floor(rand(seed, 'shuffle', i) * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  /** @type {Set<number>} */
  const mismatched = new Set()
  for (const f of order) for (let pass = 0; pass < 2; pass++) if ((await shot(scene.frameTime(f, fps))) !== first[f]) mismatched.add(f)
  return {
    ok: mismatched.size === 0,
    frames,
    mismatches: [...mismatched].sort((x, y) => x - y).map(f => scene.frameTime(f, fps)),
  }
}
