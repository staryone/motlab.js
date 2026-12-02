import { checkProps, isNode } from './nodes.js'

/** @typedef {import('./nodes.js').Node} Node */
/** @typedef {import('./nodes.js').CommonProps} CommonProps */

/**
 * Where an item starts: seconds, '<' (start of the previous item), '>' (its end), '<0.3', '>-0.2', '+=0.4' (after the
 * timeline's current end), '-=0.2', a label name, or 'label+=0.2'.
 * @typedef {number | string} Position
 */

/**
 * @typedef {object} ItemOptions
 * @property {Position} [at] Defaults to the timeline's current end.
 * @property {number} [dur] Seconds in this timeline. Defaults to the child's own duration, if it has one.
 * @property {number} [speed] 2 plays the child twice as fast; defaults to 1.
 * @property {'before' | 'after' | 'both'} [hold] Keeps drawing the first or last frame outside the item's span.
 */

/**
 * @typedef {object} TimelineItem
 * @property {Node} node
 * @property {number} at
 * @property {number} dur
 * @property {number} speed
 * @property {'before' | 'after' | 'both' | undefined} hold
 */

const RELATIVE = /^([<>])\s*([+-]?\s*\d*\.?\d+)?$/
const FROM_END = /^([+-])=\s*(\d*\.?\d+)$/
const LABEL = /^([A-Za-z0-9_-]+)\s*(?:([+-])=\s*(\d*\.?\d+))?$/
const HOLDS = [undefined, 'before', 'after', 'both']

// Positions snap to a nanosecond, so a sum such as 0.3 + 1 + 1 + 0.4 lands on 2.7 instead of a hair below or above it,
// where an item meant to start on a frame would start one frame late.
/** @param {number} seconds */
export const snap = seconds => Math.round(seconds * 1e9) / 1e9

/** Timelines inside a scene; the scene has read their layout, so they may not change any more. */
const sealed = new WeakSet()

/** @param {Timeline} timeline */
export const sealTimeline = timeline => sealed.add(timeline)

/**
 * Delay in seconds for item i of n, for staggered starts.
 * @param {number} i
 * @param {{ each?: number, from?: 'start' | 'end' | 'center' | number, n?: number }} [options]
 *   each is the gap between neighbours. from 'end' and 'center' need n; a number starts the wave at that index.
 */
export function stagger(i, { each = 0, from = 'start', n } = {}) {
  if (from === 'start') return i * each
  if (typeof from === 'number') return Math.abs(i - from) * each
  if (n === undefined) throw new TypeError(`stagger: from '${from}' needs n, the number of items`)
  if (from === 'end') return (n - 1 - i) * each
  if (from === 'center') return Math.abs(i - (n - 1) / 2) * each
  throw new RangeError(`stagger: from must be 'start', 'end', 'center' or an index, got ${from}`)
}

/**
 * Places nodes in time. Each child sees its own local time, (t - at) * speed, so an animation written from 0 can be
 * put anywhere. Outside [at, at + dur) a child is not drawn unless `hold` says otherwise.
 */
export class Timeline {
  kind = 'timeline'
  /** @type {Readonly<Record<string, any>>} */
  props
  /** @type {ReadonlyArray<TimelineItem>} */
  items = Object.freeze([])
  /** @type {ReadonlyArray<{ name: string, at: number }>} */
  labels = Object.freeze([])
  #end = 0
  /** @type {{ start: number, end: number } | null} */
  #previous = null

  /** @param {CommonProps} props */
  constructor(props) {
    this.props = checkProps('timeline', props)
  }

  /** The end of the last item, in seconds. */
  get duration() {
    return this.#end
  }

