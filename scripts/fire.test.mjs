// Unit tests for the pure fire rules (src/engine/fire.ts) and the per-body cooling
// they rely on in the heat model. Run with `npm run test:unit`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FIRE, canIgnite, charAmount, fireGlow, fireTick, isIgnitionSource, stepExposure } from '../src/engine/fire.ts'
import { CONDUCTIVITY, HEAT, heatTick, pairConductivity } from '../src/engine/heat.ts'

const close = (actual, expected, eps = 1e-12, msg = '') =>
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`)

let nextId = 1
const body = (over = {}) => ({
  id: nextId++,
  element: 'wood',
  isDebris: false,
  isEmber: false,
  hasBurned: false,
  burning: false,
  crumbling: false,
  burnTicks: 0,
  exposureTicks: 0,
  exposureGap: 0,
  temp: 0,
  fireSource: false,
  touching: new Set(),
  ...over,
})
const link = (a, b) => {
  a.touching.add(b)
  b.touching.add(a)
}
/** Hooks that record every call; burn-outs char in place (the slot frees at once). */
const recorder = (log = { ignited: [], burnedOut: [] }) => ({
  log,
  ignite(b) {
    log.ignited.push(b.id)
    b.burning = true
    b.burnTicks = 0
    b.exposureTicks = 0
    b.exposureGap = 0
    b.temp = 1
  },
  burnOut(b) {
    log.burnedOut.push(b.id)
    b.burning = false
    b.hasBurned = true
  },
})
const touching = (b) => b.touching

test('constants match the spec', () => {
  assert.equal(FIRE.burnSeconds, 6)
  assert.equal(FIRE.burnTicks, Math.round(FIRE.burnSeconds / HEAT.dt))
  assert.equal(FIRE.exposureTicks * HEAT.dt, 1)
  assert.equal(FIRE.gapTicks, 3)
  assert.equal(FIRE.maxBurning, 24)
  assert.equal(FIRE.metalIgnite, 0.7)
  assert.equal(FIRE.emberIgnite, 0.4)
  assert.equal(FIRE.emberCooling, 0.3)
})

test('core rule: only intact, never-burned wood can ignite', () => {
  let allowed = 0
  for (const element of ['standard', 'wood', 'ice', 'metal']) {
    for (const isDebris of [false, true]) {
      for (const isEmber of [false, true]) {
        if (isEmber && !isDebris) continue // embers are always debris
        for (const hasBurned of [false, true]) {
          for (const burning of [false, true]) {
            const ok = canIgnite(body({ element, isDebris, isEmber, hasBurned, burning }))
            const expected = element === 'wood' && !isDebris && !hasBurned && !burning
            assert.equal(ok, expected, JSON.stringify({ element, isDebris, isEmber, hasBurned, burning }))
            if (ok) allowed++
          }
        }
      }
    }
  }
  assert.equal(allowed, 1)
})

test('ignition sources: burning, metal above 0.7, embers above 0.4', () => {
  assert.equal(isIgnitionSource(body({ burning: true, temp: 1 })), true)
  assert.equal(isIgnitionSource(body({ element: 'metal', temp: 0.7 })), false)
  assert.equal(isIgnitionSource(body({ element: 'metal', temp: 0.7000001 })), true)
  assert.equal(isIgnitionSource(body({ element: 'metal', temp: 0.9, isDebris: true })), true, 'hot metal is metal, shard or not')
  assert.equal(isIgnitionSource(body({ isDebris: true, isEmber: true, temp: 0.4 })), false)
  assert.equal(isIgnitionSource(body({ isDebris: true, isEmber: true, temp: 0.41 })), true)
  assert.equal(isIgnitionSource(body({ isDebris: true, temp: 1 })), false, 'a hot impact shard is not an ember')
  assert.equal(isIgnitionSource(body({ hasBurned: true, temp: 1 })), false, 'hot charred wood is not burning')
  assert.equal(isIgnitionSource(body({ temp: 1 })), false, 'hot wood is not burning')
  assert.equal(isIgnitionSource(body({ element: 'ice', temp: 1 })), false)
  assert.equal(isIgnitionSource(body({ element: 'standard', temp: 1 })), false)
})

test('exposure: 1 s to ignite, survives 2-tick gaps, resets on the 3rd', () => {
  const b = body()
  for (let i = 1; i < 10; i++) assert.equal(stepExposure(b, true), false, `tick ${i}`)
  assert.equal(stepExposure(b, true), true, 'tick 10 = 1 s')

  const g2 = body()
  for (let i = 0; i < 5; i++) stepExposure(g2, true)
  stepExposure(g2, false)
  stepExposure(g2, false)
  assert.equal(g2.exposureTicks, 5, 'two missing ticks keep the timer')
  for (let i = 0; i < 4; i++) assert.equal(stepExposure(g2, true), false)
  assert.equal(stepExposure(g2, true), true, 'ten exposed ticks in all')

  const g3 = body()
  for (let i = 0; i < 5; i++) stepExposure(g3, true)
  for (let i = 0; i < 3; i++) stepExposure(g3, false)
  assert.equal(g3.exposureTicks, 0, 'the third missing tick resets it')
  for (let i = 0; i < 9; i++) assert.equal(stepExposure(g3, true), false)
  assert.equal(stepExposure(g3, true), true, 'a full second again')
})

test('spread follows contacts: one hop per second, a burn lasts 6 s', () => {
  const chain = Array.from({ length: 4 }, () => body())
  for (let i = 0; i + 1 < chain.length; i++) link(chain[i], chain[i + 1])
  const loner = body() // touches nothing: never catches
  const all = [...chain, loner]
  const hooks = recorder()
  const when = new Map()
  hooks.ignite(chain[0])
  when.set(chain[0].id, 0)
  const burntAt = new Map()
  for (let tick = 1; tick <= 300; tick++) {
    const before = new Set(hooks.log.burnedOut)
    const r = fireTick(all, touching, {
      ignite: (b) => {
        hooks.ignite(b)
        when.set(b.id, tick)
      },
      burnOut: (b) => {
        hooks.burnOut(b)
        if (!before.has(b.id)) burntAt.set(b.id, tick)
      },
    })
    if (r.burning === 0 && tick > 10) break
  }
  assert.deepEqual(chain.map((b) => when.get(b.id)), [0, 10, 20, 30])
  assert.deepEqual(chain.map((b) => burntAt.get(b.id)), [60, 70, 80, 90])
  assert.equal(when.has(loner.id), false)
  assert.ok(chain.every((b) => b.hasBurned && !b.burning))
})

test('cap: never more than 24 burning; deferred ignitions fire when a slot frees; each body burns once', () => {
  // A clique of 40 wood bodies: everything touches everything.
  const clique = Array.from({ length: 40 }, () => body())
  for (let i = 0; i < clique.length; i++) for (let j = i + 1; j < clique.length; j++) link(clique[i], clique[j])
  const hooks = recorder()
  hooks.ignite(clique[0])
  let maxBurning = 1
  let maxDeferred = 0
  let fireOutAt = null
  const timeline = []
  for (let tick = 1; tick <= 600; tick++) {
    const r = fireTick(clique, touching, hooks)
    maxBurning = Math.max(maxBurning, r.burning)
    maxDeferred = Math.max(maxDeferred, r.deferred)
    if (r.ignited) timeline.push([tick, r.ignited])
    if (r.burning === 0) {
      fireOutAt = tick
      break
    }
  }
  assert.equal(maxBurning, 24)
  assert.equal(maxDeferred, 16)
  // 23 catch at 1 s; the first burn-out (6 s) frees one slot that same tick; the
  // next 23 burn-outs (7 s) free room for the remaining 15.
  assert.deepEqual(timeline, [[10, 23], [60, 1], [70, 15]])
  const counts = new Map()
  for (const id of hooks.log.ignited) counts.set(id, (counts.get(id) ?? 0) + 1)
  assert.equal(counts.size, 40)
  assert.ok([...counts.values()].every((n) => n === 1), 'nobody burns twice')
  assert.equal(fireOutAt, 130)
})

test('a deferred ignition is dropped once its exposure timer resets', () => {
  // A star: one burning hub, 30 leaves that only touch the hub.
  const hub = body()
  const leaves = Array.from({ length: 30 }, () => body())
  for (const l of leaves) link(hub, l)
  const all = [hub, ...leaves]
  const hooks = recorder()
  hooks.ignite(hub)
  const timeline = []
  let maxBurning = 1
  let prevDeferred = 0
  let lastDeferredTick = null
  for (let tick = 1; tick <= 400; tick++) {
    const r = fireTick(all, touching, hooks)
    maxBurning = Math.max(maxBurning, r.burning)
    if (r.ignited || r.deferred !== prevDeferred) timeline.push([tick, r.ignited, r.deferred])
    if (r.deferred) lastDeferredTick = tick
    prevDeferred = r.deferred
    if (r.burning === 0) break
  }
  // 23 leaves catch at 1 s and 7 wait, retried every tick while the hub burns. The hub
  // burns out at 6 s: one waiting leaf takes its slot; the other six keep retrying for
  // two more ticks, then their timers reset (the hub is no longer a source) and they
  // never catch.
  assert.deepEqual(timeline, [[10, 23, 7], [60, 1, 6], [63, 0, 0]])
  assert.equal(lastDeferredTick, 62)
  assert.equal(maxBurning, 24)
  assert.equal(leaves.filter((l) => l.hasBurned).length, 24)
  assert.equal(leaves.filter((l) => !l.hasBurned && l.exposureTicks === 0).length, 6)
})

test('debris never ignites, whatever it touches', () => {
  const fire = body({ burning: true, temp: 1 })
  const metal = body({ element: 'metal', temp: 1 })
  const ember = body({ isDebris: true, isEmber: true, temp: 1 })
  const shard = body({ isDebris: true, temp: 1 })
  const ember2 = body({ isDebris: true, isEmber: true, temp: 1 })
  const all = [fire, metal, ember, shard, ember2]
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) link(all[i], all[j])
  const hooks = recorder()
  for (let tick = 0; tick < 200; tick++) fireTick(all, touching, hooks)
  assert.deepEqual(hooks.log.ignited, [])
  assert.ok(!ember.burning && !shard.burning && !ember2.burning)
  assert.equal(ember.exposureTicks + shard.exposureTicks + ember2.exposureTicks, 0)
})

test('crumbling bodies keep their slot until they break up', () => {
  const a = body()
  const b = body()
  link(a, b)
  const log = { ignited: [], burnedOut: [] }
  const hooks = recorder(log)
  hooks.burnOut = (x) => {
    log.burnedOut.push(x.id)
    x.hasBurned = true
    x.crumbling = true // still burning until the engine breaks it into embers
  }
  hooks.ignite(a)
  for (let tick = 1; tick <= 60; tick++) fireTick([a, b], touching, hooks, 1)
  // b reached 1 s at tick 10 but the cap (1) holds while a burns, and while it crumbles.
  assert.deepEqual(log.burnedOut, [a.id])
  assert.equal(a.burning, true)
  assert.equal(b.burning, false)
  assert.equal(fireTick([a, b], touching, hooks, 1).deferred, 1)
  // The engine shatters it: gone from the live list, and its slot frees.
  a.touching.delete(b)
  b.touching.delete(a)
  a.burning = false
  const r = fireTick([b], touching, hooks, 1)
  // b lost its only source, but its timer survives two missing ticks: it catches now.
  assert.equal(r.ignited, 1)
  assert.equal(b.burning, true)
  assert.equal(a.burnTicks, FIRE.burnTicks, 'the burn timer stops while crumbling')
})

test('looks: glow and char', () => {
  assert.equal(fireGlow(body()), 0)
  assert.equal(fireGlow(body({ burning: true })), 1)
  close(fireGlow(body({ isDebris: true, isEmber: true, temp: 0.63 })), FIRE.emberGlow * 0.63)
  close(fireGlow(body({ isDebris: true, isEmber: true, temp: 1 })), FIRE.emberGlow)
  assert.ok(FIRE.emberGlow < 1, 'an ember glows dimmer than a flame')
  assert.equal(fireGlow(body({ isDebris: true, temp: 0.63 })), 0)
  assert.equal(charAmount(body()), 0)
  close(charAmount(body({ burning: true, burnTicks: 0 })), FIRE.burnCharStart)
  close(charAmount(body({ burning: true, burnTicks: 30 })), (FIRE.burnCharStart + FIRE.burnChar) / 2)
  close(charAmount(body({ burning: true, burnTicks: 60 })), FIRE.burnChar)
  assert.ok(FIRE.burnChar < 1)
  assert.equal(charAmount(body({ hasBurned: true })), 1)
  assert.equal(charAmount(body({ isDebris: true, isEmber: true, temp: 0.2 })), 1)
})

test('heat: per-body cooling (embers at 0.3/s, the rest at 0.05/s)', () => {
  const rates = [FIRE.emberCooling, HEAT.cooling]
  let t = [1, 1]
  for (let i = 0; i < 10; i++) t = heatTick(t, [0.6, 0.6], [], null, HEAT.dt, undefined, rates)
  close(t[0], Math.exp(-0.3), 1e-12, 'ember after 1 s')
  close(t[1], Math.exp(-0.05), 1e-12, 'wood after 1 s')
  // Omitting the rates is the old behaviour exactly.
  const a = heatTick([0.8, 0.2], [3, 0.6], [0, 1])
  const b = heatTick([0.8, 0.2], [3, 0.6], [0, 1], null, HEAT.dt, undefined, [HEAT.cooling, HEAT.cooling])
  assert.deepEqual([...a], [...b])
  // A mixed pair: exchange first, then each cools at its own rate.
  const k = pairConductivity(CONDUCTIVITY.wood, CONDUCTIVITY.wood)
  const d = k * (0 - 1) * HEAT.dt
  const m = heatTick([1, 0], [0.6, 0.6], [0, 1], null, HEAT.dt, undefined, rates)
  close(m[0], (1 + d) * Math.exp(-0.3 * 0.1))
  close(m[1], -d * Math.exp(-0.05 * 0.1))
})

test('an ember on cold wood: ignites it after 1 s, still above 0.4', () => {
  // Heat and fire together, as the engine runs them: conduction, then the fire tick.
  const ember = body({ isDebris: true, isEmber: true, temp: 1 })
  const wood = body()
  link(ember, wood)
  const hooks = recorder()
  let at = null
  let emberAt = null
  for (let tick = 1; tick <= 40 && at === null; tick++) {
    const t = heatTick([ember.temp, wood.temp], [0.6, 0.6], wood.burning ? [] : [0, 1], [NaN, wood.burning ? 1 : NaN], HEAT.dt, undefined, [FIRE.emberCooling, HEAT.cooling])
    ember.temp = t[0]
    wood.temp = t[1]
    fireTick([ember, wood], touching, {
      ...hooks,
      ignite: (b) => {
        hooks.ignite(b)
        at = tick
        emberAt = ember.temp
      },
    })
  }
  assert.equal(at, 10)
  assert.ok(emberAt > 0.4 && emberAt < 0.55, `ember T at ignition ${emberAt}`)
})
