// Draws display lists with WebGL2. Shapes and text are still rasterized by Canvas 2D on the CPU, in runs whose
// touched area is uploaded as a texture; the GPU does the rest: images and footage, layers in every blend mode,
// mattes, motion blur, effects, transitions, meshes and instanced copies.
import { canvas2d, loadAssets, prepareVideos, videoFrame } from './canvas2d.js'
import { makeSurface, pngOf, pixelHash, comparePixels } from './pixels.js'
import { fontSize, layoutText } from './text-layout.js'
import { STRIDE } from '../core/nodes.js'
import { pathBounds } from '../core/path.js'
import { hash } from '../core/hash.js'
import { rand } from '../core/rand.js'
import { MATRIX_EFFECTS, TABLE_EFFECTS, MAX_PALETTE, colorMatrix, channelTables, cubeTables, keyOf, shadowMatrix, ditherOf } from './grade.js'
import { MAX_LIGHTS, RAYS, TAPS, lightingOf, boxRadii } from './lighting.js'
import { MAX_WARPS, packWarps, pinInverse } from './warp.js'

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

// Bilinear reads at canvas px (top row first), what lies outside the frame clear, as warp.js reads on the CPU.
const BILINEAR = `
vec4 at(sampler2D image, vec2 p, ivec2 full) {
  vec2 f = p - 0.5;
  vec2 i0 = floor(f);
  vec2 u = f - i0;
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      ivec2 q = ivec2(i0) + ivec2(i, j);
      if (q.x < 0 || q.y < 0 || q.x >= full.x || q.y >= full.y) continue;
      sum += texelFetch(image, ivec2(q.x, full.y - 1 - q.y), 0) * (i == 1 ? u.x : 1.0 - u.x) * (j == 1 ? u.y : 1.0 - u.y);
    }
  }
  return sum;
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

  // The layer's alpha through an affine map, as a white mask: inv takes a canvas px (top row first) to where it reads.
  shadowShape: `${HEAD}
uniform sampler2D src;
uniform mat3 inv;
uniform vec2 size;
void main() {
  vec2 p = (inv * vec3(vec2(uv.x, 1.0 - uv.y) * size, 1.0)).xy;
  vec2 st = vec2(p.x / size.x, 1.0 - p.y / size.y);
  color = vec4(all(greaterThanEqual(st, vec2(0.0))) && all(lessThanEqual(st, vec2(1.0))) ? texture(src, st).a : 0.0);
}`,

  // The blurred mask, hardened by spread and coloured, under the layer.
  shadowUnder: `${HEAD}
uniform sampler2D src, mask;
uniform vec4 tint;
uniform float spread;
void main() {
  float a = texture(mask, uv).a;
  vec4 c = texture(src, uv);
  color = c + tint * (spread >= 1.0 ? step(1e-6, a) : min(1.0, a / (1.0 - spread))) * (1.0 - c.a);
}`,

  // Shade where the moved, blurred mask does not reach, inside the layer, blended on with a mode.
  innerShadow: `${HEAD}${BLEND}
uniform sampler2D src, mask;
uniform vec4 tint;
uniform float spread;
uniform int mode;
void main() {
  float a = texture(mask, uv).a;
  vec4 c = texture(src, uv);
  float k = 1.0 - (spread >= 1.0 ? step(1e-6, a) : min(1.0, a / (1.0 - spread)));
  color = blend(tint * k * c.a, c, mode);
}`,

  // The alpha-weighted mean of each block, one block per pixel of a smaller target; blocks start at the top left.
  blockMean: `${HEAD}
uniform sampler2D src;
uniform int block;
uniform ivec2 full, cells;
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  int top = (cells.y - 1 - cell.y) * block;
  int left = cell.x * block;
  vec4 sum = vec4(0.0);
  float count = 0.0;
  for (int y = top; y < min(top + block, full.y); y++) {
    for (int x = left; x < min(left + block, full.x); x++) {
      sum += texelFetch(src, ivec2(x, full.y - 1 - y), 0);
      count += 1.0;
    }
  }
  color = sum / count;
}`,

  // Each pixel shows the mean of its block.
  blockShow: `${HEAD}
uniform sampler2D means;
uniform int block;
uniform ivec2 full, cells;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  color = texelFetch(means, ivec2(p.x / block, cells.y - 1 - (full.y - 1 - p.y) / block), 0);
}`,

  // Ordered dithering through a Bayer matrix, to the nearest palette colour in OKLab or to levels per channel.
  dither: `${HEAD}
