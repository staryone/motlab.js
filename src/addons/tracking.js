// Tracking data as Values, so animation sticks to footage: points, planes, mattes and 3D cameras from a JSON track
// file ({ width, height, fps, times, tracks }). Reading is pure, so it runs anywhere a scene does, and a value at
// time t never depends on what was asked before.

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/** @typedef {[number, number]} Point */
/** @typedef {[Point, Point, Point, Point]} Quad Corners clockwise from the top left. */

/** @typedef {[number, number, number, number, number, number, number, number, number]} Matrix3 Row by row. */

/** @param {Matrix3} a @param {Matrix3} b @returns {Matrix3} */
const mul = (a, b) => /** @type {Matrix3} */ ([0, 1, 2].flatMap(r => [0, 1, 2].map(c => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c])))

/**
 * The inverse of a 3 by 3 matrix.
 * @param {Matrix3} m
 * @returns {Matrix3}
 */
export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = f * g - d * i
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-12) throw new RangeError('homography: the corners are in a line, so no plane maps onto them')
  return /** @type {Matrix3} */ ([A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det))
}

/**
 * The homography from the unit square, (0, 0) (1, 0) (1, 1) (0, 1), to four corners (Heckbert's closed form).
 * @param {Quad} q
 * @returns {Matrix3}
 */
function squareTo(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q
  const sx = x0 - x1 + x2 - x3
  const sy = y0 - y1 + y2 - y3
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1]
  const dx1 = x1 - x2
  const dx2 = x3 - x2
  const dy1 = y1 - y2
  const dy2 = y3 - y2
  const den = dx1 * dy2 - dx2 * dy1
  if (Math.abs(den) < 1e-12) throw new RangeError('homography: the corners are in a line, so no plane maps onto them')
  const g = (sx * dy2 - dx2 * sy) / den
  const h = (dx1 * sy - sx * dy1) / den
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1]
}

/**
 * The homography taking four corners `from` onto four corners `to`: the perspective map of a flat picture.
 * @param {Quad} from @param {Quad} to
 * @returns {Matrix3}
 */
export const homography = (from, to) => mul(squareTo(to), invert3(squareTo(from)))

/**
 * A point through a homography.
 * @param {Matrix3} m @param {number} x @param {number} y
 * @returns {Point}
 */
export function applyHomography(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8]
  if (Math.abs(w) < 1e-12) throw new RangeError('applyHomography: point lies on the vanishing line')
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]
}

/**
 * The corners of a w by h box at (x, y), its `anchor` there (0.5, 0.5 is the middle), turned by `angle` degrees and
 * scaled.
 * @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {{ angle?: number, scale?: number, anchor?: Point }} [options]
 * @returns {Quad}
 */
export function quad(x, y, w, h, { angle = 0, scale = 1, anchor = [0.5, 0.5] } = {}) {
  const c = Math.cos((angle * Math.PI) / 180) * scale
  const s = Math.sin((angle * Math.PI) / 180) * scale
  return /** @type {Quad} */ ([[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
    const dx = (u - anchor[0]) * w
    const dy = (v - anchor[1]) * h
    return [x + dx * c - dy * s, y + dx * s + dy * c]
  }))
}

/**
 * The same corners with each edge moved outward by d px (inward when d < 0), so a picture laid on a tracked screen
 * reaches under its bezel and no sliver of the old screen shows at the edge.
 * @param {Quad} q @param {number} d
 * @returns {Quad}
 */
export function grow(q, d) {
  const n = q.length
  const area = q.reduce((a, p, i) => a + p[0] * q[(i + 1) % n][1] - q[(i + 1) % n][0] * p[1], 0)
  const side = Math.sign(area) || 1
  const lines = q.map((p, i) => {
    const r = q[(i + 1) % n]
    const dx = r[0] - p[0]
    const dy = r[1] - p[1]
    const l = Math.hypot(dx, dy) || 1
    return { x: p[0] + (dy / l) * side * d, y: p[1] - (dx / l) * side * d, dx, dy }
  })
  return /** @type {Quad} */ (q.map((_, i) => {
    const a = lines[(i + n - 1) % n]
    const b = lines[i]
    const den = a.dx * b.dy - a.dy * b.dx
    if (Math.abs(den) < 1e-9) return [b.x, b.y]
    const k = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / den
    return [a.x + a.dx * k, a.y + a.dy * k]
  }))
}

const KEY = /** @type {Record<string, string>} */ ({ plane: 'corners', points: 'points', camera: 'matrix', camera3d: 'matrix' })

