import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scene, group, rect, track, verify } from '../src/index.js'
import { rig, driver, driven, ik, fabrik, aim, limit, layers, bonesView } from '../src/addons/rig.js'

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const closeAll = (a, b, tol = 1e-9) => a.forEach((v, i) => close(v, b[i], tol))
const make = root => scene({ duration: 2, size: [400, 400], root })

test('bones chain like groups: world position, angle and tip follow their parents', () => {
  const r = rig({ bones: {
    root: { x: 100, y: 100 },
    arm: { parent: 'root', x: 50, rotation: 90, length: 40 },
    hand: { parent: 'arm', x: 40, rotation: t => t * 10 },
  } })
  closeAll(r.point('arm')(0), [150, 100])
  closeAll(r.tip('arm')(0), [150, 140])
  closeAll(r.point('hand')(0), [150, 140])
  close(r.angle('hand')(1), 100)
  const arm = r.bone('arm')
  assert.deepEqual([arm.x(0), arm.y(0), arm.rotation(0), arm.scale(0), arm.skew(0)], [150, 100, 90, [1, 1], 0])
  assert.deepEqual(r.bones, ['root', 'arm', 'hand'])
})

test('a group placed with bone() gets the bone\'s exact world matrix, shear from a squashed parent included', () => {
  const r = rig({ bones: { body: { x: 200, y: 200, scale: [1.5, 0.6], rotation: 20 }, head: { parent: 'body', y: -50, rotation: 35 } } })
  const [item] = make(group({ ...r.bone('head') }, [rect({ id: 'face', w: 10, h: 10 })])).evaluate(0)
  closeAll(item.matrix, r.matrix('head')(0), 1e-9)
  assert.ok(Math.abs(r.bone('head').skew(0)) > 1, 'the squashed parent shears the turned child')
})

test('drivers read params and bone values by name, and a track as map is a set driven key', () => {
  const r = rig({
    params: {
      turn: t => t * 20,
      sway: driver('head.angle', track([[-30, 15], [0, 0], [30, -15]])),
      both: driver(['turn', 'head.x'], (turn, x, t) => turn + x + t),
    },
    bones: {
      head: { x: 10, rotation: driver('turn') },
      hair: { parent: 'head', rotation: driver('sway') },
    },
  })
  close(r.angle('head')(1), 20)
  close(r.param('sway')(1), -10)
  close(r.angle('hair')(1), 10)
  close(r.param('both')(1), 20 + 10 + 1)
  const sdk = driven(t => t * 10, [[0, 0], [10, 100]])
  assert.equal(sdk(0.5), 50)
})

test('a rig whose values depend on themselves is refused when built, naming the loop', () => {
  assert.throws(() => rig({ bones: { head: { rotation: driver('hair.angle') }, hair: { parent: 'head' } } }), /loop: .*bone "head" props/)
  assert.throws(() => rig({ params: { a: driver('b'), b: driver('a') }, bones: { root: {} } }), /param "a" reads param "b" reads param "a"/)
  assert.throws(() => rig({ bones: { root: { rotation: driver('nope') } } }), /unknown input "nope"/)
  assert.throws(() => rig({ bones: { root: { parent: 'ghost' } } }), /no bone "ghost"/)
  assert.throws(() => rig({ bones: { 'a.b': {} } }), /may not contain a dot/)
})

const arm = (extra = {}) => ({
  shoulder: { x: 0, y: 0, ...extra },
  upper: { parent: 'shoulder', length: 100 },
  lower: { parent: 'upper', x: 100, length: 100 },
})

test('two-bone IK puts the tip on a reachable target, bending the way asked', () => {
  const target = [120, 80]
  const up = rig({ bones: arm(), constraints: [ik({ bones: ['upper', 'lower'], target })] })
  closeAll(up.tip('lower')(0), target, 1e-9)
  const down = rig({ bones: arm(), constraints: [ik({ bones: ['upper', 'lower'], target, bend: -1 })] })
  closeAll(down.tip('lower')(0), target, 1e-9)
  // Opposite bends put the elbow on opposite sides of the shoulder-to-target line.
  const side = ([x, y]) => Math.sign(target[0] * y - target[1] * x)
  assert.equal(side(up.point('lower')(0)), -side(down.point('lower')(0)))
  assert.ok(up.local('lower').rotation(0) > 0)

  const far = rig({ bones: arm(), constraints: [ik({ bones: ['upper', 'lower'], target: [0, 500] })] })
  closeAll(far.tip('lower')(0), [0, 200], 1e-9)
  const none = rig({ bones: arm(), constraints: [ik({ bones: ['upper', 'lower'], target, mix: 0 })] })
  closeAll(none.tip('lower')(0), [200, 0])
})

