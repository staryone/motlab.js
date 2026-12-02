import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group } from '../src/index.js'
import { canvasLayer } from '../src/adapters/canvas.js'
import { threeLayer } from '../src/adapters/three.js'
import { pixiLayer } from '../src/adapters/pixi.js'
import { lottie, frameAt } from '../src/adapters/lottie.js'
import { rive, animationTime } from '../src/adapters/rive.js'

// These libraries need a browser, so the tests stand in small fakes that record what the adapters ask of them.

/** A canvas that only keeps its size. */
class FakeCanvas {
  constructor(width = 300, height = 150) {
    this.width = width
    this.height = height
  }
  getContext() {
    return { canvas: this, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }
  }
}
Object.assign(globalThis, { OffscreenCanvas: FakeCanvas, document: { createElement: () => new FakeCanvas() } })

/** A 2D context under a scale, which records drawImage calls. @param {number} scale */
const fakeContext = scale => {
  /** @type {any[][]} */
  const drawn = []
  return { drawn, getTransform: () => ({ a: scale, b: 0, c: 0, d: scale }), drawImage: (/** @type {any[]} */ ...args) => drawn.push(args) }
}

/** Evaluates a layer node in a scene and draws it at t with a context at `scale`. @param {any} node @param {number} t */
const drawAt = (node, t, scale = 2) => {
  const [item] = /** @type {any[]} */ (scene({ duration: 10, size: [400, 300], root: group({}, [node]) }).evaluate(t))
  const ctx = fakeContext(scale)
  item.draw(ctx, t)
  return ctx.drawn
}

test('canvasLayer renders at the size it covers on screen and draws at (0, 0, w, h)', () => {
  /** @type {number[][]} */
  const asked = []
  const picture = new FakeCanvas()
  const node = canvasLayer({ id: 'ext', x: 10, w: 100, h: 50, render: (t, width, height) => (asked.push([t, width, height]), picture) })
  assert.deepEqual(drawAt(node, 1.5, 2), [[picture, 0, 0, 100, 50]])
  assert.deepEqual(asked, [[1.5, 200, 100]])
  drawAt(canvasLayer({ w: 100, h: 50, time: t => t * 2, render: (t, width, height) => (asked.push([t, width, height]), picture) }), 1, 1)
  assert.deepEqual(asked[1], [2, 100, 50])
  assert.throws(() => canvasLayer({ w: 0, h: 5, render: () => picture }), /w and h must be above 0/)
  assert.throws(() => canvasLayer(/** @type {any} */ ({ w: 5, h: 5 })), /render\(t, width, height\)/)
})

test('threeLayer updates, sizes the renderer and gives a perspective camera the layer aspect', () => {
  /** @type {string[]} */
  const calls = []
  const canvas = new FakeCanvas()
  const renderer = {
    domElement: canvas,
    setPixelRatio: (/** @type {number} */ r) => calls.push(`ratio ${r}`),
    setSize: (/** @type {number} */ w, /** @type {number} */ h) => { calls.push(`size ${w}x${h}`); canvas.width = w; canvas.height = h },
    render: () => calls.push('render'),
  }
  const camera = { isCamera: true, isPerspectiveCamera: true, aspect: 1, updateProjectionMatrix: () => calls.push('projection') }
  const node = threeLayer(/** @type {any} */ ({ w: 160, h: 90, renderer, scene: { isObject3D: true }, camera, update: (/** @type {number} */ t) => calls.push(`update ${t}`) }))
  assert.equal(camera.aspect, 160 / 90)
  drawAt(node, 0.5, 2)
  drawAt(node, 0.75, 2)
  // One render when the layer is made, so three.js builds its lookup textures outside the frame.
  assert.deepEqual(calls, ['projection', 'render', 'update 0.5', 'ratio 1', 'size 320x180', 'render', 'update 0.75', 'render'])
  assert.throws(() => threeLayer(/** @type {any} */ ({ w: 1, h: 1, renderer: {}, scene: {}, camera: {} })), /WebGLRenderer/)
})

test('pixiLayer renders the stage at the resolution the layer covers', () => {
  /** @type {any[]} */
  const calls = []
  const canvas = new FakeCanvas()
  const renderer = {
    canvas,
    resize: (/** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ resolution) => { calls.push(['resize', w, h, resolution]); canvas.width = w * resolution; canvas.height = h * resolution },
    render: (/** @type {any} */ options) => calls.push(['render', options.container.name]),
  }
  const stage = { name: 'stage', addChild() {} }
  const node = pixiLayer(/** @type {any} */ ({ w: 200, h: 100, renderer, stage, update: (/** @type {number} */ t) => calls.push(['update', t]) }))
  drawAt(node, 2, 2)
  assert.deepEqual(calls, [['update', 2], ['resize', 200, 100, 2], ['render', 'stage']])
  assert.throws(() => pixiLayer(/** @type {any} */ ({ w: 1, h: 1, renderer, stage: {} })), /Container/)
})

