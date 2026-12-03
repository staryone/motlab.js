import { Path, MOVE, LINE, CUBIC, QUAD, ARC, ARC_TO, ELLIPSE, RECT, ROUND_RECT, CLOSE, ARGS } from '../core/path.js'
import { noise } from '../core/noise.js'

// Paths are walked as lines and cubic Béziers, for measuring and for toCurves; arcs become cubic pieces of at most a
// quarter turn, which stay within 0.03% of a true circle.

const TAU = Math.PI * 2
// Samples per cubic for the length table; Simpson's rule over them keeps lengths within about 1e-7, relative.
const SAMPLES = 32

/**
 * @typedef {object} Segment
 * @property {number[]} p Line: x0 y0 x1 y1. Cubic: x0 y0 x1 y1 x2 y2 x3 y3.
 * @property {boolean} opens Whether a new subpath starts here.
 * @property {number} length
 * @property {Float64Array | null} table Length from the start at u = i / SAMPLES, for cubics.
 */

/** @param {number[]} p @param {number} u */
function cubicPoint(p, u) {
  const v = 1 - u
  const a = v * v * v
  const b = 3 * v * v * u
  const c = 3 * v * u * u
  const d = u * u * u
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]]
}

/** @param {number[]} p @param {number} u */
function cubicDerivative(p, u) {
  const v = 1 - u
  return [
    3 * v * v * (p[2] - p[0]) + 6 * v * u * (p[4] - p[2]) + 3 * u * u * (p[6] - p[4]),
    3 * v * v * (p[3] - p[1]) + 6 * v * u * (p[5] - p[3]) + 3 * u * u * (p[7] - p[5]),
  ]
}

/** @param {number[]} p */
function lengthTable(p) {
  const speed = new Float64Array(2 * SAMPLES + 1)
  for (let i = 0; i <= 2 * SAMPLES; i++) {
    const [dx, dy] = cubicDerivative(p, i / (2 * SAMPLES))
    speed[i] = Math.hypot(dx, dy)
  }
  const table = new Float64Array(SAMPLES + 1)
  const h = 1 / (2 * SAMPLES)
  for (let i = 0; i < SAMPLES; i++) table[i + 1] = table[i] + (h / 3) * (speed[2 * i] + 4 * speed[2 * i + 1] + speed[2 * i + 2])
  return table
}

/**
 * The part of a cubic between u0 and u1, by de Casteljau splitting.
 * @param {number[]} p @param {number} u0 @param {number} u1
 */
function subCubic(p, u0, u1) {
  /** @param {number[]} q @param {number} u @returns {number[]} The part after u. */
  const after = (q, u) => {
    const lerp = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * u
    const ab = [lerp(q[0], q[2]), lerp(q[1], q[3])]
    const bc = [lerp(q[2], q[4]), lerp(q[3], q[5])]
    const cd = [lerp(q[4], q[6]), lerp(q[5], q[7])]
    const abc = [ab[0] + (bc[0] - ab[0]) * u, ab[1] + (bc[1] - ab[1]) * u]
    const bcd = [bc[0] + (cd[0] - bc[0]) * u, bc[1] + (cd[1] - bc[1]) * u]
    const m = [abc[0] + (bcd[0] - abc[0]) * u, abc[1] + (bcd[1] - abc[1]) * u]
    return [m[0], m[1], bcd[0], bcd[1], cd[0], cd[1], q[6], q[7]]
  }
  const tail = u0 > 0 ? after(p, u0) : p
  if (u1 >= 1) return tail
  // Reverse, cut what lies after the mapped end, and reverse back.
  const k = u0 >= 1 ? 0 : (u1 - u0) / (1 - u0)
  const reversed = [tail[6], tail[7], tail[4], tail[5], tail[2], tail[3], tail[0], tail[1]]
  const cut = after(reversed, 1 - k)
  return [cut[6], cut[7], cut[4], cut[5], cut[2], cut[3], cut[0], cut[1]]
}

