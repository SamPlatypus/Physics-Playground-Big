// End-to-end touch test against the dev server, emulating an Android phone (Pixel 7).
//
//   npm run dev            # in one terminal
//   npm run test:touch     # in another (needs Playwright + Chromium available)
//
// Drives real CDP touch events: spawning, grab / drag / fling, the OrbitControls
// safeguard, both gesture modes, the 150-body cap, gravity presets, material
// sliders, Clear All and the haptics calls (navigator.vibrate is stubbed to record),
// and everything since: drawers, themes, Puzzle mode, materials and heat, fire, and sand.
// The dev build exposes the engine as window.__playground for introspection.
const { chromium, devices } = require('playwright')
const fs = require('fs')
const os = require('os')
const path = require('path')

const URL = process.argv[2] || 'http://localhost:5173/'
const OUT = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'playground-touch-test')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

let crashState = null
;(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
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
  // For the crash report below: what the main page showed when a step threw.
  crashState = { page, errors }

  await page.goto(URL)
  // Loading spinner should be visible first (or already gone if instant).
  await page.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
  await sleep(800)
  await page.screenshot({ path: path.join(OUT, '01-empty.png') })
  const snap = () => page.evaluate(() => window.__playground.debugSnapshot())
  const DRAWER_LABELS = { forces: 'Forces drawer', environment: 'Environment drawer', tools: 'Tools drawer' }
  const openDrawer = async (name) => {
    const sel = `button[aria-label="${DRAWER_LABELS[name]}"]`
    if ((await page.getAttribute(sel, 'aria-expanded')) !== 'true') await page.tap(sel)
    await sleep(350)
  }
  const closeDrawer = async () => {
    if (await page.locator('#settings-drawer[aria-hidden="false"]').count()) {
      await page.tap('button[aria-label="Close drawer"]')
      await sleep(300)
    }
  }

  const cdp = await context.newCDPSession(page)
  // `ts` (seconds since epoch) pins the event timestamp. Headless SwiftShader can stall a
  // CDP call for a whole slow frame, which would otherwise turn a fast flick into
  // "move, hold still, lift" from the page's point of view.
  const touch = async (type, x, y, ts) => {
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }],
      ...(ts ? { timestamp: ts } : {}),
    })
  }


  // Tap spawn buttons with real taps. They drop at fixed points (upright, no spin)
  // so "resting bodies fall asleep" doesn't depend on a random tumble.
  await page.evaluate(() => window.__playground.debugQueueSpawns([[-1.6, 1.6, 0.6], [0, 1.6, 0.6], [1.6, 1.6, 0.6]]))
  await page.tap('button[aria-label="Spawn Cube"]')
  await sleep(150)
  await page.tap('button[aria-label="Spawn Sphere"]')
  await sleep(150)
  await page.tap('button[aria-label="Spawn Cylinder"]')
  await sleep(150)
  let s = await snap()
  check('spawn buttons create bodies', s.bodies.length === 3, `${s.bodies.length} bodies`)
  let vib = await page.evaluate(() => window.__vib.map((v) => v.p))
  check('spawn haptic tick 10ms', vib.filter((p) => p === 10).length >= 3, JSON.stringify(vib))
  const hudText = await page.locator('header').innerText()
  check('HUD shows body count "3 / 150"', /3\s*\/\s*150/.test(hudText), hudText.replace(/\n/g, ' | '))

  const t0 = Date.now()
  do {
    await sleep(500)
    s = await snap()
  } while (!s.bodies.every((b) => b.sleeping) && Date.now() - t0 < 20000)
  await page.screenshot({ path: path.join(OUT, '02-three-bodies.png') })
  check('resting bodies fall asleep', s.bodies.every((b) => b.sleeping), `after ${((Date.now() - t0) / 1000).toFixed(1)}s ` + JSON.stringify(s.bodies.map((b) => b.sleeping)))
  check('bodies landed on floor', s.bodies.every((b) => b.pos[1] < 1.2), JSON.stringify(s.bodies.map((b) => b.pos[1].toFixed(2))))

  // ---- Grab + fling in interact mode ----
  const target = s.bodies[0]
  const [sx, sy] = target.screen
  await page.evaluate(() => (window.__vib.length = 0))
  await touch('touchStart', sx, sy)
  await sleep(60)
  s = await snap()
  const grabbed = s.bodies.find((b) => b.id === target.id)
  check('touch on body grabs it (kinematic)', s.dragging && grabbed.kinematic, `dragging=${s.dragging} kinematic=${grabbed.kinematic}`)
  check('OrbitControls disabled while grabbed', s.controlsEnabled === false)
  const camBefore = s.camera
  // Drag upward, then fling up-and-sideways quickly.
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', sx, sy - i * 12)
    await sleep(16)
  }
  await sleep(120)
  s = await snap()
  const lifted = s.bodies.find((b) => b.id === target.id)
  check('dragged body follows finger (physics position moved up)', lifted.pos[1] > target.pos[1] + 0.8, `y ${target.pos[1].toFixed(2)} -> ${lifted.pos[1].toFixed(2)}`)
  check('camera did not move during drag', JSON.stringify(s.camera) === JSON.stringify(camBefore))
  const flick0 = Date.now() / 1000
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', sx + i * 10, sy - 120 - i * 9, flick0 + i * 0.016)
    await sleep(16)
  }
  await touch('touchEnd', 0, 0, flick0 + 7 * 0.016)
  await sleep(30)
  s = await snap()
  const flung = s.bodies.find((b) => b.id === target.id)
  // A hard enough throw can hit the glass and shatter within a frame or two — also a valid outcome.
  const shattered = !flung && s.bodies.some((b) => b.isDebris)
  const speed = flung ? Math.hypot(...flung.vel) : NaN
  check('release returns body to dynamic', shattered || (!flung.kinematic && !s.dragging))
  check('release applies throw velocity', shattered || speed > 4, shattered ? 'thrown into the glass and shattered' : `speed ${speed.toFixed(2)} m/s vel=${flung.vel.map((v) => v.toFixed(2))}`)
  check('OrbitControls re-enabled on lift', s.controlsEnabled === true)
  vib = await page.evaluate(() => window.__vib.map((v) => v.p))
  check('grab haptic 15ms + fling haptic 30ms', vib.includes(15) && vib.includes(30), JSON.stringify(vib))
  await sleep(1500)
  vib = await page.evaluate(() => window.__vib.map((v) => v.p))
  check('collision rumble 20ms after fling impact', vib.includes(20), JSON.stringify(vib))
  const rumbleTimes = await page.evaluate(() => window.__vib.filter((v) => v.p === 20).map((v) => v.t))
  const minGap = rumbleTimes.slice(1).reduce((m, t, i) => Math.min(m, t - rumbleTimes[i]), Infinity)
  check('rumble rate limited ≥120ms', rumbleTimes.length < 2 || minGap >= 119, `${rumbleTimes.length} rumbles, min gap ${minGap.toFixed?.(0)}`)
  await page.screenshot({ path: path.join(OUT, '03-after-fling.png') })

  // ---- Touch on empty space in interact mode shouldn't orbit ----
  s = await snap()
  const cam0 = s.camera
  await touch('touchStart', 60, 330)
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', 60 + i * 20, 330)
    await sleep(16)
  }
  await touch('touchEnd', 0, 0)
  await sleep(400)
  s = await snap()
  check('interact mode: empty-space swipe does not orbit', JSON.stringify(s.camera) === JSON.stringify(cam0))

  // ---- Camera mode: swipe orbits, does not grab ----
  await page.tap('button[role="radio"][aria-checked="false"]:has-text("Camera")')
  await sleep(300)
  s = await snap()
  check('mode switch to camera', s.mode === 'camera')
  const b0 = s.bodies[1]
  await touch('touchStart', b0.screen[0], b0.screen[1])
  await sleep(40)
  const s2 = await snap()
  check('camera mode: touching body does not grab', !s2.dragging)
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', b0.screen[0] + i * 15, b0.screen[1])
    await sleep(16)
  }
  await touch('touchEnd', 0, 0)
  await sleep(600)
  s = await snap()
  check('camera mode: swipe orbits camera', JSON.stringify(s.camera) !== JSON.stringify(cam0), JSON.stringify(s.camera.map((v) => v.toFixed(2))))
  await page.screenshot({ path: path.join(OUT, '04-orbited.png') })
  await page.tap('button[role="radio"]:has-text("Grab")')
  await sleep(200)

  // ---- Body cap and recycling ----
  await page.evaluate(() => {
    const e = window.__playground
    const kinds = ['cube', 'sphere', 'cylinder']
    for (let i = 0; i < 170; i++) e.spawn(kinds[i % 3])
  })
  await sleep(300)
  s = await snap()
  check('body cap enforced at 150', s.bodies.length === 150, `${s.bodies.length}`)
  const hud2 = await page.locator('header').innerText()
  check('HUD shows 150 / 150 and recycling icon', /150\s*\/\s*150/.test(hud2) && (await page.locator('header [aria-label*="recycled"]').count()) === 1, hud2.replace(/\n/g, ' | '))
  await sleep(4000)
  await page.screenshot({ path: path.join(OUT, '05-full.png') })
  const fpsText = await page.locator('header').innerText()
  console.log('HUD at cap:', fpsText.replace(/\n/g, ' | '))

  // ---- Forces / Environment drawers: gravity + sliders ----
  await openDrawer('forces')
  await sleep(400)
  await page.screenshot({ path: path.join(OUT, '06-dock.png') })
  await page.tap('button[role="radio"]:has-text("Inverted")')
  await sleep(2500)
  s = await snap()
  const avgY = s.bodies.reduce((a, b) => a + b.pos[1], 0) / s.bodies.length
  check('inverted gravity: bodies fall upward', s.gravity > 9 && avgY > 4.5, `g=${s.gravity} avgY=${avgY.toFixed(2)}`)
  await page.screenshot({ path: path.join(OUT, '07-inverted.png') })

  // Slider: set restitution to 1 by keyboard/fill (Environment drawer).
  await page.tap('button[role="tab"]:has-text("Environment")')
  await sleep(250)
  await page.locator('#restitution').fill('1')
  await page.locator('#friction').fill('0')
  await sleep(100)
  s = await snap()
  const sph = s.bodies.find((b) => b.material === 'sphere')
  const cube = s.bodies.find((b) => b.material === 'cube')
  check('restitution slider applies live', sph.restitution === 1 && cube.restitution > 0.6, `sphere ${sph.restitution} cube ${cube.restitution}`)
  check('friction slider applies live', s.bodies.every((b) => b.friction === 0), `${cube.friction}`)

  await page.tap('button[role="tab"]:has-text("Forces")')
  await sleep(250)
  await page.tap('button[role="radio"]:has-text("Zero-G")')
  await sleep(1500)
  s = await snap()
  check('zero-G applied', s.gravity === 0)
  await page.screenshot({ path: path.join(OUT, '08-zero-g.png') })
  await page.tap('button[role="radio"]:has-text("Moon")')
  await sleep(300)
  s = await snap()
  check('moon gravity applied', Math.abs(s.gravity + 1.62) < 1e-6, `${s.gravity}`)
  await page.tap('button[role="radio"]:has-text("Earth")')
  await sleep(4000)
  await page.screenshot({ path: path.join(OUT, '08b-dock-framed.png') })
  // Grab a body that is visible above the open dock: picking must respect the shifted view.
  const dockTop = await page.evaluate(() => document.getElementById('settings-drawer').getBoundingClientRect().top)
  const aboveDock = (b) => b.screen[1] > 120 && b.screen[1] < dockTop - 30 && b.screen[0] > 30 && b.screen[0] < 380
  // Prefer bodies at rest: with friction 0 and bounce 1 still applied, a sliding body can move out
  // from under the finger before the touch lands. Try the three stillest, each from a fresh snapshot,
  // so a systematic framing error still fails every attempt.
  const bodySpeed = (b) => Math.hypot(...b.vel)
  const dockTried = []
  let dockGrabbed = false
  for (let attempt = 0; attempt < 3 && !dockGrabbed; attempt++) {
    s = await snap()
    const vb = s.bodies.filter((b) => aboveDock(b) && !dockTried.includes(b.id)).sort((a, b) => Number(b.sleeping) - Number(a.sleeping) || bodySpeed(a) - bodySpeed(b))[0]
    if (!vb) break
    dockTried.push(vb.id)
    await touch('touchStart', vb.screen[0], vb.screen[1])
    await sleep(60)
    dockGrabbed = (await snap()).dragging
    await touch('touchEnd', 0, 0)
    await sleep(100)
  }
  check('grab works with dock open (framed view)', dockGrabbed, dockTried.length ? `attempts ${dockTried.length}` : 'no visible body above dock')
  await closeDrawer()
  await sleep(300)

  // ---- Clear all ----
  await page.tap('button[aria-label="Clear all bodies"]')
  await sleep(120)
  await page.screenshot({ path: path.join(OUT, '09-clear-flash.png') })
  s = await snap()
  check('Clear All empties the arena', s.bodies.length === 0)
  const clearLabel = await page.locator('button[aria-label="Clear all bodies"]').innerText()
  check('Clear button shows confirmation', /cleared/i.test(clearLabel), clearLabel)
  await sleep(1200)


  // =====================================================================
  // Phase 2
  // =====================================================================
  // Keep synthetic strokes on screen (a shape near a wall can project close to the edge).
  const vw = await page.evaluate(() => window.innerWidth)
  const cx_ = (x) => Math.min(vw - 4, Math.max(4, x))
  const swipe = async (x0, y0, x1, y1, steps = 12) => {
    x0 = cx_(x0)
    x1 = cx_(x1)
    await touch('touchStart', x0, y0)
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps)
      await sleep(16)
    }
    await touch('touchEnd', 0, 0)
  }
  const waitFor = async (pred, timeoutMs) => {
    const t0 = Date.now()
    let snapNow = await snap()
    while (!pred(snapNow) && Date.now() - t0 < timeoutMs) {
      await sleep(250)
      snapNow = await snap()
    }
    return { s: snapNow, ms: Date.now() - t0 }
  }
  const inArena = (b) => b.pos.every(Number.isFinite) && Math.abs(b.pos[0]) < 4.2 && Math.abs(b.pos[2]) < 4.2 && b.pos[1] > -0.2 && b.pos[1] < 8.2
  const vibs = () => page.evaluate(() => window.__vib.map((v) => ({ p: v.p, t: v.t })))
  const resetVib = () => page.evaluate(() => (window.__vib.length = 0))

  // Back to default materials (Phase 1 left the arena on frictionless "superball" settings).
  await openDrawer('environment')
  await page.locator('#restitution').fill('0.35')
  await page.locator('#friction').fill('0.6')
  await closeDrawer()
  await sleep(300)

  // ---- 1. Laser slice: a swipe bisects a cube into two rigid bodies ----
  await page.tap('button[role="radio"]:has-text("Grab")')
  await page.tap('button[aria-label="Spawn Cube"]')
  let w = await waitFor((x) => x.bodies.length === 1 && x.bodies[0].sleeping, 15000)
  const parent = w.s.bodies[0]
  await page.tap('button[role="radio"]:has-text("Slice")')
  await sleep(250)
  s = await snap()
  check('slice: Slice tool selectable from the bottom deck', s.mode === 'slice')
  await resetVib()
  const [px, py] = parent.screen
  const sx0 = cx_(px - 120)
  const sx1 = cx_(px + 120)
  await touch('touchStart', sx0, py - 25)
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', sx0 + ((sx1 - sx0) * i) / 12, py - 25 + (i * 25) / 12)
    await sleep(16)
  }
  await page.screenshot({ path: path.join(OUT, '20-laser-mid-swipe.png') })
  for (let i = 7; i <= 12; i++) {
    await touch('touchMove', sx0 + ((sx1 - sx0) * i) / 12, py - 25 + (i * 25) / 12)
    await sleep(16)
  }
  await touch('touchEnd', 0, 0)
  await sleep(350)
  s = await snap()
  const halves = s.bodies
  check(
    'slice: swipe bisects the cube into two rigid bodies',
    halves.length === 2 && halves.every((b) => b.isSliced && b.form === 'box'),
    halves.map((b) => `${b.form}${b.isSliced ? '*' : ''}`).join(','),
  )
  const massSum = halves.reduce((a, b) => a + b.mass, 0)
  check('slice: halves split the parent mass', Math.abs(massSum - parent.mass) < 1e-3, `${parent.mass.toFixed(3)} → ${halves.map((b) => b.mass.toFixed(3)).join(' + ')}`)
  check('slice: 15 ms haptic on the severed object', (await vibs()).some((v) => v.p === 15))
  check('slice: tool releases the touch (camera controls back)', !s.slicing && s.controlsEnabled)
  await page.screenshot({ path: path.join(OUT, '21-sliced-cube.png') })
  await sleep(1500)
  s = await snap()
  for (const h of s.bodies) {
    await swipe(h.screen[0] - 90, h.screen[1] + 5, h.screen[0] + 90, h.screen[1] - 5, 10)
    await sleep(150)
  }
  s = await snap()
  check('slice: sliced halves cannot be sliced again', s.bodies.length === 2, `${s.bodies.length} bodies`)

  // Sphere → hemispheres, cylinder → halves, in one stroke.
  await page.tap('button[aria-label="Clear all bodies"]')
  w = await waitFor((x) => x.bodies.length === 0, 1500)
  check('Clear All right after slicing swipes (tap not swallowed)', w.s.bodies.length === 0, `bodies=${w.s.bodies.length}`)
  await page.evaluate(() => {
    window.__playground.debugSpawnAt('sphere', -1.2, 0.5, 0)
    window.__playground.debugSpawnAt('cylinder', 1.2, 0.6, 0)
  })
  await sleep(1200)
  s = await snap()
  const a0 = s.bodies[0].screen
  const a1 = s.bodies[1].screen
  await swipe(a0[0] - 70, a0[1] - 4, a1[0] + 70, a1[1] + 4, 16)
  await sleep(400)
  s = await snap()
  const forms = s.bodies.map((b) => b.form).sort().join(',')
  check('slice: sphere → 2 hemispheres, cylinder → 2 convex halves', s.bodies.length === 4 && s.bodies.filter((b) => b.form === 'hemisphere').length === 2 && s.bodies.every((b) => b.isSliced), forms)
  check('slice: bodies stay finite and inside the arena', s.bodies.every(inArena))
  await page.screenshot({ path: path.join(OUT, '22-sliced-sphere-cylinder.png') })

  // ---- 2. High-altitude drop fractures into debris, which then despawns ----
  await page.tap('button[aria-label="Clear all bodies"]')
  await page.tap('button[role="radio"]:has-text("Grab")')
  await sleep(300)
  await page.tap('button[aria-label="Spawn Cube"]')
  w = await waitFor((x) => x.bodies.length === 1 && x.bodies[0].sleeping, 15000)
  check('fracture: a normal spawn landing does not shatter (spawn grace)', w.s.bodies.length === 1 && !w.s.bodies[0].isDebris)
  const drop = w.s.bodies[0]
  let [gx, gy] = drop.screen
  await touch('touchStart', gx, gy)
  for (let i = 1; i <= 40; i++) {
    gy -= 14
    await touch('touchMove', gx, gy)
    await sleep(16)
  }
  await sleep(400) // hold still at the ceiling so the release throws nothing
  s = await snap()
  const liftY = s.bodies[0].pos[1]
  await touch('touchEnd', 0, 0)
  w = await waitFor((x) => x.bodies.some((b) => b.isDebris), 6000)
  const debris = w.s.bodies.filter((b) => b.isDebris)
  check(
    'fracture: drop from the ceiling shatters into 4–6 debris',
    debris.length >= 4 && debris.length <= 6 && w.s.bodies.length === debris.length,
    `lifted to y=${liftY.toFixed(2)}, ${debris.length} debris, peak impact ${Math.max(0, ...w.s.impacts.map((i) => i.energyPerKg)).toFixed(1)} J/kg`,
  )
  // ActiveEvents bits: 1 = collision start / stop (heat conduction), 2 = contact forces (impacts).
  check('fracture: debris have contact-force events disabled but keep collision start / stop (they conduct heat)', debris.every((b) => (b.activeEvents & 2) === 0 && (b.activeEvents & 1) === 1), JSON.stringify(debris.map((b) => b.activeEvents)))
  check('fracture: debris carry the parent mass', Math.abs(debris.reduce((a, b) => a + b.mass, 0) - drop.mass) < 1e-3)
  await sleep(120)
  await page.screenshot({ path: path.join(OUT, '23-shattered.png') })
  const hudDebris = await page.locator('header [aria-label*="debris"]').count()
  check('fracture: HUD shows debris count', hudDebris === 1)
  const simAtShatter = w.s.simTime
  w = await waitFor((x) => x.bodies.length === 0, 30000)
  check('fracture: resting debris fade out and despawn', w.s.bodies.length === 0, `after ${(w.s.simTime - simAtShatter).toFixed(1)} s sim`)

  // Destructible toggle off: the same drop survives.
  await openDrawer('forces')
  await page.tap('button[aria-label="Destructible objects"]')
  await closeDrawer()
  await sleep(300)
  await page.evaluate(() => window.__playground.debugSpawnAt('cube', 0, 7.2, 0))
  await sleep(2500)
  s = await snap()
  check('fracture: Destructible Off — high drop does not shatter', !s.destructible && s.bodies.length === 1 && !s.bodies[0].isDebris)
  await openDrawer('forces')
  await page.tap('button[aria-label="Destructible objects"]')
  await closeDrawer()
  await page.tap('button[aria-label="Clear all bodies"]')
  await sleep(400)

  // ---- 3. Black hole: pulls bodies in, nothing exceeds the speed clamp ----
  await page.evaluate(() => {
    const e = window.__playground
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2
      e.debugSpawnAt(['cube', 'sphere', 'cylinder'][i % 3], Math.cos(a) * 2.9, 0.65, Math.sin(a) * 2.9)
    }
  })
  await sleep(1500)
  await openDrawer('forces')
  await sleep(300)
  await page.tap('button[role="radio"]:has-text("Black hole")')
  await sleep(400)
  s = await snap()
  check('black hole: choosing it arms placement and closes the dock', s.armedSingularity === 'blackhole' && !s.singularity)
  const [cx, cy] = await page.evaluate(() => window.__playground.debugProject(0, 2.4, 0))
  await touch('touchStart', cx, cy)
  await touch('touchEnd', 0, 0)
  await sleep(100)
  s = await snap()
  check('black hole: tap places exactly one singularity', s.singularity?.type === 'blackhole' && Math.hypot(s.singularity.pos[0], s.singularity.pos[2]) < 0.5, JSON.stringify(s.singularity?.pos.map((v) => +v.toFixed(2))))
  const centre = s.singularity.pos
  const meanDist = (x) => x.bodies.reduce((acc, b) => acc + Math.hypot(b.pos[0] - centre[0], b.pos[1] - centre[1], b.pos[2] - centre[2]), 0) / Math.max(1, x.bodies.length)
  const d0 = meanDist(s)
  const bhT0 = s.simTime
  let maxSeen = 0
  let allInside = true
  let dMin = d0
  // 4 s of simulation time (a slow frame caps its substeps, so wall-clock time can run
  // ahead). The bodies plunge in within ~1.2 s (mean distance ~1 m), then swirl around the
  // core, their mean distance wandering slowly (~1.2–2 m): so check that the pull brings them
  // in, and that the swirl still holds them at the end, rather than one moment of the swirl.
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    const x = await snap()
    for (const b of x.bodies) maxSeen = Math.max(maxSeen, Math.hypot(...b.vel))
    allInside = allInside && x.bodies.every(inArena)
    dMin = Math.min(dMin, meanDist(x))
    if (x.simTime - bhT0 >= 4) break
  }
  s = await snap()
  const d1 = meanDist(s)
  check('black hole: pulls bodies toward its centre (and the swirl holds them)', dMin < d0 * 0.6 && d1 < d0 * 0.75, `mean distance ${d0.toFixed(2)} → ${dMin.toFixed(2)} at the closest → ${d1.toFixed(2)} m after ${(s.simTime - bhT0).toFixed(1)} s sim`)
  check('black hole: no body exceeds the 12 m/s escape clamp', maxSeen <= 12.05 && s.fieldMaxSpeed <= 12.0001, `max sampled ${maxSeen.toFixed(2)} m/s, engine max ${s.fieldMaxSpeed.toFixed(2)}`)
  check('black hole: everything stays inside the arena', allInside)
  await page.screenshot({ path: path.join(OUT, '24-black-hole.png') })

  // Drag to move.
  let [hx, hy] = s.singularity.screen
  await swipe(hx, hy, hx + 60, hy + 30, 6)
  await sleep(200)
  s = await snap()
  check('singularity: drag the core to move it', s.singularity && Math.hypot(s.singularity.pos[0] - centre[0], s.singularity.pos[2] - centre[2]) > 0.3, JSON.stringify(s.singularity?.pos.map((v) => +v.toFixed(2))))

  // Put it back in the middle and let it gather the bodies, then switch to repulsor in place.
  await page.evaluate(() => {
    const e = window.__playground
    e.singularity.pos.set(0, 2.4, 0)
    e.singularityFx.setPosition(e.singularity.pos)
  })
  await sleep(2000)
  // Switch to repulsor in place: bodies are flung outward. The baseline is taken
  // before the switch: the repulsor starts pushing the moment it's chosen, while
  // the drawer is still closing.
  const meanFrom = (x, c) => x.bodies.reduce((acc, b) => acc + Math.hypot(b.pos[0] - c[0], b.pos[1] - c[1], b.pos[2] - c[2]), 0) / Math.max(1, x.bodies.length)
  const gathered = await snap()
  const rc = gathered.singularity.pos
  const r0 = meanFrom(gathered, rc)
  await openDrawer('forces')
  await sleep(300)
  await page.tap('button[role="radio"]:has-text("Repulsor")')
  await closeDrawer()
  let repMax = 0
  for (let i = 0; i < 10; i++) {
    await sleep(250)
    const x = await snap()
    for (const b of x.bodies) repMax = Math.max(repMax, Math.hypot(...b.vel))
  }
  s = await snap()
  const r1 = meanFrom(s, rc)
  check('repulsor: replaces the black hole (max one) and flings bodies outward', s.singularity?.type === 'repulsor' && r1 > r0 + 0.5, `mean distance ${r0.toFixed(2)} → ${r1.toFixed(2)} m, max speed ${repMax.toFixed(2)}`)
  await page.screenshot({ path: path.join(OUT, '25-repulsor.png') })
  ;[hx, hy] = s.singularity.screen
  await touch('touchStart', hx, hy)
  await sleep(60)
  await touch('touchEnd', 0, 0)
  await sleep(200)
  s = await snap()
  check('singularity: tapping the core dismisses it', s.singularity === null && s.armedSingularity === null)

  // ---- 4. Nitro: a row of 3 detonates as a staggered chain reaction ----
  await page.tap('button[aria-label="Clear all bodies"]')
  await sleep(400)
  await page.tap('button[aria-label="Spawn Nitro"]')
  w = await waitFor((x) => x.bodies.length === 1 && x.bodies[0].sleeping, 15000)
  check('nitro: spawns from the toolbar and survives its landing', w.s.bodies.length === 1 && w.s.bodies[0].isNitro && w.s.detonations.length === 0)
  await page.screenshot({ path: path.join(OUT, '26-nitro.png') })
  await page.tap('button[aria-label="Clear all bodies"]')
  await sleep(400)
  const ids = await page.evaluate(() => [-1.5, 0, 1.5].map((x) => window.__playground.debugSpawnAt('nitro', x, 0.48, 0.6)))
  await sleep(800)
  s = await snap()
  const first = s.bodies.find((b) => b.id === ids[0])
  await resetVib()
  const stepsBefore = s.stepCount
  await page.tap('button[role="radio"]:has-text("Slice")')
  await swipe(first.screen[0], first.screen[1] - 70, first.screen[0] + 6, first.screen[1] + 70, 10)
  await sleep(50)
  await page.screenshot({ path: path.join(OUT, '27-chain-reaction.png') })
  w = await waitFor((x) => x.detonations.length >= 3 && x.pendingDetonations === 0, 8000)
  const log = w.s.detonations
  const gaps = log.slice(1).map((d, i) => (d.time - log[i].time) * 1000)
  check('nitro: laser contact sets off the first block', log.length >= 1 && log[0].id === ids[0])
  check('nitro: chain reaction detonates all 3', log.length === 3, `${log.length} detonations`)
  check(
    'nitro: detonations staggered 60–80 ms apart, never in the same frame',
    gaps.length === 2 && gaps.every((g) => g >= 60 && g <= 80) && new Set(log.map((d) => d.step)).size === log.length,
    `gaps ${gaps.map((g) => g.toFixed(1)).join(', ')} ms`,
  )
  const v = await vibs()
  const booms = v.filter((x) => Array.isArray(x.p) && x.p.join(',') === '40,30,80')
  const boomGap = booms.slice(1).reduce((m, b, i) => Math.min(m, b.t - booms[i].t), Infinity)
  check('nitro: explosion haptic [40,30,80], throttled to ≥200 ms apart', booms.length >= 1 && (booms.length === 1 || boomGap >= 199), `${booms.length} pattern(s) for ${log.length} blasts`)
  await sleep(700)
  s = await snap()
  check('nitro: blast visuals cleared after 500 ms', s.explosionsActive === 0)
  check('nitro: simulation stable afterwards', s.bodies.every(inArena) && s.stepCount > stepsBefore + 60, `${s.stepCount - stepsBefore} steps`)
  check('nitro: physics step within a 60 fps budget', s.stepMs.p95 < 8 && s.stepMs.max < 16.7, `p95 ${s.stepMs.p95.toFixed(2)} ms, max ${s.stepMs.max.toFixed(2)} ms`)

  // Stress: a longer chain inside a crowd of breakables (fractures are rate-limited per step).
  await page.tap('button[aria-label="Clear all bodies"]')
  await sleep(400)
  const crowd = await page.evaluate(() => {
    const e = window.__playground
    const row = []
    for (let i = 0; i < 5; i++) row.push(e.debugSpawnAt('nitro', -2.8 + i * 1.4, 0.48, 0))
    for (let i = 0; i < 40; i++) e.debugSpawnAt(['cube', 'sphere', 'cylinder'][i % 3], -3 + (i % 8) * 0.85, 0.7 + Math.floor(i / 16) * 1.1, i % 16 < 8 ? 1.3 : -1.3)
    return row
  })
  await sleep(1500)
  const sBefore = await snap()
  await page.evaluate((id) => window.__playground.debugDetonate(id), crowd[0])
  w = await waitFor((x) => x.detonations.length >= 5 && x.pendingDetonations === 0, 10000)
  await sleep(1500)
  s = await snap()
  const crowdLog = s.detonations.filter((d) => crowd.includes(d.id))
  const crowdGaps = crowdLog.slice(1).map((d, i) => (d.time - crowdLog[i].time) * 1000)
  check('nitro crowd: 5-block chain rolls through with ≥60 ms spacing', crowdLog.length === 5 && crowdGaps.every((g) => g >= 60), `gaps ${crowdGaps.map((g) => g.toFixed(0)).join(', ')} ms`)
  check('nitro crowd: body cap respected and all bodies finite', s.bodies.length <= 150 && s.bodies.every(inArena), `${sBefore.bodies.length} → ${s.bodies.length} bodies, ${s.bodies.filter((b) => b.isDebris).length} debris`)
  // p95 is the budget that matters for 60 fps; the max only guards against real stalls
  // (a single GC pause in headless software rendering shouldn't fail the run).
  check('nitro crowd: physics step p95 well inside a 60 fps frame, no multi-frame stall', s.stepMs.p95 < 8 && s.stepMs.max < 33, `p95 ${s.stepMs.p95.toFixed(2)} ms, max ${s.stepMs.max.toFixed(2)} ms`)
  await page.screenshot({ path: path.join(OUT, '28-crowd-aftermath.png') })
  await page.tap('button[aria-label="Clear all bodies"]')
  await page.tap('button[role="radio"]:has-text("Grab")')
  await sleep(400)


  // =====================================================================
  // Phase 3A: audio, tremor, palettes, freeze, taxidermy, photo, HUD
  // =====================================================================
  const aud = () =>
    page.evaluate(() => ({
      state: window.__audio.state,
      muted: window.__audio.muted,
      stats: { ...window.__audio.stats },
      compressor: window.__audio.hasCompressor,
      log: window.__audio.log.slice(-60),
    }))
  const clearArena = async () => {
    await page.tap('button[aria-label="Clear all bodies"]')
    await sleep(400)
  }
  // Photo / frame analysis in the page: PNG signature, decoded size and pixel variety.
  const analysePng = (srcExpr) =>
    page.evaluate(async (srcExpr) => {
      const blob = srcExpr === 'engine' ? await window.__playground.capturePhoto() : await (await fetch(document.querySelector(srcExpr).src)).blob()
      if (!blob) return null
      const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
      const bmp = await createImageBitmap(blob)
      const oc = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = oc.getContext('2d')
      ctx.drawImage(bmp, 0, 0)
      const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data
      let n = 0, sum = 0, sum2 = 0, dark = 0
      for (let y = 0; y < bmp.height; y += 9) for (let x = 0; x < bmp.width; x += 9) {
        const i = (y * bmp.width + x) * 4
        const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
        n++; sum += l; sum2 += l * l; if (l < 6) dark++
      }
      const mean = sum / n
      const canvas = document.querySelector('canvas.playground-canvas')
      return {
        type: blob.type, size: blob.size,
        signature: Array.from(head).join(','),
        width: bmp.width, height: bmp.height, canvasW: canvas.width, canvasH: canvas.height,
        mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), darkFrac: dark / n,
      }
    }, srcExpr)
  const PNG_SIG = '137,80,78,71,13,10,26,10'

  await closeDrawer()
  await page.tap('button[role="radio"]:has-text("Grab")')
  await clearArena()

  // ---- 1. Audio manager ----
  let a = await aud()
  check('audio: AudioContext created on first touch, running, with master compressor', a.state === 'running' && a.compressor, `state=${a.state}`)
  await page.evaluate(() => (window.__audio.log.length = 0))
  await page.evaluate(() => window.__playground.debugSpawnAt('cube', 0, 6, 0))
  await sleep(2600)
  a = await aud()
  const coll = a.log.filter((e) => e.kind === 'collision')
  const pent = (f) => [0, 2, 4, 7, 9].includes(((Math.round(12 * Math.log2(f / 130.81)) % 12) + 12) % 12)
  check('audio: a dropped cube produces voiced collision tones on the pentatonic scale', coll.length >= 1 && coll.every((e) => e.voiced && pent(e.freq)), coll.map((e) => `${e.value.toFixed(1)}N·s→${e.freq.toFixed(0)}Hz`).join(' '))
  const pitch = await page.evaluate(async () => {
    const A = window.__audio
    A.collision(30, 1.2, 'cube')
    const heavy = A.log[A.log.length - 1]
    await new Promise((r) => setTimeout(r, 60))
    A.collision(1.2, 0.15, 'cube')
    const light = A.log[A.log.length - 1]
    return { heavy: heavy.freq, light: light.freq }
  })
  check('audio: heavy hits are lower-pitched than light hits', pitch.heavy < 262 && pitch.light > 500, `heavy ${pitch.heavy.toFixed(0)} Hz, light ${pitch.light.toFixed(0)} Hz`)
  const flood = await page.evaluate(() => {
    const A = window.__audio
    const stolenBefore = A.stats.voicesStolen
    let maxActive = 0
    for (let i = 0; i < 30; i++) {
      A.explosion(i % 4)
      maxActive = Math.max(maxActive, A.stats.activeVoices)
    }
    return { maxActive, stolen: A.stats.voicesStolen - stolenBefore }
  })
  check('audio: polyphony capped at 8 voices with LRU stealing', flood.maxActive <= 8 && flood.stolen >= 22, `max active ${flood.maxActive}, stolen ${flood.stolen}`)
  await sleep(1800)
  a = await aud()
  check('audio: every transient node is disconnected after it ends (no graph leak)', a.stats.activeVoices === 0 && a.stats.nodesCreated === a.stats.nodesDisconnected, `created ${a.stats.nodesCreated}, disconnected ${a.stats.nodesDisconnected}`)
  await page.tap('button[aria-label="Mute sound"]')
  await sleep(150)
  const muteState = await page.evaluate(async () => {
    const A = window.__audio
    await new Promise((r) => setTimeout(r, 60))
    A.collision(12, 1, 'cube')
    return { muted: A.muted, stored: localStorage.getItem('pp.muted'), voiced: A.log[A.log.length - 1].voiced, pressed: document.querySelector('button[aria-label="Mute sound"]').getAttribute('aria-pressed') }
  })
  check('audio: Mute silences new sounds and persists in localStorage', muteState.muted && muteState.stored === 'true' && !muteState.voiced && muteState.pressed === 'true', JSON.stringify(muteState))
  await page.tap('button[aria-label="Mute sound"]')
  await sleep(150)
  const unmute = await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 60))
    window.__audio.collision(12, 1, 'cube')
    return { stored: localStorage.getItem('pp.muted'), voiced: window.__audio.log[window.__audio.log.length - 1].voiced }
  })
  check('audio: Unmute restores sound', unmute.stored === 'false' && unmute.voiced, JSON.stringify(unmute))

  // ---- 2. Tremor ----
  await clearArena()
  await page.evaluate(() => {
    for (let i = 0; i < 8; i++) window.__playground.debugSpawnAt(['cube', 'sphere', 'cylinder'][i % 3], -2.4 + (i % 4) * 1.6, 0.65, i < 4 ? -1 : 1)
  })
  w = await waitFor((x) => x.bodies.length === 8 && x.bodies.every((b) => b.sleeping), 15000)
  check('tremor: setup — 8 bodies resting asleep', w.s.bodies.every((b) => b.sleeping))
  await page.evaluate(() => {
    const proto = Object.getPrototypeOf(window.__playground.alive[0].body)
    window.__wakeCount = 0
    window.__origWake = proto.wakeUp
    proto.wakeUp = function () {
      window.__wakeCount++
      return window.__origWake.call(this)
    }
  })
  await resetVib()
  await openDrawer('forces')
  const simBefore = (await snap()).simTime
  await page.tap('button[aria-label="Tremor"]')
  s = await snap()
  const wakes = await page.evaluate(() => window.__wakeCount)
  check('tremor: button wakes every body (body.wakeUp) before shaking', s.tremor !== null && s.tremorWoken === 8 && wakes >= 8 && s.bodies.every((b) => !b.sleeping), `woken ${s.tremorWoken}, wakeUp calls ${wakes}`)
  let maxGx = 0
  for (let i = 0; i < 8; i++) {
    await sleep(70)
    const x = await snap()
    maxGx = Math.max(maxGx, Math.abs(x.worldGravity[0]))
  }
  check('tremor: horizontal gravity oscillates (|g_x| up to ~6 m/s²)', maxGx > 2 && maxGx <= 6.01, `max |g_x| ${maxGx.toFixed(2)}`)
  w = await waitFor((x) => x.tremor === null, 6000)
  const tremorSim = w.s.lastTremor && w.s.lastTremor.end !== null ? w.s.lastTremor.end - w.s.lastTremor.start : Infinity
  void simBefore
  check('tremor: settles within 1.5 s and restores gravity', w.s.tremor === null && tremorSim <= 1.5 && w.s.worldGravity[0] === 0 && w.s.worldGravity[2] === 0 && Math.abs(w.s.worldGravity[1] + 9.81) < 1e-6, `${tremorSim.toFixed(2)} s sim, g=${w.s.worldGravity.map((v) => v.toFixed(2))}`)
  const tv = await vibs()
  check('tremor: haptic pattern [40,60,40,80,50] repeated', tv.some((v) => Array.isArray(v.p) && v.p.slice(0, 5).join(',') === '40,60,40,80,50' && v.p.length > 5))
  check('tremor: rumble synth plays', (await aud()).log.some((e) => e.kind === 'tremor' && e.voiced))
  await page.evaluate(() => (Object.getPrototypeOf(window.__playground.alive[0].body).wakeUp = window.__origWake))
  await closeDrawer()
  await sleep(300)
  await page.evaluate(() => window.dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x: 24, y: 3, z: 0 }, interval: 16 })))
  s = await snap()
  check('tremor: a >18 m/s² shake (devicemotion) also triggers it', s.tremor !== null)
  await waitFor((x) => x.tremor === null, 6000)

  // ---- 3. Palettes ----
  const vBefore = (await snap()).instanceColorVersions
  await openDrawer('environment')
  await page.tap('button[aria-label="Neon Synth theme"]')
  await sleep(400)
  s = await snap()
  const neon = await page.evaluate(() => ({
    shapes: ['#ff2bd6', '#2de2ff', '#b6ff2e', '#9b5cff', '#ff7a2f', '#ffe14d', '#3dffb1', '#ff4f7a'],
    dataTheme: document.documentElement.dataset.theme,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--color-neon').trim(),
  }))
  const bumped = ['cube', 'sphere', 'cylinder'].every((t) => s.instanceColorVersions[t] > vBefore[t])
  const recoloured = s.bodies.filter((b) => !b.isNitro && !b.isDebris).every((b) => b.color === neon.shapes[b.colorIndex % 8])
  check('palette: switching theme rewrites instance colours (instanceColor.needsUpdate)', s.theme === 'neon' && bumped && recoloured, `versions ${JSON.stringify(vBefore)} → ${JSON.stringify(s.instanceColorVersions)}`)
  check('palette: UI accent follows the theme', neon.dataTheme === 'neon' && neon.accent.toLowerCase() === '#ff3ddc', `${neon.dataTheme} ${neon.accent}`)
  const neonShot = await analysePng('engine')
  check('palette: arena still renders after the switch (non-blank frame)', neonShot && neonShot.std > 8 && neonShot.darkFrac < 0.95, neonShot && `std ${neonShot.std.toFixed(1)}, mean ${neonShot.mean.toFixed(0)}`)
  await page.screenshot({ path: path.join(OUT, '30-theme-neon.png') })
  for (const t of ['Pastel Clay', 'Blueprint', 'Industrial']) {
    await page.tap(`button[aria-label="${t} theme"]`)
    await sleep(250)
  }
  check('palette: theme choice persists', (await page.evaluate(() => localStorage.getItem('pp.theme'))) === '"industrial"')
  await closeDrawer()

  // ---- 4. Freeze ----
  await page.evaluate(() => {
    const e = window.__playground
    e.placeSingularity('blackhole', e.camera.position.clone().set(0, 2.4, 0))
  })
  await sleep(300)
  check('freeze: setup — black-hole drone playing', (await aud()).stats.droneActive)
  await page.tap('button[aria-label="Freeze physics"]')
  await sleep(100)
  s = await snap()
  a = await aud()
  const frozenStep = s.stepCount
  check('freeze: HUD toggle freezes and silences voices + drone', s.frozen && a.stats.activeVoices === 0 && !a.stats.droneActive)
  await sleep(900)
  const s2f = await snap()
  check('freeze: world.step() suspended while the render loop keeps running', s2f.stepCount === frozenStep && s2f.fps > 0, `steps ${frozenStep} → ${s2f.stepCount}, fps ${s2f.fps}`)
  const camF = s2f.camera
  const fb = s2f.bodies[0]
  await swipe(fb.screen[0], fb.screen[1], fb.screen[0] + 140, fb.screen[1] + 10, 10)
  await sleep(500)
  const s3f = await snap()
  check('freeze: OrbitControls stay responsive (swipe orbits, no grab)', !s3f.dragging && JSON.stringify(s3f.camera) !== JSON.stringify(camF) && s3f.stepCount === frozenStep)
  await page.tap('button[aria-label="Freeze physics"]')
  await sleep(600)
  s = await snap()
  check('freeze: unfreeze resumes stepping and the drone', !s.frozen && s.stepCount > frozenStep + 10 && (await aud()).stats.droneActive)
  await page.evaluate(() => window.__playground.setSingularity(null))
  await sleep(200)
  check('freeze: dismissing the singularity stops its drone', !(await aud()).stats.droneActive)
  await page.evaluate(() => window.__playground.resetCamera())

  // ---- 5. Save / load (digital taxidermy) ----
  await clearArena()
  await page.evaluate(() => {
    const e = window.__playground
    e.debugSpawnAt('cube', 0, 0.48, 0)
    e.debugSpawnAt('sphere', -2, 0.5, 0.5)
    e.debugSpawnAt('cylinder', 2, 0.6, 0.5)
  })
  await sleep(1500)
  await page.tap('button[role="radio"]:has-text("Slice")')
  s = await snap()
  const cubeB = s.bodies.find((b) => b.form === 'cube')
  await swipe(cubeB.screen[0] - 60, cubeB.screen[1] - 70, cubeB.screen[0] + 8, cubeB.screen[1] + 70, 12)
  await page.tap('button[role="radio"]:has-text("Grab")')
  await page.evaluate(() => {
    const e = window.__playground
    e.fracture(e.alive.find((o) => o.form.type === 'sphere'))
  })
  await sleep(300)
  s = await snap()
  const liveCount = s.bodies.filter((b) => !b.isDebris).length
  check('save: setup — two sliced halves, a cylinder and live debris', s.bodies.filter((b) => b.isSliced).length === 2 && s.bodies.some((b) => b.isDebris), s.bodies.map((b) => b.form).join(','))
  await openDrawer('tools')
  await page.tap('button[aria-label="Save to slot 1"]')
  await sleep(200)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pp.scene.1')))
  const keysOk = saved.bodies.every((b) => ['type', 'dimensions', 'scale', 'isSliced', 'position', 'rotation', 'colorIndex'].every((k) => k in b))
  const halvesSaved = saved.bodies.filter((b) => b.isSliced)
  check('save: debris excluded, only permanent shapes serialised', saved.bodies.length === liveCount && !saved.bodies.some((b) => b.type === 'shard'), `${saved.bodies.length} saved of ${s.bodies.length} live (${s.bodies.length - liveCount} debris)`)
  check('save: payload records type, dimensions, scale, isSliced, position, rotation, colorIndex', keysOk)
  check('save: sliced halves keep their cut dimensions', halvesSaved.length === 2 && halvesSaved.every((b) => b.type === 'box' && Math.min(...b.dimensions) < 0.47), JSON.stringify(halvesSaved.map((b) => b.dimensions.map((d) => +d.toFixed(3)))))
  const metaText = await page.locator('[data-testid="slot-1-meta"]').innerText()
  check('save: slot list shows the saved scene', /3 shapes/.test(metaText), metaText)
  await closeDrawer()
  await clearArena()
  await openDrawer('tools')
  await page.tap('button[aria-label="Load slot 1"]')
  await sleep(400)
  s = await snap()
  const match = saved.bodies.every((sb) =>
    s.bodies.some((b) => b.form === sb.type && b.isSliced === sb.isSliced && b.dims.every((d, i) => Math.abs(d - sb.dimensions[i]) < 1e-6) && b.pos.every((p, i) => Math.abs(p - sb.position[i]) < 1e-4)),
  )
  check('load: restores the same shapes, cut geometry and positions', s.bodies.length === saved.bodies.length && match)
  check('load: restored frozen with zero velocity', s.frozen && s.bodies.every((b) => Math.hypot(...b.vel) < 1e-6))
  await page.tap('button[aria-label="Freeze physics"]')
  await sleep(1200)
  s = await snap()
  check('load: stays stable after unfreezing', s.bodies.length === saved.bodies.length && s.bodies.every(inArena) && s.bodies.every((b) => Math.hypot(...b.vel) < 1.5) && s.bodies.filter((b) => b.isSliced).length === 2)

  // ---- 6. Photo mode ----
  await openDrawer('tools')
  await page.tap('button[aria-label="Take snapshot"]')
  await page.waitForSelector('[role="dialog"][aria-label="Snapshot preview"] img', { timeout: 5000 })
  await sleep(300)
  await page.screenshot({ path: path.join(OUT, '31-photo-modal.png') })
  const shot = await analysePng('[data-testid="snapshot-image"]')
  check('photo: produces a valid PNG blob', shot && shot.type === 'image/png' && shot.signature === PNG_SIG && shot.size > 20000, shot && `${(shot.size / 1024).toFixed(0)} KB ${shot.width}×${shot.height}`)
  check('photo: full-resolution, non-blank, non-black frame', shot && shot.width === shot.canvasW && shot.height === shot.canvasH && shot.std > 8 && shot.darkFrac < 0.9, shot && `std ${shot.std.toFixed(1)}, dark ${(shot.darkFrac * 100).toFixed(0)}%`)
  check('photo: preview offers a PNG download', (await page.getAttribute('[role="dialog"] a[download]', 'download'))?.endsWith('.png'))
  await page.tap('button[aria-label="Close snapshot"]')
  await sleep(200)
  check('photo: preview closes', (await page.locator('[role="dialog"][aria-label="Snapshot preview"]').count()) === 0)
  await closeDrawer()
  await clearArena()

  // =====================================================================
  // Pass 3B-A: Puzzle Mode foundation
  // =====================================================================
  const slotsNow = () => page.evaluate(() => [1, 2, 3].map((i) => localStorage.getItem(`pp.scene.${i}`)))
  const near = (a, b, eps) => a.every((v, i) => Math.abs(v - b[i]) < eps)

  // ---- 1. Stash / restore round-trip (sliced pair; tremor + black hole cleaned up on entry) ----
  // Non-default sandbox settings to prove they're recorded and put back.
  await openDrawer('forces')
  await page.tap('#settings-drawer button[role="radio"]:has-text("Moon")')
  await openDrawer('environment')
  await page.locator('#restitution').fill('0.8')
  await page.locator('#friction').fill('0.2')
  await closeDrawer()
  await page.evaluate(() => {
    const e = window.__playground
    e.debugSpawnAt('cube', 0, 0.48, 0.6)
    e.debugSpawnAt('cylinder', 2.2, 0.6, 1.2)
    e.debugSpawnAt('sphere', -2.2, 0.5, 1.2)
  })
  await sleep(2500)
  await page.tap('button[role="radio"]:has-text("Slice")')
  s = await snap()
  const pzCube = s.bodies.find((b) => b.form === 'cube')
  await swipe(pzCube.screen[0] - 60, pzCube.screen[1] - 70, pzCube.screen[0] + 8, pzCube.screen[1] + 70, 12)
  await page.tap('button[role="radio"]:has-text("Grab")')
  await sleep(1200)
  await page.evaluate(() => {
    const e = window.__playground
    e.fracture(e.alive.find((o) => o.form.type === 'sphere'))
  })
  await sleep(150)
  s = await snap()
  const slotsBefore = await slotsNow()
  check('puzzle setup: sandbox has a sliced pair, a cylinder and live debris', s.bodies.filter((b) => b.isSliced).length === 2 && s.bodies.some((b) => b.isDebris) && s.bodies.some((b) => b.form === 'cylinder'), s.bodies.map((b) => b.form).join(','))
  // Active black hole (far corner, high) and an active tremor at the moment of entry.
  await page.evaluate(() => {
    const e = window.__playground
    e.setSingularity('blackhole')
    e.placeSingularity('blackhole', e.camera.position.clone().set(-3, 6.5, -3))
  })
  await sleep(250)
  await page.evaluate(() => {
    window.__audio.log.length = 0
    window.__playground.triggerTremor()
  })
  s = await snap()
  check('puzzle setup: tremor shaking and black-hole drone playing', s.tremor !== null && s.singularity?.type === 'blackhole' && (await aud()).stats.droneActive)
  await page.tap('button[aria-label="Puzzle mode"]')
  await sleep(120)
  s = await snap()
  a = await aud()
  const stash = await page.evaluate(() => window.__playground.stash && JSON.parse(JSON.stringify(window.__playground.stash)))
  check('puzzle entry: switch enters Puzzle mode (no bounce back to Sandbox)', s.puzzle !== null && (await page.getAttribute('button[aria-label="Puzzle mode"]', 'aria-checked')) === 'true' && (await page.evaluate(() => document.documentElement.dataset.game)) === 'puzzle')
  check('puzzle entry: tremor stopped, horizontal gravity restored', s.tremor === null && s.lastTremor?.end !== null && s.worldGravity[0] === 0 && s.worldGravity[2] === 0, `g=${s.worldGravity.map((v) => v.toFixed(2))}`)
  check('puzzle entry: black hole dismissed and its drone faded out (not cut)', s.singularity === null && !a.stats.droneActive && a.log.some((e) => e.kind === 'drone-stop' && e.value === 0))
  check('puzzle entry: unfrozen, gravity locked to Earth, puzzle materials', !s.frozen && Math.abs(s.gravity + 9.81) < 1e-6 && Math.abs(s.worldGravity[1] + 9.81) < 1e-6 && Math.abs(s.restitution - 0.3) < 1e-6 && Math.abs(s.friction - 0.7) < 1e-6, `g ${s.gravity} e ${s.restitution} µ ${s.friction}`)
  check('puzzle entry: stash holds the sandbox in memory — debris skipped, sliced sizes kept', stash && stash.scene.bodies.length === 3 && !stash.scene.bodies.some((b) => b.type === 'shard') && stash.scene.bodies.filter((b) => b.isSliced && Math.min(...b.dimensions) < 0.47).length === 2 && Math.abs(stash.gravity + 1.62) < 1e-6 && Math.abs(stash.restitution - 0.8) < 1e-6 && Math.abs(stash.friction - 0.2) < 1e-6, stash && `${stash.scene.bodies.length} bodies, g ${stash.gravity}, e ${stash.restitution}, µ ${stash.friction}`)
  check('puzzle entry: sandbox cleared, Level 1 built (3 blocks + red target + ball)', s.puzzle.level === 0 && s.bodies.length === 5 && s.bodies.filter((b) => b.role === 'block').length === 3 && s.bodies.filter((b) => b.role === 'target').length === 1 && s.bodies.filter((b) => b.role === 'ball').length === 1, s.bodies.map((b) => b.role).join(','))
  check('puzzle entry: save slots untouched, user settings untouched', JSON.stringify(await slotsNow()) === JSON.stringify(slotsBefore) && (await page.evaluate(() => [localStorage.getItem('pp.gravity'), localStorage.getItem('pp.restitution'), localStorage.getItem('pp.friction')].join(','))) === '"moon",0.8,0.2')
  await page.screenshot({ path: path.join(OUT, '40-puzzle-entry.png') })

  // ---- 2. Nothing breaks while the tower waits for the shot ----
  const isPiece = (b) => b.role === 'block' || b.role === 'target'
  const blocks0 = s.bodies.filter(isPiece)
  const tower = [...blocks0].sort((x, y) => x.pos[1] - y.pos[1])
  check('puzzle stack: L1 tower of 4 starts asleep on the pedestal, red target on top', blocks0.length === 4 && blocks0.every((b) => b.sleeping) && blocks0.every((b) => Math.abs(b.pos[0]) < 0.05 && Math.abs(b.pos[2] + 1.0) < 0.05) && tower.every((b, i) => i === 0 || Math.abs(b.pos[1] - tower[i - 1].pos[1] - 0.6) < 0.02) && tower[3].role === 'target' && tower[3].color === '#e3342f', JSON.stringify(tower.map((b) => b.pos.map((v) => +v.toFixed(2)))))
  await sleep(3000)
  s = await snap()
  const blocks1 = s.bodies.filter(isPiece)
  check('puzzle stack: 3 s later still 4 intact pieces, no debris, nothing moved', blocks1.length === 4 && !s.bodies.some((b) => b.isDebris) && blocks1.every((b) => near(b.pos, blocks0.find((x) => x.id === b.id).pos, 0.01)) && s.puzzle.shots === 1, JSON.stringify(blocks1.map((b) => b.pos.map((v) => +v.toFixed(3)))))
  const hardHit = await page.evaluate(() => {
    // Wake the tower and slam the top stone block down: it still must not shatter before the first shot.
    const e = window.__playground
    const top = e.alive.filter((o) => o.role === 'block').sort((x, y) => y.currPos.y - x.currPos.y)[0]
    top.body.wakeUp()
    top.body.setLinvel({ x: 0, y: -14, z: 0 }, true)
    return top.id
  })
  await sleep(1500)
  s = await snap()
  check('puzzle stack: unbreakable until the first shot (a 14 m/s slam doesn\'t fracture it)', s.bodies.filter(isPiece).length === 4 && !s.bodies.some((b) => b.isDebris) && s.bodies.some((b) => b.id === hardHit))

  // ---- 3. Locked tools ----
  await page.tap('button[aria-label="Reset puzzle"]')
  await sleep(300)
  const ui = await page.evaluate(() => ({
    spawn: document.querySelectorAll('button[aria-label^="Spawn"]').length,
    touchTools: document.querySelectorAll('[aria-label="Touch tool"]').length,
    forces: document.querySelectorAll('button[aria-label="Forces drawer"]').length,
    clear: document.querySelectorAll('button[aria-label="Clear all bodies"]').length,
    freeze: document.querySelectorAll('button[aria-label="Freeze physics"]').length,
  }))
  check('puzzle locks: spawner, Grab/Slice, Forces, Clear All and Freeze are hidden', Object.values(ui).every((n) => n === 0), JSON.stringify(ui))
  await openDrawer('tools')
  const tools = await page.evaluate(() => ({
    tabs: [...document.querySelectorAll('#settings-drawer [role="tab"]')].map((t) => t.textContent),
    save: [1, 2, 3].map((i) => document.querySelector(`button[aria-label="Save to slot ${i}"]`).disabled),
    load: [1, 2, 3].map((i) => document.querySelector(`button[aria-label="Load slot ${i}"]`).disabled),
  }))
  await page.tap('button[aria-label="Save to slot 2"]', { force: true })
  await page.tap('button[aria-label="Load slot 1"]', { force: true })
  await sleep(250)
  s = await snap()
  check('puzzle locks: Save/Load disabled and inert, no Forces tab', tools.save.every(Boolean) && tools.load.every(Boolean) && !tools.tabs.includes('Forces') && JSON.stringify(await slotsNow()) === JSON.stringify(slotsBefore) && s.bodies.length === 5 && !s.frozen, JSON.stringify(tools))
  await openDrawer('environment')
  const sliders = await page.evaluate(() => ['#restitution', '#friction'].map((q) => document.querySelector(q).disabled))
  check('puzzle locks: bounce / friction sliders disabled', sliders.every(Boolean))
  const engineLocks = await page.evaluate(() => {
    const e = window.__playground
    const n0 = e.alive.length
    e.spawn('cube')
    e.spawn('nitro')
    e.clearAll()
    e.setSingularity('blackhole')
    const quake = e.triggerTremor()
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x: 30, y: 0, z: 0 }, interval: 16 }))
    e.setFrozen(true)
    const loaded = e.loadScene(JSON.parse(localStorage.getItem('pp.scene.1')))
    e.setGravity(0)
    e.setMaterial(1, 0)
    const s = e.debugSnapshot()
    return { n0, n: e.alive.length, quake, loaded, tremor: s.tremor, sing: s.singularity, armed: s.armedSingularity, frozen: s.frozen, g: s.gravity, e: s.restitution, mu: s.friction, stashG: e.stash.gravity }
  })
  check('puzzle locks: spawn, Clear All, singularity, tremor (button + shake), freeze and load are refused', engineLocks.n === engineLocks.n0 && engineLocks.n === 5 && !engineLocks.quake && engineLocks.loaded === 0 && engineLocks.tremor === null && engineLocks.sing === null && engineLocks.armed === null && !engineLocks.frozen, JSON.stringify(engineLocks))
  check('puzzle locks: setting changes while in Puzzle go to the stash, physics stays fixed', Math.abs(engineLocks.g + 9.81) < 1e-6 && Math.abs(engineLocks.e - 0.3) < 1e-6 && Math.abs(engineLocks.mu - 0.7) < 1e-6 && engineLocks.stashG === 0, JSON.stringify(engineLocks))
  await page.evaluate(() => {
    // Put the stashed values back.
    window.__playground.setGravity(-1.62)
    window.__playground.setMaterial(0.8, 0.2)
  })
  // Slice tool can't be used: even with slice mode set, a swipe across the stack only orbits.
  await closeDrawer()
  await page.evaluate(() => window.__playground.setMode('slice'))
  s = await snap()
  const stackTop = s.bodies.filter(isPiece).sort((x, y) => y.pos[1] - x.pos[1])[0]
  const camSlice = s.camera
  await swipe(stackTop.screen[0] - 70, stackTop.screen[1] - 40, stackTop.screen[0] + 70, stackTop.screen[1] + 40, 12)
  await sleep(300)
  s = await snap()
  check('puzzle locks: slicing disabled (a swipe across the stack orbits, cuts nothing)', !s.slicing && !s.bodies.some((b) => b.isSliced) && s.bodies.length === 5 && JSON.stringify(s.camera) !== JSON.stringify(camSlice))
  await page.evaluate(() => {
    window.__playground.setMode('interact')
    window.__playground.resetCamera()
  })
  await sleep(400)
  // Still available: theme, mute, photo, camera orbit.
  await openDrawer('environment')
  await page.tap('button[aria-label="Neon Synth theme"]')
  await sleep(250)
  const themed = (await snap()).theme
  await page.tap('button[aria-label="Industrial theme"]')
  await closeDrawer()
  await page.tap('button[aria-label="Mute sound"]')
  await sleep(100)
  const mutedNow = await page.evaluate(() => window.__audio.muted)
  await page.tap('button[aria-label="Mute sound"]')
  await sleep(100)
  check('puzzle allows: theme switch and mute', themed === 'neon' && mutedNow && !(await page.evaluate(() => window.__audio.muted)))
  await openDrawer('tools')
  await page.tap('button[aria-label="Take snapshot"]')
  await page.waitForSelector('[role="dialog"][aria-label="Snapshot preview"] img', { timeout: 5000 })
  const pzShot = await analysePng('[data-testid="snapshot-image"]')
  check('puzzle allows: photo mode', pzShot && pzShot.signature === PNG_SIG && pzShot.std > 8, pzShot && `${(pzShot.size / 1024).toFixed(0)} KB`)
  await page.tap('button[aria-label="Close snapshot"]')
  await closeDrawer()
  s = await snap()
  const camOrbit = s.camera
  const vwNow = await page.evaluate(() => window.innerWidth)
  await swipe(vwNow * 0.15, 260, vwNow * 0.6, 270, 10)
  await sleep(300)
  s = await snap()
  check('puzzle allows: camera orbit on empty space', JSON.stringify(s.camera) !== JSON.stringify(camOrbit) && !s.puzzle.aiming && s.puzzle.shots === 1)
  await page.evaluate(() => window.__playground.resetCamera())
  await sleep(500)

  // ---- 4. Launcher: drag back, arc, release fires once; Reset reloads ----
  s = await snap()
  const anchorPos = s.puzzle.ball.pos
  const blocksBefore = s.bodies.filter(isPiece)
  const [bx, by] = s.puzzle.ball.screen
  // Where the finger has to go for an 82% pull straight back (the pouch on the aim
  // plane, projected to the screen): a shot that knocks the red block off L1.
  const [qx, qy] = await page.evaluate(([x, y, z]) => window.__playground.debugProject(x, y - 0.6 * 1.4 * 0.82, z + 0.8 * 1.4 * 0.82), anchorPos)
  const camLaunch = s.camera
  await resetVib()
  await page.evaluate(() => (window.__audio.log.length = 0))
  await touch('touchStart', bx, by)
  await sleep(60)
  s = await snap()
  check('launcher: touching the ball starts aiming and disables camera orbit', s.puzzle.aiming && s.puzzle.ballState === 'aiming' && s.controlsEnabled === false)
  const aims = []
  for (let i = 1; i <= 12; i++) {
    await touch('touchMove', bx + ((qx - bx) * i) / 12, by + ((qy - by) * i) / 12)
    await sleep(16)
    // From a third of the way: shorter pulls are inside the 0.25 m dead zone (no aim).
    if (i >= 4 && i % 2 === 0) aims.push((await snap()).puzzle.aim)
  }
  await sleep(150)
  s = await snap()
  const hint = await page.locator('[data-testid="puzzle-hint"]').innerText()
  check('launcher: pulling further down raises the pitch (and the power)', aims.every(Boolean) && aims.every((a, i) => i === 0 || (a.pitchDeg > aims[i - 1].pitchDeg && a.power > aims[i - 1].power)) && aims[aims.length - 1].pitchDeg - aims[0].pitchDeg > 15 && Math.abs(s.puzzle.aim.power - 0.82) < 0.04, aims.map((a) => a && `${(a.power * 100).toFixed(0)}% @ ${a.pitchDeg.toFixed(1)}°`).join(' → '))
  check('launcher: dragging pulls the ball back on the aim plane and shows the dashed arc', s.puzzle.ball.kinematic && s.puzzle.ball.pos[2] > anchorPos[2] + 0.4 && s.puzzle.ball.pos[1] < anchorPos[1] && s.puzzle.trajectoryPoints > 4 && near(s.camera, camLaunch, 1e-3), `cam Δ ${s.camera.map((v, i) => (v - camLaunch[i]).toFixed(4))}, kinematic ${s.puzzle.ball.kinematic}, ball ${s.puzzle.ball.pos.map((v) => v.toFixed(2))}, arc ${s.puzzle.trajectoryPoints} pts`)
  check('launcher: hint updates while aiming', /Let go to fire/i.test(hint), hint)
  await page.screenshot({ path: path.join(OUT, '41-puzzle-aiming.png') })
  await touch('touchEnd', 0, 0)
  await sleep(60)
  s = await snap()
  const ballV = s.bodies.find((b) => b.role === 'ball')
  const lv = await vibs()
  const launchLog = (await aud()).log.filter((e) => e.kind === 'launch')
  const counter = await page.getAttribute('[data-testid="shot-counter"]', 'aria-label')
  check('launcher: release fires the ball (dynamic, flying up toward the tower)', !s.puzzle.aiming && s.puzzle.ballState === 'flying' && !ballV.kinematic && ballV.vel[2] < -3 && ballV.vel[1] > 3 && s.controlsEnabled === true && s.puzzle.trajectoryPoints === 0, `v=${ballV.vel.map((v) => v.toFixed(1))}, launch ${s.puzzle.lastLaunch && s.puzzle.lastLaunch.pitchDeg.toFixed(1)}°`)
  check('launcher: shot counter goes 1/1 → 0/1', s.puzzle.shots === 0 && counter === '0 of 1 shots left', counter)
  check('launcher: launch sound and a short haptic', launchLog.length === 1 && launchLog[0].voiced && lv.some((v) => v.p === 25), JSON.stringify(lv.map((v) => v.p)))
  w = await waitFor((x) => x.bodies.filter(isPiece).some((b) => !near(b.pos, blocksBefore.find((o) => o.id === b.id)?.pos ?? b.pos, 0.3)), 4000)
  check('launcher: the shot reaches the tower', w.s.bodies.filter(isPiece).some((b) => !near(b.pos, blocksBefore.find((o) => o.id === b.id)?.pos ?? b.pos, 0.3)), `${w.ms} ms`)
  w = await waitFor((x) => x.puzzle.result !== null, 5000)
  check('launcher: a real touch shot knocks the red block off — Victory', w.s.puzzle.result === 'won' && (await page.locator('[data-testid="result-card"][data-result="won"]').count()) === 1, `${w.s.puzzle.result} after ${w.ms} ms`)
  await sleep(1500)
  s = await snap()
  const camAfter = s.camera
  const ballNow = s.bodies.find((b) => b.role === 'ball')
  await swipe(bx, by, bx, by + 100, 10) // where the ball sat
  if (ballNow) await swipe(ballNow.screen[0], ballNow.screen[1], ballNow.screen[0], ballNow.screen[1] + 100, 10) // where the ball is now
  await sleep(200)
  s = await snap()
  check('launcher: further drags are ignored (no aiming, shots stay 0/1)', !s.puzzle.aiming && s.puzzle.shots === 0 && s.puzzle.ballState === 'flying' && s.puzzle.trajectoryPoints === 0 && JSON.stringify(s.camera) !== JSON.stringify(camAfter))
  await page.evaluate(() => window.__playground.resetCamera())
  await sleep(400)
  await page.tap('button[aria-label="Reset puzzle"]')
  await sleep(200)
  s = await snap()
  const resetBlocks = s.bodies.filter(isPiece)
  const counter2 = await page.getAttribute('[data-testid="shot-counter"]', 'aria-label')
  check('reset: tower rebuilt asleep at its start positions, no debris, result cleared', resetBlocks.length === 4 && resetBlocks.every((b) => b.sleeping) && !s.bodies.some((b) => b.isDebris) && s.bodies.length === 5 && blocks0.every((b0) => resetBlocks.some((b) => near(b.pos, b0.pos, 0.01))) && s.puzzle.result === null && (await page.locator('[data-testid="result-card"]').count()) === 0)
  check('reset: shot reloaded (1/1, ball kinematic in the cradle)', s.puzzle.shots === 1 && s.puzzle.ballState === 'ready' && !s.puzzle.fired && s.puzzle.ball.kinematic && near(s.puzzle.ball.pos, anchorPos, 0.01) && counter2 === '1 of 1 shots left', counter2)
  // A tiny pull is a cancel, not a shot.
  const [rx, ry] = s.puzzle.ball.screen
  await swipe(rx, ry, rx, ry + 8, 3)
  await sleep(250)
  s = await snap()
  check('reset: the reloaded shot can be aimed again; a tiny pull cancels without firing', s.puzzle.shots === 1 && s.puzzle.ballState === 'ready' && s.puzzle.ball.kinematic)

  // ---- 5. Exit restores the sandbox through the load path ----
  await page.evaluate(() => {
    const e = window.__playground
    const orig = e.loadScene
    window.__loadCalls = []
    e.loadScene = function (scene) {
      const n = orig.call(this, scene)
      window.__loadCalls.push({ n, bodies: this.debugSnapshot().bodies, frozenAfterLoad: this.isFrozen })
      return n
    }
  })
  await page.tap('button[aria-label="Exit puzzle"]')
  await sleep(150)
  s = await snap()
  const loadCalls = await page.evaluate(() => window.__loadCalls)
  await page.evaluate(() => delete window.__playground.loadScene)
  const restored = loadCalls[0]?.bodies ?? []
  const restoredMatch =
    restored.length === stash.scene.bodies.length &&
    stash.scene.bodies.every((sb) => restored.some((b) => b.form === sb.type && b.isSliced === sb.isSliced && b.dims.every((d, i) => Math.abs(d - sb.dimensions[i]) < 1e-6) && near(b.pos, sb.position, 1e-4)))
  check('puzzle exit: sandbox restored via the existing load path (same shapes, cut sizes, positions)', loadCalls.length === 1 && restoredMatch && restored.filter((b) => b.isSliced).length === 2 && !restored.some((b) => b.isDebris || b.role), `${loadCalls.length} load call(s), ${restored.length} bodies`)
  check('puzzle exit: user gravity, bounce and friction put back; stash released', Math.abs(s.gravity + 1.62) < 1e-6 && Math.abs(s.restitution - 0.8) < 1e-6 && Math.abs(s.friction - 0.2) < 1e-6 && s.stashCount === null && s.puzzle === null, `g ${s.gravity} e ${s.restitution} µ ${s.friction}`)
  check('puzzle exit: running again (sandbox was live at entry) and Exit tap did not hit Clear All', !s.frozen && s.bodies.length === stash.scene.bodies.length)
  check('puzzle exit: sandbox HUD, deck and save slots back, slots unchanged', (await page.locator('button[aria-label="Clear all bodies"]').count()) === 1 && (await page.locator('button[aria-label="Spawn Cube"]').count()) === 1 && JSON.stringify(await slotsNow()) === JSON.stringify(slotsBefore) && (await page.evaluate(() => document.documentElement.dataset.game)) === 'sandbox')
  // A frozen sandbox comes back frozen (Puzzle itself always runs).
  await page.tap('button[aria-label="Freeze physics"]')
  await sleep(100)
  await page.tap('button[aria-label="Puzzle mode"]')
  await sleep(150)
  const fz1 = (await snap()).frozen
  await page.tap('button[aria-label="Exit puzzle"]')
  await sleep(150)
  s = await snap()
  check('puzzle exit: a frozen sandbox is unfrozen for Puzzle and comes back frozen', !fz1 && s.frozen && s.bodies.length === stash.scene.bodies.length)
  await page.tap('button[aria-label="Freeze physics"]')
  // Back to default settings for the remaining checks.
  await openDrawer('forces')
  await page.tap('#settings-drawer button[role="radio"]:has-text("Earth")')
  await openDrawer('environment')
  await page.locator('#restitution').fill('0.35')
  await page.locator('#friction').fill('0.6')
  await closeDrawer()
  await clearArena()

  // =====================================================================
  // Pass 3B-B: Puzzle levels, win/loss and progression
  // =====================================================================
  // Its own context, so localStorage (progress) survives a reload here.
  {
    const ctxB = await browser.newContext({ ...devices['Pixel 7'] })
    await ctxB.addInitScript(() => {
      window.__vib = []
      navigator.vibrate = (p) => {
        window.__vib.push({ p, t: performance.now() })
        return true
      }
    })
    const pb = await ctxB.newPage()
    pb.on('pageerror', (e) => errors.push(String(e)))
    pb.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`)
    })
    const boot = async () => {
      await pb.goto(URL)
      await pb.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
      await sleep(500)
    }
    await boot()
    const sb = () => pb.evaluate(() => window.__playground.debugSnapshot())
    const progressNow = () => pb.evaluate(() => JSON.parse(localStorage.getItem('pp.puzzle.progress') || 'null'))
    const sheetStates = () => pb.evaluate(() => [...document.querySelectorAll('[data-testid^="level-card-"]')].map((b) => b.dataset.state).join(','))
    const levelLabel = () => pb.getAttribute('[data-testid="level-label"]', 'aria-label')
    const cues = () => pb.evaluate(() => ({ ...window.__audio.resultCues }))
    const vibsB = () => pb.evaluate(() => window.__vib.map((v) => v.p))
    const cardInfo = () =>
      pb.evaluate(() => {
        const c = document.querySelector('[data-testid="result-card"]')
        return c ? { result: c.dataset.result, buttons: [...c.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join(',') } : null
      })
    const advance = (sec) => pb.evaluate((sec) => window.__playground.debugAdvance(sec), sec)
    // Scripted shot: reset, fire at (power, heading°), fast-forward in 0.25 s steps until decided.
    const shoot = (power, yaw = 0, max = 12) =>
      pb.evaluate(
        ([power, yaw, max]) => {
          const e = window.__playground
          e.resetPuzzle()
          e.debugAdvance(0.2)
          const s0 = e.debugSnapshot()
          const det0 = s0.detonations.length
          const n0 = s0.puzzle.results.length
          const fired = e.debugFire(power, yaw)
          let s = e.debugSnapshot()
          for (let t = 0; t < max && !s.puzzle.result; t += 0.25) {
            e.debugAdvance(0.25)
            s = e.debugSnapshot()
          }
          return { fired, result: s.puzzle.result, r: s.puzzle.results[s.puzzle.results.length - 1] ?? null, newResults: s.puzzle.results.length - n0, dets: s.detonations.slice(det0), launch: s.puzzle.lastLaunch, level: s.puzzle.level }
        },
        [power, yaw, max],
      )
    const scenesBefore = await pb.evaluate(() => [1, 2, 3].map((i) => localStorage.getItem(`pp.scene.${i}`)))

    // A small sandbox to bring back at the end (fixed spots, settled).
    await pb.evaluate(() => {
      const e = window.__playground
      e.debugSpawnAt('cube', -1.5, 0.48, 1)
      e.debugSpawnAt('cylinder', 1.4, 0.6, -0.5)
      e.debugSpawnAt('sphere', 0.3, 0.5, 1.8)
    })
    await sleep(3500)
    const sandboxB = await sb()

    // ---- Entry: Level 1 by default, level label in the HUD ----
    await pb.tap('button[aria-label="Puzzle mode"]')
    await sleep(500)
    let sB = await sb()
    check('levels: Puzzle starts on L1 with a level label in the HUD', sB.puzzle.level === 0 && (await levelLabel()) === 'Levels · L1 Topple' && (await pb.locator('[data-testid="level-label"]').innerText()).replace(/\s+/g, ' ').trim() === 'L1 TOPPLE', await levelLabel())

    // ---- Level data (inspected through the engine; the UI locks are tested below) ----
    const lv = await pb.evaluate(() => {
      const e = window.__playground
      const out = []
      for (const i of [0, 1, 2]) {
        e.setPuzzleLevel(i)
        e.debugAdvance(0.1)
        const s = e.debugSnapshot()
        out.push({ data: s.puzzle.levelData, bodies: s.bodies, target: s.puzzle.target, winBelow: s.puzzle.winBelow, vis: e.debugTargetVisibility() })
      }
      e.setPuzzleLevel(0)
      return out
    })
    const pieces = (l) => l.bodies.filter((b) => b.role === 'block' || b.role === 'target')
    {
      const l = lv[0]
      const t = [...pieces(l)].sort((a, b) => a.pos[1] - b.pos[1])
      check('L1 Topple: a 4-block tower, red target on top, pedestal ≈1.2× block width', t.length === 4 && t[3].role === 'target' && t[3].color === '#e3342f' && Math.abs(l.data.pedestal.half[0] / 0.3 - 1.2) < 0.01 && Math.abs(l.data.pedestal.half[2] / 0.3 - 1.2) < 0.01 && t.every((b) => b.sleeping), `pedestal half ${l.data.pedestal.half}`)
    }
    {
      const l = lv[1]
      const tg = l.bodies.find((b) => b.role === 'target')
      const wall = l.data.walls[0]
      const back = l.data.pedestal.center[2] - l.data.pedestal.half[2]
      const wallTop = wall.center[1] + wall.half[1]
      check('L2 Shielded: target near the back edge behind a front wall a bit shorter than it', wall && wall.half[1] * 2 < 0.6 && wall.half[1] * 2 >= 0.4 && wallTop < tg.pos[1] + 0.3 && tg.pos[2] - 0.3 - back < 0.1 && wall.center[2] > tg.pos[2] + 1 && tg.sleeping, `wall ${(wall.half[1] * 2).toFixed(2)} m tall, target ${(tg.pos[2] - 0.3 - back).toFixed(2)} m from the back edge`)
    }
    {
      const l = lv[2]
      const tg = l.bodies.find((b) => b.role === 'target')
      const nitro = l.bodies.find((b) => b.isNitro)
      const stack = l.bodies.filter((b) => b.role === 'block' && !b.isNitro)
      const ped = l.data.pedestal
      const edges = [
        { n: [1, 0], d: ped.center[0] + ped.half[0] - tg.pos[0] },
        { n: [-1, 0], d: tg.pos[0] - (ped.center[0] - ped.half[0]) },
        { n: [0, 1], d: ped.center[2] + ped.half[2] - tg.pos[2] },
        { n: [0, -1], d: tg.pos[2] - (ped.center[2] - ped.half[2]) },
      ].sort((a, b) => a.d - b.d)
      const n = edges[0].n
      const push = [tg.pos[0] - nitro.pos[0], tg.pos[2] - nitro.pos[2]]
      const outward = (push[0] * n[0] + push[1] * n[1]) / Math.hypot(...push)
      const density = (b) => b.mass / (8 * b.dims[0] * b.dims[1] * b.dims[2])
      const std = lv[0].bodies.find((b) => b.role === 'block')
      check('L3 Chain: Nitro on the far side of the target from its nearest edge (blast pushes it outward)', nitro && outward > 0.5 && nitro.sleeping, `nearest edge normal ${n}, blast·outward ${outward.toFixed(2)}`)
      check('L3 Chain: a heavier stack stands between the slingshot and the target', stack.length >= 2 && stack.every((b) => density(b) > 3 * density(std)) && stack.every((b) => b.pos[2] > tg.pos[2] && Math.abs(b.pos[0] - tg.pos[0]) < 0.3) && stack.every((b) => b.sleeping), stack.map((b) => `${b.mass.toFixed(2)} kg @ z ${b.pos[2].toFixed(2)}`).join(', '))
    }
    check('levels: the target is in view from the default camera on all three levels (Pixel 7)', lv.every((l) => l.vis && l.vis.visibleFraction >= 0.5 && l.vis.bounds.right - l.vis.bounds.left > 14), lv.map((l) => `${(l.vis.visibleFraction * 100).toFixed(0)}% ${Math.round(l.vis.bounds.right - l.vis.bounds.left)}px`).join(' · '))

    // ---- Locked levels can't be opened ----
    await pb.tap('[data-testid="level-label"]')
    await sleep(300)
    const states0 = await sheetStates()
    await pb.tap('[data-testid="level-card-1"]', { force: true })
    await pb.tap('[data-testid="level-card-2"]', { force: true })
    await sleep(300)
    sB = await sb()
    check('progress: fresh start shows L1 unlocked, L2/L3 locked', states0 === 'unlocked,locked,locked', states0)
    check('progress: tapping a locked level does nothing', sB.puzzle.level === 0 && (await pb.locator('[data-testid="level-sheet"]').count()) === 1 && (await levelLabel()) === 'Levels · L1 Topple' && (await progressNow()) === null)
    await pb.tap('button[aria-label="Close levels"]')
    await sleep(250)

    // ---- L1: win via a scripted shot (straight at the red block) ----
    await pb.evaluate(() => (window.__vib.length = 0))
    let c0 = await cues()
    let shot = await shoot(0.82)
    await sleep(400)
    let c1 = await cues()
    let card = await cardInfo()
    check('L1 win: a direct hit knocks the red block off — Victory', shot.fired && shot.result === 'won' && shot.r.sinceLaunch < 4 && shot.r.targetY < 1.2 && shot.newResults === 1, shot.r && `won at ${shot.r.sinceLaunch.toFixed(2)} s, target y ${shot.r.targetY.toFixed(2)}`)
    check('result: victory chime + 40 ms buzz', c1.victory === c0.victory + 1 && c1.defeat === c0.defeat && (await vibsB()).includes(40), JSON.stringify({ c0, c1, vib: await vibsB() }))
    check('result card: Victory with Retry, Next and Levels', card && card.result === 'won' && card.buttons === 'Retry level,Next level,Choose level', JSON.stringify(card))
    const nAfterWin = (await sb()).puzzle.results.length
    let prog = await progressNow()
    check('progress: clearing L1 is stored (own key, not in the save slots) and unlocks L2', prog && prog.cleared.join() === 'topple' && JSON.stringify(await pb.evaluate(() => [1, 2, 3].map((i) => localStorage.getItem(`pp.scene.${i}`)))) === JSON.stringify(scenesBefore), JSON.stringify(prog))
    // Single evaluation: nothing more happens for this shot, however long it runs.
    await advance(10)
    await sleep(200)
    sB = await sb()
    let c2 = await cues()
    check('evaluation: once per shot (10 s more: still one result, one chime)', sB.puzzle.results.length === nAfterWin && sB.puzzle.result === 'won' && c2.victory === c1.victory && c2.defeat === c1.defeat && (await cardInfo())?.result === 'won')

    // The win is immediate: decided on the very step the target's centre crosses the line.
    const imm = await pb.evaluate(() => {
      const e = window.__playground
      e.resetPuzzle()
      e.debugAdvance(0.2)
      e.debugFire(0.82, 0)
      let prevY = null
      for (let i = 0; i < 360; i++) {
        e.debugAdvance(1 / 60)
        const s = e.debugSnapshot()
        const y = s.puzzle.target.pos[1]
        if (s.puzzle.result) return { result: s.puzzle.result, y, prevY, winBelow: s.puzzle.winBelow, since: s.puzzle.results[s.puzzle.results.length - 1].sinceLaunch }
        prevY = y
      }
      return null
    })
    check('evaluation: the win fires on the first step the target drops below the line', imm && imm.result === 'won' && imm.y < imm.winBelow && imm.prevY >= imm.winBelow && imm.since < 6, imm && `y ${imm.prevY.toFixed(3)} → ${imm.y.toFixed(3)} (line ${imm.winBelow.toFixed(2)}) at ${imm.since.toFixed(2)} s`)

    // ---- L1: loss via a weak shot; a loss waits for everything to settle ----
    await pb.evaluate(() => (window.__vib.length = 0))
    c0 = await cues()
    const lossTrace = await pb.evaluate(() => {
      const e = window.__playground
      e.resetPuzzle()
      e.debugAdvance(0.2)
      e.debugFire(0.3, 0)
      e.debugAdvance(5.9)
      const at59 = e.debugSnapshot().puzzle.result
      let s = e.debugSnapshot()
      for (let i = 0; i < 300 && !s.puzzle.result; i++) {
        e.debugAdvance(1 / 60)
        s = e.debugSnapshot()
      }
      return { at59, result: s.puzzle.result, r: s.puzzle.results[s.puzzle.results.length - 1] }
    })
    await sleep(400)
    c1 = await cues()
    card = await cardInfo()
    check('L1 loss: a weak shot falls short — Defeat', lossTrace.result === 'lost')
    check('evaluation: a loss waits for the settle (nothing at 5.9 s, decided from 6 s once all is at rest)', lossTrace.at59 === null && lossTrace.r.sinceLaunch >= 6 - 1e-6 && lossTrace.r.sinceLaunch < 6.1 && lossTrace.r.settled && !lossTrace.r.targetMoving, `decided at ${lossTrace.r.sinceLaunch.toFixed(3)} s, settled ${lossTrace.r.settled}`)
    check('result: defeat plays a low tone and no victory buzz', c1.defeat === c0.defeat + 1 && c1.victory === c0.victory && !(await vibsB()).includes(40), JSON.stringify({ c0, c1 }))
    check('result card: Defeat with Retry and Levels (no Next)', card && card.result === 'lost' && card.buttons === 'Retry level,Choose level', JSON.stringify(card))
    await advance(6)
    c2 = await cues()
    check('evaluation: once per shot after a loss too', c2.defeat === c1.defeat && c2.victory === c1.victory && (await sb()).puzzle.result === 'lost')

    // ---- Reset and Exit cancel a pending evaluation ----
    c0 = await cues()
    await pb.evaluate(() => {
      const e = window.__playground
      e.resetPuzzle()
      e.debugAdvance(0.2)
      e.debugFire(0.3, 0)
      e.debugAdvance(3)
    })
    const nRes0 = (await sb()).puzzle.results.length
    await pb.tap('button[aria-label="Reset puzzle"]')
    await sleep(200)
    await advance(11)
    await pb.evaluate(() => {
      // A winning shot interrupted in flight.
      const e = window.__playground
      e.debugFire(0.82, 0)
      e.debugAdvance(0.3)
    })
    await pb.tap('button[aria-label="Reset puzzle"]')
    await sleep(200)
    await advance(8)
    sB = await sb()
    c1 = await cues()
    check('evaluation: Reset cancels it (no result, no sound, no card for the abandoned shots)', sB.puzzle.results.length === nRes0 && sB.puzzle.result === null && c1.victory === c0.victory && c1.defeat === c0.defeat && (await cardInfo()) === null && sB.puzzle.shots === 1)
    await pb.evaluate(() => {
      const e = window.__playground
      e.debugFire(0.3, 0)
      e.debugAdvance(3)
    })
    await pb.tap('button[aria-label="Exit puzzle"]')
    await sleep(300)
    await advance(11)
    await sleep(200)
    c1 = await cues()
    check('evaluation: Exit cancels it (no defeat after leaving)', c1.defeat === c0.defeat && c1.victory === c0.victory && (await cardInfo()) === null && (await sb()).puzzle === null)
    const exitB = await sb()
    check('puzzle exit: sandbox shapes and camera exactly as left', exitB.bodies.length === sandboxB.bodies.length && sandboxB.bodies.every((b0) => exitB.bodies.some((b) => b.form === b0.form && near(b.pos, b0.pos, 1e-3))) && near(exitB.camera, sandboxB.camera, 1e-3), `${exitB.bodies.length} bodies, cam Δ ${exitB.camera.map((v, i) => (v - sandboxB.camera[i]).toFixed(4))}`)

    // ---- Next → L2 (Shielded) ----
    await pb.tap('button[aria-label="Puzzle mode"]')
    await sleep(500)
    shot = await shoot(0.82)
    await sleep(300)
    await pb.tap('button[aria-label="Next level"]')
    await sleep(500)
    sB = await sb()
    prog = await progressNow()
    check('result card: Next opens L2 (card closes, label updates, last level stored)', sB.puzzle.level === 1 && (await levelLabel()) === 'Levels · L2 Shielded' && (await cardInfo()) === null && prog.last === 1 && sB.puzzle.shots === 1, JSON.stringify(prog))

    // L2: the max-power lob clears the wall with margin; pulling down raises the pitch.
    const lob = await pb.evaluate(() => {
      const e = window.__playground
      e.resetPuzzle()
      e.debugAdvance(0.2)
      const lvl = e.debugSnapshot().puzzle.levelData
      const wall = lvl.walls[0]
      const z0 = wall.center[2] + wall.half[2] + 0.42
      const z1 = wall.center[2] - wall.half[2] - 0.42
      const top = wall.center[1] + wall.half[1]
      const aim = (p) => {
        e.debugFire(p, 0)
        const l = e.debugSnapshot().puzzle.lastLaunch
        e.resetPuzzle()
        return l
      }
      const pitches = [0.3, 0.5, 0.7, 0.9].map((p) => aim(p).pitchDeg)
      e.debugAdvance(0.1)
      e.debugFire(1, 0)
      const launch = e.debugSnapshot().puzzle.lastLaunch
      let minClear = Infinity
      let crossed = false
      for (let i = 0; i < 120; i++) {
        e.debugAdvance(1 / 60)
        const b = e.debugSnapshot().puzzle.ball.pos
        if (b[2] <= z0 && b[2] >= z1) {
          crossed = true
          minClear = Math.min(minClear, b[1] - 0.42 - top)
        }
      }
      return { pitches, launch, minClear, crossed }
    })
    check('L2: a stronger pull launches higher (pitch rises with the pull)', lob.pitches.every((p, i) => i === 0 || p > lob.pitches[i - 1]), lob.pitches.map((p) => p.toFixed(1) + '°').join(' < '))
    check('L2: the max-power lob clears the wall with margin', lob.crossed && lob.minClear > 0.5 && Math.abs(lob.launch.power - 1) < 1e-6, `pitch ${lob.launch.pitchDeg.toFixed(0)}°, ${lob.launch.speed.toFixed(1)} m/s, clears by ${lob.minClear.toFixed(2)} m`)
    shot = await shoot(0.3)
    check('L2 loss: a weak shot hits the wall side and the target holds', shot.result === 'lost' && shot.r.sinceLaunch >= 6 - 1e-6, shot.r && `${shot.r.sinceLaunch.toFixed(2)} s`)

    // A still-moving target holds the verdict past 6 s; at 10 s it is decided regardless.
    const ext = await pb.evaluate(() => {
      const e = window.__playground
      const run = (spinUntil) => {
        e.resetPuzzle()
        e.debugAdvance(0.2)
        e.debugFire(0.3, 0)
        e.debugAdvance(5.5)
        let s = e.debugSnapshot()
        const id = s.puzzle.target.id
        // The verdict as it stood at 6.5 s, sampled once (undefined until then).
        let pending
        while (!s.puzzle.result && s.puzzle.sinceLaunch < 12) {
          if (s.puzzle.sinceLaunch < spinUntil) e.debugSetVelocity(id, [0, 0, 0], [0, 2.5, 0])
          e.debugAdvance(1 / 60)
          s = e.debugSnapshot()
          if (pending === undefined && s.puzzle.sinceLaunch > 6.5) pending = s.puzzle.result
        }
        return { pending, r: s.puzzle.results[s.puzzle.results.length - 1], targetY: s.puzzle.target.pos[1] }
      }
      return { extended: run(7.2), capped: run(99) }
    })
    check('evaluation: a still-moving target extends the check past 6 s', ext.extended.pending === null && ext.extended.r.outcome === 'lost' && ext.extended.r.sinceLaunch > 7.2 && ext.extended.r.sinceLaunch < 9 && !ext.extended.r.targetMoving, `decided at ${ext.extended.r.sinceLaunch.toFixed(2)} s`)
    check('evaluation: at 10 s it decides whatever the state (target still moving)', ext.capped.pending === null && ext.capped.r.outcome === 'lost' && Math.abs(ext.capped.r.sinceLaunch - 10) < 0.02 && ext.capped.r.targetMoving, `decided at ${ext.capped.r.sinceLaunch.toFixed(3)} s, moving ${ext.capped.r.targetMoving}`)

    shot = await shoot(0.69)
    await sleep(300)
    prog = await progressNow()
    check('L2 win: a lob over the wall shoves the target off', shot.result === 'won' && shot.r.sinceLaunch < 4, shot.r && `won at ${shot.r.sinceLaunch.toFixed(2)} s`)
    check('progress: clearing L2 unlocks L3', prog.cleared.join() === 'topple,shielded', JSON.stringify(prog))

    // ---- Reload: progress persists; Puzzle resumes on the last level ----
    await boot()
    await pb.tap('button[aria-label="Puzzle mode"]')
    await sleep(500)
    sB = await sb()
    await pb.tap('[data-testid="level-label"]')
    await sleep(300)
    const states1 = await sheetStates()
    check('progress: survives a reload (resumes on L2; L1/L2 cleared, L3 unlocked)', sB.puzzle.level === 1 && states1 === 'cleared,cleared,unlocked', `${states1}, level ${sB.puzzle.level}`)
    await pb.tap('[data-testid="level-card-2"]')
    await sleep(500)
    sB = await sb()
    check('progress: an unlocked level opens from the sheet', sB.puzzle.level === 2 && (await levelLabel()) === 'Levels · L3 Chain' && (await pb.locator('[data-testid="level-sheet"]').count()) === 0 && (await progressNow()).last === 2)

    // ---- L3: Nitro before the first shot is inert; wins via the Nitro and via a direct hit ----
    const inert = await pb.evaluate(() => {
      const e = window.__playground
      const n = e.debugSnapshot().bodies.find((b) => b.isNitro)
      e.debugSetVelocity(n.id, [0, -14, 0], null)
      e.debugAdvance(1.5)
      const s = e.debugSnapshot()
      return { nitro: s.bodies.some((b) => b.isNitro), pending: s.pendingDetonations }
    })
    check('L3: the Nitro can\'t go off before the first shot', inert.nitro && inert.pending === 0, JSON.stringify(inert))
    shot = await shoot(0.74, 12)
    check('L3 win via the Nitro: the blast throws the target off', shot.result === 'won' && shot.dets.length >= 1 && shot.dets[0].time <= shot.r.simTime, shot.r && `blast at ${shot.dets[0]?.time.toFixed(2)}, won at ${shot.r.simTime.toFixed(2)} (${shot.r.sinceLaunch.toFixed(2)} s)`)
    shot = await shoot(0.65, 0)
    check('L3 win via a strong direct hit on the stack (no Nitro)', shot.result === 'won' && !shot.dets.some((d) => d.time <= shot.r.simTime), shot.r && `won at ${shot.r.sinceLaunch.toFixed(2)} s, ${shot.dets.length} blasts`)
    await sleep(300)
    card = await cardInfo()
    check('result card: last level has no Next button', card && card.result === 'won' && card.buttons === 'Retry level,Choose level', JSON.stringify(card))
    shot = await shoot(0.3)
    check('L3 loss: a weak shot falls short', shot.result === 'lost' && shot.r.sinceLaunch >= 6 - 1e-6)
    await pb.tap('button[aria-label="Retry level"]')
    await sleep(300)
    sB = await sb()
    check('result card: Retry reloads the level', sB.puzzle.level === 2 && sB.puzzle.shots === 1 && sB.puzzle.result === null && (await cardInfo()) === null)
    await pb.screenshot({ path: path.join(OUT, '43-puzzle-l3.png') })
    await ctxB.close()
  }

  // =====================================================================
  // Pass 4A-1: elemental materials (wood, ice, metal) and heat
  // =====================================================================
  {
    const ev = (fn, arg) => page.evaluate(fn, arg)
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
    const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    const lab = ([r, g, b]) => {
      const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
      const [R, G, B] = [lin(r), lin(g), lin(b)]
      const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047
      const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
      const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883
      const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
      return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))]
    }
    // CIE76 colour difference.
    const dE = (a, b) => {
      const p = lab(a)
      const q = lab(b)
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
    }
    const ELS = ['standard', 'wood', 'ice', 'metal']
    const THEME_IDS = ['industrial', 'neon', 'pastel', 'blueprint']
    // [tint, roughness, metalness, opacity] per theme × material (Standard = the theme's first palette colour).
    const EXPECTED_LOOKS = {
      industrial: { standard: ['#f5c400', 0.62, 0.12, 1], wood: ['#a0693a', 0.84, 0, 1], ice: ['#6fd3ff', 0.08, 0, 0.8], metal: ['#aeb9c6', 0.32, 0.7, 1] },
      neon: { standard: ['#ff2bd6', 0.32, 0.12, 1], wood: ['#d2803f', 0.8, 0, 1], ice: ['#7ff0ff', 0.06, 0, 0.66], metal: ['#c9b8f2', 0.26, 0.72, 1] },
      pastel: { standard: ['#d9785d', 0.85, 0.12, 1], wood: ['#9c6b45', 0.9, 0, 1], ice: ['#86c6e4', 0.1, 0, 0.86], metal: ['#7f8b98', 0.42, 0.7, 1] },
      blueprint: { standard: ['#ffffff', 0.55, 0.12, 1], wood: ['#d6a96a', 0.82, 0, 1], ice: ['#7fefff', 0.08, 0, 0.82], metal: ['#c4c9d2', 0.3, 0.72, 1] },
    }
    // Density, friction and bounce multipliers on top of the shape's own.
    const PHYS = { standard: [1, 1, 1], wood: [0.55, 1, 0.85], ice: [0.92, 0.08, 0.8], metal: [3, 0.85, 0.35] }
    const smooth = (t) => {
      if (t <= 0.3) return 0
      const x = Math.min(1, (t - 0.3) / 0.7)
      return x * x * (3 - 2 * x)
    }
    const fresh = async () => {
      await ev(() => {
        const e = window.__playground
        e.setFrozen(false)
        e.clearAll()
        e.debugAdvance(0.4)
      })
      await sleep(450) // shrink-out of the cleared bodies
    }

    await ev(() => {
      const e = window.__playground
      e.setTheme('industrial')
      e.setDestructible(false) // exact placements below must not shatter
      e.resetCamera()
    })
    await fresh()

    // ---- 1. Material picker in the spawner ----
    const chip0 = await page.getAttribute('[data-testid="material-chip"]', 'data-element')
    await page.tap('[data-testid="material-chip"]')
    await sleep(350)
    const sheet = await ev(() => {
      const sh = document.querySelector('[data-testid="material-sheet"]')
      if (!sh) return null
      const radios = [...sh.querySelectorAll('[role="radio"]')]
      return {
        labels: radios.map((r) => r.getAttribute('aria-label')).join(','),
        checked: radios.filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.getAttribute('aria-label')).join(','),
      }
    })
    check(
      'materials: the spawner chip opens a picker with Standard, Wood, Ice and Metal (Standard selected by default)',
      chip0 === 'standard' && sheet?.labels === 'Standard,Wood,Ice,Metal' && sheet.checked === 'Standard',
      JSON.stringify({ chip0, sheet }),
    )
    await page.tap('[data-testid="material-wood"]')
    await sleep(350)
    const chip1 = await page.getAttribute('[data-testid="material-chip"]', 'data-element')
    const stored = await ev(() => JSON.parse(localStorage.getItem('pp.element') ?? 'null'))
    const sheetGone = (await page.locator('[data-testid="material-sheet"]').count()) === 0
    await ev(() => window.__playground.debugQueueSpawns([[-1.5, 0.6, 0], [1.5, 0.6, 0]]))
    await page.tap('button[aria-label="Spawn Cube"]')
    await sleep(120)
    await page.tap('button[aria-label="Spawn Nitro"]')
    await sleep(400)
    let s4 = await snap()
    const woodCube = s4.bodies.find((b) => b.form === 'cube')
    const nitro4 = s4.bodies.find((b) => b.isNitro)
    check(
      'materials: picking Wood closes the sheet and is remembered; the spawn buttons make wood (Nitro stays Nitro)',
      chip1 === 'wood' && stored === 'wood' && sheetGone && woodCube?.element === 'wood' && woodCube.flammable === true && nitro4?.element === 'standard' && s4.bodies.length === 2,
      JSON.stringify({ chip1, stored, sheetGone, wood: woodCube && [woodCube.element, woodCube.flammable], nitro: nitro4?.element }),
    )
    await page.tap('[data-testid="material-chip"]')
    await sleep(300)
    await page.tap('[data-testid="material-standard"]')
    await sleep(300)
    await fresh()

    // ---- 2. Mass, friction and bounce per material ----
    const phys = await ev(() => {
      const e = window.__playground
      const els = ['standard', 'wood', 'ice', 'metal']
      const cubes = els.map((el, i) => e.debugSpawnAt('cube', -2.4 + i * 1.6, 0.475, -1.6, 0, el))
      const spheres = els.map((el, i) => e.debugSpawnAt('sphere', -2.4 + i * 1.6, 0.5, 0, 0, el))
      const cyls = els.map((el, i) => e.debugSpawnAt('cylinder', -2.4 + i * 1.6, 0.55, 1.6, 0, el))
      const s = e.debugSnapshot()
      const get = (id) => s.bodies.find((b) => b.id === id)
      return { rows: [cubes.map(get), spheres.map(get), cyls.map(get)], ids: [...cubes, ...spheres, ...cyls] }
    })
    const physBad = []
    for (const row of phys.rows) {
      const base = row[0]
      for (const b of row) {
        const [d, f, r] = PHYS[b.element]
        if (!near(b.mass / base.mass, d, 1e-4) || !near(b.friction / base.friction, f, 1e-4) || !near(b.restitution / base.restitution, r, 1e-4)) {
          physBad.push(`${b.form}/${b.element}: m×${(b.mass / base.mass).toFixed(3)} µ×${(b.friction / base.friction).toFixed(3)} e×${(b.restitution / base.restitution).toFixed(3)}`)
        }
      }
    }
    const cubeRow = phys.rows[0]
    check(
      'materials: wood is light (×0.55), ice slippery (friction ×0.08), metal heavy with a low bounce (×3, ×0.35), for every shape',
      physBad.length === 0 && cubeRow[1].mass < cubeRow[0].mass && cubeRow[3].mass > cubeRow[0].mass && cubeRow[2].friction < 0.1 && cubeRow[3].restitution === Math.min(...cubeRow.map((b) => b.restitution)),
      physBad.join(' · ') || cubeRow.map((b) => `${b.element} ${b.mass.toFixed(3)}kg µ${b.friction.toFixed(3)} e${b.restitution.toFixed(3)}`).join(' | '),
    )
    check(
      'materials: only wood is flagged flammable (used by fire later)',
      phys.rows.flat().every((b) => b.flammable === (b.element === 'wood')),
    )

    // ---- 3. Ice draws from its own transparent instanced mesh per shape ----
    await sleep(500) // pop-in done
    const rinfo = await ev((ids) => ids.map((id) => ({ id, el: window.__playground.debugSnapshot().bodies.find((b) => b.id === id).element, r: window.__playground.debugBodyRender(id) })), phys.ids)
    const bucketOk = rinfo.every(({ el, r }) => {
      const ice = el === 'ice'
      return r.ice === ice && r.bucket.endsWith(':ice') === ice && r.transparent === ice && r.renderOrder === (ice ? 1 : 0) && r.aMat[0] === ELS.indexOf(el)
    })
    const iceLook = (await ev(() => window.__playground.debugElementLooks())).looks.ice
    check(
      'materials: ice has its own transparent instanced mesh per shape (depth-write on, drawn after the opaque shapes); the rest share the opaque meshes',
      bucketOk && new Set(rinfo.filter((x) => x.el === 'ice').map((x) => x.r.bucket)).size === 3 && iceLook.transparent && iceLook.depthWrite,
      rinfo.map((x) => `${x.el}:${x.r.bucket}/t${+x.r.transparent}/o${x.r.renderOrder}/m${x.r.aMat[0]}`).join(' '),
    )
    // No flicker: two fresh frames read the same pixels on the ice bodies.
    const iceIds = rinfo.filter((x) => x.el === 'ice').map((x) => x.id)
    const icePts = await ev((ids) => {
      const e = window.__playground
      const s = e.debugSnapshot()
      return ids.map((id) => {
        const b = s.bodies.find((x) => x.id === id)
        return e.debugProject(b.pos[0], b.pos[1], b.pos[2])
      })
    }, iceIds)
    const px1 = await ev((p) => window.__playground.debugReadPixels(p), icePts)
    const px2 = await ev((p) => window.__playground.debugReadPixels(p), icePts)
    check('materials: ice renders identically on consecutive frames (no sorting flicker)', JSON.stringify(px1) === JSON.stringify(px2), JSON.stringify(px1))

    // ---- 4. Appearance: values, contrast, coarse render, live switch, glow, screenshots ----
    await fresh()
    const rowIds = await ev(() => {
      const e = window.__playground
      e.resetCamera()
      return ['standard', 'wood', 'ice', 'metal'].map((el, i) => e.debugSpawnAt('cube', -2.4 + i * 1.6, 0.475, 1.0, 0, el))
    })
    await ev(() => window.__playground.debugAdvance(0.6))
    await sleep(700)
    // Every program the materials need is compiled by now (opaque + ice).
    const programs0 = (await ev(() => {
      const e = window.__playground
      e.debugReadPixels([[1, 1]])
      return e.debugElementLooks()
    })).programs
    const looksBad = []
    const contrastBad = []
    const contrastInfo = []
    const renderBad = []
    const renderInfo = []
    let programsSeen = []
    for (const theme of THEME_IDS) {
      const r = await ev(([theme, ids]) => {
        const e = window.__playground
        e.setTheme(theme)
        const s = e.debugSnapshot()
        const pts = ids.map((id) => {
          const b = s.bodies.find((x) => x.id === id)
          return e.debugProject(b.pos[0], b.pos[1], b.pos[2])
        })
        // Background: the floor between the bodies and the space above the arena.
        const floor = e.debugProject(-1.6, 0, -1.2)
        const sky = e.debugProject(0, 9.5, -6)
        const px = e.debugReadPixels([...pts, floor, sky])
        return { px, looks: e.debugElementLooks() }
      }, [theme, rowIds])
      programsSeen.push(r.looks.programs)
      // a. Resolved values.
      for (const el of ELS) {
        const got = r.looks.looks[el]
        const [tint, rough, metal, opacity] = EXPECTED_LOOKS[theme][el]
        if (r.looks.theme !== theme || got.tint !== tint || !near(got.roughness, rough) || !near(got.metalness, metal) || !near(got.opacity, opacity)) {
          looksBad.push(`${theme}/${el}: ${JSON.stringify(got)}`)
        }
      }
      // b. Tint contrast: the four tints apart from each other and from the floor and background.
      const tints = ELS.map((el) => hexRgb(r.looks.looks[el].tint))
      let minPair = Infinity
      let minBg = Infinity
      for (let a = 0; a < 4; a++) {
        for (let b = a + 1; b < 4; b++) minPair = Math.min(minPair, dE(tints[a], tints[b]))
        minBg = Math.min(minBg, dE(tints[a], hexRgb(r.looks.floor)), dE(tints[a], hexRgb(r.looks.background)))
      }
      contrastInfo.push(`${theme} ${minPair.toFixed(1)}/${minBg.toFixed(1)}`)
      if (minPair < 15 || minBg < 15) contrastBad.push(theme)
      // c. Coarse render: the four centre pixels are distinct and off the background (loose: ΔE ≥ 8).
      const samples = r.px.slice(0, 4)
      const bg = r.px.slice(4)
      let rPair = Infinity
      let rBg = Infinity
      for (let a = 0; a < 4; a++) {
        for (let b = a + 1; b < 4; b++) rPair = Math.min(rPair, dE(samples[a], samples[b]))
        for (const p of bg) rBg = Math.min(rBg, dE(samples[a], p))
      }
      renderInfo.push(`${theme} ${rPair.toFixed(1)}/${rBg.toFixed(1)}`)
      if (rPair < 8 || rBg < 8) renderBad.push(`${theme}: ${JSON.stringify(r.px)}`)
      // f. One screenshot per theme for manual review (not asserted).
      await sleep(150)
      await page.screenshot({ path: path.join(OUT, `46-materials-${theme}.png`) })
    }
    check('appearance: resolved tint, roughness, metalness and opacity match for every theme × material', looksBad.length === 0, looksBad.join(' · '))
    check('appearance: in every theme the four tints differ from each other and from the floor / background by ΔE ≥ 15', contrastBad.length === 0, contrastInfo.join(' · '))
    check('appearance: coarse render: the four materials read as four distinct colours, none lost in the background', renderBad.length === 0, renderInfo.join(' · ') + (renderBad.length ? ' — ' + renderBad.join(' | ') : ''))
    // d. Live switch back with bodies present: uniforms follow, no program is compiled.
    const live = await ev(() => {
      const e = window.__playground
      e.setTheme('neon')
      e.debugReadPixels([[1, 1]])
      const neon = e.debugElementLooks()
      e.setTheme('industrial')
      e.debugReadPixels([[1, 1]])
      return { neon, industrial: e.debugElementLooks() }
    })
    programsSeen.push(live.neon.programs, live.industrial.programs)
    check(
      'appearance: live theme switches retune the material uniforms without compiling a shader (programs unchanged)',
      live.neon.looks.metal.metalness === 0.72 && live.industrial.looks.metal.metalness === 0.7 && live.neon.looks.ice.opacity === 0.66 && live.industrial.looks.ice.opacity === 0.8 && programsSeen.every((n) => n === programs0),
      `programs ${programs0} → ${programsSeen.join(',')}`,
    )
    // e. Metal glow: emissive intensity against the smoothstep curve (the sim is frozen so T holds).
    const glowRows = await ev(([metalId, woodId]) => {
      const e = window.__playground
      e.setFrozen(true)
      const ts = [0, 0.1, 0.3, 0.31, 0.4, 0.5, 0.6, 0.65, 0.7, 0.8, 0.9, 0.95, 1]
      const rows = ts.map((t) => {
        e.setTemp(metalId, t)
        return [t, e.debugBodyRender(metalId).emissive]
      })
      e.setTemp(woodId, 1)
      const wood = e.debugBodyRender(woodId).emissive
      e.setTemp(metalId, 0)
      e.setTemp(woodId, 0)
      e.setFrozen(false)
      return { rows, wood, max: e.debugElementLooks().glowMax }
    }, [rowIds[3], rowIds[1]])
    const glowBad = glowRows.rows.filter(([t, em]) => !near(em, smooth(t) * glowRows.max, 1e-4))
    const mono = glowRows.rows.every(([, em], i, a) => i === 0 || em >= a[i - 1][1])
    check(
      'appearance: metal glow is 0 up to T = 0.3 and rises by smoothstep to the maximum at T = 1 (other materials never glow)',
      glowBad.length === 0 && mono && glowRows.rows[2][1] === 0 && near(glowRows.rows[12][1], glowRows.max, 1e-6) && glowRows.wood === 0,
      glowRows.rows.map(([t, em]) => `${t}:${em.toFixed(3)}`).join(' ') + ` wood@1:${glowRows.wood}`,
    )

    // ---- 5. Heat: stacks, the floor, sleeping, contacts ----
    await fresh()
    // A 4-cube stack, bottom pinned at T = 1. One debugAdvance(0.1) = 6 steps = exactly one heat tick.
    const stack = async (el) =>
      ev((el) => {
        const e = window.__playground
        e.clearAll()
        e.debugAdvance(0.3)
        const ids = [0, 1, 2, 3].map((i) => e.debugSpawnAt('cube', 0, 0.475 + i * 0.951, 0, 0, el))
        e.debugAdvance(2.5)
        const asleep = () => ids.every((id) => e.debugSnapshot().bodies.find((b) => b.id === id).sleeping)
        const sleepingBefore = asleep()
        const contactsBefore = ids.map((id) => e.debugContacts(id))
        e.debugAdvance(2) // two more seconds asleep: the manifolds are still there
        const contactsLater = ids.map((id) => e.debugContacts(id))
        e.pinTemp(ids[0], 1)
        let ticks = 0
        while (ticks < 400 && e.getTemp(ids[3]) < 0.3) {
          e.debugAdvance(0.1)
          ticks++
        }
        const temps = ids.map((id) => e.getTemp(id))
        return { ids, ticks, temps, sleepingBefore, sleepingAfter: asleep(), contactsBefore, contactsLater }
      }, el)
    const wood = await stack('wood')
    const metal = await stack('metal')
    const ratio = wood.ticks / metal.ticks
    check(
      `heat: a pinned stack heats its top to 0.3 ${ratio.toFixed(2)}× faster in metal than in wood (3.5–6.5×)`,
      ratio >= 3.5 && ratio <= 6.5 && wood.ticks < 400,
      `wood ${(wood.ticks * 0.1).toFixed(1)} s, metal ${(metal.ticks * 0.1).toFixed(1)} s · temps wood ${wood.temps.map((t) => t.toFixed(2)).join('/')} metal ${metal.temps.map((t) => t.toFixed(2)).join('/')}`,
    )
    check(
      'heat: sleeping bodies heat up without waking (both stacks asleep before and after)',
      wood.sleepingBefore && wood.sleepingAfter && metal.sleepingBefore && metal.sleepingAfter && wood.temps[3] >= 0.3 && metal.temps[3] >= 0.3,
    )
    // Sleeping islands keep their contact manifolds; the contact set heat uses matches them exactly.
    const manifoldView = (c) => c.pairs.filter((p) => p.other !== 'static' && p.solver > 0).map((p) => p.other).sort((a, b) => a - b).join(',')
    const manifoldsKept = [wood, metal].every((st) =>
      st.contactsBefore.every((c, i) => c.sleeping && manifoldView(c) !== '' && manifoldView(c) === manifoldView(st.contactsLater[i]) && JSON.stringify(c.pairs) === JSON.stringify(st.contactsLater[i].pairs) && c.touching.join(',') === manifoldView(c)),
    )
    check(
      'heat: sleeping islands keep their contact manifolds (unchanged after 2 s asleep), and the touching sets match them exactly',
      manifoldsKept,
      wood.contactsBefore.map((c) => `${c.id}[${c.pairs.map((p) => `${p.other}:${p.contacts}/${p.solver}`).join(' ')}]→${c.touching.join(',')}`).join(' '),
    )
    // The floor: a lone hot block on it loses heat only by cooling (the floor neither gains nor removes any).
    const floorCase = await ev(() => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.3)
      const id = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'metal')
      e.debugAdvance(1.5)
      const contacts = e.debugContacts(id)
      e.setTemp(id, 0.8)
      e.debugAdvance(1) // exactly 10 heat ticks
      return { t: e.getTemp(id), contacts }
    })
    const floorExpected = 0.8 * Math.exp(-0.05 * 0.1 * 10)
    check(
      'heat: the floor never gains or removes heat (a hot block resting on it only cools)',
      near(floorCase.t, floorExpected, 1e-9) && floorCase.contacts.pairs.some((p) => p.other === 'static' && p.solver > 0) && floorCase.contacts.touching.length === 0,
      `T ${floorCase.t.toFixed(6)} vs ${floorExpected.toFixed(6)} · ${JSON.stringify(floorCase.contacts)}`,
    )
    // Bounding-box-only and inactive-point pairs don't conduct.
    const gaps = await ev(() => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.3)
      const hot = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'metal')
      const g04 = e.debugSpawnAt('cube', 0.95 + 0.04, 0.475, 0, 0, 'metal') // boxes overlap, no contact points
      const g02 = e.debugSpawnAt('cube', -0.95 - 0.02, 0.475, 0, 0, 'metal') // contact points, none active
      const touch = e.debugSpawnAt('cube', 0, 0.475, 0.951, 0, 'metal') // touching
      e.debugAdvance(1.5)
      const c = e.debugContacts(hot)
      e.pinTemp(hot, 1)
      e.debugAdvance(1)
      return { c, g04: e.getTemp(g04), g02: e.getTemp(g02), touch: e.getTemp(touch), ids: { g04, g02, touch } }
    })
    const pairOf = (id) => gaps.c.pairs.find((p) => p.other === id)
    check(
      'heat: only pairs with an active contact point conduct (a bounding-box-only pair and an inactive-point pair stay cold)',
      pairOf(gaps.ids.g04)?.contacts === 0 && pairOf(gaps.ids.g02)?.solver === 0 && gaps.g04 === 0 && gaps.g02 === 0 && gaps.touch > 0.5,
      JSON.stringify({ pairs: gaps.c.pairs, touching: gaps.c.touching, g04: gaps.g04, g02: gaps.g02, touch: gaps.touch.toFixed(3) }),
    )

    // ---- 6. Ice melting ----
    await fresh()
    const meltIds = await ev(() => {
      const e = window.__playground
      // A cylinder rests on the ice (narrower than the block, so it never overhangs
      // onto the neighbour); a cube touches the ice from the side; another is far away.
      const ice = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'ice')
      const top = e.debugSpawnAt('cylinder', 0, 0.95 + 0.62, 0, 0, 'standard')
      const side = e.debugSpawnAt('cube', 0.96, 0.475, 0, 0, 'standard')
      const far = e.debugSpawnAt('cube', -3, 0.475, -1, 0, 'standard')
      e.debugAdvance(3)
      return { ice, top, side, far }
    })
    await sleep(700) // pop-in finished, so instance scales are the bodies' own
    const sleepState = () =>
      ev((ids) => {
        const s = window.__playground.debugSnapshot()
        return Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, s.bodies.find((b) => b.id === id)?.sleeping ?? 'gone']))
      }, meltIds)
    const before = await sleepState()
    const meltAudio0 = await ev(() => window.__audio.meltCues)
    // The page keeps stepping in real time between these calls, so step times come
    // from the melt log's simulation clock, relative to the pin.
    const pinnedAt = await ev((ids) => {
      const e = window.__playground
      e.pinTemp(ids.ice, 1)
      return e.debugSnapshot().simTime
    }, meltIds)
    const steps = []
    let wokeAfterFirst = null
    let settledAfterFirst = null
    // The far body right after each step: asleep, or already awake before that step, or
    // touched by a body (after a few steps the tall cylinder can topple and roll into it).
    const farState = () =>
      ev((ids) => {
        const e = window.__playground
        const c = e.debugContacts(ids.far)
        return { asleep: c ? c.sleeping : 'gone', hit: c ? c.touching.length > 0 || c.pairs.some((p) => p.other !== 'static' && p.solver > 0) : false }
      }, meltIds)
    // Steps are ≥ 0.6 s apart; each call advances one heat tick (the page's own frames may
    // add a few more), so every new log entry is picked up, with the mesh read right after.
    let seen = 0
    for (let call = 0; call < 80 && !(steps.length && steps[steps.length - 1].dissolved); call++) {
      const r = await ev((ids) => {
        const e = window.__playground
        const farBefore = e.debugContacts(ids.far)?.sleeping ?? 'gone'
        e.debugAdvance(0.1)
        return { farBefore, log: e.debugSnapshot().heat.meltLog, render: e.debugBodyRender(ids.ice) }
      }, meltIds)
      if (r.log.length <= seen) continue
      const added = r.log.slice(seen)
      seen = r.log.length
      // Two frames on, so a neighbour Rapier woke has been put back to sleep.
      await ev(() => window.__playground.debugAdvance(2 / 60))
      const farAfter = await farState()
      added.forEach((entry, i) => steps.push({ since: entry.time - pinnedAt, ...entry, render: i === added.length - 1 ? r.render : null, farBefore: r.farBefore, farAfter }))
      if (!wokeAfterFirst) {
        // Right after the first step, and again once the cylinder has settled onto the
        // smaller block: the side neighbour Rapier woke went straight back to sleep.
        wokeAfterFirst = await sleepState()
        await ev(() => window.__playground.debugAdvance(0.4))
        settledAfterFirst = await sleepState()
      }
    }
    await ev(() => window.__playground.debugAdvance(0.6))
    await sleep(500)
    const after = await sleepState()
    const meltAudio1 = await ev(() => window.__audio.meltCues)
    const scaleOk = steps.every((st, i) => {
      const prev = i === 0 ? [0.475, 0.475, 0.475] : steps[i - 1].dims
      return st.dims.every((d, k) => near(d / prev[k], 0.85, 1e-9)) && st.collider.every((c, k) => near(c, st.dims[k], 1e-5))
    })
    const meshOk = steps.filter((st) => !st.dissolved).every((st) => st.render && st.render.visualExtent.every((v, k) => near(v, st.render.colliderExtent[k], 2e-4)))
    check(
      'ice: a hot block melts in exactly 5 shrink steps (×0.85 each, centred) and then dissolves',
      steps.length === 5 && steps.map((s) => s.step).join() === '1,2,3,4,5' && steps.slice(0, 4).every((s) => !s.dissolved) && steps[4].dissolved && after.ice === 'gone' && scaleOk,
      steps.map((s) => `#${s.step}@${s.since.toFixed(2)}s ${s.dims[0].toFixed(4)}${s.dissolved ? ' dissolved' : ''}`).join(' · '),
    )
    check(
      'ice: progress builds at (T − 0.4) × 0.5 per second: one step per 20% (every ~0.67 s at T = 1)',
      steps.length === 5 && steps.every((s, i) => Math.abs(s.since - (i + 1) * (0.2 / 0.3)) <= 0.1001),
      steps.map((s) => s.since.toFixed(2)).join(', ') + ' s after pinning',
    )
    check(
      'ice: collider and mesh are rebuilt together at every step (instance scale × geometry = collider size)',
      meshOk && steps.slice(0, 4).every((s) => s.render),
      steps.filter((s) => s.render).map((s) => `${s.render.visualExtent[0].toFixed(4)}=${s.render.colliderExtent[0].toFixed(4)}`).join(' '),
    )
    // The first step is the controlled case. Later, the tall cylinder on an ever smaller
    // block may topple and knock things over (real physics), so only the far body is
    // checked there, right after each step: a melt step must never wake it, but a
    // toppled cylinder rolling into it may (that is a collision, not the melt).
    const farOk = (s) => s.farAfter.asleep === true || s.farBefore === false || s.farAfter.hit
    check(
      'ice: a melt step wakes only the ice and what rests on it (the neighbour beside it and a far body stay asleep)',
      Object.values(before).every((v) => v === true) &&
        wokeAfterFirst?.ice === false && wokeAfterFirst.top === false && wokeAfterFirst.side === true && wokeAfterFirst.far === true &&
        settledAfterFirst?.side === true && settledAfterFirst.far === true &&
        steps[0]?.woken.join() === `${meltIds.ice},${meltIds.top}` &&
        steps.every((s) => s.woken[0] === meltIds.ice && !s.woken.includes(meltIds.far) && farOk(s)),
      JSON.stringify({ before, wokeAfterFirst, settledAfterFirst, woken: steps.map((s) => s.woken.join('+')), far: steps.map((s) => `${s.farBefore}>${s.farAfter.asleep}${s.farAfter.hit ? '(hit)' : ''}`) }),
    )
    check('ice: melt steps hiss through the audio pool (rate-limited)', meltAudio1 - meltAudio0 >= 1 && meltAudio1 - meltAudio0 <= 5, `${meltAudio1 - meltAudio0} hiss(es) for 5 steps`)
    // Two blocks stepping on the same tick: one hiss.
    await fresh()
    const twin = await ev(() => {
      const e = window.__playground
      const a = e.debugSpawnAt('cube', -1.5, 0.475, 0, 0, 'ice')
      const b = e.debugSpawnAt('cube', 1.5, 0.475, 0, 0, 'ice')
      e.debugAdvance(1)
      const n0 = window.__audio.meltCues
      e.pinTemp(a, 1)
      e.pinTemp(b, 1)
      let ticks = 0
      while (e.debugSnapshot().heat.meltLog.length < 2 && ticks < 30) {
        e.debugAdvance(0.1)
        ticks++
      }
      const log = e.debugSnapshot().heat.meltLog
      return { steps: log.length, sameTime: log.length === 2 && log[0].time === log[1].time, hisses: window.__audio.meltCues - n0 }
    })
    check('ice: two blocks melting on the same tick make one hiss', twin.steps === 2 && twin.sameTime && twin.hisses === 1, JSON.stringify(twin))

    // ---- 7. Sleep, freeze, clear ----
    await fresh()
    const pile = await ev(() => {
      const e = window.__playground
      const kinds = ['cube', 'sphere', 'cylinder']
      const els = ['standard', 'wood', 'ice', 'metal']
      for (let i = 0; i < 16; i++) e.debugSpawnAt(kinds[i % 3], ((i % 4) - 1.5) * 1.05, 0.6 + Math.floor(i / 4) * 1.05, ((i * 7) % 3 - 1) * 0.4, i * 0.4, els[i % 4])
      // Low-friction ice rolls for a while, so give the pile up to 20 s to settle, then hold 2 s more.
      let settle = 0
      while (settle < 20 && e.debugSnapshot().bodies.some((b) => !b.sleeping)) { e.debugAdvance(1); settle++ }
      const s1 = e.debugSnapshot()
      e.debugAdvance(2)
      const s2 = e.debugSnapshot()
      return { n: s1.bodies.length, settle, asleep1: s1.bodies.filter((b) => b.sleeping).length, asleep2: s2.bodies.filter((b) => b.sleeping).length, ticks: s2.heat.ticks - s1.heat.ticks, hot: s2.bodies.filter((b) => b.temp > 0).length }
    })
    check('heat: a settled cold pile of mixed materials still sleeps (heat ticks keep running)', pile.n === 16 && pile.asleep1 === 16 && pile.asleep2 === 16 && pile.ticks === 20 && pile.hot === 0, JSON.stringify(pile))
    const freeze = await ev(async () => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.3)
      const m = e.debugSpawnAt('cube', -1.5, 0.475, 0, 0, 'metal')
      const ice = e.debugSpawnAt('cube', 1.5, 0.475, 0, 0, 'ice')
      e.debugAdvance(1)
      e.setTemp(m, 0.8)
      e.pinTemp(ice, 1)
      e.debugAdvance(0.3)
      const melt0 = e.debugSnapshot().bodies.find((b) => b.id === ice).melt
      e.setFrozen(true)
      const t0 = e.getTemp(m)
      const ticks0 = e.debugSnapshot().heat.ticks
      await new Promise((r) => setTimeout(r, 1000)) // real time passes while frozen
      e.debugAdvance(1) // so does forced stepping
      const s = e.debugSnapshot()
      const frozen = { t: e.getTemp(m), ticks: s.heat.ticks, melt: s.bodies.find((b) => b.id === ice).melt }
      e.setFrozen(false)
      e.debugAdvance(0.5)
      const s2 = e.debugSnapshot()
      return { t0, ticks0, melt0, frozen, thawed: { t: e.getTemp(m), melt: s2.bodies.find((b) => b.id === ice).melt } }
    })
    check(
      'heat: Freeze pauses heat ticks and melting (cooling and melt resume on thaw)',
      freeze.frozen.t === freeze.t0 && freeze.frozen.ticks === freeze.ticks0 && freeze.frozen.melt === freeze.melt0 && freeze.melt0 > 0 && freeze.thawed.t < freeze.t0 && freeze.thawed.melt > freeze.melt0,
      JSON.stringify(freeze),
    )
    const cleared = await ev(() => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.2)
      const s = e.debugSnapshot()
      const id = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'metal')
      const b = e.debugSnapshot().bodies.find((x) => x.id === id)
      return { bodies: s.bodies.length, meltLog: s.heat.meltLog.length, counter: s.heat.counter, fresh: [b.temp, b.pin, b.melt, b.meltSteps, b.glow] }
    })
    check('heat: Clear All resets everything (no bodies, no melt log, new bodies cold)', cleared.bodies === 0 && cleared.meltLog === 0 && cleared.fresh.join() === '0,,0,0,0', JSON.stringify(cleared))

    // ---- 8. Save / load and Puzzle stash ----
    await fresh()
    const saved = await ev(() => {
      const e = window.__playground
      const ids = ['standard', 'wood', 'ice', 'metal'].map((el, i) => e.debugSpawnAt(i % 2 ? 'sphere' : 'cube', -2.4 + i * 1.6, 0.5, 0, 0, el))
      e.debugAdvance(2)
      e.setTemp(ids[3], 0.9)
      e.pinTemp(ids[1], 0.7)
      e.pinTemp(ids[2], 1)
      e.debugAdvance(0.8) // one melt step on the ice
      const s = e.debugSnapshot()
      const scene = e.serializeScene()
      const n = e.loadScene(JSON.parse(JSON.stringify(scene)))
      e.debugAdvance(0.5)
      const s2 = e.debugSnapshot()
      const legacy = JSON.parse(JSON.stringify(scene))
      for (const b of legacy.bodies) delete b.element
      e.loadScene(legacy)
      const s3 = e.debugSnapshot()
      e.setFrozen(false)
      return {
        n,
        before: s.bodies.map((b) => [b.element, +b.temp.toFixed(2), b.pin, b.meltSteps]),
        savedElements: scene.bodies.map((b) => b.element),
        after: s2.bodies.map((b) => [b.element, b.temp, b.pin, b.melt, b.meltSteps, b.glow]),
        legacy: s3.bodies.map((b) => b.element),
      }
    })
    check(
      'save / load round-trips the material; temperature, pins and melt progress start over (cold)',
      saved.n === 4 && saved.savedElements.join() === 'standard,wood,ice,metal' && saved.after.map((b) => b[0]).join() === 'standard,wood,ice,metal' && saved.after.every((b) => b[1] === 0 && b[2] === null && b[3] === 0 && b[4] === 0 && b[5] === 0) && saved.before[2][3] >= 1 && saved.before[1][2] === 0.7,
      JSON.stringify(saved),
    )
    check('save / load: older saves without a material load as Standard', saved.legacy.length === 4 && saved.legacy.every((e) => e === 'standard'))
    const pz4 = await ev(async () => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.3)
      const ids = ['standard', 'wood', 'ice', 'metal'].map((el, i) => e.debugSpawnAt('cube', -2.4 + i * 1.6, 0.475, 0, 0, el))
      e.debugAdvance(1.5)
      e.setTemp(ids[3], 0.9)
      e.pinTemp(ids[0], 0.6)
      const ticks0 = e.debugSnapshot().heat.ticks
      e.enterPuzzle(0)
      e.debugAdvance(1.5)
      const inPuzzle = e.debugSnapshot()
      const puzzleBodies = inPuzzle.bodies.map((b) => [b.element, b.bucket, b.temp])
      e.exitPuzzle()
      const back = e.debugSnapshot()
      e.setFrozen(false)
      return {
        ticksDuring: inPuzzle.heat.ticks - ticks0,
        puzzleBodies,
        stash: inPuzzle.stashCount,
        back: back.bodies.map((b) => [b.element, b.temp, b.pin]),
      }
    })
    check(
      'puzzle: entering stashes the materials and pauses heat; exiting restores them, cold',
      pz4.ticksDuring === 0 && pz4.stash === 4 && pz4.puzzleBodies.every(([el, bucket, t]) => el === 'standard' && !bucket.endsWith(':ice') && t === 0) && pz4.back.map((b) => b[0]).join() === 'standard,wood,ice,metal' && pz4.back.every((b) => b[1] === 0 && b[2] === null),
      JSON.stringify(pz4),
    )

    // ---- 9. Benchmark: one heat tick with 150 hot bodies ----
    await fresh()
    const bench = await ev(() => {
      const e = window.__playground
      const kinds = ['cube', 'sphere', 'cylinder']
      const els = ['standard', 'wood', 'ice', 'metal']
      for (let i = 0; i < 150; i++) {
        e.debugSpawnAt(kinds[i % 3], ((i % 6) - 2.5) * 1.0, 0.6 + Math.floor(i / 30) * 1.0, ((Math.floor(i / 6) % 5) - 2) * 1.0, 0, els[i % 4])
      }
      e.debugAdvance(3)
      for (const b of e.debugSnapshot().bodies) e.setTemp(b.id, 0.5)
      return e.debugHeatBench(400)
    })
    check(
      `heat: one tick with ${bench.bodies} hot bodies averages ${(bench.avg * 1000).toFixed(0)} µs (< 0.5 ms)`,
      bench.bodies === 150 && bench.hot === 150 && bench.avg < 0.5,
      `${bench.pairs} touching pairs, ${bench.ticks} ticks: avg ${bench.avg.toFixed(3)} ms, p95 ${bench.p95.toFixed(3)} ms, max ${bench.max.toFixed(3)} ms (per tick, 10-tick batches)`,
    )
    console.log(`BENCH heat tick: ${bench.bodies} bodies (${bench.hot} hot), ${bench.pairs} pairs — avg ${bench.avg.toFixed(3)} ms · p95 ${bench.p95.toFixed(3)} ms · max ${bench.max.toFixed(3)} ms`)

    await ev(() => {
      const e = window.__playground
      e.setDestructible(true)
      e.clearAll()
    })
    await sleep(400)
  }

  // =====================================================================
  // Pass 4A-2a: fire (Torch, burning, spread, embers)
  // =====================================================================
  {
    const ev = (fn, arg) => page.evaluate(fn, arg)
    const fresh = async () => {
      await ev(() => {
        const e = window.__playground
        e.setFrozen(false)
        e.setGravity(-9.81)
        e.setDestructible(true)
        e.debugBlockRecycling(false)
        e.clearAll()
        e.debugAdvance(0.4)
        e.debugFireReset()
      })
      await sleep(450) // shrink-out of the cleared bodies
    }
    await closeDrawer()
    await ev(() => {
      const e = window.__playground
      e.setTheme('industrial')
      e.setMode('interact')
      e.resetCamera()
      // Page-side helpers. Every deterministic sequence runs inside one evaluate: the
      // page's own loop keeps stepping between calls.
      const fx = {
        body: (id) => e.debugSnapshot().bodies.find((b) => b.id === id) ?? null,
        bodies: (ids) => {
          const all = e.debugSnapshot().bodies
          return ids.map((id) => all.find((b) => b.id === id) ?? null)
        },
        // Step physics up to and including the next heat tick (fire runs right after it).
        tick: () => {
          const t0 = e.heatTicks
          for (let i = 0; i < 12 && e.heatTicks === t0; i++) e.debugAdvance(1 / 60)
        },
        ticks: (n) => {
          for (let i = 0; i < n; i++) fx.tick()
        },
        // Light a wood cube at (x, z) and run it to its burn-out crumble.
        crumble: (x, z) => {
          const id = e.debugSpawnAt('cube', x, 0.475, z, 0, 'wood')
          e.debugAdvance(0.5)
          const lit = e.debugTorch(id)
          const t0 = e.simTime
          const found = () => e.debugSnapshot().fire.crumbles.find((c) => c.id === id)
          while (!found() && e.simTime - t0 < 7) e.debugAdvance(1 / 60)
          return { id, lit, embers: found()?.embers ?? [] }
        },
        // A burned-out, charred wood cube (burned with Destructible off).
        charred: (x, z) => {
          const was = e.debugSnapshot().destructible
          e.setDestructible(false)
          const id = e.debugSpawnAt('cube', x, 0.475, z, 0, 'wood')
          e.debugAdvance(0.5)
          e.debugTorch(id)
          e.debugAdvance(6.2)
          e.setDestructible(was)
          return id
        },
        ignitionsOf: (id) => e.debugSnapshot().fire.ignitions.filter((g) => g.id === id),
      }
      window.__fx = fx
    })

    // ---- 1. Burning: pinned at T = 1 for 6 s, then the burn-out crumble into embers ----
    await fresh()
    const burn = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const id = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      e.debugAdvance(0.5)
      const lit = e.debugTorch(id)
      const t0 = e.simTime
      e.debugAdvance(3)
      const mid = fx.body(id)
      let s = e.debugSnapshot()
      while (!s.fire.crumbles.some((c) => c.id === id) && s.simTime - t0 < 8) {
        e.debugAdvance(1 / 60)
        s = e.debugSnapshot()
      }
      const c = s.fire.crumbles.find((x) => x.id === id)
      const out = s.fire.burnOuts.find((b) => b.id === id)
      return {
        lit,
        burnFor: out ? +(out.time - t0).toFixed(3) : null,
        outcome: out?.outcome,
        reason: c?.reason,
        mid: { burning: mid.burning, temp: mid.temp, pin: mid.pin, glow: mid.fireGlow, char: +mid.char.toFixed(2) },
        parentGone: !s.bodies.some((b) => b.id === id),
        burningNow: s.fire.burning,
        shards: (c?.embers ?? []).map((k) => {
          const b = s.bodies.find((x) => x.id === k)
          return b && { ember: b.isEmber, debris: b.isDebris, flammable: b.flammable, hasBurned: b.hasBurned, burning: b.burning, temp: b.temp, pin: b.pin, char: b.char, glow: b.fireGlow }
        }),
      }
    })
    check(
      'fire: a lit body is held at T = 1 (pinned, glowing, darkening) and burns 6 s',
      burn.lit === 'ignited' && burn.mid.burning && burn.mid.temp === 1 && burn.mid.pin === 1 && burn.mid.glow === 1 && burn.mid.char > 0.3 && burn.mid.char < 0.7 && Math.abs(burn.burnFor - 6) <= 0.1 && burn.outcome === 'crumble',
      JSON.stringify({ lit: burn.lit, burnFor: burn.burnFor, mid: burn.mid, outcome: burn.outcome }),
    )
    check(
      'fire 1: the burn-out crumble (shatter path) makes only embers: isEmber + isDebris, non-flammable, burned, T = 1 when made',
      burn.reason === 'burn-out' && burn.parentGone && burn.burningNow === 0 && burn.shards.length >= 2 && burn.shards.every((b) => b && b.ember && b.debris && !b.flammable && b.hasBurned && !b.burning && b.temp >= 0.999 && b.pin === null && b.char === 1 && Math.abs(b.glow - 0.6 * b.temp) < 1e-9),
      `${burn.shards.length} embers: ` + JSON.stringify(burn.shards[0]),
    )

    // ---- 2. An ember (cooling freely) on intact wood lights it after 1 s of exposure ----
    await fresh()
    const e2 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const w = e.debugSpawnAt('cube', 2.2, 0.475, 0, 0, 'wood')
      const { embers } = fx.crumble(-2.2, 0)
      const em = embers[0]
      e.debugPlace(em, 2.2, 1.15, 0)
      const placed = fx.body(em)
      let first = null
      let lit = null
      const trace = []
      for (let k = 0; k < 40 && lit === null; k++) {
        fx.tick()
        const [wb, eb] = fx.bodies([w, em])
        if (!eb) break
        trace.push([wb.exposureTicks, +eb.temp.toFixed(3)])
        if (first === null && wb.exposureTicks > 0) first = k
        if (wb.burning) lit = k
      }
      const g = fx.ignitionsOf(w)[0]
      return { placedT: placed.temp, pin: placed.pin, first, lit, trace, cause: g?.cause, src: g?.sources.find((x) => x.id === em) ?? null, sources: g?.sources.length }
    })
    check(
      'fire 2: an ember (natural cooling, no pin) against intact wood lights it after 1 s of exposure, still above T 0.4',
      e2.placedT === 1 && e2.pin === null && e2.lit !== null && e2.lit - e2.first + 1 === 10 && e2.cause === 'spread' && e2.src && e2.src.kind === 'ember' && e2.src.temp > 0.4,
      `exposed ${e2.lit === null ? '–' : e2.lit - e2.first + 1} ticks, ember T at ignition ${e2.src?.temp.toFixed(3)} · ` + JSON.stringify(e2.trace),
    )

    // ---- 3. Embers against embers or impact shards: debris never ignites ----
    await fresh()
    const e3 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const cold = e.debugSpawnAt('cube', 2.2, 0.475, 0, 0, 'wood')
      const { embers } = fx.crumble(-2.2, 0)
      // Shatter the cold wood now (fresh shards), let them land, then drop embers onto them.
      const shards = e.debugShatter(cold)
      e.debugAdvance(0.3)
      const sb = fx.bodies(shards)
      embers.slice(0, 2).forEach((id, i) => {
        const t = sb[i % sb.length]
        if (t) e.debugPlace(id, t.pos[0], t.pos[1] + 0.3, t.pos[2])
      })
      // ...and one ember dropped onto another, away from everything else.
      e.debugPlace(embers[2], 0, 0.2, -2.4)
      e.debugPlace(embers[3], 0, 0.55, -2.4)
      const debris = [...shards, ...embers]
      let emberEmber = 0
      let emberShard = 0
      let exposed = 0
      for (let k = 0; k < 15; k++) {
        fx.tick()
        for (const id of embers) {
          const c = e.debugContacts(id)
          if (!c || e.getTemp(id) <= 0.4) continue
          for (const o of c.touching) {
            if (embers.includes(o)) emberEmber++
            if (shards.includes(o)) emberShard++
          }
        }
        for (const b of fx.bodies(debris)) if (b && (b.exposureTicks > 0 || b.burning || b.flammable)) exposed++
      }
      const s = e.debugSnapshot()
      return { shards: shards.length, embers: embers.length, emberEmber, emberShard, exposed, spread: s.fire.ignitions.filter((g) => g.cause === 'spread').length, burning: s.fire.burning }
    })
    check(
      'fire 3: an ember touching another ember or an impact shard never ignites it (no exposure, no fire)',
      e3.shards >= 2 && e3.embers >= 3 && e3.emberEmber > 0 && e3.emberShard > 0 && e3.exposed === 0 && e3.spread === 0 && e3.burning === 0,
      JSON.stringify(e3),
    )

    // ---- 4. Embers cool at 0.3/s, glow with T, and expire like any debris ----
    await fresh()
    const e4 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const cold = e.debugSpawnAt('cube', 2.2, 0.475, 2.2, 0, 'wood')
      const { embers } = fx.crumble(-2.2, 0)
      const shard = e.debugShatter(cold)[0]
      const em = embers[0]
      e.debugPlace(em, 2.6, 0.5, -2.6)
      e.debugPlace(shard, -2.6, 0.5, 2.6)
      e.setTemp(shard, 1)
      fx.tick()
      const a = fx.bodies([em, shard])
      const glow = []
      for (let k = 0; k < 10; k++) {
        fx.tick()
        const b = fx.body(em)
        glow.push(Math.abs(b.fireGlow - 0.6 * b.temp))
      }
      const z = fx.bodies([em, shard])
      return {
        alone: e.debugContacts(em).touching.length + e.debugContacts(shard).touching.length,
        ember: z[0].temp / a[0].temp,
        shard: z[1].temp / a[1].temp,
        glowErr: Math.max(...glow),
        glowNow: z[0].fireGlow,
      }
    })
    check(
      'fire 4: an ember cools at 0.3/s (an impact shard at 0.05/s) and its glow tracks T',
      e4.alone === 0 && Math.abs(e4.ember - Math.exp(-0.3)) < 1e-6 && Math.abs(e4.shard - Math.exp(-0.05)) < 1e-6 && e4.glowErr < 1e-9 && e4.glowNow > 0,
      `over 1 s: ember ×${e4.ember.toFixed(4)} (e^-0.3 = ${Math.exp(-0.3).toFixed(4)}), shard ×${e4.shard.toFixed(4)} (e^-0.05 = ${Math.exp(-0.05).toFixed(4)}), glow error ${e4.glowErr}`,
    )
    // Zero-G: embers never come to rest, so only the 12 s lifetime cap ends them.
    await fresh()
    const life = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setGravity(0)
      const { embers } = fx.crumble(0, 0)
      const born = new Map(fx.bodies(embers).map((b) => [b.id, b.bornAt]))
      const last = new Map()
      const t0 = e.simTime
      while (e.simTime - t0 < 14) {
        e.debugAdvance(0.25)
        const alive = new Set(e.debugSnapshot().bodies.map((b) => b.id))
        for (const id of embers) if (alive.has(id)) last.set(id, e.simTime)
      }
      e.setGravity(-9.81)
      const lives = embers.map((id) => (last.get(id) ?? born.get(id)) - born.get(id))
      return { n: embers.length, max: Math.max(...lives), min: Math.min(...lives), left: e.debugSnapshot().fire.embers }
    })
    check(
      'fire 4: no ember outlives 12 s (Zero-G, where they never come to rest: the debris lifetime cap)',
      life.n >= 2 && life.max <= 12 + 0.45 + 0.25 && life.left === 0,
      `${life.n} embers lived ${life.min.toFixed(2)}–${life.max.toFixed(2)} s`,
    )

    // ---- 5. Cold wood broken by an impact: plain, non-flammable shards ----
    await fresh()
    const e5 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const id = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      e.debugAdvance(1) // the spawn landing is graced; this one isn't
      e.debugPlace(id, 0, 2.5, 0)
      e.debugSetVelocity(id, [0, -16, 0], null)
      const before = e.debugSnapshot().bodies.length
      for (let i = 0; i < 90 && fx.body(id); i++) e.debugAdvance(1 / 60)
      const shards = e.debugSnapshot().bodies.filter((b) => b.isDebris).map((b) => b.id)
      const look = fx.bodies(shards).map((b) => ({ ember: b.isEmber, flammable: b.flammable, hasBurned: b.hasBurned, char: b.char, glow: b.fireGlow }))
      const torch = shards.map((k) => e.debugTorch(k))
      // An ignition source that never goes out: metal held at T = 1. In Zero-G the shards
      // are thrown back at it every second, which also keeps them from resting (and expiring).
      e.setGravity(0)
      const fire = e.debugSpawnAt('cube', 0, 2, 0, 0, 'metal')
      e.pinTemp(fire, 1)
      for (const k of shards) e.pinTemp(k, 1)
      let bad = 0
      let nearFire = 0
      let aliveTicks = 0
      for (let k = 0; k < 100; k++) {
        if (k % 10 === 0) {
          const f = fx.body(fire).pos
          shards.forEach((id, i) => {
            const a = (i / shards.length) * Math.PI * 2 + k
            const d = [Math.cos(a), 0.4 * Math.sin(k + i), Math.sin(a)]
            const n = Math.hypot(...d)
            e.debugPlace(id, f[0] + (d[0] / n) * 1.1, f[1] + (d[1] / n) * 1.1, f[2] + (d[2] / n) * 1.1)
            e.debugSetVelocity(id, [(-d[0] / n) * 1.5, (-d[1] / n) * 1.5, (-d[2] / n) * 1.5], null)
          })
          e.debugPlace(fire, 0, 2, 0)
        }
        fx.tick()
        for (const b of fx.bodies(shards)) {
          if (!b) continue
          aliveTicks++
          if (b.burning || b.exposureTicks > 0 || b.flammable || b.temp !== 1) bad++
        }
        const c = e.debugContacts(fire)
        if (c && c.touching.some((o) => shards.includes(o))) nearFire++
      }
      const at10 = fx.bodies(shards).filter(Boolean).length
      e.setGravity(-9.81)
      const s = e.debugSnapshot()
      return { parentGone: !s.bodies.some((b) => b.id === id), n: shards.length, before, look, torch, bad, nearFire, aliveTicks, at10, ignitions: s.fire.ignitions.filter((g) => shards.includes(g.id)).length }
    })
    check(
      'fire 5: cold wood shattered by an impact makes plain shards: debris, not embers, never flammable',
      e5.parentGone && e5.n >= 2 && e5.look.every((b) => !b.ember && !b.flammable && !b.hasBurned && b.char === 0 && b.glow === 0),
      `${e5.n} shards: ` + JSON.stringify(e5.look[0]),
    )
    check(
      'fire 5: a Torch tap on a shard does nothing, and pinTemp(1) for 10 s against a source (metal at T = 1) never ignites one',
      e5.torch.every((r) => r === 'ignored') && e5.bad === 0 && e5.ignitions === 0 && e5.at10 === e5.n && e5.nearFire >= 10,
      `torch ${[...new Set(e5.torch)]}, ${e5.at10}/${e5.n} shards alive at 10 s, ${e5.nearFire} ticks touching the hot metal, ${e5.aliveTicks} shard-ticks checked`,
    )

    // ---- 6. Burning wood broken by Nitro or a flick makes embers; a slice makes charred halves ----
    await fresh()
    const e6n = await ev(() => {
      const e = window.__playground
      const w = e.debugSpawnAt('cube', -1, 0.475, 0, 0, 'wood')
      const n = e.debugSpawnAt('nitro', 0.2, 0.5, 0)
      e.debugAdvance(0.6)
      const lit = e.debugTorch(w)
      e.debugAdvance(0.3)
      e.debugDetonate(n)
      const t0 = e.simTime
      const found = () => e.debugSnapshot().fire.crumbles.find((c) => c.id === w)
      let steps = 0
      while (!found() && e.simTime - t0 < 1) {
        e.debugAdvance(1 / 60)
        steps++
      }
      const c = found()
      const s = e.debugSnapshot()
      // The heat counter resets to 0 on a heat tick: did one run in the shatter's own step?
      const tick = steps > 0 && s.heat.counter === 0
      return { lit, reason: c?.reason, tick, shards: (c?.embers ?? []).map((k) => s.bodies.find((b) => b.id === k)).map((b) => b && [b.isEmber, b.isDebris, b.flammable, b.temp]), burning: s.fire.burning, burnOuts: s.fire.burnOuts.length }
    })
    await fresh()
    const e6f = await ev(() => {
      const e = window.__playground
      const w = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      e.debugAdvance(1)
      const lit = e.debugTorch(w)
      e.debugAdvance(0.3)
      e.debugPlace(w, 0, 2.5, 0)
      e.debugSetVelocity(w, [0, -16, 0], null)
      const t0 = e.simTime
      const found = () => e.debugSnapshot().fire.crumbles.find((c) => c.id === w)
      let steps = 0
      while (!found() && e.simTime - t0 < 1.5) {
        e.debugAdvance(1 / 60)
        steps++
      }
      const c = found()
      const s = e.debugSnapshot()
      const tick = steps > 0 && s.heat.counter === 0
      return { lit, reason: c?.reason, tick, shards: (c?.embers ?? []).map((k) => s.bodies.find((b) => b.id === k)).map((b) => b && [b.isEmber, b.isDebris, b.flammable, b.temp]), burning: s.fire.burning }
    })
    // Embers are born at T = 1. When the shatter's step also ran a heat tick (1 step in 6),
    // they have already cooled once by then: 0.3 /s × 0.1 s = 0.03.
    const embersOk = (r) => r.lit === 'ignited' && r.reason === 'shatter' && r.shards.length >= 2 && r.shards.every((b) => b && b[0] && b[1] && !b[2] && b[3] >= (r.tick ? 0.969 : 0.999)) && r.burning === 0
    check('fire 6: burning wood shattered by a Nitro blast breaks into embers', embersOk(e6n) && e6n.burnOuts === 0, JSON.stringify(e6n))
    check('fire 6: burning wood shattered by a flick into the floor breaks into embers', embersOk(e6f), JSON.stringify(e6f))
    // ---- 4A-2b test 1: sliced burning wood — both halves carry on the burn (replaces 4A-2a's charred halves) ----
    await fresh()
    const e6s = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setDestructible(false) // burn-outs char in place: any ember at all would come from the slice
      const hot = e.debugSpawnAt('cube', -1.6, 0.475, 0, 0, 'wood')
      const cold = e.debugSpawnAt('cube', 1.6, 0.475, 0, 0, 'wood')
      e.debugAdvance(0.8)
      e.debugTorch(hot)
      fx.ticks(20)
      const parent = fx.body(hot)
      const halves = e.debugSlice(hot)
      const cut = e.debugSlice(cold)
      const look = (b) => b && { burning: b.burning, hasBurned: b.hasBurned, flammable: b.flammable, ember: b.isEmber, debris: b.isDebris, pin: b.pin, temp: b.temp, burnTicks: b.burnTicks, char: +b.char.toFixed(3) }
      const born = fx.bodies(halves).map(look)
      const slices = e.debugSnapshot().fire.ignitions.filter((g) => g.cause === 'slice').map((g) => g.id)
      // Run to the end of both burns: each should end exactly (60 − parent ticks) ticks later.
      const endedAt = {}
      let maxEmbers = 0
      for (let k = 1; k <= 60 && Object.keys(endedAt).length < 2; k++) {
        fx.tick()
        for (const b of fx.bodies(halves)) if (b && b.hasBurned && !(b.id in endedAt)) endedAt[b.id] = k
        maxEmbers = Math.max(maxEmbers, e.debugSnapshot().fire.embers)
      }
      const s = e.debugSnapshot()
      const after = fx.bodies(halves).map(look)
      return {
        parent: { burnTicks: parent.burnTicks, char: +parent.char.toFixed(3) },
        born,
        slices: slices.join() === halves.join(),
        endedAt: halves.map((id) => endedAt[id] ?? null),
        outcomes: halves.map((id) => s.fire.burnOuts.find((o) => o.id === id)?.outcome ?? null),
        after,
        maxEmbers,
        crumbles: s.fire.crumbles.length,
        relight: halves.map((id) => e.debugTorch(id)),
        cold: fx.bodies(cut).map(look),
      }
    })
    check(
      'fire 2b-1: slicing burning wood: both halves keep burning with the parent\'s remaining burn time (not embers)',
      e6s.born.length === 2 && e6s.born.every((b) => b && b.burning && !b.hasBurned && !b.ember && !b.debris && b.pin === 1 && b.temp === 1 && b.burnTicks === e6s.parent.burnTicks && b.char === e6s.parent.char) && e6s.parent.burnTicks >= 19 && e6s.slices,
      JSON.stringify({ parent: e6s.parent, born: e6s.born }),
    )
    check(
      'fire 2b-1: the halves burn out together when the parent would have, char like any burn, make no embers and never burn again',
      e6s.endedAt.every((k) => k === 60 - e6s.parent.burnTicks) && e6s.outcomes.join() === 'char,char' && e6s.after.every((b) => b && !b.burning && b.hasBurned && !b.flammable && b.pin === null && b.char === 1) && e6s.maxEmbers === 0 && e6s.crumbles === 0 && e6s.relight.join() === 'ignored,ignored',
      JSON.stringify({ endedAt: e6s.endedAt, want: 60 - e6s.parent.burnTicks, outcomes: e6s.outcomes, maxEmbers: e6s.maxEmbers, relight: e6s.relight }),
    )
    check('fire 2b-1: halves of unburned wood stay flammable', e6s.cold.length === 2 && e6s.cold.every((b) => b && b.flammable && !b.hasBurned && !b.burning && b.char === 0), JSON.stringify(e6s.cold))
    await fresh()
    const e6c = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      // With Destructible on, burning halves crumble into embers when their time is up.
      const hot = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      e.debugAdvance(0.8)
      e.debugTorch(hot)
      fx.ticks(30)
      const halves = e.debugSlice(hot)
      const embersAtSlice = e.debugSnapshot().fire.embers
      const t0 = e.simTime
      while (e.debugSnapshot().fire.crumbles.length < 2 && e.simTime - t0 < 4) e.debugAdvance(1 / 60)
      const s = e.debugSnapshot()
      const c = s.fire.crumbles.filter((x) => halves.includes(x.id))
      return { embersAtSlice, crumbles: c.map((x) => [x.reason, x.embers.length]), at: +(e.simTime - t0).toFixed(2), embers: s.fire.embers }
    })
    check(
      'fire 2b-1: with Destructible on, burning halves crumble into embers when their time runs out',
      e6c.embersAtSlice === 0 && e6c.crumbles.length === 2 && e6c.crumbles.every(([r, n]) => r === 'burn-out' && n >= 2) && e6c.at <= 3.1 && e6c.embers >= 4,
      JSON.stringify(e6c),
    )
    await fresh()
    const e6k = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setDestructible(false)
      const ids = []
      for (let i = 0; i < 24; i++) ids.push(e.debugSpawnAt('cube', ((i % 5) - 2) * 1.5, 0.475, (Math.floor(i / 5) - 2) * 1.5, 0, 'wood'))
      e.debugAdvance(1)
      ids.forEach((id) => e.debugTorch(id))
      fx.ticks(10)
      const halves = e.debugSlice(ids[12])
      const s0 = e.debugSnapshot()
      const look = (b) => b && { burning: b.burning, hasBurned: b.hasBurned, pin: b.pin, temp: b.temp, flammable: b.flammable, char: b.char }
      const born = fx.bodies(halves).map(look)
      fx.ticks(10)
      const later = fx.bodies(halves).map(look)
      const s = e.debugSnapshot()
      return { burning0: s0.fire.burning, born, later, max: s.fire.maxBurning, embers: s.fire.embers, slices: s.fire.ignitions.filter((g) => g.cause === 'slice').map((g) => g.id) }
    })
    check(
      'fire 2b-1: at the cap a sliced fire keeps one burning half (the parent\'s slot); the other goes straight to charred and unpinned',
      e6k.burning0 === 24 && e6k.max === 24 && e6k.born[0]?.burning && e6k.born[0].pin === 1 && e6k.born[1] && !e6k.born[1].burning && e6k.born[1].hasBurned && e6k.born[1].pin === null && !e6k.born[1].flammable && e6k.born[1].char === 1 && e6k.later[1].temp < e6k.born[1].temp && !e6k.later[1].burning && e6k.embers === 0 && e6k.slices.length === 1,
      JSON.stringify(e6k),
    )

    // ---- 7. Loop test: one block lit in a dense 40-block wood pile, 60 s of sim ----
    // The pile is dropped block by block, and how it settles varies from run to run
    // (33–49 contacts seen): a loose pile can leave blocks the fire has no way to reach.
    // So the arrangement needs a dense pile, ≥ 35 contacts, rebuilt (next seed) up to
    // three times; the assertions on the fire are unchanged.
    let pile = null
    for (let attempt = 0; attempt < 3 && !(pile && pile.pairs >= 35); attempt++) {
      await fresh()
      pile = await ev((attempt) => {
        const e = window.__playground
        e.setDestructible(false) // build the pile without breaking it
        let seed = 7 + 1000 * attempt
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
        const ids = []
        for (let batch = 0; batch < 5; batch++) {
          for (let i = 0; i < 8; i++) {
            const gx = (i % 3) - 1
            const gz = Math.floor(i / 3) - 1
            ids.push(e.debugSpawnAt('cube', gx * 1.02 + (rnd() - 0.5) * 0.3, 2.2 + batch * 0.9 + (i % 2) * 1.1, gz * 1.02 + (rnd() - 0.5) * 0.3, rnd() * Math.PI, 'wood'))
          }
          e.debugAdvance(1.6)
        }
        e.debugAdvance(4)
        const deg = ids.map((id) => e.debugContacts(id)?.touching.length ?? -1)
        window.__pile7 = { ids, deg }
        return { n: e.debugSnapshot().bodies.length, pairs: deg.reduce((a, b) => a + b, 0) / 2, attempt: attempt + 1 }
      }, attempt)
    }
    pile.lit = await ev(() => {
      const e = window.__playground
      const { ids, deg } = window.__pile7
      e.setDestructible(true)
      const start = ids[deg.indexOf(Math.max(...deg))]
      e.debugFireReset()
      return e.debugTorch(start)
    })
    const runs = []
    for (let k = 0; k < 12; k++) {
      runs.push(
        await ev(() => {
          const e = window.__playground
          const t = e.debugAdvanceTimed(5)
          const s = e.debugSnapshot()
          return { steps: t.steps, avg: t.avg, p95: t.p95, max: t.max, over16: t.over16, bodies: s.bodies.length, burning: s.fire.burning }
        }),
      )
    }
    const loop = await ev(() => {
      const s = window.__playground.debugSnapshot()
      const ids = s.fire.ignitions.map((g) => g.id)
      return {
        ignitions: ids.length,
        twice: ids.length - new Set(ids).size,
        debris: s.fire.ignitions.filter((g) => g.isDebris).length,
        maxBurning: s.fire.maxBurning,
        peak: s.fire.peakBodies,
        deferredTicks: s.fire.deferredTicks,
        refused: s.fire.refused,
        crumbles: s.fire.crumbles.length,
        embers: s.fire.crumbles.reduce((a, c) => a + c.embers.length, 0),
        emberSpread: s.fire.ignitions.filter((g) => g.sources.some((x) => x.kind === 'ember')).length,
        burning: s.fire.burning,
      }
    })
    const steps = runs.reduce((a, r) => a + r.steps, 0)
    const avgMs = runs.reduce((a, r) => a + r.avg * r.steps, 0) / steps
    const p95 = Math.max(...runs.map((r) => r.p95))
    const maxMs = Math.max(...runs.map((r) => r.max))
    const over16 = runs.reduce((a, r) => a + r.over16, 0)
    const outAt = runs.findIndex((r) => r.burning === 0)
    check(
      'fire 7: 40-block pile, 60 s: nobody burns twice, ≤ 24 burning, fire goes out, ≤ 150 bodies, no debris ignitions',
      pile.n === 40 && pile.lit === 'ignited' && loop.twice === 0 && loop.maxBurning <= 24 && loop.burning === 0 && outAt >= 0 && loop.peak <= 150 && Math.max(...runs.map((r) => r.bodies)) <= 150 && loop.debris === 0 && loop.refused === 0 && loop.ignitions >= 30,
      `${pile.pairs} contacts (pile ${pile.attempt}); ${loop.ignitions} burned (max ${loop.maxBurning} at once, deferred on ${loop.deferredTicks} ticks, ${loop.emberSpread} lit by embers), out by ${(outAt + 1) * 5} s; ${loop.crumbles} crumbles → ${loop.embers} embers; peak ${loop.peak} bodies`,
    )
    check(
      'fire 7: the frame budget holds while it burns (physics step p95 < 16.7 ms)',
      p95 < 1000 / 60 && over16 <= Math.ceil(steps * 0.01),
      `${steps} steps: avg ${avgMs.toFixed(2)} ms, worst 5 s p95 ${p95.toFixed(2)} ms, max ${maxMs.toFixed(2)} ms, ${over16} over 16.7 ms`,
    )
    console.log(`BENCH fire pile: ${loop.ignitions} burned, peak ${loop.peak} bodies — step avg ${avgMs.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms · max ${maxMs.toFixed(2)} ms`)

    // ---- 8. Destructible off: chars in place, no embers, never relights ----
    await fresh()
    const e8 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setDestructible(false)
      const a = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      const b = e.debugSpawnAt('cube', 0.951, 0.475, 0, 0, 'wood') // touching
      e.debugAdvance(1)
      e.debugTorch(a)
      const t0 = e.simTime
      let charredAt = null
      let aExposed = 0
      let overlap = 0
      for (let k = 0; k < 75; k++) {
        fx.tick()
        const [A, B] = fx.bodies([a, b])
        if (charredAt === null && A.hasBurned) charredAt = e.simTime - t0
        if (A.hasBurned && A.exposureTicks > 0) aExposed++
        if (A.hasBurned && !A.burning && B.burning) overlap++ // charred A against burning B
      }
      const [A, B] = fx.bodies([a, b])
      const s = e.debugSnapshot()
      const out = s.fire.burnOuts.find((x) => x.id === a)
      const torch = e.debugTorch(a)
      return {
        charredAt,
        outcome: out?.outcome,
        a: { burning: A.burning, hasBurned: A.hasBurned, flammable: A.flammable, pin: A.pin, temp: +A.temp.toFixed(3), char: A.char, debris: A.isDebris },
        bLit: fx.ignitionsOf(b).length,
        overlap,
        aExposed,
        aIgnitions: fx.ignitionsOf(a).length,
        embers: s.fire.embers,
        crumbles: s.fire.crumbles.length,
        torch,
        n: s.bodies.length,
      }
    })
    check(
      'fire 8: Destructible off: burned-out wood chars in place (dark, unpinned, cooling), no embers',
      Math.abs(e8.charredAt - 6) <= 0.1 && e8.outcome === 'char' && !e8.a.burning && e8.a.hasBurned && e8.a.pin === null && e8.a.temp < 1 && e8.a.char === 1 && !e8.a.debris && e8.embers === 0 && e8.crumbles === 0 && e8.n === 2,
      JSON.stringify(e8),
    )
    check('fire 8: charred wood can\'t relight (against its burning neighbour, then the Torch)', e8.bLit === 1 && e8.overlap >= 5 && e8.aExposed === 0 && e8.aIgnitions === 1 && e8.torch === 'ignored' && !e8.a.flammable, `${e8.overlap} ticks charred against the burning neighbour, exposure ticks ${e8.aExposed}, torch ${e8.torch}`)

    // Looks: fixed warm colours in every theme, through shared uniforms (no recompiles).
    const looks = await ev(async () => {
      const e = window.__playground
      const fx = window.__fx
      e.clearAll()
      e.debugAdvance(0.5)
      const charred = fx.charred(1.3, 1)
      const plain = e.debugSpawnAt('cube', -1.3, 0.475, 1, 0, 'wood')
      const lit = e.debugSpawnAt('cube', 0, 0.475, 1, 0, 'wood')
      e.debugAdvance(0.5)
      e.debugTorch(lit)
      e.setFrozen(true) // hold the scene still while the themes change
      const out = []
      for (const theme of ['industrial', 'neon', 'pastel', 'blueprint', 'industrial', 'neon', 'pastel', 'blueprint', 'industrial']) {
        e.setTheme(theme)
        await new Promise((r) => setTimeout(r, 120))
        const s = e.debugSnapshot()
        const at = (id) => s.bodies.find((b) => b.id === id)
        const px = e.debugReadPixels([lit, charred, plain].map((id) => at(id).screen))
        const r = (id) => e.debugBodyRender(id)
        out.push({ theme, programs: s.programs, fire: e.debugElementLooks().fire, px, aMat: [r(lit).aMat, r(charred).aMat, r(plain).aMat] })
      }
      e.setFrozen(false)
      return out
    })
    const firstLook = JSON.stringify(looks[0].fire)
    const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
    check(
      'fire looks: burning glows warm, charred is dark, in every theme (fixed colours, no recompiles after the first round)',
      looks.every((l) => JSON.stringify(l.fire) === firstLook && l.px[0][0] >= 200 && l.px[0][0] > l.px[0][2] + 90 && lum(l.px[1]) < 60 && lum(l.px[0]) > lum(l.px[2]) && l.aMat[0][1] === 1 && l.aMat[1][2] === 1 && l.aMat[2][1] === 0 && l.aMat[2][2] === 0) && looks[8].programs === looks[4].programs,
      looks.map((l) => `${l.theme}: lit ${l.px[0].slice(0, 3)} charred ${l.px[1].slice(0, 3)} plain ${l.px[2].slice(0, 3)} (${l.programs} programs)`).join(' · '),
    )
    await page.screenshot({ path: path.join(OUT, '48-fire-looks.png') })

    // ---- 9. Embers touching ice advance its melt ----
    await fresh()
    const e9 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const ice = e.debugSpawnAt('cube', 2.2, 0.475, 0, 0, 'ice')
      const { embers } = fx.crumble(-2.2, 0)
      const m0 = fx.body(ice).melt
      embers.slice(0, 4).forEach((id, i) => e.debugPlace(id, 2.2 + ((i % 2) - 0.5) * 0.4, 1.15 + Math.floor(i / 2) * 0.35, ((i >> 1) - 0.5) * 0.3))
      let peak = 0
      let touching = 0
      for (let k = 0; k < 20; k++) {
        fx.tick()
        peak = Math.max(peak, fx.body(ice).temp)
        touching = Math.max(touching, e.debugContacts(ice).touching.filter((o) => embers.includes(o)).length)
      }
      const b = fx.body(ice)
      return { m0, melt: b.melt, peak, touching, meltLog: e.debugSnapshot().heat.meltLog.length }
    })
    check('fire 9: embers resting on ice heat it past the melt threshold and advance its melt', e9.m0 === 0 && e9.touching >= 2 && e9.peak > 0.4 && e9.melt > 0, JSON.stringify(e9))

    // ---- 10. Save / load: charred stays charred; burning saves as charred ----
    await fresh()
    const e10 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const charred = fx.charred(-2.2, 0)
      const lit = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      const plain = e.debugSpawnAt('cube', 2.2, 0.475, 0, 0, 'wood')
      fx.crumble(0, 2.4) // embers lying about: debris isn't saved
      e.debugAdvance(0.2)
      e.debugTorch(lit)
      e.debugAdvance(0.3)
      const s = e.debugSnapshot()
      const scene = JSON.parse(JSON.stringify(e.serializeScene()))
      const n = e.loadScene(scene)
      e.setFrozen(false)
      fx.ticks(15)
      const s2 = e.debugSnapshot()
      const back = s2.bodies.map((b) => ({ hasBurned: b.hasBurned, burning: b.burning, flammable: b.flammable, pin: b.pin, char: b.char, x: Math.round(b.pos[0]) }))
      const order = back.map((b) => b.x)
      const ids = s2.bodies.map((b) => b.id)
      const torch = ids.map((id) => e.debugTorch(id))
      return { before: { embers: s.fire.embers, burning: s.fire.burning }, saved: scene.bodies.map((b) => b.hasBurned === true), n, back, order, torch, burningAfter: s2.fire.burning, embersAfter: s2.fire.embers }
    })
    check(
      'fire 10: save / load keeps charred wood charred (non-flammable); a body burning at save time loads charred; debris stays out',
      e10.before.embers > 0 && e10.before.burning === 1 && e10.saved.join() === 'true,true,false' && e10.n === 3 && e10.order.join() === '-2,0,2' && e10.back[0].hasBurned && e10.back[1].hasBurned && e10.back.slice(0, 2).every((b) => !b.burning && !b.flammable && b.pin === null && b.char === 1) && e10.back[2].flammable && !e10.back[2].hasBurned && e10.burningAfter === 0 && e10.embersAfter === 0 && e10.torch.join() === 'ignored,ignored,ignited',
      JSON.stringify(e10),
    )

    // ---- 11. The Torch, with real taps ----
    await fresh()
    const row = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const charred = fx.charred(-1.6, -1.2)
      const ids = { wood: 0, metal: 0, ice: 0, standard: 0 }
      ;['wood', 'metal', 'ice', 'standard'].forEach((el, i) => (ids[el] = e.debugSpawnAt('cube', -2.4 + i * 1.6, 0.475, 1.2, 0, el)))
      ids.cold = e.debugSpawnAt('cube', 1.6, 0.475, -1.2, 0, 'wood')
      e.debugAdvance(1)
      ids.charred = charred
      return ids
    })
    // A real tap on a body; returns the Torch's new log entry (null if it logged nothing)
    // and the body's temperature right after.
    const tapBody = async (id) => {
      const b = await ev((id) => window.__fx.body(id), id)
      if (!b) return null
      const n0 = await ev(() => window.__playground.debugSnapshot().fire.torch.length)
      await touch('touchStart', b.screen[0], b.screen[1])
      await sleep(40)
      await touch('touchEnd', 0, 0)
      await sleep(120)
      return ev(
        ([id, n0]) => {
          const s = window.__playground.debugSnapshot()
          const entry = s.fire.torch.length > n0 ? s.fire.torch[s.fire.torch.length - 1] : null
          const b = s.bodies.find((x) => x.id === id)
          return entry && { ...entry, temp: b ? b.temp : null, pin: b ? b.pin : null }
        },
        [id, n0],
      )
    }
    await openDrawer('tools')
    const toggle0 = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="torch-toggle"]')
      return t && { checked: t.getAttribute('aria-checked'), disabled: t.disabled, role: t.getAttribute('role') }
    })
    await page.tap('[data-testid="torch-toggle"]')
    await sleep(400)
    const armed = await ev(() => ({
      armed: window.__playground.debugSnapshot().fire.torchArmed,
      drawer: document.querySelector('#settings-drawer')?.getAttribute('aria-hidden'),
      flame: !!document.querySelector('button[aria-label="Tools drawer"][data-torch]'),
      deckChecked: [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].map((r) => r.getAttribute('aria-label')),
      toast: document.querySelector('[role="status"]')?.innerText ?? null,
    }))
    check(
      'fire 11: the Torch arms from the Tools drawer (drawer closes, flame on the Tools button, no deck tool checked)',
      toggle0 && toggle0.checked === 'false' && toggle0.role === 'switch' && !toggle0.disabled && armed.armed && armed.drawer === 'true' && armed.flame && armed.deckChecked.every((l) => !/grab|camera|slice/i.test(l)) && /Torch/.test(armed.toast || ''),
      JSON.stringify({ toggle0, armed }),
    )
    const cam0 = (await snap()).camera
    const taps = {}
    for (const k of ['wood', 'metal', 'ice', 'standard']) taps[k] = await tapBody(row[k])
    taps.woodAgain = await tapBody(row.wood)
    taps.charred = await tapBody(row.charred)
    // Debris: shatter cold wood now (shards expire once they rest), let it land, tap the pieces.
    row.shards = await ev((id) => window.__playground.debugShatter(id), row.cold)
    await sleep(500)
    const shardHit = []
    for (const id of row.shards) {
      const r = await tapBody(id)
      if (r) shardHit.push(r)
    }
    const after11 = await ev((row) => {
      const e = window.__playground
      const s = e.debugSnapshot()
      const at = (id) => s.bodies.find((b) => b.id === id)
      return {
        wood: !!at(row.wood)?.burning,
        // (Torch-heated ice can melt away during the taps: report it as gone.)
        temps: ['metal', 'ice', 'standard'].map((k) => [k, at(row[k]) ? +at(row[k]).temp.toFixed(2) : 'gone', at(row[k])?.pin ?? null]),
        charred: !!at(row.charred)?.burning,
        dragging: s.dragging,
        camera: s.camera,
        controls: s.controlsEnabled,
        burning: s.fire.burning,
        ignitions: s.fire.ignitions.map((g) => g.id),
      }
    }, row)
    const shardResults = shardHit.filter((r) => row.shards.includes(r.id))
    check(
      'fire 11: Torch taps: wood ignites; metal, ice and standard go to T = 1 (not pinned)',
      taps.wood?.result === 'ignited' && taps.wood.id === row.wood && after11.wood && ['metal', 'ice', 'standard'].every((k) => taps[k]?.result === 'heated' && taps[k].id === row[k] && taps[k].temp >= 0.97 && taps[k].pin === null),
      JSON.stringify(taps),
    )
    check(
      'fire 11: Torch taps on burning wood, charred wood and debris do nothing (and nothing is grabbed or orbited)',
      taps.woodAgain?.result === 'ignored' && taps.charred?.result === 'ignored' && taps.charred.id === row.charred && !after11.charred && shardResults.length >= 1 && shardResults.every((r) => r.result === 'ignored') && after11.ignitions.filter((id) => id !== row.charred).join() === String(row.wood) && after11.ignitions.filter((id) => id === row.charred).length === 1 && !after11.dragging && JSON.stringify(after11.camera) === JSON.stringify(cam0),
      JSON.stringify({ woodAgain: taps.woodAgain?.result, charred: taps.charred?.result, shards: `${shardResults.length}/${row.shards.length} hit: ${[...new Set(shardResults.map((r) => r.result))]}`, ignitions: after11.ignitions, camera: JSON.stringify(after11.camera) === JSON.stringify(cam0) }),
    )
    // Frozen: the Torch does nothing, and the switch can't be armed.
    const frozenTap = await (async () => {
      const wood2 = await ev(() => {
        const e = window.__playground
        const id = e.debugSpawnAt('cube', 2.4, 0.475, -1.2, 0, 'wood')
        e.debugAdvance(0.6)
        e.setFrozen(true)
        return id
      })
      await sleep(200)
      const r = await tapBody(wood2)
      await openDrawer('tools')
      const t = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="torch-toggle"]')
        return el && { disabled: el.disabled, checked: el.getAttribute('aria-checked'), aside: el.closest('#settings-drawer').innerText.includes('Unfreeze to use it') }
      })
      await closeDrawer()
      const burning = await ev((id) => window.__fx.body(id).burning, wood2)
      await ev(() => window.__playground.setFrozen(false))
      await sleep(200)
      return { r, t, burning }
    })()
    check('fire 11: while frozen a Torch tap does nothing and the switch is disabled', (frozenTap.r === null || frozenTap.r.result === 'unavailable') && !frozenTap.burning && frozenTap.t && frozenTap.t.disabled && frozenTap.t.aside, JSON.stringify(frozenTap))
    // Puzzle mode: no Torch at all.
    await page.tap('button[aria-label="Puzzle mode"]')
    await sleep(500)
    await openDrawer('tools')
    const pzTorch = await ev(() => {
      const e = window.__playground
      const s = e.debugSnapshot()
      const block = s.bodies.find((b) => b.role === 'block')
      return {
        toggle: document.querySelectorAll('[data-testid="torch-toggle"]').length,
        snapshot: document.querySelectorAll('button[aria-label="Take snapshot"]').length,
        armed: s.fire.torchArmed,
        mode: s.mode,
        torch: block ? e.debugTorch(block.id) : null,
        burning: s.fire.burning,
      }
    })
    await closeDrawer()
    await page.tap('button[aria-label="Exit puzzle"]')
    await sleep(500)
    const backTorch = await ev(() => ({ armed: window.__playground.debugSnapshot().fire.torchArmed, flame: !!document.querySelector('button[aria-label="Tools drawer"][data-torch]') }))
    check(
      'fire 11: in Puzzle mode the Torch is hidden and does nothing; back in the sandbox it stays put away',
      pzTorch.toggle === 0 && pzTorch.snapshot === 1 && !pzTorch.armed && pzTorch.mode !== 'torch' && pzTorch.torch === 'unavailable' && pzTorch.burning === 0 && !backTorch.armed && !backTorch.flame,
      JSON.stringify({ pzTorch, backTorch }),
    )

    // ---- 12. The Torch at the cap: nothing ignites, nothing is queued ----
    await fresh()
    const e12 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setDestructible(false) // char in place: no embers to land on the spare block
      const ids = []
      for (let i = 0; i < 25; i++) ids.push(e.debugSpawnAt('cube', ((i % 5) - 2) * 1.5, 0.475, (Math.floor(i / 5) - 2) * 1.5, 0, 'wood'))
      e.debugAdvance(1)
      const lit = ids.slice(0, 24).map((id) => e.debugTorch(id))
      const spare = ids[24]
      const r = e.debugTorch(spare)
      let touched = 0
      let lateBurn = false
      for (let k = 0; k < 70; k++) {
        fx.tick()
        const b = fx.body(spare)
        if (b.burning) lateBurn = true
        if (b.exposureTicks > 0) touched++
      }
      const s = e.debugSnapshot()
      return { lit: [...new Set(lit)], r, burningNow: s.fire.burning, charred: s.bodies.filter((b) => b.hasBurned).length, lateBurn, touched, spareIgnitions: fx.ignitionsOf(spare).length, maxBurning: s.fire.maxBurning, again: e.debugTorch(spare) }
    })
    check(
      'fire 12: with 24 burning a Torch tap on wood does nothing and isn\'t queued (still unlit after the others burn out)',
      e12.lit.join() === 'ignited' && e12.r === 'capped' && e12.maxBurning === 24 && !e12.lateBurn && e12.touched === 0 && e12.spareIgnitions === 0 && e12.charred === 24 && e12.burningNow === 0 && e12.again === 'ignited',
      JSON.stringify(e12),
    )

    // ---- 13. Hot metal (T > 0.7) lights wood after 1 s of exposure ----
    await fresh()
    const e13 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const w = e.debugSpawnAt('cube', -1.6, 0.475, 0, 0, 'wood')
      const m = e.debugSpawnAt('cube', -1.6, 1.426, 0, 0, 'metal')
      const w2 = e.debugSpawnAt('cube', 1.6, 0.475, 0, 0, 'wood')
      const m2 = e.debugSpawnAt('cube', 1.6, 1.426, 0, 0, 'metal')
      e.debugAdvance(1)
      e.pinTemp(m, 0.72)
      e.pinTemp(m2, 0.68) // at or below 0.7: not a source
      let first = null
      let lit = null
      for (let k = 0; k < 40; k++) {
        fx.tick()
        const [a] = fx.bodies([w])
        if (first === null && a.exposureTicks > 0) first = k
        if (lit === null && a.burning) lit = k
      }
      const b2 = fx.body(w2)
      const g = fx.ignitionsOf(w)[0]
      return { first, lit, src: g?.sources.find((x) => x.id === m) ?? null, cause: g?.cause, cool: { burning: b2.burning, exposure: b2.exposureTicks, touching: e.debugContacts(w2).touching.includes(m2) } }
    })
    check(
      'fire 13: metal held above 0.7 lights the wood it touches after 1 s of exposure (0.68 never does)',
      e13.first === 0 && e13.lit === 9 && e13.cause === 'spread' && e13.src?.kind === 'metal' && e13.src.temp === 0.72 && !e13.cool.burning && e13.cool.exposure === 0 && e13.cool.touching,
      JSON.stringify(e13),
    )

    // ---- 14. The exposure timer survives 2-tick contact gaps and resets after 3 ----
    await fresh()
    const e14 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const run = (x, gap) => {
        const w = e.debugSpawnAt('cube', x, 0.475, 0, 0, 'wood')
        const m = e.debugSpawnAt('cube', x, 0.475, 2.6, 0, 'metal')
        e.debugAdvance(1)
        e.pinTemp(m, 1)
        fx.tick()
        const on = () => e.debugPlace(m, x, 1.426, 0)
        const off = () => e.debugPlace(m, x, 0.475, 2.6)
        const log = []
        const note = (tag) => {
          const b = fx.body(w)
          log.push(`${tag}:${b.exposureTicks}/${b.exposureGap}${b.burning ? '🔥' : ''}`)
        }
        on()
        for (let k = 0; k < 5; k++) fx.tick()
        note('on5')
        off()
        for (let k = 0; k < gap; k++) {
          fx.tick()
          note('off')
        }
        on()
        let litAfter = null
        for (let k = 1; k <= 12 && litAfter === null; k++) {
          fx.tick()
          if (fx.body(w).burning) litAfter = k
        }
        note('end')
        return { litAfter, log: log.join(' ') }
      }
      return { two: run(-1.6, 2), three: run(1.6, 3) }
    })
    check(
      'fire 14: the exposure timer survives a 2-tick contact gap (5 + 5 ticks lights it) and resets after 3 (needs 10 more)',
      e14.two.litAfter === 5 && e14.three.litAfter === 10 && /off:5\/2/.test(e14.two.log) && /off:0\/0$|off:0\/0 /.test(e14.three.log),
      JSON.stringify(e14),
    )

    // ---- 15. A deferred spread ignition fires once a slot frees up ----
    await fresh()
    const e15 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      e.setDestructible(false)
      const ids = []
      for (let i = 0; i < 24; i++) ids.push(e.debugSpawnAt('cube', ((i % 5) - 2) * 1.5, 0.475, (Math.floor(i / 5) - 2) * 1.5, 0, 'wood'))
      const x = e.debugSpawnAt('cube', 3, 0.475, 3, 0, 'wood')
      const m = e.debugSpawnAt('cube', 3, 1.426, 3, 0, 'metal')
      e.debugAdvance(1)
      e.debugTorch(ids[0])
      fx.ticks(5)
      ids.slice(1).forEach((id) => e.debugTorch(id)) // 24 burning, the first 0.5 s ahead
      e.pinTemp(m, 1)
      let readyAt = null
      let deferred = 0
      let litAt = null
      let maxB = 0
      const t0 = e.simTime
      for (let k = 0; k < 80 && litAt === null; k++) {
        fx.tick()
        const s = e.debugSnapshot()
        const b = s.bodies.find((o) => o.id === x)
        maxB = Math.max(maxB, s.fire.burning)
        if (readyAt === null && b.exposureTicks >= 10) readyAt = e.simTime - t0
        if (!b.burning && b.exposureTicks >= 10 && s.fire.last.deferred > 0) deferred++
        if (b.burning) litAt = e.simTime - t0
      }
      const s = e.debugSnapshot()
      const firstOut = s.fire.burnOuts.find((o) => o.id === ids[0])
      const g = fx.ignitionsOf(x)[0]
      return { readyAt, deferred, litAt, firstOutAt: firstOut ? firstOut.time - t0 : null, burningAfter: g?.burningAfter, cause: g?.cause, maxB, burning: s.fire.burning }
    })
    check(
      'fire 15: a spread ignition over the cap waits (retried each tick) and fires the tick a slot frees up',
      e15.readyAt !== null && e15.readyAt <= 1.05 && e15.deferred >= 40 && e15.litAt !== null && Math.abs(e15.litAt - e15.firstOutAt) < 1e-9 && e15.cause === 'spread' && e15.burningAfter === 24 && e15.maxB === 24,
      JSON.stringify(e15),
    )

    // ---- 16. Igniting sleeping wood wakes nothing (the crumble later does) ----
    await fresh()
    const e16 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const a = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      const b = e.debugSpawnAt('cube', 0, 1.426, 0, 0, 'wood')
      const c = e.debugSpawnAt('cube', 0.951, 0.475, 0, 0, 'wood')
      const m = e.debugSpawnAt('cube', -0.951, 0.475, 0, 0, 'metal')
      const all = [a, b, c, m]
      let settle = 0
      while (settle < 15 && fx.bodies(all).some((o) => !o.sleeping)) {
        e.debugAdvance(1)
        settle++
      }
      const asleep0 = fx.bodies(all).every((o) => o.sleeping)
      e.debugTorch(a)
      const right = fx.bodies(all).map((o) => o.sleeping)
      let woke = 0
      for (let k = 0; k < 55; k++) {
        fx.tick()
        if (fx.bodies(all).some((o) => !o.sleeping)) woke++
      }
      const s = e.debugSnapshot()
      const ign = s.fire.ignitions.map((g) => [g.id === a ? 'a' : g.id === b ? 'b' : g.id === c ? 'c' : g.id, g.sleeping])
      // The burn-out crumble goes through the shatter path, which wakes its neighbours.
      while (!e.debugSnapshot().fire.crumbles.some((x) => x.id === a) && settle++ < 600) e.debugAdvance(1 / 60)
      e.debugAdvance(2 / 60)
      const after = fx.bodies([b, c, m]).map((o) => o && o.sleeping)
      return { asleep0, right, woke, ign, metalT: +fx.body(m)?.temp.toFixed(2), after }
    })
    check(
      'fire 16: lighting sleeping wood wakes neither it nor its neighbours; the fire spreads through the sleeping stack',
      e16.asleep0 && e16.right.every(Boolean) && e16.woke === 0 && e16.ign.length === 3 && e16.ign.every(([, sl]) => sl) && e16.metalT > 0,
      JSON.stringify(e16),
    )
    check('fire 16: the burn-out crumble then wakes its neighbours (the shatter path)', e16.after.filter((x) => x === false).length >= 2, JSON.stringify(e16.after))

    // ---- 17. Crumble at the body cap with zero fragments removes the body ----
    await fresh()
    const e17 = await ev(() => {
      const e = window.__playground
      e.setDestructible(false)
      // Columns of cubes, five high: they settle and sleep within a couple of seconds. (Mixed
      // stacks are not stable: a sphere column can balance for seconds and then topple, and a
      // body falling from the top once shatters are back on breaks too, leaving no fragments
      // at the cap, which would spoil the count.)
      let wood = -1
      for (let i = 0; i < 150; i++) {
        const id = e.debugSpawnAt('cube', ((i % 6) - 2.5) * 1.0, 0.6 + Math.floor(i / 30) * 1.0, ((Math.floor(i / 6) % 5) - 2) * 1.0, 0, i === 0 ? 'wood' : 'standard')
        if (i === 0) wood = id
      }
      let settle = 0
      let vmax = Infinity
      do {
        e.debugAdvance(1)
        vmax = Math.max(0, ...e.debugSnapshot().bodies.map((b) => Math.hypot(...b.vel)))
      } while (++settle < 10 && (settle < 2 || e.debugSnapshot().bodies.some((b) => !b.sleeping)))
      e.setDestructible(true)
      e.debugBlockRecycling(true) // every slot held: the shatter cap yields no fragments
      const n0 = e.debugSnapshot().bodies.length
      e.debugTorch(wood)
      const t0 = e.simTime
      while (!e.debugSnapshot().fire.crumbles.some((c) => c.id === wood) && e.simTime - t0 < 7) e.debugAdvance(1 / 60)
      e.debugAdvance(0.1)
      const s = e.debugSnapshot()
      e.debugBlockRecycling(false)
      const c = s.fire.crumbles.find((x) => x.id === wood)
      return { n0, settled: [settle, +vmax.toFixed(2)], n: s.bodies.length, crumble: c && { reason: c.reason, embers: c.embers.length }, gone: !s.bodies.some((b) => b.id === wood), burning: s.fire.burning, embers: s.fire.embers, debris: s.bodies.filter((b) => b.isDebris).length }
    })
    check(
      'fire 17: a burn-out crumble at the 150-body cap that gets zero fragments removes the body',
      e17.n0 === 150 && e17.crumble?.reason === 'burn-out' && e17.crumble.embers === 0 && e17.gone && e17.n === 149 && e17.burning === 0 && e17.embers === 0 && e17.debris === 0,
      JSON.stringify(e17),
    )

    // ---- 18. Freeze pauses every fire timer; Clear All removes fires and embers ----
    await fresh()
    const e18 = await ev(async () => {
      const e = window.__playground
      const fx = window.__fx
      const { embers } = fx.crumble(-2.4, 0)
      const lit = e.debugSpawnAt('cube', 0, 0.475, -2, 0, 'wood')
      const w = e.debugSpawnAt('cube', 2.4, 0.475, 0, 0, 'wood')
      const m = e.debugSpawnAt('cube', 2.4, 1.426, 0, 0, 'metal')
      e.debugAdvance(0.4)
      e.debugTorch(lit)
      e.pinTemp(m, 1)
      fx.ticks(4)
      const read = () => {
        const s = e.debugSnapshot()
        const at = (id) => s.bodies.find((b) => b.id === id)
        return { burn: at(lit).burnTicks, exposure: at(w).exposureTicks, embers: embers.map((id) => at(id)?.temp ?? null).filter((t) => t !== null) }
      }
      const before = read()
      e.setFrozen(true)
      await new Promise((r) => setTimeout(r, 1000)) // real time passes while frozen
      e.debugAdvance(0.5) // so does forced stepping
      const frozen = read()
      e.setFrozen(false)
      fx.ticks(3)
      const thawed = read()
      return { before, frozen, thawed }
    })
    const sameEmbers = e18.frozen.embers.length > 0 && e18.frozen.embers.every((t, i) => t === e18.before.embers[i])
    check(
      'fire 18: Freeze pauses burn, exposure and ember cooling; they resume on unfreeze',
      e18.before.burn === 4 && e18.before.exposure === 4 && e18.frozen.burn === 4 && e18.frozen.exposure === 4 && sameEmbers && e18.thawed.burn === 7 && e18.thawed.exposure === 7 && e18.thawed.embers.every((t, i) => t < e18.frozen.embers[i]),
      JSON.stringify(e18),
    )
    const e18c = await ev(async () => {
      const e = window.__playground
      const s0 = e.debugSnapshot()
      e.clearAll()
      e.debugAdvance(0.6)
      await new Promise((r) => setTimeout(r, 500))
      const s = e.debugSnapshot()
      const id = e.debugSpawnAt('cube', 0, 0.475, 0, 0, 'wood')
      const b = e.debugSnapshot().bodies.find((x) => x.id === id)
      return { had: { burning: s0.fire.burning, embers: s0.fire.embers }, bodies: s.bodies.length, burning: s.fire.burning, embers: s.fire.embers, ignitions: s.fire.ignitions.length, crumbles: s.fire.crumbles.length, fresh: [b.flammable, b.burning, b.hasBurned, b.char, b.fireGlow] }
    })
    check(
      'fire 18: Clear All removes every fire and ember (new wood starts fresh)',
      e18c.had.burning === 1 && e18c.had.embers > 0 && e18c.bodies === 0 && e18c.burning === 0 && e18c.embers === 0 && e18c.ignitions === 0 && e18c.crumbles === 0 && e18c.fresh.join() === 'true,false,false,0,0',
      JSON.stringify(e18c),
    )

    // ---- 19. Puzzle levels play exactly as before (fire stashed as charred, restored on exit) ----
    await fresh()
    const e19 = await ev(() => {
      const e = window.__playground
      const fx = window.__fx
      const charred = fx.charred(-2.4, -1)
      const lit = e.debugSpawnAt('cube', 0, 0.475, -1, 0, 'wood')
      const plain = e.debugSpawnAt('cube', 2.4, 0.475, -1, 0, 'wood')
      fx.crumble(0, 2.2)
      e.debugAdvance(0.1)
      e.debugTorch(lit)
      e.debugAdvance(0.5)
      const s0 = e.debugSnapshot()
      e.enterPuzzle(0)
      const ticks0 = e.debugSnapshot().heat.ticks
      const shots = []
      for (const [level, power, yaw] of [[0, 0.82, 0], [0, 0.3, 0], [1, 0.69, 0], [2, 0.74, 12], [2, 0.65, 0], [2, 0.3, 0]]) {
        e.setPuzzleLevel(level)
        e.resetPuzzle()
        e.debugAdvance(0.2)
        const d0 = e.debugSnapshot().detonations.length
        e.debugFire(power, yaw)
        let s = e.debugSnapshot()
        for (let t = 0; t < 12 && !s.puzzle.result; t += 0.25) {
          e.debugAdvance(0.25)
          s = e.debugSnapshot()
        }
        shots.push({ level, result: s.puzzle.result, blasts: s.detonations.length - d0, burning: s.fire.burning, embers: s.fire.embers, wood: s.bodies.filter((b) => b.element === 'wood').length })
      }
      const sp = e.debugSnapshot()
      const torch = e.debugTorch(sp.bodies.find((b) => b.role === 'block' || b.role === 'target').id)
      const ticksDuring = sp.heat.ticks - ticks0
      e.setPuzzleLevel(0)
      e.exitPuzzle()
      e.setFrozen(false)
      const back = e.debugSnapshot().bodies.map((b) => ({ x: Math.round(b.pos[0]), hasBurned: b.hasBurned, burning: b.burning, flammable: b.flammable, debris: b.isDebris }))
      return { had: { burning: s0.fire.burning, embers: s0.fire.embers }, shots, torch, ticksDuring, back, ids: [charred, lit, plain] }
    })
    const want19 = [['won', 0], ['lost', 0], ['won', 0], ['won', 1], ['won', 0], ['lost', 0]]
    check(
      'fire 19: Puzzle levels play exactly as before (scripted wins and losses on L1–L3), with no fire, heat ticks or Torch',
      e19.had.burning === 1 && e19.had.embers > 0 && e19.shots.every((s, i) => s.result === want19[i][0] && (want19[i][1] ? s.blasts >= 1 : true) && s.burning === 0 && s.embers === 0 && s.wood === 0) && e19.torch === 'unavailable' && e19.ticksDuring === 0,
      JSON.stringify(e19.shots.map((s) => `L${s.level + 1} ${s.result}${s.blasts ? ' (blast)' : ''}`)),
    )
    check(
      'fire 19: exiting Puzzle restores the sandbox: the burning block comes back charred, the rest as they were, no embers',
      e19.back.length === 3 && e19.back.map((b) => b.x).join() === '-2,0,2' && e19.back[0].hasBurned && e19.back[1].hasBurned && !e19.back[1].burning && !e19.back[1].flammable && e19.back[2].flammable && e19.back.every((b) => !b.debris),
      JSON.stringify(e19.back),
    )

    await ev(() => {
      const e = window.__playground
      e.setDestructible(true)
      e.clearAll()
    })
    await sleep(400)
  }

  // =====================================================================
  // Pass 4A-2b: fire particles, fire audio and the ignition haptic
  // (test 1, sliced burning wood, sits with the 4A-2a slice checks above)
  // =====================================================================
  {
    const ev = (fn, arg) => page.evaluate(fn, arg)
    const fresh = async () => {
      await ev(() => {
        const e = window.__playground
        e.setFrozen(false)
        e.setGravity(-9.81)
        e.setDestructible(true)
        e.debugBlockRecycling(false)
        e.clearAll()
        e.debugAdvance(0.4)
        e.debugFireReset()
      })
      await sleep(450)
    }
    await closeDrawer()
    if (await ev(() => window.__audio.muted)) {
      await page.tap('button[aria-label="Mute sound"]')
      await sleep(200)
    }
    await ev(() => {
      const e = window.__playground
      e.setTheme('industrial')
      e.setMode('interact')
      e.resetCamera()
      window.__fx2 = {
        // `n` wood cubes on the floor, 1.3 apart (not touching), or `gap` apart (0.951: touching).
        grid: (n, gap = 1.3, cols = 6) => {
          const rows = Math.ceil(n / cols)
          const ids = []
          for (let i = 0; i < n; i++) {
            const c = i % cols
            const r = Math.floor(i / cols)
            ids.push(e.debugSpawnAt('cube', (c - (cols - 1) / 2) * gap, 0.475, (r - (rows - 1) / 2) * gap, 0, 'wood'))
          }
          return ids
        },
        // Light a wood cube at (x, z) and run it to its burn-out crumble; returns its embers.
        crumble: (x, z) => {
          const id = e.debugSpawnAt('cube', x, 0.475, z, 0, 'wood')
          e.debugAdvance(0.5)
          e.debugTorch(id)
          const t0 = e.simTime
          const found = () => e.debugSnapshot().fire.crumbles.find((c) => c.id === id)
          while (!found() && e.simTime - t0 < 7) e.debugAdvance(1 / 60)
          return { id, embers: found()?.embers ?? [] }
        },
        P: () => e.debugSnapshot().fire.particles,
        cues: () => ({ ...window.__audio.fireCues }),
        crackle: () => window.__audio.fireState,
        buzz: () => e.debugSnapshot().fire.igniteBuzz,
        diff: (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k] - a[k]])),
      }
    })
    const fireState = () => ev(() => ({ ...window.__fx2.crackle(), burning: window.__playground.debugSnapshot().fire.burning }))

    // ---- 2. The pool never holds more than 200 particles ----
    await fresh()
    const e2 = await ev(() => {
      const e = window.__playground
      const made = e.debugFireFx({ fill: 'spark', n: 300, at: [0, 3, 0] })
      e.debugAdvance(1.0)
      return { made, after: window.__fx2.P() }
    })
    check(
      'fire fx 2: the particle pool is capped at 200 (300 spark requests → 200 live, 100 dropped)',
      e2.made.count === 200 && e2.made.sparks === 200 && e2.made.dropped.spark === 100 && e2.made.peak === 200 && e2.after.count === 0,
      `live ${e2.made.count}, dropped ${e2.made.dropped.spark}, peak ${e2.made.peak}; 1 s later ${e2.after.count}`,
    )

    // ---- 3. At the cap flames are kept; smoke, then sparks, give way ----
    await fresh()
    const e3 = await ev(() => {
      const e = window.__playground
      const { grid, P } = window.__fx2
      e.setDestructible(false)
      const ids = grid(24)
      e.debugAdvance(0.5)
      e.debugFireReset()
      e.debugFireFx({ fill: 'smoke', n: 120, at: [0, 4, 0] })
      const full = e.debugFireFx({ fill: 'spark', n: 80, at: [0, 4, 0] })
      const smokeMore = e.debugFireFx({ fill: 'smoke', n: 10 }) // pool full: smoke is dropped
      const sparkMore = e.debugFireFx({ fill: 'spark', n: 10 }) // a spark replaces the oldest smoke
      const lit = ids.map((id) => e.debugTorch(id))
      e.debugAdvance(1 / 60) // flames are placed on the next step
      const flamed = P()
      const sparkLate = e.debugFireFx({ fill: 'spark', n: 10 }) // no smoke left: sparks are dropped
      e.debugAdvance(1.2) // the sparks burn out; the flames carry on
      const later = P()
      const burning = e.debugSnapshot().fire.burning
      e.setDestructible(true)
      const pick = (s) => ({ count: s.count, flames: s.flames, sparks: s.sparks, smoke: s.smoke, dropped: s.dropped, evicted: s.evicted })
      return { lit: lit.filter((r) => r === 'ignited').length, full: pick(full), smokeMore: pick(smokeMore), sparkMore: pick(sparkMore), flamed: pick(flamed), sparkLate: pick(sparkLate), later: pick(later), burning }
    })
    check(
      'fire fx 3: at the cap, smoke is dropped first, sparks replace smoke, and 24 fires still get all 144 flames',
      e3.lit === 24 &&
        e3.full.count === 200 && e3.full.smoke === 120 && e3.full.sparks === 80 &&
        e3.smokeMore.count === 200 && e3.smokeMore.dropped.smoke === 10 &&
        e3.sparkMore.sparks === 90 && e3.sparkMore.smoke === 110 && e3.sparkMore.evicted.smoke === 10 &&
        e3.flamed.flames === 144 && e3.flamed.smoke === 0 && e3.flamed.sparks === 56 && e3.flamed.count === 200 && e3.flamed.evicted.smoke === 120 && e3.flamed.evicted.spark === 34 && e3.flamed.dropped.flame === 0,
      `full ${e3.full.smoke} smoke + ${e3.full.sparks} sparks; +10 smoke dropped ${e3.smokeMore.dropped.smoke}; +10 sparks → ${e3.sparkMore.sparks} sparks/${e3.sparkMore.smoke} smoke; 24 lit → ${e3.flamed.flames} flames, ${e3.flamed.sparks} sparks, ${e3.flamed.smoke} smoke (evicted ${e3.flamed.evicted.smoke} smoke, ${e3.flamed.evicted.spark} sparks)`,
    )
    check(
      'fire fx 3: with only flames and sparks left, new sparks are dropped and no flame ever is',
      e3.sparkLate.dropped.spark === 10 && e3.sparkLate.sparks === 56 && e3.later.flames === 144 && e3.later.sparks === 0 && e3.burning === 24 && e3.later.dropped.flame === 0,
      JSON.stringify({ sparkLate: e3.sparkLate.dropped, later: { flames: e3.later.flames, sparks: e3.later.sparks, count: e3.later.count } }),
    )

    // ---- 4. Freeze pauses the particles; Clear All and Puzzle entry remove them ----
    await fresh()
    const e4 = await ev(async () => {
      const e = window.__playground
      const { grid, P } = window.__fx2
      e.setDestructible(false)
      const ids = grid(3)
      e.debugAdvance(0.5)
      for (const id of ids) e.debugTorch(id)
      e.debugFireFx({ fill: 'smoke', n: 5, at: [0, 3, 0] })
      e.debugAdvance(0.5)
      const pick = (s) => ({ count: s.count, flames: s.flames, clock: s.clock, ageSum: s.ageSum, drawn: s.drawn })
      const before = pick(P())
      e.setFrozen(true)
      await new Promise((r) => setTimeout(r, 800)) // real time passes; frames still render
      e.debugAdvance(0.3) // forced steps while frozen don't move them either
      const frozen = pick(P())
      e.setFrozen(false)
      e.debugAdvance(0.2)
      const thawed = pick(P())
      return { before, frozen, thawed }
    })
    check(
      'fire fx 4: Freeze pauses every particle (clock and ages stand still, still drawn); they resume on unfreeze',
      e4.before.flames === 18 && e4.frozen.count === e4.before.count && e4.frozen.clock === e4.before.clock && e4.frozen.ageSum === e4.before.ageSum && e4.frozen.drawn > 0 && Math.abs(e4.thawed.clock - e4.before.clock - 0.2) < 0.02 && e4.thawed.ageSum !== e4.before.ageSum,
      JSON.stringify(e4),
    )
    await page.tap('button[aria-label="Clear all bodies"]')
    await sleep(400)
    const e4c = await ev(() => {
      const s = window.__playground.debugSnapshot().fire
      return { count: s.particles.count, drawn: s.particles.drawn, visible: s.particles.visible, burning: s.burning }
    })
    check('fire fx 4: Clear All removes every particle', e4.thawed.count > 0 && e4c.count === 0 && e4c.drawn === 0 && !e4c.visible && e4c.burning === 0, JSON.stringify(e4c))
    const e4p = await ev(async () => {
      const e = window.__playground
      const { grid, P } = window.__fx2
      const ids = grid(2)
      e.debugAdvance(0.4)
      for (const id of ids) e.debugTorch(id)
      e.debugFireFx({ fill: 'smoke', n: 6, at: [0, 3, 0] })
      e.debugFireFx({ fill: 'spark', n: 6, at: [0, 3, 0] })
      e.debugAdvance(0.2)
      const had = P().count
      e.enterPuzzle(0)
      const entered = P().count
      e.setPuzzleLevel(0)
      e.resetPuzzle()
      e.debugAdvance(0.2)
      e.debugFire(0.82, 0)
      let max = 0
      let s = e.debugSnapshot()
      for (let t = 0; t < 12 && !s.puzzle.result; t += 0.25) {
        e.debugAdvance(0.25)
        s = e.debugSnapshot()
        max = Math.max(max, s.fire.particles.count)
      }
      await new Promise((r) => setTimeout(r, 300))
      const after = { drawn: P().drawn, crackle: window.__audio.fireState.active }
      e.exitPuzzle()
      e.setFrozen(false)
      return { had, entered, result: s.puzzle.result, max, after }
    })
    check(
      'fire fx 4: Puzzle entry removes every particle; a puzzle shot plays as before with no particles or crackle',
      e4p.had >= 24 && e4p.entered === 0 && e4p.result === 'won' && e4p.max === 0 && e4p.after.drawn === 0 && !e4p.after.crackle,
      JSON.stringify(e4p),
    )

    // ---- 5. Smoke puffs: an ember expiring, and a crumble with no room for embers ----
    await fresh()
    const e5 = await ev(() => {
      const e = window.__playground
      const { embers } = window.__fx2.crumble(0, 0)
      let seen = 0
      for (let k = 0; k < 140 && e.debugSnapshot().fire.embers > 0; k++) {
        e.debugAdvance(0.1)
        const f = e.debugSnapshot().fire
        if (!seen && f.smoke.length) seen = f.particles.smoke
      }
      const f = e.debugSnapshot().fire
      return { embers, log: f.smoke, spawned: f.particles.spawned.smoke, seen, left: f.embers }
    })
    const perEmber = e5.embers.map((id) => e5.log.filter((x) => x.id === id))
    check(
      'fire fx 5: every ember that expires goes up in a smoke puff (4 particles each)',
      e5.embers.length >= 4 && e5.left === 0 && perEmber.every((l) => l.length === 1 && l[0].cause === 'ember' && l[0].made === 4) && e5.log.length === e5.embers.length && e5.spawned === 4 * e5.embers.length && e5.seen >= 1,
      `${e5.embers.length} embers → ${e5.log.length} puffs, ${e5.spawned} smoke particles (first puff: ${e5.seen} live)`,
    )
    await fresh()
    const e5z = await ev(() => {
      const e = window.__playground
      e.setDestructible(false)
      // Columns of cubes and upright cylinders, which stay put. (A sphere stacked on a
      // sphere can roll off later and break, and at the cap, with recycling blocked, a
      // broken body is simply gone: one body short of the count below.)
      const kinds = ['cube', 'cylinder']
      let wood = -1
      for (let i = 0; i < 150; i++) {
        const id = e.debugSpawnAt(kinds[i % 2], ((i % 6) - 2.5) * 1.0, 0.6 + Math.floor(i / 30) * 1.0, ((Math.floor(i / 6) % 5) - 2) * 1.0, 0, i === 0 ? 'wood' : 'standard')
        if (i === 0) wood = id
      }
      e.debugAdvance(2)
      e.setDestructible(true)
      e.debugBlockRecycling(true)
      e.debugFireReset()
      e.debugTorch(wood)
      const t0 = e.simTime
      while (!e.debugSnapshot().fire.crumbles.some((c) => c.id === wood) && e.simTime - t0 < 7) e.debugAdvance(1 / 60)
      e.debugAdvance(0.1)
      const f = e.debugSnapshot().fire
      e.debugBlockRecycling(false)
      const c = f.crumbles.find((x) => x.id === wood)
      return { crumble: c && c.embers.length, log: f.smoke, smoke: f.particles.smoke, spawned: f.particles.spawned.smoke, bodies: e.debugSnapshot().bodies.length }
    })
    check(
      'fire fx 5: a zero-fragment crumble at the body cap leaves a smoke puff where the body was (8 particles)',
      e5z.crumble === 0 && e5z.log.length === 1 && e5z.log[0].cause === 'crumble' && e5z.log[0].made === 8 && e5z.spawned === 8 && e5z.smoke === 8 && e5z.bodies === 149,
      JSON.stringify(e5z),
    )

    // ---- 6. Crackle: gain ∝ √(burning), fades at 0 fires and on Freeze, back on unfreeze ----
    await fresh()
    const c0 = await ev(() => {
      const e = window.__playground
      e.setDestructible(false)
      window.__c6 = window.__fx2.grid(6)
      e.debugAdvance(0.5)
      const cues = window.__fx2.cues()
      e.debugTorch(window.__c6[0])
      return { cues, st: window.__fx2.crackle() }
    })
    await sleep(500)
    const c1 = await fireState()
    await ev(() => window.__c6.slice(1, 4).forEach((id) => window.__playground.debugTorch(id)))
    await sleep(500)
    const c4 = await fireState()
    await ev(() => window.__playground.setFrozen(true))
    const cf0 = await fireState()
    await sleep(800)
    const cf1 = await fireState()
    await ev(() => window.__playground.setFrozen(false))
    await sleep(500)
    const cu = await fireState()
    let co0 = null
    for (let k = 0; k < 90 && !co0; k++) {
      const st = await fireState()
      if (st.burning === 0) co0 = st
      else await sleep(100)
    }
    await sleep(100)
    const co1 = await fireState()
    await sleep(700)
    const co2 = await fireState()
    const c6cues = await ev((before) => window.__fx2.diff(before, window.__fx2.cues()), c0.cues)
    const near = (a, b) => Math.abs(a - b) <= 0.06 * b
    check(
      'fire fx 6: the crackle fades in with the first fire and its gain tracks √(burning): 0.07 at 1, 0.14 at 4',
      c0.st.active && c1.burning === 1 && near(c1.target, 0.07) && near(c1.level, c1.target) && c4.burning === 4 && near(c4.target, 0.14) && near(c4.level, c4.target) && Math.abs(c4.target / c1.target - 2) < 1e-6,
      `1 fire: target ${c1.target.toFixed(3)}, live ${c1.level.toFixed(3)}; 4 fires: target ${c4.target.toFixed(3)}, live ${c4.level.toFixed(3)}`,
    )
    check(
      'fire fx 6: Freeze fades the crackle out; unfreezing brings it back at the same level',
      !cf0.active && cf0.fading && cf0.level > 0.05 && !cf1.active && cf1.level === 0 && cu.active && near(cu.target, 0.14) && near(cu.level, 0.14),
      JSON.stringify({ frozen: [cf0.level.toFixed(3), cf1.level], thawed: [cu.target.toFixed(3), cu.level.toFixed(3)] }),
    )
    check(
      'fire fx 6: when the last fire goes out the crackle fades over about 0.5 s, then stops',
      co0 && !co0.active && co0.level > 0 && co1.level > 0 && co1.level < co0.level && co2.level === 0 && !co2.active && !co2.fading && c6cues.crackleStarts === 2 && c6cues.crackleStops === 2,
      JSON.stringify({ out: co0 && co0.level.toFixed(3), plus100ms: co1.level.toFixed(3), plus800ms: co2.level, starts: c6cues.crackleStarts, stops: c6cues.crackleStops }),
    )
    const c6c = await ev(async () => {
      const e = window.__playground
      e.clearAll()
      e.debugAdvance(0.4)
      await new Promise((r) => setTimeout(r, 300))
      const ids = window.__fx2.grid(2)
      e.debugAdvance(0.4)
      ids.forEach((id) => e.debugTorch(id))
      await new Promise((r) => setTimeout(r, 400))
      const lit = window.__fx2.crackle()
      const stops = window.__audio.fireCues.crackleStops
      e.clearAll()
      const cleared = window.__fx2.crackle()
      await new Promise((r) => setTimeout(r, 350))
      return { lit, cleared, after: window.__fx2.crackle(), stopped: window.__audio.fireCues.crackleStops - stops }
    })
    await sleep(450)
    const c6p = await ev(async () => {
      const e = window.__playground
      const ids = window.__fx2.grid(2)
      e.debugAdvance(0.4)
      ids.forEach((id) => e.debugTorch(id))
      await new Promise((r) => setTimeout(r, 400))
      const lit = window.__fx2.crackle()
      e.enterPuzzle(0)
      const entered = window.__fx2.crackle()
      e.debugAdvance(1)
      await new Promise((r) => setTimeout(r, 350))
      const after = window.__fx2.crackle()
      e.exitPuzzle()
      e.setFrozen(false)
      return { lit, entered, after }
    })
    check(
      'fire fx 6: Clear All and Puzzle entry stop the crackle',
      c6c.lit.active && !c6c.cleared.active && c6c.cleared.burning === 0 && c6c.stopped === 1 && c6c.after.level === 0 && !c6c.after.fading && c6p.lit.active && !c6p.entered.active && c6p.after.level === 0 && !c6p.after.active,
      JSON.stringify({ clear: [c6c.lit.level.toFixed(3), c6c.after.level], puzzle: [c6p.lit.level.toFixed(3), c6p.after.level] }),
    )

    // ---- 7 & 9. A fast spread in real time: whooshes ≤ 4 a second, ignition buzzes ≤ 1 per 500 ms ----
    await fresh()
    await sleep(1100) // an empty whoosh window
    const s7 = await ev(() => {
      const e = window.__playground
      e.setDestructible(false)
      const ids = window.__fx2.grid(25, 0.951, 5) // 5 × 5, every neighbour touching
      e.debugAdvance(1)
      e.debugFireReset()
      window.__vib.length = 0
      const start = { cues: window.__fx2.cues(), buzz: window.__fx2.buzz(), times: window.__audio.whooshTimes.length }
      e.debugTorch(ids[12])
      return start
    })
    await sleep(4500)
    const e7 = await ev((start) => {
      const e = window.__playground
      const f = e.debugSnapshot().fire
      const times = window.__audio.whooshTimes.slice(-(window.__audio.fireCues.whoosh - start.cues.whoosh))
      let worst = 0
      for (let i = 0; i < times.length; i++) worst = Math.max(worst, times.filter((t) => t >= times[i] && t < times[i] + 1).length)
      const buzzes = window.__vib.filter((v) => v.p === 15).map((v) => v.t)
      const gaps = buzzes.slice(1).map((t, i) => t - buzzes[i])
      return {
        ignitions: f.ignitions.length,
        span: f.ignitions.length ? f.ignitions[f.ignitions.length - 1].time - f.ignitions[0].time : 0,
        cues: window.__fx2.diff(start.cues, window.__fx2.cues()),
        buzz: window.__fx2.diff(start.buzz, window.__fx2.buzz()),
        worst,
        buzzes: buzzes.length,
        minGap: gaps.length ? Math.min(...gaps) : null,
      }
    }, s7)
    await ev(() => window.__playground.setDestructible(true))
    check(
      'fire fx 7: a fast spread asks for a whoosh on every ignition, but at most 4 play in any second',
      e7.ignitions >= 12 && e7.cues.whoosh + e7.cues.whooshLimited === e7.ignitions && e7.cues.whooshLimited >= 1 && e7.worst <= 4 && e7.cues.whooshVoiced === e7.cues.whoosh,
      `${e7.ignitions} ignitions in ${e7.span.toFixed(1)} s → ${e7.cues.whoosh} whooshes (${e7.cues.whooshLimited} skipped), at most ${e7.worst} in any 1 s`,
    )
    check(
      'fire fx 9: during the spread the ignition buzz (15 ms) fires at most once per 500 ms',
      e7.buzz.requested === e7.ignitions && e7.buzz.buzzed === e7.buzzes && e7.buzzes >= 2 && e7.buzzes < e7.ignitions && e7.minGap >= 499,
      `${e7.buzz.requested} ignitions → ${e7.buzzes} buzzes, closest ${e7.minGap?.toFixed(0)} ms apart`,
    )

    // ---- 8, 9 & 10. Torch bursts, Mute, and the fizz at the 24-fire cap ----
    await fresh()
    const t8a = await ev(() => {
      const e = window.__playground
      e.setDestructible(false)
      window.__t8 = window.__fx2.grid(25)
      e.debugAdvance(0.5)
      e.debugFireReset()
      window.__vib.length = 0
      const buzz0 = window.__fx2.buzz()
      const cues0 = window.__fx2.cues()
      const lit = window.__t8.slice(0, 5).map((id) => e.debugTorch(id))
      return { lit, buzz: window.__fx2.diff(buzz0, window.__fx2.buzz()), vib: window.__vib.map((v) => v.p), cues0, buzz0 }
    })
    await sleep(600)
    const t8b = await ev(() => {
      const e = window.__playground
      const r = e.debugTorch(window.__t8[5])
      return { r, vib: window.__vib.map((v) => v.p) }
    })
    check(
      'fire fx 9: five Torch ignitions at once give one 15 ms buzz; another 600 ms later gives a second',
      t8a.lit.every((r) => r === 'ignited') && t8a.buzz.requested === 5 && t8a.buzz.buzzed === 1 && t8a.vib.join() === '15' && t8b.r === 'ignited' && t8b.vib.join() === '15,15',
      JSON.stringify({ burst: t8a.buzz, vib: t8b.vib }),
    )
    await sleep(300)
    const m0 = await fireState()
    await page.tap('button[aria-label="Mute sound"]')
    await sleep(150)
    const m1 = await ev(() => {
      const e = window.__playground
      const st = window.__fx2.crackle()
      const cues = window.__fx2.cues()
      const lit = window.__t8.slice(6, 24).map((id) => e.debugTorch(id))
      const capped = e.debugTorch(window.__t8[24])
      return { st, master: window.__audio.masterLevel, muted: window.__audio.muted, lit: lit.filter((r) => r === 'ignited').length, capped, cues: window.__fx2.diff(cues, window.__fx2.cues()), crackle: window.__fx2.crackle(), burning: e.debugSnapshot().fire.burning }
    })
    check(
      'fire fx 10: Mute cuts the crackle and silences whooshes and the fizz (cues still counted, none voiced)',
      m0.active && m1.muted && m1.master === 0 && !m1.st.active && m1.st.level === 0 && m1.lit === 18 && m1.burning === 24 && m1.cues.whoosh + m1.cues.whooshLimited === 18 && m1.cues.whooshVoiced === 0 && m1.capped === 'capped' && m1.cues.fizz === 1 && m1.cues.fizzVoiced === 0 && !m1.crackle.active,
      JSON.stringify({ before: m0.level.toFixed(3), muted: m1.st.level, cues: m1.cues }),
    )
    await page.tap('button[aria-label="Mute sound"]')
    await sleep(500)
    const f8 = await ev(() => {
      const e = window.__playground
      const s0 = e.debugSnapshot().fire
      const cues = window.__fx2.cues()
      const buzz = window.__fx2.buzz()
      const vib = window.__vib.length
      const r = e.debugTorch(window.__t8[24])
      const s = e.debugSnapshot().fire
      const b = e.debugSnapshot().bodies.find((x) => x.id === window.__t8[24])
      return {
        r,
        crackle: window.__fx2.crackle(),
        cues: window.__fx2.diff(cues, window.__fx2.cues()),
        buzz: window.__fx2.diff(buzz, window.__fx2.buzz()),
        newVib: window.__vib.length - vib,
        ignitions: s.ignitions.length - s0.ignitions.length,
        burning: s.burning,
        body: { burning: b.burning, flammable: b.flammable, hasBurned: b.hasBurned },
      }
    })
    check(
      'fire fx 10: unmuted, the crackle comes back at the 24-fire level',
      f8.crackle.active && Math.abs(f8.crackle.target - 0.07 * Math.sqrt(24)) < 1e-9,
      `target ${f8.crackle.target.toFixed(3)}, live ${f8.crackle.level.toFixed(3)}`,
    )
    check(
      'fire fx 8: a wood tap at the 24-fire cap plays a fizz and nothing ignites (nothing queued)',
      f8.r === 'capped' && f8.cues.fizz === 1 && f8.cues.fizzVoiced === 1 && f8.cues.whoosh === 0 && f8.ignitions === 0 && f8.burning === 24 && !f8.body.burning && f8.body.flammable && !f8.body.hasBurned,
      JSON.stringify(f8),
    )
    check('fire fx 9: the fizz triggers no haptic', f8.buzz.requested === 0 && f8.newVib === 0, JSON.stringify({ buzz: f8.buzz, vib: f8.newVib }))

    // ---- 11. A photo snapshot includes the particles ----
    await fresh()
    const e11 = await ev(async () => {
      const e = window.__playground
      e.setDestructible(false)
      const ids = window.__fx2.grid(6)
      e.debugAdvance(0.5)
      ids.forEach((id) => e.debugTorch(id))
      e.debugAdvance(0.6)
      e.setFrozen(true)
      await new Promise((r) => setTimeout(r, 700)) // let the blocks' pop-in finish (it runs in real time)
      const grab = async () => {
        const blob = await e.capturePhoto()
        const bmp = await createImageBitmap(blob)
        const oc = new OffscreenCanvas(bmp.width, bmp.height)
        const c = oc.getContext('2d')
        c.drawImage(bmp, 0, 0)
        return { w: bmp.width, h: bmp.height, data: c.getImageData(0, 0, bmp.width, bmp.height).data, drawn: e.debugSnapshot().fire.particles.drawn }
      }
      const shown = await grab()
      e.debugFireFx({ hidden: true })
      const hidden = await grab()
      e.debugFireFx({ hidden: false })
      const again = await grab()
      const compare = (a, b) => {
        let diff = 0
        let warm = 0
        for (let i = 0; i < a.length; i += 4) {
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) {
            diff++
            if (a[i] > a[i + 2] + 40) warm++
          }
        }
        return { diff, warm }
      }
      const withVsWithout = compare(shown.data, hidden.data)
      const control = compare(shown.data, again.data)
      e.setFrozen(false)
      return { drawn: [shown.drawn, hidden.drawn, again.drawn], size: [shown.w, shown.h], withVsWithout, control }
    })
    check(
      'fire fx 11: a photo snapshot includes the particles (warm pixels that vanish when they are hidden)',
      e11.drawn[0] >= 36 && e11.drawn[1] === 0 && e11.drawn[2] === e11.drawn[0] && e11.withVsWithout.diff >= 200 && e11.withVsWithout.warm >= e11.withVsWithout.diff * 0.5 && e11.control.diff <= e11.withVsWithout.diff * 0.02,
      `${e11.size.join('×')} photo, ${e11.drawn[0]} particles drawn; ${e11.withVsWithout.diff} px differ without them (${e11.withVsWithout.warm} warm); control ${e11.control.diff} px`,
    )

    // ---- 12 (and 2). The 40-block loop test with particles on: rules, the 200 cap, and timing ----
    // The same pile as fire 7, with the same precondition: a dense pile (≥ 35 contacts),
    // rebuilt with the next seed up to three times, since how it settles varies.
    let pile = null
    for (let attempt = 0; attempt < 3 && !(pile && pile.pairs >= 35); attempt++) {
      await fresh()
      pile = await ev((attempt) => {
        const e = window.__playground
        e.setDestructible(false)
        let seed = 7 + 1000 * attempt
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
        const ids = []
        for (let batch = 0; batch < 5; batch++) {
          for (let i = 0; i < 8; i++) {
            const gx = (i % 3) - 1
            const gz = Math.floor(i / 3) - 1
            ids.push(e.debugSpawnAt('cube', gx * 1.02 + (rnd() - 0.5) * 0.3, 2.2 + batch * 0.9 + (i % 2) * 1.1, gz * 1.02 + (rnd() - 0.5) * 0.3, rnd() * Math.PI, 'wood'))
          }
          e.debugAdvance(1.6)
        }
        e.debugAdvance(4)
        const deg = ids.map((id) => e.debugContacts(id)?.touching.length ?? -1)
        window.__pile12 = { ids, deg }
        return { n: e.debugSnapshot().bodies.length, pairs: deg.reduce((a, b) => a + b, 0) / 2, attempt: attempt + 1 }
      }, attempt)
    }
    pile.lit = await ev(() => {
      const e = window.__playground
      const { ids, deg } = window.__pile12
      e.setDestructible(true)
      const start = ids[deg.indexOf(Math.max(...deg))]
      e.debugFireReset()
      return e.debugTorch(start)
    })
    const runs = []
    for (let k = 0; k < 12; k++) {
      runs.push(
        await ev(() => {
          const e = window.__playground
          const samples = []
          const t = { steps: 0, avg: 0, p95: 0, max: 0, over16: 0 }
          for (let j = 0; j < 5; j++) {
            const r = e.debugAdvanceTimed(1)
            t.avg = (t.avg * t.steps + r.avg * r.steps) / (t.steps + r.steps)
            t.steps += r.steps
            t.p95 = Math.max(t.p95, r.p95)
            t.max = Math.max(t.max, r.max)
            t.over16 += r.over16
            const s = e.debugSnapshot()
            samples.push({ count: s.fire.particles.count, flames: s.fire.particles.flames, burning: s.fire.burning, bodies: s.bodies.length })
          }
          const s = e.debugSnapshot()
          const ab = e.debugRenderAB(5) // frames with and without the particles, interleaved
          return { ...t, samples, bodies: s.bodies.length, burning: s.fire.burning, particles: s.fire.particles.count, ab }
        }),
      )
    }
    const loop = await ev(() => {
      const s = window.__playground.debugSnapshot()
      const ids = s.fire.ignitions.map((g) => g.id)
      return {
        ignitions: ids.length,
        twice: ids.length - new Set(ids).size,
        debris: s.fire.ignitions.filter((g) => g.isDebris).length,
        maxBurning: s.fire.maxBurning,
        peak: s.fire.peakBodies,
        refused: s.fire.refused,
        crumbles: s.fire.crumbles.length,
        embers: s.fire.crumbles.reduce((a, c) => a + c.embers.length, 0),
        burning: s.fire.burning,
        p: s.fire.particles,
        smoke: s.fire.smoke.length,
      }
    })
    const samples = runs.flatMap((r) => r.samples)
    const steps = runs.reduce((a, r) => a + r.steps, 0)
    const avgMs = runs.reduce((a, r) => a + r.avg * r.steps, 0) / steps
    const p95 = Math.max(...runs.map((r) => r.p95))
    const maxMs = Math.max(...runs.map((r) => r.max))
    const over16 = runs.reduce((a, r) => a + r.over16, 0)
    const outAt = runs.findIndex((r) => r.burning === 0)
    const med = (a) => {
      const s = [...a].sort((x, y) => x - y)
      return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
    }
    const lit = runs.filter((r) => r.ab.particles > 0)
    const busy = runs.reduce((a, r) => (r.ab.particles > a.ab.particles ? r : a), runs[0])
    const callsOk = runs.every((r) => r.ab.shown.calls - r.ab.hidden.calls === (r.ab.shown.drawn > 0 ? 1 : 0))
    const cpuExtra = med(lit.map((r) => r.ab.shown.cpu - r.ab.hidden.cpu))
    const frameShown = med(lit.map((r) => r.ab.shown.frame))
    const frameHidden = med(lit.map((r) => r.ab.hidden.frame))
    const frameRatio = med(lit.map((r) => r.ab.shown.frame / r.ab.hidden.frame))
    const writeMed = med(lit.map((r) => r.ab.particleWrite.median))
    const writeMax = Math.max(...runs.map((r) => r.ab.particleWrite.max))
    check(
      'fire fx 12: loop test with particles: nobody burns twice, ≤ 24 burning, fire goes out, ≤ 150 bodies, no debris ignitions',
      pile.n === 40 && pile.lit === 'ignited' && loop.twice === 0 && loop.maxBurning <= 24 && loop.burning === 0 && outAt >= 0 && loop.peak <= 150 && Math.max(...samples.map((s) => s.bodies)) <= 150 && loop.debris === 0 && loop.refused === 0 && loop.ignitions >= 30,
      `${pile.pairs} contacts (pile ${pile.attempt}); ${loop.ignitions} burned (max ${loop.maxBurning} at once), out by ${(outAt + 1) * 5} s; ${loop.crumbles} crumbles → ${loop.embers} embers; peak ${loop.peak} bodies`,
    )
    check(
      'fire fx 2 / 12: through the loop test the pool never exceeds 200 and every burning body keeps its 6 flames',
      loop.p.peak <= 200 && samples.every((s) => s.count <= 200 && s.flames === 6 * s.burning) && loop.p.dropped.flame === 0 && loop.p.spawned.spark > 0 && loop.smoke > 0,
      `peak ${loop.p.peak} particles; spawned ${loop.p.spawned.flame} flames / ${loop.p.spawned.spark} sparks / ${loop.p.spawned.smoke} smoke; dropped ${loop.p.dropped.spark} sparks, ${loop.p.dropped.smoke} smoke, ${loop.p.dropped.flame} flames; evicted ${loop.p.evicted.smoke} smoke, ${loop.p.evicted.spark} sparks`,
    )
    check(
      'fire fx 12: the frame budget holds: physics step (particles included) p95 < 16.7 ms; the particles are one draw call costing < 1 ms of main thread a frame',
      p95 < 1000 / 60 && over16 <= Math.ceil(steps * 0.01) && lit.length >= 3 && callsOk && cpuExtra < 1 && writeMed < 0.25,
      `step avg ${avgMs.toFixed(2)} / p95 ${p95.toFixed(2)} / max ${maxMs.toFixed(2)} ms; +1 draw call; main thread +${cpuExtra.toFixed(2)} ms a frame (upload ${writeMed.toFixed(2)}, max ${writeMax.toFixed(2)} ms)`,
    )
    check(
      'fire fx 12: drawing the particles adds under a third to a whole frame, even on the CPU rasteriser',
      frameRatio < 1.35,
      `median frame ${frameShown.toFixed(1)} ms with particles vs ${frameHidden.toFixed(1)} ms without (SwiftShader, ${busy.ab.particles} particles at the busiest)`,
    )
    console.log(
      `BENCH fire particles: ${loop.ignitions} burned, peak ${loop.peak} bodies, peak ${loop.p.peak} particles — step avg ${avgMs.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms · max ${maxMs.toFixed(2)} ms; ` +
        `frame: +1 draw call, main thread +${cpuExtra.toFixed(2)} ms, SwiftShader ${frameShown.toFixed(1)} vs ${frameHidden.toFixed(1)} ms (×${frameRatio.toFixed(2)})`,
    )

    await ev(() => {
      const e = window.__playground
      e.setDestructible(true)
      e.clearAll()
    })
    await sleep(400)
  }

  // =====================================================================
  // Regression: a sphere shattering at the 150-body cap (fire 17 now uses cubes)
  // =====================================================================
  {
    const ev = (fn, arg) => page.evaluate(fn, arg)
    const benign = /GPU stall|swiftshader|Automatic fallback|WebGL.*performance/i
    // One case: 149 sleeping cubes + one resting sphere (150), then an impact shatter with
    // every slot held (recycling blocked: the cap leaves no room for fragments).
    const capSphere = async (element) => {
      await ev(() => {
        const e = window.__playground
        e.setFrozen(false)
        e.setGravity(-9.81)
        e.setDestructible(true)
        e.debugBlockRecycling(false)
        e.clearAll()
        e.debugAdvance(0.4)
        e.debugFireReset()
      })
      await sleep(450)
      const err0 = errors.length
      const setup = await ev((element) => {
        const e = window.__playground
        const W = e.world
        // Despawned bodies leave the world at once: what is left now is the arena itself.
        const fixed = { bodies: W.bodies.len(), colliders: W.colliders.len(), alive: e.alive.length }
        // 149 cubes in fixed columns (6 × 5 on a 1 m grid, five high, the last top cube left out),
        // each spawned 5 mm above where it rests.
        const cubes = []
        for (let i = 0; i < 149; i++) {
          const layer = Math.floor(i / 30)
          const c = i % 6
          const r = Math.floor(i / 6) % 5
          cubes.push(e.debugSpawnAt('cube', (c - 2.5) * 1.0, 0.48 + layer * 0.955, (r - 2) * 1.0, 0, 'standard'))
        }
        const asleep = (ids) => {
          const s = e.debugSnapshot()
          return ids.every((id) => s.bodies.find((b) => b.id === id)?.sleeping)
        }
        const t0 = e.simTime
        while (!asleep(cubes) && e.simTime - t0 < 20) e.debugAdvance(0.25)
        const cubesAsleep = asleep(cubes)
        const cubeSettle = e.simTime - t0
        // The sphere, on a clear patch of floor in front of the columns (radius 0.5).
        const sphere = e.debugSpawnAt('sphere', 0, 0.52, 3.25, 0, element)
        const t1 = e.simTime
        while (!asleep([sphere]) && e.simTime - t1 < 10) e.debugAdvance(0.25)
        const s = e.debugSnapshot()
        const sb = s.bodies.find((b) => b.id === sphere)
        return {
          fixed,
          cubesAsleep,
          cubeSettle: +cubeSettle.toFixed(2),
          sphere,
          landed: !!sb && sb.sleeping && Math.abs(sb.pos[1] - 0.5) < 0.02 && Math.hypot(...sb.vel) < 0.01,
          sphereY: sb && +sb.pos[1].toFixed(3),
          n: s.bodies.length,
          debris: s.bodies.filter((b) => b.isDebris).length,
          sandbox: !s.puzzle,
          world: [W.bodies.len() - fixed.bodies, W.colliders.len() - fixed.colliders],
        }
      }, element)
      const run = await ev(({ sphere, fixed, element }) => {
        const e = window.__playground
        const a = window.__audio
        const W = e.world
        const fire = () => e.debugSnapshot().fire
        let lit = null
        if (element === 'wood') {
          lit = e.debugTorch(sphere)
          e.debugAdvance(0.5) // flames up, crackle running
        }
        const so = e.alive.find((o) => o.id === sphere)
        const handles = { body: so.body.handle, collider: so.collider.handle }
        const before = { n: e.alive.length, burning: fire().burning, particles: fire().particles.count, flames: fire().particles.flames, crackle: { ...a.fireState }, cues: { ...a.fireCues } }
        const audioLive = !a.muted && a.ctx?.state === 'running'
        e.debugBlockRecycling(true)
        const nextId0 = e.nextId
        const shards = e.debugShatter(sphere)
        const right = { n: e.alive.length, burning: fire().burning, created: e.nextId - nextId0 }
        // At least 2 s of simulation, checked after every step.
        let maxN = right.n
        let steps = 0
        let bad = null
        let maxParticles = fire().particles.count
        let maxEmbers = 0
        const t0 = e.simTime
        while (e.simTime - t0 < 2 - 1e-9 || steps < 120) {
          e.debugAdvance(1 / 60)
          steps++
          const s = e.debugSnapshot()
          const n = e.alive.length
          maxN = Math.max(maxN, n, s.bodies.length)
          maxParticles = Math.max(maxParticles, s.fire.particles.count)
          maxEmbers = Math.max(maxEmbers, s.fire.embers)
          const why = []
          if (s.bodies.length !== n) why.push('snapshot vs alive')
          if (W.bodies.len() !== fixed.bodies + n) why.push(`rigid bodies ${W.bodies.len() - fixed.bodies}`)
          if (W.colliders.len() !== fixed.colliders + n) why.push(`colliders ${W.colliders.len() - fixed.colliders}`)
          if (!s.bodies.every((b) => b.pos.every(Number.isFinite) && b.vel.every(Number.isFinite))) why.push('non-finite')
          if (element === 'wood') {
            const st = a.fireState
            const loops = a.fireCues.crackleStarts - a.fireCues.crackleStops
            if (st.burning !== s.fire.burning) why.push(`audio counts ${st.burning} burning, engine ${s.fire.burning}`)
            if (loops !== (s.fire.burning > 0 ? 1 : 0) || st.active !== s.fire.burning > 0) why.push(`crackle loops ${loops} (active ${st.active}) with ${s.fire.burning} burning`)
          }
          if (why.length && !bad) bad = { step: steps, why }
        }
        const s = e.debugSnapshot()
        const crumble = s.fire.crumbles.find((c) => c.id === sphere)
        e.debugBlockRecycling(false)
        return {
          lit,
          audioLive,
          before,
          shards,
          right,
          steps,
          sim: +(e.simTime - t0).toFixed(3),
          maxN,
          bad,
          n: s.bodies.length,
          gone: !s.bodies.some((b) => b.id === sphere) && !e.alive.some((o) => o.id === sphere),
          debris: s.bodies.filter((b) => b.isDebris).length,
          rigidBody: !!W.getRigidBody(handles.body),
          collider: !!W.getCollider(handles.collider) || e.byCollider.has(handles.collider),
          burning: s.fire.burning,
          embers: s.fire.embers,
          maxEmbers,
          crumble: crumble && { reason: crumble.reason, embers: crumble.embers.length },
          maxParticles,
          particles: s.fire.particles.count,
          crackle: { ...a.fireState },
          cues: { ...a.fireCues },
        }
      }, { sphere: setup.sphere, fixed: setup.fixed, element })
      // Let the app render: a removed body's instance is compacted out of its bucket on the next frame.
      await sleep(300)
      const inst = await ev(async (sphere) => {
        const e = window.__playground
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        return {
          inBucket: e.buckets.some((b) => b.list.some((o) => o.id === sphere)),
          listed: e.buckets.reduce((t, b) => t + b.list.length, 0),
          drawn: e.buckets.reduce((t, b) => t + b.mesh.count, 0),
          countsMatch: e.buckets.every((b) => b.mesh.count === b.list.length),
          alive: e.alive.length,
        }
      }, setup.sphere)
      const errs = errors.slice(err0).filter((x) => !benign.test(x))
      await ev(() => {
        const e = window.__playground
        e.debugBlockRecycling(false)
        e.clearAll()
      })
      await sleep(400)
      return { setup, run, inst, errs }
    }

    // Case A: a plain (Standard) sphere.
    const ca = await capSphere('standard')
    const setupOk = (c) => c.setup.sandbox && c.setup.cubesAsleep && c.setup.landed && c.setup.n === 150 && c.setup.debris === 0 && c.setup.world.join() === '150,150'
    const removedOk = (c) =>
      c.run.shards?.length === 0 && c.run.right.created === 0 && c.run.right.n === 149 &&
      c.run.n === 149 && c.run.gone && c.run.debris === 0 && !c.run.rigidBody && !c.run.collider &&
      c.run.maxN <= 150 && c.run.bad === null && c.run.sim >= 2 &&
      !c.inst.inBucket && c.inst.listed === c.inst.alive && c.inst.drawn === c.inst.alive && c.inst.countsMatch && c.inst.alive === 149 &&
      c.errs.length === 0
    const capDetail = (c) =>
      `setup: 149 cubes asleep after ${c.setup.cubeSettle} s, sphere resting at y = ${c.setup.sphereY}, ${c.setup.n} bodies; ` +
      `shatter → ${c.run.shards?.length} fragments, ${c.run.right.created} new bodies; after ${c.run.sim} s (${c.run.steps} steps): ${c.run.n} bodies (max ${c.run.maxN}), ` +
      `rigid body ${c.run.rigidBody ? 'LEFT' : 'gone'}, collider ${c.run.collider ? 'LEFT' : 'gone'}, instance ${c.inst.inBucket ? 'LEFT' : 'gone'} (${c.inst.drawn} drawn / ${c.inst.alive} alive)` +
      (c.run.bad ? `; step ${c.run.bad.step}: ${c.run.bad.why.join(', ')}` : '') +
      (c.errs.length ? `; errors: ${c.errs.slice(0, 2).join(' | ')}` : '')
    check('cap sphere A: setup is 149 sleeping cubes and one resting Standard sphere (150 bodies, sandbox, Earth gravity, Destructible on)', setupOk(ca), JSON.stringify(ca.setup))
    check(
      'cap sphere A: an impact shatter at the cap with every slot held makes no fragments and removes the sphere completely (149 bodies, no rigid body, collider or instance left, never > 150, positions finite, no errors)',
      setupOk(ca) && removedOk(ca),
      capDetail(ca),
    )

    // Case B: a burning wood sphere.
    const cb = await capSphere('wood')
    check('cap sphere B: setup is 149 sleeping cubes and one resting wood sphere (150 bodies)', setupOk(cb), JSON.stringify(cb.setup))
    check(
      'cap sphere B: the same holds for a burning wood sphere',
      setupOk(cb) && removedOk(cb) && cb.run.lit === 'ignited',
      `lit: ${cb.run.lit}; ` + capDetail(cb),
    )
    check(
      'cap sphere B: its fire goes with it: burning 1 → 0, zero embers, ≤ 200 particles, and the crackle loop count matches the burning count on every step',
      cb.run.before.burning === 1 && cb.run.right.burning === 0 && cb.run.burning === 0 &&
        cb.run.crumble?.reason === 'shatter' && cb.run.crumble.embers === 0 && cb.run.embers === 0 && cb.run.maxEmbers === 0 &&
        cb.run.before.flames === 6 && cb.run.maxParticles <= 200 &&
        cb.run.audioLive && cb.run.before.crackle.active && cb.run.before.cues.crackleStarts - cb.run.before.cues.crackleStops === 1 &&
        cb.run.bad === null && !cb.run.crackle.active && cb.run.cues.crackleStarts - cb.run.cues.crackleStops === 0,
      `burning ${cb.run.before.burning} → ${cb.run.right.burning}; crumble ${JSON.stringify(cb.run.crumble)}, embers ${cb.run.embers} (max ${cb.run.maxEmbers}); ` +
        `particles ${cb.run.before.particles} (${cb.run.before.flames} flames) → max ${cb.run.maxParticles}, now ${cb.run.particles}; ` +
        `crackle before ${JSON.stringify({ active: cb.run.before.crackle.active, loops: cb.run.before.cues.crackleStarts - cb.run.before.cues.crackleStops })}, ` +
        `after ${JSON.stringify({ active: cb.run.crackle.active, fading: cb.run.crackle.fading, loops: cb.run.cues.crackleStarts - cb.run.cues.crackleStops })}; audio live ${cb.run.audioLive}`,
    )
  }

  // ---- Pass 4A-1 layout: material chip and picker at 360×740 and 740×360 ----
  for (const vp of [
    { name: '360x740 portrait', width: 360, height: 740 },
    { name: '740x360 landscape', width: 740, height: 360 },
  ]) {
    const ctx4 = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const p4 = await ctx4.newPage()
    const p4Errors = []
    p4.on('pageerror', (e) => p4Errors.push(String(e)))
    await p4.goto(URL)
    await p4.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
    await sleep(600)
    const row = await p4.evaluate(() => {
      const chip = document.querySelector('[data-testid="material-chip"]')
      const deck = chip.closest('.hud-panel').getBoundingClientRect()
      const items = [...chip.parentElement.children].map((el) => el.getBoundingClientRect())
      const c = chip.getBoundingClientRect()
      return {
        n: items.length,
        oneRow: items.every((b) => Math.abs(b.top - items[0].top) < 1),
        inside: items.every((b) => b.left >= deck.left - 0.5 && b.right <= deck.right + 0.5),
        minW: Math.min(...items.map((b) => b.width)),
        minH: Math.min(...items.map((b) => b.height)),
        chip: [c.width, c.height],
        clipped: [...chip.parentElement.querySelectorAll('span')].some((el) => el.scrollWidth > el.clientWidth + 1),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    })
    check(
      `materials layout: switch, material chip and 4 spawn buttons share one row, nothing clipped, at ${vp.name}`,
      row.n === 6 && row.oneRow && row.inside && row.minW >= 44 && row.minH >= 44 && !row.clipped && !row.overflowX,
      JSON.stringify(row),
    )
    await p4.tap('[data-testid="material-chip"]')
    await sleep(400)
    const sh = await p4.evaluate(() => {
      const s = document.querySelector('[data-testid="material-sheet"]')
      if (!s) return null
      const r = s.getBoundingClientRect()
      const hud = document.querySelector('header .hud-panel').getBoundingClientRect()
      const deck = document.querySelector('[data-testid="material-chip"]').closest('.hud-panel').getBoundingClientRect()
      const cards = [...s.querySelectorAll('[role="radio"]')]
      const boxes = cards.map((c) => c.getBoundingClientRect())
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        hudBottom: hud.bottom,
        deckTop: deck.top,
        cards: cards.length,
        inside: boxes.every((b) => b.left >= r.left && b.right <= r.right && b.bottom <= r.bottom && b.height >= 44),
        clipped: cards.some((c) => [...c.querySelectorAll('span')].some((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)),
      }
    })
    check(
      `materials layout: the picker sits between the HUD and the deck with 4 unclipped cards at ${vp.name}`,
      sh && sh.cards === 4 && sh.inside && !sh.clipped && sh.left >= 8 && sh.right <= vp.width - 8 && sh.top >= sh.hudBottom && sh.bottom <= sh.deckTop,
      JSON.stringify(sh),
    )
    await p4.screenshot({ path: path.join(OUT, `47-materials-sheet-${vp.width}x${vp.height}.png`) })
    await p4.tap('[data-testid="material-metal"]')
    await sleep(350)
    await p4.evaluate(() => window.__playground.debugQueueSpawns([[0, 0.6, 0]]))
    await p4.tap('button[aria-label="Spawn Sphere"]')
    await sleep(400)
    const made = await p4.evaluate(() => ({
      chip: document.querySelector('[data-testid="material-chip"]').dataset.element,
      sheet: !!document.querySelector('[data-testid="material-sheet"]'),
      bodies: window.__playground.debugSnapshot().bodies.map((b) => `${b.form}/${b.element}`),
    }))
    check(`materials layout: picking Metal there spawns metal at ${vp.name}`, made.chip === 'metal' && !made.sheet && made.bodies.join() === 'sphere/metal' && p4Errors.length === 0, JSON.stringify(made) + p4Errors.join(' | '))
    await ctx4.close()
  }

  // ---- Pass 4A-2a layout (fire 20): the Torch in the Tools drawer at 360×740 and 740×360 ----
  for (const vp of [
    { name: '360x740 portrait', width: 360, height: 740 },
    { name: '740x360 landscape', width: 740, height: 360 },
  ]) {
    const ctx5 = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const p5 = await ctx5.newPage()
    const p5Errors = []
    p5.on('pageerror', (e) => p5Errors.push(String(e)))
    await p5.goto(URL)
    await p5.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
    await sleep(600)
    await p5.tap('button[aria-label="Tools drawer"]')
    await sleep(450)
    const drawer = await p5.evaluate(() => {
      const d = document.querySelector('#settings-drawer').getBoundingClientRect()
      const t = document.querySelector('[data-testid="torch-toggle"]')
      const snap = document.querySelector('button[aria-label="Take snapshot"]')
      const a = t.getBoundingClientRect()
      const b = snap.getBoundingClientRect()
      const head = [...document.querySelectorAll('#settings-drawer *')].find((el) => el.children.length === 0 && el.textContent === 'Lights wood · heats metal and ice')
      return {
        oneRow: Math.abs(a.top - b.top) < 1,
        sizes: [a.width, a.height, b.width, b.height].map(Math.round),
        inside: [a, b].every((r) => r.left >= d.left && r.right <= d.right && r.top >= 0 && r.bottom <= window.innerHeight),
        clipped: [t, snap].some((el) => [...el.querySelectorAll('span')].some((sp) => sp.scrollWidth > sp.clientWidth + 1)),
        aside: head ? { clipped: head.scrollWidth > head.clientWidth + 1, right: head.getBoundingClientRect().right <= d.right } : null,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    })
    check(
      `fire 20 layout: Torch switch and Snapshot share one row in the Tools drawer, unclipped, at ${vp.name}`,
      drawer.oneRow && drawer.sizes[1] >= 44 && drawer.sizes[3] >= 44 && drawer.sizes[0] >= 100 && drawer.inside && !drawer.clipped && drawer.aside && !drawer.aside.clipped && drawer.aside.right && !drawer.overflowX,
      JSON.stringify(drawer),
    )
    await p5.screenshot({ path: path.join(OUT, `49-torch-drawer-${vp.width}x${vp.height}.png`) })
    await p5.tap('[data-testid="torch-toggle"]')
    await sleep(500)
    const id = await p5.evaluate(() => {
      const e = window.__playground
      const id = e.debugSpawnAt('cube', 0, 0.475, 0.6, 0, 'wood')
      e.debugAdvance(0.6)
      return id
    })
    await sleep(300)
    const armed = await p5.evaluate(() => {
      const tools = document.querySelector('button[aria-label="Tools drawer"]')
      const deck = tools.closest('.hud-panel').getBoundingClientRect()
      const hud = document.querySelector('header .hud-panel').getBoundingClientRect()
      const hint = [...document.querySelectorAll('div')].find((el) => el.textContent === 'Torch · tap wood to light it')
      const h = hint?.getBoundingClientRect()
      const row = [...tools.parentElement.children].map((el) => el.getBoundingClientRect())
      return {
        drawerHidden: document.querySelector('#settings-drawer').getAttribute('aria-hidden'),
        flame: tools.dataset.torch === 'true',
        deckRow: row.every((r) => Math.abs(r.top - row[0].top) < 1 && r.right <= deck.right + 0.5 && r.left >= deck.left - 0.5),
        toolsLabel: tools.innerText.trim(),
        hint: h ? { inBand: h.top >= hud.bottom && h.bottom <= deck.top, inside: h.left >= 0 && h.right <= window.innerWidth, clipped: hint.scrollWidth > hint.clientWidth + 1 } : null,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    })
    check(
      `fire 20 layout: armed, the drawer closes, Tools wears the flame, the deck stays one row and the Torch hint fits at ${vp.name}`,
      armed.drawerHidden === 'true' && armed.flame && armed.deckRow && armed.toolsLabel === 'TOOLS' && armed.hint && armed.hint.inBand && armed.hint.inside && !armed.hint.clipped && !armed.overflowX,
      JSON.stringify(armed),
    )
    const b = await p5.evaluate((id) => window.__playground.debugSnapshot().bodies.find((x) => x.id === id), id)
    const cdp5 = await ctx5.newCDPSession(p5)
    const t5 = (type, x, y) => cdp5.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] })
    await t5('touchStart', b.screen[0], b.screen[1])
    await sleep(40)
    await t5('touchEnd', 0, 0)
    await sleep(400)
    const lit = await p5.evaluate((id) => window.__playground.debugSnapshot().bodies.find((x) => x.id === id)?.burning, id)
    await p5.screenshot({ path: path.join(OUT, `50-torch-armed-${vp.width}x${vp.height}.png`) })
    check(`fire 20 layout: a tap with the Torch lights wood at ${vp.name}`, lit === true && p5Errors.length === 0, p5Errors.join(' | '))
    // Pass 4A-2b (fire fx 14): the flames at this size, with the HUD and deck untouched.
    await sleep(600)
    const fx14 = await p5.evaluate(() => {
      const s = window.__playground.debugSnapshot()
      const hud = document.querySelector('header .hud-panel').getBoundingClientRect()
      const deck = document.querySelector('button[aria-label="Tools drawer"]').closest('.hud-panel').getBoundingClientRect()
      return {
        burning: s.fire.burning,
        flames: s.fire.particles.flames,
        drawn: s.fire.particles.drawn,
        hud: hud.top >= 0 && hud.bottom < deck.top,
        deck: deck.bottom <= window.innerHeight + 0.5 && deck.left >= -0.5 && deck.right <= window.innerWidth + 0.5,
        overflow: document.documentElement.scrollWidth > window.innerWidth || document.documentElement.scrollHeight > window.innerHeight,
      }
    })
    await p5.screenshot({ path: path.join(OUT, `51-fire-particles-${vp.width}x${vp.height}.png`) })
    check(
      `fire fx 14 layout: flames drawn on the lit block, HUD and deck in place, no overflow at ${vp.name}`,
      fx14.burning === 1 && fx14.flames === 6 && fx14.drawn >= 1 && fx14.hud && fx14.deck && !fx14.overflow && p5Errors.length === 0,
      JSON.stringify(fx14),
    )
    await ctx5.close()
  }

  // ---- Viewport: no page scroll / overscroll ----
  const css = await page.evaluate(() => ({
    canvasTouch: getComputedStyle(document.querySelector('canvas')).touchAction,
    bodyOverscroll: getComputedStyle(document.body).overscrollBehaviorY,
    htmlOverscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
    scrollH: document.documentElement.scrollHeight,
    innerH: window.innerHeight,
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  }))
  check('canvas touch-action none', css.canvasTouch === 'none', JSON.stringify(css))
  check('overscroll-behavior none', css.bodyOverscroll === 'none' && css.htmlOverscroll === 'none')
  check('no page overflow', css.scrollH <= css.innerH && css.scrollW <= css.innerW)

  console.log(`Screenshots: ${OUT}`)
  const relevantErrors = errors.filter((e) => !/GPU stall|swiftshader|Automatic fallback|WebGL.*performance/i.test(e))
  check('no page errors / warnings', relevantErrors.length === 0, relevantErrors.slice(0, 5).join(' || '))


  // ---- 7. HUD stays one row on narrow / short screens; stub audio without Web Audio ----
  for (const vp of [
    { name: '360x740 portrait', width: 360, height: 740 },
    { name: '740x360 landscape', width: 740, height: 360 },
  ]) {
    const ctx2 = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const p2 = await ctx2.newPage()
    await p2.goto(URL)
    await p2.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
    // Worst case for width: 150/150 with a debris count and the recycle icon showing.
    await p2.evaluate(() => {
      const e = window.__playground
      const kinds = ['cube', 'sphere', 'cylinder']
      for (let i = 0; i < 150; i++) e.spawn(kinds[i % 3])
      e.fracture(e.alive[e.alive.length - 1])
    })
    await sleep(800)
    const hud = await p2.evaluate(() => {
      const panel = document.querySelector('header .hud-panel')
      const r = panel.getBoundingClientRect()
      const items = [...panel.querySelectorAll(':scope > div, :scope > div > button')].map((el) => el.getBoundingClientRect())
      const badge = panel.querySelector(':scope > div')
      const buttons = [...panel.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
      return {
        height: r.height,
        oneRow: items.every((b) => b.top >= r.top - 1 && b.bottom <= r.bottom + 1),
        sameLine: buttons.every((b) => Math.abs(b.top - buttons[0].top) < 1),
        buttons: buttons.length,
        buttonSize: buttons.map((b) => Math.round(b.width)),
        clipped: badge.scrollWidth > badge.clientWidth + 1,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        text: badge.innerText.replace(/\s+/g, ' '),
      }
    })
    check(`HUD: single row, no wrap at ${vp.name}`, hud.height <= 50 && hud.oneRow && hud.sameLine && hud.buttons === 3 && !hud.clipped && !hud.pageOverflow, JSON.stringify(hud))
    await p2.screenshot({ path: path.join(OUT, `32-hud-${vp.width}x${vp.height}.png`) })

    // Puzzle HUD + deck: one row each at the same sizes (entered with the full 150-body sandbox stashed).
    await p2.tap('button[aria-label="Puzzle mode"]')
    await sleep(500)
    const pz = await p2.evaluate(() => {
      const panel = document.querySelector('header .hud-panel')
      const r = panel.getBoundingClientRect()
      const badge = panel.querySelector(':scope > div')
      const buttons = [...panel.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
      const deck = document.querySelector('nav[aria-label="Puzzle controls"] .hud-panel')
      const dr = deck.getBoundingClientRect()
      const kids = [...deck.children].map((el) => el.getBoundingClientRect())
      const hint = deck.querySelector('[data-testid="puzzle-hint"]')
      const deckH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--deck-h'))
      const chip = panel.querySelector('[data-testid="level-label"]')
      const chipName = chip.querySelector('span:nth-child(2)')
      return {
        chipText: chip.innerText.replace(/\s+/g, ' ').trim(),
        chipClipped: chipName.scrollWidth > chipName.clientWidth + 1,
        height: r.height,
        sameLine: buttons.every((b) => Math.abs(b.top - buttons[0].top) < 1 && b.top >= r.top && b.bottom <= r.bottom),
        labels: [...panel.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
        clipped: badge.scrollWidth > badge.clientWidth + 1,
        text: badge.innerText.replace(/\s+/g, ' '),
        deckHeight: dr.height,
        deckOneRow: kids.every((k) => Math.abs(k.top - kids[0].top) < 1 && k.right <= dr.right + 0.5),
        deckFitsVar: dr.height + 6 <= deckH,
        stashCount: window.__playground.debugSnapshot().stashCount,
        hintClipped: hint.scrollWidth > hint.clientWidth + 1,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth || document.documentElement.scrollHeight > window.innerHeight,
      }
    })
    check(
      `Puzzle HUD + deck: single row each at ${vp.name}`,
      pz.height <= 50 && pz.sameLine && pz.labels.join(',') === 'Levels · L1 Topple,Mute sound,Reset puzzle,Exit puzzle' && pz.chipText === 'L1 TOPPLE' && !pz.chipClipped && !pz.clipped && /1\/1/.test(pz.text) && pz.deckOneRow && pz.deckHeight <= 74 && pz.deckFitsVar && !pz.hintClipped && !pz.pageOverflow,
      JSON.stringify(pz),
    )
    await p2.screenshot({ path: path.join(OUT, `42-puzzle-hud-${vp.width}x${vp.height}.png`) })

    // Pass 3B-B layout: the target is in view on every level, the result card and the
    // level sheet fit between the HUD and the deck, and the camera still orbits behind the card.
    const band = await p2.evaluate(() => ({
      top: document.querySelector('header .hud-panel').getBoundingClientRect().bottom,
      bottom: document.querySelector('nav[aria-label="Puzzle controls"] .hud-panel').getBoundingClientRect().top,
      w: window.innerWidth,
      h: window.innerHeight,
    }))
    const vis = await p2.evaluate(async () => {
      const e = window.__playground
      const out = []
      for (const i of [0, 1, 2]) {
        e.setPuzzleLevel(i)
        await new Promise((r) => setTimeout(r, 450))
        const v = e.debugTargetVisibility()
        out.push({ frac: v.visibleFraction, ...v.bounds, ball: e.debugSnapshot().puzzle.ball.screen })
      }
      e.setPuzzleLevel(0)
      await new Promise((r) => setTimeout(r, 450))
      return out
    })
    check(
      `Puzzle: the target is clearly in view on L1–L3 at ${vp.name} (inside the band, ≥ half unoccluded, the ball reachable)`,
      vis.every((v) => v.frac >= 0.5 && v.top >= band.top && v.bottom <= band.bottom && v.left >= 0 && v.right <= band.w && v.right - v.left >= 14 && v.ball[1] > band.top && v.ball[1] < band.bottom - 10),
      vis.map((v) => `${(v.frac * 100).toFixed(0)}% ${Math.round(v.right - v.left)}×${Math.round(v.bottom - v.top)}px @ y ${Math.round(v.top)}–${Math.round(v.bottom)}`).join(' · ') + ` (band ${Math.round(band.top)}–${Math.round(band.bottom)})`,
    )
    await p2.evaluate(() => {
      const e = window.__playground
      e.debugFire(0.82, 0)
      e.debugAdvance(3)
    })
    await sleep(500)
    const rc = await p2.evaluate(() => {
      const c = document.querySelector('[data-testid="result-card"]')
      if (!c) return null
      const r = c.getBoundingClientRect()
      const btns = [...c.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
      return {
        result: c.dataset.result,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        oneRow: btns.every((b) => Math.abs(b.top - btns[0].top) < 1 && b.left >= r.left && b.right <= r.right),
        clipped: [...c.querySelectorAll('button, h2, p')].some((el) => el.scrollWidth > el.clientWidth + 1),
        minButton: Math.min(...btns.map((b) => b.height)),
        overlay: getComputedStyle(c.parentElement).pointerEvents,
      }
    })
    check(
      `Result card: compact and centred between the HUD and the deck at ${vp.name}`,
      rc && rc.result === 'won' && rc.left >= 12 && rc.right <= band.w - 12 && Math.abs((rc.left + rc.right) / 2 - band.w / 2) < 2 && rc.top >= band.top + 4 && rc.bottom <= band.bottom - 4 && rc.bottom - rc.top <= 170 && rc.oneRow && !rc.clipped && rc.minButton >= 40 && rc.overlay === 'none',
      JSON.stringify(rc),
    )
    await p2.screenshot({ path: path.join(OUT, `44-result-card-${vp.width}x${vp.height}.png`) })
    const camCard = (await p2.evaluate(() => window.__playground.debugSnapshot())).camera
    const cdp2 = await ctx2.newCDPSession(p2)
    const t2 = (type, x, y) => cdp2.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] })
    const oy = (band.top + rc.top) / 2
    await t2('touchStart', band.w * 0.12, oy)
    for (let i = 1; i <= 10; i++) {
      await t2('touchMove', band.w * 0.12 + i * band.w * 0.05, oy + i * 2)
      await sleep(16)
    }
    await t2('touchEnd', 0, 0)
    await sleep(300)
    const camOrbited = (await p2.evaluate(() => window.__playground.debugSnapshot())).camera
    check(`Result card: the camera still orbits behind it at ${vp.name}`, JSON.stringify(camOrbited) !== JSON.stringify(camCard) && (await p2.locator('[data-testid="result-card"]').count()) === 1)
    await p2.tap('button[aria-label="Choose level"]')
    await sleep(400)
    const ls = await p2.evaluate(() => {
      const sh = document.querySelector('[data-testid="level-sheet"]')
      if (!sh) return null
      const r = sh.getBoundingClientRect()
      const cards = [...sh.querySelectorAll('[data-testid^="level-card-"]')].map((c) => c.getBoundingClientRect())
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        cards: cards.length,
        oneRow: cards.every((c) => Math.abs(c.top - cards[0].top) < 1 && c.right <= r.right && c.bottom <= r.bottom),
        clipped: [...sh.querySelectorAll('[data-testid^="level-card-"] span')].some((el) => el.scrollWidth > el.clientWidth + 1),
        states: [...sh.querySelectorAll('[data-testid^="level-card-"]')].map((c) => c.dataset.state).join(','),
        card: !!document.querySelector('[data-testid="result-card"]'),
      }
    })
    check(
      `Level sheet: three cards in one row between the HUD and the deck at ${vp.name}`,
      ls && ls.cards === 3 && ls.oneRow && !ls.clipped && ls.left >= 8 && ls.right <= band.w - 8 && ls.top >= band.top && ls.bottom <= band.bottom && ls.states === 'cleared,unlocked,locked' && !ls.card,
      JSON.stringify(ls),
    )
    await p2.screenshot({ path: path.join(OUT, `45-level-sheet-${vp.width}x${vp.height}.png`) })
    await p2.tap('button[aria-label="Close levels"]')
    await sleep(300)
    await p2.tap('button[aria-label="Exit puzzle"]')
    await sleep(400)
    const back = await p2.evaluate(() => window.__playground.debugSnapshot().bodies.filter((b) => !b.isDebris).length)
    check(`Puzzle exit restores the full stashed sandbox at ${vp.name}`, pz.stashCount >= 100 && back === pz.stashCount, `${back} restored of ${pz.stashCount} stashed`)
    await ctx2.close()
  }

  // =====================================================================
  // Pass 4B-1: sand — the Pour tool, the particle pool, piles, bodies, sleep and
  // wake, and the sandbox tools around it (scripts/touch-sand.cjs, a page of its own)
  // =====================================================================
  // The main page's checks are all done. Park it on a blank page so nothing in it
  // animates (and competes for the CPU) while the sand section times its particle step.
  await page.goto('about:blank')
  await require('./touch-sand.cjs')({ browser, devices, URL, OUT, check, sleep })
  // Pass 4B-2: two-way particle ↔ body coupling and water (scripts/touch-particles.cjs).
  await require('./touch-particles.cjs')({ browser, devices, URL, OUT, check, sleep })

  const ctx3 = await browser.newContext({ ...devices['Pixel 7'] })
  await ctx3.addInitScript(() => {
    delete window.AudioContext
    delete window.webkitAudioContext
  })
  const p3 = await ctx3.newPage()
  const stubErrors = []
  p3.on('pageerror', (e) => stubErrors.push(String(e)))
  await p3.goto(URL)
  await p3.waitForFunction(() => !!window.__playground, null, { timeout: 60000 })
  await p3.tap('button[aria-label="Spawn Cube"]')
  await p3.tap('button[aria-label="Mute sound"]')
  await sleep(2500)
  const stub = await p3.evaluate(() => ({ state: window.__audio.state, events: window.__audio.log.map((e) => e.kind), bodies: window.__playground.bodyCount }))
  check('audio: without Web Audio the manager runs as a stub, no errors', stub.state === 'stub' && stub.bodies === 1 && stubErrors.length === 0, JSON.stringify(stub) + stubErrors.join(' | '))
  await ctx3.close()

  await browser.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
})().catch(async (e) => {
  console.error(e)
  if (crashState) {
    try {
      const { page, errors } = crashState
      const ui = await page.evaluate(() => ({
        toast: document.querySelector('[role="status"]')?.innerText ?? null,
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute('aria-label')),
      }))
      console.error('UI at the failure:', JSON.stringify(ui))
      console.error('Page errors:', errors.length ? errors.join(' | ') : 'none')
      await page.screenshot({ path: path.join(OUT, '99-failure.png') })
    } catch {}
  }
  process.exit(2)
})
