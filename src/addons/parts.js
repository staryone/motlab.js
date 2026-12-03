// A character, or anything with moving parts, from one SVG and a parts descriptor: each top-level <g id> named in
// the parts list is turned about its pivot after its parent. The SVG is read as text, so it works without a page, and
// each part stays a vector picture for the SVG renderer.
import { group, image } from '../core/nodes.js'

/** @typedef {import('../core/nodes.js').Node} Node */
/** @typedef {import('../core/nodes.js').CommonProps & import('../core/nodes.js').LayerProps} GroupProps */
/** @typedef {[number, number, number, number, number, number]} Matrix In setTransform(a, b, c, d, e, f) order. */
/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/**
 * A part's pose against how it is drawn: moved by x and y in SVG units, turned by `rotation` degrees and scaled, all
 * about its pivot. Each may be a Value.
 * @typedef {{ x?: Value<number>, y?: Value<number>, rotation?: Value<number>, scale?: Value<number> }} PartPose
 */

const DEG = Math.PI / 180

/**
 * The top-level elements of an SVG: each one's start and end in the text, the end of its start tag, its tag name and
 * id. Comments, CDATA and processing instructions are skipped.
 * @param {string} text @param {number} from Just after the root's start tag.
 */
function children(text, from) {
  /** @type {{ start: number, open: number, end: number, name: string, id: string | null }[]} */
  const out = []
  let depth = 0
  let i = from
  /** @type {{ start: number, open: number, name: string, id: string | null } | null} */
  let current = null
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt < 0) break
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4)
      if (end < 0) throw new TypeError('svgParts: unclosed comment in SVG')
      i = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9)
      if (end < 0) throw new TypeError('svgParts: unclosed CDATA section in SVG')
      i = end + 3
      continue
    }
    if (text.startsWith('<?', lt) || text.startsWith('<!', lt)) {
      const end = text.indexOf('>', lt + 2)
      if (end < 0) throw new TypeError('svgParts: unclosed declaration in SVG')
      i = end + 1
      continue
    }
    const gt = tagEnd(text, lt)
    const tag = text.slice(lt, gt + 1)
    if (tag.startsWith('</')) {
      if (depth === 0) break
      depth--
      if (depth === 0 && current) {
        out.push({ ...current, end: gt + 1 })
        current = null
      }
    } else {
      const name = /^<([\w:-]+)/.exec(tag)?.[1] ?? ''
      const selfClosing = tag.endsWith('/>')
      if (depth === 0) {
        const id = /\sid\s*=\s*(["'])(.*?)\1/.exec(tag)?.[2] ?? null
        if (selfClosing) out.push({ start: lt, open: gt + 1, end: gt + 1, name, id })
        else current = { start: lt, open: gt + 1, name, id }
      }
      if (!selfClosing) depth++
    }
    i = gt + 1
  }
  return out
}

/** Where a tag that starts at `lt` ends, skipping '>' inside quoted attributes. @param {string} text @param {number} lt */
function tagEnd(text, lt) {
  /** @type {string | null} */
  let quote = null
  for (let i = lt + 1; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  throw new TypeError('svgParts: the SVG has a tag that never closes')
}

/** @param {Matrix} p @param {Matrix} q @returns {Matrix} */
const multiply = (p, q) => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
]

/** @param {Matrix} m @returns {Matrix} */
function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2]
  if (det === 0) throw new RangeError('svgParts: a bone matrix at the bind time cannot be undone')
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]
}

/**
 * @template T
 * @param {Value<T> | undefined} v @param {number} t @param {T} fallback @returns {T}
 */
const read = (v, t, fallback) => (v === undefined ? fallback : typeof v === 'function' ? /** @type {(t: number) => T} */ (v)(t) : v)

/**
 * Reads an SVG whose parts are top-level groups with ids, and a parts descriptor ({ parts: [{ id, pivot, parent }] })
 * that names them back to front, each with a pivot in the SVG's units and an optional parent. Each part becomes one
 * picture of the whole viewBox with only that part showing, so pieces stay where the artist drew them.
 * @param {string} svg The SVG file's text.
 * @param {{ parts: ReadonlyArray<{ id: string, pivot?: readonly [number, number], parent?: string }> }} rigJson
 * @param {{ res?: number, prefix?: string }} [options] res is px per SVG unit the pictures are rasterized at, for
 *   renderers that rasterize: at least the largest scale a part is drawn at (default 2). prefix names the pictures in
 *   assets.images (default 'part').
 */
