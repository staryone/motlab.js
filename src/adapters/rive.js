// Rive files inside a motlab scene, drawn by Rive's canvas runtime (@rive-app/canvas-advanced). A linear animation is
// a seek: its time is set from t. A state machine only moves forward, so it steps at a fixed rate from its start, and
// drawing an earlier moment starts it over; each tick is the same whichever way it was reached.
import { canvasLayer } from './canvas.js'
import { at } from '../core/math.js'
import { makeSurface } from '../renderer/pixels.js'
import { withClock } from '../core/guard.js'

/** @typedef {import('@rive-app/canvas-advanced').RiveCanvas} RiveCanvas */
/** @typedef {import('@rive-app/canvas-advanced').Artboard} Artboard */
/** @typedef {import('@rive-app/canvas-advanced').File} RiveFile */
/** @typedef {import('@rive-app/canvas-advanced').SMIInput} SMIInput */
/** @typedef {typeof import('@rive-app/canvas-advanced').default} RiveFactory */
/** @typedef {import('../core/nodes.js').CommonProps} CommonProps */
/** @typedef {import('../core/nodes.js').Node} Node */
/**
 * @template T
 * @typedef {import('../core/math.js').Value<T>} Value
 */
/** @typedef {'fill' | 'contain' | 'cover' | 'fitWidth' | 'fitHeight' | 'none' | 'scaleDown'} Fit */
/**
 * @typedef {'topLeft' | 'topCenter' | 'topRight' | 'centerLeft' | 'center' | 'centerRight' | 'bottomLeft' |
 *   'bottomCenter' | 'bottomRight'} Alignment
 */

// Rive reads the clock when it makes a state machine and when it draws, and what it draws depends on the time between
// draws. Every call into Rive sees the clock stand still at this moment, so a pose looks the same however it was reached.
const STILL = 0

const TICK_EPSILON = 1e-9
/** @type {Fit[]} */
const FITS = ['fill', 'contain', 'cover', 'fitWidth', 'fitHeight', 'none', 'scaleDown']

/** Runtimes by factory and wasm address, so files share one WebAssembly instance. @type {WeakMap<RiveFactory, Map<string, Promise<RiveCanvas>>>} */
const runtimes = new WeakMap()

/** @param {RiveFactory} Rive @param {string | undefined} wasm */
function runtimeFor(Rive, wasm) {
  let byWasm = runtimes.get(Rive)
  if (!byWasm) runtimes.set(Rive, (byWasm = new Map()))
  const key = wasm ?? ''
  let runtime = byWasm.get(key)
  if (!runtime) byWasm.set(key, (runtime = Rive(wasm ? { locateFile: () => wasm } : undefined)))
  return runtime
}

/**
 * The time to set on a linear animation `seconds` into playing it, from its start: one-shot animations hold their
 * end, loops wrap, and ping-pong runs back and forth.
 * @param {number} seconds @param {number} duration @param {number} loopValue 0 one-shot, 1 loop, 2 ping-pong.
 */
export function animationTime(seconds, duration, loopValue) {
  const s = Math.max(0, seconds)
  if (!(duration > 0)) return 0
  if (loopValue === 1) return s % duration
  if (loopValue === 2) {
    const k = s % (2 * duration)
    return k <= duration ? k : 2 * duration - k
  }
  return Math.min(s, duration)
}

/**
 * Loads a .riv file and waits until the images and fonts inside it are decoded. Left to the runtime they decode in
 * the background, and the first frames drawn would show without them.
 * @param {RiveCanvas} runtime @param {Uint8Array} bytes
 * @returns {Promise<RiveFile>}
 */
async function loadFile(runtime, bytes) {
  /** @type {Promise<void>[]} */
  const decoding = []
  const loader = new runtime.CustomFileAssetLoader({
    /** @param {any} asset @param {Uint8Array} contents */
    loadContents(asset, contents) {
      // An asset kept outside the file arrives without bytes; the runtime fetches it, which cannot be waited for.
      if (!contents || contents.length === 0) return false
      if (asset.isImage) {
        decoding.push(new Promise(done => runtime.decodeImage(contents, image => {
          asset.setRenderImage(image)
          image.unref()
          done()
        })))
        return true
      }
      if (asset.isFont) {
        decoding.push(new Promise(done => runtime.decodeFont(contents, font => {
          asset.setFont(font)
          font.unref()
          done()
        })))
        return true
      }
      return false
    },
  })
  const file = await runtime.load(bytes, loader)
  await Promise.all(decoding)
  return file
}

