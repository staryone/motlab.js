// Browser checks, run by scripts/browser-test.js in a headless browser, or opened from any server at the project root.
// Each scene is checked by verify, by verifyPixels in Canvas 2D and in WebGL2, and by drawing it as SVG.
import { scene, group, rect, ellipse, shape, text, path, image, video, mesh, transition, instances, track, ease, rand, verify, STRIDE, TRANSITIONS } from '../../src/index.js'
import { verifyPixels as canvasPixels } from '../../src/renderer/canvas2d.js'
import { svg } from '../../src/renderer/svg.js'
import { verifyPixels as glPixels } from '../../src/renderer/webgl2.js'
import { glow, grain, satsuei } from '../../src/addons/fx.js'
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

/** @param {string} picture */
const scenes = picture => ({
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
  return row
}

const out = /** @type {{ browser: string, results: Record<string, Record<string, string>>, pass: boolean, error?: string }} */ ({
  browser: navigator.userAgent, results: {}, pass: false,
})
const table = /** @type {HTMLElement} */ (document.getElementById('results'))
try {
  for (const [name, s] of Object.entries(scenes(await checker()))) {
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