export function svgParts(svg, rigJson, { res = 2, prefix = 'part' } = {}) {
  if (typeof svg !== 'string') throw new TypeError('svgParts: pass the SVG file as text')
  const list = rigJson?.parts
  if (!Array.isArray(list) || list.length === 0) throw new TypeError('svgParts: rig.json must list parts, as { "parts": [{ "id", "pivot", "parent" }] }')
  if (!(res > 0)) throw new RangeError(`svgParts: res must be above 0, got ${res}`)
  const rootAt = svg.search(/<svg[\s>]/)
  if (rootAt < 0) throw new TypeError('svgParts: no <svg> element in the text')
  const rootEnd = tagEnd(svg, rootAt)
  const rootTag = svg.slice(rootAt, rootEnd + 1)
  const attr = (/** @type {string} */ name) => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(rootTag)?.[2]
  const viewBox = /** @type {[number, number, number, number]} */ ((attr('viewBox') ?? `0 0 ${parseFloat(attr('width') ?? '')} ${parseFloat(attr('height') ?? '')}`).trim().split(/[\s,]+/).map(Number))
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || !(viewBox[2] > 0 && viewBox[3] > 0)) {
    throw new TypeError('svgParts: the SVG needs a viewBox, or a width and height')
  }
  const top = children(svg, rootEnd + 1)
  const named = new Set(list.map(p => p.id))
  /** @type {Map<string, { start: number, open: number }>} */
  const groups = new Map()
  for (const c of top) if (c.name === 'g' && c.id !== null) groups.set(c.id, c)
  for (const p of list) {
    if (!groups.has(p.id)) throw new RangeError(`svgParts: rig.json names "${p.id}", but the SVG has no top-level <g id="${p.id}">`)
    if (p.parent !== undefined && !named.has(p.parent)) throw new RangeError(`svgParts: part "${p.id}" has parent "${p.parent}", which rig.json does not name`)
  }
  const byId = new Map(list.map(p => [p.id, p]))
  for (const p of list) {
    const seen = new Set([p.id])
    let cur = p.parent
    while (cur !== undefined) {
      if (seen.has(cur)) throw new RangeError(`svgParts: parent cycle involving "${cur}"`)
      seen.add(cur)
      cur = byId.get(cur)?.parent
    }
  }
  // The root at the raster size, with every named part hidden except those `keep` lets through.
  const [, , vw, vh] = viewBox
  const root = rootTag.replace(/\s(width|height)\s*=\s*(["']).*?\2/g, '').replace(/^<svg/, `<svg width="${vw * res}" height="${vh * res}"${attr('viewBox') ? '' : ` viewBox="${viewBox.join(' ')}"`}${/\sxmlns\s*=/.test(rootTag) ? '' : ' xmlns="http://www.w3.org/2000/svg"'}`)
  /** @param {(id: string) => boolean} keep */
  const only = keep => {
    const hidden = [...groups.entries()].filter(([id]) => named.has(id) && !keep(id)).map(([, g]) => g).sort((a, b) => a.start - b.start)
    let body = ''
    let at = rootEnd + 1
    for (const g of hidden) {
      const tag = svg.slice(g.start, g.open)
      const shut = tag.endsWith('/>') ? 2 : 1
      const hiddenTag = /\sdisplay\s*=/.test(tag)
        ? tag.replace(/\sdisplay\s*=\s*(["']).*?\1/, ' display="none"')
        : `${tag.slice(0, tag.length - shut)} display="none"${tag.slice(tag.length - shut)}`
      body += svg.slice(at, g.start) + hiddenTag
      at = g.open
    }
    body += svg.slice(at)
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.slice(0, rootAt) + root + body)}`
  }
  /** @type {Record<string, string>} */
  const images = {}
  const unnamed = top.some(c => !(c.name === 'g' && c.id !== null && named.has(c.id)) && c.name !== 'defs' && c.name !== 'style' && c.name !== 'title' && c.name !== 'desc')
  if (unnamed) images[`${prefix}:rest`] = only(() => false)
  for (const p of list) images[`${prefix}:${p.id}`] = only(id => id === p.id)

  return Object.freeze({
    viewBox: Object.freeze(viewBox),
    parts: Object.freeze(list.map(p => p.id)),
    images: Object.freeze(images),
    /**
     * The character as a group whose origin is the SVG's own (0, 0). `pose` turns parts about their pivots after
     * their parents, in the order listed. With `rig` and `bind`, a part follows a bone of a motlab.js rig instead:
     * it moves as the bone has moved since `bindAt`, so IK, drivers and swinging hair all reach the drawing.
     * @param {GroupProps & { pose?: Record<string, PartPose>, rig?: { matrix: (bone: string) => (t: number) => Matrix },
     *   bind?: Record<string, string>, bindAt?: number }} [props]
     * @returns {Node}
     */
    node({ pose = {}, rig, bind = {}, bindAt = 0, ...props } = {}) {
      for (const id of [...Object.keys(pose), ...Object.keys(bind)]) {
        if (!byId.has(id)) throw new RangeError(`svgParts: no part "${id}"; the parts are ${list.map(p => p.id).join(', ')}`)
      }
      if (Object.keys(bind).length > 0 && !rig) throw new TypeError('svgParts: bind needs the rig its bones belong to')
      const bones = Object.fromEntries(Object.entries(bind).map(([part, bone]) => {
        const world = /** @type {NonNullable<typeof rig>} */ (rig).matrix(bone)
        return [part, { world, rest: invert(world(bindAt)) }]
      }))
      let lastT = NaN
      /** @type {Map<string, Matrix>} */
      let solved = new Map()
      /** Every part's matrix in SVG units at t, parents first. @param {number} t */
      const solve = t => {
        if (t === lastT) return solved
        solved = new Map()
        /** @param {string} id @returns {Matrix} */
        const of = id => {
          const hit = solved.get(id)
          if (hit) return hit
          const p = /** @type {{ id: string, pivot?: readonly [number, number], parent?: string }} */ (byId.get(id))
          const o = pose[id] ?? {}
          const [px, py] = p.pivot ?? [0, 0]
          const angle = read(o.rotation, t, 0) * DEG
          const s = read(o.scale, t, 1)
          const cos = Math.cos(angle) * s
          const sin = Math.sin(angle) * s
          const x = read(o.x, t, 0) + px
          const y = read(o.y, t, 0) + py
          /** @type {Matrix} */
          const local = [cos, sin, -sin, cos, x - (cos * px - sin * py), y - (sin * px + cos * py)]
          const bound = bones[id]
          const parent = bound ? multiply(bound.world(t), bound.rest) : p.parent ? of(p.parent) : null
          const m = parent ? multiply(parent, local) : local
          solved.set(id, m)
          return m
        }
        for (const p of list) of(p.id)
        lastT = t
        return solved
      }
      /** The props of a picture of the whole viewBox drawn through matrix m. @param {(t: number) => Matrix} m */
      const placed = m => {
        /** @param {number} t */
        const parts = t => {
          const [a, b, c, d, e, f] = m(t)
          const sx = Math.hypot(a, b)
          const angle = sx === 0 ? 0 : Math.atan2(b, a)
          const along = Math.cos(angle) * c + Math.sin(angle) * d
          const sy = -Math.sin(angle) * c + Math.cos(angle) * d
          return {
            x: a * viewBox[0] + c * viewBox[1] + e,
            y: b * viewBox[0] + d * viewBox[1] + f,
            rotation: angle / DEG,
            skew: sy === 0 ? 0 : Math.atan(along / sy) / DEG,
            scale: /** @type {[number, number]} */ ([sx, sy]),
          }
        }
        return {
          x: (/** @type {number} */ t) => parts(t).x,
          y: (/** @type {number} */ t) => parts(t).y,
          rotation: (/** @type {number} */ t) => parts(t).rotation,
          skew: (/** @type {number} */ t) => parts(t).skew,
          scale: (/** @type {number} */ t) => parts(t).scale,
          w: viewBox[2],
          h: viewBox[3],
        }
      }
      /** @type {Node[]} */
      const nodes = []
      if (images[`${prefix}:rest`]) nodes.push(image({ src: `${prefix}:rest`, x: viewBox[0], y: viewBox[1], w: viewBox[2], h: viewBox[3] }))
      for (const p of list) nodes.push(image({ src: `${prefix}:${p.id}`, ...placed(t => /** @type {Matrix} */ (solve(t).get(p.id))) }))
      return group(props, nodes)
    },
  })
}
