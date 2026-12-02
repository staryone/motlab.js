// Live input for games: devices mapped to named actions, and a recorder that writes what the player did, tick by
// tick, so the same session replays exactly, renders to video, or scrubs backwards later.
import { inputTrack } from '../core/simulate.js'
import { withClock } from '../core/guard.js'

/**
 * What a game step sees for one tick: actions that are down, mapped to true or to an axis value, plus the pointer
 * when it is tracked. Only active actions are present, which keeps recordings small.
 * @typedef {Record<string, boolean | number | readonly [number, number]>} Input
 */

/**
 * A device control: a KeyboardEvent.code such as 'Space' or 'ArrowLeft'; 'pointer' for the primary pointer being
 * down; 'pad:0' for gamepad button 0; 'pad:axis0+' or 'pad:axis0-' for an axis pushed past half way; 'pad:axis0' for
 * the axis value itself.
 * @typedef {string} Binding
 */

const AXIS = /^pad:axis(\d+)([+-]?)$/
const BUTTON = /^pad:(\d+)$/

/**
 * Reads devices as named actions. Keys and the pointer are logged with their event times, so `readAt` can answer
 * for any recent moment however slowly frames arrive; gamepads have no events and are read as they are now.
 * @param {Record<string, Binding | Binding[]>} map Action name to one control or several.
 * @param {{ target?: EventTarget, element?: Element, size?: readonly [number, number] }} [options] target receives
 *   key events (default window); element receives pointer events, and with size the pointer is reported in scene px.
 */
export function controls(map, { target = globalThis, element, size } = {}) {
  const bindings = Object.entries(map).map(([action, list]) => /** @type {[string, string[]]} */ ([action, typeof list === 'string' ? [list] : [...list]]))
  // Key and pointer changes in time order; '*' lets go of everything, as when the window loses focus.
  /** @type {{ time: number, code: string, down: boolean }[]} */
  const log = []
  /** @type {{ time: number, point: [number, number] }[]} */
  const pointerLog = []

  const onKey = (/** @type {Event} */ event) => {
    const e = /** @type {KeyboardEvent} */ (event)
    // Keys the map uses would otherwise scroll the page.
    if (bindings.some(([, list]) => list.includes(e.code))) e.preventDefault()
    if (!e.repeat) log.push({ time: e.timeStamp, code: e.code, down: e.type === 'keydown' })
  }
  const onBlur = (/** @type {Event} */ e) => log.push({ time: e.timeStamp, code: '*', down: false })
  const onPointer = (/** @type {Event} */ event) => {
    const e = /** @type {PointerEvent} */ (event)
    if (e.type === 'pointerdown') log.push({ time: e.timeStamp, code: 'pointer', down: true })
    if (e.type === 'pointerup' || e.type === 'pointercancel') log.push({ time: e.timeStamp, code: 'pointer', down: false })
    if (element && size) {
      const box = element.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) {
        /** @type {[number, number]} */
        const point = [
          Math.round(((e.clientX - box.left) / box.width) * size[0] * 2) / 2,
          Math.round(((e.clientY - box.top) / box.height) * size[1] * 2) / 2,
        ]
        pointerLog.push({ time: e.timeStamp, point })
      }
    }
  }
  target.addEventListener('keydown', onKey)
  target.addEventListener('keyup', onKey)
  target.addEventListener('blur', onBlur)
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'pointermove']) element?.addEventListener(type, onPointer)

  // What is down after the first `applied` log entries; reads usually move forward, so this rarely starts over.
  /** @type {Set<string>} */
  let down = new Set()
  let applied = 0
  /** @param {number} time */
  const downAt = time => {
    if (applied > 0 && log[applied - 1].time > time) {
      down = new Set()
      applied = 0
    }
    while (applied < log.length && log[applied].time <= time) {
      const { code, down: pressed } = log[applied++]
      if (code === '*') down.clear()
      else if (pressed) down.add(code)
      else down.delete(code)
    }
    return down
  }

  /**
   * @param {Binding} binding @param {Set<string>} keys @param {Gamepad | null} pad
   * @returns {boolean | number}
   */
  const value = (binding, keys, pad) => {
    const axis = AXIS.exec(binding)
    if (axis) {
      const v = pad?.axes[Number(axis[1])] ?? 0
      if (axis[2] === '+') return v > 0.5
      if (axis[2] === '-') return v < -0.5
      // Rounded so recordings stay short and replay the same number.
      return Math.abs(v) < 0.1 ? 0 : Math.round(v * 1000) / 1000
    }
    const button = BUTTON.exec(binding)
    if (button) return pad?.buttons[Number(button[1])]?.pressed ?? false
    return keys.has(binding)
  }

  /** @param {number} time */
  const pointerAt = time => {
    let lo = 0
    let hi = pointerLog.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pointerLog[mid].time <= time) lo = mid + 1
      else hi = mid
    }
    return lo === 0 ? null : pointerLog[lo - 1].point
  }

  /**
   * The actions at `time` (event-time milliseconds, as performance.now() gives). A key pressed after `since` counts
   * as down even if it was already let go, so a tap shorter than a tick is not lost.
   * @param {number} time @param {number} [since]
   * @returns {Input}
   */
  const readAt = (time, since = time) => {
    const keys = new Set(downAt(time))
    for (let i = log.length - 1; i >= 0 && log[i].time > since; i--) if (log[i].down && log[i].time <= time) keys.add(log[i].code)
    const nav = /** @type {any} */ (globalThis).navigator
    const pad = nav?.getGamepads ? [...nav.getGamepads()].find(Boolean) ?? null : null
    /** @type {Input} */
    const out = {}
    for (const [action, list] of bindings) {
      for (const binding of list) {
        const v = value(binding, keys, pad)
        if (v === true || (typeof v === 'number' && v !== 0)) {
          out[action] = v
          break
        }
      }
    }
    if (element && size) {
      const p = pointerAt(time)
      if (p) out.pointer = p
    }
    return out
  }

  return {
    readAt,
    /** The actions now. */
    read: () => readAt(withClock(() => /** @type {any} */ (globalThis).performance?.now() ?? Infinity)),
    /** Stops listening. */
    destroy() {
      target.removeEventListener('keydown', onKey)
      target.removeEventListener('keyup', onKey)
      target.removeEventListener('blur', onBlur)
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'pointermove']) element?.removeEventListener(type, onPointer)
      log.length = 0
      pointerLog.length = 0
      down.clear()
      applied = 0
    },
  }
}

