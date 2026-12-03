// Browser checks, run by scripts/browser-test.js in a headless browser, or opened from any server at the project root.
// Each scene is checked by verify, by verifyPixels in Canvas 2D and in WebGL2, and by drawing it as SVG.
import { scene, group, rect, ellipse, shape, text, path, image, video, mesh, transition, instances, track, ease, rand, verify, STRIDE, TRANSITIONS } from '../../src/index.js'
import { canvas2d, verifyPixels as canvasPixels } from '../../src/renderer/canvas2d.js'
import { svg } from '../../src/renderer/svg.js'
import { webgl2, verifyPixels as glPixels } from '../../src/renderer/webgl2.js'
import {
  glow, grain, satsuei, levels, curves, adjust, tint, colorize, colorMatrix, lut, chromaKey, parseCube, shadow, innerShadow,
  contactShadow, castShadow, tone, highlight, pixelate, dither, lighting, pointLight, sunLight, spotLight, distort, ripple,
  shockwave, bulge, swirl, crack, cornerPin, lightWrap,
} from '../../src/addons/fx.js'
import { ramp } from '../../src/addons/color.js'
import { stackSheet, spriteStack } from '../../src/addons/cel.js'
import { gridMesh } from '../../src/addons/deform.js'
import { animate, cascade } from '../../src/addons/text.js'

const W = 320
const H = 180

/** A small checker picture made on the spot, so the image and mesh checks need no file. */
async function checker() {
  const canvas = new OffscreenCanvas(64, 64)
  const c = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'))
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    c.fillStyle = (x + y) % 2 ? '#e8613c' : '#1f9e8f'
    c.fillRect(x * 8, y * 8, 8, 8)
  }
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

/** Eight 16 by 12 slices of a small car, bottom first, drawn on the spot. */
async function carSlices() {
  const canvas = new OffscreenCanvas(16 * 8, 12)
  const c = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'))
  for (let i = 0; i < 8; i++) {
    c.fillStyle = i < 2 ? '#222831' : i < 5 ? '#e8613c' : '#9fd3e8'
    const inset = i < 5 ? 1 : 3
    c.fillRect(i * 16 + inset, inset, 16 - 2 * inset, 12 - 2 * inset)
    if (i === 4) {
      c.fillStyle = '#ffffff'
      c.fillRect(i * 16 + 12, 4, 3, 4)
    }
  }
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

/** A 64 by 64 normal map of a dome, green up, made on the spot. */
async function domeNormals() {
  const canvas = new OffscreenCanvas(64, 64)
  const c = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'))
  const image = c.createImageData(64, 64)
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const nx = (x + 0.5 - 32) / 32
      const ny = (y + 0.5 - 32) / 32
      const r2 = nx * nx + ny * ny
      if (r2 >= 1) continue
      const nz = Math.sqrt(1 - r2)
      image.data.set([Math.round((nx * 0.5 + 0.5) * 255), Math.round((-ny * 0.5 + 0.5) * 255), Math.round((nz * 0.5 + 0.5) * 255), 255], (y * 64 + x) * 4)
    }
  }
  c.putImageData(image, 0, 0)
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

/** A .cube file with `fn` at every sample. @param {number} size @param {(r: number, g: number, b: number) => number[]} fn */
function cubeText(size, fn) {
  const lines = [`LUT_3D_SIZE ${size}`]
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) lines.push(fn(r / (size - 1), g / (size - 1), b / (size - 1)).join(' '))
  return lines.join('\n')
}

/** A colourful strip to grade: a hue gradient over a dark to light one. @param {number} x @param {number} y */
const swatch = (x, y) => group({ x, y }, [
  rect({ w: 96, h: 76, fill: { type: 'linear', x0: 0, y0: 0, x1: 96, y1: 0, stops: [[0, '#e8613c'], [0.33, '#f2d04b'], [0.66, '#1f9e8f'], [1, '#5b4bd6']] } }),
  rect({ w: 96, h: 76, fill: { type: 'linear', x0: 0, y0: 0, x1: 0, y1: 76, stops: [[0, 'rgba(255, 255, 255, 0.6)'], [0.5, 'rgba(0, 0, 0, 0)'], [1, 'rgba(0, 0, 0, 0.8)']] } }),
])

