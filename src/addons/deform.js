// Shape deformers for vector art: keyforms that interpolate shapes over params as Live2D does, blend shapes, lattice
// warps, and skinning that bends paths with rig bones. Paths move by their points, so they stay sharp at any size.
import { at } from '../core/math.js'
import { Path, MOVE, LINE, CUBIC, CLOSE, ARGS } from '../core/path.js'
import { toCurves } from './path.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */

/**
 * What keyforms, blend shapes and the shape track type interpolate: numbers, arrays of numbers, paths with the same
 * commands in the same order, or plain objects of these.
 * @typedef {number | readonly number[] | Path | { [key: string]: Shape }} Shape
 */

/**
 * Sums shapes scaled by weights. Weights here always add up to 1, so path opcodes are copied, not summed.
 * @param {readonly any[]} values
 * @param {readonly number[]} weights
 * @param {string} where
 * @returns {any}
 */
function combine(values, weights, where) {
  const first = values[0]
  if (typeof first === 'number') {
    let sum = 0
    for (let i = 0; i < values.length; i++) sum += weights[i] * values[i]
    return sum
  }
  if (first instanceof Path) {
    const d0 = first.data
    for (const v of values) {
      if (!(v instanceof Path) || v.data.length !== d0.length) {
        throw new TypeError(`${where}: paths must have the same commands in the same order to blend`)
      }
    }
    const data = new Array(d0.length)
    for (let j = 0; j < d0.length; j += 1 + ARGS[d0[j]]) {
      data[j] = d0[j]
      for (const v of values) if (v.data[j] !== d0[j]) throw new TypeError(`${where}: paths must have the same commands in the same order to blend`)
      for (let a = j + 1; a <= j + ARGS[d0[j]]; a++) {
        let sum = 0
        for (let i = 0; i < values.length; i++) sum += weights[i] * values[i].data[a]
        data[a] = sum
      }
    }
    const out = new Path()
    out.data = data
    return out
  }
  if (Array.isArray(first) || ArrayBuffer.isView(first)) {
    const n = /** @type {ArrayLike<number>} */ (first).length
    for (const v of values) if (v.length !== n) throw new TypeError(`${where}: arrays of length ${n} and ${v.length} cannot blend`)
    const out = new Array(n)
    for (let j = 0; j < n; j++) {
      let sum = 0
      for (let i = 0; i < values.length; i++) sum += weights[i] * values[i][j]
      out[j] = sum
    }
    return out
  }
  if (first !== null && typeof first === 'object') {
    /** @type {Record<string, any>} */
    const out = {}
    for (const key of Object.keys(first)) {
      out[key] = combine(values.map(v => {
        if (v === null || typeof v !== 'object' || !(key in v)) throw new TypeError(`${where}: every shape must have "${key}"`)
        return v[key]
      }), weights, where)
    }
    return out
  }
  throw new TypeError(`${where}: can only blend numbers, arrays of numbers, paths and objects of these, got ${typeof first}`)
}

/**
 * Keeps the last result, for Values that several props read at the same time.
 * @template T
 * @param {(t: number) => T} fn
 * @returns {(t: number) => T}
 */
function memo(fn) {
  let lastT = NaN
  /** @type {T} */
  let last
  return t => {
    if (t !== lastT) {
      last = fn(t)
      lastT = t
    }
    return last
  }
}

/**
 * A track type for shapes: track(keys, { type: shapeType }) tweens paths point by point, or whole objects of numbers
 * and paths, so a shape can morph between drawings with the same commands.
 * @type {import('../core/track.js').ValueType<any>}
 */
export const shapeType = Object.freeze({
  mix: (/** @type {any} */ a, /** @type {any} */ b, /** @type {number} */ k) => combine([a, b], [1 - k, k], 'shapeType'),
})

/**
 * A keyform: shapes stored at key values of one or more inputs, such as Live2D's AngleX and AngleY params, blended
 * linearly across the grid of keys for the inputs' current values. Inputs past the outer keys hold the edge shape.
 * @param {Value<number> | ReadonlyArray<Value<number>>} inputs One input, or one per grid axis.
 * @param {ReadonlyArray<[number | readonly number[], any]>} keys [key value, shape] pairs, with one key value per
 *   input. With several inputs every combination of key values must be given.
 * @returns {(t: number) => any}
 */
