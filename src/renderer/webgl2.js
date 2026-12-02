// Draws display lists with WebGL2. Shapes and text are still rasterized by Canvas 2D on the CPU, in runs whose
// touched area is uploaded as a texture; the GPU does the rest: images and footage, layers in every blend mode,
// mattes, motion blur, effects, transitions, meshes and instanced copies.
import { canvas2d, loadAssets, prepareVideos, videoFrame } from './canvas2d.js'
import { makeSurface, pngOf, pixelHash, comparePixels } from './pixels.js'
import { fontSize, layoutText } from './text-layout.js'
import { STRIDE } from '../core/nodes.js'
import { hash } from '../core/hash.js'
import { rand } from '../core/rand.js'

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').DisplayItem} DisplayItem */
/** @typedef {import('../core/scene.js').ResolvedEffect} ResolvedEffect */
/** @typedef {import('../core/scene.js').Matrix} Matrix */
/** @typedef {import('../core/path.js').Path} Path */
/** @typedef {import('../addons/media.js').Video} Video */
/** @typedef {HTMLCanvasElement | OffscreenCanvas} Surface */

/**
 * @typedef {((list: DisplayItem[]) => void) & {
 *   load: (scene: Scene) => Promise<void>,
 *   prepare: (list: DisplayItem[]) => Promise<void>,
 *   dispose: (options?: { loseContext?: boolean }) => void,
 *   readonly canvas: Surface,
 *   readonly gl: WebGL2RenderingContext
 * }} WebGL2Renderer
 * Drawing is synchronous, so a list with video items needs `await draw.prepare(list)` first to decode their frames.
 */

/** A texture and the framebuffer that draws into it. @typedef {{ tex: WebGLTexture, fbo: WebGLFramebuffer | null, w: number, h: number }} Target */
/** Where a list draws. Passes that read the target replace it, so `t` changes as drawing goes on. @typedef {{ t: Target }} Slot */
/** @typedef {{ program: WebGLProgram, uniforms: Map<string, { loc: WebGLUniformLocation, type: number }>, defaults: Record<string, number | number[]> }} Program */
/** @typedef {{ tex: WebGLTexture, rect: [number, number, number, number] }} Sprite */

// In the order of the shader's blend switch; 'normal' is 0.
const MODES = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
  'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'add',
]
const MATTES = ['alpha', 'alpha-inverted', 'luma', 'luma-inverted']
// Blends where drawing a run of items together and compositing the run once equals compositing them one by one.
const CHAINED = new Set([undefined, 'add', 'screen'])
// How far glyphs reach above and below the baseline, in font sizes, by textBaseline; generous for accents and descenders.
const GLYPH_REACH = Object.freeze({
  alphabetic: [-1.3, 0.6], top: [-0.5, 1.6], hanging: [-0.5, 1.6], middle: [-1.1, 1.1], bottom: [-1.6, 0.5], ideographic: [-1.6, 0.5],
})
// Bases whose copies are drawn from one cached sprite; text bases are drawn by Canvas 2D.
const SPRITE_BASES = new Set(['shape', 'image'])
const SPRITE_PAD = 2
const SPRITE_CACHE = 24
// Texture unit for images and sprites, which carry a sampler of their own; passes use units from 0.
const IMAGE_UNIT = 7

const fullVertex = (/** @type {string} */ name) => `#version 300 es
out vec2 ${name};
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0;
  ${name} = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`

const HEAD = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
`

// Premultiplied colours in and out, after the W3C compositing spec: the source over the backdrop, mixed by a mode.
const BLEND = `
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0 && l > n) c = l + (c - l) * l / (l - n);
  if (x > 1.0 && x > l) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
