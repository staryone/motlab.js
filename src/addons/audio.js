// Music as data for animation: levels and bands per frame, tempo, and beats by dynamic programming (Ellis, 2007).
// Analysis runs once and returns plain arrays, so what is drawn from it stays a pure function of time.

/**
 * @typedef {object} Analysis
 * @property {number} fps Rate of the per-frame arrays.
 * @property {number} duration Seconds.
 * @property {number[]} rms Root mean square level per frame, 0..1 for full-scale audio.
 * @property {Record<string, number[]>} bands Energy per frame in each band, scaled to 0..1 over the whole track.
 * @property {{ rate: number, values: number[] }} onset Onset strength, `rate` values a second.
 * @property {number} tempo Beats per minute.
 * @property {number[]} beats Seconds.
 * @property {number[]} bars Seconds of the beats that likely start a bar, assuming four beats a bar.
 * @property {{ at: number, bpm: number }[]} tempoMap Where the tempo changes by more than 3%.
 */

/** @type {Readonly<Record<string, readonly [number, number]>>} */
const DEFAULT_BANDS = Object.freeze({ low: [20, 150], mid: [150, 2000], high: [2000, 10000] })

/**
 * The magnitudes of a real signal's spectrum, bins 0 to n / 2, with an in-place radix-2 FFT.
 * @param {number} n A power of two.
 */
function spectrum(n) {
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  const cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / n))
  const sin = Float64Array.from({ length: n / 2 }, (_, k) => -Math.sin((2 * Math.PI * k) / n))
  const window = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
  const out = new Float64Array(n / 2 + 1)
  /**
   * @param {Float32Array} samples @param {number} start First sample of the window; outside the signal counts as 0.
   */
  return (samples, start) => {
    for (let i = 0; i < n; i++) {
      const s = start + i
      re[i] = s >= 0 && s < samples.length ? samples[s] * window[i] : 0
      im[i] = 0
    }
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      if (i < j) {
        ;[re[i], re[j]] = [re[j], re[i]]
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const wr = cos[k * step]
          const wi = sin[k * step]
          const a = i + k
          const b = a + len / 2
          const xr = re[b] * wr - im[b] * wi
          const xi = re[b] * wi + im[b] * wr
          re[b] = re[a] - xr
          im[b] = im[a] - xi
          re[a] += xr
          im[a] += xi
        }
      }
    }
    for (let k = 0; k <= n / 2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k])
    return out
  }
}

/** Maps values to 0..1 between their 5th and 98th percentile. @param {number[]} values */
function normalize(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const lo = sorted[Math.floor(sorted.length * 0.05)] ?? 0
  const hi = sorted[Math.floor(sorted.length * 0.98)] ?? 1
  const span = hi - lo || 1
  return values.map(v => Math.min(1, Math.max(0, (v - lo) / span)))
}

/**
 * Analyses decoded audio for animation.
 * @param {Float32Array} samples Mono samples.
 * @param {{ sampleRate: number, fps?: number, bands?: Readonly<Record<string, readonly [number, number]>>,
 *   bpm?: number, minBpm?: number, maxBpm?: number, tightness?: number }} options fps (default 30) sets the per-frame
 *   arrays; bands are [low, high] Hz ranges (default low, mid and high); bpm (default 120) is the tempo to prefer
 *   when the music could be read at half or double speed; tempo is searched between minBpm (60) and maxBpm (200);
 *   tightness (100) is how strictly beats keep an even spacing.
 * @returns {Analysis}
 */
