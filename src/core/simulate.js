// Simulations are where history matters (physics, collisions, input). They step at a fixed rate from a known start and
// answer any time by stepping from the nearest snapshot, so frames still come out the same in any order.
import { hash } from './hash.js'
import { guarded } from './guard.js'
import { VERSION } from './version.js'

/**
 * @template S, I
 * @typedef {object} SimulationSpec
 * @property {S | (() => S)} init The state at tick 0, as plain data: numbers, strings, booleans, arrays, typed arrays
 *   and plain objects.
 * @property {(state: S, input: I, dt: number, tick: number) => S | void} step Advances one tick of dt seconds. It may
 *   change state in place and return nothing, or return a new state.
 * @property {((a: S, b: S, k: number) => S) | false} [lerp] Mixes two ticks for times between them. The default mixes
 *   every number and keeps other values from a; false shows each tick until the next.
 * @property {(tick: number, t: number) => I} [input] What the simulation reads at each tick, such as an inputTrack().
 * @property {number} [hz] Ticks per second, default 120.
 * @property {number} [start] Scene time of tick 0, default 0. Before it the initial state shows.
 * @property {number} [snapshotEvery] Ticks between snapshots, default hz / 2.
 * @property {Readonly<Record<string, unknown>>} [params] Anything the steps read from outside their arguments, so a
 *   change to it gives a new bake key.
 */

/**
 * @template S
 * @typedef {object} Baked
 * @property {string} key
 * @property {S[]} states Every tick from 0, in order.
 */

/**
 * @template S
 * @typedef {object} Simulation
 * @property {number} hz
 * @property {number} start
 * @property {(t: number) => S} at The state at scene time t, mixed between ticks. Treat it as read-only.
 * @property {(tick: number) => S} tick A copy of the state at one tick.
 * @property {(t: number) => number} tickAt The last tick at or before t.
 * @property {(extra?: unknown) => string} key A hash of everything that decides the result: engine version, rate,
 *   the source of init, step, lerp and input, params, and anything passed in.
 * @property {(until: number) => Baked<S>} bake Every tick up to scene time `until`.
 * @property {(baked: Baked<S>) => void} load Uses baked ticks instead of stepping.
 */

/**
 * A deep copy of plain data.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function clone(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') throw new TypeError('simulate: state must be plain data, not functions')
    return value
  }
  if (ArrayBuffer.isView(value)) return /** @type {any} */ (value).slice()
  if (Array.isArray(value)) return /** @type {T} */ (value.map(clone))
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new TypeError('simulate: state must be plain data: objects, arrays and typed arrays')
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of Object.keys(value)) out[key] = clone(/** @type {any} */ (value)[key])
  return /** @type {T} */ (out)
}

/**
 * Mixes every number in two states of the same shape; anything else comes from a.
 * @param {any} a @param {any} b @param {number} k
 * @returns {any}
 */
export function mixState(a, b, k) {
  if (typeof a === 'number') return typeof b === 'number' ? a + (b - a) * k : a
  if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object') return a
  if (ArrayBuffer.isView(a)) {
    const out = /** @type {any} */ (a).slice()
    if (!ArrayBuffer.isView(b) || /** @type {any} */ (b).length !== out.length) return out
    for (let i = 0; i < out.length; i++) out[i] += (/** @type {any} */ (b)[i] - out[i]) * k
    return out
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return clone(a)
    return a.map((v, i) => mixState(v, b[i], k))
  }
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of Object.keys(a)) out[key] = Object.hasOwn(b, key) ? mixState(a[key], b[key], k) : clone(a[key])
  return out
}

// Frame times such as 10 / 30 land a hair below a tick; this nudges them onto it.
const TICK_EPSILON = 1e-9
const RECENT = 8

/**
 * Runs a simulation as a function of time.
 * @template S, I
 * @param {SimulationSpec<S, I>} spec
 * @returns {Simulation<S>}
 */
