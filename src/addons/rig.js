// Skeletal rigs as pure functions of time: bones, params and drivers that read each other by declared names, and
// constraints (IK, FABRIK, aim, limit, pendulum) solved in dependency order. Cycles are refused when the rig is built.
import { at } from '../core/math.js'
import { track } from '../core/track.js'
import { shape } from '../core/nodes.js'
import { path as newPath } from '../core/path.js'
import { simulate } from '../core/simulate.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/scene.js').Matrix} Matrix */

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * A value computed from other rig values by name. Inputs are param names, or a bone's world position and angle
 * ('arm.x', 'arm.y', 'arm.angle' in degrees) or its final local rotation ('arm.rotation'). map gets the inputs in
 * order, then t; a track works as a map, which makes a set driven key.
 * @typedef {{ kind: 'driver', from: readonly string[], map: (...args: any[]) => any }} Driver
 */

/** A rig input: a constant, a function of t, or a driver. @typedef {any} Input */

/**
 * @typedef {object} BoneSpec
 * @property {string} [parent]
 * @property {Input} [x] Position in the parent bone's space, in px.
 * @property {Input} [y]
 * @property {Input} [rotation] Degrees, clockwise; the bone points along its own +x.
 * @property {Input} [scale] A number or [sx, sy].
 * @property {number} [length] px from the origin to the tip along +x, for IK end points and skinning.
 */

/** @typedef {{ bone: string, point?: readonly [number, number] }} BoneTarget */

/**
 * @typedef {{ kind: 'ik', bones: readonly string[], target: Input | BoneTarget, bend: Input, mix: Input }
 *   | { kind: 'fabrik', bones: readonly string[], target: Input | BoneTarget, iterations: number, tolerance: number, mix: Input }
 *   | { kind: 'aim', bones: readonly string[], target: Input | BoneTarget, offset: Input, mix: Input }
 *   | { kind: 'limit', bones: readonly string[], min: Input, max: Input }
 *   | { kind: 'pendulum', bones: readonly string[], gravity: readonly [number, number], stiffness: number, damping: number,
 *   hz: number, start: number, mix: Input }} Constraint
 */

/**
 * @typedef {object} Animation What layers() returns: values by channel name, such as 'arm.rotation' or a param name.
 * @property {(channel: string) => boolean} has
 * @property {(channel: string, base: any, t: number) => any} value
 */

const DEG = 180 / Math.PI
const RAD = Math.PI / 180
const BONE_PROPS = ['parent', 'x', 'y', 'rotation', 'scale', 'length']
const BONE_FIELDS = ['x', 'y', 'angle', 'rotation']
const DEFAULTS = /** @type {Record<string, any>} */ ({ x: 0, y: 0, rotation: 0, scale: 1 })

/**
 * Names the rig values a value is computed from.
 * @param {string | readonly string[]} from One input name or several.
 * @param {(...args: any[]) => any} [map] Gets the inputs in order, then t; defaults to passing the single input on.
 * @returns {Driver}
 */
export function driver(from, map = x => x) {
  const names = typeof from === 'string' ? [from] : Array.isArray(from) ? [...from] : []
  if (names.length === 0 || !names.every(n => typeof n === 'string')) {
    throw new TypeError('driver: from must be an input name or a list of them, such as driver("head.angle", a => -a)')
  }
  if (typeof map !== 'function') throw new TypeError('driver: map must be a function of the inputs')
  return Object.freeze({ kind: 'driver', from: Object.freeze(names), map })
}

/** @param {unknown} value @returns {value is Driver} */
const isDriver = value => value !== null && typeof value === 'object' && /** @type {any} */ (value).kind === 'driver'

/**
 * A set driven key outside a rig: a track whose x axis is another Value instead of time.
 * @template V
 * @param {Value<number>} input
 * @param {import('../core/track.js').KeyInput<V>[]} keys [input value, output value] pairs, as in track().
 * @param {import('../core/track.js').TrackOptions<V>} [options]
 * @returns {(t: number) => V}
 */
export function driven(input, keys, options) {
  const curve = track(keys, options)
  return t => curve(at(input, t))
}

/**
 * Two-bone IK: turns `bones[0]` and its child `bones[1]` so the child's tip reaches the target.
 * @param {{ bones: [string, string], target: Input | BoneTarget, bend?: Input, mix?: Input }} options bend 1 (the
 *   default) turns the second bone clockwise from the first, as a positive rotation does; -1 the other way. mix blends
 *   from the pose before (0) to the solved one (1). A target { bone, point } follows a point in that bone's space.
 * @returns {Constraint}
 */
export function ik({ bones, target, bend = 1, mix = 1 }) {
  if (!Array.isArray(bones) || bones.length !== 2) throw new TypeError('ik: bones must name two bones, parent then child; use fabrik for longer chains')
  if (target === undefined) throw new TypeError('ik: give a target, [x, y] in rig space or { bone, point }')
  return Object.freeze({ kind: 'ik', bones: Object.freeze([bones[0], bones[1]]), target, bend, mix })
}

