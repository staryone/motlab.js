import { hash } from './hash.js'
import { rand } from './rand.js'
import { guarded, context } from './guard.js'

/** @typedef {import('./scene.js').Scene} Scene */
/** @typedef {import('./scene.js').DisplayItem} DisplayItem */

/**
 * @typedef {object} Diff
 * @property {number} t Seconds.
 * @property {string} id
 * @property {string} prop
 * @property {unknown} first What the in-order pass produced.
 * @property {unknown} second What a later evaluation of the same frame produced.
 */

/**
 * @typedef {object} VerifyResult
 * @property {boolean} ok
 * @property {number} frames
 * @property {number[]} mismatches Times whose frame came out differently.
 * @property {Diff[]} diffs The first differences found, up to 20.
 */

// Lists from the in-order pass are kept for diffs until they hold this many items; past it only hashes are kept.
const KEEP_ITEMS = 200_000
const MAX_DIFFS = 20

/** Values canvas methods return, so draw code that reads them keeps running without a real canvas. */
const STUB_RESULTS = {
  measureText: () => ({
    width: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0, actualBoundingBoxAscent: 0,
    actualBoundingBoxDescent: 0, fontBoundingBoxAscent: 0, fontBoundingBoxDescent: 0,
  }),
  /** @param {number} _x @param {number} _y @param {number} w @param {number} h */
  getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
  /** @param {number} w @param {number} h */
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
  isPointInPath: () => false,
  isPointInStroke: () => false,
  getLineDash: () => [],
  getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
}

/**
 * A stand-in for a canvas 2D context that writes every call and property change to `log`. Gradients and patterns it
 * hands out record their calls into the same log.
 * @param {unknown[]} log
 * @param {Readonly<[number, number]>} size
 */
function recorder(log, size) {
  /** @type {Record<string | symbol, unknown>} */
  const state = {}
  /** @param {string} label @returns {any} */
  const recordingObject = label =>
    new Proxy(/** @type {Record<string | symbol, unknown>} */ ({}), {
      get: (target, prop) =>
        prop in target
          ? target[prop]
          : (/** @type {unknown[]} */ ...args) => {
              log.push(`${label}.${String(prop)}`, args)
            },
      set: (target, prop, value) => {
        target[prop] = value
        log.push(`${label}.${String(prop)}=`, value)
        return true
      },
    })
  return new Proxy(state, {
    get(target, prop) {
      if (prop === 'canvas') return { width: size[0], height: size[1] }
      if (prop in target) return target[prop]
      const name = String(prop)
      return (/** @type {unknown[]} */ ...args) => {
        log.push(name, args)
        if (name in STUB_RESULTS) return /** @type {Record<string, Function>} */ (STUB_RESULTS)[name](...args)
        if (/^create(Linear|Radial|Conic)Gradient$|^createPattern$/.test(name)) return recordingObject(name)
        return undefined
      }
    },
    set(target, prop, value) {
      target[prop] = value
      log.push(`${String(prop)}=`, value)
      return true
    },
  })
}

/**
 * Runs every draw item, including those inside layers, against a recording context and returns their logs.
 * @param {DisplayItem[]} list
 * @param {Readonly<[number, number]>} size
 * @param {{ id: string, log: unknown[] }[]} [logs]
 */
function recordDraws(list, size, logs = []) {
  for (const item of list) {
    if (item.type === 'layer') {
      for (const nested of [item.items ?? [], ...(item.samples ?? []), item.matte?.items ?? []]) recordDraws(nested, size, logs)
      for (const effect of item.effects ?? []) {
        for (const value of Object.values(effect)) {
          if (Array.isArray(value) && value.length > 0 && value[0] && typeof value[0].type === 'string') {
            recordDraws(/** @type {DisplayItem[]} */ (value), size, logs)
          }
        }
      }
      continue
    }
    if (item.type === 'transition') {
      recordDraws(item.from, size, logs)
      recordDraws(item.to, size, logs)
      continue
    }
    if (item.type !== 'draw') continue
    /** @type {unknown[]} */
    const log = []
    guarded(() => {
      context.node = item.id
      context.t = item.t
      item.draw(recorder(log, size), item.t)
    })
    logs.push({ id: item.id, log })
  }
  return logs
}