test('IK and FABRIK still land exactly under a rotated, non-uniformly scaled parent', () => {
  const r = rig({ bones: arm({ rotation: 30, scale: [1.4, 0.7] }), constraints: [ik({ bones: ['upper', 'lower'], target: [60, 150] })] })
  closeAll(r.tip('lower')(0), [60, 150], 1e-9)
  const f = rig({ bones: arm({ rotation: 30, scale: [1.4, 0.7] }), constraints: [fabrik({ bones: ['upper', 'lower'], target: [60, 150], tolerance: 1e-9, iterations: 200 })] })
  closeAll(f.tip('lower')(0), [60, 150], 1e-6)
})

test('FABRIK bends a longer chain onto the target from its current pose', () => {
  const bones = { root: {}, a: { parent: 'root', length: 50 }, b: { parent: 'a', x: 50, length: 50 }, c: { parent: 'b', x: 50, length: 50 }, d: { parent: 'c', x: 50, length: 50 } }
  const r = rig({ bones, constraints: [fabrik({ bones: ['a', 'b', 'c', 'd'], target: t => [120, 60 + t * 20] })] })
  for (const t of [0, 0.5, 1]) {
    const [x, y] = r.tip('d')(t)
    assert.ok(Math.hypot(x - 120, y - (60 + t * 20)) < 0.05, `tip ${x}, ${y} at ${t}`)
  }
  const far = rig({ bones, constraints: [fabrik({ bones: ['a', 'b', 'c', 'd'], target: [0, 400] })] })
  closeAll(far.tip('d')(0), [0, 200], 1e-9)
})

test('aim points a bone at a target, limit clamps it, and targets can follow another bone', () => {
  const bones = { body: { x: 50, y: 50 }, eye: { parent: 'body', length: 10 }, ball: { x: t => 50 + 200 * t, y: 150 } }
  const look = rig({ bones, constraints: [aim({ bone: 'eye', target: { bone: 'ball' } }), limit({ bone: 'eye', max: 60 })] })
  close(look.angle('eye')(1), (Math.atan2(100, 200) * 180) / Math.PI)
  // Straight down is 90 degrees, past the limit.
  close(look.angle('eye')(0), 60)
})

test('layers replace by weight, add on top, multiply scale and respect masks', () => {
  const anim = layers([
    { clip: { 'arm.rotation': 10, 'leg.rotation': 5 } },
    { clip: { 'arm.rotation': 30, 'leg.rotation': 30 }, weight: 0.5, mask: ['arm'] },
    { clip: { 'arm.rotation': t => t * 4, 'body.scale': 1.2 }, mode: 'add', weight: 0.5 },
  ])
  assert.equal(anim.value('arm.rotation', 0, 1), 10 + (30 - 10) * 0.5 + 2)
  assert.equal(anim.value('leg.rotation', 0, 1), 5)
  close(anim.value('body.scale', 1, 0), 1.1)
  assert.equal(anim.value('tail.rotation', 7, 0), 7)
  assert.deepEqual(layers([{ clip: { p: [1, 2] }, mode: 'add' }]).channel('p', [10, 10])(0), [11, 12])

  const r = rig({ bones: { arm: { rotation: 5 } }, animation: layers([{ clip: { 'arm.rotation': 20 }, mode: 'add' }]) })
  close(r.angle('arm')(0), 25)
})

test('a rigged scene verifies, and bonesView draws the bones', () => {
  const r = rig({
    params: { reach: t => 100 + 60 * Math.sin(t * 3) },
    bones: { ...arm({ x: 200, y: 200 }), finger: { parent: 'lower', x: 100, rotation: driver('lower.angle', a => -a / 2), length: 20 } },
    constraints: [ik({ bones: ['upper', 'lower'], target: driver('reach', reach => [200 + reach, 260]) })],
  })
  const root = group({}, [
    group({ ...r.bone('upper') }, [rect({ id: 'upper', w: 100, h: 12 })]),
    group({ ...r.bone('lower') }, [rect({ id: 'lower', w: 100, h: 10 })]),
    group({ ...r.bone('finger') }, [rect({ id: 'finger', w: 20, h: 6 })]),
    bonesView(r),
  ])
  const s = make(root)
  assert.equal(verify(s, { fps: 30 }).ok, true)
  assert.equal(s.evaluate(1).at(-1).type, 'shape')
})

test('IK and FABRIK stay finite when a parent bone scales to 0', () => {
  const zeroIk = rig({ bones: arm({ scale: 0 }), constraints: [ik({ bones: ['upper', 'lower'], target: [50, 50] })] })
  assert.ok(zeroIk.matrix('lower')(0).every(Number.isFinite))
  const zeroFabrik = rig({ bones: arm({ scale: 0 }), constraints: [fabrik({ bones: ['upper', 'lower'], target: [50, 50] })] })
  assert.ok(zeroFabrik.matrix('lower')(0).every(Number.isFinite))
})
