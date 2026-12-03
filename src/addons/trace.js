// Scanned line art to vector cels, as an ink-and-paint pass does it: the ink is traced into outlines, the closed areas
// between the lines are found, and each area is filled with a palette style. Tracing runs once on pixels and gives
// ordinary paths, so a traced drawing moves, recolours and draws like any other node.
import { path } from '../core/path.js'
import { group, shape } from '../core/nodes.js'
import { parse, toOklab } from './color.js'

/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/** @typedef {import('../core/path.js').Path} Path */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/nodes.js').Node} Node */
/** RGBA pixels row by row from the top left, as ImageData holds them. @typedef {{ width: number, height: number, data: ArrayLike<number> }} Pixels */

/**
 * A closed area between lines.
 * @typedef {object} Region
 * @property {number} id Areas are numbered in reading order of their first pixel, so ids stay put for the same scan.
 * @property {number} area In px.
 * @property {[number, number, number, number]} box x, y, w, h in px.
 * @property {[number, number]} point A pixel inside it.
 * @property {boolean} outside It reaches the edge of the image, as the paper around a drawing does.
 */

/**
 * @typedef {object} Traced
 * @property {number} width
 * @property {number} height
 * @property {Path} lines The ink as filled outlines, in image px.
 * @property {Readonly<Record<string, Path>>} colorLines Each colour line's outlines by its name, in image px.
 * @property {readonly Region[]} regions
 * @property {(x: number, y: number) => number} regionAt The area under a point, or -1 on a line of ink. A colour line
 *   belongs to the area nearest each of its pixels, since the areas' paint covers it.
 * @property {(areas: ReadonlyArray<number | readonly [number, number]>, options?: { trap?: number }) => Path} fill
 *   One path covering areas given by id or by a point inside, grown under the lines by `trap` px (default 1.5,
 *   rounded to whole px) so no paper shows between colour and ink.
 * @property {(options: CommonProps & { fills: Record<string, ReadonlyArray<number | readonly [number, number]>>,
 *   paint?: (style: string) => Value<any>, line?: Value<any>, trap?: number }) => Node} node
 *   A group of the coloured areas under the lines. fills names a style for areas picked by id or point; paint turns a
 *   style into a colour, such as a cel palette, and defaults to reading the style as a colour itself.
 */

/**
 * Traces scanned or drawn line art.
 * @param {Pixels} image
 * @param {{ threshold?: number, speck?: number, close?: number, tolerance?: number, corner?: number,
 *   colorLines?: Record<string, string>, colorThreshold?: number, hue?: number }} [options]
 *   threshold (0..1, default 0.5) is the lightness below which a pixel is ink; specks of ink smaller than `speck` px
 *   (default 8) are dust and dropped. close (px, default 0) seals gaps in the lines that narrow when finding areas.
 *   tolerance (px, default 0.35) is how far the outline may stray from the traced edge to save points, and corner
 *   (degrees, default 60) is the turn above which the outline keeps a sharp corner instead of a curve.
 *   colorLines names coloured pencil lines by their colour, as ink-and-paint marks where shadow and highlight meet
 *   (such as { shadow: '#e0392b', highlight: '#2f6fdf' }): they split areas like ink but are not ink, and the paint on
 *   both sides meets under them. A pixel is on one when its hue is within `hue` degrees (default 40) of the line's and
 *   it is darker than `colorThreshold` (0..1, default 0.85), so pale construction lines stay out.
 * @returns {Traced}
 */
