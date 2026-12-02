// 2D rigid bodies with XPBD (Müller and others, 2020): substeps that move, push apart by position, then fix velocities.
// A step uses only + - * / and sqrt, so its state hashes the same on every machine and engine.
import { simulate } from '../core/simulate.js'
import { STRIDE, instances } from '../core/nodes.js'
import { at } from '../core/math.js'
import { hash } from '../core/hash.js'
import { dmath } from '../core/dmath.js'
import { mixWord, finish, seedOf } from '../core/rand.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/** @typedef {{ kind: 'circle', r: number } | { kind: 'box', w: number, h: number }} Shape */

/**
 * @typedef {object} BodySpec
 * @property {string} [id]
 * @property {Shape} shape
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [angle] Degrees.
 * @property {number} [vx] px per second.
 * @property {number} [vy]
 * @property {number} [spin] Degrees per second.
 * @property {number} [density] Mass per 1000 px² of area, default 1.
 * @property {boolean} [fixed] Never moves; other bodies bounce off it.
 * @property {Value<readonly [number, number, number?]>} [kinematic] Moves along [x, y, angle] in scene time and pushes
 *   others without being pushed back.
 * @property {number} [restitution] Bounce, 0..1, default 0.3.
 * @property {number} [friction] Default 0.4.
 * @property {number} [damping] Velocity lost per second, as drag, default 0.
 * @property {number} [group] Bodies sharing a non-zero group pass through each other.
 */

/**
 * @typedef {{ kind: 'pin', body: string | number, at?: readonly [number, number], local?: readonly [number, number],
 *   hz?: number, angleHz?: number, breakAt?: number }
 *   | { kind: 'link', a: string | number, b: string | number, localA?: readonly [number, number],
 *   localB?: readonly [number, number], length?: number, hz?: number }} Joint
 */

/** @typedef {{ point: readonly [number, number], normal: readonly [number, number], restitution?: number, friction?: number }} Plane */

/**
 * @typedef {object} WorldState
 * @property {Float64Array} x
 * @property {Float64Array} y
 * @property {Float64Array} c Cosine of each body's angle.
 * @property {Float64Array} s Sine of each body's angle.
 * @property {Float64Array} vx
 * @property {Float64Array} vy
 * @property {Float64Array} w Angular velocity in radians per second.
 * @property {Uint8Array} broken 1 for each joint that has broken.
 */

const DEG = Math.PI / 180
const TAU = 2 * Math.PI
/** @param {number} x */
const sq = x => x * x

/** @param {number} r @returns {Shape} */
export const circle = r => {
  if (!(r > 0)) throw new RangeError(`circle: radius must be above 0, got ${r}`)
  return Object.freeze({ kind: 'circle', r })
}

/** A box centred on its body's position. @param {number} w @param {number} h @returns {Shape} */
export const box = (w, h) => {
  if (!(w > 0 && h > 0)) throw new RangeError(`box: width and height must be above 0, got ${w} and ${h}`)
  return Object.freeze({ kind: 'box', w, h })
}

/**
 * Ties a body to a point in the world by a spring, like a card pinned to a board. Without hz the pin is rigid.
 * @param {{ body: string | number, at?: readonly [number, number], local?: readonly [number, number], hz?: number,
 *   angleHz?: number, breakAt?: number }} options
 *   at defaults to where the attachment point starts; local is the offset in body space (default [0, 0]); hz is how
 *   fast it springs back, angleHz how fast it turns back to its start angle (omit for a free spin); breakAt (px) lets
 *   go for good once stretched that far.
 * @returns {Joint}
 */
export const pin = options => Object.freeze({ kind: 'pin', ...options })

/**
 * Keeps two bodies' attachment points at a distance, rigidly or as a spring with hz.
 * @param {{ a: string | number, b: string | number, localA?: readonly [number, number],
 *   localB?: readonly [number, number], length?: number, hz?: number }} options localA and localB default to [0, 0]
 *   (body centres); length defaults to the distance they start at.
 * @returns {Joint}
 */
export const link = options => Object.freeze({ kind: 'link', ...options })

/**
 * A rigid body world as a simulation: query it at any time, in any order.
 * @param {{ bodies: BodySpec[], joints?: Joint[], planes?: Plane[], gravity?: readonly [number, number],
 *   hz?: number, substeps?: number, start?: number, snapshotEvery?: number }} spec gravity defaults to [0, 980] px/s²,
 *   hz to 120 and substeps to 4; start is the scene time the world starts moving.
 */
