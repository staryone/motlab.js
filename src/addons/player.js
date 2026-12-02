/**
 * @typedef {object} Player
 * @property {() => void} play
 * @property {() => void} pause
 * @property {() => void} toggle
 * @property {(t: number) => void} seek Jumps to t seconds and draws it, playing or not.
 * @property {() => void} destroy Stops for good.
 * @property {number} time
 * @property {boolean} playing
 */

/**
 * Plays anything drawn from t, such as `t => draw(scene.evaluate(t))` or a bound element. `render` may return a
 * Promise (for scenes that await video frame decoding). Draws t = 0 straight away.
 * @param {(t: number) => void | Promise<void>} render
 * @param {{ duration: number, loop?: boolean, rate?: number, audio?: AudioBuffer,
 *   cues?: (from: number, to: number) => readonly { at?: number, t?: number }[], onCue?: (cue: any) => void }} options
 *   rate 2 plays twice as fast; loop defaults to true; duration may be Infinity for a live game that runs until
 *   paused, with loop false. audio, such as decodeAudio(url).buffer, plays in step with t. cues, such as
 *   scene.markers.between or a game's events, is asked each frame for what playback just passed, and onCue gets each;
 *   seeking fires none.
 * @returns {Player}
 */
export function player(render, { duration, loop = true, rate = 1, audio, cues, onCue }) {
  if (typeof render !== 'function') throw new TypeError('player: render must be a function (t) => void')
  if (!(duration > 0) || (duration === Infinity && loop)) {
    throw new RangeError(`player: duration must be a positive number of seconds, or Infinity with loop false, got ${duration}`)
  }
  if (!(rate > 0)) throw new RangeError(`player: rate must be above 0, got ${rate}`)
  const g = /** @type {any} */ (globalThis)
  if (typeof g.requestAnimationFrame !== 'function') throw new Error('player: needs requestAnimationFrame, so it runs in a browser')

  let time = 0
  let playing = false
  let frameId = 0
  let busy = false
  /** @type {number | null} */
  let queuedSeek = null
  // performance.now() at which time 0 would have been, given the current time and rate.
  let origin = 0
  let destroyed = false
  /** @type {AudioContext | null} */
  let context = null
  /** @type {AudioBufferSourceNode | null} */
  let voice = null

  const stopAudio = () => {
    voice?.stop()
    voice?.disconnect()
    voice = null
  }
  // Restarted from the current time on play, seek and loop, so the sound never drifts far from the picture.
  const startAudio = () => {
    stopAudio()
    if (!audio || !playing) return
    context ??= new g.AudioContext()
    const ctx = /** @type {AudioContext} */ (context)
    if (ctx.state === 'suspended') ctx.resume?.().catch(() => {})
    const source = ctx.createBufferSource()
    source.buffer = audio
    source.playbackRate.value = rate
    source.connect(ctx.destination)
    if (time < audio.duration) source.start(0, time)
    voice = source
  }

  /** @param {number} t @param {() => void} [after] */
  const draw = (t, after) => {
    const out = render(t)
    if (out && typeof (/** @type {PromiseLike<void>} */ (out)).then === 'function') {
      busy = true
      Promise.resolve(out).finally(() => {
        busy = false
        if (destroyed) return
        if (queuedSeek !== null) {
          const next = queuedSeek
          queuedSeek = null
          draw(next, after)
          return
        }
        after?.()
      })
      return
    }
    after?.()
  }

  /** @param {number} from @param {number} to @param {boolean} wrapped */
  const fireCues = (from, to, wrapped) => {
    if (!cues || !onCue) return
    if (!wrapped) {
      for (const cue of cues(from, to)) onCue(cue)
      return
    }
    for (const cue of cues(from, duration)) onCue(cue)
    for (const cue of cues(-1e-9, to)) onCue(cue)
  }

  /** @param {number} now */
  function tick(now) {
    if (!playing) return
    if (busy) {
      frameId = g.requestAnimationFrame(tick)
      return
    }
    let t = ((now - origin) / 1000) * rate
    let wrapped = false
    if (t >= duration) {
      if (loop) {
        t %= duration
        wrapped = true
        origin = now - (t / rate) * 1000
      } else {
        t = duration
        playing = false
        stopAudio()
      }
    }
    const from = time
    time = t
    if (wrapped) startAudio()
    draw(time, () => {
      fireCues(from, time, wrapped)
      if (playing) frameId = g.requestAnimationFrame(tick)
    })
  }

  const api = {
    play() {
      if (playing || destroyed) return
      if (!loop && time >= duration) time = 0
      playing = true
      origin = g.performance.now() - (time / rate) * 1000
      frameId = g.requestAnimationFrame(tick)
      startAudio()
    },
    pause() {
      playing = false
      g.cancelAnimationFrame(frameId)
      stopAudio()
    },
    toggle() {
      if (playing) api.pause()
      else api.play()
    },
    /** @param {number} t */
    seek(t) {
      time = Math.min(Math.max(t, 0), duration)
      origin = g.performance.now() - (time / rate) * 1000
      if (playing) startAudio()
      if (busy) queuedSeek = time
      else draw(time)
    },
    destroy() {
      api.pause()
      destroyed = true
      queuedSeek = null
      context?.close?.().catch(() => {})
      context = null
    },
    get time() {
      return time
    },
    get playing() {
      return playing
    },
  }
  draw(0)
  return api
}
