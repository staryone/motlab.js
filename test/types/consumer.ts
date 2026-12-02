// Compiled against the made .d.ts files by npm run test:types, as a TypeScript user of the package would.
import { scene, group, rect, text, track, ease, spring, verify, rand } from 'motlab.js'
import { canvas2d } from 'motlab.js/renderer/canvas2d'
import { glow, satsuei } from 'motlab.js/addons/fx'
import { trace } from 'motlab.js/addons/trace'
import { rapier } from 'motlab.js/adapters/rapier'

const pop = spring({ duration: 0.6, bounce: 0.3 })
const s = scene({
  duration: 2,
  size: [640, 360],
  root: group({ effects: [glow({ radius: 8 }), ...satsuei({ grain: false })] }, [
    rect({ id: 'card', x: track([[0, -200], [0.8, 40, ease.outCubic]]), w: 120, h: 80, fill: '#e8613c', scale: t => 0.5 + 0.5 * pop(t) }),
    text({ text: 'motlab.js', x: 40, y: 200, font: '700 32px sans-serif', opacity: t => rand('flicker', Math.floor(t * 12)) }),
  ]),
})
const result: { ok: boolean, frames: number } = verify(s, { fps: 30 })
const art = trace({ width: 1, height: 1, data: new Uint8ClampedArray(4) })
const area: number = art.regionAt(0, 0)
declare const canvas: HTMLCanvasElement
const draw = canvas2d(canvas, { scale: 2 })
draw(s.evaluate(1))
draw.dispose()
export { result, area, rapier }