export function physics({ bodies, joints = [], planes = [], gravity = [0, 980], hz = 120, substeps = 4, start = 0, snapshotEvery }) {
  if (!Array.isArray(bodies) || bodies.length === 0) throw new TypeError('physics: give at least one body')
  const n = bodies.length
  /** @type {Map<string, number>} */
  const ids = new Map()
  bodies.forEach((b, i) => {
    if (!b?.shape || (b.shape.kind !== 'circle' && b.shape.kind !== 'box')) throw new TypeError(`physics: body ${i} needs a shape from circle() or box()`)
    if (b.id !== undefined) {
      if (ids.has(b.id)) throw new RangeError(`physics: body id "${b.id}" is used twice`)
      ids.set(b.id, i)
    }
  })
  /** @param {string | number} ref @param {string} where */
  const bodyIndex = (ref, where) => {
    const i = typeof ref === 'number' ? ref : ids.get(ref)
    if (i === undefined || !(i >= 0 && i < n)) throw new RangeError(`${where}: no body "${ref}"`)
    return i
  }

  // Fixed properties, outside the state so snapshots stay small.
  const radius = new Float64Array(n)
  const hw = new Float64Array(n)
  const hh = new Float64Array(n)
  const isBox = new Uint8Array(n)
  const invMass = new Float64Array(n)
  const invInertia = new Float64Array(n)
  const mass = new Float64Array(n)
  const inertia = new Float64Array(n)
  const restitution = new Float64Array(n)
  const friction = new Float64Array(n)
  const damping = new Float64Array(n)
  const group = new Int32Array(n)
  /** @type {(Value<readonly [number, number, number?]> | undefined)[]} */
  const kinematic = bodies.map(b => b.kinematic)
  bodies.forEach((b, i) => {
    const area = b.shape.kind === 'circle' ? Math.PI * b.shape.r * b.shape.r : b.shape.w * b.shape.h
    const m = ((b.density ?? 1) * area) / 1000
    const I = b.shape.kind === 'circle' ? (m * b.shape.r * b.shape.r) / 2 : (m * (b.shape.w * b.shape.w + b.shape.h * b.shape.h)) / 12
    if (b.shape.kind === 'circle') radius[i] = b.shape.r
    else {
      isBox[i] = 1
      hw[i] = b.shape.w / 2
      hh[i] = b.shape.h / 2
      radius[i] = Math.sqrt(hw[i] * hw[i] + hh[i] * hh[i])
    }
    mass[i] = m
    inertia[i] = I
    const moves = !b.fixed && b.kinematic === undefined
    invMass[i] = moves ? 1 / m : 0
    invInertia[i] = moves ? 1 / I : 0
    restitution[i] = b.restitution ?? 0.3
    friction[i] = b.friction ?? 0.4
    damping[i] = b.damping ?? 0
    group[i] = b.group ?? 0
  })

  const pins = joints.map((j, k) => {
    const where = `physics: joint ${k} (${j.kind})`
    if (j.kind === 'pin') {
      const body = bodyIndex(j.body, where)
      const spec = bodies[body]
      const rest = (spec.angle ?? 0) * DEG
      const rc = dmath.cos(rest)
      const rs = dmath.sin(rest)
      const [lax, lay] = j.local ?? [0, 0]
      const startX = (spec.x ?? 0) + (lax === 0 && lay === 0 ? 0 : rc * lax - rs * lay)
      const startY = (spec.y ?? 0) + (lax === 0 && lay === 0 ? 0 : rs * lax + rc * lay)
      return { kind: 0, a: body, b: -1, lax, lay, lbx: 0, lby: 0, ax: j.at?.[0] ?? startX, ay: j.at?.[1] ?? startY, length: 0,
        hz: j.hz ?? 0, angleHz: j.angleHz ?? 0, rc, rs, breakAt: j.breakAt ?? Infinity }
    }
    if (j.kind === 'link') {
      const a = bodyIndex(j.a, where)
      const b = bodyIndex(j.b, where)
      const [lax, lay] = j.localA ?? [0, 0]
      const [lbx, lby] = j.localB ?? [0, 0]
      const ra = (bodies[a].angle ?? 0) * DEG
      const rb = (bodies[b].angle ?? 0) * DEG
      const pax = (bodies[a].x ?? 0) + (lax === 0 && lay === 0 ? 0 : dmath.cos(ra) * lax - dmath.sin(ra) * lay)
      const pay = (bodies[a].y ?? 0) + (lax === 0 && lay === 0 ? 0 : dmath.sin(ra) * lax + dmath.cos(ra) * lay)
      const pbx = (bodies[b].x ?? 0) + (lbx === 0 && lby === 0 ? 0 : dmath.cos(rb) * lbx - dmath.sin(rb) * lby)
      const pby = (bodies[b].y ?? 0) + (lbx === 0 && lby === 0 ? 0 : dmath.sin(rb) * lbx + dmath.cos(rb) * lby)
      const length = j.length ?? Math.sqrt(sq(pbx - pax) + sq(pby - pay))
      return { kind: 1, a, b, lax, lay, lbx, lby, ax: 0, ay: 0, length, hz: j.hz ?? 0, angleHz: 0, rc: 1, rs: 0, breakAt: Infinity }
    }
    throw new TypeError(`${where}: unknown joint; use pin() or link()`)
  })
  const walls = planes.map((p, k) => {
    const len = Math.sqrt(p.normal[0] * p.normal[0] + p.normal[1] * p.normal[1])
    if (!(len > 0)) throw new RangeError(`physics: plane ${k} needs a normal`)
    const nx = p.normal[0] / len
    const ny = p.normal[1] / len
    return { nx, ny, d: p.point[0] * nx + p.point[1] * ny, restitution: p.restitution ?? 0.3, friction: p.friction ?? 0.4 }
  })

  const [gx, gy] = gravity
  const h = 1 / hz / substeps

  /** @returns {WorldState} */
  const init = () => {
    const st = {
      x: new Float64Array(n), y: new Float64Array(n), c: new Float64Array(n), s: new Float64Array(n),
      vx: new Float64Array(n), vy: new Float64Array(n), w: new Float64Array(n), broken: new Uint8Array(pins.length),
    }
    bodies.forEach((b, i) => {
      st.x[i] = b.x ?? 0
      st.y[i] = b.y ?? 0
      const a = (b.angle ?? 0) * DEG
      st.c[i] = dmath.cos(a)
      st.s[i] = dmath.sin(a)
      st.vx[i] = b.vx ?? 0
      st.vy[i] = b.vy ?? 0
      st.w[i] = (b.spin ?? 0) * DEG
    })
    return st
  }

  // Scratch space for one substep, reused so stepping allocates little.
  const px = new Float64Array(n)
  const py = new Float64Array(n)
  const pc = new Float64Array(n)
  const ps = new Float64Array(n)
  const order = Int32Array.from({ length: n }, (_, i) => i)
  const minX = new Float64Array(n)
  const extentX = new Float64Array(n)
  const extentY = new Float64Array(n)

  /** Turns body i by a small angle, keeping (c, s) a unit vector. @param {WorldState} st @param {number} i @param {number} da */
  const turn = (st, i, da) => {
    const c = st.c[i] - st.s[i] * da
    const s = st.s[i] + st.c[i] * da
    const len = Math.sqrt(c * c + s * s)
    st.c[i] = c / len
    st.s[i] = s / len
  }

  /**
   * Moves bodies a and b (b = -1 for the world) apart along normal (nx, ny) at point (qx, qy) by C, softened by
   * compliance. Returns the impulse magnitude applied, for friction.
   * @param {WorldState} st @param {number} a @param {number} b @param {number} nx @param {number} ny
   * @param {number} qx @param {number} qy @param {number} C @param {number} compliance
   */
  const push = (st, a, b, nx, ny, qx, qy, C, compliance) => {
    const rax = qx - st.x[a]
    const ray = qy - st.y[a]
    const crossA = rax * ny - ray * nx
    let w = invMass[a] + invInertia[a] * crossA * crossA
    let crossB = 0
    if (b >= 0) {
      const rbx = qx - st.x[b]
      const rby = qy - st.y[b]
      crossB = rbx * ny - rby * nx
      w += invMass[b] + invInertia[b] * crossB * crossB
    }
    const alpha = compliance / (h * h)
    if (w + alpha === 0) return 0
    const lambda = C / (w + alpha)
    st.x[a] -= lambda * nx * invMass[a]
    st.y[a] -= lambda * ny * invMass[a]
    turn(st, a, -lambda * crossA * invInertia[a])
    if (b >= 0) {
      st.x[b] += lambda * nx * invMass[b]
      st.y[b] += lambda * ny * invMass[b]
      turn(st, b, lambda * crossB * invInertia[b])
    }
    return lambda
  }

  /**
   * A contact keeps a witness point on each body in that body's own axes, so its depth can be measured again after
   * other contacts move the bodies. A wall's point (b = -1) stays fixed in the world.
   * @typedef {{ a: number, b: number, nx: number, ny: number, ax: number, ay: number, bx: number, by: number,
   *   vn: number, lambda: number, e: number, mu: number }} Contact
   */

  /** @param {WorldState} st @param {number} i @param {number} x @param {number} y @returns {[number, number]} */
  const toLocal = (st, i, x, y) => {
    const dx = x - st.x[i]
    const dy = y - st.y[i]
    return [st.c[i] * dx + st.s[i] * dy, -st.s[i] * dx + st.c[i] * dy]
  }
  /** @param {WorldState} st @param {number} i @param {number} lx @param {number} ly @returns {[number, number]} */
  const toWorld = (st, i, lx, ly) => [st.x[i] + st.c[i] * lx - st.s[i] * ly, st.y[i] + st.s[i] * lx + st.c[i] * ly]
  /** Where a body point was at the start of the substep. @param {number} i @param {number} lx @param {number} ly @returns {[number, number]} */
  const toWorldBefore = (i, lx, ly) => [px[i] + pc[i] * lx - ps[i] * ly, py[i] + ps[i] * lx + pc[i] * ly]
  /** @param {WorldState} st @param {Contact} k @returns {[number, number, number, number]} Both witness points now. */
  const witnesses = (st, k) => {
    const [ax, ay] = toWorld(st, k.a, k.ax, k.ay)
    const [bx, by] = k.b >= 0 ? toWorld(st, k.b, k.bx, k.by) : [k.bx, k.by]
    return [ax, ay, bx, by]
  }

  /** @param {WorldState} st @param {number} a @param {number} b @param {Contact[]} out */
  const collide = (st, a, b, out) => {
    const ba = isBox[a]
    const bb = isBox[b]
    if (!ba && !bb) return circleCircle(st, a, b, out)
    if (!ba && bb) return circleBox(st, a, b, out, false)
    if (ba && !bb) return circleBox(st, b, a, out, true)
    return boxBox(st, a, b, out)
  }

  /**
   * Records a contact from the point on b that reaches deepest into a; the matching point on a lies depth along the
   * normal, which points from a to b.
   * @param {WorldState} st @param {number} a @param {number} b @param {number} nx @param {number} ny
   * @param {number} sbx @param {number} sby @param {number} depth @param {Contact[]} out
   * @param {number} [e] @param {number} [mu]
   */
  const addContact = (st, a, b, nx, ny, sbx, sby, depth, out, e, mu) => {
    const sax = sbx + nx * depth
    const say = sby + ny * depth
    const [ax, ay] = toLocal(st, a, sax, say)
    const [bx, by] = b >= 0 ? toLocal(st, b, sbx, sby) : [sbx, sby]
    const vn = relativeNormalVelocity(st, a, b, nx, ny, (sax + sbx) / 2, (say + sby) / 2)
    out.push({
      a, b, nx, ny, ax, ay, bx, by, vn, lambda: 0,
      e: e ?? Math.max(restitution[a], b >= 0 ? restitution[b] : 0),
      mu: mu ?? (b >= 0 ? Math.sqrt(friction[a] * friction[b]) : friction[a]),
    })
  }

  /**
   * Changes the velocity of b relative to a by J * w along u at point q, w being the pair's inverse mass there.
   * @param {WorldState} st @param {number} a @param {number} b @param {number} ux @param {number} uy
   * @param {number} qx @param {number} qy @param {number} J
   */
  const impulse = (st, a, b, ux, uy, qx, qy, J) => {
    const ca = (qx - st.x[a]) * uy - (qy - st.y[a]) * ux
    st.vx[a] -= J * ux * invMass[a]
    st.vy[a] -= J * uy * invMass[a]
    st.w[a] -= J * ca * invInertia[a]
    if (b < 0) return
    const cb = (qx - st.x[b]) * uy - (qy - st.y[b]) * ux
    st.vx[b] += J * ux * invMass[b]
    st.vy[b] += J * uy * invMass[b]
    st.w[b] += J * cb * invInertia[b]
  }

  /** The pair's inverse mass for a push along u at q. @param {WorldState} st @param {number} a @param {number} b @param {number} ux @param {number} uy @param {number} qx @param {number} qy */
  const inverseMass = (st, a, b, ux, uy, qx, qy) => {
    const ca = (qx - st.x[a]) * uy - (qy - st.y[a]) * ux
    let w = invMass[a] + invInertia[a] * ca * ca
    if (b >= 0) {
      const cb = (qx - st.x[b]) * uy - (qy - st.y[b]) * ux
      w += invMass[b] + invInertia[b] * cb * cb
    }
    return w
  }

  /** @param {WorldState} st @param {number} a @param {number} b @param {number} nx @param {number} ny @param {number} qx @param {number} qy */
  const relativeNormalVelocity = (st, a, b, nx, ny, qx, qy) => {
    const [ax, ay] = pointVelocity(st, a, qx, qy)
    const [bx, by] = b >= 0 ? pointVelocity(st, b, qx, qy) : [0, 0]
    return (bx - ax) * nx + (by - ay) * ny
  }

  /** @param {WorldState} st @param {number} i @param {number} qx @param {number} qy @returns {[number, number]} */
  const pointVelocity = (st, i, qx, qy) => [st.vx[i] - st.w[i] * (qy - st.y[i]), st.vy[i] + st.w[i] * (qx - st.x[i])]

  /** @param {WorldState} st @param {number} a @param {number} b @param {Contact[]} out */
  const circleCircle = (st, a, b, out) => {
    const dx = st.x[b] - st.x[a]
    const dy = st.y[b] - st.y[a]
    const r = radius[a] + radius[b]
    const d2 = dx * dx + dy * dy
    if (d2 >= r * r) return
    const d = Math.sqrt(d2)
    const [nx, ny] = d === 0 ? [1, 0] : [dx / d, dy / d]
    addContact(st, a, b, nx, ny, st.x[b] - nx * radius[b], st.y[b] - ny * radius[b], r - d, out)
  }

  /**
   * Circle a against box b. The contact normal points from the first body given to addContact to the second.
   * @param {WorldState} st @param {number} a @param {number} b @param {Contact[]} out @param {boolean} swap Box first.
   */
  const circleBox = (st, a, b, out, swap) => {
    const c = st.c[b]
    const s = st.s[b]
    const dx = st.x[a] - st.x[b]
    const dy = st.y[a] - st.y[b]
    // The circle's centre in the box's own axes.
    const lx = c * dx + s * dy
    const ly = -s * dx + c * dy
    const ex = hw[b]
    const ey = hh[b]
    const r = radius[a]
    let nlx
    let nly
    let depth
    if (Math.abs(lx) <= ex && Math.abs(ly) <= ey) {
      const ox = ex - Math.abs(lx)
      const oy = ey - Math.abs(ly)
      if (ox < oy) {
        nlx = lx < 0 ? -1 : 1
        nly = 0
        depth = ox + r
      } else {
        nlx = 0
        nly = ly < 0 ? -1 : 1
        depth = oy + r
      }
    } else {
      const qx = Math.max(-ex, Math.min(ex, lx))
      const qy = Math.max(-ey, Math.min(ey, ly))
      const ddx = lx - qx
      const ddy = ly - qy
      const d2 = ddx * ddx + ddy * ddy
      if (d2 >= r * r) return
      const d = Math.sqrt(d2)
      nlx = ddx / d
      nly = ddy / d
      depth = r - d
    }
    // Normal from the box toward the circle, in world axes.
    const nx = c * nlx - s * nly
    const ny = s * nlx + c * nly
    if (swap) addContact(st, b, a, nx, ny, st.x[a] - nx * r, st.y[a] - ny * r, depth, out)
    else addContact(st, a, b, -nx, -ny, st.x[a] - nx * (r - depth), st.y[a] - ny * (r - depth), depth, out)
  }

  /** The four corners of box i, counter-clockwise from its +x,+y corner. @param {WorldState} st @param {number} i */
  const corners = (st, i) => {
    const c = st.c[i]
    const s = st.s[i]
    const ux = c * hw[i]
    const uy = s * hw[i]
    const vx = -s * hh[i]
    const vy = c * hh[i]
    const x = st.x[i]
    const y = st.y[i]
    return [x + ux + vx, y + uy + vy, x - ux + vx, y - uy + vy, x - ux - vx, y - uy - vy, x + ux - vx, y + uy - vy]
  }

  /**
   * Separating axis test on both boxes' axes, then the incident edge clipped to the reference face: up to two
   * contact points along the axis of least overlap.
   * @param {WorldState} st @param {number} a @param {number} b @param {Contact[]} out
   */
  const boxBox = (st, a, b, out) => {
    const dx = st.x[b] - st.x[a]
    const dy = st.y[b] - st.y[a]
    let best = Infinity
    let bestAxis = 0
    for (let k = 0; k < 4; k++) {
      const owner = k < 2 ? a : b
      const ax = k % 2 === 0 ? st.c[owner] : -st.s[owner]
      const ay = k % 2 === 0 ? st.s[owner] : st.c[owner]
      const ra = hw[a] * Math.abs(ax * st.c[a] + ay * st.s[a]) + hh[a] * Math.abs(-ax * st.s[a] + ay * st.c[a])
      const rb = hw[b] * Math.abs(ax * st.c[b] + ay * st.s[b]) + hh[b] * Math.abs(-ax * st.s[b] + ay * st.c[b])
      const overlap = ra + rb - Math.abs(ax * dx + ay * dy)
      if (overlap <= 0) return
      // A small bias keeps the reference box from flipping between near-equal axes.
      if (overlap < best * 0.98 - 1e-9) {
        best = overlap
        bestAxis = k
      }
    }
    const ref = bestAxis < 2 ? a : b
    const inc = ref === a ? b : a
    let nx = bestAxis % 2 === 0 ? st.c[ref] : -st.s[ref]
    let ny = bestAxis % 2 === 0 ? st.s[ref] : st.c[ref]
    const toward = ref === a ? 1 : -1
    if ((nx * dx + ny * dy) * toward < 0) {
      nx = -nx
      ny = -ny
    }
    // nx, ny now points from the reference box toward the incident one.
    const half = bestAxis % 2 === 0 ? hw[ref] : hh[ref]
    const side = bestAxis % 2 === 0 ? hh[ref] : hw[ref]
    const tx = -ny
    const ty = nx
    const faceX = st.x[ref] + nx * half
    const faceY = st.y[ref] + ny * half
    // The incident box's edge most against the normal.
    const pts = corners(st, inc)
    let edge = 0
    let lowest = Infinity
    for (let k = 0; k < 4; k++) {
      const ex = pts[2 * ((k + 1) % 4)] - pts[2 * k]
      const ey = pts[2 * ((k + 1) % 4) + 1] - pts[2 * k + 1]
      const len = Math.sqrt(ex * ex + ey * ey)
      // Outward normal of a counter-clockwise edge in y-down screen space.
      const d = (ey * nx - ex * ny) / len
      if (d < lowest) {
        lowest = d
        edge = k
      }
    }
    let p1x = pts[2 * edge]
    let p1y = pts[2 * edge + 1]
    let p2x = pts[2 * ((edge + 1) % 4)]
    let p2y = pts[2 * ((edge + 1) % 4) + 1]
    const cx = st.x[ref]
    const cy = st.y[ref]
    // Clip the edge to the reference face's sides.
    for (const dir of [1, -1]) {
      const limit = side
      const d1 = dir * ((p1x - cx) * tx + (p1y - cy) * ty) - limit
      const d2 = dir * ((p2x - cx) * tx + (p2y - cy) * ty) - limit
      if (d1 > 0 && d2 > 0) return
      if (d1 > 0 || d2 > 0) {
        const k = d1 / (d1 - d2)
        const ix = p1x + (p2x - p1x) * k
        const iy = p1y + (p2y - p1y) * k
        if (d1 > 0) {
          p1x = ix
          p1y = iy
        } else {
          p2x = ix
          p2y = iy
        }
      }
    }
    const [first, second] = ref === a ? [a, b] : [b, a]
    for (const [qx, qy] of [[p1x, p1y], [p2x, p2y]]) {
      const depth = -((qx - faceX) * nx + (qy - faceY) * ny)
      if (depth > 0) addContact(st, first, second, nx, ny, qx, qy, depth, out)
    }
  }

  /** @param {WorldState} st @param {number} i @param {Contact[]} out */
  const collideWalls = (st, i, out) => {
    for (const wall of walls) {
      if (wall.d - (st.x[i] * wall.nx + st.y[i] * wall.ny) < -radius[i]) continue
      const points = isBox[i] ? corners(st, i) : [st.x[i] - wall.nx * radius[i], st.y[i] - wall.ny * radius[i]]
      for (let k = 0; k < points.length; k += 2) {
        const depth = wall.d - (points[k] * wall.nx + points[k + 1] * wall.ny)
        if (depth <= 0) continue
        // The wall is the second body: the normal points into it, and its point is on its surface.
        addContact(st, i, -1, -wall.nx, -wall.ny, points[k] + wall.nx * depth, points[k + 1] + wall.ny * depth, depth, out,
          Math.max(restitution[i], wall.restitution), Math.sqrt(friction[i] * wall.friction))
      }
    }
  }

  /** @param {WorldState} st @param {number} t Scene time at the end of the substep. @param {number} dt */
  const placeKinematic = (st, t, dt) => {
    for (let i = 0; i < n; i++) {
      const path = kinematic[i]
      if (path === undefined) continue
      const [x, y, angle = 0] = at(path, t)
      const a = angle * DEG
      const c = dmath.cos(a)
      const s = dmath.sin(a)
      st.vx[i] = (x - st.x[i]) / dt
      st.vy[i] = (y - st.y[i]) / dt
      st.w[i] = (st.c[i] * s - st.s[i] * c) / dt
      st.x[i] = x
      st.y[i] = y
      st.c[i] = c
      st.s[i] = s
    }
  }

  /** @param {WorldState} st @param {undefined} _input @param {number} _dt @param {number} tick */
  const step = (st, _input, _dt, tick) => {
    for (let sub = 0; sub < substeps; sub++) {
      const t = start + (tick + (sub + 1) / substeps) / hz
      for (let i = 0; i < n; i++) {
        px[i] = st.x[i]
        py[i] = st.y[i]
        pc[i] = st.c[i]
        ps[i] = st.s[i]
        if (invMass[i] === 0) continue
        const drag = 1 / (1 + h * damping[i])
        st.vx[i] = (st.vx[i] + h * gx) * drag
        st.vy[i] = (st.vy[i] + h * gy) * drag
        st.w[i] *= drag
        st.x[i] += h * st.vx[i]
        st.y[i] += h * st.vy[i]
        turn(st, i, h * st.w[i])
      }
      placeKinematic(st, t, h)

      // Broad phase: bounding boxes, sorted by left edge (ties by index), then swept left to right.
      for (let i = 0; i < n; i++) {
        if (isBox[i]) {
          const c = Math.abs(st.c[i])
          const s = Math.abs(st.s[i])
          extentX[i] = c * hw[i] + s * hh[i]
          extentY[i] = s * hw[i] + c * hh[i]
        } else extentX[i] = extentY[i] = radius[i]
        minX[i] = st.x[i] - extentX[i]
      }
      for (let i = 1; i < n; i++) {
        const v = order[i]
        let j = i - 1
        while (j >= 0 && (minX[order[j]] > minX[v] || (minX[order[j]] === minX[v] && order[j] > v))) {
          order[j + 1] = order[j]
          j--
        }
        order[j + 1] = v
      }
      /** @type {Contact[]} */
      const contacts = []
      for (let p = 0; p < n; p++) {
        const a = order[p]
        const right = st.x[a] + extentX[a]
        for (let q = p + 1; q < n; q++) {
          const b = order[q]
          if (minX[b] > right) break
          if (invMass[a] === 0 && invMass[b] === 0) continue
          if (group[a] !== 0 && group[a] === group[b]) continue
          if (Math.abs(st.y[b] - st.y[a]) > extentY[a] + extentY[b]) continue
          const [lo, hi] = a < b ? [a, b] : [b, a]
          collide(st, lo, hi, contacts)
        }
        if (invMass[a] !== 0) collideWalls(st, a, contacts)
      }

      for (const k of contacts) {
        const { a, b, nx, ny } = k
        const [sax, say, sbx, sby] = witnesses(st, k)
        const depth = (sax - sbx) * nx + (say - sby) * ny
        if (depth <= 0) continue
        k.lambda = push(st, a, b, nx, ny, (sax + sbx) / 2, (say + sby) / 2, depth, 0)
        // Static friction: undo the sideways slip of the two points over this substep while the normal push could
        // have held it, which keeps stacks from creeping.
        const [ax, ay, bx, by] = witnesses(st, k)
        const [a0x, a0y] = toWorldBefore(a, k.ax, k.ay)
        const [b0x, b0y] = b >= 0 ? toWorldBefore(b, k.bx, k.by) : [k.bx, k.by]
        const dx = ax - a0x - (bx - b0x)
        const dy = ay - a0y - (by - b0y)
        const dn = dx * nx + dy * ny
        const tx = dx - dn * nx
        const ty = dy - dn * ny
        const slip = Math.sqrt(tx * tx + ty * ty)
        if (slip === 0) continue
        const qx = (ax + bx) / 2
        const qy = (ay + by) / 2
        const w = inverseMass(st, a, b, tx / slip, ty / slip, qx, qy)
        if (w > 0 && slip / w < k.mu * k.lambda) push(st, a, b, tx / slip, ty / slip, qx, qy, slip, 0)
      }
      pins.forEach((joint, k) => {
        if (st.broken[k]) return
        const a = joint.a
        const [ax, ay] = joint.lax === 0 && joint.lay === 0 ? [st.x[a], st.y[a]] : toWorld(st, a, joint.lax, joint.lay)
        const [bx, by] = joint.b >= 0
          ? (joint.lbx === 0 && joint.lby === 0 ? [st.x[joint.b], st.y[joint.b]] : toWorld(st, joint.b, joint.lbx, joint.lby))
          : [joint.ax, joint.ay]
        const dx = bx - ax
        const dy = by - ay
        const dist = Math.sqrt(dx * dx + dy * dy)
        if (dist > joint.breakAt) {
          st.broken[k] = 1
          return
        }
        const stretch = dist - joint.length
        if (dist > 0 && stretch !== 0) {
          // A spring of frequency hz has stiffness m (2 pi hz)^2, and its compliance is the inverse.
          const pull = joint.b >= 0 ? 1 / (invMass[a] + invMass[joint.b] || 1) : mass[a]
          const compliance = joint.hz > 0 ? 1 / (pull * sq(TAU * joint.hz)) : 0
          push(st, a, joint.b, dx / dist, dy / dist, ax, ay, -stretch, compliance)
        }
        if (joint.angleHz > 0 && joint.b < 0) {
          // Turns the body back toward its start angle by the sine of the difference.
          const C = st.s[a] * joint.rc - st.c[a] * joint.rs
          const alpha = 1 / (inertia[a] * sq(TAU * joint.angleHz)) / (h * h)
          turn(st, a, (-C / (invInertia[a] + alpha)) * invInertia[a])
        }
      })

      for (let i = 0; i < n; i++) {
        if (invMass[i] === 0) continue
        st.vx[i] = (st.x[i] - px[i]) / h
        st.vy[i] = (st.y[i] - py[i]) / h
        st.w[i] = (pc[i] * st.s[i] - ps[i] * st.c[i]) / h
      }

      // Velocity pass: bounce from the speed before the substep, then sliding friction up to the normal impulse.
      const bounceBelow = 2 * h * Math.sqrt(gx * gx + gy * gy)
      for (const k of contacts) {
        if (k.lambda === 0) continue
        const { a, b, nx, ny } = k
        const [sax, say, sbx, sby] = witnesses(st, k)
        const qx = (sax + sbx) / 2
        const qy = (say + sby) / 2
        const vn = relativeNormalVelocity(st, a, b, nx, ny, qx, qy)
        const target = Math.max(-(Math.abs(k.vn) > bounceBelow ? k.e : 0) * k.vn, 0)
        if (vn < target) {
          const w = inverseMass(st, a, b, nx, ny, qx, qy)
          if (w > 0) impulse(st, a, b, nx, ny, qx, qy, (target - vn) / w)
        }
        const [avx, avy] = pointVelocity(st, a, qx, qy)
        const [bvx, bvy] = b >= 0 ? pointVelocity(st, b, qx, qy) : [0, 0]
        const rvx = bvx - avx
        const rvy = bvy - avy
        const along = rvx * nx + rvy * ny
        const tx = rvx - along * nx
        const ty = rvy - along * ny
        const vt = Math.sqrt(tx * tx + ty * ty)
        if (vt === 0) continue
        const w = inverseMass(st, a, b, tx / vt, ty / vt, qx, qy)
        if (w === 0) continue
        // The normal push moved lambda units of mass times distance in h, an impulse of lambda / h.
        const J = Math.min((k.mu * k.lambda) / h, vt / w)
        impulse(st, a, b, tx / vt, ty / vt, qx, qy, -J)
      }
    }
  }

  /** @param {WorldState} a @param {WorldState} b @param {number} k @returns {WorldState} */
  const lerp = (a, b, k) => {
    const out = {
      x: a.x.slice(), y: a.y.slice(), c: a.c.slice(), s: a.s.slice(),
      vx: a.vx.slice(), vy: a.vy.slice(), w: a.w.slice(), broken: a.broken.slice(),
    }
    for (let i = 0; i < n; i++) {
      out.x[i] += (b.x[i] - a.x[i]) * k
      out.y[i] += (b.y[i] - a.y[i]) * k
      out.vx[i] += (b.vx[i] - a.vx[i]) * k
      out.vy[i] += (b.vy[i] - a.vy[i]) * k
      out.w[i] += (b.w[i] - a.w[i]) * k
      const c = a.c[i] + (b.c[i] - a.c[i]) * k
      const s = a.s[i] + (b.s[i] - a.s[i]) * k
      const len = Math.sqrt(c * c + s * s) || 1
      out.c[i] = c / len
      out.s[i] = s / len
    }
    return out
  }

  const sim = simulate({
    init, step, lerp, hz, start, snapshotEvery,
    params: { bodies: bodies.map(b => ({ ...b, kinematic: b.kinematic === undefined ? undefined : String(b.kinematic) })), joints, planes, gravity, substeps },
  })

  /** @param {string | number} ref */
  const index = ref => bodyIndex(ref, 'physics')
  return Object.freeze({
    sim,
    /** The body specs as given, in order. */
    spec: Object.freeze([...bodies]),
    /** @param {number} t */
    at: t => sim.at(t),
    index,
    ...bodyViews(sim, index),
    /** A hash of the exact state at a tick, for checking that two machines agree. @param {number} tick */
    hash: tick => hash(sim.tick(tick)),
  })
}

