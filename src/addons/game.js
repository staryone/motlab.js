// Games as simulations: fixed ticks, presses worked out between neighbouring ticks, and events for sounds. Played
// live, a game records its input; replayed, it is a pure function of time like any other scene.
import { simulate, clone } from '../core/simulate.js'
import { guarded } from '../core/guard.js'

/** @typedef {import('./input.js').Input} Input */

/**
 * What a step sees each tick.
 * @typedef {object} TickInput
 * @property {Input} held Actions down this tick.
 * @property {Record<string, boolean>} pressed Actions that went down this tick.
 * @property {Record<string, boolean>} released Actions that came up this tick.
 */

/**
 * @typedef {object} TickContext
 * @property {number} tick
 * @property {number} t Scene time at the start of the tick.
 * @property {number} dt
 * @property {(name: string, data?: unknown) => void} emit Records an event at this tick, such as a hit for a sound.
 */

/** @typedef {{ tick: number, t: number, name: string, data: unknown }} GameEvent */

/**
 * @template S
 * @param {{ init: S | (() => S), step: (state: S, input: TickInput, context: TickContext) => S | void,
 *   input?: (tick: number) => Input | undefined, hz?: number, start?: number, lerp?: ((a: S, b: S, k: number) => S) | false,
 *   snapshotEvery?: number, params?: Record<string, unknown> }} spec input is a recorder() while playing live or an
 *   input track when replaying; hz defaults to 60.
 */
export function game({ init, step, input = () => ({}), hz = 60, start = 0, lerp, snapshotEvery, params }) {
  if (typeof step !== 'function') throw new TypeError('game: step must be a function (state, input, context) => state')
  /** @type {Map<number, GameEvent[]>} */
  const log = new Map()
  /** @type {Set<number>} */
  const executed = new Set()
  const dt = 1 / hz
  const entries = /** @type {any} */ (input).entries
  const read = Object.assign((/** @type {number} */ tick) => (tick < 0 ? {} : input(tick) ?? {}), {
    entries: Array.isArray(entries) ? entries : undefined,
  })

  /** @param {S} state @param {Input | undefined} current @param {number} stepDt @param {number} tick */
  const runTick = (state, current, stepDt, tick) => {
    const now = current ?? {}
    const before = read(tick - 1)
    /** @type {Record<string, boolean>} */
    const pressed = {}
    /** @type {Record<string, boolean>} */
    const released = {}
    // Hand-written input may list an action as false, so only truthy values count as down.
    for (const name of Object.keys(now)) if (now[name] && !before[name]) pressed[name] = true
    for (const name of Object.keys(before)) if (before[name] && !now[name]) released[name] = true
    /** @type {GameEvent[]} */
    const events = []
    const t = start + tick * stepDt
    const result = step(state, { held: now, pressed, released }, {
      tick, t, dt: stepDt,
      emit: (name, data) => events.push({ tick, t: t + stepDt, name, data }),
    })
    executed.add(tick)
    if (events.length) log.set(tick, events)
    else log.delete(tick)
    return result
  }

  const sim = simulate({
    init,
    lerp,
    hz,
    start,
    snapshotEvery,
    params,
    // The real source goes to simulate, so a replay's bake key covers its recording.
    input: read,
    step: runTick,
  })

  return Object.freeze({
    sim,
    hz,
    /** @param {number} t */
    at: (/** @type {number} */ t) => sim.at(t),
    /**
     * Events emitted by ticks that end after `from` and up to `to`, in order, for a live player's sounds. Asking
     * steps the game that far first.
     * @param {number} from @param {number} to
     * @returns {GameEvent[]}
     */
    events(from, to) {
      sim.at(to)
      /** @type {GameEvent[]} */
      const out = []
      const first = Math.max(0, Math.floor((from - start) * hz) - 1)
      const last = Math.floor((to - start) * hz + 1e-9)
      for (let tick = first; tick <= last; tick++) {
        // When sim was loaded from a cached bake, replay just this tick to recover its events.
        if (!executed.has(tick)) guarded(() => runTick(clone(sim.tick(tick)), read(tick), dt, tick))
        for (const e of log.get(tick) ?? []) if (e.t > from && e.t <= to) out.push(e)
      }
      return out
    },
  })
}