export function analyze(samples, { sampleRate, fps = 30, bands = DEFAULT_BANDS, bpm = 120, minBpm = 60, maxBpm = 200, tightness = 100 }) {
  if (!(samples instanceof Float32Array)) throw new TypeError('analyze: samples must be a Float32Array of mono audio')
  if (!(sampleRate > 0)) throw new RangeError('analyze: sampleRate must be above 0')
  const duration = samples.length / sampleRate
  const size = 2048
  const fft = spectrum(size)
  const binHz = sampleRate / size

  // Per video frame: level and band energy in a window centred on the frame's time.
  const frames = Math.floor(duration * fps) + 1
  const rms = []
  /** @type {Record<string, number[]>} */
  const energy = Object.fromEntries(Object.keys(bands).map(name => [name, []]))
  const ranges = Object.entries(bands).map(([name, [lo, hi]]) => ({ name, from: Math.max(1, Math.floor(lo / binHz)), to: Math.min(size / 2, Math.ceil(hi / binHz)) }))
  for (let f = 0; f < frames; f++) {
    const start = Math.round((f / fps) * sampleRate) - size / 2
    let sum = 0
    for (let i = 0; i < size; i++) {
      const s = start + i
      if (s >= 0 && s < samples.length) sum += samples[s] * samples[s]
    }
    rms.push(Math.sqrt(sum / size))
    const mags = fft(samples, start)
    for (const { name, from, to } of ranges) {
      let power = 0
      for (let k = from; k < to; k++) power += mags[k] * mags[k]
      energy[name].push(10 * Math.log10(power + 1e-12))
    }
  }

  // Onset strength: how much the banded log spectrum rises from one hop to the next. A shorter window than the
  // levels use places each rise within about 6 ms.
  const hop = 512
  const rate = sampleRate / hop
  const onsetSize = 1024
  const onsetFft = spectrum(onsetSize)
  const count = Math.max(1, Math.floor(samples.length / hop))
  // 24 bands spaced evenly in pitch from 30 Hz up, so a kick's few low bins weigh as much as a hi-hat's many high ones.
  const edges = Array.from({ length: 25 }, (_, i) => Math.min(onsetSize / 2, Math.max(1, Math.round((30 * (Math.min(16000, sampleRate / 2) / 30) ** (i / 24)) / (sampleRate / onsetSize)))))
  const raw = new Float64Array(count)
  let previous = null
  for (let m = 0; m < count; m++) {
    const mags = onsetFft(samples, m * hop - onsetSize / 2)
    const logs = new Float64Array(24)
    for (let b = 0; b < 24; b++) {
      let sum = 0
      const to = Math.max(edges[b] + 1, edges[b + 1])
      for (let k = edges[b]; k < to; k++) sum += mags[k]
      logs[b] = Math.log1p((1000 * sum) / (to - edges[b]))
    }
    if (previous) {
      let flux = 0
      for (let b = 0; b < 24; b++) flux += Math.max(0, logs[b] - previous[b])
      raw[m] = flux
    }
    previous = logs
  }
  // Subtract a moving average of about a third of a second and keep the rises, then scale to unit spread.
  const half = Math.max(1, Math.round(rate * 0.15))
  const onset = new Float64Array(count)
  for (let m = 0; m < count; m++) {
    let sum = 0
    let n = 0
    for (let k = Math.max(0, m - half); k <= Math.min(count - 1, m + half); k++, n++) sum += raw[k]
    onset[m] = Math.max(0, raw[m] - sum / n)
  }
  const spread = Math.sqrt(onset.reduce((s, v) => s + v * v, 0) / count) || 1
  for (let m = 0; m < count; m++) onset[m] /= spread

  const period = estimatePeriod(onset, rate, bpm, minBpm, maxBpm)
  // A rise peaks about a quarter window before the attack is centred in it; adding that back puts beats on the attack.
  const lead = onsetSize / 4 / sampleRate
  const beats = trackBeats(onset, period, tightness).map(m => refine(onset, m) / rate + lead)
  const low = energy[Object.keys(bands)[0]] ?? rms
  const bars = guessBars(beats, t => low[Math.min(low.length - 1, Math.round(t * fps))])

  return {
    fps,
    duration,
    rms,
    bands: Object.fromEntries(Object.entries(energy).map(([name, values]) => [name, normalize(values)])),
    onset: { rate, values: Array.from(onset) },
    tempo: (60 * rate) / period,
    beats,
    bars,
    tempoMap: tempoMap(beats),
  }
}

/**
 * The beat period in onset hops. Each candidate tempo scores the onset curve's autocorrelation at one beat, plus half
 * of it at two beats and at half a beat, so a pattern with the kick on every other beat still reads at the beat. A
 * log-normal preference around `bpm` settles half and double readings.
 * @param {Float64Array} onset @param {number} rate @param {number} bpm @param {number} minBpm @param {number} maxBpm
 */
