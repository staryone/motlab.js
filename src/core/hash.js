import { mixWord, finish } from './rand.js'
import { Path } from './path.js'

const floatBits = new DataView(new ArrayBuffer(8))

/** A 64-bit hash over any mix of plain values, in two independent 32-bit lanes. */
class Hasher {
  a = 0x243f6a88
  b = 0x85a308d3

  /** @param {number} w */
  word(w) {
    this.a = mixWord(this.a, w)
    this.b = mixWord(this.b, w ^ 0x5bd1e995)
  }

  /** @param {unknown} v @returns {void} */
  value(v) {
    switch (typeof v) {
      case 'undefined':
        return this.word(0)
      case 'boolean':
        this.word(1)
        return this.word(v ? 1 : 0)
      case 'number':
        floatBits.setFloat64(0, v, true)
        this.word(2)
        this.word(floatBits.getInt32(0, true))
        return this.word(floatBits.getInt32(4, true))
      case 'string':
        this.word(3)
        this.word(v.length)
        for (let i = 0; i < v.length; i += 2) this.word(v.charCodeAt(i) | (v.charCodeAt(i + 1) << 16))
        return
      case 'function':
        // Functions are code, not output; draw items are compared through what they draw instead.
        return this.word(4)
    }
    if (v === null) return this.word(5)
    if (v instanceof Path) {
      this.word(6)
      return this.value(v.data)
    }
    if (Array.isArray(v) || ArrayBuffer.isView(v)) {
      const list = /** @type {ArrayLike<unknown>} */ (v)
      this.word(7)
      this.word(list.length)
      for (let i = 0; i < list.length; i++) this.value(list[i])
      return
    }
    this.word(8)
    const entries = Object.entries(/** @type {object} */ (v))
    this.word(entries.length)
    for (const [key, item] of entries) {
      this.value(key)
      this.value(item)
    }
  }

  digest() {
    return finish(this.a).toString(16).padStart(8, '0') + finish(this.b).toString(16).padStart(8, '0')
  }
}

/**
 * A 64-bit hex hash of any plain value, such as a display list. Equal output always gives an equal hash, on any
 * machine; functions count only as being there.
 * @param {unknown} value
 */
export function hash(value) {
  const h = new Hasher()
  h.value(value)
  return h.digest()
}
