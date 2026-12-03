// A virtual camera for 2D and 2.5D: cuts and blends between views, a spring-like follow, trauma shake, punches and
// multiplane depth read from each layer's z. Every value is a function of t, so any frame can be computed alone.
import { at, lerp } from '../core/math.js'
import { noise } from '../core/noise.js'
import { ease as easing } from '../core/ease.js'
import { group, isNode } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/nodes.js').CommonProps & import('../core/nodes.js').LayerProps} GroupProps */
/** @typedef {import('../core/ease.js').Ease} Ease */

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * Where the camera looks. x and y are the world point at the centre of the frame, zoom scales like a lens (no
 * parallax change), rotation rolls the frame in degrees, dolly moves the camera toward the scene in px (near layers
 * grow faster than far ones), and ox, oy shift the picture on screen, which shake uses.
 * @typedef {{ x: number, y: number, zoom: number, rotation: number, dolly: number, ox: number, oy: number }} View
 */

/** @typedef {{ x?: number, y?: number, rotation?: number }} Shake */

/** @type {View} */
const REST = Object.freeze({ x: 0, y: 0, zoom: 1, rotation: 0, dolly: 0, ox: 0, oy: 0 })

/** @param {Partial<View>} view @returns {View} */
const full = view => ({ ...REST, ...view })

/**
 * A view built from Values, so each part can be a track, a follow or a constant.
 * @param {{ x?: Value<number>, y?: Value<number>, position?: Value<readonly [number, number]>, zoom?: Value<number>,
 *   rotation?: Value<number>, dolly?: Value<number>, shake?: Value<Shake> }} [props] position, such as a follow(),
 *   replaces x and y. shake adds screen offsets in px and roll in degrees on top.
 * @returns {(t: number) => View}
 */
export function vcam({ x = 0, y = 0, position, zoom = 1, rotation = 0, dolly = 0, shake } = {}) {
  if (position !== undefined && (x !== 0 || y !== 0)) throw new TypeError('vcam: pass position or x and y, not both')
  return t => {
    const s = shake === undefined ? undefined : at(shake, t)
    const p = position === undefined ? undefined : at(position, t)
    return {
      x: p ? p[0] : at(x, t),
      y: p ? p[1] : at(y, t),
      zoom: at(zoom, t),
      rotation: at(rotation, t) + (s?.rotation ?? 0),
      dolly: at(dolly, t),
      ox: s?.x ?? 0,
      oy: s?.y ?? 0,
    }
  }
}

const DEG = Math.PI / 180

/**
 * Turns (x, y) by `degrees`, clockwise on screen.
 * @param {number} x @param {number} y @param {number} degrees
 * @returns {[number, number]}
 */
function turn(x, y, degrees) {
  if (degrees === 0) return [x, y]
  const c = Math.cos(degrees * DEG)
  const s = Math.sin(degrees * DEG)
  return [c * x - s * y, s * x + c * y]
}

/**
 * The long jump between two views on van Wijk and Nuij's path ("Smooth and efficient zooming and panning", 2003),
 * the one d3.interpolateZoom and Mapbox's flyTo use: the view pulls out while it travels and pushes in at the end, at
 * an even pace for the eye. Views are a centre and a width in world px, the frame's width over zoom.
 * @param {View} a @param {View} b @param {number} k @param {number} rho How far it pulls out; sqrt(2) is the usual.
 * @param {number} width The frame's width in px.
 * @returns {[number, number, number]} x, y and zoom.
 */
function flight(a, b, k, rho, width) {
  const w0 = width / a.zoom
  const w1 = width / b.zoom
  const dx = b.x - a.x
  const dy = b.y - a.y
  const d2 = dx * dx + dy * dy
  if (d2 < 1e-12) return [a.x, a.y, a.zoom * (b.zoom / a.zoom) ** k]
  const d1 = Math.sqrt(d2)
  const r2 = rho * rho
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d2) / (2 * w0 * r2 * d1)
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d2) / (2 * w1 * r2 * d1)
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
  const r = r0 + k * (r1 - r0)
  const u = (w0 / (r2 * d1)) * (Math.cosh(r0) * Math.tanh(r) - Math.sinh(r0))
  return [a.x + u * dx, a.y + u * dy, (a.zoom * Math.cosh(r)) / Math.cosh(r0)]
}