float sat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
vec3 setSat(vec3 c, float s) {
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  return x > n ? (c - n) * s / (x - n) : vec3(0.0);
}
vec3 hardLight(vec3 b, vec3 s) { return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, s)); }
float dodge(float b, float s) { return b <= 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
float burn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }
float softLight(float b, float s) {
  float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
  return s <= 0.5 ? b - (1.0 - 2.0 * s) * b * (1.0 - b) : b + (2.0 * s - 1.0) * (d - b);
}
vec3 mixColor(vec3 b, vec3 s, int mode) {
  switch (mode) {
    case 1: return b * s;
    case 2: return b + s - b * s;
    case 3: return hardLight(s, b);
    case 4: return min(b, s);
    case 5: return max(b, s);
    case 6: return vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b));
    case 7: return vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b));
    case 8: return hardLight(b, s);
    case 9: return vec3(softLight(b.r, s.r), softLight(b.g, s.g), softLight(b.b, s.b));
    case 10: return abs(b - s);
    case 11: return b + s - 2.0 * b * s;
    case 12: return setLum(setSat(s, sat(b)), lum(b));
    case 13: return setLum(setSat(b, sat(s)), lum(b));
    case 14: return setLum(s, lum(b));
    case 15: return setLum(b, lum(s));
    default: return s;
  }
}
vec4 blend(vec4 s, vec4 d, int mode) {
  s = clamp(s, 0.0, 1.0);
  d = clamp(d, 0.0, 1.0);
  if (mode == 16) return min(s + d, 1.0);
  vec3 cs = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
  vec3 cb = d.a > 0.0 ? d.rgb / d.a : vec3(0.0);
  return vec4(s.rgb * (1.0 - d.a) + d.rgb * (1.0 - s.a) + s.a * d.a * mixColor(cb, cs, mode), s.a + d.a - s.a * d.a);
}
`

const HASH = `
uint mixBits(uint x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
`

/** Fragment shaders of the full-frame passes, by name. */
const PASSES = {
  copy: `${HEAD}
uniform sampler2D src;
uniform float opacity;
void main() { color = texture(src, uv) * opacity; }`,

  blend: `${HEAD}${BLEND}
uniform sampler2D src, dst;
uniform float opacity;
uniform int mode;
void main() { color = blend(texture(src, uv) * opacity, texture(dst, uv), mode); }`,

  matte: `${HEAD}
uniform sampler2D src, mask;
uniform int mode;
void main() {
  vec4 m = texture(mask, uv);
  float k = mode < 2 ? m.a : dot(clamp(m.rgb, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  color = texture(src, uv) * (mode == 1 || mode == 3 ? 1.0 - k : k);
}`,

  // One axis of a Gaussian blur; what lies outside the frame counts as transparent, as in Canvas 2D.
  blur: `${HEAD}
uniform sampler2D src;
uniform vec2 dir;
uniform float sigma;
uniform int radius;
vec4 tap(vec2 p) { return all(greaterThanEqual(p, vec2(0.0))) && all(lessThanEqual(p, vec2(1.0))) ? texture(src, p) : vec4(0.0); }
void main() {
  vec4 sum = texture(src, uv);
  float total = 1.0;
  float k = -0.5 / (sigma * sigma);
  for (int i = 1; i <= radius; i++) {
    float w = exp(float(i * i) * k);
    vec2 o = dir * float(i);
    sum += w * (tap(uv + o) + tap(uv - o));
    total += 2.0 * w;
  }
  color = sum / total;
}`,

  // Keeps what is brighter than the threshold, scaled by how far above it the pixel is.
  bright: `${HEAD}
uniform sampler2D src;
uniform float threshold;
void main() {
  vec4 c = texture(src, uv);
  float l = c.a > 0.0 ? dot(c.rgb / c.a, vec3(0.2126, 0.7152, 0.0722)) : 0.0;
  color = c * clamp((l - threshold) / max(1.0 - threshold, 1e-4), 0.0, 1.0);
}`,

  // Screens the glow on, once per whole unit of strength and once more with what is left.
  screen: `${HEAD}
uniform sampler2D src, glow;
uniform float strength;
void main() {
  vec4 c = clamp(texture(src, uv), 0.0, 1.0);
  vec4 g = clamp(texture(glow, uv), 0.0, 1.0);
  for (float left = min(strength, 8.0); left > 0.0; left -= 1.0) {
    vec4 s = g * min(left, 1.0);
    c = s + c - s * c;
  }
  color = c;
}`,

  grain: `${HEAD}${HASH}
uniform sampler2D src;
uniform float amount, size;
uniform uint key;
void main() {
  vec4 c = texture(src, uv);
  uvec2 cell = uvec2(floor(gl_FragCoord.xy / size));
  float n = float(mixBits(cell.x ^ mixBits(cell.y ^ key))) / 4294967295.0;
  vec3 b = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
  vec3 o = mix(2.0 * b * n, 1.0 - 2.0 * (1.0 - b) * (1.0 - n), step(0.5, b));
  color = vec4(mix(b, o, min(1.0, amount * 4.0)) * c.a, c.a);
}`,

  // A gradient across the frame, inside the layer's own shape, blended on with a mode.
  para: `${HEAD}${BLEND}
uniform sampler2D src;
uniform vec4 colorFrom, colorTo;
uniform vec2 size;
uniform float angle, opacity;
uniform int mode;
void main() {
  vec4 c = texture(src, uv);
  vec2 q = vec2(uv.x, 1.0 - uv.y) * size;
  float s = clamp(dot(q - size * 0.5, vec2(cos(angle), sin(angle))) / length(size) + 0.5, 0.0, 1.0);
  color = blend(mix(colorFrom, colorTo, s) * c.a * opacity, c, mode);
}`,

  vignette: `${HEAD}
uniform sampler2D src;
uniform vec2 size;
uniform float strength, radius;
void main() {
  vec4 c = texture(src, uv);
  float r = length(size) * 0.5;
  float k = strength * clamp((length((uv - 0.5) * size) - r * radius) / max(r - r * radius, 1e-4), 0.0, 1.0);
  color = vec4(c.rgb * (1.0 - k), c.a);
}`,
}

const MESH_VERTEX = `#version 300 es
layout(location = 0) in vec2 point;
layout(location = 1) in vec2 texel;
uniform mat3 matrix;
uniform vec2 imageSize;
out vec2 uv;
void main() {
  uv = texel / imageSize;
  gl_Position = vec4((matrix * vec3(point, 1.0)).xy, 0.0, 1.0);
}`

const MESH_FRAGMENT = `${HEAD}
uniform sampler2D image;
uniform float opacity;
void main() { color = texture(image, uv) * opacity; }`

// Each copy is its STRIDE numbers: x, y, rotation, scale x, scale y, opacity, colour index.
const INSTANCE_VERTEX = `#version 300 es
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 copyA;
layout(location = 2) in vec3 copyB;
uniform mat3 item;
uniform mat3 base;
uniform float opacity;
out vec2 uv;
out float alpha;
flat out float layer;
void main() {
  vec2 p = (base * vec3(corner, 1.0)).xy;
  float r = radians(copyA.z);
  float c = cos(r);
  float s = sin(r);
  p = vec2(c * copyA.w * p.x - s * copyB.x * p.y, s * copyA.w * p.x + c * copyB.x * p.y) + copyA.xy;
  gl_Position = copyB.y > 0.0 ? vec4((item * vec3(p, 1.0)).xy, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  uv = corner;
  alpha = opacity * copyB.y;
  layer = copyB.z >= 0.0 ? copyB.z + 1.0 : 0.0;
}`

const INSTANCE_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray sprites;
in vec2 uv;
in float alpha;
flat in float layer;
out vec4 color;
void main() { color = texture(sprites, vec3(uv, layer)) * alpha; }`

// The gl-transitions interface: transition(uv) mixes getFromColor and getToColor by progress, ratio is width over
// height, and uv spans the box (or the frame). viewSize, the area in scene px, is extra; `// = 90.0` after a uniform
// sets its default.
const TRANSITION_HEAD = `#version 300 es
precision highp float;
in vec2 mlUv;
out vec4 mlColor;
uniform sampler2D mlFrom, mlTo;
uniform vec4 mlBox;
uniform float progress, ratio;
uniform vec2 viewSize;
bool mlInside(vec2 p) { return all(greaterThanEqual(p, vec2(0.0))) && all(lessThanEqual(p, vec2(1.0))); }
vec4 getFromColor(vec2 p) { return mlInside(p) ? texture(mlFrom, mlBox.xy + p * mlBox.zw) : vec4(0.0); }
vec4 getToColor(vec2 p) { return mlInside(p) ? texture(mlTo, mlBox.xy + p * mlBox.zw) : vec4(0.0); }
`
const TRANSITION_MAIN = `
void main() {
  vec2 p = (mlUv - mlBox.xy) / mlBox.zw;
  mlColor = mlInside(p) ? transition(p) : vec4(0.0);
}`

/** The built-in transitions, matching the Canvas 2D and SVG renderers. */
const BUILT_IN = {
  fade: `vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress); }`,

  wipe: `uniform float angle; // = 0.0
uniform float softness; // = 0.1
vec4 transition(vec2 uv) {
  vec2 dir = vec2(cos(radians(angle)), sin(radians(angle)));
  vec2 p = (vec2(uv.x, 1.0 - uv.y) - 0.5) * viewSize;
  float s = dot(p, dir) / dot(abs(dir), viewSize) + 0.5;
  float edge = progress * (1.0 + softness);
  float m = softness > 0.0 ? clamp((edge - s) / softness, 0.0, 1.0) : step(s, edge);
  vec4 t = getToColor(uv) * m;
  return t + getFromColor(uv) * (1.0 - t.a);
}`,

  slide: `uniform float angle; // = 0.0
vec4 transition(vec2 uv) {
  vec2 d = vec2(cos(radians(angle)), -sin(radians(angle)));
  vec4 t = getToColor(uv - d * (1.0 - progress));
  return t + getFromColor(uv + d * progress) * (1.0 - t.a);
}`,

  circle: `uniform float x; // = 0.5
uniform float y; // = 0.5
uniform float softness; // = 0.05
vec4 transition(vec2 uv) {
  vec2 c = vec2(x, y) * viewSize;
  vec2 p = vec2(uv.x, 1.0 - uv.y) * viewSize;
  float soft = softness * length(viewSize);
  float r = progress * (length(max(c, viewSize - c)) + soft);
  float inner = max(0.0, r - soft);
  float outer = max(r, 1e-3);
  vec4 t = getToColor(uv) * clamp((outer - distance(p, c)) / max(outer - inner, 1e-3), 0.0, 1.0);
  return t + getFromColor(uv) * (1.0 - t.a);
}`,

  zoom: `uniform float strength; // = 0.25
vec4 transition(vec2 uv) {
  vec2 from = 0.5 + (uv - 0.5) / (1.0 + strength * progress);
  vec2 to = 0.5 + (uv - 0.5) / (1.0 + strength * (1.0 - progress));
  return getFromColor(from) * (1.0 - progress) + getToColor(to) * progress;
}`,

  dissolve: `uniform float size; // = 4.0
${HASH}
vec4 transition(vec2 uv) {
  uvec2 cell = uvec2(floor(vec2(uv.x, 1.0 - uv.y) * viewSize / max(size, 1e-3)));
  float n = float(mixBits(cell.x ^ mixBits(cell.y + 0x9e3779b9u))) / 4294967296.0;
  vec4 t = n < progress ? getToColor(uv) : vec4(0.0);
  return t + getFromColor(uv) * (1.0 - t.a);
}`,
}

const DEFAULT_UNIFORM = /uniform\s+(\w+)\s+(\w+)\s*;\s*\/\/\s*=\s*([^\n]+)/g

/**
 * Defaults written as `// = value` after uniform declarations.
 * @param {string} source
 * @returns {Record<string, number | number[]>}
 */
function uniformDefaults(source) {
  /** @type {Record<string, number | number[]>} */
  const out = {}
  for (const [, type, name, text] of source.matchAll(DEFAULT_UNIFORM)) {
    const numbers = (text.match(/-?\d*\.?\d+(?:e[-+]?\d+)?|true|false/gi) ?? []).map(v => (v === 'true' ? 1 : v === 'false' ? 0 : Number(v)))
    const size = Number(/(\d)$/.exec(type)?.[1] ?? 1)
    if (numbers.length === 0) continue
    out[name] = size === 1 ? numbers[0] : numbers.length === 1 ? Array(size).fill(numbers[0]) : numbers.slice(0, size)
  }
  return out
}

/**
 * The bounds of a path's points and control points, which hold the whole curve.
 * @param {Path} path
 * @returns {[number, number, number, number] | null}
 */
function pathBounds(path) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  const add = (/** @type {number} */ x, /** @type {number} */ y) => {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  const round = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ r) => {
    add(x - r, y - r)
    add(x + r, y + r)
  }
  path.replay({
    moveTo: add,
    lineTo: add,
    bezierCurveTo: (ax, ay, bx, by, x, y) => (add(ax, ay), add(bx, by), add(x, y)),
    quadraticCurveTo: (ax, ay, x, y) => (add(ax, ay), add(x, y)),
    arc: (x, y, r) => round(x, y, r),
    arcTo: (ax, ay, bx, by) => (add(ax, ay), add(bx, by)),
    ellipse: (x, y, rx, ry) => round(x, y, Math.max(rx, ry)),
    rect: (x, y, w, h) => (add(x, y), add(x + w, y + h)),
    roundRect: (x, y, w, h) => (add(x, y), add(x + w, y + h)),
    closePath: () => {},
  })
  return x0 <= x1 ? [x0, y0, x1, y1] : null
}

/** How much a matrix stretches its longest axis. @param {Matrix} m */
const stretch = m => Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]))

