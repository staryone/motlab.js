import { COMMON, KIND_PROPS, checkProps, isNode } from './nodes.js'

/** @typedef {import('./nodes.js').Node} Node */
/** @typedef {import('./nodes.js').CommonProps} CommonProps */
/** @typedef {import('./nodes.js').LayerProps} LayerProps */

const INSTANCE_PROPS = new Set([...COMMON, ...KIND_PROPS.instance])

/**
 * @template {Record<string, any>} P
 * @typedef {object} ComponentSpec
 * @property {string} name
 * @property {P} [params] Parameter names and their defaults.
 * @property {number | ((params: P) => number)} [duration] Lets a timeline place instances without a dur.
 * @property {(params: P) => Node} build Returns the instance's content. Values in params may be functions of time.
 */

/**
 * @template {Record<string, any>} P
 * @typedef {((props: Partial<P> & CommonProps & LayerProps & { id: string }) => Node) & {
 *   readonly name: string, readonly params: Readonly<P>, readonly overrides: Readonly<Partial<P>>,
 *   variant: (overrides: Partial<P>) => Component<P>
 * }} Component
 */

/**
 * A reusable piece with parameters. Each call makes an instance: a node that also takes the usual transform props
 * (x, y, rotation, scale, anchor, opacity, visible, z) and needs an id, which prefixes the ids inside it, as in
 * 'lt1/bar'. A variant changes some defaults and keeps the rest.
 * @template {Record<string, any>} P
 * @param {ComponentSpec<P>} spec
 * @returns {Component<P>}
 */
export function component(spec) {
  return make(spec, /** @type {Partial<P>} */ ({}))
}

/**
 * @template {Record<string, any>} P
 * @param {ComponentSpec<P>} spec
 * @param {Partial<P>} overrides
 * @returns {Component<P>}
 */
function make(spec, overrides) {
  const { name, params = /** @type {P} */ ({}), duration, build } = spec
  if (typeof name !== 'string' || name === '') throw new TypeError('component: give it a name')
  if (typeof build !== 'function') throw new TypeError(`component ${name}: build must be a function (params) => node`)
  for (const key of Object.keys(params)) {
    if (INSTANCE_PROPS.has(key)) throw new TypeError(`component ${name}: param "${key}" clashes with a node prop`)
  }
  const defaults = Object.freeze({ ...params, ...overrides })

  /** @param {Record<string, any>} props */
  function instance(props) {
    if (!props || typeof props.id !== 'string') {
      throw new TypeError(`component ${name}: give each instance an id, like ${name}({ id: '${name}1' })`)
    }
    /** @type {Record<string, any>} */
    const values = { ...defaults }
    /** @type {Record<string, any>} */
    const transform = {}
    for (const [key, value] of Object.entries(props)) {
      if (INSTANCE_PROPS.has(key)) transform[key] = value
      else if (key in defaults) values[key] = value
      else throw new TypeError(`component ${name}: unknown param "${key}". Params: ${Object.keys(defaults).join(', ') || 'none'}`)
    }
    const frozen = /** @type {P} */ (Object.freeze(values))
    const content = build(frozen)
    if (!isNode(content)) throw new TypeError(`component ${name}: build must return a node`)
    return Object.freeze({
      kind: 'instance',
      props: checkProps('instance', transform),
      children: Object.freeze([content]),
      duration: typeof duration === 'function' ? duration(frozen) : duration,
      component: name,
    })
  }

  return Object.assign(instance, {
    params: defaults,
    overrides: Object.freeze({ ...overrides }),
    /** @param {Partial<P>} changes */
    variant(changes) {
      for (const key of Object.keys(changes)) {
        if (!(key in defaults)) throw new TypeError(`component ${name}: variant sets unknown param "${key}"`)
      }
      return make(spec, { ...overrides, ...changes })
    },
  })
}