/**
 * Mixes two views. Zoom mixes on a log scale, so zooming 1 to 4 passes 2 halfway, as the eye expects, and the point
 * the closer view looks at travels to the middle of the frame along a straight line on screen, even while the frame
 * rolls, so a push in on a point off centre goes straight to it instead of swinging out first. `fly` takes the long
 * jump instead, pulling out on the way (see flight); `path: 'linear'` mixes x and y straight in the world.
 * @param {View} a @param {View} b @param {number} k
 * @param {{ path?: 'straight' | 'linear' | 'fly', rho?: number, width?: number }} [options] rho (default sqrt(2)) and
 *   width (default 1920, the frame's width in px) shape the fly path.
 * @returns {View}
 */
export function mixViews(a, b, k, { path = 'straight', rho = Math.SQRT2, width = 1920 } = {}) {
  if (!(a.zoom > 0 && b.zoom > 0)) throw new RangeError(`mixViews: zoom must be above 0, got ${a.zoom} and ${b.zoom}`)
  const rest = {
    rotation: lerp(a.rotation, b.rotation, k),
    dolly: lerp(a.dolly, b.dolly, k),
    ox: lerp(a.ox, b.ox, k),
    oy: lerp(a.oy, b.oy, k),
  }
  if (path === 'fly') {
    if (!(rho > 0) || !(width > 0)) throw new RangeError('mixViews: fly needs rho and width above 0')
    const [x, y, zoom] = flight(a, b, k, rho, width)
    return { x, y, zoom, ...rest }
  }
  const zoom = Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), k))
  if (path === 'linear') return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), zoom, ...rest }
  if (path !== 'straight') throw new RangeError(`mixViews: path must be 'straight', 'linear' or 'fly', got ${path}`)
  // P is the view that is closer in. Where its centre shows in the other view, Q, it slides to the middle in a line.
  const [p, q, left] = b.zoom >= a.zoom ? [b, a, 1 - k] : [a, b, k]
  const [sx, sy] = turn((p.x - q.x) * q.zoom, (p.y - q.y) * q.zoom, -q.rotation)
  const [dx, dy] = turn((sx * left) / zoom, (sy * left) / zoom, rest.rotation)
  return { x: p.x - dx, y: p.y - dy, zoom, ...rest }
}

/**
 * Cuts and blends between views, like a Cinemachine brain. Each shot takes over at `at`; with `blend` seconds it
 * eases from whatever was showing, both views moving meanwhile, and with none it cuts. A blend pushes in straight
 * (see mixViews), or with `fly` takes the long jump that pulls out on the way: true, or a number for how far (sqrt(2)
 * by default, 2 pulls out further).
 * @param {ReadonlyArray<{ at: number, view: Value<Partial<View>>, blend?: number, ease?: Ease, fly?: boolean | number,
 *   path?: 'straight' | 'linear' }>} list Times in seconds, in order. The first shot also shows before its time.
 * @param {{ width?: number }} [options] The frame's width in px (default 1920), which fly judges a jump's length by.
 * @returns {(t: number) => View}
 */
export function shots(list, { width = 1920 } = {}) {
  if (!Array.isArray(list) || list.length === 0) throw new TypeError('shots: give a list of { at, view } with at least one shot')
  list.forEach((shot, i) => {
    if (!Number.isFinite(shot.at)) throw new TypeError(`shots: shot ${i} needs a time "at" in seconds`)
    if (i > 0 && shot.at < list[i - 1].at) throw new RangeError(`shots: shot ${i} starts before shot ${i - 1}; list them in order`)
    if (!(shot.blend === undefined || shot.blend >= 0)) throw new RangeError(`shots: shot ${i} has a negative blend`)
    if (!(shot.fly === undefined || typeof shot.fly === 'boolean' || shot.fly > 0)) throw new RangeError(`shots: shot ${i} has fly ${shot.fly}; give true or a number above 0`)
  })
  /** @param {number} i @param {number} t @returns {View} */
  const viewAt = (i, t) => {
    const shot = list[i]
    const own = full(at(shot.view, t))
    const blend = shot.blend ?? 0
    if (i === 0 || blend === 0 || t >= shot.at + blend) return own
    const k = (shot.ease ?? easing.inOutCubic)((t - shot.at) / blend)
    const fly = shot.fly === true ? Math.SQRT2 : shot.fly || 0
    return mixViews(viewAt(i - 1, t), own, k, fly ? { path: 'fly', rho: fly, width } : { path: shot.path ?? 'straight' })
  }
  return t => {
    let i = 0
    while (i + 1 < list.length && list[i + 1].at <= t) i++
    return viewAt(i, t)
  }
}