/**
 * Draws display lists with WebGL2, with the same contract as canvas2d: `await draw.load(scene)` once, then
 * `draw(scene.evaluate(t))` per frame. It also runs GLSL transitions, which the other renderers cannot.
 * @param {Surface} canvas
 * @param {{ scale?: number, preserveDrawingBuffer?: boolean }} [options] preserveDrawingBuffer keeps the last frame
 *   readable after the browser has shown it, for code that reads pixels or exports later.
 * @returns {WebGL2Renderer}
 */
export function webgl2(canvas, { scale = 1, preserveDrawingBuffer = false } = {}) {
  const context = /** @type {WebGL2RenderingContext | null} */ (canvas.getContext('webgl2', {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer,
  }))
  if (!context) throw new Error('webgl2: this canvas cannot give a WebGL2 context')
  const gl = context

  /** @type {Map<string, any>} */
  const images = new Map()
  /** @type {Map<string, Video>} */
  const videos = new Map()
  const assets = { images, videos }
  const vectorCanvas = makeSurface(1, 1)
  // On the CPU: Chrome's GPU Canvas 2D does not always rasterize the same path the same way, and frames must repeat.
  const vector = canvas2d(vectorCanvas, { scale, assets, willReadFrequently: true })
  const spriteCanvas = makeSurface(1, 1)
  // Sprites are drawn rarely, so on the CPU, where the same base always gives the same pixels.
  const spriteRender = canvas2d(spriteCanvas, { assets, willReadFrequently: true })
  const probe = /** @type {OffscreenCanvasRenderingContext2D} */ (makeSurface(1, 1).getContext('2d', { willReadFrequently: true }))

  // Half float layers where the GPU can draw into them; 8 bits per channel otherwise.
  const format = gl.getExtension('EXT_color_buffer_float') ? gl.RGBA16F : gl.RGBA8
  const maxTexture = /** @type {number} */ (gl.getParameter(gl.MAX_TEXTURE_SIZE))
  const maxArrayLayers = /** @type {number} */ (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS))
  let width = 0
  let height = 0
  /** @type {[number, number]} */
  let sceneSize = [canvas.width / scale, canvas.height / scale]
  /** @type {Target | null} */
  let upload = null

  const smooth = /** @type {WebGLSampler} */ (gl.createSampler())
  gl.samplerParameteri(smooth, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.samplerParameteri(smooth, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  const sharp = /** @type {WebGLSampler} */ (gl.createSampler())
  gl.samplerParameteri(sharp, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.samplerParameteri(sharp, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  for (const s of [smooth, sharp]) {
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  const FIXED = {
    normal: [gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
    add: [gl.ONE, gl.ONE, gl.ONE, gl.ONE],
    screen: [gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
  }

  /** @param {string} vertex @param {string} fragment @param {string} what @returns {Program} */
  function compile(vertex, fragment, what) {
    const program = /** @type {WebGLProgram} */ (gl.createProgram())
    const shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, source]) => {
      const shader = /** @type {WebGLShader} */ (gl.createShader(/** @type {number} */ (type)))
      gl.shaderSource(shader, /** @type {string} */ (source))
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      return shader
    })
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = shaders.map(s => gl.getShaderInfoLog(s)).filter(Boolean).join('\n') || gl.getProgramInfoLog(program)
      throw new Error(`webgl2: ${what} did not compile: ${log}`)
    }
    for (const shader of shaders) gl.deleteShader(shader)
    /** @type {Program['uniforms']} */
    const uniforms = new Map()
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const info = /** @type {WebGLActiveInfo} */ (gl.getActiveUniform(program, i))
      const loc = gl.getUniformLocation(program, info.name)
      if (loc) uniforms.set(info.name, { loc, type: info.type })
    }
    return { program, uniforms, defaults: uniformDefaults(fragment) }
  }

  /** @type {Map<string, Program>} */
  const programs = new Map()
  /** @param {keyof typeof PASSES | 'mesh' | 'instances'} name */
  function shader(name) {
    let p = programs.get(name)
    if (!p) {
      if (name === 'mesh') p = compile(MESH_VERTEX, MESH_FRAGMENT, 'the mesh shader')
      else if (name === 'instances') p = compile(INSTANCE_VERTEX, INSTANCE_FRAGMENT, 'the instances shader')
      else p = compile(fullVertex('uv'), PASSES[name], `the ${name} pass`)
      programs.set(name, p)
    }
    return p
  }

  /** @type {Map<string, Program>} */
  const transitions = new Map()
  /** @param {DisplayItem & { type: 'transition' }} item */
  function transitionProgram(item) {
    const source = typeof item.effect === 'string' ? BUILT_IN[/** @type {keyof typeof BUILT_IN} */ (item.effect)] : item.effect.glsl
    let p = transitions.get(source)
    if (!p) {
      p = compile(fullVertex('mlUv'), `${TRANSITION_HEAD}${source}\n${TRANSITION_MAIN}`, `transition "${item.id}"`)
      transitions.set(source, p)
    }
    return p
  }

  /**
   * Sets uniforms by their GLSL type; a Target binds to the next texture unit. Names the program lacks are skipped.
   * @param {Program} p @param {Record<string, unknown>} values
   */
  function use(p, values) {
    gl.useProgram(p.program)
    let unit = 0
    for (const [name, value] of Object.entries(values)) {
      const u = p.uniforms.get(name)
      if (!u) continue
      if (value !== null && typeof value === 'object' && 'tex' in value) {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, /** @type {Target} */ (value).tex)
        gl.uniform1i(u.loc, unit++)
        continue
      }
      const v = /** @type {any} */ (value)
      switch (u.type) {
        case gl.FLOAT: gl.uniform1f(u.loc, v); break
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break
        case gl.UNSIGNED_INT: gl.uniform1ui(u.loc, v); break
        case gl.INT_VEC2: case gl.BOOL_VEC2: gl.uniform2iv(u.loc, v); break
        case gl.INT_VEC3: case gl.BOOL_VEC3: gl.uniform3iv(u.loc, v); break
        case gl.INT_VEC4: case gl.BOOL_VEC4: gl.uniform4iv(u.loc, v); break
        default: gl.uniform1i(u.loc, Number(v))
      }
    }
  }

  // Targets are pooled per size and reused across frames.

  /** @type {Map<string, Target[]>} */
  const pool = new Map()

  /** @param {number} w @param {number} h @returns {Target} */
  function makeTarget(w, h) {
    const tex = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    return { tex, fbo, w, h }
  }

  function acquire(w = width, h = height) {
    return pool.get(`${w}x${h}`)?.pop() ?? makeTarget(w, h)
  }

  /** @param {Target} t */
  function release(t) {
    const key = `${t.w}x${t.h}`
    const list = pool.get(key)
    if (list) list.push(t)
    else pool.set(key, [t])
  }

  function cleared() {
    const t = acquire()
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    gl.viewport(0, 0, t.w, t.h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return t
  }

  /** Runs a full-frame pass into `out`. @param {Program} p @param {Target} out @param {Record<string, unknown>} values */
  function pass(p, out, values) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo)
    gl.viewport(0, 0, out.w, out.h)
    gl.disable(gl.BLEND)
    use(p, values)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** Replaces a slot's target by a pass that reads it as `src`. @param {Slot} slot @param {Program} p @param {Record<string, unknown>} values */
  function replace(slot, p, values) {
    const out = acquire(slot.t.w, slot.t.h)
    pass(p, out, { src: slot.t, ...values })
    release(slot.t)
    slot.t = out
  }

  /**
   * Lays a texture over a slot with an opacity and a blend mode: by the GPU's blend unit where the mode allows it,
   * else by a pass that reads both.
   * @param {Slot} slot @param {Target} src @param {number} opacity @param {string | undefined} blend
   */
  function composite(slot, src, opacity, blend) {
    const fixed = FIXED[/** @type {keyof typeof FIXED} */ (blend ?? 'normal')]
    if (!fixed) {
      const out = acquire(slot.t.w, slot.t.h)
      pass(shader('blend'), out, { src, dst: slot.t, opacity, mode: MODES.indexOf(blend ?? 'normal') })
      release(slot.t)
      slot.t = out
      return
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.t.fbo)
    gl.viewport(0, 0, slot.t.w, slot.t.h)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(fixed[0], fixed[1], fixed[2], fixed[3])
    use(shader('copy'), { src, opacity })
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.BLEND)
  }

  /**
   * Runs geometry that draws premultiplied colour over a slot, in a blend mode.
   * @param {Slot} slot @param {string | undefined} blend @param {() => void} draw
   */
  function drawBlended(slot, blend, draw) {
    const fixed = FIXED[/** @type {keyof typeof FIXED} */ (blend ?? 'normal')]
    const into = fixed ? slot.t : cleared()
    const [s, d, sa, da] = fixed ?? FIXED.normal
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.fbo)
    gl.viewport(0, 0, into.w, into.h)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(s, d, sa, da)
    draw()
    gl.disable(gl.BLEND)
    if (!fixed) {
      composite(slot, into, 1, blend)
      release(into)
    }
  }

  /** The scene px to clip space transform for a display item's matrix. @param {Matrix} m */
  function clipMatrix(m) {
    const sx = (2 * scale) / width
    const sy = (-2 * scale) / height
    return new Float32Array([m[0] * sx, m[1] * sy, 0, m[2] * sx, m[3] * sy, 0, m[4] * sx - 1, m[5] * sy + 1, 1])
  }

  /** @param {DisplayItem[]} list @param {Slot} slot */
  function drawList(list, slot) {
    /** @type {DisplayItem[]} */
    let run = []
    const flush = () => {
      if (run.length === 0) return
      const blend = run[0].blend
      // A shader blend writes the whole target, so only a blend the GPU does by itself can be limited to an area.
      const area = FIXED[/** @type {keyof typeof FIXED} */ (blend ?? 'normal')] ? runArea(run) : null
      vector(run)
      run = []
      const up = /** @type {Target} */ (upload)
      gl.bindTexture(gl.TEXTURE_2D, up.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      if (!area) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, vectorCanvas)
        composite(slot, up, 1, blend)
        return
      }
      const [x, y, w, h] = area
      if (w === 0 || h === 0) return
      // GL rows run up from the bottom; with FLIP_Y the source is flipped first, so rows are skipped from its bottom.
      const glY = height - y - h
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x)
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, glY)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, glY, w, h, gl.RGBA, gl.UNSIGNED_BYTE, vectorCanvas)
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
      // The rest of the upload texture still holds earlier runs, so the composite is held to this area.
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(x, glY, w, h)
      composite(slot, up, 1, blend)
      gl.disable(gl.SCISSOR_TEST)
    }
    for (const item of list) {
      switch (item.type) {
        case 'layer':
          flush()
          drawLayer(item, slot)
          break
        case 'transition':
          flush()
          drawTransition(item, slot)
          break
        case 'mesh':
          flush()
          drawMesh(item, slot)
          break
        case 'image':
        case 'video':
          flush()
          drawPicture(item, slot)
          break
        case 'instances':
          if (SPRITE_BASES.has(item.base.type)) {
            flush()
            drawInstances(item, slot)
            break
          }
        // Falls through: copies of text are drawn by Canvas 2D.
        default: {
          const last = run[run.length - 1]
          if (last && (last.blend !== item.blend || !CHAINED.has(item.blend))) flush()
          run.push(item)
        }
      }
    }
    flush()
  }

  /**
   * The canvas px a run of shapes and text can touch, as [x, y, w, h] from the top left, or null when that is not
   * known and the whole frame goes up. Text gets room for any glyph and strokes for a miter join.
   * @param {DisplayItem[]} items
   * @returns {[number, number, number, number] | null}
   */
  function runArea(items) {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const item of items) {
      if (item.type !== 'shape' && item.type !== 'text') return null
      const box = item.type === 'shape' ? localBounds(item) : textBounds(item)
      if (!box) return null
      const m = item.matrix
      for (const [x, y] of [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]) {
        const px = (m[0] * x + m[2] * y + m[4]) * scale
        const py = (m[1] * x + m[3] * y + m[5]) * scale
        x0 = Math.min(x0, px)
        y0 = Math.min(y0, py)
        x1 = Math.max(x1, px)
        y1 = Math.max(y1, py)
      }
    }
    // Two px of slack for antialiasing.
    const left = Math.max(0, Math.floor(x0) - 2)
    const top = Math.max(0, Math.floor(y0) - 2)
    const right = Math.min(width, Math.ceil(x1) + 2)
    const bottom = Math.min(height, Math.ceil(y1) + 2)
    return right > left && bottom > top ? [left, top, right - left, bottom - top] : [0, 0, 0, 0]
  }

  /**
   * A text item's box in its own space, laid out as canvas2d lays it out. Each unit moved by per-letter animation
   * gets a circle that holds it at any rotation.
   * @param {DisplayItem & { type: 'text' }} item
   * @returns {[number, number, number, number]}
   */
  function textBounds(item) {
    probe.font = item.font ?? '10px sans-serif'
    const size = fontSize(item.font)
    const layout = layoutText(item, text => probe.measureText(text).width)
    const [up, down] = GLYPH_REACH[/** @type {keyof typeof GLYPH_REACH} */ (item.baseline ?? 'alphabetic')] ?? GLYPH_REACH.alphabetic
    const side = size / 2 + (item.stroke === undefined ? 0 : (item.strokeWidth ?? 1) * 5)
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    /** @param {number} a @param {number} b @param {number} c @param {number} d */
    const add = (a, b, c, d) => {
      x0 = Math.min(x0, a)
      y0 = Math.min(y0, b)
      x1 = Math.max(x1, c)
      y1 = Math.max(y1, d)
    }
    if (!item.units) {
      for (const line of layout.lines) add(line.x - side, line.y + up * size - side, line.x + line.width + side, line.y + down * size + side)
    } else {
      layout.boxes.forEach((box, i) => {
        if (!box) return
        const style = item.offsets?.[i]
        const cx = box.x + box.w / 2 + (style?.x ?? 0)
        const cy = box.y + (style?.y ?? 0)
        const r = Math.hypot(box.w / 2 + side, Math.max(-up, down) * size + side) * Math.abs(style?.scale ?? 1)
        add(cx - r, cy - r, cx + r, cy + r)
      })
    }
    return x0 === Infinity ? [0, 0, 0, 0] : [x0, y0, x1, y1]
  }

  /** @param {DisplayItem & { type: 'layer' }} layer @param {Slot} slot */
  function drawLayer(layer, slot) {
    const content = { t: cleared() }
    if (layer.samples) {
      // The mean of the samples, each added at 1 / n.
      const n = layer.samples.length
      for (const list of layer.samples) {
        const sample = { t: cleared() }
        drawList(list, sample)
        gl.bindFramebuffer(gl.FRAMEBUFFER, content.t.fbo)
        gl.viewport(0, 0, width, height)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE)
        use(shader('copy'), { src: sample.t, opacity: 1 / n })
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.disable(gl.BLEND)
        release(sample.t)
      }
    } else drawList(layer.items ?? [], content)
    if (layer.matte) {
      const mask = { t: cleared() }
      drawList(layer.matte.items, mask)
      replace(content, shader('matte'), { mask: mask.t, mode: MATTES.indexOf(layer.matte.mode) })
      release(mask.t)
    }
    for (const effect of layer.effects ?? []) applyEffect(content, effect, layer.t ?? 0)
    composite(slot, content.t, layer.opacity, layer.blend)
    release(content.t)
  }

  /**
   * A Gaussian blur of `sigma` canvas px into a new target. The image is halved until the blur is at most 3 px wide
   * at that size, so a wide blur costs about as little as a narrow one.
   * @param {Target} src @param {number} sigma
   */
  function blurred(src, sigma) {
    const out = acquire(src.w, src.h)
    if (!(sigma > 0)) {
      pass(shader('copy'), out, { src, opacity: 1 })
      return out
    }
    /** @type {Target[]} */
    const chain = []
    let cur = src
    // Each halving is a 2 by 2 box, which blurs a little by itself: 0.25 texel² at the size it reads.
    let boxVariance = 0
    while (sigma * (cur.w / src.w) > 3 && cur.w > 8 && cur.h > 8) {
      const half = acquire(Math.ceil(cur.w / 2), Math.ceil(cur.h / 2))
      pass(shader('copy'), half, { src: cur, opacity: 1 })
      boxVariance += 0.25 * (src.w / cur.w) ** 2
      chain.push(half)
      cur = half
    }
    const rest = Math.sqrt(Math.max(0, sigma * sigma - boxVariance))
    const across = acquire(cur.w, cur.h)
    const sx = Math.max(rest * (cur.w / src.w), 1e-3)
    const sy = Math.max(rest * (cur.h / src.h), 1e-3)
    pass(shader('blur'), across, { src: cur, dir: [1 / cur.w, 0], sigma: sx, radius: Math.min(64, Math.ceil(sx * 3)) })
    const down = chain.length > 0 ? cur : out
    pass(shader('blur'), down, { src: across, dir: [0, 1 / cur.h], sigma: sy, radius: Math.min(64, Math.ceil(sy * 3)) })
    release(across)
    if (down !== out) pass(shader('copy'), out, { src: down, opacity: 1 })
    for (const t of chain) release(t)
    return out
  }

  /** @type {Map<string, number[]>} */
  const colours = new Map()
  /** A CSS colour as premultiplied RGBA from 0 to 1, read back from a pixel so any CSS colour works. @param {string} css */
  function rgba(css) {
    let c = colours.get(css)
    if (c) return c
    if (colours.size > 256) colours.clear()
    probe.clearRect(0, 0, 1, 1)
    probe.fillStyle = 'rgba(0, 0, 0, 0)'
    probe.fillStyle = css
    probe.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
    c = [(r / 255) * (a / 255), (g / 255) * (a / 255), (b / 255) * (a / 255), a / 255]
    colours.set(css, c)
    return c
  }

  /** @param {Slot} content @param {ResolvedEffect} effect @param {number} t */
  function applyEffect(content, effect, t) {
    const size = [width, height]
    switch (effect.type) {
      case 'blur': {
        const b = blurred(content.t, effect.radius * scale)
        release(content.t)
        content.t = b
        break
      }
      case 'glow':
      case 'diffusion': {
        let source = content.t
        if (effect.type === 'glow') {
          source = acquire()
          pass(shader('bright'), source, { src: content.t, threshold: effect.threshold })
        }
        const glow = blurred(source, effect.radius * scale)
        if (source !== content.t) release(source)
        replace(content, shader('screen'), { glow, strength: effect.strength })
        release(glow)
        break
      }
      case 'grain':
        replace(content, shader('grain'), {
          amount: effect.amount,
          size: Math.max(1, effect.size * scale),
          key: Math.floor(rand('grain', effect.seed, Math.round(t * 1000)) * 4294967296) >>> 0,
        })
        break
      case 'para':
        replace(content, shader('para'), {
          colorFrom: rgba(effect.from),
          colorTo: rgba(effect.to),
          size,
          angle: (effect.angle * Math.PI) / 180,
          opacity: effect.opacity,
          mode: Math.max(0, MODES.indexOf(effect.blend)),
        })
        break
      case 'vignette':
        replace(content, shader('vignette'), { size, strength: effect.strength, radius: effect.radius })
        break
    }
  }

  /** @param {DisplayItem & { type: 'transition' }} item @param {Slot} slot */
  function drawTransition(item, slot) {
    const from = { t: cleared() }
    const to = { t: cleared() }
    drawList(item.from, from)
    drawList(item.to, to)
    const p = transitionProgram(item)
    const [x, y, w, h] = item.box ?? [0, 0, sceneSize[0], sceneSize[1]]
    const out = acquire()
    pass(p, out, {
      ...p.defaults,
      ...item.params,
      mlFrom: from.t,
      mlTo: to.t,
      mlBox: [(x * scale) / width, 1 - ((y + h) * scale) / height, (w * scale) / width, (h * scale) / height],
      progress: item.progress,
      ratio: w / h,
      viewSize: [w, h],
    })
    release(from.t)
    release(to.t)
    composite(slot, out, item.opacity, item.blend)
    release(out)
  }

  // Meshes and instances read their numbers through scratch arrays that only grow.
  let scratch = new Float32Array(0)
  /** @param {ArrayLike<number>} values */
  function floats(values) {
    if (values instanceof Float32Array) return values
    if (scratch.length < values.length) scratch = new Float32Array(Math.max(values.length, scratch.length * 2))
    const view = scratch.subarray(0, values.length)
    view.set(values)
    return view
  }

  const meshVao = gl.createVertexArray()
  const pointBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
  const quadUvBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
  /** @type {WeakMap<object, WebGLBuffer>} */
  const uvBuffers = new WeakMap()
  /** @typedef {{ buffer: WebGLBuffer, count: number, type: number }} Index */
  /** @type {WeakMap<object, Index>} */
  const indexBuffers = new WeakMap()
  /** @type {WebGLBuffer[]} */
  const ownedBuffers = [pointBuffer, quadUvBuffer]
  /** @type {Map<string, { tex: WebGLTexture, source: any }>} */
  const textures = new Map()

  /** @param {ArrayLike<number>} triangles @returns {Index} */
  function indexFor(triangles) {
    let index = indexBuffers.get(triangles)
    if (!index) {
      const big = Array.prototype.some.call(triangles, (/** @type {number} */ i) => i > 65535)
      const buffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, big ? Uint32Array.from(triangles) : Uint16Array.from(triangles), gl.STATIC_DRAW)
      index = { buffer, count: triangles.length, type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT }
      indexBuffers.set(triangles, index)
      ownedBuffers.push(buffer)
    }
    return index
  }
  const QUAD = [0, 1, 2, 2, 1, 3]

  /**
   * A texture of an image or a decoded video frame, with mipmaps for smooth shrinking. It is uploaded again only
   * when the source under `key` changes, as a video's frame does.
   * @param {string} key @param {any} source
   */
  function textureOf(key, source) {
    const hit = textures.get(key)
    if (hit && hit.source === source) return { tex: hit.tex, w: source.width, h: source.height }
    const tex = hit?.tex ?? /** @type {WebGLTexture} */ (gl.createTexture())
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.generateMipmap(gl.TEXTURE_2D)
    textures.set(key, { tex, source })
    return { tex, w: source.width, h: source.height }
  }

  /** @param {string} src */
  function imageTexture(src) {
    const image = images.get(src)
    if (!image) throw new Error(`webgl2: image "${src}" is not loaded; list it in the scene's assets.images`)
    return textureOf(`image:${src}`, image)
  }

  /**
   * Textured triangles in an item's space: points as x, y pairs, uvs as the matching texture px.
   * @param {Slot} slot
   * @param {{ matrix: Matrix, opacity: number, blend?: string, smooth?: false }} item
   * @param {{ tex: WebGLTexture, w: number, h: number }} texture
   * @param {ArrayLike<number>} points @param {WebGLBuffer} uvs @param {Index} index
   */
  function drawTriangles(slot, item, texture, points, uvs, index) {
    gl.bindVertexArray(meshVao)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index.buffer)
    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, floats(points), gl.STREAM_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, uvs)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    drawBlended(slot, item.blend, () => {
      gl.activeTexture(gl.TEXTURE0 + IMAGE_UNIT)
      gl.bindTexture(gl.TEXTURE_2D, texture.tex)
      gl.bindSampler(IMAGE_UNIT, item.smooth === false ? sharp : smooth)
      use(shader('mesh'), { matrix: clipMatrix(item.matrix), imageSize: [texture.w, texture.h], opacity: item.opacity, image: IMAGE_UNIT })
      gl.bindVertexArray(meshVao)
      gl.drawElements(gl.TRIANGLES, index.count, index.type, 0)
      gl.bindVertexArray(null)
    })
  }

  /** @param {DisplayItem & { type: 'mesh' }} item @param {Slot} slot */
  function drawMesh(item, slot) {
    const texture = imageTexture(item.src)
    let uvs = uvBuffers.get(item.uvs)
    if (!uvs) {
      uvs = /** @type {WebGLBuffer} */ (gl.createBuffer())
      gl.bindBuffer(gl.ARRAY_BUFFER, uvs)
      gl.bufferData(gl.ARRAY_BUFFER, floats(item.uvs), gl.STATIC_DRAW)
      uvBuffers.set(item.uvs, uvs)
      ownedBuffers.push(uvs)
    }
    drawTriangles(slot, item, texture, item.points, uvs, indexFor(item.triangles))
  }

  /**
   * An image or video frame as one quad, on the GPU rather than through Canvas 2D, whose image scaling can differ
   * from one draw to the next.
   * @param {DisplayItem & { type: 'image' | 'video' }} item @param {Slot} slot
   */
  function drawPicture(item, slot) {
    const texture = item.type === 'image' ? imageTexture(item.src) : textureOf(`video:${item.src}`, videoFrame(videos, item, 'webgl2'))
    const [sx, sy, sw, sh] = item.crop ?? [0, 0, texture.w, texture.h]
    const w = item.w ?? sw
    const h = item.h ?? sh
    gl.bindBuffer(gl.ARRAY_BUFFER, quadUvBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([sx, sy, sx + sw, sy, sx, sy + sh, sx + sw, sy + sh]), gl.STREAM_DRAW)
    drawTriangles(slot, item, texture, [0, 0, w, 0, 0, h, w, h], quadUvBuffer, indexFor(QUAD))
  }

  const instanceVao = gl.createVertexArray()
  const instanceBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
  const quadCornerBuffer = /** @type {WebGLBuffer} */ (gl.createBuffer())
  ownedBuffers.push(instanceBuffer, quadCornerBuffer)
  gl.bindVertexArray(instanceVao)
  gl.bindBuffer(gl.ARRAY_BUFFER, quadCornerBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE * 4, 0)
  gl.vertexAttribDivisor(1, 1)
  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE * 4, 16)
  gl.vertexAttribDivisor(2, 1)
  gl.bindVertexArray(null)

  /** @type {Map<string, Sprite>} */
  const sprites = new Map()

  /**
   * The base's local bounds: a shape's path grown by its stroke, or an image's size.
   * @param {DisplayItem} base
   * @returns {[number, number, number, number] | null}
   */
  function localBounds(base) {
    if (base.type === 'image') {
      const img = images.get(base.src)
      if (!img) throw new Error(`webgl2: image "${base.src}" is not loaded; list it in the scene's assets.images`)
      return [0, 0, base.w ?? base.crop?.[2] ?? img.width, base.h ?? base.crop?.[3] ?? img.height]
    }
    if (base.type !== 'shape' || (base.fill === undefined && base.stroke === undefined)) return null
    const box = pathBounds(base.path)
    if (!box || base.stroke === undefined) return box
    // A miter join can reach out half the miter limit (10) times the line width.
    const grow = ((base.strokeWidth ?? 1) / 2) * ((base.lineJoin ?? 'miter') === 'miter' ? 10 : 1)
    return [box[0] - grow, box[1] - grow, box[2] + grow, box[3] + grow]
  }

  /**
   * The base drawn once per colour into the layers of a texture array, at the next power of two of `reach` canvas
   * px per unit, so a copy that grows does not redraw the sprite every frame.
   * @param {DisplayItem} base @param {string[]} colors @param {number} reach
   * @returns {Sprite | null}
   */
  function spriteFor(base, colors, reach) {
    if (!(reach > 0)) return null
    const box = localBounds(base)
    if (!box) return null
    const w = Math.max(box[2] - box[0], 1e-6)
    const h = Math.max(box[3] - box[1], 1e-6)
    const k = Math.min(2 ** Math.ceil(Math.log2(reach)), (Math.min(maxTexture, 2048) - 2 * SPRITE_PAD) / Math.max(w, h))
    if (!(k > 0)) return null
    const layers = base.type === 'image' ? 1 : colors.length + 1
    if (layers > maxArrayLayers) {
      throw new RangeError(`webgl2: instances needs ${layers} colour layers, above this GPU's limit of ${maxArrayLayers}`)
    }
    const key = `${hash({ ...base, id: '', matrix: null, opacity: 1, blend: undefined })}:${layers > 1 ? colors.join('|') : ''}:${k}`
    const hit = sprites.get(key)
    if (hit) {
      sprites.delete(key)
      sprites.set(key, hit)
      return hit
    }
    const cw = Math.ceil(w * k) + 2 * SPRITE_PAD
    const ch = Math.ceil(h * k) + 2 * SPRITE_PAD
    spriteCanvas.width = cw
    spriteCanvas.height = ch
    const tex = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(Math.max(cw, ch))) + 1, gl.RGBA8, cw, ch, layers)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    /** @type {Matrix} */
    const matrix = [k, 0, 0, k, SPRITE_PAD - box[0] * k, SPRITE_PAD - box[1] * k]
    for (let layer = 0; layer < layers; layer++) {
      const fill = layer === 0 ? {} : { fill: colors[layer - 1] }
      spriteRender([/** @type {DisplayItem} */ ({ ...base, ...fill, matrix, opacity: 1, blend: undefined })])
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, cw, ch, 1, gl.RGBA, gl.UNSIGNED_BYTE, spriteCanvas)
    }
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    /** @type {Sprite} */
    const sprite = { tex, rect: [box[0] - SPRITE_PAD / k, box[1] - SPRITE_PAD / k, cw / k, ch / k] }
    sprites.set(key, sprite)
    if (sprites.size > SPRITE_CACHE) {
      const [oldest, old] = sprites.entries().next().value ?? []
      if (oldest !== undefined && old) {
        gl.deleteTexture(old.tex)
        sprites.delete(oldest)
      }
    }
    return sprite
  }

  /** @param {DisplayItem & { type: 'instances' }} item @param {Slot} slot */
  function drawInstances(item, slot) {
    const { base, data, colors } = item
    const count = Math.floor(data.length / STRIDE)
    let most = 0
    for (let k = 0; k < count * STRIDE; k += STRIDE) {
      if (data[k + 5] > 0) most = Math.max(most, Math.abs(data[k + 3]), Math.abs(data[k + 4]))
    }
    if (most === 0 || base.type === 'layer' || base.type === 'transition') return
    const sprite = spriteFor(base, colors, scale * stretch(item.matrix) * most * stretch(base.matrix))
    if (!sprite) return
    const [rx, ry, rw, rh] = sprite.rect
    const b = base.matrix
    const baseMatrix = new Float32Array([b[0] * rw, b[1] * rw, 0, b[2] * rh, b[3] * rh, 0, b[0] * rx + b[2] * ry + b[4], b[1] * rx + b[3] * ry + b[5], 1])
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, floats(data.subarray(0, count * STRIDE)), gl.STREAM_DRAW)
    drawBlended(slot, item.blend, () => {
      gl.activeTexture(gl.TEXTURE0 + IMAGE_UNIT)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, sprite.tex)
      gl.bindSampler(IMAGE_UNIT, base.type === 'image' && base.smooth === false ? sharp : smooth)
      use(shader('instances'), { item: clipMatrix(item.matrix), base: baseMatrix, opacity: item.opacity * base.opacity, sprites: IMAGE_UNIT })
      gl.bindVertexArray(instanceVao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
      gl.bindVertexArray(null)
    })
  }

  /** Matches the GPU targets and the Canvas 2D surface to the canvas, if it changed size. */
  function fit() {
    if (canvas.width === width && canvas.height === height && upload) return
    width = canvas.width
    height = canvas.height
    sceneSize = [width / scale, height / scale]
    for (const list of pool.values()) {
      for (const t of list) {
        gl.deleteTexture(t.tex)
        gl.deleteFramebuffer(t.fbo)
      }
    }
    pool.clear()
    if (upload) gl.deleteTexture(upload.tex)
    const tex = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    upload = { tex, fbo: null, w: width, h: height }
    vectorCanvas.width = width
    vectorCanvas.height = height
  }

  /** @param {DisplayItem[]} list */
  function render(list) {
    fit()
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    const frame = { t: cleared() }
    drawList(list, frame)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    gl.disable(gl.BLEND)
    use(shader('copy'), { src: frame.t, opacity: 1 })
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    release(frame.t)
  }

  /** @param {Scene} scene */
  async function load(scene) {
    canvas.width = Math.round(scene.size[0] * scale)
    canvas.height = Math.round(scene.size[1] * scale)
    sceneSize = [scene.size[0], scene.size[1]]
    fit()
    await loadAssets(scene, images, videos)
  }

  /** @param {{ loseContext?: boolean }} [options] */
  function dispose({ loseContext = false } = {}) {
    for (const list of pool.values()) {
      for (const t of list) {
        gl.deleteTexture(t.tex)
        gl.deleteFramebuffer(t.fbo)
      }
    }
    pool.clear()
    if (upload) {
      gl.deleteTexture(upload.tex)
      upload = null
    }
    for (const s of sprites.values()) gl.deleteTexture(s.tex)
    sprites.clear()
    for (const entry of textures.values()) gl.deleteTexture(entry.tex)
    textures.clear()
    for (const p of programs.values()) gl.deleteProgram(p.program)
    programs.clear()
    for (const p of transitions.values()) gl.deleteProgram(p.program)
    transitions.clear()
    for (const b of ownedBuffers) gl.deleteBuffer(b)
    ownedBuffers.length = 0
    gl.deleteVertexArray(meshVao)
    gl.deleteVertexArray(instanceVao)
    gl.deleteSampler(smooth)
    gl.deleteSampler(sharp)
    colours.clear()
    images.clear()
    videos.clear()
    vector.dispose()
    spriteRender.dispose()
    if (loseContext) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  return Object.defineProperties(/** @type {WebGL2Renderer} */ (/** @type {unknown} */ (render)), {
    load: { value: load },
    prepare: { value: (/** @type {DisplayItem[]} */ list) => prepareVideos(videos, list) },
    dispose: { value: dispose },
    canvas: { value: canvas },
    gl: { value: gl },
  })
}