/**
 * FABRIK: bends a chain of any length so the last bone's tip reaches the target, starting from the current pose so
 * the chain keeps its natural bend. Each bone must be the child of the one before.
 * @param {{ bones: string[], target: Input | BoneTarget, iterations?: number, tolerance?: number, mix?: Input }} options
 *   iterations defaults to 20 and tolerance to 0.01 px.
 * @returns {Constraint}
 */
export function fabrik({ bones, target, iterations = 20, tolerance = 0.01, mix = 1 }) {
  if (!Array.isArray(bones) || bones.length < 1) throw new TypeError('fabrik: bones must name the chain, root first')
  if (target === undefined) throw new TypeError('fabrik: give a target, [x, y] in rig space or { bone, point }')
  if (!(Number.isInteger(iterations) && iterations > 0)) throw new RangeError(`fabrik: iterations must be a whole number above 0, got ${iterations}`)
  return Object.freeze({ kind: 'fabrik', bones: Object.freeze([...bones]), target, iterations, tolerance, mix })
}

/**
 * Turns a bone so its +x points at the target, plus `offset` degrees.
 * @param {{ bone: string, target: Input | BoneTarget, offset?: Input, mix?: Input }} options
 * @returns {Constraint}
 */
export function aim({ bone, target, offset = 0, mix = 1 }) {
  if (typeof bone !== 'string') throw new TypeError('aim: bone must name a bone')
  if (target === undefined) throw new TypeError('aim: give a target, [x, y] in rig space or { bone, point }')
  return Object.freeze({ kind: 'aim', bones: Object.freeze([bone]), target, offset, mix })
}

/**
 * Keeps a bone's local rotation between min and max degrees, after the constraints listed before it.
 * @param {{ bone: string, min?: Input, max?: Input }} options
 * @returns {Constraint}
 */
export function limit({ bone, min = -Infinity, max = Infinity }) {
  if (typeof bone !== 'string') throw new TypeError('limit: bone must name a bone')
  return Object.freeze({ kind: 'limit', bones: Object.freeze([bone]), min, max })
}

/**
 * Secondary motion: the bone's tip swings like a weight on a stick from its origin, pulled by gravity and by a spring
 * toward where the bone's own rotation would put it, so hair, ears and tails lag and overshoot as what they hang
 * from moves. The swing is simulated from `start`, so any time can be asked first.
 * @param {{ bone: string, gravity?: readonly [number, number], stiffness?: number, damping?: number, hz?: number,
 *   start?: number, mix?: Input }} options gravity defaults to [0, 980] px/s²; stiffness (default 150) is the
 *   spring's pull per px, so higher holds the pose more firmly; damping (default 6) is how fast swinging dies down
 *   relative to the pivot; hz (default 120) is the simulation rate.
 * @returns {Constraint}
 */
export function pendulum({ bone, gravity = [0, 980], stiffness = 150, damping = 6, hz = 120, start = 0, mix = 1 }) {
  if (typeof bone !== 'string') throw new TypeError('pendulum: bone must name a bone')
  if (!(stiffness >= 0 && damping >= 0)) throw new RangeError('pendulum: stiffness and damping must be 0 or more')
  return Object.freeze({ kind: 'pendulum', bones: Object.freeze([bone]), gravity, stiffness, damping, hz, start, mix })
}

/** @param {number} degrees Wrapped into (-180, 180]. */
const wrap = degrees => degrees - 360 * Math.ceil((degrees - 180) / 360)

/**
 * @typedef {object} State
 * @property {number} t
 * @property {Map<string, any>} params
 * @property {Float64Array} local x, y, rotation, sx, sy for each bone.
 * @property {Float64Array} world A Matrix for each bone, in setTransform order.
 */

/**
 * @typedef {object} Rig
 * @property {readonly string[]} bones
 * @property {(name: string) => { x: (t: number) => number, y: (t: number) => number, rotation: (t: number) => number,
 *   scale: (t: number) => [number, number], skew: (t: number) => number }} bone A bone's world transform as node props,
 *   for a group placed directly in rig space: group({ ...r.bone('arm') }, [armShape]).
 * @property {(name: string) => { x: (t: number) => number, y: (t: number) => number, rotation: (t: number) => number,
 *   scale: (t: number) => [number, number] }} local A bone's final local transform, for groups nested like the bones.
 * @property {(name: string, point?: readonly [number, number]) => (t: number) => [number, number]} point A point in a
 *   bone's space, in rig space.
 * @property {(name: string) => (t: number) => [number, number]} tip The point `length` along the bone.
 * @property {(name: string) => (t: number) => number} angle A bone's world angle in degrees.
 * @property {(name: string) => (t: number) => Matrix} matrix A bone's world matrix.
 * @property {(name: string) => (t: number) => any} param
 * @property {(name: string) => number} length
 */

