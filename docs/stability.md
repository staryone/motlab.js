# Stability

`motlab.js` is currently **experimental** throughout its `0.x` pre-1.0 releases (starting at `0.1.0`). APIs and
behaviour may change in minor releases, with every change listed in [CHANGELOG.md](../CHANGELOG.md).

Note that `motlab.js` is a standalone JavaScript library and is not `motlab` CLI (`@motlab/cli`, which currently uses
plain Canvas and does not use `motlab.js` yet; install the CLI via `npm install -g @motlab/cli`).

From 1.0.0, motlab.js follows semantic versioning, and every public export is either stable or experimental. Public
means reachable through the package's exports: `motlab.js`, `motlab.js/renderer/*`, `motlab.js/addons/*` and
`motlab.js/adapters/*`. Files under `src/core/` that the entry point does not export are internal and can change at any
time.

## Stable

A stable export keeps its name, its arguments and what it does for the whole of a major version. If one has to change,
the old form keeps working for at least one minor release, logs a deprecation warning once, and is listed under
"Deprecated" in [CHANGELOG.md](../CHANGELOG.md). It is removed only in the next major version.

What a stable export draws counts as behaviour. A scene built only from stable parts draws the same frames after a
minor or patch update. The one exception is a fix that makes a renderer do what its documentation already says, and
such a fix is listed under "Fixed".

Stable in 1.0:

- The time model and values: `track`, `key`, `ease`, `spring`, `step`, `loop`, `delay`, `speed`, `add`, `mul`, `map`,
  `wiggle`, `rand`, `noise`, `at`, `clamp`, `lerp`, `prog`, `dmath`, `hash`.
- Nodes and scenes: `group`, `shape`, `rect`, `ellipse`, `text`, `image`, `video`, `draw`, `instances`, `STRIDE`,
  `path`, `timeline`, `stagger`, `markers`, `component`, `scene`, overrides and the guard.
- Checking and simulating: `verify`, `simulate`, `prepare`, `memoryStore`, `inputTrack`.
- The Canvas 2D and SVG renderers.
- The addons `color`, `path`, `text`, `dom`, `player`, `cel`, `camera`, `clone`, `particles`, `rig`, `deform` (except
  `gridMesh`), `physics`, `machine`, `audio`, `media`, `edit`, `input` and `game`.

## Experimental

An experimental export can change or go away in any minor release. Every such change is listed under "Experimental" in
CHANGELOG.md, with what to do instead.

Experimental in 1.0:

- The exact shape of the display list that `scene.evaluate` returns. Renderers written outside motlab.js should expect
  new item types and fields.
- The WebGL2 renderer.
- The `mesh` and `transition` nodes, the `effects` prop, `EFFECTS` and `TRANSITIONS`.
- The addons `fx`, `trace`, `tracking` and `parts`, and `gridMesh` from `deform`.
- Newer parts of stable addons: `captions`, `captionAt`, `captionText` and `transcriptWords` in `edit`; `stackSheet`
  and `spriteStack` in `cel`; `brush` in `path`; `ramp` in `color`; `project`, `cameraSpeed` and `fly` in `camera`.
- The `tint` prop on `image` and `mesh`, and `samples: 'auto'` in `motionBlur`.
- Every adapter: `rapier`, `lottie`, `rive`, `three`, `pixi` and `canvas`.

## What stays the same across machines

Numbers do: `rand`, `noise`, `dmath`, the physics addon and the Rapier adapter's deterministic builds give the same
values on every machine and JavaScript engine.

Pixels stay the same from one draw to the next in the same browser on the same machine, which `verifyPixels` checks.
Between browsers, systems and GPUs, antialiasing and font rendering can differ slightly, and that is not a breaking
change.
