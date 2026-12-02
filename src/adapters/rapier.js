// Rapier as a motlab.js simulation. The world steps at a fixed rate, and Rapier's own snapshots let any time be asked
// for in any order. Use a -deterministic build of Rapier for the same result on every machine.
import { simulate } from '../core/simulate.js'
import { hash } from '../core/hash.js'
import { dmath } from '../core/dmath.js'
import { withClock } from '../core/guard.js'
import { bodyViews } from '../addons/physics.js'

/** @typedef {typeof import('@dimforge/rapier2d-deterministic-compat')} Rapier */
/** @typedef {import('@dimforge/rapier2d-deterministic-compat').World} World */
/** @typedef {import('@dimforge/rapier2d-deterministic-compat').RigidBody} RigidBody */

/**
 * The followed bodies at one tick, in the order build() named them. Positions are px, angles radians.
 * @typedef {object} RapierState
 * @property {Float64Array} x
 * @property {Float64Array} y
 * @property {Float64Array} c Cosine of each body's angle.
 * @property {Float64Array} s Sine of each body's angle.
 * @property {Float64Array} vx px per second.
 * @property {Float64Array} vy
 * @property {Float64Array} w Angular velocity in radians per second.
 * @property {Uint8Array | null} world Rapier's snapshot of the whole world, on the ticks simulate() keeps.
 */

/**
 * What before() gets ahead of each step.
 * @template I
 * @typedef {object} RapierStep
 * @property {World} world
 * @property {Readonly<Record<string, RigidBody>>} bodies The followed bodies, by name.
 * @property {Rapier} RAPIER
 * @property {number} tick
 * @property {number} t Scene time of the tick.
 * @property {I} input What spec.input gave for this tick.
 */

/**
 * A Rapier world as a simulation: query it at any time, in any order. Build it in px; `lengthUnit` (default 100) tells
 * Rapier how many px make a metre, which scales its tolerances.
 * @template [I=undefined]
 * @param {Rapier} RAPIER The Rapier module after `await RAPIER.init()`.
 * @param {{ build: (world: World, RAPIER: Rapier) => Record<string, RigidBody>, before?: (step: RapierStep<I>) => void,
 *   input?: (tick: number, t: number) => I, gravity?: readonly [number, number], lengthUnit?: number, hz?: number,
 *   start?: number, snapshotEvery?: number, params?: Readonly<Record<string, unknown>> }} spec
 *   build adds bodies and colliders, and returns the bodies to follow by name. before runs ahead of every step, to set
 *   kinematic targets or apply forces; it must act the same whenever a tick is stepped again. gravity defaults to
 *   [0, 980] px/s² and hz to 120; params, like the source of build and before, goes into the bake key.
 */
export function rapier(RAPIER, { build, before, input, gravity = [0, 980], lengthUnit = 100, hz = 120, start = 0, snapshotEvery, params = {} }) {
  if (typeof RAPIER?.World?.restoreSnapshot !== 'function') throw new TypeError('rapier: pass the Rapier module, after await RAPIER.init()')
  if (typeof build !== 'function') throw new TypeError('rapier: build(world, RAPIER) must add the bodies and return the ones to follow, by name')
  const every = snapshotEvery ?? Math.max(1, Math.round(hz / 2))

  let live = new RAPIER.World({ x: gravity[0], y: gravity[1] })
  let freed = false
  live.timestep = 1 / hz
  live.lengthUnit = lengthUnit
  const made = build(live, RAPIER)
  if (!made || typeof made !== 'object') throw new TypeError('rapier: build must return the bodies to follow, such as { ball, box }')
  const names = Object.keys(made)
  if (names.length === 0) throw new TypeError('rapier: build must return at least one body to follow')
  const handles = names.map(name => {
    const handle = made[name]?.handle
    if (typeof handle !== 'number') throw new TypeError(`rapier: "${name}" from build is not a rigid body`)
    return handle
  })
  const n = names.length
  /** @type {Readonly<Record<string, RigidBody>>} */
  let followed = Object.freeze({ ...made })
  // The tick the live world is at. A step for any other tick starts from the snapshot in its state.
  let liveTick = 0

  /** @param {World} world @param {RapierState} st */
  const read = (world, st) => {
    handles.forEach((handle, i) => {
      const body = world.getRigidBody(handle)
      const p = body.translation()
      const v = body.linvel()
      const angle = body.rotation()
      st.x[i] = p.x
      st.y[i] = p.y
      st.c[i] = dmath.cos(angle)
      st.s[i] = dmath.sin(angle)
      st.vx[i] = v.x
      st.vy[i] = v.y
      st.w[i] = body.angvel()
    })
  }

  /** @type {RapierState} */
  const first = { x: new Float64Array(n), y: new Float64Array(n), c: new Float64Array(n), s: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n), w: new Float64Array(n), world: null }
  read(live, first)
  first.world = live.takeSnapshot()

  /** @param {RapierState} st @param {I} tickInput @param {number} dt @param {number} tick */
  const step = (st, tickInput, dt, tick) => {
    if (freed) throw new Error('rapier: this world has been disposed')
    if (tick !== liveTick) {
      if (!st.world) throw new Error(`rapier: no snapshot to step tick ${tick} from`)
      live.free()
      live = RAPIER.World.restoreSnapshot(st.world)
      followed = Object.freeze(Object.fromEntries(names.map((name, i) => [name, live.getRigidBody(handles[i])])))
    }
    before?.({ world: live, bodies: followed, RAPIER, tick, t: start + tick * dt, input: tickInput })
    // Rapier times its own stages with performance.now(); the readings never reach the result.
    withClock(() => live.step())
    liveTick = tick + 1
    read(live, st)
    st.world = liveTick % every === 0 ? live.takeSnapshot() : null
  }

  /** @param {RapierState} a @param {RapierState} b @param {number} k @returns {RapierState} */
  const lerp = (a, b, k) => {
    const out = { ...a, x: a.x.slice(), y: a.y.slice(), c: a.c.slice(), s: a.s.slice(), world: null }
    for (let i = 0; i < n; i++) {
      out.x[i] += (b.x[i] - a.x[i]) * k
      out.y[i] += (b.y[i] - a.y[i]) * k
      const c = a.c[i] + (b.c[i] - a.c[i]) * k
      const s = a.s[i] + (b.s[i] - a.s[i]) * k
      const len = Math.sqrt(c * c + s * s) || 1
      out.c[i] = c / len
      out.s[i] = s / len
    }
    return out
  }

  const sim = simulate({
    init: () => first, step, lerp, input, hz, start, snapshotEvery: every,
    params: { ...params, build: build.toString(), before: before?.toString() ?? null, gravity, lengthUnit, rapier: RAPIER.version() },
  })

  /** @param {string | number} ref */
  const index = ref => {
    const i = typeof ref === 'number' ? ref : names.indexOf(ref)
    if (!(i >= 0 && i < n)) throw new RangeError(`rapier: no followed body "${ref}". Bodies are ${names.join(', ')}`)
    return i
  }

  const dispose = () => {
    if (freed) return
    freed = true
    live.free()
  }

  return Object.freeze({
    sim,
    /** The followed bodies' names, in state order. */
    names: Object.freeze(names),
    /** @param {number} t */
    at: t => sim.at(t),
    index,
    ...bodyViews(sim, index),
    /** Frees the underlying Rapier WASM world. */
    dispose,
    free: dispose,
    /** A hash of the followed bodies at a tick, for checking that two machines agree. @param {number} tick */
    hash: tick => {
      const { world, ...bodies } = sim.tick(tick)
      return hash(bodies)
    },
  })
}