uniform sampler2D src;
uniform int n, levels, count, height;
uniform float amount, spread, cell;
uniform vec3 lab[${MAX_PALETTE}], rgb[${MAX_PALETTE}];
float bayer(int x, int y) {
  int u = (x % n) ^ (y % n);
  int v = y % n;
  int bits = n == 2 ? 1 : n == 4 ? 2 : 3;
  int rank = 0;
  for (int i = 0; i < 3; i++) {
    if (i >= bits) break;
    rank |= (((u >> i) & 1) << (2 * (bits - 1 - i) + 1)) | (((v >> i) & 1) << (2 * (bits - 1 - i)));
  }
  return (float(rank) + 0.5) / float(n * n) - 0.5;
}
vec3 oklab(vec3 c) {
  vec3 l = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  vec3 lms = vec3(
    dot(l, vec3(0.4122214708, 0.5363325363, 0.0514459929)),
    dot(l, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
    dot(l, vec3(0.0883024619, 0.2817188376, 0.6299787005)));
  lms = pow(max(vec3(0.0), lms), vec3(1.0 / 3.0));
  return vec3(
    dot(lms, vec3(0.2104542553, 0.793617785, -0.0040720468)),
    dot(lms, vec3(1.9779984951, -2.428592205, 0.4505937099)),
    dot(lms, vec3(0.0259040371, 0.7827717662, -0.808675766)));
}
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  vec3 s = c.rgb / c.a;
  ivec2 p = ivec2(gl_FragCoord.xy);
  float t = bayer(int(floor(float(p.x) / cell)), int(floor(float(height - 1 - p.y) / cell))) * amount;
  vec3 o;
  if (count > 0) {
    vec3 q = round(clamp(s + t * spread, 0.0, 1.0) * 255.0) / 255.0;
    vec3 l = oklab(q);
    int best = 0;
    float nearest = 1e9;
    for (int i = 0; i < ${MAX_PALETTE}; i++) {
      if (i >= count) break;
      vec3 d = l - lab[i];
      float dd = dot(d, d);
      if (dd < nearest) { nearest = dd; best = i; }
    }
    o = rgb[best];
  } else {
    float steps = float(levels - 1);
    o = clamp(floor(s * steps + 0.5 + t) / steps, 0.0, 1.0);
  }
  color = vec4(o * c.a, c.a);
}`,

  // One box blur of radius r along dir, with what lies past the frame read as empty, as lighting's height needs.
  box: `${HEAD}
uniform sampler2D src;
uniform ivec2 dir, full;
uniform int r;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = vec4(0.0);
  for (int i = -r; i <= r; i++) {
    ivec2 q = p + dir * i;
    if (q.x >= 0 && q.y >= 0 && q.x < full.x && q.y < full.y) sum += texelFetch(src, q, 0);
  }
  color = sum / float(2 * r + 1);
}`,

  // Each light's shadow map, a row per light: how far each ray goes before an occluder stops it, in whole px, packed
  // into two bytes so it reads back exactly.
  shadowMaps: `${HEAD}
uniform sampler2D occ;
uniform vec4 lightA[${MAX_LIGHTS}], lightC[${MAX_LIGHTS}];
uniform ivec2 full;
bool blocked(vec2 p) {
  ivec2 q = ivec2(floor(p));
  return q.x >= 0 && q.y >= 0 && q.x < full.x && q.y < full.y && texelFetch(occ, ivec2(q.x, full.y - 1 - q.y), 0).a > 0.5;
}
void main() {
  int k = int(gl_FragCoord.x);
  vec4 A = lightA[int(gl_FragCoord.y)];
  vec4 C = lightC[int(gl_FragCoord.y)];
  vec2 size = vec2(full);
  float diagonal = length(size);
  vec2 start;
  vec2 dir;
  float reach;
  if (A.w == 1.0) {
    vec2 o = size * 0.5 - C.xy * diagonal * 0.5;
    start = o + vec2(-C.y, C.x) * ((float(k) + 0.5) / ${RAYS}.0 - 0.5) * diagonal;
    dir = C.xy;
    reach = diagonal;
  } else {
    float a = 6.283185307179586 * (float(k) + 0.5) / ${RAYS}.0;
    start = A.xy;
    dir = vec2(cos(a), sin(a));
    reach = C.w > 0.0 ? C.w : diagonal * 2.0;
  }
  float d = 0.0;
  while (d < reach && !blocked(start + dir * d)) d += 1.0;
  color = vec4(floor(d / 256.0) / 255.0, mod(d, 256.0) / 255.0, 0.0, 1.0);
}`,

  // The surface lit: ambient, then each light's diffuse and shine, times how much of it gets past the occluders.
  lighting: `${HEAD}
