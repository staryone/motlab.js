// Footage for scenes: an MP4 reader written here (WebCodecs decodes frames but cannot read containers) and a decoder
// that hands back the exact frame for any time, decoding a group of pictures at once and caching the frames.

/**
 * One sample, in decode order. Times are seconds on the presentation timeline, after the track's edit list.
 * @typedef {{ offset: number, size: number, dts: number, pts: number, duration: number, key: boolean }} Sample
 */

/**
 * @typedef {object} Track
 * @property {number} id
 * @property {'video' | 'audio' | 'other'} kind
 * @property {string} codec A WebCodecs codec string, such as 'avc1.4d401f'.
 * @property {Uint8Array | undefined} description The codec configuration record WebCodecs needs (avcC, hvcC, ...).
 * @property {number} width
 * @property {number} height
 * @property {number} sampleRate
 * @property {number} channels
 * @property {number} timescale
 * @property {number} duration Seconds.
 * @property {Sample[]} samples
 */

/**
 * @typedef {{ type: string, start: number, end: number, body: number }} Box start and end of the box, body where its
 *   contents begin.
 */

/**
 * Reads an MP4 (ISO base media) file's tracks and sample tables, plain or fragmented, so their samples can be fed to
 * WebCodecs. Pure: it only reads the bytes.
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {{ duration: number, tracks: Track[] }}
 */