/** @param {string} picture @param {string} car @param {string} dome */
const scenes = (picture, car, dome) => ({
  'shapes and text': scene({
    duration: 1,
    size: [W, H],
    background: '#101826',
    root: group({}, [
      rect({ x: track([[0, -100], [0.6, 20, ease.outCubic]]), y: 20, w: 120, h: 60, radius: 10, fill: { type: 'linear', x0: 0, y0: 0, x1: 120, y1: 0, stops: [[0, '#ff6f61'], [1, '#ffb347']] } }),
      ellipse({ x: 200, y: 30, w: 80, h: 80, fill: '#6ec6ff', stroke: '#ffffff', strokeWidth: 3, rotation: t => 90 * t }),
      shape({ path: path().moveTo(20, 160).bezierCurveTo(80, 100, 160, 200, 300, 120), stroke: '#9be15d', strokeWidth: 4, dash: [8, 6] }),
      text({ text: 'motlab.js', x: 20, y: 130, font: '700 28px sans-serif', fill: '#e8ecf4', split: 'grapheme', perUnit: animate(cascade({ each: 0.05, duration: 0.4, ease: ease.outBack }), { y: 20, opacity: 0 }) }),
    ]),
  }),
  layers: scene({
    duration: 1,
    size: [W, H],
    background: '#202444',
    root: group({}, [
      group({ blend: 'screen', effects: [glow({ radius: 8 }), grain({ amount: 0.05 })] }, [
        ...Array.from({ length: 12 }, (_, i) => ellipse({ x: rand('dot', i, 'x') * W, y: rand('dot', i, 'y') * H, w: 30, h: 30, fill: '#ffb347', opacity: t => 0.5 + 0.5 * Math.sin(t * 6 + i) })),
      ]),
      group({ matte: { node: text({ text: 'MATTE', x: 20, y: 150, font: '900 64px sans-serif' }) }, motionBlur: { samples: 4 }, effects: [glow({ radius: 4 })] }, [
        rect({ x: t => -200 + 600 * t, w: 200, h: H, fill: '#6ec6ff' }),
      ]),
      group({ effects: satsuei({ grain: false }) }, [rect({ x: 220, y: 20, w: 80, h: 60, fill: '#ff6f61' })]),
    ]),
  }),
  transitions: scene({
    duration: 1,
    size: [W, H],
    root: group({}, TRANSITIONS.map((effect, i) => group({ x: (i % 3) * 106, y: Math.floor(i / 3) * 90 }, [
      transition({ progress: t => t, effect, box: [0, 0, 100, 84] }, [rect({ w: 100, h: 84, fill: '#e8613c' }), rect({ w: 100, h: 84, fill: '#1f9e8f' })]),
    ]))),
  }),
  'images, meshes and instances': scene({
    duration: 1,
    size: [W, H],
    background: '#0b0e1a',
    assets: { images: { checker: picture } },
    root: group({}, [
      image({ src: 'checker', x: 10, y: 10, w: 64, h: 64, rotation: t => 20 * t }),
      mesh({ src: 'checker', x: 100, y: 10, ...(() => {
        const grid = gridMesh({ box: [0, 0, 96, 96], columns: 4, rows: 4, crop: [0, 0, 64, 64] })
        return { uvs: grid.uvs, triangles: grid.triangles, points: (/** @type {number} */ t) => grid.points.map((v, k) => (k % 2 ? v + Math.sin(grid.points[k - 1] / 20 + t * 4) * 6 : v)) }
      })() }),
      instances({
        base: ellipse({ w: 6, h: 6, anchor: [3, 3], fill: '#ffffff' }),
        colors: ['#ffb347', '#6ec6ff'],
        scale: t => (t < 0.1 ? 0 : 1),
        data: t => {
          const data = new Float32Array(500 * STRIDE)
          for (let i = 0; i < 500; i++) {
            data[i * STRIDE] = 220 + Math.cos(i + t) * (10 + (i % 50))
            data[i * STRIDE + 1] = 90 + Math.sin(i * 1.3 + t) * (10 + (i % 40))
            data[i * STRIDE + 3] = data[i * STRIDE + 4] = 0.5 + (i % 5) / 5
            data[i * STRIDE + 5] = 1
            data[i * STRIDE + 6] = i % 2
          }
          return data
        },
      }),
    ]),
  }),
  'colour grading': scene({
    duration: 1,
    size: [W, H],
    background: '#202020',
    root: group({}, [
      group({ effects: [levels({ black: 0.1, white: track([[0, 0.9], [1, 0.7]]), gamma: [1.4, 1, 0.8] })] }, [swatch(4, 4)]),
      group({ effects: [curves({ points: [[0, 0], [0.3, 0.2], [0.7, 0.85], [1, 1]], blue: [[0, 0.1], [1, 0.9]] })] }, [swatch(110, 4)]),
      group({ effects: [adjust({ exposure: 0.3, contrast: 1.2, saturation: t => 1.5 - t, hue: 40 })] }, [swatch(216, 4)]),
      group({ effects: [tint({ black: '#1a0b2e', white: '#ffd9a0', amount: 0.8 })] }, [swatch(4, 96)]),
      group({ effects: [colorize({ multiply: '#ff9ec7', screen: 'rgba(40, 80, 255, 0.5)' })] }, [swatch(110, 96)]),
      group({ effects: [colorMatrix([0.2, 0.7, 0.1, 0, 0, 0.6, 0.3, 0.1, 0, 0.05, 0.1, 0.1, 0.8, 0, 0, 0, 0, 0, 1, 0])] }, [swatch(216, 96)]),
    ]),
  }),
  'luts and key': scene({
    duration: 1,
    size: [W, H],
    background: '#101826',
    root: group({}, [
      group({ effects: [lut(parseCube(cubeText(9, (r, g, b) => [r * 0.9 + 0.1 * b, g ** 1.3, Math.min(1, b * 0.7 + 0.25 * r)])), { amount: t => 0.5 + 0.5 * t })] }, [swatch(4, 4)]),
      group({ effects: [lut(parseCube('LUT_1D_SIZE 4\n0 0 0.1\n0.4 0.3 0.35\n0.8 0.75 0.6\n1 1 0.9'))] }, [swatch(110, 4)]),
      group({ effects: [chromaKey({ color: '#33b240' })] }, [
        rect({ x: 216, y: 4, w: 96, h: 76, fill: '#33b240' }),
        ellipse({ x: 236, y: 14, w: 56, h: 56, fill: '#e8b090' }),
        rect({ x: 216, y: 44, w: 96, h: 20, fill: '#2a8a35' }),
        rect({ x: 220, y: 66, w: 30, h: 10, fill: '#b8d8b0' }),
      ]),
    ]),
  }),
  'shadows and tone': scene({
    duration: 1,
    size: [W, H],
    background: '#e9e4dc',
    root: group({}, [
      group({ effects: [shadow({ y: t => 4 + 8 * t, blur: 10 })] }, [rect({ x: 16, y: 16, w: 90, h: 60, radius: 10, fill: '#ffffff' })]),
      group({ effects: [contactShadow({ ground: 160 }), castShadow({ ground: 160, angle: t => 30 + 20 * t })] }, [
        ellipse({ x: 140, y: 80, w: 40, h: 60, fill: '#2d6cdf' }),
        ellipse({ x: 146, y: 50, w: 28, h: 28, fill: '#f2c9a0' }),
        rect({ x: 148, y: 130, w: 8, h: 30, fill: '#1d2b4a' }),
        rect({ x: 164, y: 130, w: 8, h: 30, fill: '#1d2b4a' }),
      ]),
      group({ effects: [tone({ angle: t => 30 + 60 * t, distance: 18 }), highlight({ distance: 5 })] }, [ellipse({ x: 210, y: 30, w: 90, h: 90, fill: '#e8613c' })]),
      group({ effects: [innerShadow({ x: 3, y: 3, blur: 4, spread: 0.3 }), shadow({ y: 3, blur: 2, spread: 0.5, color: 'rgba(0, 0, 0, 0.3)' })] }, [
        rect({ x: 16, y: 110, w: 90, h: 50, radius: 25, fill: '#9be15d' }),
      ]),
    ]),
  }),
  'pixel art': scene({
    duration: 1,
    size: [W, H],
    background: '#1a1c2c',
    root: group({}, [
      group({ effects: [pixelate(4), dither({ palette: ['#1a1c2c', ...ramp('#3b5dc9', { steps: 5 }), ...ramp('#ef7d57', { steps: 5 })], size: 4 })] }, [
        rect({ w: W / 2, h: H, fill: { type: 'linear', x0: 0, y0: 0, x1: 0, y1: H, stops: [[0, '#3b5dc9'], [1, '#ef7d57']] } }),
        ellipse({ x: t => 30 + 40 * t, y: 40, w: 70, h: 70, fill: '#ffcd75' }),
      ]),
      group({ effects: [dither({ levels: 3, matrix: 8 })] }, [
        rect({ x: W / 2, w: W / 2, h: H, fill: { type: 'linear', x0: 0, y0: 0, x1: W / 2, y1: 0, stops: [[0, '#000000'], [1, '#41a6f6']] } }),
      ]),
    ]),
  }),
  'stacks and tint': scene({
    duration: 1,
    size: [W, H],
    background: '#c9d6a3',
    assets: { images: { checker: picture, car } },
    root: group({}, [
      spriteStack({ sheet: stackSheet({ slices: 8, size: [16, 12] }), src: 'car', x: 90, y: 120, scale: 5, angle: t => 30 + 120 * t, shade: 0.35 }),
      spriteStack({ sheet: stackSheet({ slices: 8, size: [16, 12] }), src: 'car', x: 200, y: 140, scale: 3, pitch: 35, angle: t => -60 * t }),
      image({ src: 'checker', x: 230, y: 20, w: 64, h: 64, tint: t => (t > 0.5 ? 'rgba(255, 255, 255, 1)' : '#6ec6ff'), rotation: 10 }),
    ]),
  }),
  lighting: scene({
    duration: 1,
    size: [W, H],
    background: '#000000',
    assets: { images: { dome } },
    root: group({}, [
      group({ effects: [lighting({
        lights: [
          pointLight({ x: t => 60 + 120 * t, y: 50, z: 50, radius: 200, color: '#ffd9a0', intensity: 1.4 }),
          spotLight({ x: 300, y: 10, z: 70, angle: 140, cone: 16, edge: 8, color: '#7fb2ff', radius: 380 }),
          sunLight({ angle: 60, elevation: 25, color: '#40302a', intensity: 0.5 }),
        ],
        ambient: '#121218', bevel: 3, specular: 0.25, softness: 0.4,
        occluders: group({}, [rect({ x: 150, y: 70, w: 20, h: 40 }), ellipse({ x: 50, y: 110, w: 28, h: 28 })]),
      })] }, [
        rect({ w: W, h: H, fill: '#9a8f80' }),
        rect({ x: 150, y: 70, w: 20, h: 40, fill: '#5a4a3a' }),
        ellipse({ x: 50, y: 110, w: 28, h: 28, fill: '#3a6a4a' }),
      ]),
      group({ effects: [lighting({ lights: [pointLight({ x: t => 230 + 60 * t, y: 120, z: 40 })], ambient: '#202028', bevel: 0, specular: 0.5, normals: image({ src: 'dome', x: 268, y: 138, w: 56, h: 56, anchor: [28, 28], rotation: t => 90 * t }) })] }, [
        ellipse({ x: 240, y: 110, w: 56, h: 56, fill: '#e8613c' }),
      ]),
    ]),
  }),
  'warps, pin and wrap': scene({
    duration: 1,
    size: [W, H],
    background: '#f2ede4',
    root: group({}, [
      group({ effects: [distort([ripple({ x: 50, y: 40, start: 0 }), bulge({ x: 140, y: 40, amount: 0.5, radius: 35 }), swirl({ x: 230, y: 40, angle: t => 3 * t, radius: 40 }), crack({ x: 80, y: 120, radius: 50, seed: 2 }), shockwave({ x: 170, y: 120, start: 0, speed: 80, width: 18 })])] }, [
        ...Array.from({ length: 16 }, (_, i) => rect({ x: i * 18, w: 9, h: 160, fill: i % 2 ? '#e8613c' : '#1f9e8f' })),
      ]),
      rect({ x: 200, y: 90, w: 120, h: 90, fill: { type: 'linear', x0: 200, y0: 0, x1: 320, y1: 0, stops: [[0, '#ffe38a'], [1, '#5b7cff']] } }),
      group({ effects: [cornerPin({ box: [0, 0, 80, 50], to: t => [[215, 100 + 10 * t], [305, 105], [300, 170], [210, 160]] }), lightWrap({ radius: 6, amount: 0.7 })] }, [
        rect({ w: 80, h: 50, fill: '#202838' }),
        text({ text: 'PIN', x: 14, y: 34, font: '900 26px sans-serif', fill: '#ffffff' }),
      ]),
    ]),
  }),
  footage: scene({
    duration: 1,
    size: [W, H],
    assets: { videos: { clip: '../fixtures/frames.mp4' } },
    root: group({}, [
      video({ src: 'clip', w: W, h: H, time: t => t * 0.8 }),
      video({ src: 'clip', x: 10, y: 10, w: 80, h: 48, crop: [0, 0, 80, 48], time: t => t * 0.5 }),
    ]),
  }),
})