/**
 * Records live input per tick. Used as a simulation's input: a tick asked for the first time takes what `read`
 * returns for it and keeps it, and every later ask for that tick, seeking included, gets the kept value. That makes
 * a live session a pure function of its recording.
 * @param {(tick: number) => Input} read Called with the tick, such as tick => pad.readAt(start + tick * 1000 / hz,
 *   start + (tick - 1) * 1000 / hz), which reads what the player did at that tick's real time.
 * @param {{ hz?: number }} [options] Only written into the recording, for whoever replays it.
 */
export function recorder(read, { hz = 60 } = {}) {
  /** @type {Input[]} */
  const ticks = []
  let stopped = false
  /** @param {number} tick */
  const input = tick => {
    while (!stopped && ticks.length <= tick) ticks.push(read(ticks.length))
    return ticks[Math.min(tick, ticks.length - 1)] ?? {}
  }
  /** The recording as [tick, input] entries where something changed. */
  const entries = () => {
    /** @type {[number, Input][]} */
    const out = []
    let last = ''
    ticks.forEach((value, tick) => {
      const key = JSON.stringify(value)
      if (key !== last) out.push([tick, value])
      last = key
    })
    return out
  }
  const api = Object.assign(input, {
    /** Ends recording: later ticks repeat the last input. */
    stop() {
      stopped = true
    },
    entries,
    /** An inputTrack of what was recorded, for replays. */
    track: () => inputTrack(entries(), { initial: {} }),
    /** Plain data to save or send: hz and the changed entries. */
    toJSON: () => ({ hz, entries: entries() }),
  })
  /** How many ticks have been recorded. */
  return /** @type {typeof api & { readonly size: number }} */ (Object.defineProperty(api, 'size', { get: () => ticks.length }))
}

/**
 * A recording saved with toJSON, back as an input track.
 * @param {{ hz?: number, entries: [number, Input][] }} json
 */
export const fromRecording = json => inputTrack(json.entries, { initial: {} })