/**
 * A rig: bones in a tree, params, and constraints, all evaluated once per time and shared by every node that reads
 * them. Bone props and params take constants, functions of t, or drivers that name other rig values. The order of
 * evaluation comes from those names, and a value that depends on itself is refused here, before any frame.
 * @param {{ bones: Record<string, BoneSpec>, params?: Record<string, Input>, constraints?: Constraint[],
 *   animation?: Animation }} spec animation, from layers(), supplies or layers over bone props (by 'bone.prop') and
 *   params (by name); a bone's own value is the base its layers start from.
 * @returns {Rig}
 */
export function rig({ bones, params = {}, constraints = [], animation }) {
  if (bones === null || typeof bones !== 'object') throw new TypeError('rig: bones must be an object of name to bone')
  const names = Object.keys(bones)
  if (names.length === 0) throw new RangeError('rig: give at least one bone')
  const index = new Map(names.map((name, i) => [name, i]))
  const count = names.length
  /** @param {string} name @param {string} where */
  const boneIndex = (name, where) => {
    const i = index.get(name)
    if (i === undefined) throw new RangeError(`${where}: no bone "${name}". The rig has ${names.join(', ')}`)
    return i
  }
  const parent = new Int32Array(count).fill(-1)
  const lengths = new Float64Array(count)
  names.forEach((name, i) => {
    const spec = bones[name]
    if (name.includes('.')) throw new RangeError(`rig: bone "${name}" may not contain a dot, which separates inputs such as "${name.split('.')[0]}.angle"`)
    for (const key of Object.keys(spec)) {
      if (!BONE_PROPS.includes(key)) throw new TypeError(`rig: bone "${name}" has an unknown prop "${key}". Bones take ${BONE_PROPS.join(', ')}`)
    }
    if (spec.parent !== undefined) parent[i] = boneIndex(spec.parent, `rig: bone "${name}"`)
    const length = spec.length ?? 0
    if (!(length >= 0)) throw new RangeError(`rig: bone "${name}" needs a length of 0 or more`)
    lengths[i] = length
  })
  for (const name of Object.keys(params)) {
    if (name.includes('.')) throw new RangeError(`rig: param "${name}" may not contain a dot`)
  }

  // Graph nodes: P param, L a bone's local props, C a constraint, W a bone's world transform.
  /** @type {{ label: string, deps: number[], run: (st: State) => void }[]} */
  const graph = []
  /** @type {Map<string, number>} */
  const ids = new Map()
  /** @param {string} key @param {string} label */
  const node = (key, label) => {
    ids.set(key, graph.length)
    graph.push({ label, deps: [], run: () => {} })
  }
  for (const name of Object.keys(params)) node(`P:${name}`, `param "${name}"`)
  for (const name of names) node(`L:${name}`, `bone "${name}" props`)
  constraints.forEach((c, i) => node(`C:${i}`, `constraint ${i} (${c.kind} on ${c.bones.join(', ')})`))
  for (const name of names) node(`W:${name}`, `bone "${name}"`)
  const id = (/** @type {string} */ key) => /** @type {number} */ (ids.get(key))

  /**
   * The graph node that produces an input name, and a reader for it.
   * @param {string} name @param {string} where
   * @returns {{ dep: number, read: (st: State) => any }}
   */
  const channel = (name, where) => {
    if (Object.hasOwn(params, name)) return { dep: id(`P:${name}`), read: st => st.params.get(name) }
    const dot = name.lastIndexOf('.')
    const i = dot > 0 ? index.get(name.slice(0, dot)) : undefined
    const field = name.slice(dot + 1)
    if (i === undefined || !BONE_FIELDS.includes(field)) {
      throw new RangeError(
        `${where}: unknown input "${name}". Inputs are params (${Object.keys(params).join(', ') || 'none'}) or ` +
          `bone.x, bone.y, bone.angle and bone.rotation for bones ${names.join(', ')}`,
      )
    }
    const w = 6 * i
    /** @type {Record<string, (st: State) => number>} */
    const readers = {
      x: st => st.world[w + 4],
      y: st => st.world[w + 5],
      angle: st => Math.atan2(st.world[w + 1], st.world[w]) * DEG,
      rotation: st => st.local[5 * i + 2],
    }
    return { dep: id(`W:${names[i]}`), read: readers[field] }
  }

  /**
   * Compiles an input into a reader, adding the graph nodes it reads to deps.
   * @param {Input} input @param {number[]} deps @param {string} where
   * @returns {(st: State) => any}
   */
  const compile = (input, deps, where) => {
    if (isDriver(input)) {
      const sources = input.from.map(name => channel(name, where))
      for (const s of sources) deps.push(s.dep)
      const { map } = input
      if (sources.length === 1) {
        const read = sources[0].read
        return st => map(read(st), st.t)
      }
      return st => map(...sources.map(s => s.read(st)), st.t)
    }
    if (typeof input === 'function') return st => input(st.t)
    return () => input
  }

  /**
   * A target as a reader of [x, y] in rig space.
   * @param {Input | BoneTarget} target @param {number[]} deps @param {string} where
   * @returns {(st: State) => readonly number[]}
   */
  const compileTarget = (target, deps, where) => {
    if (target !== null && typeof target === 'object' && 'bone' in target && typeof target.bone === 'string') {
      const i = boneIndex(target.bone, where)
      deps.push(id(`W:${target.bone}`))
      const [px, py] = target.point ?? [0, 0]
      return st => transformPoint(st.world, i, px, py)
    }
    return compile(target, deps, where)
  }

  /**
   * Layers animation over a base value when the animation has the channel.
   * @param {string} channelName @param {(st: State) => any} base
   */
  const animated = (channelName, base) =>
    animation && animation.has(channelName) ? (/** @type {State} */ st) => animation.value(channelName, base(st), st.t) : base

  for (const [name, input] of Object.entries(params)) {
    const n = graph[id(`P:${name}`)]
    const read = animated(name, compile(input, n.deps, `rig: param "${name}"`))
    n.run = st => st.params.set(name, read(st))
  }

  names.forEach((name, i) => {
    const spec = bones[name]
    const n = graph[id(`L:${name}`)]
    const [x, y, rotation, scale] = ['x', 'y', 'rotation', 'scale'].map(prop =>
      animated(`${name}.${prop}`, compile(spec[/** @type {'x'} */ (prop)] ?? DEFAULTS[prop], n.deps, `rig: bone "${name}" ${prop}`)),
    )
    const k = 5 * i
    n.run = st => {
      st.local[k] = x(st)
      st.local[k + 1] = y(st)
      st.local[k + 2] = rotation(st)
      const s = scale(st)
      st.local[k + 3] = typeof s === 'number' ? s : s[0]
      st.local[k + 4] = typeof s === 'number' ? s : s[1]
    }
  })

  /** @type {Map<number, number[]>} Bone index to the constraints that change it, in order. */
  const touching = new Map()
  constraints.forEach((c, ci) => {
    const where = `rig: constraint ${ci} (${c.kind})`
    const n = graph[id(`C:${ci}`)]
    const chain = c.bones.map(name => boneIndex(name, where))
    chain.forEach((b, k) => {
      if (k > 0 && parent[b] !== chain[k - 1]) throw new RangeError(`${where}: "${names[b]}" must be the child of "${names[chain[k - 1]]}"`)
    })
    if (parent[chain[0]] >= 0) n.deps.push(id(`W:${names[parent[chain[0]]]}`))
    for (const b of chain) {
      n.deps.push(id(`L:${names[b]}`))
      for (const earlier of touching.get(b) ?? []) n.deps.push(id(`C:${earlier}`))
      touching.set(b, [...(touching.get(b) ?? []), ci])
    }
    n.run = solver(c, chain, n.deps, where, id(`C:${ci}`))
  })

  names.forEach((name, i) => {
    const n = graph[id(`W:${name}`)]
    if (parent[i] >= 0) n.deps.push(id(`W:${names[parent[i]]}`))
    n.deps.push(id(`L:${name}`))
    for (const ci of touching.get(i) ?? []) n.deps.push(id(`C:${ci}`))
    n.run = st => computeWorld(st, i)
  })

  /** World of bone i from its parent's world and its own local values. @param {State} st @param {number} i */
  function computeWorld(st, i) {
    const k = 5 * i
    const w = 6 * i
    const r = st.local[k + 2] * RAD
    const cos = Math.cos(r)
    const sin = Math.sin(r)
    const sx = st.local[k + 3]
    const sy = st.local[k + 4]
    const a = cos * sx
    const b = sin * sx
    const c = -sin * sy
    const d = cos * sy
    const e = st.local[k]
    const f = st.local[k + 1]
    const p = parent[i]
    if (p < 0) {
      st.world.set([a, b, c, d, e, f], w)
      return
    }
    const q = 6 * p
    const W = st.world
    W[w] = W[q] * a + W[q + 2] * b
    W[w + 1] = W[q + 1] * a + W[q + 3] * b
    W[w + 2] = W[q] * c + W[q + 2] * d
    W[w + 3] = W[q + 1] * c + W[q + 3] * d
    W[w + 4] = W[q] * e + W[q + 2] * f + W[q + 4]
    W[w + 5] = W[q + 1] * e + W[q + 3] * f + W[q + 5]
  }

  /**
   * The local rotation that turns bone i so that the vector from its origin to `joint` (a point in its own space)
   * points along the world direction (dx, dy). Exact for any parent transform, including non-uniform scale.
   * @param {State} st @param {number} i @param {number} jx @param {number} jy @param {number} dx @param {number} dy
   */
  function rotationToward(st, i, jx, jy, dx, dy) {
    const p = parent[i]
    let vx = dx
    let vy = dy
    if (p >= 0) {
      const q = 6 * p
      const [a, b, c, d] = [st.world[q], st.world[q + 1], st.world[q + 2], st.world[q + 3]]
      const sign = a * d - b * c < 0 ? -1 : 1
      vx = sign * (d * dx - c * dy)
      vy = sign * (-b * dx + a * dy)
    }
    const k = 5 * i
    return (Math.atan2(vy, vx) - Math.atan2(st.local[k + 4] * jy, st.local[k + 3] * jx)) * DEG
  }

  /**
   * Maps between rig space and the space of bone i's parent, where a chain's bone lengths stay fixed however the
   * parent is scaled, so IK solved there lands exactly once mapped back.
   * @param {State} st @param {number} i
   */
  function parentSpace(st, i) {
    const p = parent[i]
    if (p < 0) return { toLocal: (/** @type {number} */ x, /** @type {number} */ y) => [x, y], toRig: (/** @type {number} */ x, /** @type {number} */ y) => [x, y] }
    const q = 6 * p
    const [a, b, c, d, e, f] = st.world.subarray(q, q + 6)
    const det = a * d - b * c
    if (det === 0) return null
    return {
      toLocal: (/** @type {number} */ x, /** @type {number} */ y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det],
      toRig: (/** @type {number} */ x, /** @type {number} */ y) => [a * x + c * y + e, b * x + d * y + f],
    }
  }

  /**
   * Builds the run function for one constraint.
   * @param {Constraint} c @param {number[]} chain @param {number[]} deps @param {string} where @param {number} self
   * @returns {(st: State) => void}
   */
  function solver(c, chain, deps, where, self) {
    if (c.kind === 'pendulum') return swing(c, chain[0], deps, where, self)
    if (c.kind === 'limit') {
      const [b] = chain
      const min = compile(c.min, deps, where)
      const max = compile(c.max, deps, where)
      return st => {
        const k = 5 * b + 2
        st.local[k] = Math.min(Math.max(st.local[k], min(st)), max(st))
      }
    }
    const target = compileTarget(c.target, deps, where)
    const mix = compile(c.mix, deps, where)
    /** Sets bone i's rotation part way from `from` to `to`, then refreshes its world. @param {State} st @param {number} i @param {number} from @param {number} to @param {number} m */
    const settle = (st, i, from, to, m) => {
      st.local[5 * i + 2] = from + m * wrap(to - from)
      computeWorld(st, i)
    }
    if (c.kind === 'aim') {
      const [b] = chain
      const offset = compile(c.offset, deps, where)
      return st => {
        const m = mix(st)
        if (m === 0) return
        computeWorld(st, b)
        const [tx, ty] = target(st)
        const w = 6 * b
        const dx = tx - st.world[w + 4]
        const dy = ty - st.world[w + 5]
        if (dx === 0 && dy === 0) return
        const from = st.local[5 * b + 2]
        settle(st, b, from, rotationToward(st, b, 1, 0, dx, dy) + offset(st), m)
      }
    }
    if (c.kind === 'ik') {
      const [a, b] = chain
      const bend = compile(c.bend, deps, where)
      return st => {
        const m = mix(st)
        if (m === 0) return
        computeWorld(st, a)
        computeWorld(st, b)
        const [tx, ty] = target(st)
        const space = parentSpace(st, a)
        if (!space) return
        // Lengths and the target in the root's parent space, where turning the bones cannot stretch them.
        const [ax, ay] = [st.local[5 * a], st.local[5 * a + 1]]
        const [bx, by] = space.toLocal(st.world[6 * b + 4], st.world[6 * b + 5])
        const [cx, cy] = space.toLocal(...transformPoint(st.world, b, lengths[b], 0))
        const [px, py] = space.toLocal(tx, ty)
        const l1 = Math.hypot(bx - ax, by - ay)
        const l2 = Math.hypot(cx - bx, cy - by)
        const d = Math.hypot(px - ax, py - ay)
        if (l1 === 0 || d === 0) return
        // Law of cosines for the angle at the root between the root-to-target line and the first bone.
        const reach = Math.min(Math.max(d, Math.abs(l1 - l2)), l1 + l2)
        const cosA = (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)
        const alpha = Math.acos(Math.min(1, Math.max(-1, cosA)))
        const toward = Math.atan2(py - ay, px - ax) - Math.sign(bend(st) || 1) * alpha
        const k = 5 * a
        const joint = Math.atan2(st.local[k + 4] * st.local[5 * b + 1], st.local[k + 3] * st.local[5 * b])
        const fromA = st.local[k + 2]
        const fromB = st.local[5 * b + 2]
        const solvedA = (toward - joint) * DEG
        settle(st, a, fromA, solvedA, 1)
        computeWorld(st, b)
        const ex = tx - st.world[6 * b + 4]
        const ey = ty - st.world[6 * b + 5]
        const toB = (ex === 0 && ey === 0) || l2 === 0 ? fromB : rotationToward(st, b, lengths[b] || 1, 0, ex, ey)
        if (m !== 1) settle(st, a, fromA, fromA + wrap(solvedA - fromA), m)
        settle(st, b, fromB, toB, m)
      }
    }
    const { iterations, tolerance } = /** @type {Constraint & { kind: 'fabrik' }} */ (c)
    const n = chain.length
    return st => {
      const m = mix(st)
      if (m === 0) return
      // Joint positions, each bone's origin then the last tip, in the root's parent space where lengths stay fixed.
      const space = parentSpace(st, chain[0])
      if (!space) return
      const px = new Float64Array(n + 1)
      const py = new Float64Array(n + 1)
      for (let k = 0; k < n; k++) {
        computeWorld(st, chain[k])
        ;[px[k], py[k]] = space.toLocal(st.world[6 * chain[k] + 4], st.world[6 * chain[k] + 5])
      }
      ;[px[n], py[n]] = space.toLocal(...transformPoint(st.world, chain[n - 1], lengths[chain[n - 1]], 0))
      const lens = new Float64Array(n)
      let total = 0
      for (let k = 0; k < n; k++) total += lens[k] = Math.hypot(px[k + 1] - px[k], py[k + 1] - py[k])
      const aimAt = target(st)
      const [tx, ty] = space.toLocal(aimAt[0], aimAt[1])
      const [rx, ry] = [px[0], py[0]]
      /** Places joint `to` at its length from joint `from`, toward where it is now. @param {number} from @param {number} to @param {number} len */
      const pull = (from, to, len) => {
        const dx = px[to] - px[from]
        const dy = py[to] - py[from]
        const dist = Math.hypot(dx, dy)
        if (dist === 0) return
        px[to] = px[from] + (dx / dist) * len
        py[to] = py[from] + (dy / dist) * len
      }
      if (Math.hypot(tx - rx, ty - ry) >= total) {
        const dist = Math.hypot(tx - rx, ty - ry) || 1
        let along = 0
        for (let k = 1; k <= n; k++) {
          along += lens[k - 1]
          px[k] = rx + ((tx - rx) / dist) * along
          py[k] = ry + ((ty - ry) / dist) * along
        }
      } else {
        for (let iter = 0; iter < iterations; iter++) {
          px[n] = tx
          py[n] = ty
          for (let k = n - 1; k >= 0; k--) pull(k + 1, k, lens[k])
          px[0] = rx
          py[0] = ry
          for (let k = 0; k < n; k++) pull(k, k + 1, lens[k])
          if (Math.hypot(px[n] - tx, py[n] - ty) <= tolerance) break
        }
      }
      for (let k = 0; k < n; k++) {
        const b = chain[k]
        computeWorld(st, b)
        const w = 6 * b
        const [qx, qy] = space.toRig(px[k + 1], py[k + 1])
        const dx = qx - st.world[w + 4]
        const dy = qy - st.world[w + 5]
        const from = st.local[5 * b + 2]
        if (lens[k] === 0 || (dx === 0 && dy === 0)) continue
        const [jx, jy] = k + 1 < n ? [st.local[5 * chain[k + 1]], st.local[5 * chain[k + 1] + 1]] : [lengths[b], 0]
        settle(st, b, from, rotationToward(st, b, jx, jy, dx, dy), m)
      }
    }
  }

  /**
   * The run function of a pendulum constraint on bone b.
   * @param {Constraint & { kind: 'pendulum' }} c @param {number} b @param {number[]} deps @param {string} where
   * @param {number} self This constraint's graph node.
   * @returns {(st: State) => void}
   */
  function swing(c, b, deps, where, self) {
    if (!(lengths[b] > 0)) throw new RangeError(`${where}: bone "${names[b]}" needs a length to swing`)
    const mix = compile(c.mix, deps, where)
    const [gx, gy] = c.gravity
    const length = lengths[b]
    /** @type {(() => void)[] | null} */
    let upstream = null
    /** @type {State} */
    const scratch = { t: NaN, params: new Map(), local: new Float64Array(5 * count), world: new Float64Array(6 * count) }
    // Where the pivot and the resting tip are at time t, from only what this constraint reads, in a state of its own.
    const probe = (/** @type {number} */ t) => {
      if (!upstream) {
        const seen = new Set()
        const stack = [...graph[self].deps]
        while (stack.length) {
          const i = /** @type {number} */ (stack.pop())
          if (seen.has(i)) continue
          seen.add(i)
          stack.push(...graph[i].deps)
        }
        upstream = order.filter(i => seen.has(i)).map(i => () => graph[i].run(scratch))
      }
      scratch.t = t
      scratch.params.clear()
      for (const run of upstream) run()
      computeWorld(scratch, b)
      const w = 6 * b
      return [scratch.world[w + 4], scratch.world[w + 5], ...transformPoint(scratch.world, b, length, 0)]
    }
    const sim = simulate({
      hz: c.hz,
      start: c.start,
      params: { bone: names[b], gravity: c.gravity, stiffness: c.stiffness, damping: c.damping },
      init: () => {
        const [, , rx, ry] = probe(c.start)
        return { x: rx, y: ry, vx: 0, vy: 0, rx, ry }
      },
      step: (s, _input, dt, tick) => {
        const [ox, oy, rx, ry] = probe(c.start + (tick + 1) * dt)
        const rvx = (rx - s.rx) / dt
        const rvy = (ry - s.ry) / dt
        const px = s.x
        const py = s.y
        s.vx += dt * (gx + c.stiffness * (rx - s.x) - c.damping * (s.vx - rvx))
        s.vy += dt * (gy + c.stiffness * (ry - s.y) - c.damping * (s.vy - rvy))
        let x = s.x + dt * s.vx
        let y = s.y + dt * s.vy
        // Keep the tip at the bone's length from the pivot, then take the velocity from the move.
        const dx = x - ox
        const dy = y - oy
        const d = Math.sqrt(dx * dx + dy * dy) || 1
        x = ox + (dx / d) * length
        y = oy + (dy / d) * length
        s.vx = (x - px) / dt
        s.vy = (y - py) / dt
        s.x = x
        s.y = y
        s.rx = rx
        s.ry = ry
      },
    })
    return st => {
      const m = mix(st)
      if (m === 0) return
      computeWorld(st, b)
      const tip = sim.at(st.t)
      const w = 6 * b
      const dx = tip.x - st.world[w + 4]
      const dy = tip.y - st.world[w + 5]
      if (dx === 0 && dy === 0) return
      const from = st.local[5 * b + 2]
      st.local[5 * b + 2] = from + m * wrap(rotationToward(st, b, length, 0, dx, dy) - from)
      computeWorld(st, b)
    }
  }

  const order = sortGraph(graph)
  const steps = order.map(i => graph[i].run)

  /** @type {State} */
  const state = { t: NaN, params: new Map(), local: new Float64Array(5 * count), world: new Float64Array(6 * count) }
  // One solve per time, shared by every node that reads the rig; a time counts as solved only once every step ran.
  let solved = NaN
  /** @param {number} t */
  const run = t => {
    if (t === solved) return state
    solved = NaN
    state.t = t
    state.params.clear()
    for (const step of steps) step(state)
    solved = t
    return state
  }

  /** @param {string} name */
  const world = name => 6 * boneIndex(name, 'rig')
  return Object.freeze({
    bones: Object.freeze([...names]),
    bone(name) {
      const w = world(name)
      return {
        x: (/** @type {number} */ t) => run(t).world[w + 4],
        y: (/** @type {number} */ t) => run(t).world[w + 5],
        rotation: (/** @type {number} */ t) => decompose(run(t).world, w).rotation,
        scale: (/** @type {number} */ t) => {
          const parts = decompose(run(t).world, w)
          return /** @type {[number, number]} */ ([parts.sx, parts.sy])
        },
        skew: (/** @type {number} */ t) => decompose(run(t).world, w).skew,
      }
    },
    local(name) {
      const k = 5 * boneIndex(name, 'rig')
      return {
        x: (/** @type {number} */ t) => run(t).local[k],
        y: (/** @type {number} */ t) => run(t).local[k + 1],
        rotation: (/** @type {number} */ t) => run(t).local[k + 2],
        scale: (/** @type {number} */ t) => /** @type {[number, number]} */ ([run(t).local[k + 3], run(t).local[k + 4]]),
      }
    },
    point(name, point = [0, 0]) {
      const i = boneIndex(name, 'rig')
      return t => transformPoint(run(t).world, i, point[0], point[1])
    },
    tip(name) {
      const i = boneIndex(name, 'rig')
      return t => transformPoint(run(t).world, i, lengths[i], 0)
    },
    angle(name) {
      const w = world(name)
      return t => {
        const W = run(t).world
        return Math.atan2(W[w + 1], W[w]) * DEG
      }
    },
    matrix(name) {
      const w = world(name)
      return t => /** @type {Matrix} */ (Array.from(run(t).world.subarray(w, w + 6)))
    },
    param(name) {
      if (!Object.hasOwn(params, name)) throw new RangeError(`rig: no param "${name}". It has ${Object.keys(params).join(', ') || 'none'}`)
      return t => run(t).params.get(name)
    },
    length: name => lengths[boneIndex(name, 'rig')],
  })
}

