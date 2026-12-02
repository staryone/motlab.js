import { at } from '../core/math.js'
import { guarded, context } from '../core/guard.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * The parts of an HTML or SVG element that bind writes to.
 * @typedef {{ style: { setProperty(name: string, value: string): void }, setAttribute(name: string, value: string): void,
 *   textContent: string | null }} Target
 */

/**
 * @typedef {object} DomProps
 * @property {Value<number>} [x] Moves the element, in px, with a CSS transform.
 * @property {Value<number>} [y]
 * @property {Value<number>} [rotation] Degrees, clockwise.
 * @property {Value<number | [number, number]>} [scale]
 * @property {Value<number>} [skew] Degrees, as CSS skewX, between rotation and scale.
 * @property {Value<number>} [opacity]
 * @property {Value<string | number>} [text] Replaces the element's text.
 * @property {Record<string, Value<string | number>>} [style] CSS properties by their CSS name, such as 'background-color'
 *   or '--accent'.
 * @property {Record<string, Value<string | number>>} [attr] Attributes, such as an SVG circle's 'r'.
 */

/**
 * Ties Values to an element. The returned function applies them for time t and writes only what changed since the
 * last call. Values follow the same rules as in a scene: no Math.random or clock reads.
 * @param {Target} element
 * @param {DomProps} props
 * @returns {(t: number) => void}
 */
export function bind(element, props) {
  /** @type {Map<string, string>} */
  const last = new Map()
  /** @param {string} key @param {string} value @param {(value: string) => void} apply */
  const write = (key, value, apply) => {
    if (last.get(key) === value) return
    last.set(key, value)
    apply(value)
  }
  const moves = ['x', 'y', 'rotation', 'scale', 'skew'].some(name => props[/** @type {keyof DomProps} */ (name)] !== undefined)
  return t =>
    guarded(() => {
      context.node = 'bound element'
      context.t = t
      if (moves) {
        const x = at(props.x ?? 0, t)
        const y = at(props.y ?? 0, t)
        const rotation = at(props.rotation ?? 0, t)
        const scale = at(props.scale ?? 1, t)
        const skew = props.skew === undefined ? '' : ` skewX(${at(props.skew, t)}deg)`
        const [sx, sy] = typeof scale === 'number' ? [scale, scale] : scale
        write('transform', `translate(${x}px, ${y}px) rotate(${rotation}deg)${skew} scale(${sx}, ${sy})`, v => element.style.setProperty('transform', v))
      }
      if (props.opacity !== undefined) write('opacity', String(at(props.opacity, t)), v => element.style.setProperty('opacity', v))
      if (props.text !== undefined) write('text', String(at(props.text, t)), v => (element.textContent = v))
      for (const [name, value] of Object.entries(props.style ?? {})) {
        write(`style ${name}`, String(at(value, t)), v => element.style.setProperty(name, v))
      }
      for (const [name, value] of Object.entries(props.attr ?? {})) {
        write(`attr ${name}`, String(at(value, t)), v => element.setAttribute(name, v))
      }
    })
}