/**
 * Cubic pieces of an elliptical arc, each at most a quarter turn.
 * @param {number} ox @param {number} oy @param {number} rx @param {number} ry @param {number} rot
 * @param {number} a0 @param {number} delta
 */
function arcCubics(ox, oy, rx, ry, rot, a0, delta) {
  const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9))
  const step = delta / pieces
  const k = (4 / 3) * Math.tan(step / 4)
  const cr = Math.cos(rot)
  const sr = Math.sin(rot)
  /** @param {number} x @param {number} y */
  const place = (x, y) => [ox + rx * x * cr - ry * y * sr, oy + rx * x * sr + ry * y * cr]
  /** @type {number[][]} */
  const out = []
  for (let i = 0; i < pieces; i++) {
    const t1 = a0 + step * i
    const t2 = t1 + step
    const [c1, s1, c2, s2] = [Math.cos(t1), Math.sin(t1), Math.cos(t2), Math.sin(t2)]
    out.push([...place(c1, s1), ...place(c1 - k * s1, s1 + k * c1), ...place(c2 + k * s2, s2 - k * c2), ...place(c2, s2)])
  }
  return out
}

/** @param {number} a0 @param {number} a1 @param {boolean} ccw */
function sweep(a0, a1, ccw) {
  const delta = a1 - a0
  if (!ccw) return delta >= TAU ? TAU : ((delta % TAU) + TAU) % TAU
  return delta <= -TAU ? -TAU : -((((-delta) % TAU) + TAU) % TAU)
}

/**
 * Receives a path as moves, lines, cubics and closes only. Lines and cubics always follow a move.
 * @typedef {object} CurveSink
 * @property {(x: number, y: number) => void} move
 * @property {(x0: number, y0: number, x: number, y: number) => void} line
 * @property {(p: number[]) => void} cubic Eight numbers: start, two control points, end.
 * @property {() => void} close
 */

/**
 * Walks a path's commands as lines and cubics, with arcs, ellipses and rounded corners as cubic pieces.
 * @param {Path} path @param {CurveSink} sink
 */