export function trace(image, { threshold = 0.5, speck = 8, close = 0, tolerance = 0.35, corner = 60, colorLines = {}, colorThreshold = 0.85, hue = 40 } = {}) {
  const { width: W, height: H, data } = image ?? {}
  if (!(Number.isInteger(W) && W > 0 && Number.isInteger(H) && H > 0) || !data || data.length < W * H * 4) {
    throw new TypeError('trace: image must be RGBA pixels { width, height, data }, as from getImageData')
  }
  if (!(threshold > 0 && threshold < 1)) throw new RangeError(`trace: threshold must be between 0 and 1, got ${threshold}`)
  const named = Object.entries(colorLines).map(([name, css]) => {
    const [, a, b] = toOklab(parse(css))
    if (Math.hypot(a, b) < 0.05) throw new RangeError(`trace: colour line "${name}" (${css}) has too little colour to tell from ink`)
    return { name, hue: Math.atan2(b, a) }
  })
  const hueLimit = (hue * Math.PI) / 180

  // Lightness over white paper: 0 is ink, 1 is paper, and transparent pixels count as paper. Pixels of a colour line
  // are marked with its number from 1 and are neither ink nor paper.
  const light = new Float32Array(W * H)
  const ink = new Uint8Array(W * H)
  const coloured = new Uint8Array(W * H)
  for (let i = 0; i < W * H; i++) {
    const a = data[i * 4 + 3] / 255
    const luma = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255
    light[i] = 1 - a * (1 - luma)
    if (named.length > 0 && a > 0 && light[i] < colorThreshold) {
      const [, la, lb] = toOklab([data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255, 1])
      if (Math.hypot(la, lb) > 0.04) {
        const h = Math.atan2(lb, la)
        let best = 0
        let gap = hueLimit
        named.forEach((line, k) => {
          const d = Math.abs(((h - line.hue + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
          if (d <= gap) {
            gap = d
            best = k + 1
          }
        })
        if (best > 0) {
          coloured[i] = best
          light[i] = 1
          continue
        }
      }
    }
    ink[i] = light[i] < threshold ? 1 : 0
  }
  const dust = components(ink, W, H, 1, true)
  for (let i = 0; i < W * H; i++) {
    if (dust.labels[i] >= 0 && dust.sizes[dust.labels[i]] < speck) {
      ink[i] = 0
      light[i] = 1
    }
  }
  // Pinholes of paper inside the ink, as where two strokes overlap, would show through as dots; they become ink.
  const pinholes = components(ink, W, H, 0, false)
  for (let i = 0; i < W * H; i++) {
    const id = pinholes.labels[i]
    if (id >= 0 && pinholes.sizes[id] < speck && !touchesEdge(pinholes.box, id, W, H)) {
      ink[i] = 1
      light[i] = 0
    }
  }

  const cornerCos = Math.cos((corner * Math.PI) / 180)
  const lines = toPath(contours(light, W, H, threshold), tolerance, cornerCos)
  /** @type {Record<string, Path>} */
  const colorPaths = {}
  named.forEach((line, k) => {
    const field = new Float32Array(W * H)
    for (let i = 0; i < W * H; i++) field[i] = coloured[i] === k + 1 ? 0 : 1
    colorPaths[line.name] = toPath(contours(field, W, H, 0.5), tolerance, cornerCos)
  })

  // Areas are the paper between lines of ink and colour, found after thickening them by `close` px so small gaps do
  // not leak.
  const walls = named.length > 0 ? ink.map((v, i) => (v || coloured[i] ? 1 : 0)) : ink
  const sealed = close > 0 ? dilate(walls, W, H, close) : walls
  const paper = components(sealed, W, H, 0, false)
  // Each colour line pixel, and each paper pixel the sealing covered, goes to the nearest area, spreading from all of
  // them at once, so the paint on either side of a colour line meets in its middle.
  if (named.length > 0 || close > 0) claim(paper.labels, ink, W, H)
  /** @type {Region[]} */
  const regions = paper.sizes.map((area, id) => Object.freeze({
    id,
    area,
    box: /** @type {[number, number, number, number]} */ (Object.freeze([paper.box[id * 4], paper.box[id * 4 + 1], paper.box[id * 4 + 2] - paper.box[id * 4] + 1, paper.box[id * 4 + 3] - paper.box[id * 4 + 1] + 1])),
    point: /** @type {[number, number]} */ (Object.freeze([paper.first[id] % W, Math.floor(paper.first[id] / W)])),
    outside: touchesEdge(paper.box, id, W, H),
  }))

  /** @param {number} x @param {number} y */
  const regionAt = (x, y) => {
    const px = Math.floor(x)
    const py = Math.floor(y)
    if (!(px >= 0 && px < W && py >= 0 && py < H) || ink[py * W + px]) return -1
    return paper.labels[py * W + px]
  }

  /** @param {number | readonly [number, number]} pick @param {string} where */
  const idOf = (pick, where) => {
    if (typeof pick === 'number') {
      if (!regions[pick]) throw new RangeError(`trace: ${where} names area ${pick}, and there are ${regions.length}`)
      return pick
    }
    const id = regionAt(pick[0], pick[1])
    if (id < 0) throw new RangeError(`trace: ${where} point (${pick[0]}, ${pick[1]}) is on a line or outside the image, not inside an area`)
    return id
  }

  /** @type {Traced['fill']} */
  const fill = (areas, { trap = 1.5 } = {}) => {
    const chosen = new Set(areas.map(a => idOf(a, 'fill')))
    if (chosen.size === 0) return path()
    const grow = Math.max(0, Math.round(close + trap))
    // Restrict dilation, blur and marching squares to the selected regions' padded bounding box.
    let [x0, y0, x1, y1] = [W, H, -1, -1]
    for (const id of chosen) {
      const b = regions[id].box
      if (b[0] < x0) x0 = b[0]
      if (b[1] < y0) y0 = b[1]
      if (b[0] + b[2] - 1 > x1) x1 = b[0] + b[2] - 1
      if (b[1] + b[3] - 1 > y1) y1 = b[1] + b[3] - 1
    }
    const pad = grow + 2
    const bx = Math.max(0, x0 - pad)
    const by = Math.max(0, y0 - pad)
    const bw = Math.min(W, x1 + pad + 1) - bx
    const bh = Math.min(H, y1 + pad + 1) - by
    const seed = new Uint8Array(bw * bh)
    for (let y = 0; y < bh; y++) {
      const row = (by + y) * W + bx
      for (let x = 0; x < bw; x++) if (chosen.has(paper.labels[row + x])) seed[y * bw + x] = 1
    }
    const mask = dilate(seed, bw, bh, grow)
    const field = new Float32Array(bw * bh)
    for (let i = 0; i < bw * bh; i++) field[i] = mask[i] ? 0 : 1
    const loops = contours(blur(field, bw, bh), bw, bh, 0.5)
    if (bx !== 0 || by !== 0) {
      for (const loop of loops) {
        for (let k = 0; k < loop.length; k += 2) {
          loop[k] += bx
          loop[k + 1] += by
        }
      }
    }
    return toPath(loops, tolerance, cornerCos)
  }

  return Object.freeze({
    width: W,
    height: H,
    lines,
    colorLines: Object.freeze(colorPaths),
    regions: Object.freeze(regions),
    regionAt,
    fill,
    /** @type {Traced['node']} */
    node({ fills, paint = style => style, line = '#000000', trap, ...props }) {
      if (!fills || typeof fills !== 'object') throw new TypeError('trace: node needs fills, such as { skin: [[x, y]] }')
      const colour = Object.entries(fills).map(([style, areas]) => {
        for (const a of areas) idOf(a, `fill "${style}"`)
        return shape({ path: fill(areas, { trap }), fill: paint(style) })
      })
      return group(props, [...colour, shape({ path: lines, fill: line })])
    },
  })
}

/**
 * Connected areas of one value in a mask, in reading order of their first pixel.
 * @param {Uint8Array} mask @param {number} W @param {number} H @param {number} value
 * @param {boolean} eight Whether diagonal neighbours connect.
 */
function components(mask, W, H, value, eight) {
  const labels = new Int32Array(W * H).fill(-1)
  /** @type {number[]} */
  const sizes = []
  /** @type {number[]} */
  const first = []
  /** @type {number[]} */
  const box = []
  const stack = new Int32Array(W * H)
  for (let start = 0; start < W * H; start++) {
    if (mask[start] !== value || labels[start] >= 0) continue
    const id = sizes.length
    let [x0, y0, x1, y1] = [W, H, -1, -1]
    let size = 0
    let top = 0
    stack[top++] = start
    labels[start] = id
    while (top > 0) {
      const i = stack[--top]
      const x = i % W
      const y = (i - x) / W
      size++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!eight && dx !== 0 && dy !== 0)) continue
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
          const n = ny * W + nx
          if (mask[n] === value && labels[n] < 0) {
            labels[n] = id
            stack[top++] = n
          }
        }
      }
    }
    sizes.push(size)
    first.push(start)
    box.push(x0, y0, x1, y1)
  }
  return { labels, sizes, first, box }
}

