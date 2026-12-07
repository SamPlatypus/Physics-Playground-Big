// Unit tests for the pure heat model (src/engine/heat.ts). Run with `npm run test:unit`.
// Node strips the TypeScript types itself, so the module is imported as-is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONDUCTIVITY,
  GLOW,
  HEAT,
  MELT,
  NO_PIN,
  glowAmount,
  glowIntensity,
  heatTick,
  meltGain,
  meltStepsFor,
  pairConductivity,
  smoothstep,
} from '../src/engine/heat.ts'

const close = (actual, expected, eps = 1e-12, msg = '') =>
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`)
const closeAll = (actual, expected, eps = 1e-12, msg = '') => {
  assert.equal(actual.length, expected.length, `${msg} length`)
  expected.forEach((e, i) => close(actual[i], e, eps, `${msg}[${i}]`))
}

// Expected values below were computed independently (a separate Python
// implementation of the same rules), not with heatTick itself.

test('constants match the spec', () => {
  assert.equal(HEAT.tickSteps, 6)
  assert.equal(HEAT.dt, 0.1)
  assert.equal(HEAT.cooling, 0.05)
  assert.equal(HEAT.snap, 0.01)
  assert.deepEqual({ ...CONDUCTIVITY }, { standard: 0.6, wood: 0.6, ice: 0.6, metal: 3.0 })
})

test('harmonic-mean pairing', () => {
  close(pairConductivity(0.6, 0.6), 0.6)
  close(pairConductivity(3, 3), 3)
  close(pairConductivity(3, 0.6), 1.0) // 2·3·0.6 / 3.6
  close(pairConductivity(0.6, 3), 1.0)
  close(pairConductivity(0, 3), 0)
  close(pairConductivity(0, 0), 0)
  // A two-body exchange uses the harmonic mean: metal → wood moves 1.0·ΔT·dt.
  const [a, b] = heatTick([1, 0], [3, 0.6], [0, 1])
  const keep = Math.exp(-0.05 * 0.1)
  close(a, (1 - 0.1) * keep)
  close(b, 0.1 * keep)
})

test('exact values: synthetic 4-body chain (metal, wood, wood, metal) over 7 ticks', () => {
  const expected = [
    [0.9452618552330482, 0.5174064891801948, 0.029850374375780468, 0.0],
    [0.8979751992104955, 0.528290591288556, 0.055838810623453076, 0.0],
    [0.8567124493951995, 0.5342340857422577, 0.07821000710896635, 0.0],
    [0.8203525786175216, 0.536431602790923, 0.09726291870720112, 0.0],
    [0.7880105616571271, 0.5357879311474675, 0.11331873535676758, 0.0],
    [0.7589838760952845, 0.5329904168685768, 0.1266999275388597, 0.011275355580631677],
    [0.7327117970061909, 0.5285629008653714, 0.13883896648720512, 0.02270400846045443],
  ]
  let t = [1, 0.5, 0, 0]
  const k = [CONDUCTIVITY.metal, CONDUCTIVITY.wood, CONDUCTIVITY.wood, CONDUCTIVITY.metal]
  const pairs = [0, 1, 1, 2, 2, 3]
  expected.forEach((row, n) => {
    t = Array.from(heatTick(t, k, pairs))
    closeAll(t, row, 1e-12, `tick ${n + 1}`)
  })
})

test('exact values: pinned source holds its temperature', () => {
  const expected = [
    [1.0, 0.059700748751560936, 0.0, 0.0],
    [1.0, 0.11197537997351702, 0.0, 0.0],
    [1.0, 0.15774762113523372, 0.0, 0.0],
  ]
  let t = [0, 0, 0, 0]
  const pins = [1, NO_PIN, NO_PIN, NO_PIN]
  expected.forEach((row, n) => {
    t = Array.from(heatTick(t, [0.6, 0.6, 0.6, 0.6], [0, 1, 1, 2, 2, 3], pins))
    closeAll(t, row, 1e-12, `tick ${n + 1}`)
  })
})

test('the result does not depend on pair order (or pair direction)', () => {
  const temps = [0.9, 0.2, 0.55, 0.05, 1, 0.3]
  const k = [3, 0.6, 0.6, 3, 0.6, 3]
  const pairs = [
    [0, 1], [1, 2], [2, 3], [0, 3], [3, 4], [4, 5], [1, 5], [2, 4],
  ]
  const ref = Array.from(heatTick(temps, k, pairs.flat()))
  // Every rotation, the reverse order, and flipped pairs.
  const orders = []
  for (let r = 0; r < pairs.length; r++) orders.push([...pairs.slice(r), ...pairs.slice(0, r)])
  orders.push([...pairs].reverse())
  orders.push(pairs.map(([i, j]) => [j, i]))
  for (const order of orders) closeAll(Array.from(heatTick(temps, k, order.flat())), ref, 1e-15)
  // Energy view: before cooling, the sum of T is conserved by transfer (nothing clamps here).
  const keep = Math.exp(-0.05 * 0.1)
  close(ref.reduce((a, b) => a + b, 0) / keep, temps.reduce((a, b) => a + b, 0), 1e-12)
})

test('cooling: T ×= e^(−0.05·dt) with no contacts, then snaps to 0 below 0.01', () => {
  let t = [1]
  for (let n = 1; n <= 10; n++) {
    t = Array.from(heatTick(t, [0.6], []))
    close(t[0], Math.exp(-0.05 * 0.1 * n), 1e-12, `tick ${n}`)
  }
  // Just above the threshold after cooling stays; just below snaps to exactly 0.
  close(heatTick([0.0101], [0.6], [])[0], 0.0101 * Math.exp(-0.005))
  assert.equal(heatTick([0.01004], [0.6], [])[0], 0) // 0.01004 · 0.995 < 0.01
  assert.equal(heatTick([0.005], [0.6], [])[0], 0)
  assert.equal(heatTick([0], [0.6], [])[0], 0)
})

test('clamping to [0, 1]', () => {
  const keep = Math.exp(-0.05 * 0.1)
  const k = [3, 3, 3, 3, 3]
  const star = [0, 1, 0, 2, 0, 3, 0, 4] // body 0 touches four metal neighbours
  // 0.5 + 4 · 3 · (1 − 0.5) · 0.1 = 1.1 → clamped to 1, then cooled.
  const hot = heatTick([0.5, 1, 1, 1, 1], k, star)
  close(hot[0], 1 * keep, 1e-12, 'clamped to 1 before cooling')
  close(hot[1], (1 - 0.15) * keep, 1e-12, 'neighbour')
  // 0.5 − 4 · 3 · 0.5 · 0.1 = −0.1 → clamped to 0.
  const cold = heatTick([0.5, 0, 0, 0, 0], k, star)
  assert.equal(cold[0], 0, 'clamped to 0')
  close(cold[1], 0.15 * keep, 1e-12, 'neighbour')
  // Pins outside the range are clamped too.
  assert.equal(heatTick([0], [0.6], [], [2])[0], 1)
  assert.equal(heatTick([0.5], [0.6], [], [-1])[0], 0)
  for (const v of [...hot, ...cold]) assert.ok(v >= 0 && v <= 1)
})

test('the out buffer is reused without aliasing problems', () => {
  const out = new Float64Array(3)
  const r = heatTick([1, 0, 0], [0.6, 0.6, 0.6], [0, 1, 1, 2], null, 0.1, out)
  assert.equal(r, out)
  close(out[1], 0.06 * Math.exp(-0.005))
})

test('metal glow: 0 at T ≤ 0.3, smoothstep to max at T = 1', () => {
  assert.equal(glowAmount(0), 0)
  assert.equal(glowAmount(0.3), 0)
  assert.equal(glowIntensity(0.3), 0)
  close(glowAmount(1), 1)
  close(glowIntensity(1), GLOW.max)
  close(glowAmount(0.65), 0.5) // midpoint of the smoothstep
  const x = (0.45 - 0.3) / 0.7
  close(glowAmount(0.45), x * x * (3 - 2 * x))
  close(smoothstep(0.3, 1, 0.8), glowAmount(0.8))
  // Monotonic, smooth start (zero slope at 0.3).
  let prev = 0
  for (let t = 0.3; t <= 1.0001; t += 0.01) {
    const g = glowAmount(t)
    assert.ok(g >= prev - 1e-12)
    prev = g
  }
  assert.ok(glowAmount(0.31) < 0.001)
})

test('melt progress: (T − 0.4) × 0.5 per second, 5 steps of 20%', () => {
  assert.equal(meltGain(0.4, 1), 0)
  assert.equal(meltGain(0.2, 1), 0)
  close(meltGain(0.9, 1), 0.25)
  close(meltGain(1, 0.1), 0.03)
  assert.equal(MELT.shrink, 0.85)
  assert.deepEqual(
    [0, 0.19, 0.2, 0.39, 0.4, 0.6, 0.8, 0.99, 1, 1.4].map(meltStepsFor),
    [0, 0, 1, 1, 2, 3, 4, 4, 5, 5],
  )
  // 0.2 accumulated in ticks still counts as a full step despite rounding.
  let p = 0
  for (let i = 0; i < 8; i++) p += meltGain(0.9, 0.1) // 8 × 0.025
  assert.equal(meltStepsFor(p), 1)
})

test('the 4-cube stack: metal reaches 0.3 at the top 3.5–6.5× sooner than wood', () => {
  const ticksTo = (k) => {
    let t = [0, 0, 0, 0]
    for (let n = 1; n < 10000; n++) {
      t = heatTick(t, [k, k, k, k], [0, 1, 1, 2, 2, 3], [1, NO_PIN, NO_PIN, NO_PIN])
      if (t[3] >= 0.3) return n
    }
    return Infinity
  }
  const wood = ticksTo(CONDUCTIVITY.wood)
  const metal = ticksTo(CONDUCTIVITY.metal)
  assert.equal(wood, 57)
  assert.equal(metal, 10)
  const ratio = wood / metal
  assert.ok(ratio >= 3.5 && ratio <= 6.5, `ratio ${ratio}`)
})