export function keyform(inputs, keys) {
  const axes = Array.isArray(inputs) ? inputs : [inputs]
  const d = axes.length
  if (!Array.isArray(keys) || keys.length === 0) throw new TypeError('keyform: give a list of [key value, shape] pairs')
  const entries = keys.map(([coords, value], i) => {
    const c = typeof coords === 'number' ? [coords] : [...coords]
    if (c.length !== d || !c.every(Number.isFinite)) throw new TypeError(`keyform: key ${i} needs ${d} key value${d === 1 ? '' : 's'}, one per input`)
    return { c, value }
  })
  const axisValues = Array.from({ length: d }, (_, k) => [...new Set(entries.map(e => e.c[k]))].sort((p, q) => p - q))
  const strides = new Array(d)
  let size = 1
  for (let k = d - 1; k >= 0; k--) {
    strides[k] = size
    size *= axisValues[k].length
  }
  const grid = new Array(size)
  for (const { c, value } of entries) {
    const slot = c.reduce((sum, v, k) => sum + axisValues[k].indexOf(v) * strides[k], 0)
    if (grid[slot] !== undefined) throw new RangeError(`keyform: key ${c.join(', ')} is given twice`)
    grid[slot] = value
  }
  const missing = grid.length - entries.length
  if (missing > 0) throw new RangeError(`keyform: ${missing} key combination${missing === 1 ? ' is' : 's are'} missing; give a shape for every combination of key values`)

  return memo(t => {
    /** @type {number[]} */
    const cell = new Array(d)
    /** @type {number[]} */
    const frac = new Array(d)
    for (let k = 0; k < d; k++) {
      const values = axisValues[k]
      const x = at(axes[k], t)
      const last = values.length - 1
      if (last === 0 || x <= values[0]) [cell[k], frac[k]] = [0, 0]
      else if (x >= values[last]) [cell[k], frac[k]] = [last - 1, 1]
      else {
        let i = 0
        while (values[i + 1] <= x) i++
        cell[k] = i
        frac[k] = (x - values[i]) / (values[i + 1] - values[i])
      }
    }
    const shapes = []
    const weights = []
    for (let corner = 0; corner < 1 << d; corner++) {
      let w = 1
      let slot = 0
      for (let k = 0; k < d; k++) {
        const up = (corner >> k) & 1
        w *= up ? frac[k] : 1 - frac[k]
        slot += (cell[k] + up) * strides[k]
      }
      if (w === 0) continue
      shapes.push(grid[slot])
      weights.push(w)
    }
    return shapes.length === 1 ? shapes[0] : combine(shapes, weights, 'keyform')
  })
}

/**
 * Blend shapes, or morph targets: the base plus each target's difference from it times its weight. Weights may go
 * past 1 or below 0 to exaggerate.
 * @param {Value<any>} base
 * @param {ReadonlyArray<[Value<any>, Value<number>]>} targets [shape, weight] pairs.
 * @returns {(t: number) => any}
 */
export function blendShapes(base, targets) {
  return memo(t => {
    const shapes = [at(base, t)]
    const weights = [1]
    for (const [target, weight] of targets) {
      const w = at(weight, t)
      if (w === 0) continue
      shapes.push(at(target, t))
      weights.push(w)
      weights[0] -= w
    }
    return shapes.length === 1 ? shapes[0] : combine(shapes, weights, 'blendShapes')
  })
}

/** @type {WeakMap<Path, { size: number, curves: Path, slots: Int32Array }>} */
const curveCache = new WeakMap()

/**
 * The path as moves, lines and cubics, with the index of every point's x in its data.
 * @param {Path} path
 */
function pointsOf(path) {
  const hit = curveCache.get(path)
  if (hit && hit.size === path.data.length) return hit
  const curves = toCurves(path)
  /** @type {number[]} */
  const slots = []
  const d = curves.data
  for (let i = 0; i < d.length; i += 1 + ARGS[d[i]]) {
    if (d[i] === MOVE || d[i] === LINE) slots.push(i + 1)
    else if (d[i] === CUBIC) slots.push(i + 1, i + 3, i + 5)
    else if (d[i] !== CLOSE) throw new TypeError('deform: toCurves left a command that is not a move, line, cubic or close')
  }
  const result = { size: path.data.length, curves, slots: Int32Array.from(slots) }
  curveCache.set(path, result)
  return result
}

/**
 * Moves every point of a path, or of a flat [x0, y0, x1, y1, ...] list, through fn.
 * @param {Path | readonly number[]} source
 * @param {(x: number, y: number, k: number) => readonly number[]} fn k counts points from 0.
 * @returns {Path | number[]}
 */