// For a critically damped spring, w * t at which the step response stays within 0.001 of the target, as spring() does.
const SETTLE = 9.233413476451586
// w * t past which an input's weight in the output is below 1e-7, so history older than that is left out.
const MEMORY = 19.2
const GRID = 120

/**
 * Trails a target like a critically damped spring pulling the camera: smooth starts, no overshoot. The target is
 * read on a fixed 120 Hz grid and joined with straight lines, and the spring's exact response to that is computed
 * over the last moments that still matter, so the result is the same whatever frame is asked first.
 * @template {number | readonly number[]} T
 * @param {Value<T>} target A number or a list such as [x, y].
 * @param {{ duration?: number, lead?: number }} [options] duration is the seconds to catch up with a jump (default
 *   0.6); lead reads the target that many seconds ahead, so the camera moves before the subject.
 * @returns {(t: number) => T}
 */
export function follow(target, { duration = 0.6, lead = 0 } = {}) {
  if (!(duration > 0) || duration === Infinity) throw new RangeError(`follow: duration must be a positive number of seconds, got ${duration}`)
  const w = SETTLE / duration
  const h = 1 / GRID
  const decay = Math.exp(-w * h)
  const steps = Math.ceil(MEMORY / (w * h))
  let scalar = false
  // Cache target samples per grid tick so following a simulation never rewinds it on consecutive frames.
  /** @type {Map<number, readonly number[]>} */
  const samples = new Map()
  const maxSamples = Math.max(4096, steps * 4)
  /** @param {number} tick @returns {readonly number[]} */
  const read = tick => {
    let hit = samples.get(tick)
    if (hit !== undefined) return hit
    const v = at(target, tick * h + lead)
    scalar = typeof v === 'number'
    hit = typeof v === 'number' ? [v] : Array.from(v)
    if (samples.size >= maxSamples) samples.delete(/** @type {number} */ (samples.keys().next().value))
    samples.set(tick, hit)
    return hit
  }
  let lastT = NaN
  /** @type {T} */
  let last
  return t => {
    if (t === lastT) return last
    const k1 = Math.floor(t * GRID)
    let u0 = read(k1 - steps)
    const n = u0.length
    const y = Float64Array.from(u0)
    const v = new Float64Array(n)
    /**
     * Runs the spring over tau seconds while the input goes straight from u0 at slope s. With g = y - u + 2s/w the
     * motion is the free critically damped one, g(tau) = (g0 + (g0' + w g0) tau) e^(-w tau).
     * @param {readonly number[]} from @param {readonly number[]} to @param {number} tau @param {number} e e^(-w tau)
     */
    const advance = (from, to, tau, e) => {
      for (let j = 0; j < n; j++) {
        const s = (to[j] - from[j]) / h
        const g0 = y[j] - from[j] + (2 * s) / w
        const c = v[j] - s + w * g0
        const u = from[j] + s * tau
        y[j] = (g0 + c * tau) * e + u - (2 * s) / w
        v[j] = (c - w * (g0 + c * tau)) * e + s
      }
    }
    for (let k = k1 - steps; k < k1; k++) {
      const u1 = read(k + 1)
      advance(u0, u1, h, decay)
      u0 = u1
    }
    const tau = t - k1 * h
    if (tau > 0) advance(u0, read(k1 + 1), tau, Math.exp(-w * tau))
    lastT = t
    last = /** @type {T} */ (scalar ? y[0] : Array.from(y))
    return last
  }
}

/**
 * @typedef {{ at: number, amount: number }} Hit
 */

/**
 * @param {ReadonlyArray<Hit>} hits
 * @param {string} name
 */
function checkHits(hits, name) {
  if (!Array.isArray(hits)) throw new TypeError(`${name}: hits must be a list of { at, amount }`)
  hits.forEach((hit, i) => {
    if (!Number.isFinite(hit.at) || !Number.isFinite(hit.amount)) throw new TypeError(`${name}: hit ${i} needs numbers at and amount`)
    if (i > 0 && hit.at < hits[i - 1].at) throw new RangeError(`${name}: hit ${i} comes before hit ${i - 1}; list them in order`)
  })
}