/**
 * Group props and instances data for the bodies of a world whose state holds x, y, c (cosine) and s (sine) per body.
 * physics() and the Rapier adapter share it.
 * @param {{ at: (t: number) => { x: ArrayLike<number>, y: ArrayLike<number>, c: ArrayLike<number>, s: ArrayLike<number> } }} sim
 * @param {(ref: string | number) => number} index
 */
export function bodyViews(sim, index) {
  return {
    /**
     * A body's place as group props.
     * @param {string | number} ref
     */
    body(ref) {
      const i = index(ref)
      return {
        x: (/** @type {number} */ t) => sim.at(t).x[i],
        y: (/** @type {number} */ t) => sim.at(t).y[i],
        rotation: (/** @type {number} */ t) => {
          const st = sim.at(t)
          return Math.atan2(st.s[i], st.c[i]) / DEG
        },
      }
    },
    /**
     * Instances data for many bodies at once: their positions and angles, with optional per-body scale, opacity and
     * colour index.
     * @param {ReadonlyArray<string | number>} refs
     * @param {{ scale?: (i: number, t: number) => number, opacity?: (i: number, t: number) => number,
     *   color?: (i: number, t: number) => number }} [style] i is the position in refs.
     * @returns {(t: number) => Float32Array}
     */
    instances(refs, { scale, opacity, color } = {}) {
      const list = refs.map(index)
      return t => {
        const st = sim.at(t)
        const out = new Float32Array(list.length * STRIDE)
        list.forEach((i, k) => {
          const o = k * STRIDE
          const size = scale ? scale(k, t) : 1
          out[o] = st.x[i]
          out[o + 1] = st.y[i]
          out[o + 2] = Math.atan2(st.s[i], st.c[i]) / DEG
          out[o + 3] = size
          out[o + 4] = size
          out[o + 5] = opacity ? opacity(k, t) : 1
          out[o + 6] = color ? color(k, t) : -1
        })
        return out
      }
    },
  }
}