/** @param {WebGL2Renderer} render @param {DisplayItem[]} list */
async function drawReady(render, list) {
  await render.prepare(list)
  render(list)
}

/**
 * One frame as a PNG, drawn with WebGL2 on a canvas of its own.
 * @param {Scene} scene @param {number} t @param {{ scale?: number }} [options]
 * @returns {Promise<Blob>}
 */
export async function toPNG(scene, t, { scale = 1 } = {}) {
  const render = webgl2(makeSurface(1, 1), { scale, preserveDrawingBuffer: true })
  try {
    await render.load(scene)
    await drawReady(render, scene.evaluate(t))
    return await pngOf(render.canvas)
  } finally {
    render.dispose({ loseContext: true })
  }
}

/**
 * Like verify, but compares the pixels WebGL2 draws: every frame in order, then in a shuffled order twice each.
 * @param {Scene} scene
 * @param {{ fps?: number, seed?: string | number, scale?: number }} [options]
 */
export async function verifyPixels(scene, { fps = 30, seed = 'verify', scale = 1 } = {}) {
  const render = webgl2(makeSurface(1, 1), { scale, preserveDrawingBuffer: true })
  try {
    await render.load(scene)
    const { gl, canvas } = render
    const pixels = new Uint8Array(canvas.width * canvas.height * 4)
    return await comparePixels(scene, async t => {
      await drawReady(render, scene.evaluate(t))
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return pixelHash(pixels)
    }, { fps, seed })
  } finally {
    render.dispose({ loseContext: true })
  }
}