/**
 * Trauma, as in Squirrel Eiserloh's camera talk: each hit adds to a level kept within 0..1 that drains at `decay`
 * per second. Shake grows with its square, so small hits barely register and big ones rattle.
 * @param {ReadonlyArray<Hit>} hits In time order.
 * @param {{ decay?: number }} [options] Level lost per second, default 1.
 * @returns {(t: number) => number}
 */
export function trauma(hits, { decay = 1 } = {}) {
  checkHits(hits, 'trauma')
  if (!(decay >= 0)) throw new RangeError(`trauma: decay must be 0 or more, got ${decay}`)
  return t => {
    let level = 0
    let last = -Infinity
    for (const hit of hits) {
      if (hit.at > t) break
      level = Math.min(1, Math.max(0, level - decay * (hit.at - last)) + hit.amount)
      last = hit.at
    }
    return Math.max(0, level - decay * (t - last))
  }
}

/**
 * Camera shake from smooth noise, scaled by trauma squared: px offsets on screen and roll in degrees, for vcam's
 * shake.
 * @param {{ trauma: Value<number>, x?: number, y?: number, rotation?: number, freq?: number, seed?: string | number }}
 *   options x and y are the largest offsets in px (default 24), rotation the largest roll (default 2), freq the shakes
 *   per second (default 12).
 * @returns {(t: number) => Required<Shake>}
 */
export function shake({ trauma: level, x = 24, y = 24, rotation = 2, freq = 12, seed = 0 }) {
  if (level === undefined) throw new TypeError('shake: give a trauma level, such as trauma(hits)')
  const channels = ['x', 'y', 'rotation'].map(name => ({ octaves: 2, seed: `${seed}:${name}` }))
  return t => {
    const k = at(level, t)
    const amount = k * k
    if (amount === 0) return { x: 0, y: 0, rotation: 0 }
    const u = t * freq
    return {
      x: x * amount * noise.fbm1(u, channels[0]),
      y: y * amount * noise.fbm1(u, channels[1]),
      rotation: rotation * amount * noise.fbm1(u, channels[2]),
    }
  }
}

/**
 * Kicks that jump to their amount and ring back to 0, such as a zoom punch on an impact: add it to a zoom or a
 * position. Overlapping kicks add up.
 * @param {ReadonlyArray<Hit>} hits In time order.
 * @param {{ duration?: number, freq?: number }} [options] Seconds each kick lasts (default 0.35) and its swings per
 *   second (default 3).
 * @returns {(t: number) => number}
 */
export function punch(hits, { duration = 0.35, freq = 3 } = {}) {
  checkHits(hits, 'punch')
  if (!(duration > 0)) throw new RangeError(`punch: duration must be above 0, got ${duration}`)
  return t => {
    let sum = 0
    for (const hit of hits) {
      if (hit.at > t) break
      const age = t - hit.at
      if (age >= duration) continue
      const left = 1 - age / duration
      sum += hit.amount * left * left * Math.cos(2 * Math.PI * freq * age)
    }
    return sum
  }
}

/**
 * Where a point of the world at depth z shows in the frame, for a label drawn at its own size beside something the
 * camera moves past or zooms in on. The same sums camera() places its planes with.
 * @param {Value<Partial<View>>} view
 * @param {Value<readonly [number, number]>} point In world px, as the children of camera() are drawn.
 * @param {{ size: readonly [number, number], focal?: number, z?: Value<number> }} options
 * @returns {(t: number) => [number, number]} Frame px.
 */
export function project(view, point, { size, focal = 1000, z = 0 }) {
  if (!Array.isArray(size) || !(size[0] > 0) || !(size[1] > 0)) throw new TypeError('project: size must be [width, height] of the frame')
  return t => {
    const v = full(at(view, t))
    const [x, y] = at(point, t)
    const k = (v.zoom * focal) / (focal - v.dolly - (at(z, t) ?? 0))
    const [rx, ry] = turn((x - v.x) * k, (y - v.y) * k, -v.rotation)
    return [size[0] / 2 + v.ox + rx, size[1] / 2 + v.oy + ry]
  }
}

