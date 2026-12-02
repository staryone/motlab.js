// While a scene is evaluated or drawn, clock and randomness functions throw, because a frame that reads them comes
// out different each time it is drawn. Evaluation is synchronous, so swapping the globals cannot touch other code.

/** What is being evaluated, for error messages; the scene updates it as it walks. */
export const context = { node: '', t: 0 }

const RealDate = Date

/** @type {[object, string, string, string][]} */
const BANNED = [
  [Math, 'random', 'Math.random()', 'Use rand(...keys) so every render gets the same value.'],
  [RealDate, 'now', 'Date.now()', 'Use t, the time passed in, instead of the clock.'],
]

let depth = 0
/** @type {[object, string, PropertyDescriptor | undefined][]} */
let saved = []

/** @param {string} call @param {string} fix */
function fail(call, fix) {
  throw new Error(`${call} was called while evaluating node "${context.node}" at t=${context.t}.\n${fix}`)
}

/** @type {DateConstructor} */
const BannedDate = new Proxy(RealDate, {
  construct(target, args, newTarget) {
    if (args.length === 0) fail('new Date()', 'Use t, the time passed in, instead of the clock.')
    return Reflect.construct(target, args, newTarget === BannedDate ? target : newTarget)
  },
  apply() {
    fail('Date()', 'Use t, the time passed in, instead of the clock.')
  },
})

/** @param {object} owner @param {string} key @param {PropertyDescriptor} replacement */
function swap(owner, key, replacement) {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key)
  if (descriptor && !descriptor.configurable) return null
  Object.defineProperty(owner, key, replacement)
  return /** @type {[object, string, PropertyDescriptor | undefined]} */ ([owner, key, descriptor])
}

/** @param {readonly [object, string, PropertyDescriptor | undefined][]} list */
function restore(list) {
  for (const [owner, key, descriptor] of list) {
    if (descriptor) Object.defineProperty(owner, key, descriptor)
    // No own property before means the method was inherited, as performance.now is; deleting ours brings it back.
    else delete (/** @type {any} */ (owner))[key]
  }
}

function install() {
  const g = /** @type {any} */ (globalThis)
  /** @type {[object, string, string, string][]} */
  const targets = [...BANNED]
  if (g.performance) targets.push([g.performance, 'now', 'performance.now()', 'Use t, the time passed in, instead of the clock.'])
  if (g.requestAnimationFrame) {
    targets.push([g, 'requestAnimationFrame', 'requestAnimationFrame()', 'Draw from t; a player moves t from outside.'])
  }
  if (g.crypto) {
    if (typeof g.crypto.getRandomValues === 'function') {
      targets.push([g.crypto, 'getRandomValues', 'crypto.getRandomValues()', 'Use rand(...keys) so every render gets the same value.'])
    }
    if (typeof g.crypto.randomUUID === 'function') {
      targets.push([g.crypto, 'randomUUID', 'crypto.randomUUID()', 'Use rand(...keys) so every render gets the same value.'])
    }
  }
  saved = []
  for (const [owner, key, call, fix] of targets) {
    const entry = swap(owner, key, { value: () => fail(call, fix), configurable: true, writable: true })
    if (entry) saved.push(entry)
  }
  const dateEntry = swap(g, 'Date', { value: BannedDate, configurable: true, writable: true })
  if (dateEntry) saved.push(dateEntry)
}

function uninstall() {
  restore(saved)
  saved = []
}

/**
 * Runs fn with the clock and Math.random replaced by functions that throw. Nested calls share one installation.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function guarded(fn) {
  if (depth++ === 0) install()
  try {
    return fn()
  } finally {
    if (--depth === 0) uninstall()
  }
}

/**
 * Runs fn with a clock that a library may read, even inside a guarded call. Without `ms` it is the real clock, for a
 * library that reads it only to time itself, as Rapier's step does. With `ms`, Date.now() and performance.now() stand
 * still at that many milliseconds, for a library that seeds or schedules from the clock, so what it does follows t.
 * Math.random stays banned.
 * @template T
 * @param {() => T} fn
 * @param {number} [ms]
 * @returns {T}
 */
export function withClock(fn, ms) {
  if (ms === undefined && depth === 0) return fn()
  const g = /** @type {any} */ (globalThis)
  /** @type {[object, string][]} */
  const clocks = [[RealDate, 'now'], [g, 'Date']]
  if (g.performance) clocks.push([g.performance, 'now'])
  const before = clocks.map(([owner, key]) => /** @type {[object, string, PropertyDescriptor | undefined]} */ ([owner, key, Object.getOwnPropertyDescriptor(owner, key)]))
  /** @type {DateConstructor} */
  const FixedDate = ms === undefined ? RealDate : new Proxy(RealDate, {
    construct(target, args, newTarget) {
      const actual = args.length === 0 ? [ms] : args
      return Reflect.construct(target, actual, newTarget === FixedDate ? target : newTarget)
    },
    apply() {
      return new RealDate(ms).toString()
    },
  })
  for (const [owner, key] of clocks) {
    if (ms !== undefined) {
      const value = owner === g && key === 'Date' ? FixedDate : () => ms
      Object.defineProperty(owner, key, { value, configurable: true, writable: true })
      continue
    }
    const real = saved.find(([o, k]) => o === owner && k === key)?.[2]
    if (real) Object.defineProperty(owner, key, real)
    else delete (/** @type {any} */ (owner))[key]
  }
  try {
    return fn()
  } finally {
    restore(before)
  }
}