/**
 * Loads a Rive file to place in scenes. Each node() gets its own artboard, so copies can show different moments.
 * @param {RiveFactory | { default: RiveFactory }} Rive @rive-app/canvas-advanced: its default export, or the whole
 *   module.
 * @param {{ src: ArrayBuffer | Uint8Array, wasm?: string, artboard?: string, animation?: string,
 *   stateMachine?: string, inputs?: Record<string, Value<number | boolean>>, hz?: number }} options
 *   src is the .riv file's bytes; wasm is where rive.wasm is served (by default Rive's CDN). Name an animation or a
 *   state machine; with neither, the artboard's first state machine plays, or its first animation. inputs drive the
 *   state machine's inputs by name: numbers and booleans are set every tick, and a trigger fires when its Value turns
 *   true. hz (default 60) is the state machine's tick rate.
 * @returns {Promise<{ size: [number, number],
 *   node: (props?: CommonProps & { w?: number, h?: number, time?: Value<number>, fit?: Fit, alignment?: Alignment }) => Node,
 *   dispose: () => void }>}
 *   size is the artboard's. A node is w by h px (default: the artboard's size) and plays from its local time, or from
 *   `time`; fit (default 'contain') and alignment (default 'center') place the artboard in it.
 */
export async function rive(Rive, { src, wasm, artboard, animation, stateMachine, inputs = {}, hz = 60 }) {
  const factory = typeof Rive === 'function' ? Rive : Rive?.default
  if (typeof factory !== 'function') throw new TypeError('rive: pass @rive-app/canvas-advanced, as in import Rive from \'@rive-app/canvas-advanced\'')
  if (!(src instanceof ArrayBuffer || src instanceof Uint8Array)) throw new TypeError('rive: src must be the .riv file\'s bytes, an ArrayBuffer or Uint8Array')
  if (animation !== undefined && stateMachine !== undefined) throw new TypeError('rive: name an animation or a state machine, not both')
  if (!(hz > 0) || hz === Infinity) throw new RangeError(`rive: hz must be a positive number, got ${hz}`)
  const runtime = await runtimeFor(factory, wasm)
  const file = await loadFile(runtime, src instanceof Uint8Array ? src : new Uint8Array(src))

  /** @returns {Artboard} */
  const board = () => {
    const made = artboard === undefined ? file.defaultArtboard() : file.artboardByName(artboard)
    if (!made) throw new RangeError(`rive: no artboard "${artboard}"`)
    return made
  }
  const probe = board()
  const box = probe.bounds
  /** @type {[number, number]} */
  const size = [box.maxX - box.minX, box.maxY - box.minY]
  const machine = stateMachine ?? (animation === undefined && probe.stateMachineCount() > 0 ? probe.stateMachineByIndex(0).name : undefined)
  const clip = machine === undefined ? animation ?? (probe.animationCount() > 0 ? probe.animationByIndex(0).name : undefined) : undefined
  if (machine === undefined && clip === undefined) throw new RangeError('rive: the artboard has no animation or state machine to play')
  if (machine !== undefined && !probe.stateMachineByName(machine)) throw new RangeError(`rive: no state machine "${machine}"`)
  if (clip !== undefined && !probe.animationByName(clip)) throw new RangeError(`rive: no animation "${clip}"`)
  if (clip !== undefined && Object.keys(inputs).length > 0) throw new TypeError('rive: inputs drive a state machine, and this node plays an animation')
  probe.delete()

  /** @type {(() => void)[]} */
  const cleanups = []
  let disposed = false

  return {
    size,
    dispose() {
      if (disposed) return
      disposed = true
      for (const fn of cleanups) fn()
      cleanups.length = 0
      file.unref?.()
    },
    node({ w = size[0], h = size[1], fit = 'contain', alignment = 'center', ...props } = {}) {
      if (!FITS.includes(fit)) throw new RangeError(`rive: fit must be one of ${FITS.join(', ')}`)
      const canvas = makeSurface(Math.round(w), Math.round(h))
      // A context made for reading back is drawn on the CPU, which gives the same pixels on every draw; Chrome's GPU
      // Canvas 2D does not always. Rive then draws into this same context.
      const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }))
      const renderer = runtime.makeRenderer(canvas)
      /** Draws an artboard over the whole canvas. @param {Artboard} shown */
      const paint = shown => withClock(() => {
        renderer.clear()
        renderer.save()
        renderer.align(runtime.Fit[fit], runtime.Alignment[alignment], { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height }, shown.bounds)
        shown.draw(renderer)
        renderer.restore()
        // Canvas renderers queue their drawing until this flush.
        runtime.resolveAnimationFrame()
      }, STILL)
      const player = machine === undefined ? linear(runtime, board, /** @type {string} */ (clip)) : stepped(runtime, board, machine, inputs, hz)
      cleanups.push(() => {
        player.dispose()
        renderer.delete?.()
      })
      return canvasLayer({
        ...props,
        w,
        h,
        render(t, width, height) {
          if (disposed) throw new Error('rive: this file has been disposed')
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
          }
          const shown = player.at(t)
          // At some poses a first draw still shows parts of the pose drawn before it, until something reads the canvas
          // back. Reading one pixel and drawing again gives the pose alone, whether it was reached in order or by a seek.
          paint(shown)
          context.getImageData(0, 0, 1, 1)
          paint(shown)
          return canvas
        },
      })
    },
  }
}