/**
 * Gives every unlabelled pixel that is not ink the label of the nearest labelled pixel, by a breadth-first spread from
 * all labelled pixels at once over four neighbours; ties go to the area met first in reading order.
 * @param {Int32Array} labels Changed in place. @param {Uint8Array} ink @param {number} W @param {number} H
 */
function claim(labels, ink, W, H) {
  const queue = new Int32Array(W * H)
  let head = 0
  let tail = 0
  for (let i = 0; i < W * H; i++) if (labels[i] >= 0) queue[tail++] = i
  while (head < tail) {
    const i = queue[head++]
    const x = i % W
    for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (n < 0 || n >= W * H || labels[n] >= 0 || ink[n]) continue
      labels[n] = labels[i]
      queue[tail++] = n
    }
  }
}

/** Whether component `id` reaches the image's edge. @param {number[]} box @param {number} id @param {number} W @param {number} H */
function touchesEdge(box, id, W, H) {
  return box[id * 4] === 0 || box[id * 4 + 1] === 0 || box[id * 4 + 2] === W - 1 || box[id * 4 + 3] === H - 1
}

/**
 * Grows a mask by about `radius` px, alternating square and cross steps so the growth comes out nearly round.
 * @param {Uint8Array} mask @param {number} W @param {number} H @param {number} radius
 */