function walk(path, sink) {
  const d = path.data
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let has = false
  /** @param {number} x @param {number} y */
  const moveTo = (x, y) => {
    cx = sx = x
    cy = sy = y
    has = true
    sink.move(x, y)
  }
  /** @param {number} x @param {number} y */
  const lineTo = (x, y) => {
    if (!has) return moveTo(x, y)
    sink.line(cx, cy, x, y)
    cx = x
    cy = y
  }
  /** @param {number[]} p */
  const cubicTo = p => {
    sink.cubic(p)
    cx = p[6]
    cy = p[7]
  }
  /** @param {number[][]} cubics */
  const addArc = cubics => {
    if (!cubics.length) return
    lineTo(cubics[0][0], cubics[0][1])
    for (const c of cubics) cubicTo(c)
  }
  const close = () => {
    if (!has) return
    sink.close()
    cx = sx
    cy = sy
  }

  for (let i = 0; i < d.length; i += 1 + ARGS[d[i]]) {
    const a = i + 1
    switch (d[i]) {
      case MOVE:
        moveTo(d[a], d[a + 1])
        break
      case LINE:
        lineTo(d[a], d[a + 1])
        break
      case CUBIC:
        if (!has) moveTo(d[a], d[a + 1])
        cubicTo([cx, cy, d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4], d[a + 5]])
        break
      case QUAD: {
        if (!has) moveTo(d[a], d[a + 1])
        const [qx, qy, x, y] = [d[a], d[a + 1], d[a + 2], d[a + 3]]
        cubicTo([cx, cy, cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y])
        break
      }
      case ARC:
        addArc(arcCubics(d[a], d[a + 1], d[a + 2], d[a + 2], 0, d[a + 3], sweep(d[a + 3], d[a + 4], d[a + 5] === 1)))
        break
      case ELLIPSE:
        addArc(arcCubics(d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4], d[a + 5], sweep(d[a + 5], d[a + 6], d[a + 7] === 1)))
        break
      case ARC_TO: {
        const [x1, y1, x2, y2, r] = [d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4]]
        if (!has) {
          moveTo(x1, y1)
          break
        }
        const [v0x, v0y, v2x, v2y] = [cx - x1, cy - y1, x2 - x1, y2 - y1]
        const l0 = Math.hypot(v0x, v0y)
        const l2 = Math.hypot(v2x, v2y)
        const cross = v0x * v2y - v0y * v2x
        if (r === 0 || l0 === 0 || l2 === 0 || Math.abs(cross) < 1e-12) {
          lineTo(x1, y1)
          break
        }
        const half = Math.acos(Math.max(-1, Math.min(1, (v0x * v2x + v0y * v2y) / (l0 * l2)))) / 2
        const reach = r / Math.tan(half)
        const [t1x, t1y] = [x1 + (v0x / l0) * reach, y1 + (v0y / l0) * reach]
        const [t2x, t2y] = [x1 + (v2x / l2) * reach, y1 + (v2y / l2) * reach]
        const bx = v0x / l0 + v2x / l2
        const by = v0y / l0 + v2y / l2
        const bl = Math.hypot(bx, by)
        const centre = r / Math.sin(half)
        const [ox, oy] = [x1 + (bx / bl) * centre, y1 + (by / bl) * centre]
        const a0 = Math.atan2(t1y - oy, t1x - ox)
        const a1 = Math.atan2(t2y - oy, t2x - ox)
        lineTo(t1x, t1y)
        addArc(arcCubics(ox, oy, r, r, 0, a0, sweep(a0, a1, cross > 0)))
        break
      }
      case RECT: {
        const [x, y, w, h] = [d[a], d[a + 1], d[a + 2], d[a + 3]]
        moveTo(x, y)
        lineTo(x + w, y)
        lineTo(x + w, y + h)
        lineTo(x, y + h)
        close()
        moveTo(x, y)
        break
      }
      case ROUND_RECT: {
        const [x, y, w, h] = [d[a], d[a + 1], d[a + 2], d[a + 3]]
        let [r0, r1, r2, r3] = [d[a + 4], d[a + 5], d[a + 6], d[a + 7]]
        const f = Math.min(1, w / (r0 + r1 || 1), h / (r1 + r2 || 1), w / (r2 + r3 || 1), h / (r3 + r0 || 1))
        ;[r0, r1, r2, r3] = [r0 * f, r1 * f, r2 * f, r3 * f]
        const q = Math.PI / 2
        moveTo(x + r0, y)
        lineTo(x + w - r1, y)
        if (r1) addArc(arcCubics(x + w - r1, y + r1, r1, r1, 0, -q, q))
        lineTo(x + w, y + h - r2)
        if (r2) addArc(arcCubics(x + w - r2, y + h - r2, r2, r2, 0, 0, q))
        lineTo(x + r3, y + h)
        if (r3) addArc(arcCubics(x + r3, y + h - r3, r3, r3, 0, q, q))
        lineTo(x, y + r0)
        if (r0) addArc(arcCubics(x + r0, y + r0, r0, r0, 0, Math.PI, q))
        close()
        moveTo(x, y)
        break
      }
      case CLOSE:
        close()
        break
    }
  }
}

/** @type {WeakMap<Path, { size: number, segments: Segment[], total: number }>} */
const measured = new WeakMap()

/** Lines and cubics with their lengths, cached per path until commands are added. @param {Path} path */
function measure(path) {
  const hit = measured.get(path)
  if (hit && hit.size === path.data.length) return hit
  /** @type {Segment[]} */
  const segments = []
  let opens = true
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  /** @param {number[]} p */
  const add = p => {
    const isLine = p.length === 4
    const table = isLine ? null : lengthTable(p)
    const length = isLine ? Math.hypot(p[2] - p[0], p[3] - p[1]) : /** @type {Float64Array} */ (table)[SAMPLES]
    segments.push({ p, opens, length, table })
    opens = false
    cx = p[p.length - 2]
    cy = p[p.length - 1]
  }
  walk(path, {
    move(x, y) {
      cx = sx = x
      cy = sy = y
      opens = true
    },
    line: (x0, y0, x, y) => add([x0, y0, x, y]),
    cubic: add,
    close() {
      if (cx !== sx || cy !== sy) add([cx, cy, sx, sy])
      cx = sx
      cy = sy
    },
  })
  const total = segments.reduce((sum, s) => sum + s.length, 0)
  const result = { size: path.data.length, segments, total }
  measured.set(path, result)
  return result
}