/**
 * A linear animation's timing, as the runtime gives it on the animation rather than its instance: lengths are in
 * frames, and a work area, when enabled, trims the animation.
 * @typedef {{ duration: number, fps: number, loopValue: number, speed: number, enableWorkArea: boolean,
 *   workStart: number, workEnd: number }} Timing
 */

/**
 * A linear animation posed at any time by setting its time. A negative speed plays it backwards.
 * @param {RiveCanvas} runtime @param {() => Artboard} board @param {string} name
 * @returns {{ at: (t: number) => Artboard, dispose: () => void }}
 */
function linear(runtime, board, name) {
  const artboard = board()
  const clip = artboard.animationByName(name)
  const timing = /** @type {Timing} */ (/** @type {unknown} */ (clip))
  const instance = withClock(() => new runtime.LinearAnimationInstance(clip, artboard), STILL)
  // A new instance starts at the start of its work area.
  const begin = instance.time
  const seconds = (timing.enableWorkArea ? timing.workEnd - timing.workStart : timing.duration) / timing.fps
  const speed = timing.speed || 1
  return {
    at(t) {
      const k = animationTime(t * Math.abs(speed), seconds, timing.loopValue)
      withClock(() => {
        instance.time = begin + (speed < 0 ? seconds - k : k)
        instance.apply(1)
        artboard.advance(0)
      }, STILL)
      return artboard
    },
    dispose() {
      instance.delete?.()
      artboard.delete?.()
    },
  }
}

/**
 * A state machine stepped at hz from its start. Tick n is reached by stepping forward from the last tick drawn, or
 * from a fresh artboard when n lies before it.
 * @param {RiveCanvas} runtime @param {() => Artboard} board @param {string} name
 * @param {Record<string, Value<number | boolean>>} inputs @param {number} hz
 * @returns {{ at: (t: number) => Artboard, dispose: () => void }}
 */
function stepped(runtime, board, name, inputs, hz) {
  const dt = 1 / hz
  /** @type {{ artboard: Artboard, machine: import('@rive-app/canvas-advanced').StateMachineInstance, tick: number,
   *   bound: [SMIInput, Value<number | boolean>, boolean][] } | null} */
  let run = null

  /** Sets the inputs for the tick that starts at time `t`. @param {number} t */
  const feed = t => {
    if (!run) return
    for (const entry of run.bound) {
      const [input, value, was] = entry
      const now = at(value, t)
      if (input.type === runtime.SMIInput.trigger) {
        if (now && !was) input.asTrigger().fire()
        entry[2] = Boolean(now)
      } else if (input.type === runtime.SMIInput.bool) input.asBool().value = Boolean(now)
      else input.asNumber().value = Number(now)
    }
  }

  const restart = () => {
    if (run) {
      run.machine.delete()
      run.artboard.delete()
    }
    const artboard = board()
    const machine = withClock(() => new runtime.StateMachineInstance(artboard.stateMachineByName(name), artboard), STILL)
    /** @type {Map<string, SMIInput>} */
    const byName = new Map()
    for (let i = 0; i < machine.inputCount(); i++) byName.set(machine.input(i).name, machine.input(i))
    run = {
      artboard,
      machine,
      tick: 0,
      bound: Object.entries(inputs).map(([key, value]) => {
        const input = byName.get(key)
        if (!input) throw new RangeError(`rive: state machine "${name}" has no input "${key}". Inputs are ${[...byName.keys()].join(', ')}`)
        return /** @type {[SMIInput, Value<number | boolean>, boolean]} */ ([input, value, false])
      }),
    }
    feed(0)
    withClock(() => {
      machine.advance(0)
      artboard.advance(0)
    }, STILL)
  }

  return {
    at(t) {
      const target = Math.floor(Math.max(0, t) * hz + TICK_EPSILON)
      if (!run || target < run.tick) restart()
      const live = /** @type {NonNullable<typeof run>} */ (run)
      while (live.tick < target) {
        if (live.tick > 0) feed(live.tick * dt)
        withClock(() => {
          live.machine.advance(dt)
          live.artboard.advance(dt)
        }, STILL)
        live.tick++
      }
      return live.artboard
    },
    dispose() {
      if (!run) return
      run.machine.delete?.()
      run.artboard.delete?.()
      run = null
    },
  }
}
