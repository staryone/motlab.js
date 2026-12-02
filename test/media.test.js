import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { scene, video, group } from '../src/index.js'
import { demux, openVideo } from '../src/addons/media.js'

// Made with ffmpeg: 2 s of 160x96 H.264 (Main, two B-frames, a keyframe every 15) with AAC, plain and fragmented.
// Each frame shows its own index as eight black or white stripes along the top.
const plain = readFileSync(new URL('./fixtures/frames.mp4', import.meta.url))
const fragmented = readFileSync(new URL('./fixtures/frames-frag.mp4', import.meta.url))

// What ffprobe reports for the first 16 video packets, in decode order: pts (in 1/15360 s), size and keyframe flag.
const PROBED = [
  [0, 745, 1], [512, 66, 0], [1024, 71, 0], [1536, 58, 0], [2048, 70, 0], [2560, 60, 0], [3072, 75, 0], [4096, 83, 0],
  [3584, 31, 0], [4608, 55, 0], [5120, 46, 0], [6144, 65, 0], [5632, 29, 0], [6656, 58, 0], [7168, 60, 0], [7680, 63, 1],
]

test('demux reads tracks, codecs and configuration records', () => {
  const movie = demux(plain)
  assert.equal(movie.duration, 2)
  const [v, a] = movie.tracks
  assert.deepEqual([v.kind, v.codec, v.width, v.height, v.samples.length], ['video', 'avc1.4d400b', 160, 96, 60])
  assert.equal(v.description?.[0], 1, 'an avcC record starts with version 1')
  assert.deepEqual([a.kind, a.codec, a.sampleRate, a.channels, a.samples.length], ['audio', 'mp4a.40.2', 44100, 1, 88])
  assert.equal(a.description?.length, 5)
})

test('samples match ffprobe: decode order, sizes, keyframes and presentation times after the edit list', () => {
  const v = demux(plain).tracks[0]
  PROBED.forEach(([pts, size, key], i) => {
    const s = v.samples[i]
    assert.equal(s.size, size, `size of sample ${i}`)
    assert.equal(s.key, key === 1, `keyframe flag of sample ${i}`)
    assert.ok(Math.abs(s.pts - pts / 15360) < 1e-9, `pts of sample ${i}: ${s.pts}`)
  })
  assert.equal(v.samples.filter(s => s.key).length, 4)
  assert.equal(v.samples.reduce((sum, s) => sum + s.size, 0), 4318)
  // B-frames: decode times rise steadily while presentation times jump around.
  assert.ok(v.samples.every((s, i) => i === 0 || s.dts > v.samples[i - 1].dts))
  assert.ok(v.samples.some((s, i) => i > 0 && s.pts < v.samples[i - 1].pts))
  // Every frame from 0 to 59 is presented once, 1/30 s apart.
  const shown = v.samples.map(s => Math.round(s.pts * 30)).sort((x, y) => x - y)
  assert.deepEqual(shown, Array.from({ length: 60 }, (_, i) => i))
  for (const s of v.samples) assert.ok(s.offset > 0 && s.offset + s.size <= plain.length)
})

test('fragmented MP4 gives the same samples, at the times ffprobe reports for it', () => {
  const movie = demux(fragmented)
  const [v, a] = movie.tracks
  assert.deepEqual(v.samples.map(s => s.size), demux(plain).tracks[0].samples.map(s => s.size))
  // The remux kept no edit list, so this file starts two frames late, as ffprobe also says.
  PROBED.forEach(([pts], i) => assert.ok(Math.abs(v.samples[i].pts - (pts + 1024) / 15360) < 1e-9))
  assert.equal(v.samples.filter(s => s.key).length, 4)
  assert.equal(a.samples.reduce((sum, s) => sum + s.size, 0), 8151)
  // Each sample's bytes are the same as in the plain file.
  const p = demux(plain).tracks[0].samples
  v.samples.forEach((s, i) => assert.deepEqual(fragmented.subarray(s.offset, s.offset + s.size), plain.subarray(p[i].offset, p[i].offset + p[i].size)))
})

test('demux refuses files that are not MP4', () => {
  assert.throws(() => demux(new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101])), /no "moov" box/)
  assert.throws(() => demux(new Uint8Array([0, 0, 0, 40, 109, 111, 111, 118])), /runs past its parent/)
})

test('a video node becomes a video item showing the footage at its time', () => {
  const s = scene({
    duration: 2, size: [320, 180], assets: { videos: { clip: './clip.mp4' } },
    root: group({ x: 10 }, [video({ id: 'v', src: 'clip', time: t => 1 + t / 2, w: 160, h: 90 }), video({ src: 'clip', crop: [0, 0, 80, 48], smooth: false })]),
  })
  const [a, b] = s.evaluate(1)
  assert.deepEqual([a.type, a.src, a.time, a.w, a.h, a.matrix[4]], ['video', 'clip', 1.5, 160, 90, 10])
  assert.deepEqual([b.time, b.crop, b.smooth], [1, [0, 0, 80, 48], false])
  assert.deepEqual(s.assets.videos, { clip: './clip.mp4' })
})

test('openVideo keeps the requested frame when a GOP exceeds cache size and rejects HTTP or decoder errors', async () => {
  const prev = {
    VideoDecoder: globalThis.VideoDecoder,
    EncodedVideoChunk: globalThis.EncodedVideoChunk,
    createImageBitmap: globalThis.createImageBitmap,
    fetch: globalThis.fetch,
  }
  let failDecode = false
  let closedBitmaps = 0
  class FakeChunk {
    constructor(init) { Object.assign(this, init) }
  }
  class FakeDecoder {
    static async isConfigSupported() { return { supported: true } }
    constructor({ output, error }) {
      this.output = output
      this.error = error
      this.state = 'unconfigured'
      this.queue = []
    }
    configure() { this.state = 'configured' }
    decode(chunk) {
      if (failDecode) {
        this.error(new Error('corrupt bitstream'))
        return
      }
      this.queue.push(chunk.timestamp)
    }
    async flush() {
      for (const timestamp of this.queue) {
        this.output({ timestamp, close() {} })
      }
    }
    close() { this.state = 'closed' }
  }
  Object.assign(globalThis, {
    VideoDecoder: FakeDecoder,
    EncodedVideoChunk: FakeChunk,
    createImageBitmap: async frame => ({ width: 160, height: 96, timestamp: frame.timestamp, close() { closedBitmaps++ } }),
    fetch: async () => ({ ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0) } }),
  })
  try {
    await assert.rejects(openVideo('https://example.test/missing.mp4'), /HTTP 404/)
    // frames.mp4 has 15-frame GOPs; with cache: 4, requesting frame 0 must survive the rest of the GOP decoding.
    const clip = await openVideo(plain, { cache: 4 })
    const frame0 = await clip.frame(0)
    assert.equal(frame0.timestamp, 0)
    assert.ok(closedBitmaps > 0, 'evicted frames are closed')
    clip.close()

    failDecode = true
    const broken = await openVideo(plain, { cache: 4 })
    await assert.rejects(broken.frame(0), /corrupt bitstream/)
    broken.close()
  } finally {
    Object.assign(globalThis, prev)
  }
})