test('frameAt and animationTime hold, wrap and bounce like their players', () => {
  assert.equal(frameAt(1, 30, 60, false), 30)
  assert.equal(frameAt(5, 30, 60, false), 59)
  assert.equal(frameAt(2.5, 30, 60, true), 15)
  assert.equal(frameAt(-1, 30, 60, true), 0)
  assert.equal(animationTime(3, 2, 0), 2)
  assert.equal(animationTime(3, 2, 1), 1)
  assert.equal(animationTime(3, 2, 2), 1)
  assert.equal(animationTime(5, 2, 2), 1)
  assert.equal(animationTime(1, 0, 1), 0)
})

/** A Lottie JSON header: 2 seconds at 30 fps, 200 by 100 px. */
const LOTTIE = { v: '5.7.0', fr: 30, ip: 0, op: 60, w: 200, h: 100, layers: [] }

test('lottie seeks the shared player to the frame for each node, and resizes it to the layer', async () => {
  /** @type {any[]} */
  const calls = []
  const lottieWeb = {
    loadAnimation: (/** @type {any} */ config) => {
      calls.push(['load', config.renderer, config.autoplay, config.rendererSettings.dpr])
      const canvas = config.rendererSettings.context.canvas
      return {
        isLoaded: true,
        goToAndStop: (/** @type {number} */ frame, /** @type {boolean} */ isFrame) => calls.push(['seek', frame, isFrame]),
        resize: (/** @type {number} */ w, /** @type {number} */ h) => { calls.push(['resize', w, h]); canvas.width = w; canvas.height = h },
        destroy: () => calls.push(['destroy']),
      }
    },
  }
  const badge = await lottie(/** @type {any} */ (lottieWeb), { data: LOTTIE })
  assert.equal(badge.duration, 2)
  assert.deepEqual(badge.size, [200, 100])
  drawAt(badge.node({ loop: true }), 2.5, 1)
  drawAt(badge.node({ w: 100, h: 50, time: 1 }), 0, 2)
  badge.dispose()
  badge.dispose()
  assert.deepEqual(calls, [['load', 'canvas', false, 1], ['seek', 15, true], ['seek', 30, true], ['destroy']])
  await assert.rejects(lottie(/** @type {any} */ (lottieWeb), { data: { fr: 30 } }), /parsed Lottie JSON/)
})

/**
 * A Rive runtime with one artboard holding an animation "spin" and a state machine "main" with inputs speed (number),
 * on (boolean) and jump (trigger). Artboards log what is done to them.
 */
const fakeRive = () => {
  /** @type {any[]} */
  const log = []
  const TYPES = { bool: 59, number: 56, trigger: 58 }
  let made = 0
  const artboard = () => {
    const id = made++
    return {
      bounds: { minX: 0, minY: 0, maxX: 120, maxY: 80 },
      stateMachineCount: () => 1,
      animationCount: () => 1,
      stateMachineByIndex: () => ({ name: 'main' }),
      animationByIndex: () => ({ name: 'spin' }),
      stateMachineByName: (/** @type {string} */ name) => (name === 'main' ? { name } : null),
      // As the real runtime does, timing sits on the animation: 120 frames at 60 fps, looping.
      animationByName: (/** @type {string} */ name) => (name === 'spin' ? { name, duration: 120, fps: 60, loopValue: 1, speed: 1, enableWorkArea: false, workStart: 0, workEnd: 0 } : null),
      advance: (/** @type {number} */ dt) => log.push(['board', id, dt]),
      draw: () => log.push(['draw', id]),
      delete: () => log.push(['delete board', id]),
    }
  }
  const input = (/** @type {string} */ name, /** @type {number} */ type) => {
    const self = {
      name, type, value: /** @type {any} */ (undefined),
      asNumber: () => self, asBool: () => self, asTrigger: () => self,
      fire: () => log.push(['fire', name]),
    }
    return self
  }
  const runtime = {
    Fit: { contain: 1, cover: 2 },
    Alignment: { center: 4 },
    SMIInput: TYPES,
    CustomFileAssetLoader: class {
      constructor(/** @type {any} */ options) { this.loadContents = options.loadContents }
    },
    // The file holds one embedded image, which decodes a moment later, as in a browser.
    load: async (/** @type {any} */ _bytes, /** @type {any} */ loader) => {
      const image = { isImage: true, setRenderImage: () => log.push(['image set']) }
      log.push(['handled', loader.loadContents(image, new Uint8Array(8))])
      return { defaultArtboard: artboard, artboardByName: artboard, unref: () => log.push(['unref file']) }
    },
    decodeImage: (/** @type {any} */ _bytes, /** @type {any} */ done) => setTimeout(() => done({ unref: () => log.push(['unref']) }), 5),
    makeRenderer: () => ({ clear() {}, save() {}, restore() {}, delete: () => log.push(['delete renderer']), align: (/** @type {any[]} */ ...args) => log.push(['align', args[0], args[2].maxX]) }),
    resolveAnimationFrame: () => log.push(['flush']),
    LinearAnimationInstance: class {
      constructor() {
        this.time = 0.5
      }
      apply() { log.push(['apply', this.time]) }
      delete() { log.push(['delete linear']) }
    },
    StateMachineInstance: class {
      constructor(/** @type {any} */ machine, /** @type {any} */ board) {
        this.inputs = [input('speed', TYPES.number), input('on', TYPES.bool), input('jump', TYPES.trigger)]
        log.push(['machine', machine.name])
        this.board = board
      }
      inputCount() { return this.inputs.length }
      input(/** @type {number} */ i) { return this.inputs[i] }
      advance(/** @type {number} */ dt) { log.push(['step', dt, this.inputs[0].value, this.inputs[1].value]) }
      delete() {}
    },
  }
  /** @type {any[]} */
  const options = []
  const Rive = async (/** @type {any} */ o) => (options.push(o), runtime)
  return { Rive, log, options }
}

