// Path commands as numbers: an opcode followed by its arguments. Plain data, so it can be hashed, compared and later
// uploaded to a GPU renderer.
export const MOVE = 0
export const LINE = 1
export const CUBIC = 2
export const QUAD = 3
export const ARC = 4
export const ARC_TO = 5
export const ELLIPSE = 6
export const RECT = 7
export const ROUND_RECT = 8
export const CLOSE = 9

/** Number of arguments that follow each opcode. */
export const ARGS = [2, 2, 6, 4, 6, 5, 8, 4, 8, 0]

/**
 * Anything with Path2D's drawing methods, such as a Path2D or a canvas 2D context. Declared here because the core is
 * type-checked without the DOM.
 * @typedef {object} PathTarget
 * @property {(x: number, y: number) => void} moveTo
 * @property {(x: number, y: number) => void} lineTo
 * @property {(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) => void} bezierCurveTo
 * @property {(cpx: number, cpy: number, x: number, y: number) => void} quadraticCurveTo
 * @property {(x: number, y: number, r: number, start: number, end: number, ccw?: boolean) => void} arc
 * @property {(x1: number, y1: number, x2: number, y2: number, r: number) => void} arcTo
 * @property {(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number, ccw?: boolean) => void} ellipse
 * @property {(x: number, y: number, w: number, h: number) => void} rect
 * @property {(x: number, y: number, w: number, h: number, radii: number[]) => void} roundRect
 * @property {() => void} closePath
 */

/**
 * Records drawing commands with the same names and arguments as the browser's Path2D, so code written for Path2D
 * works here. Angles are in radians, as in Path2D.
 */
export class Path {
  /** @type {number[]} */
  data = []

  /** @param {number} x @param {number} y */
  moveTo(x, y) {
    this.data.push(MOVE, x, y)
    return this
  }

  /** @param {number} x @param {number} y */
  lineTo(x, y) {
    this.data.push(LINE, x, y)
    return this
  }

  /** @param {number} cp1x @param {number} cp1y @param {number} cp2x @param {number} cp2y @param {number} x @param {number} y */
  bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) {
    this.data.push(CUBIC, cp1x, cp1y, cp2x, cp2y, x, y)
    return this
  }

  /** @param {number} cpx @param {number} cpy @param {number} x @param {number} y */
  quadraticCurveTo(cpx, cpy, x, y) {
    this.data.push(QUAD, cpx, cpy, x, y)
    return this
  }

  /** @param {number} x @param {number} y @param {number} radius @param {number} start @param {number} end @param {boolean} [counterclockwise] */
  arc(x, y, radius, start, end, counterclockwise = false) {
    this.data.push(ARC, x, y, radius, start, end, counterclockwise ? 1 : 0)
    return this
  }

  /** @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 @param {number} radius */
  arcTo(x1, y1, x2, y2, radius) {
    this.data.push(ARC_TO, x1, y1, x2, y2, radius)
    return this
  }

  /**
   * @param {number} x @param {number} y @param {number} radiusX @param {number} radiusY @param {number} rotation
   * @param {number} start @param {number} end @param {boolean} [counterclockwise]
   */
  ellipse(x, y, radiusX, radiusY, rotation, start, end, counterclockwise = false) {
    this.data.push(ELLIPSE, x, y, radiusX, radiusY, rotation, start, end, counterclockwise ? 1 : 0)
    return this
  }

  /** @param {number} x @param {number} y @param {number} w @param {number} h */
  rect(x, y, w, h) {
    this.data.push(RECT, x, y, w, h)
    return this
  }

  /**
   * @param {number} x @param {number} y @param {number} w @param {number} h
   * @param {number | number[]} [radii] One radius, or [top left, top right, bottom right, bottom left].
   */
  roundRect(x, y, w, h, radii = 0) {
    const r = typeof radii === 'number' ? [radii, radii, radii, radii] : expandRadii(radii)
    this.data.push(ROUND_RECT, x, y, w, h, r[0], r[1], r[2], r[3])
    return this
  }

  closePath() {
    this.data.push(CLOSE)
    return this
  }

  /** Replays the commands onto a Path2D or a canvas 2D context. @param {PathTarget} target */
  replay(target) {
    const d = this.data
    for (let i = 0; i < d.length; ) {
      switch (d[i]) {
        case MOVE: target.moveTo(d[i + 1], d[i + 2]); break
        case LINE: target.lineTo(d[i + 1], d[i + 2]); break
        case CUBIC: target.bezierCurveTo(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6]); break
        case QUAD: target.quadraticCurveTo(d[i + 1], d[i + 2], d[i + 3], d[i + 4]); break
        case ARC: target.arc(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6] === 1); break
        case ARC_TO: target.arcTo(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5]); break
        case ELLIPSE: target.ellipse(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6], d[i + 7], d[i + 8] === 1); break
        case RECT: target.rect(d[i + 1], d[i + 2], d[i + 3], d[i + 4]); break
        case ROUND_RECT: target.roundRect(d[i + 1], d[i + 2], d[i + 3], d[i + 4], [d[i + 5], d[i + 6], d[i + 7], d[i + 8]]); break
        case CLOSE: target.closePath(); break
      }
      i += 1 + ARGS[d[i]]
    }
  }
}