/**
 * Point (x, y) in bone i's space, in rig space.
 * @param {Float64Array} W @param {number} i @param {number} x @param {number} y
 * @returns {[number, number]}
 */
function transformPoint(W, i, x, y) {
  const w = 6 * i
  return [W[w] * x + W[w + 2] * y + W[w + 4], W[w + 1] * x + W[w + 3] * y + W[w + 5]]
}

/**
 * Splits a matrix into rotation, then skewX, then scale, the order node props apply them in, so any 2D transform,
 * shear included, comes back exactly.
 * @param {Float64Array} W @param {number} w
 */
function decompose(W, w) {
  const [a, b, c, d] = [W[w], W[w + 1], W[w + 2], W[w + 3]]
  const sx = Math.hypot(a, b)
  const angle = sx === 0 ? 0 : Math.atan2(b, a)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const along = cos * c + sin * d
  const sy = -sin * c + cos * d
  return { rotation: angle * DEG, sx, sy, skew: sy === 0 ? 0 : Math.atan(along / sy) * DEG }
}

/**
 * Orders graph nodes so each comes after what it reads. A cycle throws with the values that form it.
 * @param {{ label: string, deps: number[] }[]} graph
 */
function sortGraph(graph) {
  const mark = new Uint8Array(graph.length)
  /** @type {number[]} */
  const order = []
  /** @type {number[]} */
  const trail = []
  /** @param {number} i */
  const visit = i => {
    if (mark[i] === 2) return
    if (mark[i] === 1) {
      const loop = trail.slice(trail.indexOf(i)).concat(i).map(j => graph[j].label)
      throw new RangeError(`rig: these values depend on each other in a loop: ${loop.join(' reads ')}`)
    }
    mark[i] = 1
    trail.push(i)
    for (const dep of graph[i].deps) visit(dep)
    trail.pop()
    mark[i] = 2
    order.push(i)
  }
  for (let i = 0; i < graph.length; i++) visit(i)
  return order
}