test('a Rive animation is posed by setting its time from t, wrapped by its loop', async () => {
  const { Rive, log } = fakeRive()
  const hero = await rive(/** @type {any} */ (Rive), { src: new Uint8Array(4), animation: 'spin' })
  assert.deepEqual(log.slice(0, 3), [['handled', true], ['image set'], ['unref']], 'embedded images are decoded before rive() resolves')
  assert.deepEqual(hero.size, [120, 80])
  drawAt(hero.node({ fit: 'cover' }), 2.5, 1)
  // Posed for t = 2.5, 0.5 s into its second loop, and drawn twice with a read between, as every pose is.
  assert.deepEqual(log.filter(([kind]) => kind === 'apply' || kind === 'align' || kind === 'flush'), [
    ['apply', 0.5 + 0.5], ['align', 2, 120], ['flush'], ['align', 2, 120], ['flush'],
  ])
})

test('a Rive state machine steps at hz with its inputs, and starts over to go back', async () => {
  const { Rive, log, options } = fakeRive()
  const hero = await rive(/** @type {any} */ (Rive), {
    src: new ArrayBuffer(4), hz: 10, wasm: '/rive.wasm',
    inputs: { speed: t => t * 10, on: t => t >= 0.2, jump: t => t >= 0.15 && t < 0.25 },
  })
  assert.equal(options[0].locateFile('rive.wasm'), '/rive.wasm')
  const node = hero.node()
  drawAt(node, 0.3, 1)
  const steps = log.filter(([kind]) => kind === 'step')
  assert.deepEqual(steps, [['step', 0, 0, false], ['step', 0.1, 0, false], ['step', 0.1, 1, false], ['step', 0.1, 2, true]])
  assert.deepEqual(log.filter(([kind]) => kind === 'fire'), [['fire', 'jump']])
  log.length = 0
  drawAt(node, 0.35, 1)
  assert.equal(log.filter(([kind]) => kind === 'step').length, 0, 'the same tick needs no step')
  drawAt(node, 0.1, 1)
  assert.deepEqual(log.filter(([kind]) => kind === 'delete board' || kind === 'machine').map(([kind]) => kind), ['delete board', 'machine'])
  assert.equal(log.filter(([kind]) => kind === 'step').length, 2)
})

test('rive refuses bad sources, missing names and inputs on an animation', async () => {
  const { Rive } = fakeRive()
  await assert.rejects(rive(/** @type {any} */ (Rive), { src: /** @type {any} */ ('hero.riv') }), /bytes/)
  await assert.rejects(rive(/** @type {any} */ (Rive), { src: new Uint8Array(1), stateMachine: 'nope' }), /no state machine "nope"/)
  await assert.rejects(rive(/** @type {any} */ (Rive), { src: new Uint8Array(1), animation: 'spin', inputs: { speed: 1 } }), /inputs drive a state machine/)
  const hero = await rive(/** @type {any} */ (Rive), { src: new Uint8Array(1), inputs: { missing: 1 } })
  assert.throws(() => drawAt(hero.node(), 0, 1), /no input "missing"/)
  assert.throws(() => hero.node({ fit: /** @type {any} */ ('stretch') }), /fit must be one of/)
})

test('rive.dispose() frees artboards, instances, renderers and file handles idempotently', async () => {
  const { Rive, log } = fakeRive()
  const hero = await rive(/** @type {any} */ (Rive), { src: new Uint8Array(4), animation: 'spin' })
  const node = hero.node()
  drawAt(node, 0.5, 1)
  log.length = 0
  hero.dispose()
  hero.dispose()
  assert.deepEqual(log.map(([kind]) => kind), ['delete linear', 'delete board', 'delete renderer', 'unref file'])
  assert.throws(() => drawAt(node, 0.5, 1), /disposed/)
})