/**
 * The same shape drawn with moveTo, lineTo, bezierCurveTo and closePath only, so every point can be moved by a
 * deformer. Arcs, ellipses and rounded corners become cubic pieces of at most a quarter turn.
 * @param {Path} path
 * @returns {Path}
 */
export function toCurves(path) {
  const out = new Path()
  walk(path, {
    move: (x, y) => out.moveTo(x, y),
    line: (_x0, _y0, x, y) => out.lineTo(x, y),
    cubic: p => out.bezierCurveTo(p[2], p[3], p[4], p[5], p[6], p[7]),
    close: () => out.closePath(),
  })
  return out
}

/**
 * The u on a segment where its length from the start reaches `target`.
 * @param {Segment} s @param {number} target
 */
function solveU(s, target) {
  if (s.length === 0) return 0
  if (!s.table) return target / s.length
  const table = s.table
  let i = 0
  while (i < SAMPLES - 1 && table[i + 1] < target) i++
  const span = table[i + 1] - table[i]
  let u = (i + (span > 0 ? (target - table[i]) / span : 0)) / SAMPLES
  // One Newton step against the true speed tidies the linear guess.
  const [dx, dy] = cubicDerivative(s.p, u)
  const speed = Math.hypot(dx, dy)
  if (speed > 1e-9) {
    const lo = i / SAMPLES
    const mid = (lo + u) / 2
    const [mx, my] = cubicDerivative(s.p, mid)
    const [ax, ay] = cubicDerivative(s.p, lo)
    const partial = ((u - lo) / 6) * (Math.hypot(ax, ay) + 4 * Math.hypot(mx, my) + speed)
    u -= (table[i] + partial - target) / speed
  }
  return Math.min(1, Math.max(0, u))
}

/**
 * Finds the segment and u at a distance along the path.
 * @param {Segment[]} segments @param {number} distance
 */
function locate(segments, distance) {
  let start = 0
  for (const s of segments) {
    if (distance <= start + s.length || s === segments[segments.length - 1]) return { s, u: solveU(s, distance - start) }
    start += s.length
  }
  return null
}

/**
 * Total length of a path in px.
 * @param {Path} path
 */
export const length = path => measure(path).total

/**
 * The part of a path between two fractions of its length, for draw-on and draw-off effects. start >= end gives an
 * empty path.
 * @param {Path} path
 * @param {number} [start] 0..1
 * @param {number} [end] 0..1
 */
export function trim(path, start = 0, end = 1) {
  const { segments, total } = measure(path)
  const out = new Path()
  const from = Math.max(0, Math.min(1, start)) * total
  const to = Math.max(0, Math.min(1, end)) * total
  if (to <= from || total === 0) return out
  let at = 0
  let drawing = false
  for (const s of segments) {
    const s0 = at
    const s1 = at + s.length
    at = s1
    if (s.opens) drawing = false
    if (s1 < from || s0 > to || s.length === 0) {
      drawing = false
      continue
    }
    const u0 = from > s0 ? solveU(s, from - s0) : 0
    const u1 = to < s1 ? solveU(s, to - s0) : 1
    if (s.p.length === 4) {
      const [x0, y0, x1, y1] = s.p
      if (!drawing) out.moveTo(x0 + (x1 - x0) * u0, y0 + (y1 - y0) * u0)
      out.lineTo(x0 + (x1 - x0) * u1, y0 + (y1 - y0) * u1)
    } else {
      const c = subCubic(s.p, u0, u1)
      if (!drawing) out.moveTo(c[0], c[1])
      out.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7])
    }
    drawing = true
  }
  return out
}