function estimatePeriod(onset, rate, bpm, minBpm, maxBpm) {
  const longest = Math.ceil((120 * rate) / minBpm) + 2
  const ac = new Float64Array(longest + 1)
  for (let lag = 1; lag <= longest; lag++) {
    let sum = 0
    for (let m = 0; m + lag < onset.length; m++) sum += onset[m] * onset[m + lag]
    ac[lag] = sum / Math.max(1, onset.length - lag)
  }
  /** Autocorrelation at a fractional lag, between the two whole lags around it. @param {number} lag */
  const at = lag => {
    const i = Math.floor(lag)
    if (i + 1 > longest) return 0
    return ac[i] + (ac[i + 1] - ac[i]) * (lag - i)
  }
  let best = 120
  let bestScore = -Infinity
  for (let b = minBpm; b <= maxBpm; b += 0.1) {
    const lag = (60 * rate) / b
    const octaves = Math.log2(b / bpm) / 0.6
    const score = (at(lag) + 0.5 * at(2 * lag) + 0.5 * at(lag / 2)) * Math.exp(-0.5 * octaves * octaves)
    if (score > bestScore) {
      bestScore = score
      best = b
    }
  }
  return (60 * rate) / best
}

/**
 * A beat's position to a fraction of a hop: the onset peak within two hops of it, placed by a parabola through the
 * peak and its neighbours.
 * @param {Float64Array} onset @param {number} m
 */
function refine(onset, m) {
  let peak = m
  for (let k = Math.max(1, m - 2); k <= Math.min(onset.length - 2, m + 2); k++) if (onset[k] > onset[peak]) peak = k
  if (peak < 1 || peak > onset.length - 2) return peak
  const [a, b, c] = [onset[peak - 1], onset[peak], onset[peak + 1]]
  const bend = a - 2 * b + c
  return bend < 0 ? peak + (0.5 * (a - c)) / bend : peak
}

/**
 * Beats by dynamic programming: each hop's score is its onset plus the best earlier score, penalised for straying from
 * the beat period; the best path back from the end gives the beats.
 * @param {Float64Array} onset @param {number} period In hops. @param {number} tightness
 */
function trackBeats(onset, period, tightness) {
  const n = onset.length
  const score = new Float64Array(n)
  const back = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    let best = -Infinity
    for (let j = Math.max(0, Math.round(i - 2 * period)); j <= i - Math.round(period / 2); j++) {
      const off = Math.log((i - j) / period)
      const candidate = score[j] - tightness * off * off
      if (candidate > best) {
        best = candidate
        back[i] = j
      }
    }
    score[i] = onset[i] + (best > 0 ? best : 0)
    if (!(best > 0)) back[i] = -1
  }
  // The last beat is the best-scoring hop within a period of the end.
  let last = n - 1
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > score[last]) last = i
  /** @type {number[]} */
  const beats = []
  for (let i = last; i >= 0; i = back[i]) beats.push(i)
  return beats.reverse()
}

/**
 * Which beats start bars of four: the phase whose beats carry the most bass.
 * @param {number[]} beats @param {(t: number) => number} bass
 */
function guessBars(beats, bass) {
  let best = 0
  let bestScore = -Infinity
  for (let phase = 0; phase < 4; phase++) {
    let sum = 0
    for (let k = phase; k < beats.length; k += 4) sum += bass(beats[k])
    if (sum > bestScore + 1e-9) {
      bestScore = sum
      best = phase
    }
  }
  return beats.filter((_, k) => k % 4 === best)
}

/** @param {number[]} beats */
function tempoMap(beats) {
  /** @type {{ at: number, bpm: number }[]} */
  const out = []
  for (let k = 1; k < beats.length; k++) {
    // The median of up to nine intervals around this beat smooths out a single misplaced beat.
    const window = []
    for (let j = Math.max(1, k - 4); j <= Math.min(beats.length - 1, k + 4); j++) window.push(beats[j] - beats[j - 1])
    window.sort((a, b) => a - b)
    const bpm = 60 / window[Math.floor(window.length / 2)]
    const last = out[out.length - 1]
    if (!last || Math.abs(bpm - last.bpm) / last.bpm > 0.03) out.push({ at: beats[k - 1], bpm: Math.round(bpm * 100) / 100 })
  }
  return out
}

/**
 * Per-frame values as Values of time, interpolated between frames.
 * @param {Analysis} analysis
 * @returns {{ rms: (t: number) => number, band: (name: string) => (t: number) => number }}
 */