export function demux(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u8 = (/** @type {number} */ p) => view.getUint8(p)
  const u16 = (/** @type {number} */ p) => view.getUint16(p)
  const u32 = (/** @type {number} */ p) => view.getUint32(p)
  const i32 = (/** @type {number} */ p) => view.getInt32(p)
  const u64 = (/** @type {number} */ p) => u32(p) * 4294967296 + u32(p + 4)
  const i64 = (/** @type {number} */ p) => view.getInt32(p) * 4294967296 + u32(p + 4)
  const fourcc = (/** @type {number} */ p) => String.fromCharCode(u8(p), u8(p + 1), u8(p + 2), u8(p + 3))

  /** The boxes between start and end. @param {number} start @param {number} end @returns {Box[]} */
  const boxes = (start, end) => {
    /** @type {Box[]} */
    const out = []
    let p = start
    while (p + 8 <= end) {
      let size = u32(p)
      const type = fourcc(p + 4)
      let body = p + 8
      if (size === 1) {
        size = u64(p + 8)
        body = p + 16
      } else if (size === 0) size = end - p
      if (size < 8 || p + size > end) throw new RangeError(`demux: box "${type}" at byte ${p} runs past its parent`)
      out.push({ type, start: p, end: p + size, body })
      p += size
    }
    return out
  }
  /** The first child of a box with this type. @param {Box} box @param {string} type */
  const child = (box, type) => boxes(box.body, box.end).find(b => b.type === type)
  /** @param {Box} box @param {string} type */
  const children = (box, type) => boxes(box.body, box.end).filter(b => b.type === type)
  /** Follows a path of box types from a box. @param {Box} box @param {...string} path */
  const find = (box, ...path) => {
    /** @type {Box | undefined} */
    let at = box
    for (const type of path) at = at && child(at, type)
    return at
  }

  const top = boxes(0, bytes.length)
  const moov = top.find(b => b.type === 'moov')
  if (!moov) throw new TypeError('demux: no "moov" box; this does not look like an MP4 file')
  const mvhd = child(moov, 'mvhd')
  if (!mvhd) throw new TypeError('demux: missing "mvhd" box')
  const movieTimescale = u8(mvhd.body) === 1 ? u32(mvhd.body + 20) : u32(mvhd.body + 12)
  const movieDuration = u8(mvhd.body) === 1 ? u64(mvhd.body + 24) : u32(mvhd.body + 16)
  /** @type {Map<number, { duration: number, size: number, flags: number }>} */
  const trex = new Map()
  const mvex = child(moov, 'mvex')
  if (mvex) {
    for (const t of children(mvex, 'trex')) trex.set(u32(t.body + 4), { duration: u32(t.body + 12), size: u32(t.body + 16), flags: u32(t.body + 20) })
  }

  /** @type {(Track & { raw: { dts: number, cts: number, offset: number, size: number, duration: number, key: boolean }[], shift: number, delay: number })[]} */
  const tracks = []
  for (const trak of children(moov, 'trak')) {
    const tkhd = child(trak, 'tkhd')
    const mdhd = find(trak, 'mdia', 'mdhd')
    const hdlr = find(trak, 'mdia', 'hdlr')
    const stbl = find(trak, 'mdia', 'minf', 'stbl')
    const stsd = stbl && child(stbl, 'stsd')
    if (!tkhd || !mdhd || !hdlr || !stbl || !stsd) continue
    const id = u8(tkhd.body) === 1 ? u32(tkhd.body + 20) : u32(tkhd.body + 12)
    const timescale = u8(mdhd.body) === 1 ? u32(mdhd.body + 20) : u32(mdhd.body + 12)
    const handler = fourcc(hdlr.body + 8)
    const entry = describe(stsd)

    // Edit list: an empty first edit delays the track; a media time skips the start of the media, as encoders do
    // to hide the delay that B-frames add.
    let shift = 0
    let delay = 0
    const elst = find(trak, 'edts', 'elst')
    if (elst) {
      const v1 = u8(elst.body) === 1
      let p = elst.body + 8
      for (let k = 0; k < u32(elst.body + 4); k++) {
        const segment = v1 ? u64(p) : u32(p)
        const mediaTime = v1 ? i64(p + 8) : i32(p + 4)
        p += v1 ? 20 : 12
        if (mediaTime === -1) delay += segment / movieTimescale
        else {
          shift = mediaTime
          break
        }
      }
    }
    tracks.push({
      id, kind: handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : 'other', timescale, shift, delay,
      ...entry, duration: 0, samples: [], raw: readTable(stbl),
    })
  }

  for (const moof of top.filter(b => b.type === 'moof')) {
    for (const traf of children(moof, 'traf')) readFragment(moof, traf)
  }

  return {
    duration: movieDuration / movieTimescale,
    tracks: tracks.map(({ raw, shift, delay, ...track }) => {
      const scale = track.timescale
      const samples = raw.map(s => ({
        offset: s.offset, size: s.size, key: s.key,
        dts: (s.dts - shift) / scale + delay,
        pts: (s.dts + s.cts - shift) / scale + delay,
        duration: s.duration / scale,
      }))
      const end = samples.reduce((m, s) => Math.max(m, s.pts + s.duration), 0)
      return { ...track, samples, duration: end }
    }),
  }

  /**
   * The first sample entry of an stsd box: codec string, configuration and size.
   * @param {Box} stsd
   */
  function describe(stsd) {
    const [entry] = boxes(stsd.body + 8, stsd.end)
    const info = { codec: entry?.type ?? '', description: /** @type {Uint8Array | undefined} */ (undefined), width: 0, height: 0, sampleRate: 0, channels: 0 }
    if (!entry) return info
    const visual = ['avc1', 'avc3', 'hvc1', 'hev1', 'vp09', 'av01'].includes(entry.type)
    if (visual) {
      info.width = u16(entry.body + 24)
      info.height = u16(entry.body + 26)
      for (const config of boxes(entry.body + 78, entry.end)) {
        const payload = bytes.slice(config.body, config.end)
        const hex = (/** @type {number} */ v) => v.toString(16).padStart(2, '0')
        if (config.type === 'avcC') {
          info.codec = `${entry.type}.${hex(payload[1])}${hex(payload[2])}${hex(payload[3])}`
          info.description = payload
        } else if (config.type === 'hvcC') {
          info.codec = hevcCodec(entry.type, payload)
          info.description = payload
        } else if (config.type === 'vpcC') {
          // A full box: version and flags come before the profile.
          const two = (/** @type {number} */ v) => String(v).padStart(2, '0')
          info.codec = `vp09.${two(payload[4])}.${two(payload[5])}.${two(payload[6] >> 4)}`
        } else if (config.type === 'av1C') {
          const profile = payload[1] >> 5
          const level = payload[1] & 31
          const tier = payload[2] >> 7 ? 'H' : 'M'
          const depth = (payload[2] >> 6) & 1 ? ((payload[2] >> 5) & 1 ? 12 : 10) : 8
          info.codec = `av01.${profile}.${String(level).padStart(2, '0')}${tier}.${String(depth).padStart(2, '0')}`
          info.description = payload
        }
      }
    } else if (entry.type === 'mp4a' || entry.type === 'Opus' || entry.type === 'fLaC') {
      info.channels = u16(entry.body + 16)
      info.sampleRate = u32(entry.body + 24) / 65536
      const esds = boxes(entry.body + 28, entry.end).find(b => b.type === 'esds')
      if (entry.type === 'mp4a' && esds) Object.assign(info, aacConfig(bytes.slice(esds.body + 4, esds.end)))
      else if (entry.type === 'Opus') info.codec = 'opus'
      else if (entry.type === 'fLaC') info.codec = 'flac'
    }
    return info
  }

  /**
   * Sample sizes, offsets, decode times, composition offsets and sync flags from a sample table.
   * @param {Box} stbl
   */
  function readTable(stbl) {
    const stsz = child(stbl, 'stsz')
    const stz2 = child(stbl, 'stz2')
    /** @type {number[]} */
    const sizes = []
    if (stsz) {
      const fixed = u32(stsz.body + 4)
      const count = u32(stsz.body + 8)
      for (let k = 0; k < count; k++) sizes.push(fixed || u32(stsz.body + 12 + 4 * k))
    } else if (stz2) {
      const field = u8(stz2.body + 7)
      const count = u32(stz2.body + 8)
      for (let k = 0; k < count; k++) {
        const p = stz2.body + 12
        sizes.push(field === 16 ? u16(p + 2 * k) : field === 8 ? u8(p + k) : (u8(p + (k >> 1)) >> (k & 1 ? 0 : 4)) & 15)
      }
    }
    const n = sizes.length
    if (n === 0) return []
    /** @type {{ dts: number, cts: number, offset: number, size: number, duration: number, key: boolean }[]} */
    const out = sizes.map(size => ({ dts: 0, cts: 0, offset: 0, size, duration: 0, key: true }))

    const stts = child(stbl, 'stts')
    if (!stts) throw new TypeError('demux: missing "stts" box')
    let k = 0
    let dts = 0
    for (let e = 0, p = stts.body + 8; e < u32(stts.body + 4); e++, p += 8) {
      for (let c = 0; c < u32(p) && k < n; c++, k++) {
        out[k].dts = dts
        out[k].duration = u32(p + 4)
        dts += u32(p + 4)
      }
    }
    const ctts = child(stbl, 'ctts')
    if (ctts) {
      const signed = u8(ctts.body) === 1
      k = 0
      for (let e = 0, p = ctts.body + 8; e < u32(ctts.body + 4); e++, p += 8) {
        for (let c = 0; c < u32(p) && k < n; c++, k++) out[k].cts = signed ? i32(p + 4) : u32(p + 4)
      }
    }
    const stss = child(stbl, 'stss')
    if (stss) {
      for (const s of out) s.key = false
      for (let e = 0, p = stss.body + 8; e < u32(stss.body + 4); e++, p += 4) if (out[u32(p) - 1]) out[u32(p) - 1].key = true
    }

    // Chunk offsets, then which samples each chunk holds (stsc runs until the next entry's first chunk).
    const stco = child(stbl, 'stco')
    const co64 = child(stbl, 'co64')
    /** @type {number[]} */
    const chunks = []
    if (stco) for (let e = 0; e < u32(stco.body + 4); e++) chunks.push(u32(stco.body + 8 + 4 * e))
    else if (co64) for (let e = 0; e < u32(co64.body + 4); e++) chunks.push(u64(co64.body + 8 + 8 * e))
    const stsc = child(stbl, 'stsc')
    if (!stsc) throw new TypeError('demux: missing "stsc" box')
    /** @type {{ first: number, perChunk: number }[]} */
    const runs = []
    for (let e = 0, p = stsc.body + 8; e < u32(stsc.body + 4); e++, p += 12) runs.push({ first: u32(p) - 1, perChunk: u32(p + 4) })
    k = 0
    runs.forEach((run, r) => {
      const last = r + 1 < runs.length ? runs[r + 1].first : chunks.length
      for (let chunk = run.first; chunk < last; chunk++) {
        let offset = chunks[chunk]
        for (let c = 0; c < run.perChunk && k < n; c++, k++) {
          out[k].offset = offset
          offset += out[k].size
        }
      }
    })
    return out
  }

  /**
   * Adds a fragment's samples to its track.
   * @param {Box} moof @param {Box} traf
   */
  function readFragment(moof, traf) {
    const tfhd = /** @type {Box} */ (child(traf, 'tfhd'))
    const flags = u32(tfhd.body) & 0xffffff
    const id = u32(tfhd.body + 4)
    const track = tracks.find(t => t.id === id)
    if (!track) return
    const defaults = trex.get(id) ?? { duration: 0, size: 0, flags: 0 }
    let p = tfhd.body + 8
    let base = moof.start
    if (flags & 0x1) {
      base = u64(p)
      p += 8
    }
    if (flags & 0x2) p += 4
    let defaultDuration = defaults.duration
    let defaultSize = defaults.size
    let defaultFlags = defaults.flags
    if (flags & 0x8) {
      defaultDuration = u32(p)
      p += 4
    }
    if (flags & 0x10) {
      defaultSize = u32(p)
      p += 4
    }
    if (flags & 0x20) defaultFlags = u32(p)
    const tfdt = child(traf, 'tfdt')
    const last = track.raw[track.raw.length - 1]
    let dts = tfdt ? (u8(tfdt.body) === 1 ? u64(tfdt.body + 4) : u32(tfdt.body + 4)) : last ? last.dts + last.duration : 0
    for (const trun of children(traf, 'trun')) {
      const version = u8(trun.body)
      const f = u32(trun.body) & 0xffffff
      const count = u32(trun.body + 4)
      let q = trun.body + 8
      let offset = base
      if (f & 0x1) {
        offset = base + i32(q)
        q += 4
      }
      let firstFlags = null
      if (f & 0x4) {
        firstFlags = u32(q)
        q += 4
      }
      for (let k = 0; k < count; k++) {
        let duration = defaultDuration
        let size = defaultSize
        let sampleFlags = k === 0 && firstFlags !== null ? firstFlags : defaultFlags
        let cts = 0
        if (f & 0x100) {
          duration = u32(q)
          q += 4
        }
        if (f & 0x200) {
          size = u32(q)
          q += 4
        }
        if (f & 0x400) {
          sampleFlags = u32(q)
          q += 4
        }
        if (f & 0x800) {
          cts = version === 1 ? i32(q) : u32(q)
          q += 4
        }
        // sample_is_non_sync_sample is bit 16 of the sample flags.
        track.raw.push({ dts, cts, offset, size, duration, key: ((sampleFlags >> 16) & 1) === 0 })
        dts += duration
        offset += size
      }
    }
  }
}