function movePoints(source, fn) {
  if (source instanceof Path) {
    const { curves, slots } = pointsOf(source)
    const data = curves.data.slice()
    for (let k = 0; k < slots.length; k++) {
      const j = slots[k]
      const [x, y] = fn(data[j], data[j + 1], k)
      data[j] = x
      data[j + 1] = y
    }
    const out = new Path()
    out.data = data
    return out
  }
  if (!Array.isArray(source) && !ArrayBuffer.isView(source)) throw new TypeError('deform: the shape must be a path or a flat list of x, y numbers')
  const out = new Array(source.length)
  for (let j = 0, k = 0; j < source.length; j += 2, k++) {
    const [x, y] = fn(source[j], source[j + 1], k)
    out[j] = x
    out[j + 1] = y
  }
  return out
}

/**
 * @typedef {object} Lattice
 * @property {readonly [number, number, number, number]} box x, y, w, h of the area the lattice covers at rest.
 * @property {number} columns Cells across.
 * @property {number} rows Cells down.
 * @property {readonly number[]} rest The (columns + 1) * (rows + 1) points at rest, row by row, as x, y pairs.
 * @property {(fn: (x: number, y: number, u: number, v: number) => readonly number[]) => number[]} map A moved copy of
 *   the rest points; u and v run 0..1 across and down the box.
 */

/**
 * A lattice for warp(): a grid of points over a box, like a Live2D warp deformer or a free-form deformer.
 * @param {{ box: readonly [number, number, number, number], columns?: number, rows?: number }} options columns and
 *   rows (cells, default 2) set how finely the warp can bend.
 * @returns {Lattice}
 */
export function lattice({ box, columns = 2, rows = 2 }) {
  if (!Array.isArray(box) || box.length !== 4 || !(box[2] > 0) || !(box[3] > 0)) throw new TypeError('lattice: box must be [x, y, w, h] with w and h above 0')
  if (!(Number.isInteger(columns) && columns > 0 && Number.isInteger(rows) && rows > 0)) throw new RangeError('lattice: columns and rows must be whole numbers above 0')
  const [bx, by, bw, bh] = box
  /** @type {number[]} */
  const rest = []
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) rest.push(bx + (bw * i) / columns, by + (bh * j) / rows)
  return Object.freeze({
    box: /** @type {readonly [number, number, number, number]} */ (Object.freeze([bx, by, bw, bh])),
    columns,
    rows,
    rest: Object.freeze(rest),
    map(fn) {
      /** @type {number[]} */
      const out = []
      for (let j = 0; j <= rows; j++) {
        for (let i = 0; i <= columns; i++) {
          const [x, y] = fn(rest[2 * (j * (columns + 1) + i)], rest[2 * (j * (columns + 1) + i) + 1], i / columns, j / rows)
          out.push(x, y)
        }
      }
      return out
    },
  })
}

/**
 * A grid of triangles over a box, for a mesh node: the points to move, the image places they show, and the
 * triangles. points is a plain [x, y, ...] list, so warp() and skin() bend it like any shape.
 * @param {{ box: readonly [number, number, number, number], columns?: number, rows?: number,
 *   crop?: readonly [number, number, number, number] }} options box is x, y, w, h in node space; columns and rows are
 *   cells (default 8 each); crop is the part of the image shown, in image px, and defaults to the box itself, which
 *   suits an image drawn at its own size from the node's origin.
 */
export function gridMesh({ box, columns = 8, rows = 8, crop = box }) {
  if (!Array.isArray(box) || box.length !== 4 || !(box[2] > 0) || !(box[3] > 0)) throw new TypeError('gridMesh: box must be [x, y, w, h] with w and h above 0')
  if (!Array.isArray(crop) || crop.length !== 4) throw new TypeError('gridMesh: crop must be [x, y, w, h] in image px')
  if (!(Number.isInteger(columns) && columns > 0 && Number.isInteger(rows) && rows > 0)) throw new RangeError('gridMesh: columns and rows must be whole numbers above 0')
  const [bx, by, bw, bh] = box
  const [cx, cy, cw, ch] = crop
  /** @type {number[]} */
  const points = []
  /** @type {number[]} */
  const uvs = []
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      points.push(bx + (bw * i) / columns, by + (bh * j) / rows)
      uvs.push(cx + (cw * i) / columns, cy + (ch * j) / rows)
    }
  }
  /** @type {number[]} */
  const triangles = []
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const a = j * (columns + 1) + i
      const c = a + columns + 1
      // Diagonals alternate like a checkerboard, so the mesh bends the same way to the left and to the right.
      if ((i + j) % 2 === 0) triangles.push(a, a + 1, c + 1, a, c + 1, c)
      else triangles.push(a, a + 1, c, a + 1, c + 1, c)
    }
  }
  return Object.freeze({ points: Object.freeze(points), uvs: Object.freeze(uvs), triangles: Object.freeze(triangles) })
}