uniform sampler2D src, heightMap, normalMap, occ, shadows;
uniform vec4 lightA[${MAX_LIGHTS}], lightB[${MAX_LIGHTS}], lightC[${MAX_LIGHTS}], lightD[${MAX_LIGHTS}];
uniform int count, hasHeight, hasNormals, hasOcc, flipY;
uniform ivec2 full;
uniform vec3 ambient;
uniform float lift, specular, shininess, softness;
float heightAt(int x, int y) {
  return texelFetch(heightMap, ivec2(clamp(x, 0, full.x - 1), full.y - 1 - clamp(y, 0, full.y - 1)), 0).r;
}
float visibility(int li, vec2 p) {
  vec4 A = lightA[li];
  vec4 C = lightC[li];
  vec2 size = vec2(full);
  float ray;
  float d;
  if (A.w == 1.0) {
    float diagonal = length(size);
    vec2 o = size * 0.5 - C.xy * diagonal * 0.5;
    ray = (dot(p - o, vec2(-C.y, C.x)) / diagonal + 0.5) * ${RAYS}.0 - 0.5;
    d = dot(p - o, C.xy);
  } else {
    float a = atan(p.y - A.y, p.x - A.x);
    if (a < 0.0) a += 6.283185307179586;
    ray = a / 6.283185307179586 * ${RAYS}.0 - 0.5;
    d = length(p - A.xy);
  }
  float lit = 0.0;
  for (int t = -${TAPS}; t <= ${TAPS}; t++) {
    int k = int(floor(ray + float(t) * softness * 4.0 + 0.5));
    k = A.w == 1.0 ? clamp(k, 0, ${RAYS} - 1) : ((k % ${RAYS}) + ${RAYS}) % ${RAYS};
    vec4 s = texelFetch(shadows, ivec2(k, li), 0);
    if (d <= round(s.r * 255.0) * 256.0 + round(s.g * 255.0) + 0.5) lit += 1.0;
  }
  return lit / ${2 * TAPS + 1}.0;
}
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  int x = int(gl_FragCoord.x);
  int y = full.y - 1 - int(gl_FragCoord.y);
  vec2 p = vec2(float(x) + 0.5, float(y) + 0.5);
  vec3 n = vec3(0.0, 0.0, 1.0);
  vec4 nm = hasNormals == 1 ? texelFetch(normalMap, ivec2(gl_FragCoord.xy), 0) : vec4(0.0);
  if (nm.a > 0.5) {
    n = nm.rgb / nm.a * 2.0 - 1.0;
    if (flipY == 1) n.y = -n.y;
  } else if (hasHeight == 1 && lift > 0.0) {
    n = vec3(-lift * (heightAt(x + 1, y) - heightAt(x - 1, y)) / 2.0, -lift * (heightAt(x, y + 1) - heightAt(x, y - 1)) / 2.0, 1.0);
  }
  n = normalize(n);
  vec3 diffuse = ambient;
  vec3 shine = vec3(0.0);
  bool self = hasOcc == 1 && texelFetch(occ, ivec2(gl_FragCoord.xy), 0).a > 0.5;
  for (int k = 0; k < ${MAX_LIGHTS}; k++) {
    if (k >= count) break;
    vec4 A = lightA[k];
    vec4 B = lightB[k];
    vec4 C = lightC[k];
    vec4 D = lightD[k];
    vec3 l;
    float fade = 1.0;
    if (A.w == 1.0) {
      l = vec3(-C.x * cos(C.z), -C.y * cos(C.z), sin(C.z));
    } else {
      l = vec3(A.x - p.x, A.y - p.y, A.z);
      float across = length(l.xy);
      if (C.w > 0.0) { float k = 1.0 - min(1.0, across / C.w); fade = k * k; }
      float aim = across > 0.0 ? -dot(l.xy, C.xy) / across : 1.0;
      if (A.w == 2.0) fade *= D.x == D.y ? step(D.x, aim) : smoothstep(D.x, D.y, aim);
      l = normalize(l);
    }
    if (fade <= 0.0) continue;
    if (hasOcc == 1 && !self) fade *= visibility(k, p);
    if (fade <= 0.0) continue;
    diffuse += B.rgb * max(0.0, dot(n, l)) * fade;
    if (specular > 0.0) {
      float ndoth = dot(n, normalize(l + vec3(0.0, 0.0, 1.0)));
      if (ndoth > 0.0) shine += B.rgb * specular * fade * pow(ndoth, shininess);
    }
  }
  vec3 s = c.rgb / c.a;
  color = vec4(clamp(s * diffuse + shine, 0.0, 1.0) * c.a, c.a);
}`,

  // Warps, as warp.js's warpAt works them out, with the crack's randomness from the integer hash.
  distort: `${HEAD}${HASH}${BILINEAR}