export function levels(analysis) {
  /** @param {number[]} values */
  const sample = values => (/** @type {number} */ t) => {
    const u = Math.min(Math.max(t * analysis.fps, 0), values.length - 1)
    const i = Math.floor(u)
    const k = u - i
    return i + 1 < values.length ? values[i] + (values[i + 1] - values[i]) * k : values[i]
  }
  const peak = Math.max(...analysis.rms, 1e-9)
  return {
    rms: sample(analysis.rms.map(v => v / peak)),
    band(name) {
      const values = analysis.bands[name]
      if (!values) throw new RangeError(`levels: no band "${name}". The analysis has ${Object.keys(analysis.bands).join(', ')}`)
      return sample(values)
    },
  }
}

/** The index of the last time at or before t, or -1. @param {readonly number[]} times @param {number} t */
function lastAtOrBefore(times, t) {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t + 1e-9) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

/**
 * A flash on each beat: rises over `attack` seconds to 1, then falls away by half every `decay` seconds.
 * @param {readonly number[]} times Beat times, such as analysis.beats or analysis.bars.
 * @param {{ attack?: number, decay?: number }} [options] attack defaults to 0.02 and decay to 0.12.
 * @returns {(t: number) => number}
 */
export function pulse(times, { attack = 0.02, decay = 0.12 } = {}) {
  return t => {
    // A beat counts from attack seconds before it, so the rise peaks on the beat itself.
    const i = lastAtOrBefore(times, t + attack)
    if (i < 0) return 0
    const since = t - times[i]
    if (since < 0) return attack > 0 ? 1 + since / attack : 1
    return 0.5 ** (since / decay)
  }
}

/**
 * Where t falls between beats: the beat index and the phase 0..1 to the next, for motion that loops once a beat.
 * @param {readonly number[]} times
 * @returns {(t: number) => { index: number, phase: number }}
 */
export function beatClock(times) {
  return t => {
    const i = lastAtOrBefore(times, t)
    if (i < 0) return { index: -1, phase: 0 }
    const next = times[i + 1] ?? times[i] + (times[i] - (times[i - 1] ?? times[i] - 0.5))
    return { index: i, phase: Math.min(1, (t - times[i]) / (next - times[i])) }
  }
}

/**
 * Beats and bars as scene markers ('cue' kind), for cue lists and for live playback.
 * @param {Analysis} analysis
 * @returns {import('../core/markers.js').Marker[]}
 */
export function beatMarkers(analysis) {
  return [
    ...analysis.beats.map(at => ({ at, name: 'beat', kind: /** @type {const} */ ('cue') })),
    ...analysis.bars.map(at => ({ at, name: 'bar', kind: /** @type {const} */ ('cue') })),
  ]
}

/**
 * Decodes a sound file in the browser to mono samples at one sample rate, keeping the AudioBuffer for playback.
 * @param {string | ArrayBuffer} source A URL or the file's bytes.
 * @param {{ sampleRate?: number }} [options] Default 44100.
 * @returns {Promise<{ samples: Float32Array, sampleRate: number, duration: number, buffer: AudioBuffer }>}
 */
export async function decodeAudio(source, { sampleRate = 44100 } = {}) {
  let bytes
  if (typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw new Error(`decodeAudio: HTTP ${response.status} loading ${source}`)
    bytes = await response.arrayBuffer()
  } else {
    bytes = source
  }
  const context = new OfflineAudioContext(1, 1, sampleRate)
  const buffer = await context.decodeAudioData(bytes.slice(0))
  const samples = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < data.length; i++) samples[i] += data[i] / buffer.numberOfChannels
  }
  return { samples, sampleRate: buffer.sampleRate, duration: buffer.duration, buffer }
}

/** @type {AudioContext | null} */
let shared = null

/**
 * Plays a buffer now, for live sounds such as a player's cues. Browsers start sound only after a click or key press,
 * so call it from playback that the user began.
 * @param {AudioBuffer} buffer
 * @param {{ gain?: number, rate?: number }} [options] gain defaults to 1 and rate to 1.
 * @returns {{ stop: () => void }}
 */
export function playSound(buffer, { gain = 1, rate = 1 } = {}) {
  shared ??= new AudioContext()
  if (shared.state === 'suspended') shared.resume?.().catch(() => {})
  const source = shared.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = rate
  const level = shared.createGain()
  level.gain.value = gain
  source.connect(level).connect(shared.destination)
  source.start()
  return {
    stop() {
      try { source.stop() } catch {}
      source.disconnect()
      level.disconnect()
    },
  }
}