/**
 * @typedef {object} TrackOptions
 * @property {Value<readonly [number, number, number, number]>} [fit] Where the clip is drawn in the scene, [x, y, w, h]:
 *   turns clip px into scene px. Without it values stay in clip px.
 * @property {Value<number>} [time] The time in the clip for the node's time t, when the clip does not start at 0.
 * @property {'hold' | 'blend'} [mode] 'hold' (default) keeps the value of the frame the footage shows, so it stays on
 *   the picture; 'blend' moves smoothly between frames, for motion blur samples between them.
 */

/**
 * Reads a JSON track file: { width, height, fps, times, tracks: { name: { kind, first, corners | points | matrix,
 * confidence } } }. A frame where a track was lost is filled in between the frames on either side that kept it,
 * rather than copied from the nearest one, so the value does not jump.
 * @param {any} json The parsed file.
 * @param {{ smooth?: number }} [options] smooth, in frames, averages each value with its neighbours (a Gaussian of
 *   that many frames), to calm a jittery track. 0 by default.
 */
export function tracking(json, { smooth = 0 } = {}) {
  if (!json || !Array.isArray(json.times) || json.times.length === 0 || typeof json.tracks !== 'object') {
    throw new TypeError('tracking: pass the parsed track file, with non-empty times and tracks')
  }
  if (!(smooth >= 0)) throw new RangeError(`tracking: smooth must be 0 or more frames, got ${smooth}`)
  const times = /** @type {number[]} */ (json.times)
  const width = Number(json.width)
  const height = Number(json.height)
  if (!(width > 0 && height > 0)) throw new RangeError(`tracking: width and height must be above 0, got ${width} by ${height}`)
  /** @type {Map<string, { kind: string, first: number, values: (number[] | null)[], confidence: number[], raw: any }>} */
  const tracks = new Map()

  /** @param {string} name */
  function get(name) {
    let t = tracks.get(name)
    if (t) return t
    const raw = json.tracks[name]
    if (!raw) throw new RangeError(`tracking: no track "${name}"; the file has ${Object.keys(json.tracks).join(', ')}`)
    const list = /** @type {(number[] | null)[]} */ (KEY[raw.kind] ? raw[KEY[raw.kind]] ?? [] : [])
    t = { kind: raw.kind, first: raw.first ?? 0, values: smoothed(filled(list), smooth), confidence: raw.confidence ?? [], raw }
    tracks.set(name, t)
    return t
  }

  /** The frame shown at clip time t: the last one whose time is not after it. @param {number} t */
  function frameOf(t) {
    let lo = 0
    let hi = times.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (times[mid] <= t + 1e-6) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /**
   * A track's numbers at clip time t, held or blended.
   * @param {string} name @param {number} t @param {'hold' | 'blend'} mode
   */
  function raw(name, t, mode) {
    const track = get(name)
    const n = track.values.length
    if (n === 0) throw new RangeError(`tracking: track "${name}" has no frames`)
    const f = frameOf(t)
    const k = Math.min(n - 1, Math.max(0, f - track.first))
    const v = track.values[k]
    if (!v) throw new RangeError(`tracking: track "${name}" has no valid frames`)
    if (mode === 'hold' || k + 1 >= n || f + 1 >= times.length || f < track.first) return v
    const span = times[f + 1] - times[f]
    const u = span > 0 ? Math.min(1, Math.max(0, (t - times[f]) / span)) : 0
    const w = /** @type {number[]} */ (track.values[k + 1])
    return v.map((x, i) => x + (w[i] - x) * u)
  }

  /** @param {TrackOptions} o @param {number} t */
  const clipTime = (o, t) => (o.time === undefined ? t : typeof o.time === 'function' ? o.time(t) : o.time)
  /** @param {TrackOptions} o @param {number} t @param {number} x @param {number} y @returns {Point} */
  const toScene = (o, t, x, y) => {
    const fit = typeof o.fit === 'function' ? o.fit(t) : o.fit
    if (!fit) return [x, y]
    return [fit[0] + (x * fit[2]) / width, fit[1] + (y * fit[3]) / height]
  }
  /** @param {number[]} v @returns {Point[]} */
  const pairs = v => Array.from({ length: v.length >> 1 }, (_, i) => /** @type {Point} */ ([v[2 * i], v[2 * i + 1]]))

  /**
   * The homography from a points or plane track's first frame to clip time t, in clip px. Points give a move, or with
   * two of them a move, turn and scale.
   * @param {string} name @param {number} t @param {'hold' | 'blend'} mode
   * @returns {Matrix3}
   */
  function moved(name, t, mode) {
    const track = get(name)
    const now = raw(name, t, mode)
    if (track.kind === 'camera') return /** @type {Matrix3} */ (now.slice(0, 9))
    const first = /** @type {number[]} */ (track.values[0])
    if (track.kind === 'plane') return homography(/** @type {Quad} */ (pairs(first)), /** @type {Quad} */ (pairs(now)))
    const [a, b] = [pairs(first), pairs(now)]
    if (a.length < 2) return [1, 0, b[0][0] - a[0][0], 0, 1, b[0][1] - a[0][1], 0, 0, 1]
    const ax = a[1][0] - a[0][0]
    const ay = a[1][1] - a[0][1]
    const aLen = Math.hypot(ax, ay)
    if (aLen < 1e-9) return [1, 0, b[0][0] - a[0][0], 0, 1, b[0][1] - a[0][1], 0, 0, 1]
    const bx = b[1][0] - b[0][0]
    const by = b[1][1] - b[0][1]
    const k = Math.hypot(bx, by) / aLen
    const th = Math.atan2(by, bx) - Math.atan2(ay, ax)
    const c = k * Math.cos(th)
    const s = k * Math.sin(th)
    return [c, -s, b[0][0] - c * a[0][0] + s * a[0][1], s, c, b[0][1] - s * a[0][0] - c * a[0][1], 0, 0, 1]
  }

  return Object.freeze({
    width,
    height,
    fps: Number(json.fps),
    times,
    names: Object.keys(json.tracks),
    /** The frame shown at clip time t. @param {number} t */
    frame: frameOf,
    /**
     * A tracked point as a Value: [x, y] at t.
     * @param {string} name @param {number} [index] Which point of a points track, 0 by default.
     * @param {TrackOptions} [o]
     */
    point(name, index = 0, o = {}) {
      return (/** @type {number} */ t) => {
        const v = raw(name, clipTime(o, t), o.mode ?? 'hold')
        if (2 * index + 1 >= v.length) throw new RangeError(`tracking: track "${name}" has no point ${index}`)
        return toScene(o, t, v[2 * index], v[2 * index + 1])
      }
    },
    /**
     * A tracked plane's corners as a Value, clockwise from the top left, for cornerPin(): grow (px) pushes the edges out.
     * @param {string} name @param {TrackOptions & { grow?: number }} [o]
     * @returns {(t: number) => Quad}
     */
    plane(name, o = {}) {
      return t => {
        const q = /** @type {Quad} */ (pairs(raw(name, clipTime(o, t), o.mode ?? 'hold')).map(([x, y]) => toScene(o, t, x, y)))
        return o.grow ? grow(q, o.grow) : q
      }
    },
    /**
     * Points given in the track's first frame, in clip px, carried to where the track has moved them by t: a label
     * beside a tracked screen, a mark on a wall.
     * @param {string} name @param {ReadonlyArray<Point>} points @param {TrackOptions} [o]
     * @returns {(t: number) => Point[]}
     */
    carry(name, points, o = {}) {
      return t => {
        const m = moved(name, clipTime(o, t), o.mode ?? 'hold')
        return points.map(([x, y]) => {
          const [px, py] = applyHomography(m, x, y)
          return toScene(o, t, px, py)
        })
      }
    },
    /**
     * Props that make a group follow a points or plane track: x and y at its first point (a plane's middle), and the
     * turn and scale since the first frame. Spread them into a group: group({ ...t.follow('logo', { fit }) }, [...]).
     * @param {string} name @param {TrackOptions} [o]
     */
    follow(name, o = {}) {
      /** @type {Map<number, { x: number, y: number, rotation: number, scale: number }>} */
      const cache = new Map()
      /** @param {number} t */
      const pose = t => {
        let hit = cache.get(t)
        if (hit) return hit
        const ct = clipTime(o, t)
        const mode = o.mode ?? 'hold'
        const v = raw(name, ct, mode)
        const track = get(name)
        const first = /** @type {number[]} */ (track.values[0])
        const anchor = track.kind === 'plane' ? pairs(v).reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]) : [v[0], v[1]]
        const firstAnchor = track.kind === 'plane' ? pairs(first).reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]) : [first[0], first[1]]
        const m = moved(name, ct, mode)
        const fit = typeof o.fit === 'function' ? o.fit(t) : o.fit
        const [sx, sy] = fit ? [fit[2] / width, fit[3] / height] : [1, 1]
        const [x, y] = toScene(o, t, anchor[0], anchor[1])
        // Measure rotation and area scale from the local Jacobian at the anchor, so perspective planes scale accurately.
        const p0 = applyHomography(m, firstAnchor[0], firstAnchor[1])
        const px = applyHomography(m, firstAnchor[0] + 1, firstAnchor[1])
        const py = applyHomography(m, firstAnchor[0], firstAnchor[1] + 1)
        const [ux, uy] = [px[0] - p0[0], px[1] - p0[1]]
        const [vx, vy] = [py[0] - p0[0], py[1] - p0[1]]
        hit = { x, y, rotation: (Math.atan2(uy * sy, ux * sx) * 180) / Math.PI, scale: Math.sqrt(Math.abs(ux * vy - uy * vx)) }
        if (cache.size > 64) cache.clear()
        cache.set(t, hit)
        return hit
      }
      return {
        x: (/** @type {number} */ t) => pose(t).x,
        y: (/** @type {number} */ t) => pose(t).y,
        rotation: (/** @type {number} */ t) => pose(t).rotation,
        scale: (/** @type {number} */ t) => pose(t).scale,
      }
    },
    /**
     * How sure the tracker was at the frame shown, 0 to 1, as a Value; 0 where it lost the track.
     * @param {string} name @param {TrackOptions} [o]
     */
    confidence(name, o = {}) {
      return (/** @type {number} */ t) => {
        const track = get(name)
        return track.confidence[frameOf(clipTime(o, t)) - track.first] ?? 0
      }
    },
    /**
     * A tracked matte video: its file path and a Value of the time in that video for clip time t. Put the file in the
     * scene's assets.videos and use a video node as a group's luma matte.
     * @param {string} name @param {TrackOptions} [o]
     */
    matte(name, o = {}) {
      const track = get(name)
      if (track.kind !== 'matte') throw new RangeError(`tracking: "${name}" is a ${track.kind} track, not a matte`)
      const n = Math.max(1, track.confidence.length)
      const rate = Number(track.raw.rate) || Number(json.fps)
      if (!(rate > 0)) throw new RangeError(`tracking: matte "${name}" needs a positive frame rate, got ${rate}`)
      return {
        file: String(track.raw.file),
        time: (/** @type {number} */ t) => (Math.min(Math.max(frameOf(clipTime(o, t)) - track.first, 0), n - 1) + 0.5) / rate,
      }
    },
    /**
     * A solved 3D camera track as a Value: its world matrix (16 numbers, column by column, as three.js's
     * Matrix4.fromArray reads it) and vertical field of view in degrees, for a three.js layer over the shot.
     * @param {string} name @param {TrackOptions} [o]
     * @returns {(t: number) => { matrix: number[], fov: number, aspect: number }}
     */
    camera(name, o = {}) {
      const track = get(name)
      if (track.kind !== 'camera3d') throw new RangeError(`tracking: "${name}" is a ${track.kind} track, not a 3D camera`)
      return t => ({ matrix: raw(name, clipTime(o, t), o.mode ?? 'hold'), fov: Number(track.raw.fov), aspect: width / height })
    },
  })
}