const TAU = Math.PI * 2

/** @param {number} v */
const num = v => String(Math.round(v * 1e4) / 1e4)

/**
 * SVG path data that draws the same as the canvas commands, including the canvas rules for arcs (a line joins the
 * current point to the arc start) and for rects (a new subpath starts at x, y afterwards).
 * @param {Path} path
 */
export function toSVG(path) {
  const d = path.data
  /** @type {string[]} */
  const out = []
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let has = false
  /** @param {string} cmd @param {...number} v */
  const emit = (cmd, ...v) => out.push(cmd + v.map(num).join(' '))
  /** @param {number} x @param {number} y */
  const moveTo = (x, y) => {
    emit('M', x, y)
    cx = sx = x
    cy = sy = y
    has = true
  }
  /** @param {number} x @param {number} y */
  const lineTo = (x, y) => {
    if (!has) return moveTo(x, y)
    emit('L', x, y)
    cx = x
    cy = y
  }
  /**
   * @param {number} ox @param {number} oy @param {number} rx @param {number} ry @param {number} rot
   * @param {number} a0 @param {number} a1 @param {boolean} ccw
   */
  const arc = (ox, oy, rx, ry, rot, a0, a1, ccw) => {
    let delta = a1 - a0
    if (!ccw) delta = delta >= TAU ? TAU : ((delta % TAU) + TAU) % TAU
    else delta = delta <= -TAU ? -TAU : -((((-delta) % TAU) + TAU) % TAU)
    const cr = Math.cos(rot)
    const sr = Math.sin(rot)
    /** @param {number} a */
    const point = a => [ox + rx * Math.cos(a) * cr - ry * Math.sin(a) * sr, oy + rx * Math.cos(a) * sr + ry * Math.sin(a) * cr]
    const [x0, y0] = point(a0)
    lineTo(x0, y0)
    if (delta === 0) return
    const sweep = delta > 0 ? 1 : 0
    const deg = (rot * 180) / Math.PI
    // SVG cannot draw a full turn in one arc, so a whole circle is two halves.
    const pieces = Math.abs(delta) >= TAU - 1e-9 ? 2 : 1
    for (let k = 1; k <= pieces; k++) {
      const [x, y] = point(a0 + (delta * k) / pieces)
      emit('A', rx, ry, deg, Math.abs(delta / pieces) > Math.PI ? 1 : 0, sweep, x, y)
      cx = x
      cy = y
    }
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
        emit('C', d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4], d[a + 5])
        cx = d[a + 4]
        cy = d[a + 5]
        break
      case QUAD:
        if (!has) moveTo(d[a], d[a + 1])
        emit('Q', d[a], d[a + 1], d[a + 2], d[a + 3])
        cx = d[a + 2]
        cy = d[a + 3]
        break
      case ARC:
        arc(d[a], d[a + 1], d[a + 2], d[a + 2], 0, d[a + 3], d[a + 4], d[a + 5] === 1)
        break
      case ELLIPSE:
        arc(d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4], d[a + 5], d[a + 6], d[a + 7] === 1)
        break
      case ARC_TO: {
        const [x1, y1, x2, y2, r] = [d[a], d[a + 1], d[a + 2], d[a + 3], d[a + 4]]
        if (!has) {
          moveTo(x1, y1)
          break
        }
        const v0x = cx - x1
        const v0y = cy - y1
        const v2x = x2 - x1
        const v2y = y2 - y1
        const l0 = Math.hypot(v0x, v0y)
        const l2 = Math.hypot(v2x, v2y)
        const cross = v0x * v2y - v0y * v2x
        if (r === 0 || l0 === 0 || l2 === 0 || Math.abs(cross) < 1e-12) {
          lineTo(x1, y1)
          break
        }
        const angle = Math.acos(Math.max(-1, Math.min(1, (v0x * v2x + v0y * v2y) / (l0 * l2))))
        const reach = r / Math.tan(angle / 2)
        lineTo(x1 + (v0x / l0) * reach, y1 + (v0y / l0) * reach)
        const ex = x1 + (v2x / l2) * reach
        const ey = y1 + (v2y / l2) * reach
        emit('A', r, r, 0, 0, cross < 0 ? 1 : 0, ex, ey)
        cx = ex
        cy = ey
        break
      }
      case RECT: {
        const [x, y, w, h] = [d[a], d[a + 1], d[a + 2], d[a + 3]]
        moveTo(x, y)
        emit('h', w)
        emit('v', h)
        emit('h', -w)
        out.push('Z')
        break
      }
      case ROUND_RECT: {
        const [x, y, w, h] = [d[a], d[a + 1], d[a + 2], d[a + 3]]
        let [r0, r1, r2, r3] = [d[a + 4], d[a + 5], d[a + 6], d[a + 7]]
        // Like canvas, shrink all radii together when neighbours would overlap.
        const f = Math.min(1, w / (r0 + r1 || 1), h / (r1 + r2 || 1), w / (r2 + r3 || 1), h / (r3 + r0 || 1))
        r0 *= f
        r1 *= f
        r2 *= f
        r3 *= f
        moveTo(x + r0, y)
        emit('H', x + w - r1)
        if (r1) emit('A', r1, r1, 0, 0, 1, x + w, y + r1)
        emit('V', y + h - r2)
        if (r2) emit('A', r2, r2, 0, 0, 1, x + w - r2, y + h)
        emit('H', x + r3)
        if (r3) emit('A', r3, r3, 0, 0, 1, x, y + h - r3)
        emit('V', y + r0)
        if (r0) emit('A', r0, r0, 0, 0, 1, x + r0, y)
        out.push('Z')
        moveTo(x, y)
        break
      }
      case CLOSE:
        out.push('Z')
        cx = sx
        cy = sy
        break
    }
  }
  return out.join('')
}

