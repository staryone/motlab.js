import { test } from 'node:test'
import assert from 'node:assert/strict'
import { markers } from '../src/index.js'
import { player } from '../src/addons/player.js'

test('player fires cues across loop wrap, handles async render and cleans up AudioContext on destroy', async () => {
  let now = 0
  let nextId = 0
  /** @type {Map<number, (t: number) => void>} */
  const rafs = new Map()
  let resumed = 0
  let closed = 0
  let stopped = 0

  class FakeAudioContext {
    state = 'suspended'
    destination = {}
    resume() {
      resumed++
      this.state = 'running'
      return Promise.resolve()
    }
    close() {
      closed++
      return Promise.resolve()
    }
    createBufferSource() {
      return {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start() {},
        stop() { stopped++ },
      }
    }
  }

  const prev = {
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    AudioContext: globalThis.AudioContext,
    performance: globalThis.performance,
  }
  Object.assign(globalThis, {
    requestAnimationFrame: (/** @type {(t: number) => void} */ fn) => {
      const id = ++nextId
      rafs.set(id, fn)
      return id
    },
    cancelAnimationFrame: (/** @type {number} */ id) => rafs.delete(id),
    AudioContext: FakeAudioContext,
    performance: { now: () => now },
  })
  const stepFrame = (/** @type {number} */ ms) => {
    now = ms
    const batch = [...rafs.entries()]
    rafs.clear()
    for (const [, fn] of batch) fn(now)
  }

  try {
    const cues = markers([{ at: 0.05, name: 'start', kind: 'cue' }, { at: 0.95, name: 'end', kind: 'cue' }])
    /** @type {string[]} */
    const fired = []
    /** @type {number[]} */
    const drawn = []
    const p = player(
      async t => {
        await Promise.resolve()
        drawn.push(Math.round(t * 100) / 100)
      },
      {
        duration: 1,
        loop: true,
        audio: /** @type {any} */ ({ duration: 2 }),
        cues: cues.between,
        onCue: cue => fired.push(cue.name),
      },
    )
    const flush = () => new Promise(r => setTimeout(r, 0))
    await flush()
    assert.deepEqual(drawn, [0])

    p.play()
    assert.equal(resumed, 1, 'resumes a suspended AudioContext on play')
    stepFrame(900)
    await flush()
    // Wrap from 0.9 s across duration 1.0 s into 0.1 s must fire both 'end' (0.95) and 'start' (0.05).
    stepFrame(1100)
    await flush()
    assert.deepEqual(fired, ['start', 'end', 'start'])

    p.destroy()
    assert.equal(closed, 1, 'closes AudioContext on destroy')
    assert.ok(stopped >= 1)
  } finally {
    Object.assign(globalThis, prev)
  }
})