/**
 * Animation layers over named channels, such as 'arm.rotation' for a rig bone or a param name. Each layer is a clip
 * of Values by channel. 'replace' mixes from what is below toward the clip by its weight; 'add' adds weight times the
 * clip, except channels ending in 'scale', which multiply by 1 + weight * (value - 1).
 * @param {ReadonlyArray<{ clip: Record<string, Value<number | number[]>>, mode?: 'replace' | 'add',
 *   weight?: Value<number>, mask?: readonly string[] }>} list Lowest layer first. mask limits a layer to channels it
 *   names, or to every channel of a bone it names ('arm' covers 'arm.rotation').
 * @returns {Animation & { channel: (name: string, base?: Value<any>) => (t: number) => any }}
 */
export function layers(list) {
  if (!Array.isArray(list)) throw new TypeError('layers: give a list of { clip, mode, weight, mask }')
  list.forEach((layer, i) => {
    if (layer?.clip === null || typeof layer?.clip !== 'object') throw new TypeError(`layers: layer ${i} needs a clip, an object of channel to Value`)
    if (layer.mode !== undefined && layer.mode !== 'replace' && layer.mode !== 'add') throw new RangeError(`layers: layer ${i} mode must be 'replace' or 'add'`)
  })
  const channels = new Set(list.flatMap(layer => Object.keys(layer.clip)))
  /** @param {readonly string[] | undefined} mask @param {string} name */
  const covered = (mask, name) => mask === undefined || mask.some(m => name === m || name.startsWith(`${m}.`))
  /** @param {string} name @param {any} base @param {number} t */
  const value = (name, base, t) => {
    let v = base
    const multiply = /scale$/i.test(name)
    for (const layer of list) {
      if (!Object.hasOwn(layer.clip, name) || !covered(layer.mask, name)) continue
      const w = at(layer.weight ?? 1, t)
      if (w === 0) continue
      const x = at(layer.clip[name], t)
      if ((layer.mode ?? 'replace') === 'replace') v = v === undefined ? x : blend(v, x, (p, q) => p + (q - p) * w)
      else if (multiply) v = blend(v ?? 1, x, (p, q) => p * (1 + w * (q - 1)))
      else v = blend(v ?? 0, x, (p, q) => p + w * q)
    }
    return v
  }
  return {
    has: name => channels.has(name),
    value,
    channel: (name, base) => t => value(name, base === undefined ? undefined : at(base, t), t),
  }
}

