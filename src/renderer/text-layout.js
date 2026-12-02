// Lays out text for renderers: lines, wrapping at spaces, alignment and the place of every unit. Measuring is
// passed in, so the canvas and SVG renderers place text identically from the same font metrics.

/**
 * @typedef {object} Box
 * @property {number} x Left edge, after alignment.
 * @property {number} y Baseline offset of the unit's line.
 * @property {number} w Advance width.
 */

/**
 * @typedef {object} TextLayout
 * @property {{ text: string, x: number, y: number, width: number }[]} lines
 * @property {(Box | null)[]} boxes One per unit; null for line breaks.
 * @property {string[]} units
 */

// Words, runs of spaces and line breaks; a newline never hides inside a run of spaces.
const PIECES = /\n|[^\S\n]+|\S+/g
const SPACE = /^\s+$/

/**
 * Font size in px from a CSS font string; 10 px, the canvas default, when there is none.
 * @param {string | undefined} font
 */
export function fontSize(font) {
  const m = font && /(\d*\.?\d+)(px|pt)/.exec(font)
  if (!m) return 10
  return m[2] === 'pt' ? (Number(m[1]) * 4) / 3 : Number(m[1])
}

/**
 * @param {{ text: string, units?: string[], width?: number, lineHeight?: number, font?: string, align?: string }} item
 * @param {(text: string) => number} measure Advance width of a string in the item's font.
 * @returns {TextLayout}
 */
export function layoutText(item, measure) {
  const units = item.units ?? item.text.match(PIECES) ?? []
  const lineHeight = item.lineHeight ?? fontSize(item.font) * 1.2
  /** @type {number[][]} */
  const lines = [[]]
  /** @type {number[]} */
  let word = []
  /** @param {number[]} indices */
  const join = indices => indices.map(i => units[i]).join('')
  const flush = () => {
    if (!word.length) return
    const line = lines[lines.length - 1]
    if (item.width !== undefined && line.length && measure(join([...line, ...word]).trimEnd()) > item.width) lines.push([])
    lines[lines.length - 1].push(...word)
    word = []
  }
  units.forEach((unit, i) => {
    if (unit.includes('\n') && SPACE.test(unit)) {
      flush()
      lines.push([])
      return
    }
    word.push(i)
    if (SPACE.test(unit)) flush()
  })
  flush()

  /** @type {(Box | null)[]} */
  const boxes = new Array(units.length).fill(null)
  const laid = lines.map((indices, row) => {
    const text = join(indices)
    const width = measure(text)
    const align = item.align ?? 'start'
    const x = align === 'center' ? -width / 2 : align === 'right' || align === 'end' ? -width : 0
    const y = row * lineHeight
    let prefix = ''
    for (const i of indices) {
      boxes[i] = { x: x + measure(prefix), y, w: measure(units[i]) }
      prefix += units[i]
    }
    return { text, x, y, width }
  })
  return { lines: laid, boxes, units }
}
