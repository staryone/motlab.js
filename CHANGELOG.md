# Changelog

Changes are grouped as Added, Changed, Deprecated, Removed, Fixed and Experimental, and each release lists its date.
What counts as stable is set out in [docs/stability.md](docs/stability.md).

## 0.1.1 - 2026-12-03

### Added

- GitHub Actions CI workflow covering Node tests, typecheck, `.d.ts` consumer checks, `publint`, `@arethetypeswrong/cli`
  and headless Linux Browser E2E (Canvas 2D, WebGL2 via SwiftShader, SVG and WebCodecs).
- GitHub Actions release workflow with npm OIDC Trusted Publishing and provenance attestation.
- CI, npm version and license badges in `README.md`.

## 0.1.0 - 2026-12-02

Initial pre-1.0 release.

### Added

- The time model: keyframe tracks with easing and extrapolation, springs, time combinators, seeded `rand` and noise
  that give the same numbers on every machine, and `dmath` for maths that must match across engines.
- Nodes, timelines, components (with layer prop support) and scenes, where every frame is a pure function of time, with
  blend modes, mattes, time remapping and motion blur. A guard makes clock (`Date.now`, `new Date()`,
  `performance.now`), `Math.random` and `crypto` randomness calls throw while a scene is evaluated.
- `verify`, which draws every frame in order and shuffled and reports what changed, and `verifyPixels` in each
  renderer, which does the same for pixels.
- Canvas 2D and SVG renderers with `dispose()`, plus PNG, PNG sequence and sprite sheet export.
- Addons for colour (OKLab and OKLCH), paths, per-letter text animation, HTML elements and playback (with async render
  and loop cue support).
- Cel animation: exposure sheets, drawing swaps, indexed palettes, Aseprite sprites, onion skin and light table.
- A multiplane camera with cuts, blends, follow and shake; cloners with fields and effectors; analytic particles.
- Skeletal rigs with IK, FABRIK, drivers, set driven keys and animation layers; keyforms, blend shapes, lattice warps
  and skinning.
- Seekable simulations with snapshots and a bake cache, XPBD rigid body physics (with off-center joint anchors), and
  state machines with logs.
- Music analysis with tempo and beat tracking, frame-exact MP4 footage through WebCodecs, and OpenTimelineIO-style
  edits.
- Games played live with input recorded per tick (including timestamped pointer logs) and replayed exactly with any
  camera.
- Type declarations made from the JSDoc, packed in `types/`.

### Experimental

- A WebGL2 renderer with `dispose()` that runs layers, effects, transitions, meshes and instancing on the GPU. Shapes
  and text are rasterized on the CPU, so its frames repeat exactly.
- The `mesh` and `transition` nodes, the `effects` prop, and the `fx` addon with glow, diffusion, grain and the
  satsuei finishing pass.
- The `trace` addon, which turns scanned line art into vector outlines and fills its areas from a palette.
- Adapters for Rapier, Lottie, Rive, three.js, PixiJS and custom canvases, all with `dispose()`, taking the library you
  install as an argument.