export function simulate(spec) {
  const { init, step, lerp, input, hz = 120, start = 0, params = {} } = spec
  if (typeof step !== 'function') throw new TypeError('simulate: step must be a function (state, input, dt, tick) => state')
  if (!(hz > 0) || hz === Infinity) throw new RangeError(`simulate: hz must be a positive number, got ${hz}`)
  const every = spec.snapshotEvery ?? Math.max(1, Math.round(hz / 2))
  if (!(Number.isInteger(every) && every > 0)) throw new RangeError('simulate: snapshotEvery must be a whole number of ticks above 0')
  const dt = 1 / hz
  const mix = lerp === undefined ? mixState : lerp

  /** @type {Map<number, S>} */
  const snapshots = new Map()
  let highest = 0
  /** @type {S[] | null} */
  let baked = null
  /** @type {{ tick: number, state: S } | null} */
  let cursor = null

  const first = () => {
    if (!snapshots.has(0)) snapshots.set(0, clone(typeof init === 'function' ? /** @type {() => S} */ (init)() : init))
    return /** @type {S} */ (snapshots.get(0))
  }

  /**
   * The working state at tick n, stepped from the cursor or the nearest snapshot. Callers copy it before handing it out.
   * @param {number} n
   * @returns {S}
   */
  const stateAt = n => {
    if (baked && n < baked.length) return baked[n]
    first()
    let base = Math.min(Math.floor(n / every) * every, highest)
    let seed = /** @type {S} */ (snapshots.get(base))
    if (baked && baked.length - 1 > base && baked.length - 1 <= n) {
      base = baked.length - 1
      seed = baked[base]
    }
    if (!cursor || cursor.tick > n || cursor.tick < base) cursor = { tick: base, state: clone(seed) }
    while (cursor.tick < n) {
      const tick = cursor.tick
      const next = step(cursor.state, /** @type {I} */ (input ? input(tick, start + tick * dt) : undefined), dt, tick)
      if (next !== undefined) cursor.state = next
      cursor.tick = tick + 1
      if (cursor.tick % every === 0 && !snapshots.has(cursor.tick)) {
        snapshots.set(cursor.tick, clone(cursor.state))
        highest = Math.max(highest, cursor.tick)
      }
    }
    return cursor.state
  }

  // Copies of the last few ticks asked for, so readers that alternate between neighbouring ticks (a frame and the
  // tick after it, or two simulations reading each other) never send the cursor back to a snapshot.
  /** @type {Map<number, S>} */
  const recent = new Map()
  /** @param {number} n @returns {S} */
  const exact = n => {
    let hit = recent.get(n)
    if (hit === undefined) {
      hit = clone(stateAt(n))
      recent.set(n, hit)
      if (recent.size > RECENT) recent.delete(/** @type {number} */ (recent.keys().next().value))
    }
    return hit
  }

  /** @param {number} t */
  const tickAt = t => (t <= start ? 0 : Math.floor((t - start) * hz + TICK_EPSILON))

  let lastT = NaN
  /** @type {S} */
  let last
  /** @param {number} t */
  const at = t => {
    if (!Number.isFinite(t)) throw new TypeError(`simulate: t must be a finite number of seconds, got ${t}`)
    if (t === lastT) return last
    const result = guarded(() => {
      const n = tickAt(t)
      const k = t <= start ? 0 : (t - start) * hz - n
      const a = exact(n)
      if (mix === false || k < TICK_EPSILON) return a
      return mix(a, exact(n + 1), k)
    })
    lastT = t
    last = result
    return result
  }

  /** @param {unknown} [extra] */
  const key = extra => hash([
    VERSION, hz, start, every,
    typeof init === 'function' ? init.toString() : init,
    step.toString(),
    typeof lerp === 'function' ? lerp.toString() : lerp ?? null,
    input ? (/** @type {any} */ (input).entries ?? input.toString()) : null,
    params,
    extra ?? null,
  ])

  return Object.freeze({
    hz,
    start,
    at,
    tick: (/** @type {number} */ n) => guarded(() => clone(stateAt(Math.max(0, Math.floor(n))))),
    tickAt,
    key,
    /** @param {number} until */
    bake(until) {
      const count = tickAt(until) + 2
      return guarded(() => ({ key: key(), states: Array.from({ length: count }, (_, n) => clone(stateAt(n))) }))
    },
    /** @param {Baked<S>} data */
    load(data) {
      if (!data || !Array.isArray(data.states) || data.states.length === 0) throw new TypeError('simulate: load needs what bake() returned')
      baked = data.states
      recent.clear()
      lastT = NaN
    },
  })
}

/**
 * Where prepare() keeps bakes: anything with async get and set by key, such as IndexedDB or files on disk.
 * @typedef {{ get: (key: string) => Promise<any>, set: (key: string, value: any) => Promise<void> }} Store
 */

/** A store that lives as long as the page or process. @returns {Store} */
export function memoryStore() {
  /** @type {Map<string, any>} */
  const map = new Map()
  return {
    get: async key => map.get(key),
    set: async (key, value) => {
      map.set(key, value)
    },
  }
}

/** Shared in-process fallback when prepare() is called without an explicit store. */
const defaultStore = memoryStore()

/**
 * Bakes a simulation once and reuses the bake while nothing that decides the result has changed, so random seeks cost
 * a lookup and parallel renderers can share one bake.
 * @template S
 * @param {Simulation<S>} sim
 * @param {{ until: number, store?: Store, extra?: unknown }} options until is the last scene time needed; extra joins
 *   the key, for inputs the simulation's own params do not cover.
 * @returns {Promise<{ key: string, cached: boolean }>}
 */
export async function prepare(sim, { until, store = defaultStore, extra }) {
  const key = sim.key(extra)
  const hit = await store.get(key)
  if (hit && hit.key === key) {
    sim.load(hit)
    return { key, cached: true }
  }
  const baked = { ...sim.bake(until), key }
  await store.set(key, baked)
  sim.load(baked)
  return { key, cached: false }
}

/**
 * Input recorded or written per tick: each entry holds until the next, so [[0, { left: false }], [120, { left: true }]]
 * presses left from tick 120 on. Before the first entry, `initial` applies.
 * @template I
 * @param {ReadonlyArray<readonly [number, I]>} entries [tick, input] pairs in tick order.
 * @param {{ initial?: I }} [options]
 * @returns {((tick: number) => I | undefined) & { entries: ReadonlyArray<readonly [number, I]> }}
 */
export function inputTrack(entries, { initial } = {}) {
  if (!Array.isArray(entries)) throw new TypeError('inputTrack: give a list of [tick, input] pairs')
  entries.forEach(([tick], i) => {
    if (!Number.isInteger(tick)) throw new TypeError(`inputTrack: entry ${i} needs a whole tick number`)
    if (i > 0 && tick <= entries[i - 1][0]) throw new RangeError(`inputTrack: entry ${i} must come after tick ${entries[i - 1][0]}`)
  })
  const frozen = Object.freeze(entries.map(e => /** @type {readonly [number, I]} */ (Object.freeze([e[0], e[1]]))))
  /** @param {number} tick */
  const read = tick => {
    let lo = 0
    let hi = frozen.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (frozen[mid][0] <= tick) lo = mid + 1
      else hi = mid
    }
    return lo === 0 ? initial : frozen[lo - 1][1]
  }
  return Object.assign(read, { entries: frozen })
}