/**
 * The point at a fraction k of the path's length, and the direction of travel there in degrees (clockwise, matching
 * node rotation), for moving things along a path.
 * @param {Path} path
 * @param {number} k 0..1
 */
export function along(path, k) {
  const { segments, total } = measure(path)
  const found = segments.length ? locate(segments, Math.max(0, Math.min(1, k)) * total) : null
  if (!found) return { x: 0, y: 0, angle: 0 }
  const { s, u } = found
  if (s.p.length === 4) {
    const [x0, y0, x1, y1] = s.p
    return { x: x0 + (x1 - x0) * u, y: y0 + (y1 - y0) * u, angle: (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI }
  }
  const [x, y] = cubicPoint(s.p, u)
  const [dx, dy] = cubicDerivative(s.p, u)
  return { x, y, angle: (Math.atan2(dy, dx) * 180) / Math.PI }
}

const TOKEN = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)/y

/**
 * Reads SVG path data (the `d` attribute) into a Path. Arcs become ellipse commands, so they stay exact.
 * @param {string} d
 */
export function parse(d) {
  /** @type {(string | number)[]} */
  const tokens = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < d.length) {
    const start = TOKEN.lastIndex
    const m = TOKEN.exec(d)
    if (!m) throw new SyntaxError(`path.parse: unexpected "${d[start]}" at ${start}`)
    if (m[1]) tokens.push(m[1])
    else if (m[2]) tokens.push(m[2])
  }
  const p = new Path()
  let i = 0
  let cmd = ''
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  /** @type {[number, number] | null} */
  let lastControl = null
  /** @type {[number, number] | null} */
  let lastQuad = null
  const number = () => {
    const t = tokens[i++]
    if (typeof t !== 'string' || /^[A-Za-z]$/.test(t)) throw new SyntaxError(`path.parse: expected a number after ${cmd}`)
    return parseFloat(t)
  }
  // Arc flags may be written without separators, as in "a1 1 0 01 10 10".
  const flag = () => {
    let t = /** @type {string} */ (tokens[i])
    if (t === '0' || t === '1') {
      i++
      return t === '1'
    }
    if (/^[01]/.test(t)) {
      tokens[i] = t.slice(1)
      return t[0] === '1'
    }
    throw new SyntaxError('path.parse: an arc flag must be 0 or 1')
  }
  while (i < tokens.length) {
    const t = tokens[i]
    if (/^[A-Za-z]$/.test(String(t))) {
      cmd = String(t)
      i++
    } else if (!cmd) throw new SyntaxError('path.parse: path data must start with a command')
    const rel = cmd === cmd.toLowerCase()
    const ox = rel ? cx : 0
    const oy = rel ? cy : 0
    switch (cmd.toUpperCase()) {
      case 'M': {
        cx = ox + number()
        cy = oy + number()
        p.moveTo(cx, cy)
        sx = cx
        sy = cy
        cmd = rel ? 'l' : 'L'
        lastControl = lastQuad = null
        break
      }
      case 'L':
        cx = ox + number()
        cy = oy + number()
        p.lineTo(cx, cy)
        lastControl = lastQuad = null
        break
      case 'H':
        cx = ox + number()
        p.lineTo(cx, cy)
        lastControl = lastQuad = null
        break
      case 'V':
        cy = oy + number()
        p.lineTo(cx, cy)
        lastControl = lastQuad = null
        break
      case 'C':
      case 'S': {
        let x1
        let y1
        if (cmd.toUpperCase() === 'C') {
          x1 = ox + number()
          y1 = oy + number()
        } else {
          x1 = lastControl ? 2 * cx - lastControl[0] : cx
          y1 = lastControl ? 2 * cy - lastControl[1] : cy
        }
        const x2 = ox + number()
        const y2 = oy + number()
        cx = ox + number()
        cy = oy + number()
        p.bezierCurveTo(x1, y1, x2, y2, cx, cy)
        lastControl = [x2, y2]
        lastQuad = null
        break
      }
      case 'Q':
      case 'T': {
        let qx
        let qy
        if (cmd.toUpperCase() === 'Q') {
          qx = ox + number()
          qy = oy + number()
        } else {
          qx = lastQuad ? 2 * cx - lastQuad[0] : cx
          qy = lastQuad ? 2 * cy - lastQuad[1] : cy
        }
        cx = ox + number()
        cy = oy + number()
        p.quadraticCurveTo(qx, qy, cx, cy)
        lastQuad = [qx, qy]
        lastControl = null
        break
      }
      case 'A': {
        let rx = Math.abs(number())
        let ry = Math.abs(number())
        const phi = (number() * Math.PI) / 180
        const large = flag()
        const sweepFlag = flag()
        const x2 = ox + number()
        const y2 = oy + number()
        lastControl = lastQuad = null
        if (cx === x2 && cy === y2) break
        if (rx === 0 || ry === 0) {
          p.lineTo(x2, y2)
          cx = x2
          cy = y2
          break
        }
        // Endpoint to centre form, as in the SVG specification's implementation notes.
        const cos = Math.cos(phi)
        const sin = Math.sin(phi)
        const dx = (cx - x2) / 2
        const dy = (cy - y2) / 2
        const x1p = cos * dx + sin * dy
        const y1p = -sin * dx + cos * dy
        const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
        if (lambda > 1) {
          rx *= Math.sqrt(lambda)
          ry *= Math.sqrt(lambda)
        }
        const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
        const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
        const coef = (large !== sweepFlag ? 1 : -1) * Math.sqrt(Math.max(0, num / den))
        const cxp = (coef * rx * y1p) / ry
        const cyp = (-coef * ry * x1p) / rx
        const centreX = cos * cxp - sin * cyp + (cx + x2) / 2
        const centreY = sin * cxp + cos * cyp + (cy + y2) / 2
        const ux = (x1p - cxp) / rx
        const uy = (y1p - cyp) / ry
        const vx = (-x1p - cxp) / rx
        const vy = (-y1p - cyp) / ry
        const theta = Math.atan2(uy, ux)
        let delta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        if (!sweepFlag && delta > 0) delta -= TAU
        else if (sweepFlag && delta < 0) delta += TAU
        p.ellipse(centreX, centreY, rx, ry, phi, theta, theta + delta, delta < 0)
        cx = x2
        cy = y2
        break
      }
      case 'Z':
        p.closePath()
        cx = sx
        cy = sy
        lastControl = lastQuad = null
        // Z takes no numbers, so a number right after it is an error rather than a repeat.
        cmd = ''
        break
      default:
        throw new SyntaxError(`path.parse: unknown command ${cmd}`)
    }
  }
  return p
}