/**
 * Fills frames where a track was lost (null) by blending the nearest kept frames on either side, and holds the ends.
 * @param {(number[] | null)[]} list
 * @returns {(number[] | null)[]}
 */
function filled(list) {
  const out = list.slice()
  let last = -1
  for (let i = 0; i < out.length; i++) {
    if (!out[i]) continue
    if (last < 0) for (let j = 0; j < i; j++) out[j] = out[i]
    else if (i - last > 1) {
      const a = /** @type {number[]} */ (out[last])
      const b = /** @type {number[]} */ (out[i])
      for (let j = last + 1; j < i; j++) {
        const u = (j - last) / (i - last)
        out[j] = a.map((v, k) => v + (b[k] - v) * u)
      }
    }
    last = i
  }
  if (last >= 0) for (let j = last + 1; j < out.length; j++) out[j] = out[last]
  return out
}

/**
 * Each frame averaged with its neighbours by a Gaussian of `sigma` frames, ends handled by weighting what exists.
 * @param {(number[] | null)[]} list @param {number} sigma
 */
function smoothed(list, sigma) {
  if (!(sigma > 0) || list.length < 2 || !list[0]) return list
  const reach = Math.ceil(sigma * 3)
  const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-(((i - reach) / sigma) ** 2) / 2))
  return list.map((_, i) => {
    const size = /** @type {number[]} */ (list[i]).length
    const sum = new Array(size).fill(0)
    let total = 0
    for (let j = -reach; j <= reach; j++) {
      const v = list[i + j]
      if (!v) continue
      const w = weights[j + reach]
      for (let k = 0; k < size; k++) sum[k] += v[k] * w
      total += w
    }
    return sum.map(v => v / total)
  })
}