function dilate(mask, W, H, radius) {
  let current = mask
  for (let step = 0; step < Math.round(radius); step++) {
    const square = step % 2 === 0
    const next = current.slice()
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (current[y * W + x]) continue
        let hit = false
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          for (let dx = -1; dx <= 1 && !hit; dx++) {
            if ((dx === 0 && dy === 0) || (!square && dx !== 0 && dy !== 0)) continue
            const nx = x + dx
            const ny = y + dy
            hit = nx >= 0 && ny >= 0 && nx < W && ny < H && current[ny * W + nx] === 1
          }
        }
        if (hit) next[y * W + x] = 1
      }
    }
    current = next
  }
  return current
}

/** A 3 by 3 box blur, with the edge read as paper. @param {Float32Array} field @param {number} W @param {number} H */
function blur(field, W, H) {
  const out = new Float32Array(W * H)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          sum += nx >= 0 && ny >= 0 && nx < W && ny < H ? field[ny * W + nx] : 1
        }
      }
      out[y * W + x] = sum / 9
    }
  }
  return out
}

/**
 * Closed outlines where a field crosses `level`, by marching squares over pixel centres, with a frame of paper around
 * the image so every outline closes. What lies below the level is inside; outlines run clockwise around it on screen,
 * so holes run the other way and a nonzero fill leaves them open.
 * @param {Float32Array} field @param {number} W @param {number} H @param {number} level
 * @returns {number[][]} Each outline as x, y pairs in image px.
 */
function contours(field, W, H, level) {
  const GW = W + 2
  const GH = H + 2
  /** @param {number} i @param {number} j */
  const value = (i, j) => (i >= 1 && i <= W && j >= 1 && j <= H ? field[(j - 1) * W + (i - 1)] : 1)
  // Edge ids: 2 * node for the edge running right from a node, plus 1 for the edge running down.
  /** @type {Map<number, number>} */
  const next = new Map()
  /** @type {Map<number, [number, number]>} */
  const points = new Map()
  /** The crossing on an edge, always worked out from the same end, so neighbouring cells agree exactly. @param {number} id */
  const pointOf = id => {
    let p = points.get(id)
    if (p) return p
    const node = id >> 1
    const i = node % GW
    const j = (node - i) / GW
    const down = (id & 1) === 1
    const a = value(i, j)
    const b = down ? value(i, j + 1) : value(i + 1, j)
    const t = (level - a) / (b - a)
    p = down ? [i - 0.5, j - 0.5 + t] : [i - 0.5 + t, j - 0.5]
    points.set(id, p)
    return p
  }
  for (let j = 0; j < GH - 1; j++) {
    for (let i = 0; i < GW - 1; i++) {
      const tl = value(i, j)
      const tr = value(i + 1, j)
      const br = value(i + 1, j + 1)
      const bl = value(i, j + 1)
      const inTl = tl < level
      const inTr = tr < level
      const inBr = br < level
      const inBl = bl < level
      if (inTl === inTr && inTr === inBr && inBr === inBl) continue
      // The cell's edges clockwise on screen: top, right, bottom, left, each with whether it is crossed going in.
      /** @type {[number, boolean][]} */
      const crossings = []
      if (inTl !== inTr) crossings.push([2 * (j * GW + i), inTr])
      if (inTr !== inBr) crossings.push([2 * (j * GW + i + 1) + 1, inBr])
      if (inBr !== inBl) crossings.push([2 * ((j + 1) * GW + i), inBl])
      if (inBl !== inTl) crossings.push([2 * (j * GW + i) + 1, inTl])
      // Each crossing out of the inside joins the next crossing back in: the one after it when the two inside corners
      // of a saddle meet through the centre, else the one before.
      const joined = crossings.length === 4 && (tl + tr + br + bl) / 4 < level
      crossings.forEach(([edge, entering], k) => {
        if (entering) return
        const n = crossings.length
        const to = crossings[(k + (joined ? 1 : n - 1)) % n][0]
        next.set(edge, to)
      })
    }
  }
  /** @type {number[][]} */
  const loops = []
  /** @type {Set<number>} */
  const seen = new Set()
  for (const start of next.keys()) {
    if (seen.has(start)) continue
    /** @type {number[]} */
    const loop = []
    let edge = /** @type {number | undefined} */ (start)
    while (edge !== undefined && !seen.has(edge)) {
      seen.add(edge)
      const [x, y] = pointOf(edge)
      loop.push(x, y)
      edge = next.get(edge)
    }
    if (loop.length >= 6) loops.push(loop)
  }
  return loops
}