const TWO_32 = 4294967296

/**
 * Simulated particles that bounce: off planes, and off the bodies of a physics world at the same moment, so sparks
 * skitter across a floor or ricochet off a moving ball. Births follow the same rules as the analytic particles addon
 * (rate, bursts, seeded randomness), and the result is one instances node.
 * @param {import('../core/nodes.js').CommonProps & {
 *   base: import('../core/nodes.js').Node, rate?: number, start?: number, end?: number,
 *   bursts?: ReadonlyArray<{ at: number, count: number }>, life?: number | readonly [number, number],
 *   origin?: Value<readonly [number, number]>, speed?: number | readonly [number, number],
 *   angle?: number | readonly [number, number], gravity?: readonly [number, number], drag?: number,
 *   restitution?: number, friction?: number, planes?: Plane[], world?: ReturnType<typeof physics>,
 *   align?: boolean, scale?: number | readonly [number, number], grow?: (u: number) => number,
 *   opacity?: (u: number) => number, colors?: string[], seed?: string | number, hz?: number }} options
 *   Times are scene seconds. restitution (default 0.4) is the bounce and friction (default 0.2) the share of sliding
 *   speed lost per bounce.
 * @returns {import('../core/nodes.js').Node}
 */
export function simParticles({
  base, rate = 0, start = 0, end = Infinity, bursts = [], life = 1, origin = [0, 0], speed = 200, angle = [0, 360],
  gravity = [0, 980], drag = 0, restitution = 0.4, friction = 0.2, planes = [], world, align = false, scale = 1,
  grow, opacity, colors, seed = 0, hz = 120, ...props
}) {
  const seedWord = seedOf(seed)
  const pick = (/** @type {number | readonly [number, number]} */ range, /** @type {number} */ k) =>
    typeof range === 'number' ? range : range[0] + (range[1] - range[0]) * k
  /** @param {number} source @param {number} index @param {number} channel */
  const random = (source, index, channel) => finish(mixWord(mixWord(mixWord(seedWord, source), index), channel)) / TWO_32
  const walls = planes.map((p, k) => {
    const len = Math.sqrt(p.normal[0] * p.normal[0] + p.normal[1] * p.normal[1])
    if (!(len > 0)) throw new RangeError(`simParticles: plane ${k} needs a normal`)
    return { nx: p.normal[0] / len, ny: p.normal[1] / len, d: (p.point[0] * p.normal[0] + p.point[1] * p.normal[1]) / len }
  })
  const [gx, gy] = gravity
  const shades = colors?.length ?? 0
  // The radius of a circle around each body, to skip the far ones cheaply.
  const bounds = (world?.spec ?? []).map(b => (b.shape.kind === 'circle' ? b.shape.r : Math.sqrt(b.shape.w * b.shape.w + b.shape.h * b.shape.h) / 2))

  /** Particles born in [from, to), as [source, index, birth time]. @param {number} from @param {number} to */
  const births = (from, to) => {
    /** @type {[number, number, number][]} */
    const out = []
    if (rate > 0) {
      for (let k = Math.max(0, Math.ceil((from - start) * rate - 1e-9)); ; k++) {
        const born = start + k / rate
        if (born >= to - 1e-9 || born >= end) break
        out.push([0, k, born])
      }
    }
    bursts.forEach((b, j) => {
      if (b.at >= from - 1e-9 && b.at < to - 1e-9) for (let m = 0; m < b.count; m++) out.push([j + 1, m, b.at])
    })
    return out
  }

  /**
   * @typedef {{ source: number[], index: number[], born: number[], x: number[], y: number[], vx: number[], vy: number[] }} Swarm
   */

  /** Pushes a particle out of the world's bodies and bounces it off their surfaces. @param {Swarm} s @param {number} k @param {WorldState} w */
  const hitBodies = (s, k, w) => {
    if (!world) return
    for (let i = 0; i < w.x.length; i++) {
      const dx = s.x[k] - w.x[i]
      const dy = s.y[k] - w.y[i]
      const reach = bounds[i]
      if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue
      const shape = /** @type {BodySpec} */ (world.spec[i]).shape
      let nx = 0
      let ny = 0
      let depth = 0
      if (shape.kind === 'circle') {
        const d2 = dx * dx + dy * dy
        if (d2 >= shape.r * shape.r) continue
        const d = Math.sqrt(d2) || 1
        nx = dx / d
        ny = dy / d
        depth = shape.r - d
      } else {
        const c = w.c[i]
        const sn = w.s[i]
        const lx = c * dx + sn * dy
        const ly = -sn * dx + c * dy
        const ox = shape.w / 2 - Math.abs(lx)
        const oy = shape.h / 2 - Math.abs(ly)
        if (ox <= 0 || oy <= 0) continue
        const [lnx, lny] = ox < oy ? [lx < 0 ? -1 : 1, 0] : [0, ly < 0 ? -1 : 1]
        nx = c * lnx - sn * lny
        ny = sn * lnx + c * lny
        depth = Math.min(ox, oy)
      }
      bounce(s, k, nx, ny, depth, w.vx[i], w.vy[i])
    }
  }

  /** @param {Swarm} s @param {number} k @param {number} nx @param {number} ny @param {number} depth @param {number} bvx @param {number} bvy */
  const bounce = (s, k, nx, ny, depth, bvx, bvy) => {
    s.x[k] += nx * depth
    s.y[k] += ny * depth
    const rvx = s.vx[k] - bvx
    const rvy = s.vy[k] - bvy
    const vn = rvx * nx + rvy * ny
    if (vn >= 0) return
    const tx = rvx - vn * nx
    const ty = rvy - vn * ny
    s.vx[k] = bvx + tx * (1 - friction) - vn * restitution * nx
    s.vy[k] = bvy + ty * (1 - friction) - vn * restitution * ny
  }

  const sim = simulate({
    hz,
    start,
    lerp: false,
    params: { rate, end, bursts, life, speed, angle, gravity, drag, restitution, friction, planes, seed, origin: String(origin) },
    init: () => ({ source: [], index: [], born: [], x: [], y: [], vx: [], vy: [] }),
    step: (/** @type {Swarm} */ s, _input, dt, tick) => {
      const from = start + tick * dt
      const to = from + dt
      const w = world ? world.at(to) : null
      // Drop the expired, keeping order so the state is the same however the frame was reached.
      let keep = 0
      for (let k = 0; k < s.x.length; k++) {
        if (to - s.born[k] >= pick(life, random(s.source[k], s.index[k], 0))) continue
        for (const key of /** @type {(keyof Swarm)[]} */ (['source', 'index', 'born', 'x', 'y', 'vx', 'vy'])) s[key][keep] = s[key][k]
        keep++
      }
      for (const key of /** @type {(keyof Swarm)[]} */ (['source', 'index', 'born', 'x', 'y', 'vx', 'vy'])) s[key].length = keep
      const keepSpeed = 1 / (1 + dt * drag)
      for (let k = 0; k < s.x.length; k++) {
        s.vx[k] = (s.vx[k] + dt * gx) * keepSpeed
        s.vy[k] = (s.vy[k] + dt * gy) * keepSpeed
        s.x[k] += dt * s.vx[k]
        s.y[k] += dt * s.vy[k]
        for (const wall of walls) {
          const depth = wall.d - (s.x[k] * wall.nx + s.y[k] * wall.ny)
          if (depth > 0) bounce(s, k, wall.nx, wall.ny, depth, 0, 0)
        }
        if (w) hitBodies(s, k, w)
      }
      // Newborns move only for the part of the tick since their birth.
      for (const [source, index, born] of births(from, to)) {
        const [ox, oy] = at(origin, born)
        const direction = pick(angle, random(source, index, 1)) * DEG
        const v = pick(speed, random(source, index, 2))
        const part = to - born
        const vx = v * dmath.cos(direction) + part * gx
        const vy = v * dmath.sin(direction) + part * gy
        s.source.push(source)
        s.index.push(index)
        s.born.push(born)
        s.x.push(ox + part * vx)
        s.y.push(oy + part * vy)
        s.vx.push(vx)
        s.vy.push(vy)
      }
    },
  })

  /** @param {number} t */
  const data = t => {
    const s = /** @type {Swarm} */ (sim.at(t))
    const out = new Float32Array(s.x.length * STRIDE)
    let n = 0
    for (let k = 0; k < s.x.length; k++) {
      const age = t - s.born[k]
      const span = pick(life, random(s.source[k], s.index[k], 0))
      if (age < 0 || age >= span) continue
      const u = age / span
      const fade = opacity ? opacity(u) : 1
      if (!(fade > 0)) continue
      const size = pick(scale, random(s.source[k], s.index[k], 3)) * (grow ? grow(u) : 1)
      const o = n * STRIDE
      out[o] = s.x[k]
      out[o + 1] = s.y[k]
      out[o + 2] = align ? Math.atan2(s.vy[k], s.vx[k]) / DEG : 0
      out[o + 3] = size
      out[o + 4] = size
      out[o + 5] = Math.min(1, fade)
      out[o + 6] = shades === 0 ? -1 : Math.floor(random(s.source[k], s.index[k], 4) * shades)
      n++
    }
    return out.subarray(0, n * STRIDE)
  }
  return instances({ ...props, base, data, ...(colors ? { colors } : {}) })
}