/**
 * A smooth curve through points, as cubics: centripetal Catmull-Rom (Yuksel and others, 2011), which never loops or
 * cusps between close points the way the uniform kind can.
 * @param {ReadonlyArray<readonly number[]>} points
 */
function throughPoints(points) {
  const out = new Path()
  const p = points.map(q => [q[0], q[1]])
  if (p.length === 0) return out
  out.moveTo(p[0][0], p[0][1])
  if (p.length === 1) return out
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)]
    const p1 = p[i]
    const p2 = p[i + 1]
    const p3 = p[Math.min(p.length - 1, i + 2)]
    const d1 = Math.max(1e-6, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) ** 0.5)
    const d2 = Math.max(1e-6, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) ** 0.5)
    const d3 = Math.max(1e-6, Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) ** 0.5)
    // At the ends the missing neighbour repeats the end point, which leaves that side straight.
    const c1 = i === 0
      ? [p1[0] + (p2[0] - p1[0]) / 3, p1[1] + (p2[1] - p1[1]) / 3]
      : [0, 1].map(k => (d1 * d1 * p2[k] - d2 * d2 * p0[k] + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1[k]) / (3 * d1 * (d1 + d2)))
    const c2 = i === p.length - 2
      ? [p2[0] - (p2[0] - p1[0]) / 3, p2[1] - (p2[1] - p1[1]) / 3]
      : [0, 1].map(k => (d3 * d3 * p1[k] - d2 * d2 * p3[k] + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2[k]) / (3 * d3 * (d3 + d2)))
    out.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p2[0], p2[1])
  }
  return out
}