  #checkOpen() {
    if (sealed.has(this)) throw new Error('timeline: it is already in a scene, so it can no longer change')
  }

  /** @param {Position | undefined} position */
  #resolve(position) {
    return snap(this.#read(position))
  }

  /** @param {Position | undefined} position */
  #read(position) {
    if (position === undefined) return this.#end
    if (typeof position === 'number') {
      if (!Number.isFinite(position)) throw new RangeError(`timeline: position must be finite, got ${position}`)
      return position
    }
    const p = String(position).trim()
    let m
    if ((m = RELATIVE.exec(p))) {
      const previous = this.#previous ?? { start: 0, end: 0 }
      return (m[1] === '<' ? previous.start : previous.end) + (m[2] ? Number(m[2].replace(/\s/g, '')) : 0)
    }
    if ((m = FROM_END.exec(p))) return this.#end + (m[1] === '+' ? 1 : -1) * Number(m[2])
    if ((m = LABEL.exec(p))) {
      const name = m[1]
      const label = this.labels.find(l => l.name === name)
      if (!label) {
        const known = this.labels.length ? ` Labels so far: ${this.labels.map(l => l.name).join(', ')}` : ''
        throw new RangeError(`timeline: no label "${name}".${known}`)
      }
      return label.at + (m[2] ? (m[2] === '+' ? 1 : -1) * Number(m[3]) : 0)
    }
    throw new RangeError(
      `timeline: cannot read position "${position}". Use seconds, '<', '>', '<0.3', '+=0.5', a label or 'label+=0.2'`,
    )
  }

  /**
   * @param {Node} node
   * @param {number} start
   * @param {ItemOptions} options
   */
  #place(node, start, { dur, speed = 1, hold }) {
    if (!isNode(node)) throw new TypeError('timeline: only nodes can be added')
    if (!(speed > 0) || speed === Infinity) throw new RangeError(`timeline: speed must be above 0, got ${speed}`)
    if (!HOLDS.includes(hold)) throw new RangeError(`timeline: hold must be 'before', 'after' or 'both', got ${hold}`)
    let length = dur
    if (length === undefined) {
      const own = /** @type {{ duration?: unknown }} */ (node).duration
      if (typeof own !== 'number') {
        throw new TypeError(`timeline: give dur for this ${node.kind}, because it has no duration of its own`)
      }
      length = own / speed
    }
    if (!(length >= 0) || length === Infinity) throw new RangeError(`timeline: dur must be 0 or more seconds, got ${length}`)
    const item = Object.freeze({ node, at: snap(start), dur: snap(length), speed, hold })
    this.items = Object.freeze([...this.items, item])
    this.#end = Math.max(this.#end, snap(item.at + item.dur))
    return item
  }

  /**
   * @param {Node} node
   * @param {ItemOptions} [options]
   */
  add(node, options = {}) {
    this.#checkOpen()
    const item = this.#place(node, this.#resolve(options.at), options)
    this.#previous = { start: item.at, end: item.at + item.dur }
    return this
  }

  /**
   * Adds several nodes with staggered starts. Afterwards '<' and '>' refer to the whole group.
   * @param {ReadonlyArray<Node>} nodes
   * @param {ItemOptions & { stagger?: number, from?: 'start' | 'end' | 'center' | number }} [options]
   *   stagger is the gap in seconds between neighbours.
   */
  each(nodes, options = {}) {
    this.#checkOpen()
    const base = this.#resolve(options.at)
    const n = nodes.length
    let end = base
    nodes.forEach((node, i) => {
      const item = this.#place(node, base + stagger(i, { each: options.stagger ?? 0, from: options.from ?? 'start', n }), options)
      end = Math.max(end, item.at + item.dur)
    })
    this.#previous = { start: base, end }
    return this
  }

  /**
   * @param {string} name
   * @param {Position} [position] Defaults to the timeline's current end.
   */
  label(name, position) {
    this.#checkOpen()
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new TypeError(`timeline: label "${name}" may only use letters, digits, - and _`)
    }
    if (this.labels.some(l => l.name === name)) throw new RangeError(`timeline: label "${name}" already exists`)
    this.labels = Object.freeze([...this.labels, Object.freeze({ name, at: this.#resolve(position) })])
    return this
  }
}

/** @param {CommonProps} [props] */
export const timeline = (props = {}) => new Timeline(props)