uniform sampler2D src;
uniform vec4 W[${MAX_WARPS * 3}];
uniform int count;
uniform vec2 size;
const float TAU = 6.283185307179586;
float hash2(float a, float b) {
  return float(mixBits(uint(int(round(a))) ^ mixBits(uint(int(round(b))) + 0x9e3779b9u))) / 4294967295.0;
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 off = vec2(0.0);
  float shade = 0.0;
  float split = 0.0;
  for (int i = 0; i < ${MAX_WARPS}; i++) {
    if (i >= count) break;
    vec4 a = W[i * 3];
    vec4 b = W[i * 3 + 1];
    vec4 c = W[i * 3 + 2];
    vec2 d = p - a.yz;
    float age = a.w;
    float r = length(d);
    vec2 dir = r > 1e-4 ? d / r : vec2(0.0);
    if (a.x == 1.0) {
      float x = (b.z * age - r) / b.y;
      if (age > 0.0 && x > 0.0 && x < c.x) {
        float env = sin(3.141592653589793 * x / c.x) * exp(-b.w * age) / sqrt(1.0 + r / b.y) * smoothstep(0.0, b.y, r);
        off -= dir * b.x * env * cos(TAU * x);
        shade += c.y * env * sin(TAU * x);
      }
    } else if (a.x == 2.0) {
      float x = (r - b.z * age) / b.y;
      float g = x * exp(-x * x) * exp(-b.w * max(age, 0.0));
      if (age > 0.0) { off -= dir * b.x * g * 1.65; split += abs(g) * c.x; shade += 0.15 * g; }
    } else if (a.x == 3.0) {
      float s = r / b.y;
      if (s < 1.0) off -= d * b.x * (1.0 - s) * (1.0 - s);
    } else if (a.x == 4.0) {
      float s = r / b.y;
      if (s < 1.0) {
        float th = b.x * (1.0 - s) * (1.0 - s);
        off += vec2(cos(th) * d.x - sin(th) * d.y, sin(th) * d.x + cos(th) * d.y) - d;
      }
    } else if (a.x == 5.0) {
      float s = b.z > 0.0 ? r / b.z : 0.0;
      if (s < 1.0) { float f = (1.0 - s * s) * (1.0 - s * s); off -= b.xy * f; }
    } else if (a.x == 6.0) {
      float R = b.x;
      if (R > 0.0 && r < R) {
        float n = max(floor(b.z), 3.0);
        float th = atan(d.y, d.x) + 3.141592653589793;
        float sec = TAU / n;
        float s0 = floor(th / sec);
        float best = 1e9;
        for (int k = -1; k <= 2; k++) {
          float sk = mod(s0 + float(k), n);
          float an = (sk + 0.2 + 0.6 * hash2(sk, c.x)) * sec;
          an += 0.05 * sin(r / R * (6.0 + 6.0 * hash2(sk, c.x + 1.0)) + sk);
          float da = mod(th - an + 3.141592653589793, TAU) - 3.141592653589793;
          if (abs(da) < abs(best)) best = da;
        }
        float id = mod(s0 + (best > 0.0 ? 0.0 : -1.0), n);
        float ring = 0.0;
        float rl = 1e9;
        for (int k = 1; k <= 3; k++) {
          float rr = R * (0.18 + 0.27 * float(k - 1)) * (0.8 + 0.4 * hash2(id + c.x, float(k)));
          if (hash2(id * 3.0 + float(k), c.x) < 0.75) { rl = min(rl, abs(r - rr)); if (r > rr) ring = float(k); }
        }
        float w = 0.9 + 1.3 * (1.0 - r / R);
        float fade = 1.0 - smoothstep(0.7, 1.0, r / R);
        float line = max(1.0 - smoothstep(0.0, w, r * abs(best)), 1.0 - smoothstep(0.0, w, rl)) * fade;
        vec2 h = vec2(hash2(id + c.x, ring + c.x), hash2(id + c.x + 19.0, ring + c.x + 19.0)) - 0.5;
        off -= (dir * (0.5 + hash2(id + 9.0, ring)) + h) * b.y * fade * smoothstep(0.0, 0.12 * R, r);
        shade -= b.w * line;
        shade += 0.35 * b.w * (1.0 - smoothstep(0.0, w * 2.5, r * abs(best - 0.004))) * fade * (best >= 0.0 ? 1.0 : 0.0);
      }
    }
  }
  ivec2 full = ivec2(size);
  vec4 col = at(src, p + off, full);
  if (split > 0.001) {
    col.r = at(src, p + off * (1.0 + split), full).r;
    col.b = at(src, p + off * (1.0 - split), full).b;
  }
  color = col.a > 0.0 ? vec4(clamp(col.rgb / col.a * (1.0 + shade), 0.0, 1.0) * col.a, col.a) : vec4(0.0);
}`,

  // Corner pin: each pixel reads where the inverse homography sends it, inside the box only, four reads a pixel.
  cornerPin: `${HEAD}${BILINEAR}