/**
 * The RFC 6381 codec string of an HEVC configuration record.
 * @param {string} type @param {Uint8Array} c
 */
function hevcCodec(type, c) {
  const space = ['', 'A', 'B', 'C'][c[1] >> 6]
  const tier = (c[1] >> 5) & 1 ? 'H' : 'L'
  const profile = c[1] & 31
  let compat = ((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0
  // The compatibility flags are written with their bits in reverse order.
  let reversed = 0
  for (let i = 0; i < 32; i++) {
    reversed = ((reversed << 1) | (compat & 1)) >>> 0
    compat >>>= 1
  }
  const constraints = Array.from(c.slice(6, 12))
  while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop()
  const tail = constraints.map(v => v.toString(16)).join('.')
  return `${type}.${space}${profile}.${reversed.toString(16)}.${tier}${c[12]}${tail ? `.${tail}` : ''}`
}

/**
 * The codec string and AudioSpecificConfig from an esds descriptor.
 * @param {Uint8Array} d
 */
function aacConfig(d) {
  let p = 0
  /** Reads a descriptor's tag and its length, written 7 bits at a time. */
  const descriptor = () => {
    const tag = d[p++]
    let length = 0
    for (let i = 0; i < 4; i++) {
      const b = d[p++]
      length = (length << 7) | (b & 127)
      if (!(b & 128)) break
    }
    return { tag, length }
  }
  let codec = 'mp4a.40.2'
  /** @type {Uint8Array | undefined} */
  let description
  while (p < d.length) {
    const { tag, length } = descriptor()
    if (tag === 3) {
      const flags = d[p + 2]
      p += 3 + (flags & 128 ? 2 : 0) + (flags & 64 ? 1 + d[p + 3] : 0) + (flags & 32 ? 2 : 0)
    } else if (tag === 4) {
      const objectType = d[p]
      codec = `mp4a.${objectType.toString(16)}`
      p += 13
    } else if (tag === 5) {
      description = d.slice(p, p + length)
      const audioObjectType = description[0] >> 3
      if (codec === 'mp4a.40') codec = `mp4a.40.${audioObjectType}`
      p += length
    } else p += length
  }
  return { codec, description }
}

/**
 * @typedef {object} Video
 * @property {number} width
 * @property {number} height
 * @property {number} duration Seconds.
 * @property {number} frames
 * @property {number} fps The average frame rate.
 * @property {(t: number) => number} frameIndexAt The frame showing at t: the last one starting at or before it.
 * @property {(index: number) => Promise<ImageBitmap>} frame Decodes the frame if it is not cached yet.
 * @property {(index: number) => ImageBitmap | undefined} cached The frame if it is already decoded.
 * @property {() => void} close
 */

/**
 * Opens an MP4's first video track for frame-exact reading in the browser.
 * @param {string | ArrayBuffer | Uint8Array} source A URL or the file's bytes.
 * @param {{ cache?: number, hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software' }} [options]
 *   cache is how many decoded frames to keep (default 120).
 * @returns {Promise<Video>}
 */
export async function openVideo(source, { cache = 120, hardwareAcceleration = 'no-preference' } = {}) {
  let bytes
  if (typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw new Error(`openVideo: HTTP ${response.status} loading ${source}`)
    bytes = new Uint8Array(await response.arrayBuffer())
  } else {
    bytes = source instanceof Uint8Array ? source : new Uint8Array(source)
  }
  const movie = demux(bytes)
  const track = movie.tracks.find(t => t.kind === 'video')
  if (!track || track.samples.length === 0) throw new TypeError('openVideo: the file has no video track')
  const samples = track.samples
  const config = { codec: track.codec, description: track.description, codedWidth: track.width, codedHeight: track.height, hardwareAcceleration }
  const support = await VideoDecoder.isConfigSupported(config)
  if (!support.supported) throw new Error(`openVideo: this browser cannot decode ${track.codec}`)

  // Presentation order, and each sample's place in it.
  const byTime = samples.map((_, i) => i).sort((a, b) => samples[a].pts - samples[b].pts)
  const rank = new Int32Array(samples.length)
  byTime.forEach((s, r) => (rank[s] = r))
  const starts = Float64Array.from(byTime, s => samples[s].pts)
  const maxCache = Math.max(1, Math.floor(cache))
  /** @type {Map<number, ImageBitmap>} */
  const frames = new Map()
  /** @type {Map<number, Promise<void>>} */
  const pending = new Map()
  let queue = Promise.resolve()

  /** @param {number} r @param {ImageBitmap} bitmap @param {number} [pinned] */
  const keep = (r, bitmap, pinned = -1) => {
    const old = frames.get(r)
    if (old && old !== bitmap) old.close()
    frames.delete(r)
    frames.set(r, bitmap)
    while (frames.size > maxCache) {
      // Never evict the frame currently being decoded when a GOP exceeds cache size.
      let victim
      for (const key of frames.keys()) {
        if (key !== pinned) {
          victim = key
          break
        }
      }
      if (victim === undefined) break
      frames.get(victim)?.close()
      frames.delete(victim)
    }
  }

  /**
   * Decodes every sample from keyframe `from` up to the next keyframe after `through`, all in decode order, and
   * keeps what comes out.
   * @param {number} from @param {number} through @param {number} pinned
   */
  const decodeRun = async (from, through, pinned) => {
    let end = through + 1
    while (end < samples.length && !samples[end].key) end++
    /** @type {Promise<void>[]} */
    const conversions = []
    /** @type {unknown} */
    let decodeError = null
    /** @type {(error: unknown) => void} */
    let fail = () => {}
    const failed = new Promise((_, reject) => (fail = reject))
    failed.catch(() => {})
    const decoder = new VideoDecoder({
      output: frame => {
        const r = rankOfTimestamp.get(frame.timestamp)
        conversions.push(createImageBitmap(frame).then(bitmap => {
          frame.close()
          if (r !== undefined) keep(r, bitmap, pinned)
          else bitmap.close()
        }))
      },
      error: error => {
        decodeError = error
        fail(error)
      },
    })
    try {
      decoder.configure(config)
      for (let s = from; s < end; s++) {
        if (decodeError) throw decodeError
        const sample = samples[s]
        decoder.decode(new EncodedVideoChunk({
          type: sample.key ? 'key' : 'delta',
          timestamp: Math.round(sample.pts * 1e6),
          duration: Math.round(sample.duration * 1e6),
          data: bytes.subarray(sample.offset, sample.offset + sample.size),
        }))
      }
      await Promise.race([decoder.flush(), failed])
      await Promise.all(conversions)
      if (decodeError) throw decodeError
    } finally {
      if (decoder.state !== 'closed') decoder.close()
    }
  }
  const rankOfTimestamp = new Map(byTime.map((s, r) => [Math.round(samples[s].pts * 1e6), r]))

  /** @param {number} r */
  const decode = async r => {
    const target = byTime[r]
    let key = target
    while (key > 0 && !samples[key].key) key--
    await decodeRun(key, target, r)
    // An open group of pictures needs the one before it for its leading frames.
    if (!frames.has(r) && key > 0) {
      let earlier = key - 1
      while (earlier > 0 && !samples[earlier].key) earlier--
      await decodeRun(earlier, target, r)
    }
    if (!frames.has(r)) throw new Error(`openVideo: frame ${r} did not decode`)
  }

  return {
    width: track.width,
    height: track.height,
    duration: track.duration,
    frames: samples.length,
    fps: samples.length / (track.duration - starts[0]),
    frameIndexAt(t) {
      let lo = 0
      let hi = starts.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (starts[mid] <= t + 1e-6) lo = mid + 1
        else hi = mid
      }
      return Math.max(0, lo - 1)
    },
    cached: index => frames.get(index),
    frame(index) {
      const r = Math.min(Math.max(0, Math.floor(index)), samples.length - 1)
      const hit = frames.get(r)
      if (hit) return Promise.resolve(hit)
      let job = pending.get(r)
      if (!job) {
        // One decode at a time: a later request often finds its frame already decoded by the one before.
        job = queue.then(() => (frames.has(r) ? undefined : decode(r)))
        queue = job.catch(() => {})
        pending.set(r, job)
        job.then(() => pending.delete(r), () => pending.delete(r))
      }
      return job.then(() => /** @type {ImageBitmap} */ (frames.get(r)))
    },
    close() {
      for (const bitmap of frames.values()) bitmap.close()
      frames.clear()
    },
  }
}