/**
 * Drops points that lie within `tolerance` of the line through their neighbours (Ramer, Douglas and Peucker), on a
 * closed outline split at its first point and the point farthest from it.
 * @param {number[]} loop @param {number} tolerance
 * @returns {number[]}
 */
function simplify(loop, tolerance) {
  const n = loop.length / 2
  let far = 0
  let best = -1
  for (let k = 1; k < n; k++) {
    const d = (loop[2 * k] - loop[0]) ** 2 + (loop[2 * k + 1] - loop[1]) ** 2
    if (d > best) {
      best = d
      far = k
    }
  }
  const keep = new Uint8Array(n + 1)
  keep[0] = keep[far] = keep[n] = 1
  /** @param {number} k */
  const at = k => (k % n) * 2
  /** @param {number} a @param {number} b */
  const run = (a, b) => {
    /** @type {[number, number][]} */
    const stack = [[a, b]]
    while (stack.length) {
      const [s, e] = /** @type {[number, number]} */ (stack.pop())
      const [x0, y0, x1, y1] = [loop[at(s)], loop[at(s) + 1], loop[at(e)], loop[at(e) + 1]]
      const len = Math.hypot(x1 - x0, y1 - y0)
      let worst = -1
      let index = -1
      for (let k = s + 1; k < e; k++) {
        const [px, py] = [loop[at(k)], loop[at(k) + 1]]
        const d = len === 0 ? Math.hypot(px - x0, py - y0) : Math.abs((x1 - x0) * (y0 - py) - (x0 - px) * (y1 - y0)) / len
        if (d > worst) {
          worst = d
          index = k
        }
      }
      if (worst > tolerance) {
        keep[index] = 1
        stack.push([s, index], [index, e])
      }
    }
  }
  run(0, far)
  run(far, n)
  /** @type {number[]} */
  const out = []
  for (let k = 0; k < n; k++) if (keep[k]) out.push(loop[2 * k], loop[2 * k + 1])
  return out
}

/**
 * Outlines as one path of smooth curves: each point gets a tangent from its neighbours, and control points sit a third
 * of the way along each side, which cannot overshoot. A point that turns more than the corner limit stays sharp.
 * @param {number[][]} loops @param {number} tolerance @param {number} cornerCos
 */
function toPath(loops, tolerance, cornerCos) {
  const p = path()
  for (const raw of loops) {
    const pts = simplify(raw, tolerance)
    const n = pts.length / 2
    if (n < 3) continue
    /** @param {number} k */
    const x = k => pts[((k + n) % n) * 2]
    /** @param {number} k */
    const y = k => pts[((k + n) % n) * 2 + 1]
    /** Unit tangent at point k, or null at a corner. @param {number} k */
    const tangent = k => {
      const [ux, uy] = [x(k) - x(k - 1), y(k) - y(k - 1)]
      const [vx, vy] = [x(k + 1) - x(k), y(k + 1) - y(k)]
      const lu = Math.hypot(ux, uy)
      const lv = Math.hypot(vx, vy)
      if (lu === 0 || lv === 0 || (ux * vx + uy * vy) / (lu * lv) < cornerCos) return null
      const [tx, ty] = [ux / lu + vx / lv, uy / lu + vy / lv]
      const lt = Math.hypot(tx, ty)
      return lt === 0 ? null : [tx / lt, ty / lt]
    }
    const tangents = Array.from({ length: n }, (_, k) => tangent(k))
    p.moveTo(x(0), y(0))
    for (let k = 0; k < n; k++) {
      const [x0, y0, x1, y1] = [x(k), y(k), x(k + 1), y(k + 1)]
      const third = Math.hypot(x1 - x0, y1 - y0) / 3
      const t0 = tangents[k]
      const t1 = tangents[(k + 1) % n]
      const c1 = t0 ? [x0 + t0[0] * third, y0 + t0[1] * third] : [x0 + (x1 - x0) / 3, y0 + (y1 - y0) / 3]
      const c2 = t1 ? [x1 - t1[0] * third, y1 - t1[1] * third] : [x1 - (x1 - x0) / 3, y1 - (y1 - y0) / 3]
      p.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], x1, y1)
    }
    p.closePath()
  }
  return p
}