uniform sampler2D src;
uniform mat3 inv;
uniform vec4 box;
uniform vec2 size;
vec2 through(vec2 q) {
  vec3 s = inv * vec3(q, 1.0);
  return s.z > 0.0 ? s.xy / s.z : vec2(-1e9);
}
void main() {
  vec4 sum = vec4(0.0);
  vec2 q0 = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 c = through(q0);
  vec2 r = through(q0 + vec2(1.0, 0.0));
  vec2 d = through(q0 + vec2(0.0, 1.0));
  // Four reads where the picture shrinks, one elsewhere, as warp.js's applyPin does.
  int taps = c.x > -1e8 && r.x > -1e8 && d.x > -1e8 && max(distance(r, c), distance(d, c)) > 1.25 ? 4 : 1;
  for (int k = 0; k < 4; k++) {
    if (k >= taps) break;
    vec2 q = taps == 1 ? q0 : q0 + vec2(k == 0 || k == 2 ? -0.25 : 0.25, k < 2 ? -0.25 : 0.25);
    vec3 s = inv * vec3(q, 1.0);
    if (s.z <= 0.0) continue;
    vec2 p = s.xy / s.z;
    if (p.x < box.x || p.y < box.y || p.x > box.x + box.z || p.y > box.y + box.w) continue;
    sum += at(src, p, ivec2(size)) / float(taps);
  }
  color = sum;
}`,

  // Light wrap: the blurred backdrop screened over the layer where its blurred alpha shows an edge.
  lightWrap: `${HEAD}
uniform sampler2D src, behind, soft;
uniform float amount;
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  vec4 b = texture(behind, uv);
  vec3 bg = b.a > 0.0 ? b.rgb / b.a : vec3(0.0);
  float k = clamp(amount * (1.0 - texture(soft, uv).a) * 2.0, 0.0, 1.0);
  vec3 s = c.rgb / c.a;
  color = vec4(mix(s, 1.0 - (1.0 - s) * (1.0 - bg), k) * c.a, c.a);
}`,

  // A 4 by 5 colour matrix on colour that is not premultiplied, clamped as the other renderers clamp it.
  colorMatrix: `${HEAD}
uniform sampler2D src;
uniform mat4 m;
uniform vec4 offset;
void main() {
  vec4 c = texture(src, uv);
  vec4 s = c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0);
  vec4 o = clamp(m * s + offset, 0.0, 1.0);
  color = vec4(o.rgb * o.a, o.a);
}`,

  // 256 samples per channel, read between samples so colour from a half float layer stays smooth.
  tables: `${HEAD}
uniform sampler2D src, table;
float lookup(float x, int channel) {
  float p = clamp(x, 0.0, 1.0) * 255.0;
  int i = int(min(floor(p), 254.0));
  return mix(texelFetch(table, ivec2(i, 0), 0)[channel], texelFetch(table, ivec2(i + 1, 0), 0)[channel], p - float(i));
}
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  vec3 s = c.rgb / c.a;
  color = vec4(vec3(lookup(s.r, 0), lookup(s.g, 1), lookup(s.b, 2)) * c.a, c.a);
}`,

  // A 3D LUT, filtered trilinearly by the texture unit between its samples.
  cube: `${HEAD}