// How close other renderers must come to Canvas 2D, as a mean difference per channel out of 255, at t = 0.5.
/** @type {Record<string, Record<string, number>>} */
const AGREE = {
  'colour grading': { webgl2: 1, svg: 1.5 },
  'luts and key': { webgl2: 1.5 },
  'shadows and tone': { webgl2: 1.5, svg: 2 },
  'pixel art': { webgl2: 1.5 },
  // SVG drawn as an image may not load blob: pictures, so scenes with images compare WebGL2 only.
  'stacks and tint': { webgl2: 3 },
  lighting: { webgl2: 1 },
  'warps, pin and wrap': { webgl2: 1 },
}

/**
 * One frame's RGBA pixels from a renderer, top row first.
 * @param {'canvas2d' | 'webgl2' | 'svg'} kind @param {import('../../src/core/scene.js').Scene} s @param {number} t
 * @returns {Promise<Uint8ClampedArray>}
 */
async function framePixels(kind, s, t) {
  const list = s.evaluate(t)
  const [w, h] = s.size
  if (kind === 'canvas2d') {
    const draw = canvas2d(new OffscreenCanvas(1, 1), { willReadFrequently: true })
    await draw.load(s)
    await draw.prepare(list)
    draw(list)
    return draw.context.getImageData(0, 0, w, h).data
  }
  if (kind === 'webgl2') {
    const draw = webgl2(new OffscreenCanvas(1, 1), { preserveDrawingBuffer: true })
    await draw.load(s)
    await draw.prepare(list)
    draw(list)
    const raw = new Uint8Array(w * h * 4)
    draw.gl.readPixels(0, 0, w, h, draw.gl.RGBA, draw.gl.UNSIGNED_BYTE, raw)
    draw.dispose({ loseContext: true })
    const out = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4)
    return out
  }
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const vector = svg(element)
  await vector.load(s)
  await vector.prepare(list)
  vector(list)
  const url = URL.createObjectURL(new Blob([vector.toString()], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = new OffscreenCanvas(w, h)
    const c = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }))
    c.drawImage(img, 0, 0, w, h)
    return c.getImageData(0, 0, w, h).data
  } finally {
    URL.revokeObjectURL(url)
    vector.dispose()
  }
}

