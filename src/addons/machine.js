// State machines driven by input and time. Transitions are found by stepping at a fixed rate once and written to a
// log, so drawing any frame is a search in the log, in any order. Blend trees mix animation clips by params.
import { at, clamp } from '../core/math.js'
import { guarded } from '../core/guard.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * A clip: animation Values by channel name, as layers() and rig({ animation }) take.
 * @typedef {Record<string, number | readonly number[] | ((t: number) => any)>} Clip
 */

/** A clip whose channels are all functions of t, as blend() and blendTree() return. @typedef {Record<string, (t: number) => any>} Channels */

/**
 * @typedef {object} StateSpec
 * @property {Record<string, string>} [on] Input field to the state it leads to: a truthy input[field] moves there.
 * @property {ReadonlyArray<readonly [(input: any, info: { t: number, time: number, tick: number }) => boolean, string]>} [when]
 *   Conditions checked each tick, in order; time is seconds in this state.
 * @property {number} [after] Seconds in this state before moving to `to`.
 * @property {string} [to]
 * @property {number} [fade] Crossfade seconds into this state, overriding the machine's.
 */

/**
 * @typedef {object} MachineState
 * @property {string} state
 * @property {number} since When it was entered, in scene time.
 * @property {string | null} from The state before, while fading from it.
 * @property {number} fromSince When that one was entered.
 * @property {number} k 0..1 progress of the crossfade into `state`; 1 when there is none.
 */

/**
 * A state machine. Each tick it checks the current state's `on` inputs, then its `when` conditions, then `after`;
 * the first that holds moves it, at most once a tick.
 * @param {{ initial: string, states: Record<string, StateSpec>, input?: (tick: number, t: number) => any, hz?: number,
 *   start?: number, fade?: number }} spec hz defaults to 60; fade (seconds, default 0) crossfades clips in blend().
 */
export function machine({ initial, states, input, hz = 60, start = 0, fade = 0 }) {
  if (states === null || typeof states !== 'object' || !(initial in states)) {
    throw new TypeError(`machine: initial must name one of the states (${Object.keys(states ?? {}).join(', ')})`)
  }
  for (const [name, spec] of Object.entries(states)) {
    const targets = [...Object.values(spec.on ?? {}), ...(spec.when ?? []).map(w => w[1]), ...(spec.after !== undefined ? [spec.to] : [])]
    for (const target of targets) {
      if (typeof target !== 'string' || !(target in states)) throw new RangeError(`machine: state "${name}" leads to unknown state "${target}"`)
    }
    if (spec.after !== undefined && !(spec.after >= 0)) throw new RangeError(`machine: state "${name}" needs after of 0 or more seconds`)
  }
  if (!(hz > 0)) throw new RangeError(`machine: hz must be above 0, got ${hz}`)
  const dt = 1 / hz

  /** @type {{ at: number, from: string, to: string }[]} */
  const log = []
  let tick = 0
  let current = initial
  let since = start

  /** Steps until the log is complete up to scene time t. @param {number} t */
  const extend = t => {
    const until = Math.floor((t - start) * hz + 1e-9)
    if (tick > until) return
    guarded(() => {
      while (tick <= until) {
        const time = start + tick * dt
        const spec = states[current]
        const value = input ? input(tick, time) : undefined
        /** @type {string | undefined} */
        let next
        for (const [field, target] of Object.entries(spec.on ?? {})) {
          if (value?.[field]) {
            next = target
            break
          }
        }
        if (next === undefined) {
          for (const [test, target] of spec.when ?? []) {
            if (test(value, { t: time, time: time - since, tick })) {
              next = target
              break
            }
          }
        }
        if (next === undefined && spec.after !== undefined && time - since >= spec.after - 1e-9) next = spec.to
        if (next !== undefined) {
          log.push({ at: time, from: current, to: next })
          current = next
          since = time
        }
        tick++
      }
    })
  }

  /** The last log index at or before t, or -1. @param {number} t */
  const find = t => {
    let lo = 0
    let hi = log.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (log[mid].at <= t + 1e-9) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }

  /** @param {number} t @returns {MachineState} */
  const stateAt = t => {
    extend(t)
    const i = find(t)
    if (i < 0) return { state: initial, since: start, from: null, fromSince: start, k: 1 }
    const entry = log[i]
    const length = states[entry.to].fade ?? fade
    const k = length > 0 ? clamp((t - entry.at) / length) : 1
    const fromSince = i > 0 ? log[i - 1].at : start
    return { state: entry.to, since: entry.at, from: k < 1 ? entry.from : null, fromSince, k }
  }

  return Object.freeze({
    /** The state at t, with the crossfade from the one before. */
    at: stateAt,
    /** @param {number} t */
    state: (/** @type {number} */ t) => stateAt(t).state,
    /** Every transition up to scene time t, for timelines and debugging. @param {number} t */
    log: (/** @type {number} */ t) => {
      extend(t)
      return log.slice(0, find(t) + 1)
    },
    /**
     * One clip from a clip per state: each plays from the moment its state is entered, and the machine's fade mixes
     * the outgoing one into the incoming.
     * @param {Record<string, Clip>} clips By state name; a state without a clip contributes nothing.
     * @returns {Channels}
     */
    blend(clips) {
      const channels = new Set(Object.values(clips).flatMap(c => Object.keys(c)))
      /** @type {Channels} */
      const out = {}
      for (const name of channels) {
        out[name] = (/** @type {number} */ t) => {
          const s = stateAt(t)
          const now = clips[s.state]?.[name]
          const value = now === undefined ? undefined : at(now, t - s.since)
          if (s.from === null) return value
          const before = clips[s.from]?.[name]
          const old = before === undefined ? undefined : at(before, t - s.fromSince)
          if (old === undefined) return value
          if (value === undefined) return old
          return mix(old, value, s.k)
        }
      }
      return out
    },
  })
}

