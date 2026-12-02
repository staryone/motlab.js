// Integer-only hashing (Math.imul and bit operations), so every engine and machine gets the same numbers.
// The mixing steps follow MurmurHash3, which is in the public domain.

const LANE_A = 0x243f6a88
const LANE_B = 0x85a308d3
const TWO_32 = 4294967296
const TWO_53 = 9007199254740992
const floatBits = new DataView(new ArrayBuffer(8))

/**
 * @param {number} h
 * @param {number} word Truncated to 32 bits.
 */
export function mixWord(h, word) {
  let w = Math.imul(word, 0xcc9e2d51)
  w = (w << 15) | (w >>> 17)
  h ^= Math.imul(w, 0x1b873593)
  h = (h << 13) | (h >>> 19)
  return (Math.imul(h, 5) + 0xe6546b64) | 0
}

/**
 * @param {number} h
 * @returns {number} An unsigned 32-bit integer.
 */
export function finish(h) {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

// Two hash lanes fed with the same words. Hashing never calls out or waits, so one shared pair is safe.
let laneA = 0
let laneB = 0

/** @param {number} word */
function feedWord(word) {
  laneA = mixWord(laneA, word)
  laneB = mixWord(laneB, word)
}

/**
 * Each key starts with a type tag and strings carry their length, so ('ab', 'c') differs from ('a', 'bc') and 1
 * differs from '1'.
 * @param {string | number} key
 */
function feed(key) {
  if (typeof key === 'string') {
    feedWord(1)
    feedWord(key.length)
    for (let i = 0; i < key.length; i += 2) feedWord(key.charCodeAt(i) | (key.charCodeAt(i + 1) << 16))
  } else if (typeof key === 'number') {
    if (Number.isSafeInteger(key)) {
      const hi = Math.floor(key / TWO_32)
      feedWord(2)
      feedWord(key - hi * TWO_32)
      feedWord(hi)
    } else {
      floatBits.setFloat64(0, key, true)
      feedWord(3)
      feedWord(floatBits.getInt32(0, true))
      feedWord(floatBits.getInt32(4, true))
    }
  } else {
    throw new TypeError(`rand keys must be strings or numbers, got ${key === null ? 'null' : typeof key}`)
  }
}

/**
 * Turns a seed into a 32-bit integer for the noise functions.
 * @param {string | number} seed
 */
export function seedOf(seed) {
  laneA = LANE_A
  laneB = LANE_B
  feed(seed)
  return finish(laneA)
}

/** @param {ReadonlyArray<string | number>} keys */
function unit(keys) {
  if (keys.length === 0) throw new TypeError('rand needs at least one key, for example rand(seed, index)')
  laneA = LANE_A
  laneB = LANE_B
  for (let i = 0; i < keys.length; i++) feed(keys[i])
  // 27 bits from one lane and 26 from the other fill a double's 53-bit mantissa.
  return ((finish(laneA ^ keys.length) >>> 5) * 67108864 + (finish(laneB ^ keys.length) >>> 6)) / TWO_53
}

/**
 * A number in [0, 1) hashed from the keys. The same keys always give the same number, whatever order frames are
 * drawn in and whichever process draws them.
 * @param {...(string | number)} keys
 */
function randomUnit(...keys) {
  return unit(keys)
}

/**
 * @param {number} min
 * @param {number} max
 * @param {...(string | number)} keys
 */
function range(min, max, ...keys) {
  return min + (max - min) * unit(keys)
}

/**
 * A whole number from min to max, both included.
 * @param {number} min
 * @param {number} max
 * @param {...(string | number)} keys
 */
function int(min, max, ...keys) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new RangeError(`rand.int: min and max must be whole numbers with min <= max, got ${min} and ${max}`)
  }
  return min + Math.floor(unit(keys) * (max - min + 1))
}

/**
 * @template T
 * @param {ReadonlyArray<T>} items
 * @param {...(string | number)} keys
 * @returns {T}
 */
function pick(items, ...keys) {
  if (items.length === 0) throw new RangeError('rand.pick: the list is empty')
  return items[Math.floor(unit(keys) * items.length)]
}

export const rand = Object.assign(randomUnit, { range, int, pick })