/** CSS-style radii lists: one value for all corners, two for diagonals, three or four per corner. @param {number[]} r */
function expandRadii(r) {
  if (r.length === 1) return [r[0], r[0], r[0], r[0]]
  if (r.length === 2) return [r[0], r[1], r[0], r[1]]
  if (r.length === 3) return [r[0], r[1], r[2], r[1]]
  if (r.length === 4) return r
  throw new RangeError(`roundRect: radii must have 1 to 4 values, got ${r.length}`)
}

/**
 * The bounds of a path's points and control points, which hold the whole curve.
 * @param {Path} path
 * @returns {[number, number, number, number] | null}
 */
export function pathBounds(path) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  const add = (/** @type {number} */ x, /** @type {number} */ y) => {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  const round = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ r) => {
    add(x - r, y - r)
    add(x + r, y + r)
  }
  path.replay({
    moveTo: add,
    lineTo: add,
    bezierCurveTo: (ax, ay, bx, by, x, y) => (add(ax, ay), add(bx, by), add(x, y)),
    quadraticCurveTo: (ax, ay, x, y) => (add(ax, ay), add(x, y)),
    arc: (x, y, r) => round(x, y, r),
    arcTo: (ax, ay, bx, by) => (add(ax, ay), add(bx, by)),
    ellipse: (x, y, rx, ry) => round(x, y, Math.max(rx, ry)),
    rect: (x, y, w, h) => (add(x, y), add(x + w, y + h)),
    roundRect: (x, y, w, h) => (add(x, y), add(x + w, y + h)),
    closePath: () => {},
  })
  return x0 <= x1 ? [x0, y0, x1, y1] : null
}

/** Starts an empty path. */
export const path = () => new Path()
