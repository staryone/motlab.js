// Image effects for a group's `effects` prop. Each parameter may be a Value, so an effect can be animated. The
// satsuei preset is the finishing pass of anime photography: soft diffusion, a coloured light gradient, a vignette.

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
