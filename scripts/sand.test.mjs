// Unit tests for the sand particle core (src/engine/sand.ts): the body distance
// functions, the pool, the pile and the shapes. Run with `npm run test:unit`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ASLEEP, AWAKE, MAX_HULL_PLANES, SAND, SandShape, SandSim, boxSdf, hullPlanes, makeSandBody, sdf } from '../src/engine/sand.ts'

const ARENA = { halfX: 4, halfZ: 4, height: 8 }
const DT = 1 / 60
const close = (actual, expected, eps, msg = '') => assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`)
const out = () => ({ d: 0, nx: 0, ny: 0, nz: 0 })
const sdfAt = (b, x, y, z) => {
  const o = out()
  sdf(b, x, y, z, o)
  return o
}
const normal = (o, n, msg) => {
  close(o.nx, n[0], 1e-6, `${msg} nx`)
  close(o.ny, n[1], 1e-6, `${msg} ny`)
  close(o.nz, n[2], 1e-6, `${msg} nz`)
}
// Seeded random, so each run is the same.
const rng = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647
const quat = (ax, ay, az, ang) => {
  const s = Math.sin(ang / 2)
  return [ax * s, ay * s, az * s, Math.cos(ang / 2)]
}
const live = (sim) => {
  const g = []
  for (let i = 0; i < sim.highWater; i++) if (sim.state[i]) g.push(i)
  return g
}
// World point → the body's local frame (inverse rotation).
const toLocal = (b, x, y, z) => {
  const o = [x - b.px, y - b.py, z - b.pz]
  const [qx, qy, qz, qw] = [-b.qx, -b.qy, -b.qz, b.qw]
  const t = [2 * (qy * o[2] - qz * o[1]), 2 * (qz * o[0] - qx * o[2]), 2 * (qx * o[1] - qy * o[0])]
  return [o[0] + qw * t[0] + (qy * t[2] - qz * t[1]), o[1] + qw * t[1] + (qz * t[0] - qx * t[2]), o[2] + qw * t[2] + (qx * t[1] - qy * t[0])]
}
const setAabb = (b, ext) => {
  b.minX = b.px - ext
  b.maxX = b.px + ext
  b.minY = b.py - ext
  b.maxY = b.py + ext
  b.minZ = b.pz - ext
  b.maxZ = b.pz + ext
}

/** Pile slope (degrees) around (cx, cz): the mean surface profile's flank, as the browser test measures it. */
function pileAngle(sim, cx = 0, cz = 0) {
  const NS = 12
  const NB = 40
  const surf = Array.from({ length: NS }, () => new Array(NB).fill(-1))
  for (const i of live(sim)) {
    const dx = sim.px[i] - cx
    const dz = sim.pz[i] - cz
    const b = Math.floor(Math.hypot(dx, dz) / 0.1)
    const s = Math.floor(((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI)) * NS) % NS
    if (b < NB) surf[s][b] = Math.max(surf[s][b], sim.py[i])
  }
  const mean = []
  for (let b = 0; b < 25; b++) mean.push(surf.reduce((t, row) => t + Math.max(0, row[b]), 0) / NS)
  let pk = 0
  for (let b = 0; b < 25; b++) if (mean[b] > mean[pk]) pk = b
  const top = mean[pk]
  const p = []
  for (let b = pk; b < 25; b++) if (mean[b] > 0.2 * top && mean[b] < 0.8 * top) p.push([b * 0.1 + 0.05, mean[b]])
  const mx = p.reduce((a, q) => a + q[0], 0) / p.length
  const my = p.reduce((a, q) => a + q[1], 0) / p.length
  const sl = p.reduce((a, q) => a + (q[0] - mx) * (q[1] - my), 0) / p.reduce((a, q) => a + (q[0] - mx) ** 2, 0)
  return (Math.atan(-sl) * 180) / Math.PI
}

test('cylinder distance: outside clamps to the surface; inside leaves by the shallower of side and cap (ties and the axis use the cap)', () => {
  const b = makeSandBody()
  b.shape = SandShape.Cylinder
  b.a = 0.5 // R
  b.b = 0.5 // H
  let o = sdfAt(b, 1, 0, 0)
  close(o.d, 0.5, 1e-9, 'side')
  normal(o, [1, 0, 0], 'side')
  o = sdfAt(b, 0, -1, 0)
  close(o.d, 0.5, 1e-9, 'bottom cap')
  normal(o, [0, -1, 0], 'bottom cap')
  o = sdfAt(b, 0.8, 0.9, 0) // nearest point is the rim (0.5, 0.5, 0)
  close(o.d, 0.5, 1e-9, 'rim')
  normal(o, [0.6, 0.8, 0], 'rim')
  o = sdfAt(b, 0, 0.45, -0.45) // inside: radial 0.05, cap 0.05 → a tie: the cap
  close(o.d, -0.05, 1e-9, 'tie')
  normal(o, [0, 1, 0], 'tie')
  o = sdfAt(b, 0.45, 0, 0) // radial 0.05 < cap 0.5
  close(o.d, -0.05, 1e-9, 'radial exit')
  normal(o, [1, 0, 0], 'radial exit')
  o = sdfAt(b, 0.1, -0.46, 0) // cap 0.04 < radial 0.4
  close(o.d, -0.04, 1e-9, 'cap exit')
  normal(o, [0, -1, 0], 'cap exit')
  o = sdfAt(b, 0, 0.1, 0) // on the axis: the cap
  close(o.d, -0.4, 1e-9, 'axis')
  normal(o, [0, 1, 0], 'axis')
})

test('sliced halves: max(primitive, cut plane), pushed along the larger term; never the full parent shape', () => {
  const hemi = makeSandBody()
  hemi.shape = SandShape.Hemisphere
  hemi.a = 0.5 // keeps y ≥ 0
  let o = sdfAt(hemi, 0, -0.1, 0) // inside the parent sphere, on the removed side
  close(o.d, 0.1, 1e-9, 'hemisphere removed side')
  normal(o, [0, -1, 0], 'hemisphere removed side')
  o = sdfAt(hemi, 0, 0.3, 0)
  close(o.d, -0.2, 1e-9, 'hemisphere inside')
  normal(o, [0, 1, 0], 'hemisphere inside')
  o = sdfAt(hemi, 0.1, 0.02, 0) // inside, nearest the cut face
  close(o.d, -0.02, 1e-9, 'hemisphere near the cut')
  normal(o, [0, -1, 0], 'hemisphere near the cut')
  const half = makeSandBody()
  half.shape = SandShape.HalfCylinder
  half.a = 0.4
  half.b = 0.5 // keeps x ≥ 0
  o = sdfAt(half, -0.2, 0, 0)
  close(o.d, 0.2, 1e-9, 'half-cylinder removed side')
  normal(o, [-1, 0, 0], 'half-cylinder removed side')
  o = sdfAt(half, 0.39, 0, 0)
  close(o.d, -0.01, 1e-9, 'half-cylinder side')
  normal(o, [1, 0, 0], 'half-cylinder side')
  o = sdfAt(half, 0.6, 0, 0)
  close(o.d, 0.2, 1e-9, 'half-cylinder outside')
})

test('hull: face planes built once, distance is the max over planes along that face; past 32 planes the bounding box', () => {
  const cube = []
  for (const x of [-0.5, 0.5]) for (const y of [-0.3, 0.3]) for (const z of [-0.2, 0.2]) cube.push(x, y, z)
  // Every corner twice (as a mesh's vertex list repeats them): still six planes.
  const planes = hullPlanes([...cube, ...cube])
  assert.equal(planes.length / 4, 6)
  const b = makeSandBody()
  b.shape = SandShape.Hull
  b.planes = planes
  b.a = 0.5
  b.b = 0.3
  b.c = 0.2
  let o = sdfAt(b, 0.7, 0, 0)
  close(o.d, 0.2, 1e-6, 'outside +x')
  normal(o, [1, 0, 0], 'outside +x')
  o = sdfAt(b, 0, -0.25, 0.05)
  close(o.d, -0.05, 1e-6, 'inside, nearest the bottom face')
  normal(o, [0, -1, 0], 'inside')
  // More than MAX_HULL_PLANES planes: the bounding box is used instead.
  const many = new Float32Array((MAX_HULL_PLANES + 1) * 4)
  for (let k = 0; k < many.length; k += 4) many.set([0, 1, 0, 100], k)
  b.planes = many
  o = sdfAt(b, 0.7, 0.1, 0)
  const box = out()
  boxSdf(0.5, 0.3, 0.2, 0, 0.7, 0.1, 0, box)
  assert.deepEqual(o, box)
})

test('pool: never more than 2000 grains; refused spawns are counted; settled grains are never recycled', () => {
  const sim = new SandSim(ARENA)
  assert.equal(sim.cap, 2000)
  let made = 0
  for (let k = 0; k < 2100; k++) if (sim.spawn(((k % 40) - 19.5) * 0.15, 0.07 + Math.floor(k / 1600) * 0.13, ((Math.floor(k / 40) % 40) - 19.5) * 0.15) >= 0) made++
  assert.equal(made, 2000)
  assert.equal(sim.count, 2000)
  assert.equal(sim.stats.refused, 100)
  for (let s = 0; s < 120; s++) {
    sim.step(DT, 0, -9.81, 0)
    assert.ok(sim.count <= 2000)
  }
  assert.equal(sim.spawn(0, 1, 0), -1)
  assert.equal(sim.stats.peak, 2000)
  assert.equal(sim.stats.removed, 0)
  assert.equal(sim.count, 2000)
})

test('a grain that leaves the arena or goes non-finite is removed and its slot goes back to the pool', () => {
  const sim = new SandSim(ARENA)
  for (let k = 0; k < 50; k++) sim.spawn(-1 + (k % 10) * 0.13, 0.07 + Math.floor(k / 10) * 0.13, 0)
  const bad = [sim.spawn(0, 0.5, 0, NaN, 0, 0), sim.spawn(-0.9, 0.2, 0, 0, Infinity, 0)]
  assert.equal(sim.count, 52)
  for (let s = 0; s < 5; s++) sim.step(DT, 0, -9.81, 0)
  assert.equal(sim.count, 50)
  assert.equal(sim.stats.removed, 2)
  assert.equal(sim.stats.escaped, 2)
  for (const i of live(sim)) assert.ok([sim.px[i], sim.py[i], sim.pz[i], sim.vx[i], sim.vy[i], sim.vz[i]].every(Number.isFinite))
  // The freed slots are handed out again before any new one.
  const hw = sim.highWater
  const again = [sim.spawn(1, 1, 1), sim.spawn(1.2, 1, 1)]
  assert.deepEqual([...again].sort(), [...bad].sort())
  assert.equal(sim.highWater, hw)
  // Clear: every slot back, the whole pool spawns again.
  sim.clear()
  assert.equal(sim.count, 0)
  let made = 0
  for (let k = 0; k < 2000; k++) if (sim.spawn(((k % 40) - 19.5) * 0.15, 0.07 + Math.floor(k / 1600) * 0.13, ((Math.floor(k / 40) % 40) - 19.5) * 0.15) >= 0) made++
  assert.equal(made, 2000)
})

test('1000 grains poured at 200/s form a 30–40° pile and all sleep within 10 s', () => {
  for (const seed of [1, 2, 3]) {
    const sim = new SandSim(ARENA)
    const rnd = rng(seed)
    let poured = 0
    let acc = 0
    let sleptAt = null
    for (let step = 1; step <= 60 * 12 && sleptAt === null; step++) {
      if (poured < 1000) {
        // A spout 0.9 m above the pile's top, 0.15 m wide, pushing down at 1 m/s (as the Pour tool does).
        let top = 0
        for (const i of live(sim)) if (sim.state[i] === ASLEEP && Math.hypot(sim.px[i], sim.pz[i]) < 0.3) top = Math.max(top, sim.py[i])
        acc += 200 * DT
        for (let k = 0; acc >= 1 && poured < 1000; k++) {
          acc -= 1
          const a = rnd() * 2 * Math.PI
          const rr = Math.sqrt(rnd()) * 0.15
          sim.spawn(Math.cos(a) * rr, top + 0.9 + k * 0.05, Math.sin(a) * rr, 0, -1, 0)
          poured++
        }
      }
      sim.step(DT, 0, -9.81, 0)
      if (poured === 1000 && sim.awake === 0) sleptAt = step * DT
    }
    assert.ok(sleptAt !== null && sleptAt <= 10, `seed ${seed}: slept at ${sleptAt}`)
    const angle = pileAngle(sim)
    assert.ok(angle >= 30 && angle <= 40, `seed ${seed}: slope ${angle.toFixed(1)}°`)
    assert.equal(sim.count, 1000)
    // Asleep is a fixed point: more steps move nothing.
    const before = Float32Array.from(sim.py)
    for (let s = 0; s < 120; s++) sim.step(DT, 0, -9.81, 0)
    assert.equal(sim.awake, 0)
    assert.deepEqual(Float32Array.from(sim.py), before)
  }
})

test('after settling on every shape, no grain centre is inside it (distance ≥ r − 1 mm) and none is below the floor', () => {
  const ico = []
  const t = (1 + Math.sqrt(5)) / 2
  for (const [a, b, c] of [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]) {
    const l = Math.hypot(a, b, c)
    ico.push((a / l) * 0.3, (b / l) * 0.2, (c / l) * 0.25)
  }
  const cases = {
    box: (b) => Object.assign(b, { shape: SandShape.Box, a: 0.475, b: 0.475, c: 0.475, r: 0.06, py: 0.475 }),
    sphere: (b) => Object.assign(b, { shape: SandShape.Sphere, a: 0.5, py: 0.5 }),
    'upright cylinder': (b) => Object.assign(b, { shape: SandShape.Cylinder, a: 0.4, b: 0.5, py: 0.5 }),
    'sideways cylinder': (b) => {
      Object.assign(b, { shape: SandShape.Cylinder, a: 0.4, b: 0.5, py: 0.4 })
      ;[b.qx, b.qy, b.qz, b.qw] = quat(0, 0, 1, Math.PI / 2)
    },
    hemisphere: (b) => Object.assign(b, { shape: SandShape.Hemisphere, a: 0.5, py: 0 }),
    'tilted hemisphere': (b) => {
      Object.assign(b, { shape: SandShape.Hemisphere, a: 0.5, py: 0.3 })
      ;[b.qx, b.qy, b.qz, b.qw] = quat(1, 0, 0, 2.2)
    },
    'half-cylinder': (b) => {
      Object.assign(b, { shape: SandShape.HalfCylinder, a: 0.4, b: 0.5, py: 0 })
      ;[b.qx, b.qy, b.qz, b.qw] = quat(0, 0, 1, Math.PI / 2)
    },
    'hull (shard)': (b) => Object.assign(b, { shape: SandShape.Hull, planes: hullPlanes(ico), a: 0.3, b: 0.2, c: 0.25, py: 0.2 }),
  }
  const o = out()
  for (const [name, make] of Object.entries(cases)) {
    const sim = new SandSim(ARENA)
    const b = makeSandBody()
    make(b)
    setAabb(b, 0.9)
    sim.bodies = [b]
    sim.nBodies = 1
    const rnd = rng(7)
    for (let s = 0; s < 60 * 8; s++) {
      if (s < 120) for (let k = 0; k < 3; k++) sim.spawn((rnd() - 0.5) * 0.8, 1.8 + k * 0.13, (rnd() - 0.5) * 0.8, 0, -1, 0)
      sim.step(DT, 0, -9.81, 0)
    }
    assert.equal(sim.awake, 0, `${name}: settled`)
    let minD = Infinity
    let touching = 0
    for (const i of live(sim)) {
      assert.ok([sim.px[i], sim.py[i], sim.pz[i]].every(Number.isFinite), `${name}: finite`)
      assert.ok(sim.py[i] >= SAND.radius - 0.001, `${name}: grain below the floor at y = ${sim.py[i]}`)
      const [x, y, z] = toLocal(b, sim.px[i], sim.py[i], sim.pz[i])
      sdf(b, x, y, z, o)
      minD = Math.min(minD, o.d)
      if (o.d < SAND.radius + 0.01) touching++
    }
    assert.ok(minD >= SAND.radius - 0.001, `${name}: min distance ${minD}`)
    assert.ok(touching >= 20, `${name}: only ${touching} grains rest on it`)
  }
})

test('grains follow any gravity: Earth, Moon, Mars, Zero-G and inverted', () => {
  for (const g of [-9.81, -1.62, -3.71, 0, 9.81]) {
    const sim = new SandSim(ARENA)
    const i = sim.spawn(0, 4, 0, 0.3, 0, 0)
    const n = 24 // 0.4 s: below the terminal speed under Earth gravity
    for (let s = 0; s < n; s++) sim.step(DT, 0, g, 0)
    // Semi-implicit Euler: Δy = g·dt²·n(n+1)/2.
    close(sim.py[i] - 4, g * DT * DT * ((n * (n + 1)) / 2), 1e-3, `g = ${g}: fall`)
    close(sim.px[i], 0.3 * n * DT, 1e-4, `g = ${g}: drift`)
    if (g === 0) assert.equal(sim.state[i], AWAKE)
    for (let s = 0; s < 300; s++) sim.step(DT, 0, g, 0)
    if (g < 0) close(sim.py[i], SAND.radius, 1e-3, `g = ${g}: rests on the floor`)
    if (g > 0) close(sim.py[i], ARENA.height - SAND.radius, 1e-3, `g = ${g}: rests on the ceiling`)
    if (g !== 0) assert.equal(sim.state[i], ASLEEP, `g = ${g}: asleep`)
  }
})

test('wakes: a box wakes only the grains inside it; wakeAll wakes every grain', () => {
  const sim = new SandSim(ARENA)
  for (let k = 0; k < 100; k++) sim.spawn(-2 + (k % 10) * 0.125, 0.06, -2 + Math.floor(k / 10) * 0.125)
  for (let k = 0; k < 100; k++) sim.spawn(1.5 + (k % 10) * 0.125, 0.06, 1.5 + Math.floor(k / 10) * 0.125)
  for (let s = 0; s < 120 && sim.awake; s++) sim.step(DT, 0, -9.81, 0)
  assert.equal(sim.awake, 0)
  sim.wakeBox(-2.2, 0, -2.2, -1.6, 0.5, -1.6)
  sim.step(DT, 0, -9.81, 0)
  const awake = live(sim).filter((i) => sim.state[i] === AWAKE)
  assert.ok(awake.length > 0 && awake.length < 100, `${awake.length} awake`)
  assert.ok(awake.every((i) => sim.px[i] < 0 && sim.pz[i] < 0), 'only the first patch woke')
  for (let s = 0; s < 120 && sim.awake; s++) sim.step(DT, 0, -9.81, 0)
  assert.equal(sim.awake, 0)
  sim.wakeAll()
  sim.step(DT, 0, -9.81, 0)
  assert.equal(sim.stats.wakes.global > 0, true)
  assert.ok(sim.awake >= 190, `${sim.awake} awake after wakeAll`)
})
