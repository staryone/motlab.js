// Compiled against the made .d.ts files by npm run test:types, as a TypeScript user of the package would.
import { scene, group, rect, text, track, ease, spring, verify, rand } from 'motlab.js'
import { canvas2d } from 'motlab.js/renderer/canvas2d'
import { glow, satsuei, adjust, contactShadow, tone, lighting, pointLight, distort, ripple, cornerPin } from 'motlab.js/addons/fx'
import { tracking } from 'motlab.js/addons/tracking'
import { captions, captionText } from 'motlab.js/addons/edit'
import { svgParts } from 'motlab.js/addons/parts'
import { brush } from 'motlab.js/addons/path'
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
const shot = tracking({ width: 640, height: 360, fps: 30, times: [0], tracks: { screen: { kind: 'plane', first: 0, corners: [[0, 0, 1, 0, 1, 1, 0, 1]] } } })
const lit = group({ effects: [adjust({ exposure: 0.2 }), contactShadow({ ground: 300 }), tone({ angle: 45 }), lighting({ lights: [pointLight({ x: t => 100 * t, y: 50 })] }),
  distort([ripple({ x: 10, y: 10, start: 1 })]), cornerPin({ to: shot.plane('screen', { fit: [0, 0, 640, 360] }) })] }, [
  captionText(captions([{ word: 'hi', start: 0, end: 0.3 }]), { font: '20px sans-serif', spoken: '#fff' }),
  group({ ...shot.follow('screen') }, []),
])
const kit = svgParts('<svg viewBox="0 0 10 10"><g id="a"/></svg>', { parts: [{ id: 'a', pivot: [5, 5] }] })
const stroke = brush([[0, 0, 0.5], [10, 10, 1]], { width: 4 })
export { result, area, rapier, lit, kit, stroke }
