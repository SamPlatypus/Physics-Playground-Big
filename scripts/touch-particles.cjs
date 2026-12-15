// Pass 4B-2 browser tests: two-way particle ↔ body coupling (and, with it, water).
// Called from touch-test.cjs after the sand tests; runs in a page of its own so its
// timings and error log are its own.

const BENIGN = /GPU stall|swiftshader|Automatic fallback|WebGL.*performance/i

module.exports = async function particleTests({ browser, devices, URL, check, sleep }) {
  const context = await browser.newContext({ ...devices['Pixel 7'] })
  await context.addInitScript(() => {
    try {
      localStorage.clear()
    } catch {}
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`)
  })
  await page.goto(URL)
  await page.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
  await sleep(800)
  const ev = (fn, arg) => page.evaluate(fn, arg)

  // Helpers in the page. `reset` is a clean sandbox: no bodies, no particles, Earth
  // gravity, coupling on.
  await ev(() => {
    const e = window.__playground
    e.setTheme('industrial')
    e.resetCamera()
    window.__pt = {
      reset: () => {
        e.setFrozen(false)
        e.setGravity(-9.81)
        e.setDestructible(true)
        e.debugBlockRecycling(false)
        e.debugSandCouple({ on: true })
        e.clearAll()
        e.debugAdvance(0.3)
        e.debugSandReset()
      },
      // Step until every particle sleeps (at most `max` s); the time it took.
      settle: (max = 15) => {
        let t = 0
        while (e.debugSandStats().awake > 0 && t < max) {
          e.debugAdvance(1 / 60)
          t += 1 / 60
        }
        return +t.toFixed(3)
      },
      body: (id) => e.debugSnapshot().bodies.find((b) => b.id === id),
      // Every body asleep (and at rest) after up to `max` s of stepping; the time it took.
      bodiesSleep: (ids, max = 10) => {
        let t = 0
        const asleep = () => e.debugSnapshot().bodies.filter((b) => ids.includes(b.id)).every((b) => b.sleeping)
        while (!asleep() && t < max) {
          e.debugAdvance(1 / 60)
          t += 1 / 60
        }
        return asleep() ? +t.toFixed(3) : null
      },
    }
  })

  // ---- couple 1. Sand poured onto one end of a plank on a pivot tips it down ----
  const plank = await ev(() => {
    const e = window.__playground
    const run = (couple) => {
      window.__pt.reset()
      e.debugSandCouple({ on: couple })
      // A 3 m × 0.1 m × 0.6 m board on a hinge through its middle (axis z), 1.1 m up.
      const id = e.debugSpawnForm('box', [1.5, 0.05, 0.3], [0, 1.1, 0])
      const hinged = e.debugPivot(id, [0, 1.1, 0], [0, 0, 1])
      e.debugAdvance(0.5)
      const before = window.__pt.body(id)
      const mass = before.mass
      e.setMode('pour')
      e.debugPour({ start: [1.15, 0] })
      let minTip = 0
      const tip = () => {
        // The +x end's height relative to the hinge (from the board's rotation).
        const [qx, qy, qz, qw] = window.__pt.body(id).rot
        // Local +x axis in world: its y component.
        return 1.5 * 2 * (qx * qy + qw * qz)
      }
      for (let k = 0; k < 30; k++) {
        e.debugAdvance(0.1)
        minTip = Math.min(minTip, tip())
      }
      e.debugPour({ stop: true })
      e.debugAdvance(1)
      const after = window.__pt.body(id)
      const couple1 = e.debugSandCouple()
      e.debugSandCouple({ on: true })
      return { hinged, mass, tipEnd: +tip().toFixed(3), minTip: +minTip.toFixed(3), centre: after.pos.map((v) => +v.toFixed(3)), grains: e.debugSandStats().count, applied: couple1.applied }
    }
    return { on: run(true), off: run(false) }
  })
  check(
    'couple 1: sand poured onto one end of a plank on a pivot tips that end down (and with coupling switched off the plank stays level)',
    plank.on.hinged && plank.on.tipEnd < -0.4 && plank.on.applied > 0 && Math.abs(plank.off.tipEnd) < 0.05 && plank.off.applied === 0 && Math.abs(plank.on.centre[1] - 1.1) < 0.05,
    `coupled: +x end ${plank.on.tipEnd} m from level (lowest ${plank.on.minTip}), ${plank.on.grains} grains, board ${plank.on.mass.toFixed(3)} kg, ${plank.on.applied} impulses; uncoupled: ${plank.off.tipEnd} m`,
  )

  // ---- couple 2. Impulse cap: a 2000-grain pour onto a light sphere ----
  const cap = await ev(() => {
    const e = window.__playground
    window.__pt.reset()
    // A light ball: radius 0.3 m (≈ 0.09 kg).
    const id = e.debugSpawnForm('sphere', [0.3, 0.3, 0.3], [0, 0.3, 0])
    e.debugAdvance(0.5)
    e.debugSandReset()
    const b0 = window.__pt.body(id)
    e.setMode('pour')
    e.debugPour({ start: [b0.pos[0], b0.pos[2]] })
    let maxUp = -Infinity
    let maxY = b0.pos[1]
    let prevY = b0.pos[1]
    let t = 0
    // Follow the ball with the spout until the pool is full (2000 grains).
    while (e.debugSandStats().spawned < 2000 && t < 14) {
      e.debugAdvance(1 / 60)
      t += 1 / 60
      const b = window.__pt.body(id)
      const vy = (b.pos[1] - prevY) * 60
      prevY = b.pos[1]
      maxUp = Math.max(maxUp, vy)
      maxY = Math.max(maxY, b.pos[1])
      e.debugPour({ move: [b.pos[0], b.pos[2]] })
    }
    e.debugPour({ stop: true })
    const c = e.debugSandCouple()
    return { mass: b0.mass, spawned: e.debugSandStats().spawned, t: +t.toFixed(2), maxUp: +maxUp.toFixed(3), rise: +(maxY - b0.pos[1]).toFixed(3), ...c }
  })
  check(
    'couple 2: impulse cap: a 2000-grain pour onto a light sphere never gives it more than 0.5 × m × 9.81 × dt × 4 in a step, and the sphere never launches upward',
    cap.spawned >= 2000 && cap.applied > 0 && cap.capped > 0 && cap.maxApplied <= 1 + 1e-9 && cap.maxRaw > 1 && cap.maxUp < 0.5,
    `${cap.spawned} grains in ${cap.t} s onto a ${cap.mass.toFixed(3)} kg ball: ${cap.applied} impulses, ${cap.capped} capped (largest raw ${cap.maxRaw.toFixed(2)} × cap, applied ≤ ${cap.maxApplied.toFixed(3)} × cap); fastest rise ${cap.maxUp} m/s, highest ${cap.rise} m above start`,
  )

  // ---- couple 3. A settled stack under a light trickle sleeps again ----
  const trickle = await ev(() => {
    const e = window.__playground
    window.__pt.reset()
    const ids = [e.debugSpawnAt('cube', 0, 0.475, 0), e.debugSpawnAt('cube', 0, 1.43, 0), e.debugSpawnAt('cube', 0, 2.385, 0)]
    const slept0 = window.__pt.bodiesSleep(ids, 10)
    e.debugSandReset()
    e.setMode('pour')
    // A light trickle: 30 grains a second onto the top cube.
    e.debugPour({ start: [0.1, 0.05], rate: 30 })
    const asleep = () => e.debugSnapshot().bodies.filter((b) => ids.includes(b.id)).every((b) => b.sleeping)
    let t = 0
    let woke = null
    let sleptAgain = null
    let wakes = 0
    let was = true
    while (t < 8) {
      e.debugAdvance(1 / 60)
      t += 1 / 60
      const a = asleep()
      if (was && !a) {
        wakes++
        if (woke === null) woke = t
      }
      if (!was && a && sleptAgain === null) sleptAgain = t
      was = a
    }
    e.debugPour({ stop: true })
    const c = e.debugSandCouple()
    const top = window.__pt.body(ids[2])
    return { slept0, woke: woke && +woke.toFixed(2), sleptAgain: sleptAgain && +sleptAgain.toFixed(2), asleepAtEnd: was, wakes, grains: e.debugSandStats().count, onTop: top.pos.map((v) => +v.toFixed(3)), woken: c.woke, dropped: c.dropped }
  })
  check(
    'couple 3: a settled stack under a light trickle (30 grains/s) sleeps again within 5 s of sim time, and is not kept awake',
    trickle.slept0 !== null && (trickle.woke === null || (trickle.sleptAgain !== null && trickle.sleptAgain <= 5)) && trickle.grains >= 200,
    `stack asleep after ${trickle.slept0} s; trickle of ${trickle.grains} grains: first woke at ${trickle.woke ?? 'never'} s, asleep again at ${trickle.sleptAgain ?? '—'} s, ${trickle.wakes} wake(s) in 8 s, asleep at the end: ${trickle.asleepAtEnd}; strikes that woke a body ${trickle.woken}, pushes dropped on a sleeping body ${trickle.dropped}`,
  )

  // ---- couple 4. Freeze: no body moves because of particles while frozen ----
  // The frozen spell runs on the real frame loop (debugAdvance would step the bodies).
  const freeze0 = await ev(() => {
    const e = window.__playground
    window.__pt.reset()
    const id = e.debugSpawnForm('box', [1.5, 0.05, 0.3], [0, 1.1, 0])
    e.debugPivot(id, [0, 1.1, 0], [0, 0, 1])
    const ball = e.debugSpawnForm('sphere', [0.3, 0.3, 0.3], [-2, 0.3, 0])
    e.debugAdvance(0.5)
    e.setMode('pour')
    e.debugPour({ start: [1.15, 0] })
    e.debugAdvance(0.6)
    e.debugPour({ move: [-2, 0] })
    e.debugAdvance(0.4)
    e.debugPour({ stop: true })
    window.__pt.frz = { id, ball }
    const awake = e.debugSandStats().awake
    e.setFrozen(true)
    const c0 = e.debugSandCouple()
    const g0 = JSON.stringify(e.debugSandGrains())
    window.__pt.frz.g0 = g0
    return { awake, applied: c0.applied, pose: JSON.stringify([window.__pt.body(id).pos, window.__pt.body(id).rot, window.__pt.body(ball).pos, window.__pt.body(ball).rot]) }
  })
  await sleep(1500)
  const freeze = await ev((f0) => {
    const e = window.__playground
    const { id, ball, g0 } = window.__pt.frz
    const pose = JSON.stringify([window.__pt.body(id).pos, window.__pt.body(id).rot, window.__pt.body(ball).pos, window.__pt.body(ball).rot])
    const c1 = e.debugSandCouple()
    const grainsStill = JSON.stringify(e.debugSandGrains()) === g0
    const frozen = e.debugSnapshot().frozen
    e.setFrozen(false)
    e.debugAdvance(0.5)
    const c2 = e.debugSandCouple()
    return { frozen, awake: f0.awake, still: pose === f0.pose, grainsStill, appliedFrozen: c1.applied - f0.applied, appliedAfter: c2.applied - c1.applied }
  }, freeze0)
  check(
    'couple 4: Freeze: particles move no body while frozen (no impulse applied, bodies and grains hold still), and coupling resumes on release',
    freeze.frozen && freeze.awake > 0 && freeze.still && freeze.grainsStill && freeze.appliedFrozen === 0 && freeze.appliedAfter > 0,
    JSON.stringify(freeze),
  )

  // ---- couple 5. Who is coupled: shards and sliced halves are, a dragged body is not ----
  const who = await ev(() => {
    const e = window.__playground
    window.__pt.reset()
    const shard = e.debugSpawnForm('shard', [0.45, 0.35, 0.4], [-2, 0.4, 0], [0.3, 0.5, 0.2])
    const cube = e.debugSpawnAt('cube', 0, 0.6, 0)
    const held = e.debugSpawnAt('cube', 2, 0.6, 0)
    e.debugAdvance(1)
    const halves = e.debugSlice(cube) ?? []
    e.debugAdvance(1)
    e.debugDrag(held, { start: true })
    e.debugAdvance(0.2)
    e.debugSandSpawn({ points: [[-2, 1.2, 0], [halves[0] ? window.__pt.body(halves[0]).pos[0] : 0, 1.5, 0], [2, 1.6, 0]] })
    e.debugAdvance(1 / 60)
    const list = e.debugSandImpulses().map((b) => b.id)
    e.debugDrag(held, { end: true })
    return { shard: list.includes(shard), halves: halves.length === 2 && halves.every((h) => list.includes(h)), held: list.includes(held) }
  })
  check('couple 5: debris shards and sliced halves take particle impulses; a dragged (kinematic) body does not', who.shard && who.halves && !who.held, JSON.stringify(who))

  // ---- couple 6. The sand-on-every-shape scene of sand 7, coupled ----
  const shapes = await ev(() => {
    const e = window.__playground
    window.__pt.reset()
    const P = Math.PI
    const ids = {}
    ids.cube = e.debugSpawnAt('cube', -2.5, 0.6, -2.5)
    ids.sphere = e.debugSpawnAt('sphere', 0, 0.6, -2.5)
    ids.upright = e.debugSpawnAt('cylinder', 2.5, 0.8, -2.5)
    ids.sideways = e.debugSpawnForm('cylinder', [0.4, 0.6, 0.4], [-2.5, 0.41, 0], [0, 0, P / 2])
    ids.shard = e.debugSpawnForm('shard', [0.45, 0.35, 0.4], [2.5, 0.4, 0], [0.3, 0.5, 0.2])
    const cut = {
      cube: e.debugSpawnAt('cube', 0, 0.6, 0),
      sphere: e.debugSpawnAt('sphere', -2.5, 0.6, 2.5),
      cylLength: e.debugSpawnAt('cylinder', 0, 0.8, 2.5),
      cylAcross: e.debugSpawnForm('cylinder', [0.4, 0.8, 0.4], [2.5, 0.41, 2.5], [0, 0, P / 2]),
    }
    e.debugAdvance(2.5)
    for (const [k, id] of Object.entries(cut)) {
      const h = e.debugSlice(id) ?? []
      ids[k + 'HalfA'] = h[0]
      ids[k + 'HalfB'] = h[1]
    }
    e.debugAdvance(2.5)
    e.setMode('pour')
    let minDuring = Infinity
    for (const id of Object.values(ids)) {
      const b = window.__pt.body(id)
      if (!b) continue
      e.debugPour({ start: [b.pos[0], b.pos[2]] })
      for (let i = 0; i < 3; i++) {
        e.debugAdvance(0.2)
        for (const bb of e.debugSandCheck().bodies) minDuring = Math.min(minDuring, bb.minSd)
      }
      e.debugPour({ stop: true })
    }
    const settle = window.__pt.settle(20)
    const chk = e.debugSandCheck()
    const moved = Object.values(ids).filter((id) => window.__pt.body(id)).length
    return { settle, radius: chk.radius, count: chk.count, awake: chk.awake, belowFloor: chk.belowFloor, outside: chk.outside, nonFinite: chk.nonFinite, minDuring, minEnd: Math.min(...chk.bodies.map((b) => b.minSd)), bodies: chk.bodies.length, moved, couple: e.debugSandCouple() }
  })
  // Coupled, the sand pushes the bodies about: it can close the gap between two halves
  // on a grain (a gap narrower than a grain gives only sideways pushes, so the overlap
  // stays), and grains strike bodies that move. Hence r − 5 mm at rest and r − 2 cm
  // while pouring here (sand 7, uncoupled, keeps r − 1 mm and r − 1 cm).
  check(
    'couple 6: the sand-on-every-shape scene with coupling: all asleep within 20 s, no grain centre more than 5 mm inside a body at rest (2 cm while pouring), none below the floor or outside',
    shapes.bodies === 13 && shapes.awake === 0 && shapes.minEnd >= shapes.radius - 0.005 && shapes.belowFloor === 0 && shapes.outside === 0 && shapes.nonFinite === 0 && shapes.minDuring >= shapes.radius - 0.02 && shapes.couple.applied > 0,
    `${shapes.count} grains, asleep after ${shapes.settle} s; closest grain centre ${shapes.minEnd.toFixed(4)} m from a surface (r ${shapes.radius}); ${shapes.minDuring.toFixed(4)} m while pouring; ${shapes.couple.applied} impulses, ${shapes.couple.capped} capped`,
  )

  // ---- couple 9. No errors ----
  const fin = await ev(() => {
    const e = window.__playground
    e.debugSandCouple({ on: true })
    e.clearAll()
    return { count: e.debugSandStats().count }
  })
  const relevant = errors.filter((x) => !BENIGN.test(x))
  check('couple 9: no page errors or warnings in the coupling tests', relevant.length === 0 && fin.count === 0, relevant.slice(0, 4).join(' || '))
  await context.close()
}