/**
 * Mixes numbers, or arrays element by element.
 * @param {any} a @param {any} b @param {number} k
 * @returns {any}
 */
function mix(a, b, k) {
  if (typeof a === 'number') return a + (b - a) * k
  if (Array.isArray(a)) return a.map((v, i) => mix(v, b[i], k))
  return k < 0.5 ? a : b
}

/**
 * A blend tree: clips placed at key values of one or two params (walk at speed 1, run at speed 3), mixed linearly by
 * where the params are now. With two params every combination of key values needs a clip.
 * @param {Value<number> | ReadonlyArray<Value<number>>} inputs
 * @param {ReadonlyArray<[number | readonly number[], Clip]>} keys [key value or values, clip] pairs.
 * @returns {Channels}
 */
export function blendTree(inputs, keys) {
  const axes = Array.isArray(inputs) ? inputs : [inputs]
  const d = axes.length
  if (d < 1 || d > 2) throw new RangeError('blendTree: give one or two inputs')
  const entries = keys.map(([coords, clip], i) => {
    const c = typeof coords === 'number' ? [coords] : [...coords]
    if (c.length !== d) throw new TypeError(`blendTree: key ${i} needs ${d} key value${d === 1 ? '' : 's'}`)
    return { c, clip }
  })
  const axisValues = Array.from({ length: d }, (_, k) => [...new Set(entries.map(e => e.c[k]))].sort((p, q) => p - q))
  const size = axisValues.reduce((n, v) => n * v.length, 1)
  /** @param {number[]} c */
  const slot = c => (d === 1 ? axisValues[0].indexOf(c[0]) : axisValues[0].indexOf(c[0]) * axisValues[1].length + axisValues[1].indexOf(c[1]))
  /** @type {Clip[]} */
  const grid = new Array(size)
  for (const { c, clip } of entries) {
    const k = slot(c)
    if (grid[k] !== undefined) throw new RangeError(`blendTree: key ${c.join(', ')} is given twice`)
    grid[k] = clip
  }
  if (entries.length !== size) throw new RangeError('blendTree: give a clip for every combination of key values')

  /** The clips in play at t and their weights. @param {number} t */
  const weights = t => {
    /** @type {[number, number][][]} */
    const perAxis = axes.map((axis, k) => {
      const values = axisValues[k]
      const x = at(axis, t)
      const last = values.length - 1
      if (last === 0 || x <= values[0]) return [[0, 1]]
      if (x >= values[last]) return [[last, 1]]
      let i = 0
      while (values[i + 1] <= x) i++
      const f = (x - values[i]) / (values[i + 1] - values[i])
      return [[i, 1 - f], [i + 1, f]]
    })
    /** @type {[number, number][]} */
    const out = []
    if (d === 1) for (const [i, w] of perAxis[0]) out.push([i, w])
    else for (const [i, wi] of perAxis[0]) for (const [j, wj] of perAxis[1]) out.push([i * axisValues[1].length + j, wi * wj])
    return out.filter(([, w]) => w > 0)
  }

  const channels = new Set(entries.flatMap(e => Object.keys(e.clip)))
  /** @type {Channels} */
  const out = {}
  for (const name of channels) {
    out[name] = (/** @type {number} */ t) => {
      let value
      let total = 0
      for (const [i, w] of weights(t)) {
        const source = grid[i][name]
        if (source === undefined) continue
        const v = at(source, t)
        total += w
        value = value === undefined ? v : mix(value, v, w / total)
      }
      return value
    }
  }
  return out
}
