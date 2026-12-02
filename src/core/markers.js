/**
 * A named moment. 'state' markers answer "has this happened yet?" and are safe to read while drawing; 'cue' markers
 * are events for live playback or for lists such as sound cues; timeline labels arrive as 'label'.
 * @typedef {object} Marker
 * @property {number} at Seconds.
 * @property {string} name
 * @property {'state' | 'cue' | 'label'} [kind] Defaults to 'state'.
 */

const KINDS = ['state', 'cue', 'label']

/**
 * @param {ReadonlyArray<Marker>} [list]
 */
export function markers(list = []) {
  const sorted = list
    .map((m, i) => {
      if (!m || !Number.isFinite(m.at)) throw new TypeError(`markers: marker ${i} needs a finite time "at"`)
      if (typeof m.name !== 'string' || m.name === '') throw new TypeError(`markers: marker ${i} needs a name`)
      const kind = m.kind ?? 'state'
      if (!KINDS.includes(kind)) throw new RangeError(`markers: marker ${i} has kind "${kind}"; use 'state' or 'cue'`)
      return Object.freeze({ at: m.at, name: m.name, kind })
    })
    .sort((a, b) => a.at - b.at)
  const all = Object.freeze(sorted)

  return Object.freeze({
    /** Every marker, sorted by time. */
    list: all,
    /**
     * Whether the first marker with this name has been reached at t. Safe in any Value.
     * @param {string} name
     * @param {number} t
     */
    state(name, t) {
      const marker = all.find(m => m.name === name)
      if (!marker) throw new RangeError(`markers: no marker named "${name}"`)
      return t >= marker.at
    },
    /** The 'cue' markers, for example to place sound effects. */
    cues: () => all.filter(m => m.kind === 'cue'),
    /**
     * Markers passed after t0 and up to t1, for live playback only.
     * @param {number} t0
     * @param {number} t1
     */
    between: (t0, t1) => all.filter(m => m.at > t0 && m.at <= t1),
  })
}
