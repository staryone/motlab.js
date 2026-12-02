import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noise } from '../src/index.js'

test('golden values stay the same, because changing them changes every scene', () => {
  assert.equal(noise.simplex1(1.3, { seed: 7 }), -0.4880342749066293)
  assert.equal(noise.simplex2(0.3, 1.7, { seed: 7 }), -0.3791198664432864)
  assert.equal(noise.simplex3(0.3, 1.7, -2.2, { seed: 'a' }), 0.2834884361164611)
  assert.equal(noise.simplex4(0.3, 1.7, -2.2, 5.1), -0.03589541217051013)
  assert.equal(noise.fbm2(3.3, -1.2, { octaves: 4, seed: 7 }), -0.22891086950897446)
  assert.equal(noise.loop2(0.4, 0.9, 1.25, { period: 4, seed: 3 }), -0.1832915811062335)
})

test('1D noise has no zero at every whole x, so motion built on it has no hidden beat', () => {
  const zeros = f => {
    let count = 0
    for (let i = 0; i <= 200; i++) if (Math.abs(f(i)) < 1e-3) count++
    return count
  }
  assert.ok(zeros(i => noise.simplex1(i, { seed: 3 })) <= 5)
  assert.ok(zeros(i => noise.fbm1(i, { seed: 3 })) <= 5)
  assert.ok(zeros(i => noise.loop2(0, 0, i, { period: 400 })) <= 5)
})

const samplers = {
  simplex1: (p, seed) => noise.simplex1(p[0], { seed }),
  simplex2: (p, seed) => noise.simplex2(p[0], p[1], { seed }),
  simplex3: (p, seed) => noise.simplex3(p[0], p[1], p[2], { seed }),
  simplex4: (p, seed) => noise.simplex4(p[0], p[1], p[2], p[3], { seed }),
  fbm3: (p, seed) => noise.fbm3(p[0], p[1], p[2], { seed, octaves: 5 }),
  loop2: (p, seed) => noise.loop2(p[0], p[1], p[2], { period: 3, seed }),
}

/** Low-discrepancy points, so the test covers the space evenly without randomness. */
const point = i => [0.7548776662 * i, 0.5698402910 * i, 0.4301597090 * i, 0.3247179572 * i].map(x => (x % 64) - 32)

for (const [name, sample] of Object.entries(samplers)) {
  test(`${name} stays within -1..1, is continuous and follows its seed`, () => {
    let differs = false
    for (let i = 1; i <= 50000; i++) {
      const p = point(i)
      const value = sample(p, 11)
      assert.ok(Math.abs(value) <= 1, `${name} at ${p} is ${value}`)
      const nudged = sample(p.map(x => x + 1e-5), 11)
      assert.ok(Math.abs(nudged - value) < 1e-3, `${name} jumps at ${p}`)
      if (value !== sample(p, 12)) differs = true
    }
    assert.ok(differs)
  })
}

test('a string seed works like a number seed and is not the same seed', () => {
  assert.equal(noise.simplex2(1.1, 2.2, { seed: 'clouds' }), noise.simplex2(1.1, 2.2, { seed: 'clouds' }))
  assert.notEqual(noise.simplex2(1.1, 2.2, { seed: 'clouds' }), noise.simplex2(1.1, 2.2, { seed: 0 }))
})

test('loop2 repeats exactly every period and has no seam', () => {
  for (let i = 0; i < 2000; i++) {
    const [x, y] = point(i)
    const t = (i % 97) / 13
    const a = noise.loop2(x, y, t, { period: 4, freq: 1.5, seed: 9 })
    const b = noise.loop2(x, y, t + 4, { period: 4, freq: 1.5, seed: 9 })
    assert.ok(Math.abs(a - b) < 1e-9)
    const beforeSeam = noise.loop2(x, y, 4 - 1e-6, { period: 4, seed: 9 })
    const afterSeam = noise.loop2(x, y, 0, { period: 4, seed: 9 })
    assert.ok(Math.abs(beforeSeam - afterSeam) < 1e-4)
  }
})

test('rejects settings that cannot work', () => {
  assert.throws(() => noise.fbm2(0, 0, { octaves: 0 }), RangeError)
  assert.throws(() => noise.loop2(0, 0, 0, { period: 0 }), RangeError)
})
