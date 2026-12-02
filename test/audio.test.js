import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rand, scene, rect, verify } from '../src/index.js'
import { analyze, levels, pulse, beatClock, beatMarkers } from '../src/addons/audio.js'

const RATE = 44100

/**
 * A drum pattern made in code: 'pop' is kick on 1 and 3, snare on 2 and 4 and off-beat hats; 'edm' has a kick on
 * every beat. The first beat is at `first` seconds.
 */
function drums(bpm, pattern, seconds = 10, first = 0.25) {
  const out = new Float32Array(RATE * seconds)
  const beat = 60 / bpm
  const add = (at, voice, n) => {
    const start = Math.round(at * RATE)
    for (let i = 0; i < RATE * 0.25 && start + i < out.length; i++) {
      const t = i / RATE
      out[start + i] += voice === 'kick' ? 0.8 * Math.sin(2 * Math.PI * (55 + 120 * Math.exp(-t * 30)) * t) * Math.exp(-t * 9)
        : voice === 'snare' ? 0.5 * (rand('snare', n, i) * 2 - 1) * Math.exp(-t * 25)
        : 0.15 * (rand('hat', n, i) * 2 - 1) * Math.exp(-t * 80)
    }
  }
  for (let b = 0; first + b * beat < seconds; b++) {
    const t = first + b * beat
    if (pattern === 'edm') add(t, 'kick', b)
    else add(t, b % 2 ? 'snare' : 'kick', b)
    add(t + beat / 2, 'hat', b)
  }
  return out
}

/** The largest distance from a found beat to the nearest true one. */
const beatError = (beats, bpm, first = 0.25) => Math.max(...beats.map(t => Math.abs(t - (first + Math.round((t - first) / (60 / bpm)) * (60 / bpm)))))

test('analyze finds the tempo and every beat of common drum patterns, within 10 ms', () => {
  for (const [bpm, pattern] of [[90, 'pop'], [120, 'pop'], [128, 'edm'], [140, 'pop'], [100, 'edm']]) {
    const a = analyze(drums(bpm, pattern), { sampleRate: RATE })
    assert.ok(Math.abs(a.tempo - bpm) / bpm < 0.01, `${pattern} at ${bpm}: found ${a.tempo}`)
    assert.equal(a.beats.length, Math.floor((10 - 0.25) / (60 / bpm)) + 1, `${pattern} at ${bpm}: beat count`)
    assert.ok(beatError(a.beats, bpm) < 0.01, `${pattern} at ${bpm}: off by ${beatError(a.beats, bpm)}`)
    assert.equal(a.tempoMap.length, 1)
  }
})

test('the bpm hint settles a tempo that reads equally well at half or double speed', () => {
  const fast = drums(160, 'edm')
  const hinted = analyze(fast, { sampleRate: RATE, bpm: 160 })
  assert.ok(Math.abs(hinted.tempo - 160) < 1.5, `found ${hinted.tempo}`)
})

test('per-frame levels and bands cover the track and follow the sound', () => {
  const a = analyze(drums(120, 'pop', 4), { sampleRate: RATE, fps: 30 })
  assert.equal(a.rms.length, 4 * 30 + 1)
  assert.deepEqual(Object.keys(a.bands), ['low', 'mid', 'high'])
  for (const values of Object.values(a.bands)) assert.ok(values.every(v => v >= 0 && v <= 1))
  const { rms, band } = levels(a)
  // A kick lands at 0.25 s; the quiet before it is lower than the hit.
  assert.ok(rms(0.27) > rms(0.1) * 3)
  assert.ok(band('low')(0.27) > band('low')(0.1))
  assert.throws(() => band('air'), /no band "air"/)
  // Between frames the value is mixed linearly.
  assert.ok(Math.abs(rms(1 / 60) - (rms(0) + rms(1 / 30)) / 2) < 1e-12)
})

test('pulse, beatClock and beatMarkers turn beat times into Values and markers', () => {
  const beats = [1, 1.5, 2]
  const p = pulse(beats, { attack: 0.02, decay: 0.1 })
  assert.equal(p(0.5), 0)
  assert.equal(p(1), 1)
  assert.ok(Math.abs(p(0.99) - 0.5) < 1e-9)
  assert.ok(Math.abs(p(1.1) - 0.5) < 1e-9)
  const clock = beatClock(beats)
  assert.deepEqual(clock(1.25), { index: 0, phase: 0.5 })
  assert.deepEqual(clock(0.5), { index: -1, phase: 0 })
  const a = analyze(drums(120, 'pop', 4), { sampleRate: RATE })
  const s = scene({ duration: 4, size: [10, 10], markers: beatMarkers(a), root: rect({ w: 1, h: 1, scale: pulse(a.beats) }) })
  assert.equal(s.markers.list.filter(m => m.name === 'beat').length, a.beats.length)
  assert.ok(s.markers.list.filter(m => m.name === 'bar').length >= 2)
  assert.equal(verify(s, { fps: 30 }).ok, true)
})

test('analyze is a pure function of the samples', () => {
  const samples = drums(110, 'pop', 3)
  assert.deepEqual(analyze(samples, { sampleRate: RATE }), analyze(samples, { sampleRate: RATE }))
  assert.throws(() => analyze([0, 1], { sampleRate: RATE }), /Float32Array/)
})