precision highp sampler3D;
uniform sampler2D src;
uniform sampler3D cube;
uniform vec3 lo, hi;
uniform float size, amount;
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  vec3 s = c.rgb / c.a;
  vec3 k = clamp((s - lo) / (hi - lo), 0.0, 1.0);
  vec3 g = texture(cube, (k * (size - 1.0) + 0.5) / size).rgb;
  color = vec4(clamp(mix(s, g, amount), 0.0, 1.0) * c.a, c.a);
}`,

  // Alpha from the distance to the key's chroma (BT.709 Cb, Cr), and spill taken out along the key's direction.
  chromaKey: `${HEAD}
uniform sampler2D src;
uniform vec2 keyChroma, dir;
uniform float len, tolerance, softness, spill;
void main() {
  vec4 c = texture(src, uv);
  if (c.a <= 0.0) { color = vec4(0.0); return; }
  vec3 s = c.rgb / c.a;
  float y = dot(s, vec3(0.2126, 0.7152, 0.0722));
  vec2 ch = vec2((s.b - y) / 1.8556, (s.r - y) / 1.5748);
  float keep = smoothstep(tolerance, tolerance + softness, length(ch - keyChroma) / len);
  float along = dot(ch, dir);
  if (along > 0.0) ch -= spill * along * dir;
  float r = y + 1.5748 * ch.y;
  float b = y + 1.8556 * ch.x;
  vec3 o = clamp(vec3(r, (y - 0.2126 * r - 0.0722 * b) / 0.7152, b), 0.0, 1.0);
  float a = c.a * keep;
  color = vec4(o * a, a);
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
uniform vec3 tint;
uniform int normalMode;
uniform vec4 axes;
uniform float flip;
void main() {
  vec4 c = texture(image, uv);
  if (normalMode == 1 && c.a > 0.0) {
    // A normal map turns its normals with the picture's axes, as lighting reads them on screen.
    vec2 n = (c.rgb / c.a).xy * 2.0 - 1.0;
    n.y *= flip;
    vec2 t = vec2(axes.x * n.x + axes.z * n.y, axes.y * n.x + axes.w * n.y);
    c.rg = (vec2(t.x, t.y * flip) * 0.5 + 0.5) * c.a;
  }
  color = vec4(c.rgb * tint, c.a) * opacity;
}`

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
      // An array reports its first element, as name[0]; values for it go to the whole array.
      if (loc) uniforms.set(info.name.replace(/\[0\]$/, ''), { loc, type: info.type })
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
        gl.bindTexture(u.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, /** @type {Target} */ (value).tex)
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
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break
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
    for (const effect of layer.effects ?? []) applyEffect(content, effect, layer.t ?? 0, slot)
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

  // While a lighting effect draws its normal map, pictures turn their normals with them; null otherwise.
  /** @type {{ flipY: boolean } | null} */
  let normalMode = null

  // Shadow maps for lighting: RAYS by MAX_LIGHTS bytes, kept for the renderer's life.
  /** @type {Target | null} */
  let shadowTarget = null
  function makeShadowTarget() {
    const tex = /** @type {WebGLTexture} */ (gl.createTexture())
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, RAYS, MAX_LIGHTS)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    ownedTextures.push(tex)
    return { tex, fbo, w: RAYS, h: MAX_LIGHTS }
  }

  // One 256 by 1 float texture, refilled for each table effect; 3D LUTs are kept per cube while the cube lives.
  /** @type {WebGLTexture | null} */
  let tableTexture = null
  /** @type {WeakMap<object, WebGLTexture>} */
  const cubeTextures = new WeakMap()
  /** @type {WebGLTexture[]} */
  const ownedTextures = []

  /** @param {Float32Array} tables */
  function tablesTarget(tables) {
    if (!tableTexture) {
      tableTexture = /** @type {WebGLTexture} */ (gl.createTexture())
      gl.bindTexture(gl.TEXTURE_2D, tableTexture)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 256, 1)
      // Float textures cannot be filtered, and texelFetch still needs a texture that is complete without mipmaps.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      ownedTextures.push(tableTexture)
    }
    gl.bindTexture(gl.TEXTURE_2D, tableTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.FLOAT, tables)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    return { tex: tableTexture }
  }

  /** @param {import('./grade.js').Cube} cube */
  function cubeTarget(cube) {
    let tex = cubeTextures.get(cube)
    if (!tex) {
      tex = /** @type {WebGLTexture} */ (gl.createTexture())
      gl.bindTexture(gl.TEXTURE_3D, tex)
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, cube.size, cube.size, cube.size, 0, gl.RGB, gl.FLOAT, cube.data)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      cubeTextures.set(cube, tex)
      ownedTextures.push(tex)
    }
    return { tex }
  }

  /**
   * @param {Slot} content @param {ResolvedEffect} effect @param {number} t
   * @param {Slot} backdrop What the layer is drawn onto, for light wrap.
   */
  function applyEffect(content, effect, t, backdrop) {
    const size = [width, height]
    if (MATRIX_EFFECTS.has(effect.type)) {
      const m = colorMatrix(effect)
      // Column by column, as GLSL reads a mat4.
      const columns = [0, 1, 2, 3].flatMap(col => [m[col], m[5 + col], m[10 + col], m[15 + col]])
      replace(content, shader('colorMatrix'), { m: columns, offset: [m[4], m[9], m[14], m[19]] })
      return
    }
    if (TABLE_EFFECTS.has(effect.type)) {
      replace(content, shader('tables'), { table: tablesTarget(channelTables(effect)) })
      return
    }
    switch (effect.type) {
      case 'lut': {
        const cube = /** @type {import('./grade.js').Cube} */ (effect.cube)
        if (cube.type === '1d') replace(content, shader('tables'), { table: tablesTarget(cubeTables(cube, effect.amount)) })
        else replace(content, shader('cube'), { cube: cubeTarget(cube), lo: cube.min, hi: cube.max, size: cube.size, amount: effect.amount })
        break
      }
      case 'chromaKey': {
        const key = keyOf(effect)
        replace(content, shader('chromaKey'), {
          keyChroma: [key.cb, key.cr], dir: key.dir, len: key.len, tolerance: key.tolerance, softness: key.softness, spill: key.spill,
        })
        break
      }
      case 'lighting': {
        const setup = lightingOf(effect, scale)
        const full = [width, height]
        /** @type {Target | null} */
        let heightMap = null
        if (setup.bevel > 0 && setup.depth > 0) {
          heightMap = acquire()
          pass(shader('shadowShape'), heightMap, { src: content.t, size, inv: [1, 0, 0, 0, 1, 0, 0, 0, 1] })
          for (const r of boxRadii(setup.bevel)) {
            if (r < 1) continue
            for (const dir of [[1, 0], [0, 1]]) {
              const next = acquire()
              pass(shader('box'), next, { src: heightMap, dir, full, r })
              release(heightMap)
              heightMap = next
            }
          }
        }
        /** @param {unknown} items */
        const drawn = items => {
          if (!Array.isArray(items)) return null
          const slot = { t: cleared() }
          drawList(items, slot)
          return slot.t
        }
        normalMode = { flipY: setup.flipY }
        let normalMap = null
        try {
          normalMap = drawn(effect.normals)
        } finally {
          normalMode = null
        }
        const occ = drawn(effect.occluders)
        // Lights as four vec4s each: position and type, colour and nothing, direction, elevation and radius, cone.
        const A = new Float32Array(MAX_LIGHTS * 4)
        const B = new Float32Array(MAX_LIGHTS * 4)
        const C = new Float32Array(MAX_LIGHTS * 4)
        const D = new Float32Array(MAX_LIGHTS * 4)
        setup.lights.forEach((l, k) => {
          A.set([l.x, l.y, l.z, l.type], k * 4)
          B.set([...l.color, 0], k * 4)
          C.set([l.dx, l.dy, l.elevation, l.radius], k * 4)
          D.set([l.cosOuter, l.cosInner, 0, 0], k * 4)
        })
        if (occ) {
          shadowTarget ??= makeShadowTarget()
          pass(shader('shadowMaps'), shadowTarget, { occ, lightA: A, lightC: C, full })
        }
        replace(content, shader('lighting'), {
          heightMap: heightMap ?? content.t, normalMap: normalMap ?? content.t, occ: occ ?? content.t, shadows: shadowTarget ?? content.t,
          lightA: A, lightB: B, lightC: C, lightD: D, count: setup.lights.length, full,
          hasHeight: heightMap ? 1 : 0, hasNormals: normalMap ? 1 : 0, hasOcc: occ ? 1 : 0, flipY: setup.flipY ? 1 : 0,
          ambient: setup.ambient, lift: setup.bevel * setup.depth, specular: setup.specular, shininess: setup.shininess, softness: setup.softness,
        })
        for (const t of [heightMap, normalMap, occ]) if (t) release(t)
        break
      }
      case 'distort': {
        const { packed, count } = packWarps(effect.warps, scale)
        if (count > 0) replace(content, shader('distort'), { W: packed, count, size })
        break
      }
      case 'cornerPin': {
        const inv = pinInverse(effect, scale, sceneSize)
        const box = (effect.box ?? [0, 0, sceneSize[0], sceneSize[1]]).map((/** @type {number} */ v) => v * scale)
        // Column by column, as GLSL reads a mat3.
        replace(content, shader('cornerPin'), { inv: [inv[0], inv[3], inv[6], inv[1], inv[4], inv[7], inv[2], inv[5], inv[8]], box, size })
        break
      }
      case 'lightWrap': {
        const behind = blurred(backdrop.t, effect.radius * scale)
        const soft = blurred(content.t, effect.radius * scale)
        replace(content, shader('lightWrap'), { behind, soft, amount: effect.amount })
        release(behind)
        release(soft)
        break
      }
      case 'pixelate': {
        const block = Math.max(1, Math.round(effect.size * scale))
        const cells = [Math.ceil(width / block), Math.ceil(height / block)]
        const means = acquire(cells[0], cells[1])
        pass(shader('blockMean'), means, { src: content.t, block, full: [width, height], cells })
        replace(content, shader('blockShow'), { means, block, full: [width, height], cells })
        release(means)
        break
      }
      case 'dither': {
        const d = ditherOf(effect)
        replace(content, shader('dither'), {
          n: d.matrix, levels: d.levels, count: d.lab ? d.lab.length : 0, height, amount: d.amount, spread: d.spread,
          cell: Math.max(1, effect.size * scale), lab: (d.lab ?? [[0, 0, 0]]).flat(), rgb: (d.rgb ?? [[0, 0, 0]]).flat(),
        })
        break
      }
      case 'shadow':
      case 'innerShadow': {
        const m = effect.type === 'shadow' ? shadowMatrix(effect) : [1, 0, 0, 1, effect.x, effect.y]
        const det = m[0] * m[3] - m[1] * m[2]
        if (det === 0) break
        // The inverse of the map in canvas px, column by column for GLSL.
        const [a, b, c, d] = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det]
        const [e, f] = [m[4] * scale, m[5] * scale]
        const mask = acquire()
        pass(shader('shadowShape'), mask, { src: content.t, size, inv: [a, b, 0, c, d, 0, -(a * e + c * f), -(b * e + d * f), 1] })
        const soft = blurred(mask, effect.blur * scale)
        release(mask)
        const values = { mask: soft, tint: rgba(effect.color), spread: effect.spread }
        if (effect.type === 'shadow') replace(content, shader('shadowUnder'), values)
        else replace(content, shader('innerShadow'), { ...values, mode: Math.max(0, MODES.indexOf(effect.blend)) })
        release(soft)
        break
      }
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
   * @param {{ matrix: Matrix, opacity: number, blend?: string, smooth?: false, tint?: string }} item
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
      // The tint's alpha is how much of it applies: premultiplied, 1 - a + c is mix(1, colour, a).
      const c = item.tint === undefined ? null : rgba(item.tint)
      const tint = c ? [1 - c[3] + c[0], 1 - c[3] + c[1], 1 - c[3] + c[2]] : [1, 1, 1]
      const m = item.matrix
      const xl = Math.hypot(m[0], m[1]) || 1
      const yl = Math.hypot(m[2], m[3]) || 1
      use(shader('mesh'), {
        matrix: clipMatrix(item.matrix), imageSize: [texture.w, texture.h], opacity: item.opacity, image: IMAGE_UNIT, tint,
        normalMode: normalMode ? 1 : 0, axes: [m[0] / xl, m[1] / xl, m[2] / yl, m[3] / yl], flip: normalMode?.flipY ? -1 : 1,
      })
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
    for (const tex of ownedTextures) gl.deleteTexture(tex)
    ownedTextures.length = 0
    tableTexture = null
    if (shadowTarget) gl.deleteFramebuffer(shadowTarget.fbo)
    shadowTarget = null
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