/**
 * Points every `step` px along each subpath of a path, with how far along it they lie.
 * @param {Path} path @param {number} step
 * @returns {{ x: number[], y: number[], s: number[], length: number }[]}
 */
function samplesAlong(path, step) {
  const { segments } = measure(path)
  /** @type {Segment[][]} */
  const runs = []
  for (const seg of segments) {
    if (seg.opens || runs.length === 0) runs.push([])
    runs[runs.length - 1].push(seg)
  }
  return runs.map(run => {
    const length = run.reduce((sum, seg) => sum + seg.length, 0)
    const count = Math.max(1, Math.ceil(length / step))
    /** @type {{ x: number[], y: number[], s: number[], length: number }} */
    const out = { x: [], y: [], s: [], length }
    for (let k = 0; k <= count; k++) {
      const s = (length * k) / count
      const found = locate(run, s)
      if (!found) continue
      const { s: seg, u } = found
      const [x, y] = seg.p.length === 4 ? [seg.p[0] + (seg.p[2] - seg.p[0]) * u, seg.p[1] + (seg.p[3] - seg.p[1]) * u] : cubicPoint(seg.p, u)
      out.x.push(x)
      out.y.push(y)
      out.s.push(s)
    }
    return out
  })
}

/**
 * A brush stroke along a line: a filled shape whose width follows pressure, tapers at its ends and wavers a little if
 * asked, as ink from a brush or a pen. It is built from round dabs and the pieces between them, all wound the same
 * way, so sharp turns and overlaps fill solid with the nonzero rule, unlike a stroke offset to both sides, which folds
 * over itself on the inside of a tight turn. start and end draw part of it, for writing it on; the width along it stays
 * the same as for the whole stroke, and `tip` narrows the end that is being drawn, like a pen still on the paper.
 * @param {Path | ReadonlyArray<readonly number[]>} line A path, or points as [x, y] or [x, y, pressure 0..1] that a
 *   smooth curve joins, as a tablet records them.
 * @param {{ width?: number, pressure?: (u: number) => number, taper?: number | readonly [number, number], tip?: number,
 *   start?: number, end?: number, jitter?: number, seed?: number | string, step?: number }} [options] width is the
 *   widest it gets, in px (default 8); pressure gives 0..1 at each fraction u of the length; taper is how many px each
 *   end takes to reach full width (default 0, round ends); jitter (0..1) wavers the width by seeded noise; step is the
 *   spacing of the dabs (default a quarter of the width).
 * @returns {Path} Fill it; its outlines all run the same way.
 */
