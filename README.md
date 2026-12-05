# motlab.js

[![CI](https://github.com/staryone/motlab.js/actions/workflows/ci.yml/badge.svg)](https://github.com/staryone/motlab.js/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/motlab.js)](https://www.npmjs.com/package/motlab.js)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

JavaScript deterministic motion engine.

A scene is a tree of nodes whose properties are functions of time, so every frame is a pure function of `t`. The same
scene can be scrubbed in any order, verified frame by frame, played live, or rendered to Canvas 2D, WebGL2, SVG, PNG
sequences or sprite sheets. Zero runtime dependencies.

[API reference](llms.txt) | [Stability](docs/stability.md) | [Changelog](CHANGELOG.md) | [Contributing](CONTRIBUTING.md)

> **Experimental (`0.2.1`):** `motlab.js` is still experimental and pre-1.0. APIs and behaviour may change before `1.0.0`.
>
> **Not `motlab` CLI:** `motlab.js` is a standalone JavaScript motion engine library, not the `motlab` CLI tool. Right now, `motlab` CLI still builds scenes with plain Canvas and does not use `motlab.js` yet. If you are looking for the `motlab` CLI and video viewer, install `@motlab/cli` instead:
>
> ```sh
> npm install -g @motlab/cli
> ```
>
> See [staryone/motlab](https://github.com/staryone/motlab) for the CLI repository.

## Installation

```sh
npm install motlab.js
```

## Usage

This draws a card that springs in and a title that fades up, and plays it in a loop.

```js
import { scene, group, rect, text, track, ease, spring } from 'motlab.js'
import { canvas2d } from 'motlab.js/renderer/canvas2d'
import { player } from 'motlab.js/addons/player'

const pop = spring({ duration: 0.6, bounce: 0.3 })

const intro = scene({
  duration: 3,
  size: [1280, 720],
  background: '#101826',
  root: group({}, [
    rect({ id: 'card', x: 640, y: 360, w: 360, h: 200, radius: 24, anchor: [180, 100], fill: '#e8613c', scale: pop }),
    text({
      id: 'title', text: 'Hello, motlab.js', x: 640, y: 372, align: 'center', font: '700 40px sans-serif', fill: '#ffffff',
      opacity: track([[0.4, 0], [0.9, 1, ease.outCubic]]),
    }),
  ]),
})

const draw = canvas2d(document.querySelector('canvas'))
await draw.load(intro)
player(t => draw(intro.evaluate(t)), { duration: intro.duration }).play()
```

`verify` draws every frame in order and shuffled, and reports anything that changed:

```js
import { verify } from 'motlab.js'

verify(intro, { fps: 30 }) // { ok: true, frames: 90, mismatches: [], diffs: [] }
```

## Features

- Animation: keyframe tracks, easing and CSS cubic-bezier, springs, time combinators, wiggle, seeded `rand` and noise
  that give the same numbers on every machine.
- Scenes: nodes, timelines, components, blend modes, mattes, time remapping, motion blur, image effects, transitions.
- Renderers: Canvas 2D, SVG and WebGL2, with PNG, PNG sequence and sprite sheet export.
- Look: grading (levels, curves, LUTs, tint, keying), drop, contact and cast shadows, cel tone and highlight, 2D
  lighting with normal maps and cast shadows, pixel art dithering, and distortions.
- 2D animation: cel animation with exposure sheets and palettes, sprite stacks, a multiplane camera, cloners,
  particles, skeletal rigs with IK, characters from SVG parts, keyforms, mesh deformation, brush strokes, and tracing
  scanned line art with colour lines.
- Simulation: seekable simulations with snapshots, rigid body physics, state machines, and games with recorded input.
- Media: frame-exact MP4 footage through WebCodecs, tracking data and corner pins, captions from transcripts, music
  analysis with beat tracking, and timeline edits.
- Adapters for Rapier, Lottie, Rive, three.js and PixiJS.

## Modules

| Import | Contents |
|---|---|
| `motlab.js` | The core: values, nodes, scenes, `verify`, `simulate` |
| `motlab.js/renderer/<name>` | `canvas2d`, `svg`, `webgl2` |
| `motlab.js/addons/<name>` | `color`, `path`, `text`, `dom`, `player`, `cel`, `camera`, `clone`, `particles`, `rig`, `deform`, `physics`, `machine`, `audio`, `media`, `edit`, `input`, `game`, `fx`, `trace`, `tracking`, `parts` |
| `motlab.js/adapters/<name>` | `rapier`, `lottie`, `rive`, `three`, `pixi`, `canvas` |

Without a bundler, import the files directly (`./src/index.js`, `./src/addons/player.js`) or map `motlab.js` in an
import map. Each adapter takes its library as an argument, so install that library yourself.

## Browser support

The core needs ES2022 modules. The WebGL2 renderer needs WebGL2, footage needs WebCodecs. CI runs the browser checks
in headless Chrome on Linux, with WebGL2 through SwiftShader, and they have also passed in Edge 158 and Chromium 156 on
Windows. Firefox and Safari are not tested yet. Node 24 runs the core and the tests.

## License

MIT
