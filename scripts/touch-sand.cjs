// Pass 4B-1 browser tests: sand (the Pour tool, the particle pool, piles, bodies,
// sleep and wake, and the sandbox tools around it). Called from touch-test.cjs; runs
// in a page of its own so the sand's timings and error log are its own.
const path = require('path')

const BENIGN = /GPU stall|swiftshader|Automatic fallback|WebGL.*performance/i

/** Pile slope (degrees) around (cx, cz): the mean surface profile's flank (20–80% of its peak). */
function pileAngle(grains, cx, cz) {
  const NS = 12
  const NB = 40
  const surf = Array.from({ length: NS }, () => new Array(NB).fill(-1))
  for (const [x, y, z] of grains) {
    const dx = x - cx
    const dz = z - cz
    const b = Math.floor(Math.hypot(dx, dz) / 0.1)
    const s = Math.floor(((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI)) * NS) % NS
    if (b < NB) surf[s][b] = Math.max(surf[s][b], y)
  }
  const mean = []
  for (let b = 0; b < 25; b++) mean.push(surf.reduce((t, row) => t + Math.max(0, row[b]), 0) / NS)
  let pk = 0
  for (let b = 0; b < 25; b++) if (mean[b] > mean[pk]) pk = b
  const top = mean[pk]
  const p = []
  for (let b = pk; b < 25; b++) if (mean[b] > 0.2 * top && mean[b] < 0.8 * top) p.push([b * 0.1 + 0.05, mean[b]])
  if (p.length < 3) return { angle: NaN, height: top }
  const mx = p.reduce((a, q) => a + q[0], 0) / p.length
  const my = p.reduce((a, q) => a + q[1], 0) / p.length
  const sl = p.reduce((a, q) => a + (q[0] - mx) * (q[1] - my), 0) / p.reduce((a, q) => a + (q[0] - mx) ** 2, 0)
  return { angle: (Math.atan(-sl) * 180) / Math.PI, height: top }
}