export function brush(line, { width = 8, pressure, taper = 0, tip = 0, start = 0, end = 1, jitter = 0, seed = 0, step } = {}) {
  if (!(width > 0)) throw new RangeError(`brush: width must be above 0, got ${width}`)
  const [taperIn, taperOut] = typeof taper === 'number' ? [taper, taper] : taper
  if (!(taperIn >= 0 && taperOut >= 0)) throw new RangeError('brush: taper must be 0 or more px')
  const spacing = step ?? Math.max(0.35, width / 4)
  if (!(spacing > 0)) throw new RangeError(`brush: step must be above 0, got ${step}`)
  const isPath = line instanceof Path
  if (!isPath && !Array.isArray(line)) throw new TypeError('brush: give a path, or points as [x, y] or [x, y, pressure]')
  const centre = isPath ? /** @type {Path} */ (line) : throughPoints(/** @type {ReadonlyArray<readonly number[]>} */ (line))
  // Pressure recorded at the points, placed by how far along the curve each point lies.
  /** @type {{ s: number, p: number }[] | null} */
  let recorded = null
  if (!isPath) {
    const points = /** @type {ReadonlyArray<readonly number[]>} */ (line)
    if (points.some(q => q.length > 2)) {
      const { segments } = measure(centre)
      let s = 0
      recorded = points.map((q, i) => {
        if (i > 0) s += segments[i - 1]?.length ?? 0
        return { s, p: Math.min(1, Math.max(0, q[2] ?? 1)) }
      })
    }
  }
  /** @param {number} s */
  const recordedAt = s => {
    if (!recorded) return 1
    let k = 0
    while (k + 1 < recorded.length && recorded[k + 1].s < s) k++
    const a = recorded[k]
    const b = recorded[Math.min(recorded.length - 1, k + 1)]
    return b.s > a.s ? a.p + ((b.p - a.p) * (s - a.s)) / (b.s - a.s) : a.p
  }
  const options = { seed: `brush:${seed}` }
  const out = new Path()
  for (const run of samplesAlong(centre, spacing)) {
    const L = run.length
    const from = Math.max(0, Math.min(1, start)) * L
    const to = Math.max(0, Math.min(1, end)) * L
    if (to <= from || run.x.length < 2) continue
    /** @param {number} s */
    const half = s => {
      let k = (width / 2) * recordedAt(s) * (pressure ? Math.max(0, pressure(L > 0 ? s / L : 0)) : 1)
      if (taperIn > 0) k *= Math.sin((Math.PI / 2) * Math.min(1, s / taperIn))
      if (taperOut > 0) k *= Math.sin((Math.PI / 2) * Math.min(1, Math.max(0, L - s) / taperOut))
      if (tip > 0 && to < L) k *= Math.min(1, Math.max(0, to - s) / tip)
      if (jitter > 0) k *= 1 + jitter * noise.fbm1(s / (width * 3), options)
      return Math.max(0, k)
    }
    // The samples inside [from, to], with the two ends cut exactly.
    /** @type {[number, number, number][]} */
    const dabs = []
    for (let k = 0; k < run.s.length; k++) {
      const s = run.s[k]
      if (s < from || s > to) continue
      dabs.push([run.x[k], run.y[k], s])
    }
    for (const at of [from, to]) {
      if (dabs.some(d => Math.abs(d[2] - at) < 1e-9)) continue
      const k = Math.min(run.s.length - 2, Math.max(0, run.s.findIndex(s => s > at) - 1))
      const f = (at - run.s[k]) / Math.max(1e-12, run.s[k + 1] - run.s[k])
      dabs.push([run.x[k] + (run.x[k + 1] - run.x[k]) * f, run.y[k] + (run.y[k + 1] - run.y[k]) * f, at])
    }
    dabs.sort((a, b) => a[2] - b[2])
    const radii = dabs.map(d => half(d[2]))
    for (let k = 0; k < dabs.length; k++) {
      const [x, y] = dabs[k]
      const r = radii[k]
      if (r > 1e-3) {
        out.moveTo(x + r, y)
        out.ellipse(x, y, r, r, 0, 0, TAU)
        out.closePath()
      }
      if (k + 1 === dabs.length) continue
      const [x1, y1] = dabs[k + 1]
      const r1 = radii[k + 1]
      const len = Math.hypot(x1 - x, y1 - y)
      if (len < 1e-9 || (r <= 1e-3 && r1 <= 1e-3)) continue
      // The piece between two dabs, wound clockwise on screen like the dabs.
      const nx = -(y1 - y) / len
      const ny = (x1 - x) / len
      out.moveTo(x - nx * r, y - ny * r)
      out.lineTo(x1 - nx * r1, y1 - ny * r1)
      out.lineTo(x1 + nx * r1, y1 + ny * r1)
      out.lineTo(x + nx * r, y + ny * r)
      out.closePath()
    }
  }
  return out
}