/**
 * Combines numbers, or arrays element by element; a number meets an array by applying to every element.
 * @param {number | number[]} p @param {number | number[]} q @param {(p: number, q: number) => number} op
 * @returns {number | number[]}
 */
function blend(p, q, op) {
  if (typeof p === 'number' && typeof q === 'number') return op(p, q)
  if (typeof p === 'number') return /** @type {number[]} */ (q).map(x => op(p, x))
  if (typeof q === 'number') return p.map(x => op(x, q))
  return p.map((x, j) => op(x, q[j]))
}

/**
 * Draws a rig's bones as lines from origin to tip with a dot at each origin, for checking a rig over its artwork.
 * @param {Rig} r
 * @param {{ color?: string, width?: number }} [style]
 * @returns {Node}
 */
export function bonesView(r, { color = '#ff3d7f', width = 2 } = {}) {
  const origins = r.bones.map(name => r.point(name))
  const tips = r.bones.map(name => r.tip(name))
  const lengths = r.bones.map(name => r.length(name))
  const dot = width * 2
  return shape({
    stroke: color,
    strokeWidth: width,
    lineCap: 'round',
    path: t => {
      const p = newPath()
      origins.forEach((origin, i) => {
        const [x, y] = origin(t)
        p.moveTo(x + dot, y).arc(x, y, dot, 0, Math.PI * 2)
        if (lengths[i] > 0) {
          const [tx, ty] = tips[i](t)
          p.moveTo(x, y).lineTo(tx, ty)
        }
      })
      return p
    },
  })
}