/**
 * Finds the first props that differ between two display lists of the same frame.
 * @param {number} t
 * @param {DisplayItem[]} a
 * @param {DisplayItem[]} b
 * @param {{ id: string, log: unknown[] }[]} logsA
 * @param {{ id: string, log: unknown[] }[]} logsB
 * @returns {Diff[]}
 */
function compare(t, a, b, logsA, logsB) {
  if (a.length !== b.length) return [{ t, id: '(list)', prop: 'length', first: a.length, second: b.length }]
  /** @type {Diff[]} */
  const diffs = []
  for (let i = 0; i < a.length; i++) {
    const x = /** @type {Record<string, unknown>} */ (a[i])
    const y = /** @type {Record<string, unknown>} */ (b[i])
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (hash(x[key]) !== hash(y[key])) diffs.push({ t, id: String(x.id), prop: key, first: x[key], second: y[key] })
    }
  }
  logsA.forEach(({ id, log: la }, i) => {
    const lb = logsB[i]?.log ?? []
    const at = la.findIndex((entry, k) => hash(entry) !== hash(lb[k]))
    if (at !== -1 || la.length !== lb.length) {
      const k = at === -1 ? Math.min(la.length, lb.length) : at
      diffs.push({ t, id, prop: 'draw', first: la.slice(k, k + 2), second: lb.slice(k, k + 2) })
    }
  })
  return diffs
}

/**
 * Checks that every frame is a pure function of time: evaluates all frames in order, then again in a shuffled order,
 * twice each, and compares. Draw nodes run against a recording context, so this needs no browser. Calls to
 * Math.random, Date.now or performance.now throw with the node and time that made them.
 * @param {Scene} scene
 * @param {{ fps?: number, seed?: string | number }} [options]
 * @returns {VerifyResult}
 */
export function verify(scene, { fps = 30, seed = 'verify' } = {}) {
  const frames = scene.frameCount(fps)
  /** @param {number} f */
  const run = f => {
    const list = scene.evaluate(scene.frameTime(f, fps))
    const logs = recordDraws(list, scene.size)
    return { list, logs, key: hash([list, logs]) }
  }

  const keys = new Array(frames)
  /** @type {({ list: DisplayItem[], logs: { id: string, log: unknown[] }[] } | null)[]} */
  const kept = new Array(frames).fill(null)
  let items = 0
  for (let f = 0; f < frames; f++) {
    const { list, logs, key } = run(f)
    keys[f] = key
    if (items + list.length <= KEEP_ITEMS) {
      kept[f] = { list, logs }
      items += list.length
    }
  }

  const order = Array.from({ length: frames }, (_, i) => i)
  for (let i = frames - 1; i > 0; i--) {
    const j = Math.floor(rand(seed, 'shuffle', i) * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }

  /** @type {Set<number>} */
  const mismatched = new Set()
  /** @type {Diff[]} */
  const diffs = []
  for (const f of order) {
    for (let pass = 0; pass < 2; pass++) {
      const again = run(f)
      if (again.key === keys[f]) continue
      mismatched.add(f)
      const first = kept[f]
      if (first && diffs.length < MAX_DIFFS) {
        diffs.push(...compare(scene.frameTime(f, fps), first.list, again.list, first.logs, again.logs).slice(0, MAX_DIFFS - diffs.length))
      }
    }
  }

  return {
    ok: mismatched.size === 0,
    frames,
    mismatches: [...mismatched].sort((a, b) => a - b).map(f => scene.frameTime(f, fps)),
    diffs,
  }
}