/**
 * How fast the picture moves at t, in frame px per second: the fastest of the frame's corners, for a layer at depth
 * z. Motion blur with samples: 'auto' needs none of this; it is for code that adapts to camera speed by itself, such
 * as speed lines or a blur only on fast moves.
 * @param {Value<Partial<View>>} view
 * @param {{ size: readonly [number, number], focal?: number, z?: number }} options
 * @returns {(t: number) => number}
 */
export function cameraSpeed(view, { size, focal = 1000, z = 0 }) {
  if (!Array.isArray(size) || !(size[0] > 0) || !(size[1] > 0)) throw new TypeError('cameraSpeed: size must be [width, height] of the frame')
  const h = 1 / 480
  /**
   * The world point under frame px (fx, fy) at t.
   * @param {number} t @param {number} fx @param {number} fy
   * @returns {[number, number]}
   */
  const under = (t, fx, fy) => {
    const v = full(at(view, t))
    const k = (v.zoom * focal) / (focal - v.dolly - z)
    const [wx, wy] = turn(fx - size[0] / 2 - v.ox, fy - size[1] / 2 - v.oy, v.rotation)
    return [v.x + wx / k, v.y + wy / k]
  }
  const corners = [[0, 0], [size[0], 0], [0, size[1]], [size[0], size[1]]]
  return t => {
    let most = 0
    for (const [fx, fy] of corners) {
      const point = under(t, fx, fy)
      const [x0, y0] = project(view, point, { size, focal, z })(t - h)
      const [x1, y1] = project(view, point, { size, focal, z })(t + h)
      most = Math.max(most, Math.hypot(x1 - x0, y1 - y0) / (2 * h))
    }
    return most
  }
}

/**
 * A group at depth z whose children look the size they are drawn while the camera rests at zoom 1 and dolly 0, for
 * painting far layers at screen size. Draw them around (0, 0), the point the resting camera centres.
 * @param {number} z
 * @param {ReadonlyArray<Node>} children
 * @param {GroupProps & { focal?: number }} [props] focal must match the camera's (default 1000).
 * @returns {Node}
 */
export function plane(z, children, { focal = 1000, ...props } = {}) {
  if (!(z < focal)) throw new RangeError(`plane: z must be below focal (${focal}), or the plane sits behind the camera`)
  if (props.scale !== undefined || props.z !== undefined) throw new TypeError('plane: z and scale come from the depth; wrap the children to scale them')
  return group({ ...props, z, scale: (focal - z) / focal }, children)
}

/**
 * The camera itself: frames its children through a view. Each child's z is its depth in px toward the viewer, as on
 * a multiplane stand: z = -focal moves at half speed and looks half size, z = 0 is the main plane, and a positive z
 * passes in front faster. z still orders drawing. Children at or behind the camera are hidden.
 * @param {GroupProps & { view: Value<Partial<View>>, size: readonly [number, number], focal?: number }} props size is
 *   the frame in px, usually the scene's size; focal is the camera's distance to the z = 0 plane (default 1000).
 * @param {ReadonlyArray<Node>} children
 * @returns {Node}
 */
export function camera({ view, size, focal = 1000, ...props }, children) {
  if (view === undefined) throw new TypeError('camera: give a view, such as vcam({ x, y }) or shots([...])')
  if (!Array.isArray(size) || !(size[0] > 0) || !(size[1] > 0)) throw new TypeError('camera: size must be [width, height] of the frame')
  if (!(focal > 0)) throw new RangeError(`camera: focal must be above 0, got ${focal}`)
  if (!Array.isArray(children) || !children.every(isNode)) throw new TypeError('camera: children must be an array of nodes')
  const cx = size[0] / 2
  const cy = size[1] / 2
  let lastT = NaN
  /** @type {View} */
  let last = REST
  /** @param {number} t */
  const viewAt = t => {
    if (t !== lastT) {
      last = full(at(view, t))
      lastT = t
    }
    return last
  }
  /** @param {Node} child @param {number} t */
  const distance = (child, t) => focal - viewAt(t).dolly - (at(child.props.z, t) ?? 0)
  const planes = children.map(child => group({
    z: child.props.z,
    visible: t => distance(child, t) > 1e-6,
    x: t => cx + viewAt(t).ox,
    y: t => cy + viewAt(t).oy,
    rotation: t => -viewAt(t).rotation,
    scale: t => (viewAt(t).zoom * focal) / distance(child, t),
    anchor: t => [viewAt(t).x, viewAt(t).y],
  }, [child]))
  return group(props, planes)
}