module.exports = async function sandTests({ browser, devices, URL, OUT, check, sleep }) {
  const context = await browser.newContext({ ...devices['Pixel 7'] })
  await context.addInitScript(() => {
    window.__vib = []
    navigator.vibrate = (p) => {
      window.__vib.push({ p, t: performance.now() })
      return true
    }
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
  const cdp = await context.newCDPSession(page)
  const touch = (type, x, y) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] })
  const openTools = async () => {
    const sel = 'button[aria-label="Tools drawer"]'
    if ((await page.getAttribute(sel, 'aria-expanded')) !== 'true') await page.tap(sel)
    await sleep(350)
  }
  const closeDrawer = async () => {
    if (await page.locator('#settings-drawer[aria-hidden="false"]').count()) {
      await page.tap('button[aria-label="Close drawer"]')
      await sleep(300)
    }
  }
  const toggles = () =>
    ev(() => {
      const attr = (sel) => document.querySelector(sel)?.getAttribute('aria-checked') ?? null
      return { pour: attr('[data-testid="pour-toggle"]'), torch: attr('[data-testid="torch-toggle"]') }
    })
  const ui = () =>
    ev(() => ({
      mode: window.__playground.debugSnapshot().mode,
      drawer: document.querySelector('#settings-drawer')?.getAttribute('aria-hidden') ?? null,
      pourMark: !!document.querySelector('button[aria-label="Tools drawer"][data-pour]'),
      torchMark: !!document.querySelector('button[aria-label="Tools drawer"][data-torch]'),
      toast: document.querySelector('[role="status"]')?.innerText ?? null,
    }))

  // Helpers in the page. `reset` is a clean sandbox: no bodies, no sand, Earth gravity.
  await ev(() => {
    const e = window.__playground
    e.setTheme('industrial')
    e.resetCamera()
    window.__sd = {
      reset: () => {
        e.setFrozen(false)
        e.setGravity(-9.81)
        e.setDestructible(true)
        e.debugBlockRecycling(false)
        e.clearAll()
        e.debugAdvance(0.3)
        e.debugSandReset()
      },
      // Step until every grain sleeps (at most `max` s); the time it took.
      settle: (max = 15) => {
        let t = 0
        while (e.debugSandStats().awake > 0 && t < max) {
          e.debugAdvance(1 / 60)
          t += 1 / 60
        }
        return +t.toFixed(3)
      },
      // Pour at (x, z) for `s` seconds of sim time.
      pour: (x, z, s) => {
        e.setMode('pour')
        e.debugPour({ start: [x, z] })
        e.debugAdvance(s)
        e.debugPour({ stop: true })
      },
      body: (id) => e.debugSnapshot().bodies.find((b) => b.id === id),
      // Disturbance clock: steps until the sand sleeps again, counted from the last
      // step on which a body woke grains or a body went away (debris, shards).
      quietAfter: (max = 20, minRun = 0) => {
        let t = 0
        let last = 0
        let w0 = e.debugSandStats().wakes
        let sleptAt = null
        while (t < max) {
          e.debugAdvance(1 / 60)
          t += 1 / 60
          const s = e.debugSandStats()
          if (s.wakes.body !== w0.body || s.wakes.removal !== w0.removal) {
            last = t
            sleptAt = null
          }
          w0 = s.wakes
          if (s.awake === 0 && sleptAt === null) sleptAt = t
          if (sleptAt !== null && t >= minRun && t - last > 3.2) break
        }
        return { lastDisturbance: +last.toFixed(3), sleptAt: sleptAt === null ? null : +sleptAt.toFixed(3), settle: sleptAt === null ? null : +(sleptAt - last).toFixed(3), awake: e.debugSandStats().awake }
      },
    }
  })

  // ---- 1. The Pour tool in the Tools drawer: switch and material picker ----
  await openTools()
  const ui0 = await ev(() => {
    const t = document.querySelector('[data-testid="pour-toggle"]')
    const m = (id) => {
      const el = document.querySelector(`[data-testid="pour-material-${id}"]`)
      return el && { role: el.getAttribute('role'), checked: el.getAttribute('aria-checked'), disabled: el.disabled, label: el.getAttribute('aria-label') }
    }
    return {
      toggle: t && { role: t.getAttribute('role'), checked: t.getAttribute('aria-checked'), disabled: t.disabled },
      group: !!document.querySelector('[role="radiogroup"][aria-label="Pour material"]'),
      sand: m('sand'),
      water: m('water'),
      acid: m('acid'),
    }
  })
  check(
    'sand 1: the Tools drawer has a Pour switch and a material picker: Sand chosen, Water and Acid shown but disabled',
    ui0.toggle?.role === 'switch' && ui0.toggle.checked === 'false' && !ui0.toggle.disabled && ui0.group &&
      ui0.sand?.checked === 'true' && !ui0.sand.disabled && ui0.water?.disabled && ui0.acid?.disabled && ui0.water.checked === 'false' && ui0.acid.checked === 'false',
    JSON.stringify(ui0),
  )
  await page.tap('[data-testid="pour-toggle"]')
  await sleep(400)
  const ui1 = await ui()
  check(
    'sand 1: the Pour switch arms the tool (drawer closes, Pour mark on the Tools button, engine in pour mode)',
    ui1.mode === 'pour' && ui1.drawer === 'true' && ui1.pourMark && !ui1.torchMark && /Pour/.test(ui1.toast || ''),
    JSON.stringify(ui1),
  )

  // ---- 2. A real finger held on the arena pours; orbit is off while it pours ----
  const hold = await (async () => {
    const before = await ev(() => {
      const e = window.__playground
      window.__sd.reset()
      const s = e.debugSnapshot()
      return { pt: e.debugProject(0.3, 0, 0.6), camera: JSON.stringify(s.camera), count: e.debugSandStats().count, controls: s.controlsEnabled }
    })
    await touch('touchStart', before.pt[0], before.pt[1])
    await sleep(400)
    await touch('touchMove', before.pt[0] + 30, before.pt[1] + 8)
    await sleep(900)
    const mid = await ev(() => {
      const e = window.__playground
      const s = e.debugSnapshot()
      const st = e.debugSandStats()
      return { active: st.pour.active, controls: s.controlsEnabled, count: st.count, camera: JSON.stringify(s.camera), holds: st.pour.holds }
    })
    await touch('touchEnd', 0, 0)
    await sleep(200)
    const end = await ev(() => {
      const e = window.__playground
      const st = e.debugSandStats()
      return { active: st.pour.active, controls: e.debugSnapshot().controlsEnabled, count: st.count, emitted: st.pour.emitted }
    })
    await sleep(700)
    const later = await ev(() => window.__playground.debugSandStats().count)
    return { before: { count: before.count, controls: before.controls }, mid: { ...mid, cameraSame: mid.camera === before.camera, camera: undefined }, end, later }
  })()
  check(
    'sand 2: a finger held on the arena pours sand; orbit is off while it pours, the camera stays put, and lifting the finger stops the pour',
    hold.before.count === 0 && hold.mid.active && !hold.mid.controls && hold.mid.cameraSame && hold.mid.count >= 30 && hold.mid.holds === 1 &&
      !hold.end.active && hold.end.controls && hold.end.count >= hold.mid.count && hold.later === hold.end.count,
    JSON.stringify(hold),
  )

  // ---- 3. Torch and Pour put each other away ----
  await openTools()
  await page.tap('[data-testid="torch-toggle"]')
  await sleep(400)
  const ex1 = await ui()
  await openTools()
  const ex1t = await toggles()
  await page.tap('[data-testid="pour-toggle"]')
  await sleep(400)
  const ex2 = await ui()
  await openTools()
  const ex2t = await toggles()
  await closeDrawer()
  check(
    'sand 3: arming the Torch puts Pour away and arming Pour puts the Torch away',
    ex1.mode === 'torch' && ex1.torchMark && !ex1.pourMark && ex1t.torch === 'true' && ex1t.pour === 'false' &&
      ex2.mode === 'pour' && ex2.pourMark && !ex2.torchMark && ex2t.pour === 'true' && ex2t.torch === 'false',
    JSON.stringify({ ex1, ex1t, ex2, ex2t }),
  )

  // ---- 4. The pool: 2000 grains at most; pouring stops at the cap with a soft tick ----
  const cap = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    const a = window.__audio
    const full0 = a.pourCues.full
    e.setMode('pour')
    // Most of the pool as a block on the floor, then pour the rest (and more).
    const made = e.debugSandSpawn({ at: [-1.6, 0.07, -1.6], n: 1750, cols: 25 })
    let peak = 0
    e.debugPour({ start: [2, 2] })
    for (let k = 0; k < 120; k++) {
      e.debugAdvance(1 / 60)
      peak = Math.max(peak, e.debugSandStats().count)
    }
    const s1 = e.debugSandStats()
    e.debugPour({ stop: true })
    // A second hold while full: refused at once, one more tick.
    e.debugPour({ start: [2.4, -2] })
    e.debugAdvance(0.5)
    const s2 = e.debugSandStats()
    e.debugPour({ stop: true })
    const settle = window.__sd.settle(25)
    for (let k = 0; k < 60; k++) {
      e.debugAdvance(1 / 60)
      peak = Math.max(peak, e.debugSandStats().count)
    }
    const s3 = e.debugSandStats()
    const chk = e.debugSandCheck()
    return { made, peak, s1, s2, s3, settle, full: a.pourCues.full - full0, nonFinite: chk.nonFinite, belowFloor: chk.belowFloor, outside: chk.outside }
  })
  check(
    'sand 4: the pool never holds more than 2000 grains; a pour stops at the cap, with one soft tick per hold',
    cap.made === 1750 && cap.peak === 2000 && cap.s1.count === 2000 && cap.s1.peak === 2000 && cap.s1.pour.refused > 0 && cap.s1.pour.fullTicks === 1 &&
      cap.s2.count === 2000 && cap.s2.pour.fullTicks === 2 && cap.s2.pour.refused > cap.s1.pour.refused && cap.full === 2,
    `peak ${cap.peak}; first hold: ${cap.s1.pour.emitted} poured, ${cap.s1.pour.refused} refused, ${cap.s1.pour.fullTicks} tick; second hold: ${cap.s2.pour.refused - cap.s1.pour.refused} refused, ticks ${cap.s2.pour.fullTicks}; audio cues ${cap.full}`,
  )
  check(
    'sand 4: settled sand is never recycled to make room (all 2000 stay, none removed)',
    cap.s3.count === 2000 && cap.s3.spawned === 2000 && cap.s3.removed === 0 && cap.s3.awake === 0 && cap.peak === 2000 && cap.nonFinite === 0 && cap.belowFloor === 0 && cap.outside === 0,
    `settled in ${cap.settle} s; ${JSON.stringify({ count: cap.s3.count, spawned: cap.s3.spawned, removed: cap.s3.removed, awake: cap.s3.awake })}`,
  )
  const clear = await ev(() => {
    const e = window.__playground
    e.clearAll()
    const r0 = e.debugSandRender()
    const s0 = e.debugSandStats()
    // Every slot is back: the whole pool spawns again.
    const made = e.debugSandSpawn({ at: [0, 0.07, 0], n: 2000, cols: 25 })
    const s1 = e.debugSandStats()
    e.clearAll()
    return { count0: s0.count, visible: r0.visible, drawCount: r0.count, made, count1: s1.count, after: e.debugSandStats().count }
  })
  check(
    'sand 5: Clear All removes every grain and returns them to the pool (the mesh draws nothing; 2000 spawn again)',
    clear.count0 === 0 && !clear.visible && clear.drawCount === 0 && clear.made === 2000 && clear.count1 === 2000 && clear.after === 0,
    JSON.stringify(clear),
  )

  // ---- 6. A pile: 1000 grains poured at one point ----
  const pile = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    e.setMode('pour')
    e.debugPour({ start: [0.4, -0.3] })
    e.debugAdvance(5)
    e.debugPour({ stop: true })
    const poured = e.debugSandStats().count
    let t = 5
    while (e.debugSandStats().awake > 0 && t < 14) {
      e.debugAdvance(1 / 60)
      t += 1 / 60
    }
    const s = e.debugSandStats()
    const chk = e.debugSandCheck()
    // Asleep is a fixed point: another second moves nothing.
    const g0 = JSON.stringify(e.debugSandGrains())
    e.debugAdvance(1)
    return { poured, sleptAt: +t.toFixed(2), awake: s.awake, grains: e.debugSandGrains(), still: JSON.stringify(e.debugSandGrains()) === g0, nonFinite: chk.nonFinite, belowFloor: chk.belowFloor }
  })
  const cx = pile.grains.reduce((a, g) => a + g[0], 0) / pile.grains.length
  const cz = pile.grains.reduce((a, g) => a + g[2], 0) / pile.grains.length
  const slope = pileAngle(pile.grains, cx, cz)
  check(
    'sand 6: 1000 poured grains form a pile and every grain sleeps within 10 s of sim time; asleep they stay put',
    pile.poured >= 995 && pile.poured <= 1000 && pile.awake === 0 && pile.sleptAt <= 10 && pile.still && pile.nonFinite === 0 && pile.belowFloor === 0,
    `${pile.poured} grains, all asleep at t = ${pile.sleptAt} s (pour 0–5 s)`,
  )
  check('sand 6: the pile stands at a 30–40° slope', slope.angle >= 30 && slope.angle <= 40, `slope ${slope.angle.toFixed(1)}°, height ${slope.height.toFixed(2)} m`)
  console.log(`SAND pile: ${pile.poured} grains, asleep at ${pile.sleptAt} s, slope ${slope.angle.toFixed(1)}°, height ${slope.height.toFixed(2)} m`)

  // ---- 7. Sand on every body shape, including each sliced half ----
  // Coupling off here: the check is about grain–shape contact, and round bodies pushed
  // by their pour roll away from it. touch-particles' couple 6 runs this scene coupled.
  const shapes = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    e.debugSandCouple({ on: false })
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
      const b = window.__sd.body(id)
      if (!b) continue
      e.debugPour({ start: [b.pos[0], b.pos[2]] })
      for (let i = 0; i < 3; i++) {
        e.debugAdvance(0.2)
        for (const bb of e.debugSandCheck().bodies) minDuring = Math.min(minDuring, bb.minSd)
      }
      e.debugPour({ stop: true })
    }
    const settle = window.__sd.settle(20)
    const chk = e.debugSandCheck()
    e.debugSandCouple({ on: true })
    const name = Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, k]))
    return {
      settle,
      radius: chk.radius,
      count: chk.count,
      awake: chk.awake,
      belowFloor: chk.belowFloor,
      outside: chk.outside,
      nonFinite: chk.nonFinite,
      minDuring,
      bodies: chk.bodies.map((b) => {
        const s = window.__sd.body(b.id)
        return { name: name[b.id] ?? String(b.id), form: b.form, minSd: +b.minSd.toFixed(4), near: b.near, planes: b.planes, sleeping: s?.sleeping, speed: s?.vel ? +Math.hypot(...s.vel).toFixed(3) : null }
      }),
    }
  })
  const byName = Object.fromEntries(shapes.bodies.map((b) => [b.name, b]))
  const expectForms = {
    cube: 'cube', sphere: 'sphere', upright: 'cylinder', sideways: 'cylinder', shard: 'shard',
    cubeHalfA: 'box', cubeHalfB: 'box', sphereHalfA: 'hemisphere', sphereHalfB: 'hemisphere',
    cylLengthHalfA: 'halfcyl', cylLengthHalfB: 'halfcyl', cylAcrossHalfA: 'cylinder', cylAcrossHalfB: 'cylinder',
  }
  const formsOk = Object.entries(expectForms).every(([k, f]) => byName[k]?.form === f)
  const rMin = shapes.radius - 0.001
  check(
    'sand 7: after settling on a box, a sphere, upright and sideways cylinders, a shard and every sliced half type, no grain centre is inside a body (distance ≥ r − 1 mm)',
    formsOk && shapes.bodies.length === 13 && shapes.bodies.every((b) => b.minSd >= rMin) && shapes.awake === 0,
    shapes.bodies.map((b) => `${b.name}:${b.form}${b.planes ? `(${b.planes} planes)` : ''} ${b.minSd}${b.minSd < rMin ? ` [INSIDE; body ${b.sleeping ? 'asleep' : `moving ${b.speed} m/s`}]` : ''}`).join(', ') + `; settled in ${shapes.settle} s`,
  )
  check(
    'sand 7: sand rests on every one of those bodies; none is below the floor or outside the arena, all positions finite (and none more than 1 cm into a body even while pouring)',
    shapes.bodies.every((b) => b.near >= 5) && shapes.belowFloor === 0 && shapes.outside === 0 && shapes.nonFinite === 0 && shapes.minDuring >= shapes.radius - 0.01,
    `${shapes.count} grains; resting: ${shapes.bodies.map((b) => `${b.name} ${b.near}`).join(', ')}; min distance while pouring ${shapes.minDuring.toFixed(4)}`,
  )

  // ---- 8. Sand on a box is carried when the box is dragged slowly ----
  const carry = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    const box = e.debugSpawnAt('cube', -1.5, 0.5, -1.5)
    e.debugAdvance(2)
    let b = window.__sd.body(box)
    window.__sd.pour(b.pos[0], b.pos[2], 1.2)
    const settle = window.__sd.settle()
    const onTop = e.debugSandGrains().filter((g) => Math.abs(g[0] - b.pos[0]) < 0.45 && Math.abs(g[2] - b.pos[2]) < 0.45 && g[1] > b.pos[1] + 0.45)
    const slots = new Set(onTop.map((g) => g[4]))
    const [x0, y0, z0] = b.pos
    e.debugDrag(box, { start: true })
    // 0.5 m/s for 2.4 s: 1.2 m along +x.
    for (let k = 1; k <= 144; k++) {
      e.debugDrag(box, { to: [x0 + k * (0.5 / 60), y0, z0] })
      e.debugAdvance(1 / 60)
    }
    e.debugAdvance(0.5)
    e.debugDrag(box, { end: true })
    b = window.__sd.body(box)
    const after = e.debugSandGrains().filter((g) => slots.has(g[4]))
    const mean = (gs, i) => gs.reduce((a, g) => a + g[i], 0) / gs.length
    const stillOn = after.filter((g) => Math.abs(g[0] - b.pos[0]) < 0.5 && Math.abs(g[2] - b.pos[2]) < 0.5 && g[1] > b.pos[1] + 0.45).length
    const quiet = window.__sd.quietAfter(10)
    return { settle, onTop: onTop.length, boxMoved: +(b.pos[0] - x0).toFixed(3), sandMoved: +(mean(after, 0) - mean(onTop, 0)).toFixed(3), stillOn, quiet, nonFinite: e.debugSandCheck().nonFinite }
  })
  check(
    'sand 8: sand on a box is carried when the box is dragged slowly (it moves with the box and most stays on top)',
    carry.onTop >= 30 && carry.boxMoved >= 1.0 && carry.sandMoved >= 0.8 * carry.boxMoved && carry.stillOn >= 0.7 * carry.onTop && carry.nonFinite === 0,
    JSON.stringify(carry),
  )
  check('sand 8: the sand sleeps again within 3 s of the drag ending', carry.quiet.settle !== null && carry.quiet.settle <= 3 && carry.quiet.awake === 0, JSON.stringify(carry.quiet))

  // ---- 9. Dragging a body past a pile wakes only the grains near it ----
  const wake = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    window.__sd.pour(-2, 0, 1.5)
    window.__sd.pour(2.5, 2.5, 1.5)
    const settlePiles = window.__sd.settle(20)
    const near = (g) => Math.hypot(g[0] + 2, g[2]) < 1.3
    const far = (g) => Math.hypot(g[0] - 2.5, g[2] - 2.5) < 1.3
    const gs0 = e.debugSandGrains()
    const nNear = gs0.filter(near).length
    const nFar = gs0.filter(far).length
    // A cube beside pile A, then dragged along +z past it (its side brushes the pile's foot).
    const extent = Math.max(...gs0.filter(near).map((g) => g[0])) // pile A's +x edge
    const cube = e.debugSpawnAt('cube', extent + 0.4, 0.5, -1.8)
    e.debugAdvance(1.5)
    window.__sd.settle(10)
    e.debugSandReset()
    const b = window.__sd.body(cube)
    e.debugDrag(cube, { start: true })
    let nearMax = 0
    let farMax = 0
    for (let k = 1; k <= 150; k++) {
      e.debugDrag(cube, { to: [b.pos[0], b.pos[1], b.pos[2] + k * 0.024] }) // 1.44 m/s: 3.6 m
      e.debugAdvance(1 / 60)
      const gs = e.debugSandGrains()
      nearMax = Math.max(nearMax, gs.filter((g) => near(g) && g[3] === 1).length)
      farMax = Math.max(farMax, gs.filter((g) => far(g) && g[3] === 1).length)
    }
    e.debugDrag(cube, { end: true })
    const quiet = window.__sd.quietAfter(10)
    const s = e.debugSandStats()
    return { settlePiles, nNear, nFar, extent: +extent.toFixed(2), cubeX: +b.pos[0].toFixed(2), nearMax, farMax, quiet, wakes: s.wakes, nonFinite: e.debugSandCheck().nonFinite }
  })
  check(
    'sand 9: dragging a body past a settled pile wakes only the grains near it; a distant pile stays asleep throughout',
    wake.nNear >= 250 && wake.nFar >= 250 && wake.nearMax > 0 && wake.nearMax < 0.6 * wake.nNear && wake.farMax === 0 && wake.wakes.body > 0 && wake.wakes.global === 0 && wake.nonFinite === 0,
    `pile A ${wake.nNear} grains (edge x = ${wake.extent}), cube at x = ${wake.cubeX}: at most ${wake.nearMax} awake; distant pile B (${wake.nFar}): at most ${wake.farMax} awake; wakes ${JSON.stringify(wake.wakes)}`,
  )
  check('sand 9: the woken grains sleep again within 3 s of the drag ending', wake.quiet.settle !== null && wake.quiet.settle <= 3 && wake.quiet.awake === 0, JSON.stringify(wake.quiet))

  // ---- 10. Shattering a body under sand wakes the sand above it, and it falls ----
  const shatter = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    const c = e.debugSpawnAt('cube', 0, 0.5, 0)
    e.debugAdvance(2)
    const b = window.__sd.body(c)
    window.__sd.pour(b.pos[0], b.pos[2], 1)
    const settle = window.__sd.settle()
    // Grains well inside the cube's footprint, above its top face.
    const above = e.debugSandGrains().filter((g) => Math.abs(g[0] - b.pos[0]) < 0.4 && Math.abs(g[2] - b.pos[2]) < 0.4 && g[1] > b.pos[1] + 0.45)
    const slots = new Set(above.map((g) => g[4]))
    const yBefore = above.reduce((a, g) => a + g[1], 0) / above.length
    const asleepBefore = above.every((g) => g[3] === 0)
    e.debugSandReset()
    const shards = e.debugShatter(c)
    e.debugAdvance(1 / 60)
    const woke = e.debugSandGrains().filter((g) => slots.has(g[4]) && g[3] === 1).length
    const removal = e.debugSandStats().wakes.removal
    // The rest of the sand above wakes ring by ring as the grains under it fall away.
    const ever = new Set()
    for (let k = 0; k < 90; k++) {
      for (const g of e.debugSandGrains()) if (slots.has(g[4]) && g[3] === 1) ever.add(g[4])
      e.debugAdvance(1 / 60)
    }
    const after = e.debugSandGrains().filter((g) => slots.has(g[4]))
    const yAfter = after.reduce((a, g) => a + g[1], 0) / after.length
    const quiet = window.__sd.quietAfter(20)
    const chk = e.debugSandCheck()
    return {
      settle,
      shards: shards?.length ?? 0,
      above: above.length,
      asleepBefore,
      woke,
      wokeWithin1s: ever.size,
      removal,
      yBefore: +yBefore.toFixed(3),
      yAfter: +yAfter.toFixed(3),
      quiet,
      belowFloor: chk.belowFloor,
      nonFinite: chk.nonFinite,
    }
  })
  check(
    'sand 10: shattering a body under sand wakes the sand above it (grains in its box on the next step, the rest as the sand under them falls), and it falls',
    shatter.shards >= 2 && shatter.above >= 25 && shatter.asleepBefore && shatter.woke >= 0.5 * shatter.above && shatter.wokeWithin1s === shatter.above && shatter.removal > 0 && shatter.yAfter < shatter.yBefore - 0.3 && shatter.belowFloor === 0 && shatter.nonFinite === 0,
    JSON.stringify({ ...shatter, quiet: undefined }),
  )
  check(
    'sand 10: the sand sleeps again within 3 s of the last disturbance (the shards settling or going away)',
    shatter.quiet.settle !== null && shatter.quiet.settle <= 3 && shatter.quiet.awake === 0,
    JSON.stringify(shatter.quiet),
  )

  // ---- 11. Gravity presets: the sand follows each one, and a change wakes every grain ----
  const PRESETS = [
    ['Moon', -1.62],
    ['Mars', -3.71],
    ['Zero-G', 0],
    ['Inverted', 9.81],
    ['Earth', -9.81],
  ]
  const grav = []
  for (const [name, g] of PRESETS) {
    grav.push(
      await ev(
        ([name, g]) => {
          const e = window.__playground
          window.__sd.reset()
          // A settled patch on the floor, plus a probe grain in mid-air.
          e.debugSandSpawn({ at: [-1.5, 0.07, -1.5], n: 100, cols: 10 })
          const asleep = window.__sd.settle(5)
          const probe = e.debugSandSpawn({ points: [[1.5, 4, 1.5]], velocity: [0.3, 0, 0] })
          const slot = e.debugSandGrains().find((x) => Math.abs(x[0] - 1.5) < 1e-6 && Math.abs(x[1] - 4) < 1e-6)[4]
          const g0 = e.debugSandStats().wakes.global
          e.setGravity(g)
          // The first step after the change: every grain awake.
          e.debugAdvance(1 / 60)
          const s = e.debugSandStats()
          const n = 24 // 0.4 s in all
          e.debugAdvance((n - 1) / 60)
          const at = () => e.debugSandGrains().find((x) => x[4] === slot)
          const p = at()
          const expected = 4 + g * (1 / 3600) * ((n * (n + 1)) / 2)
          e.debugAdvance(3)
          const patch = e.debugSandGrains().filter((x) => x[4] !== slot)
          const meanY = patch.reduce((a, x) => a + x[1], 0) / patch.length
          const chk = e.debugSandCheck()
          e.setGravity(-9.81)
          return {
            name,
            g,
            asleep,
            probe,
            globalWakes: s.wakes.global - g0,
            awakeAfter: s.awake,
            dy: +(p[1] - 4).toFixed(4),
            expectedDy: +(expected - 4).toFixed(4),
            dx: +(p[0] - 1.5).toFixed(4),
            patchY: +meanY.toFixed(3),
            nonFinite: chk.nonFinite,
            outside: chk.outside,
          }
        },
        [name, g],
      ),
    )
  }
  const gravOk = (r) =>
    r.probe === 1 && Math.abs(r.dy - r.expectedDy) <= 0.005 && Math.abs(r.dx - 0.12) <= 0.002 && r.nonFinite === 0 && r.outside === 0 &&
    (r.g < 0 ? r.patchY < 0.1 : r.g > 0 ? r.patchY > 7.8 : Math.abs(r.patchY - 0.06) < 0.02) &&
    (r.name === 'Earth' ? true : r.globalWakes > 0 && r.awakeAfter >= 100)
  check(
    'sand 11: grains follow every gravity preset (Earth, Moon, Mars, Zero-G, Inverted): free fall matches g, Zero-G drifts without falling, Inverted rises to the ceiling',
    grav.every(gravOk),
    grav.map((r) => `${r.name}: Δy ${r.dy} (expect ${r.expectedDy}), Δx ${r.dx}, patch at y ${r.patchY}`).join('; '),
  )
  check(
    'sand 11: changing the gravity preset wakes every grain',
    grav.filter((r) => r.name !== 'Earth').every((r) => r.globalWakes > 0 && r.awakeAfter >= 100),
    grav.map((r) => `${r.name}: ${r.globalWakes} global wake(s), ${r.awakeAfter} awake after`).join('; '),
  )

  // ---- 12. Tremor wakes the sand and shakes it like the bodies; it settles after ----
  const tremor = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    window.__sd.pour(0, 0, 3)
    const settle = window.__sd.settle(15)
    const g0 = e.debugSandGrains()
    const count = g0.length
    const w0 = e.debugSandStats().wakes.global
    const started = e.triggerTremor()
    e.debugAdvance(1 / 60)
    const awake1 = e.debugSandStats().awake
    let maxDx = 0
    let t = 1 / 60
    while (e.tremor && t < 3) {
      e.debugAdvance(1 / 60)
      t += 1 / 60
      const gs = e.debugSandGrains()
      let sx = 0
      for (let i = 0; i < gs.length; i++) sx += gs[i][0] - g0[i][0]
      maxDx = Math.max(maxDx, Math.abs(sx / gs.length))
    }
    const tremorEnd = +t.toFixed(2)
    const s0 = e.debugSandStats()
    // After the quake: how many are still awake 3 s on, and when the last one sleeps.
    let settleAfter = 0
    let awakeAt3 = null
    while (e.debugSandStats().awake > 0 && settleAfter < 8) {
      e.debugAdvance(1 / 60)
      settleAfter += 1 / 60
      if (awakeAt3 === null && settleAfter >= 3 - 1e-6) awakeAt3 = e.debugSandStats().awake
    }
    settleAfter = +settleAfter.toFixed(3)
    if (awakeAt3 === null) awakeAt3 = 0
    const chk = e.debugSandCheck()
    return { settle, started, count, awake1, globalWakes: s0.wakes.global - w0, tremorEnd, maxMeanDx: +maxDx.toFixed(4), settleAfter, awakeAt3, awake: e.debugSandStats().awake, belowFloor: chk.belowFloor, nonFinite: chk.nonFinite }
  })
  check(
    'sand 12: a Tremor wakes every grain and pushes the sand sideways as it does the bodies',
    tremor.started && tremor.count >= 550 && tremor.awake1 === tremor.count && tremor.globalWakes > 0 && tremor.maxMeanDx >= 0.01 && tremor.belowFloor === 0 && tremor.nonFinite === 0,
    JSON.stringify(tremor),
  )
  // A quake loosens the whole pile; it relaxes in ~2 s, but now and then one or two grains
  // slip late (≈3% of quakes run past 3 s for the last grain): ≥ 99% asleep by 3 s, all by 4 s.
  check(
    'sand 12: after the Tremor ends the sand sleeps again: at least 99% of it within 3 s, every grain within 4 s',
    tremor.awakeAt3 <= 0.01 * tremor.count && tremor.settleAfter <= 4 && tremor.awake === 0,
    `last grain asleep ${tremor.settleAfter} s after the quake ended; ${tremor.awakeAt3} of ${tremor.count} still awake at 3 s`,
  )

  // ---- 13. Freeze halts the sand; releasing it wakes every grain ----
  const freeze = await ev(async () => {
    const e = window.__playground
    window.__sd.reset()
    e.debugSandSpawn({ at: [0, 3, 0], n: 300, cols: 10 })
    e.debugAdvance(0.2)
    const before = JSON.stringify(e.debugSandGrains())
    e.setFrozen(true)
    e.debugAdvance(1)
    await new Promise((r) => setTimeout(r, 500)) // the frame loop runs too
    const held = JSON.stringify(e.debugSandGrains()) === before
    e.setMode('pour')
    const pourFrozen = e.debugPour({ start: [1, 1] })
    const countFrozen = e.debugSandStats().count
    const w0 = e.debugSandStats().wakes.global
    return { held, pourFrozen, countFrozen, w0, awakeFrozen: e.debugSandStats().awake }
  })
  await openTools()
  const frozenToggle = await ev(() => {
    const el = document.querySelector('[data-testid="pour-toggle"]')
    return el && { disabled: el.disabled, aside: el.closest('#settings-drawer').innerText.includes('Unfreeze to use it') }
  })
  await closeDrawer()
  const thaw = await ev(() => {
    const e = window.__playground
    e.debugSandSpawn({ at: [-2, 0.07, 2], n: 100, cols: 10 })
    return true
  })
  const freeze2 = await ev(() => {
    const e = window.__playground
    // A settled patch, then freeze and release: every grain wakes.
    e.setFrozen(false)
    window.__sd.settle(15)
    e.setFrozen(true)
    const w0 = e.debugSandStats().wakes.global
    e.setFrozen(false)
    e.debugAdvance(1 / 60)
    const s = e.debugSandStats()
    return { count: s.count, awake: s.awake, globalWakes: s.wakes.global - w0, settle: window.__sd.settle(5) }
  })
  check(
    'sand 13: Freeze halts the sand (no grain moves) and pouring is refused; the Pour switch is disabled while frozen',
    freeze.held && freeze.pourFrozen === false && freeze.countFrozen === 300 && frozenToggle?.disabled && frozenToggle.aside && thaw,
    JSON.stringify({ freeze, frozenToggle }),
  )
  check('sand 13: releasing Freeze wakes every grain', freeze2.count === 400 && freeze2.awake === 400 && freeze2.globalWakes > 0, JSON.stringify(freeze2))

  // ---- 14. Puzzle mode: sand cleared on entry and not stashed; Pour off ----
  await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    window.__sd.pour(1, 1, 1)
  })
  await openTools()
  if ((await toggles()).pour !== 'true') await page.tap('[data-testid="pour-toggle"]')
  await sleep(400)
  const prePuzzle = await ev(() => ({ count: window.__playground.debugSandStats().count, mode: window.__playground.debugSnapshot().mode }))
  await closeDrawer()
  await page.tap('button[aria-label="Puzzle mode"]')
  await sleep(600)
  await openTools()
  const inPuzzle = await ev(() => {
    const e = window.__playground
    const st = e.debugSandStats()
    return {
      puzzle: e.isPuzzle,
      count: st.count,
      mode: e.debugSnapshot().mode,
      toggle: document.querySelectorAll('[data-testid="pour-toggle"]').length,
      pour: e.debugPour({ start: [0, 0] }),
      after: e.debugSandStats().count,
      visible: e.debugSandRender().visible,
    }
  })
  await closeDrawer()
  await page.tap('button[aria-label="Exit puzzle"]')
  await sleep(600)
  const outPuzzle = await ui()
  const outCount = await ev(() => ({ count: window.__playground.debugSandStats().count, puzzle: window.__playground.isPuzzle }))
  check(
    'sand 14: entering Puzzle mode clears the sand and puts Pour away (no switch, no pouring)',
    prePuzzle.count >= 150 && prePuzzle.mode === 'pour' && inPuzzle.puzzle && inPuzzle.count === 0 && inPuzzle.mode !== 'pour' && inPuzzle.toggle === 0 && inPuzzle.pour === false && inPuzzle.after === 0 && !inPuzzle.visible,
    JSON.stringify({ prePuzzle, inPuzzle }),
  )
  check(
    'sand 14: leaving Puzzle mode does not bring the sand back (it was never stashed) and Pour stays put away',
    !outCount.puzzle && outCount.count === 0 && outPuzzle.mode !== 'pour' && !outPuzzle.pourMark,
    JSON.stringify({ outCount, outPuzzle }),
  )

  // ---- 15. Saves hold no sand; a load clears it ----
  const save = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    e.debugSpawnAt('cube', 1, 0.5, 1)
    e.debugAdvance(1)
    window.__sd.pour(-1, -1, 0.5)
    const scene = e.serializeScene()
    const before = e.debugSandStats().count
    const restored = e.loadScene(scene)
    const after = e.debugSandStats().count
    e.setFrozen(false)
    return { keys: Object.keys(scene).sort().join(), bodyKeys: Object.keys(scene.bodies[0]).some((k) => /sand|grain|particle/i.test(k)), before, restored, after }
  })
  check(
    'sand 15: saves do not include sand (the saved scene has bodies only) and loading a scene clears it',
    save.keys === 'bodies,savedAt,version' && !save.bodyKeys && save.before >= 80 && save.restored === 1 && save.after === 0,
    JSON.stringify(save),
  )

  // ---- 16. Rendering: one instanced draw call; themes recolour without new programs; photos include the sand ----
  const render = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    const empty = e.debugSandDrawCalls()
    window.__sd.pour(0, 0, 2)
    window.__sd.settle(10)
    const calls = e.debugSandDrawCalls()
    const r0 = e.debugSandRender()
    const looks = []
    for (const id of ['neon', 'pastel', 'blueprint', 'industrial']) {
      e.setTheme(id)
      e.debugSandDrawCalls() // a full render in the new theme
      const r = e.debugSandRender()
      looks.push({ id, color: r.color, themeSand: r.themeSand, programs: r.programs })
    }
    return { empty, calls, r0, looks }
  })
  check(
    'sand 16: the sand is exactly one extra draw call (one instanced mesh), and none with no sand',
    render.calls.shown - render.calls.hidden === 1 && render.calls.grains >= 390 && render.empty.shown === render.empty.hidden && render.r0.count >= render.calls.grains && render.r0.visible,
    `with ${render.calls.grains} grains: ${render.calls.shown} calls shown vs ${render.calls.hidden} hidden; empty: ${render.empty.shown} vs ${render.empty.hidden}`,
  )
  check(
    'sand 16: switching themes recolours the sand live to each palette, without compiling new shader programs',
    render.looks.every((l) => l.color === l.themeSand.toLowerCase() && l.programs === render.r0.programs) && new Set(render.looks.map((l) => l.color)).size === 4,
    `programs ${render.r0.programs} → ${render.looks.map((l) => `${l.id} ${l.color} (${l.programs})`).join(', ')}`,
  )
  const photo = await ev(async () => {
    const e = window.__playground
    e.setFrozen(true)
    await new Promise((r) => setTimeout(r, 300))
    const grab = async () => {
      const blob = await e.capturePhoto()
      const bmp = await createImageBitmap(blob)
      const oc = new OffscreenCanvas(bmp.width, bmp.height)
      const c = oc.getContext('2d')
      c.drawImage(bmp, 0, 0)
      return { w: bmp.width, h: bmp.height, data: c.getImageData(0, 0, bmp.width, bmp.height).data }
    }
    const shown = await grab()
    e.debugSandFx({ hidden: true })
    const hidden = await grab()
    e.debugSandFx({ hidden: false })
    const again = await grab()
    const compare = (a, b) => {
      let diff = 0
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) diff++
      return diff
    }
    const out = { size: [shown.w, shown.h], withVsWithout: compare(shown.data, hidden.data), control: compare(shown.data, again.data), grains: e.debugSandStats().count }
    e.setFrozen(false)
    return out
  })
  check(
    'sand 16: a photo snapshot includes the sand (pixels that change when the grains are hidden)',
    photo.withVsWithout >= 500 && photo.control <= photo.withVsWithout * 0.02,
    `${photo.size.join('×')} photo with ${photo.grains} grains: ${photo.withVsWithout} px differ without them; control ${photo.control} px`,
  )
  await page.screenshot({ path: path.join(OUT, '60-sand-pile.png') })

  // ---- 17. Benchmarks: 2000 awake grains, and a settled pile ----
  const bench = await ev(() => {
    const e = window.__playground
    window.__sd.reset()
    e.setMode('pour')
    // A full pool poured into one heap (10 s at 200/s), then held awake (sleep and the
    // jam check off) so every step solves all 2000 grains and their contacts.
    e.debugPour({ start: [0, 0] })
    e.debugAdvance(10.2)
    e.debugPour({ stop: true })
    e.debugAdvance(2)
    const base = e.debugSandParams({})
    e.debugSandParams({ sleepSteps: 1e9, jamSleeps: 1e9 })
    e.debugSandWakeAll()
    e.debugAdvance(0.5)
    // Three blocks of 400 steps; the median block is the one judged (all three are
    // reported). The test machine is shared: a stall on the host can slow one block by
    // a fifth while a slower solver slows them all.
    const blocks = []
    for (let b = 0; b < 3; b++) {
      e.debugSandReset()
      e.debugAdvance(400 / 60)
      blocks.push(e.debugSandTimings(1990))
    }
    const awake = [...blocks].sort((x, y) => x.avg - y.avg)[1]
    awake.blocks = blocks.map((x) => +x.avg.toFixed(3))
    const awakeCount = e.debugSandStats().awake
    e.debugSandParams({ sleepSteps: base.sleepSteps, jamSleeps: base.jamSleeps })
    const settle = window.__sd.settle(15)
    e.debugSandReset()
    e.debugAdvance(4)
    const settled = e.debugSandTimings(0, 0)
    return { awake, awakeCount, settle, settled, count: e.debugSandStats().count, restored: e.debugSandParams({}).sleepSteps === base.sleepSteps && base.sleepSteps < 1e6 && e.debugSandParams({}).jamSleeps === base.jamSleeps && base.jamSleeps < 1e6 }
  })
  check(
    `sand 17: 2000 awake grains step in ${bench.awake.avg.toFixed(2)} ms on average (≤ 1.5 ms), p95 ${bench.awake.p95.toFixed(2)} ms (≤ 3 ms), median of three 400-step blocks`,
    bench.count === 2000 && bench.awakeCount === 2000 && bench.awake.samples >= 380 && bench.awake.avg <= 1.5 && bench.awake.p95 <= 3,
    `${bench.awake.samples} steps: avg ${bench.awake.avg.toFixed(3)} ms, p95 ${bench.awake.p95.toFixed(3)} ms, max ${bench.awake.max.toFixed(3)} ms (block averages ${bench.awake.blocks.join(' / ')} ms)`,
  )
  check(
    `sand 17: a settled 2000-grain pile costs ${bench.settled.avg.toFixed(3)} ms per step (≤ 0.2 ms)`,
    bench.settled.samples >= 200 && bench.settled.avg <= 0.2 && bench.restored,
    `${bench.settled.samples} steps asleep (settled in ${bench.settle} s): avg ${bench.settled.avg.toFixed(3)} ms, p95 ${bench.settled.p95.toFixed(3)} ms`,
  )
  console.log(
    `BENCH sand step: 2000 awake — avg ${bench.awake.avg.toFixed(3)} ms · p95 ${bench.awake.p95.toFixed(3)} ms · max ${bench.awake.max.toFixed(3)} ms (blocks ${bench.awake.blocks.join(' / ')}); settled — avg ${bench.settled.avg.toFixed(3)} ms`,
  )

  // ---- 18. Everything finite, no errors ----
  const fin = await ev(() => {
    const e = window.__playground
    e.clearAll()
    return { count: e.debugSandStats().count }
  })
  const relevant = errors.filter((x) => !BENIGN.test(x))
  check('sand 18: no page errors or warnings in the sand tests', relevant.length === 0 && fin.count === 0, relevant.slice(0, 4).join(' || '))
  await context.close()
}