/** @param {Uint8ClampedArray} a @param {Uint8ClampedArray} b */
function meanDifference(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
  return sum / ((a.length / 4) * 3)
}

/** @param {string} name @param {import('../../src/core/scene.js').Scene} s */
async function check(name, s) {
  /** @type {Record<string, string>} */
  const row = {}
  const fps = 15
  const v = verify(s, { fps })
  row.verify = v.ok ? 'ok' : `${v.mismatches.length} frames differ`
  const c = await canvasPixels(s, { fps })
  row.canvas2d = c.ok ? 'ok' : `${c.mismatches.length} frames differ`
  const g = await glPixels(s, { fps })
  row.webgl2 = g.ok ? 'ok' : `${g.mismatches.length} frames differ`
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const vector = svg(element)
  await vector.load(s)
  for (let f = 0; f < s.frameCount(fps); f++) {
    const list = s.evaluate(s.frameTime(f, fps))
    await vector.prepare(list)
    vector(list)
  }
  vector.dispose()
  row.svg = 'ok'
  const limits = AGREE[name]
  if (limits) {
    const base = await framePixels('canvas2d', s, 0.5)
    for (const [kind, max] of Object.entries(limits)) {
      const diff = meanDifference(base, await framePixels(/** @type {'webgl2' | 'svg'} */ (kind), s, 0.5))
      row[`${kind} matches`] = diff <= max ? 'ok' : `differs by ${diff.toFixed(2)} (limit ${max})`
    }
  }
  return row
}

const out = /** @type {{ browser: string, results: Record<string, Record<string, string>>, pass: boolean, error?: string }} */ ({
  browser: navigator.userAgent, results: {}, pass: false,
})
const table = /** @type {HTMLElement} */ (document.getElementById('results'))
try {
  for (const [name, s] of Object.entries(scenes(await checker(), await carSlices(), await domeNormals()))) {
    try {
      out.results[name] = await check(name, s)
    } catch (error) {
      out.results[name] = { error: String(error instanceof Error ? error.message : error) }
    }
    table.textContent = JSON.stringify(out.results, null, 2)
  }
  out.pass = Object.values(out.results).every(row => Object.values(row).every(v => v === 'ok'))
} catch (error) {
  out.error = String(error instanceof Error ? error.stack : error)
}
table.textContent = JSON.stringify(out, null, 2)
// scripts/browser-test.js reads this line from the console.
console.log(`MOTLAB-BROWSER-TEST ${JSON.stringify(out)}`)