/**
 * Warps a shape through a lattice: each point keeps its place within its cell while the cell's corners move to
 * `points`. Points outside the box follow the nearest edge cells.
 * @param {Value<Path | readonly number[]>} source
 * @param {Lattice} grid
 * @param {Value<readonly number[]>} points The lattice's points now, as from grid.map() or a keyform of such lists.
 * @returns {(t: number) => any}
 */
export function warp(source, grid, points) {
  const { columns, rows } = grid
  const [bx, by, bw, bh] = grid.box
  const across = columns + 1
  return memo(t => {
    const p = at(points, t)
    if (p.length !== grid.rest.length) throw new RangeError(`warp: the lattice has ${grid.rest.length / 2} points, got ${p.length / 2}`)
    return movePoints(at(source, t), (x, y) => {
      const u = ((x - bx) / bw) * columns
      const v = ((y - by) / bh) * rows
      const i = Math.min(Math.max(Math.floor(u), 0), columns - 1)
      const j = Math.min(Math.max(Math.floor(v), 0), rows - 1)
      const fu = u - i
      const fv = v - j
      const a = 2 * (j * across + i)
      const b = a + 2
      const c = a + 2 * across
      const d = c + 2
      const w00 = (1 - fu) * (1 - fv)
      const w10 = fu * (1 - fv)
      const w01 = (1 - fu) * fv
      const w11 = fu * fv
      return [w00 * p[a] + w10 * p[b] + w01 * p[c] + w11 * p[d], w00 * p[a + 1] + w10 * p[b + 1] + w01 * p[c + 1] + w11 * p[d + 1]]
    })
  })
}

/**
 * Skinning: bends a shape drawn in the rig's rest pose with the rig's bones. Each point follows the bones near it,
 * weighted by distance to each bone's segment at `bindAt`, so joints bend smoothly instead of breaking.
 * @param {Path | readonly number[]} source The shape in rig space, as it sits in the pose at `bindAt`.
 * @param {import('./rig.js').Rig} r
 * @param {{ bones?: readonly string[], bindAt?: number, falloff?: number }} [options] bones defaults to every bone,
 *   bindAt to 0, and falloff (px) sets how far a bone's pull reaches before its neighbours take over (default 30).
 * @returns {(t: number) => any}
 */
export function skin(source, r, { bones = r.bones, bindAt = 0, falloff = 30 } = {}) {
  if (!(falloff > 0)) throw new RangeError(`skin: falloff must be above 0, got ${falloff}`)
  const matrices = bones.map(name => r.matrix(name))
  /** @type {{ inverse: number[][], weights: { bone: number, w: number }[][] } | null} */
  let bound = null

  const bind = () => {
    const inverse = matrices.map(m => invert(m(bindAt)))
    const segments = bones.map(name => [...r.point(name)(bindAt), ...r.tip(name)(bindAt)])
    /** @type {{ bone: number, w: number }[][]} */
    const weights = []
    movePoints(source, (x, y) => {
      const distances = segments.map(([x0, y0, x1, y1]) => segmentDistance(x, y, x0, y0, x1, y1))
      let list = distances.map((dist, bone) => ({ bone, w: Math.exp(-((dist / falloff) ** 2)) })).filter(e => e.w > 1e-4)
      if (list.length === 0) list = [{ bone: distances.indexOf(Math.min(...distances)), w: 1 }]
      const total = list.reduce((sum, e) => sum + e.w, 0)
      weights.push(list.map(e => ({ bone: e.bone, w: e.w / total })))
      return [x, y]
    })
    return { inverse, weights }
  }

  return memo(t => {
    bound ??= bind()
    const { inverse, weights } = bound
    const moves = matrices.map((m, i) => multiply(m(t), inverse[i]))
    return movePoints(source, (x, y, k) => {
      let nx = 0
      let ny = 0
      for (const { bone, w } of weights[k]) {
        const M = moves[bone]
        nx += w * (M[0] * x + M[2] * y + M[4])
        ny += w * (M[1] * x + M[3] * y + M[5])
      }
      return [nx, ny]
    })
  })
}

/** @param {number} px @param {number} py @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
function segmentDistance(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0
  const dy = y1 - y0
  const length2 = dx * dx + dy * dy
  const k = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - x0) * dx + (py - y0) * dy) / length2))
  return Math.hypot(px - (x0 + k * dx), py - (y0 + k * dy))
}

/** @param {readonly number[]} m @returns {number[]} */
function invert(m) {
  const [a, b, c, d, e, f] = m
  const det = a * d - b * c
  if (det === 0) throw new RangeError('skin: a bone is scaled to nothing in the bind pose, so points cannot be bound to it')
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

/** @param {readonly number[]} p @param {readonly number[]} q @returns {number[]} */
function multiply(p, q) {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ]
}
