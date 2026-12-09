# Physics Playground

A mobile-first, offline-ready 3D rigid-body sandbox tuned for Android phones. Spawn cubes, spheres, cylinders and Nitro blocks into a glass arena. Grab and fling them, slice them with a laser, shatter them, drop a black hole into the middle, or set off a chain reaction. Gravity switches between Earth, Moon, Mars, zero-G and inverted.

You can also shake the phone (or press Tremor) for an earthquake, freeze time and orbit around the moment, save a scene and reload it later, and take a snapshot. Every sound is synthesised live, and four colour themes restyle the whole arena.

Bodies can be made of **Standard**, **Wood**, **Ice** or **Metal**. Each material has its own weight, grip, bounce and look. Heat flows between touching bodies, hot metal glows, and hot ice shrinks step by step until it melts away. Light wood with the **Torch** and fire spreads along whatever touches it. Each block burns once, then crumbles into glowing embers that can light the next block, melt ice or heat metal.

Hold a finger on the floor with **Pour** to pour sand: up to 2000 grains that heap into piles at a natural 30–40° slope, pour over and around every shape (sliced halves included), ride along on a block you drag, and drop when the block under them shatters.

**Puzzle mode** swaps the sandbox for three slingshot levels: one heavy ball, one shot, and a red target block to knock off its pedestal. Pull the ball back, aim along the dashed arc, and let go. Clearing a level unlocks the next, and your progress is remembered. Your sandbox is kept in memory and comes back exactly as it was when you exit.

**Stack:** React 19 · Tailwind CSS 4 · Lucide icons · Three.js · [Rapier](https://rapier.rs) (`@dimforge/rapier3d-compat`, WASM) · Vite + `vite-plugin-pwa`

```bash
npm install
npm run dev        # http://localhost:5173 (also exposed on your LAN for testing on a phone)
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ (service worker active, so offline mode can be tested)
```

To try it on an Android phone, open the dev server's network URL in Chrome. For the full offline/PWA experience, deploy `dist/` to any static HTTPS host and use **Add to Home screen**. The build uses a relative base, so a sub-folder path such as GitHub Pages works too.

## Features

| Area | What it does |
| --- | --- |
| **Boot** | `await RAPIER.init()` runs behind a loading spinner, and the simulation only mounts once the WASM runtime and the 3D bundle are both ready. A WebGL check and a retry path cover failures. |
| **Arena** | 8 × 8 × 8 m glass box: lit floor with an anti-aliased glowing grid, fresnel glass walls and ceiling (the ceiling contains inverted gravity), a glowing edge frame, and one shadow-casting directional light. |
| **HUD** | One row that never wraps, even at 360 px or on a short landscape screen. On the left, a compact `FPS • count/150` badge, plus a debris count and a recycle icon at the cap. On the right, 32 px **Mute**, **Freeze** and **Clear** buttons, each with a 44 px touch area. In Puzzle mode the same row shows the level chip (**L1 TOPPLE ⌄**, which opens the level select), the shot counter (**1/1**, labelled *Shots* on wider screens) and **Mute**, **Reset** and **Exit**. |
| **Control deck** | Two thumb-height rows at the bottom. The top row picks the touch tool (**Grab · Camera · Slice**) and opens the **Forces**, **World** (Environment) and **Tools** drawers. The bottom row starts with the **Sandbox / Puzzle** switch, then the **material chip** (it shows the current material and opens the material picker), then the spawner (**Cube · Sphere · Cylinder · Nitro**): tap for one, hold to keep spawning. In any material other than Standard, the shape icons take that material's tint. It fits a 360 px screen without overlap, and collapses to a single strip on short landscape screens. In Puzzle mode the deck is a single row: the switch, an instruction, and the **World** and **Tools** drawers. |
| **Touch tools** | *Grab*: one finger grabs, drags and flings bodies. *Camera*: one finger orbits. *Slice*: one finger draws a laser. *Torch* (armed from the Tools drawer): a tap lights wood, or heats metal, ice and Standard to T = 1. *Pour* (also from the Tools drawer): hold on the arena to pour sand under your finger. Two-finger pinch zooms in every tool. |
| **Shattering** | A hard enough impact (a ~6 m drop, a hard throw, or a nearby blast) shatters a shape into 4–6 faceted debris shards. Toggle it with **Destructible** in the Forces drawer. |
| **Laser slicing** | Swipe in Slice mode to cut every shape the beam crosses: cubes become two prisms, spheres two hemispheres, and cylinders two shorter cylinders or two half-cylinders. The beam leaves a glowing trail and sparks. |
| **Singularities** | Pick **Black hole** or **Repulsor** in the Forces drawer, then tap the arena to place it. Drag its core to move it; tap the core to dismiss it. Only one can exist at a time. |
| **Nitro** | Hazard-striped blocks with a pulsing reactor core. They detonate on a hard impact, a laser cut, or another blast's shockwave. Neighbours go off as a rolling chain reaction. |
| **Drawers** | One slide-up sheet with three tabs:<br>• *Forces*: gravity presets (−9.81, −1.62, −3.71, 0, +9.81 m/s²), the singularity picker, **Tremor** and **Destructible**.<br>• *Environment*: the four colour themes, plus restitution (dead thud → superball) and friction (ice glide → high grip) sliders.<br>• *Tools*: the **Torch**, **Snapshot**, **Pour** with its material picker (Sand; Water and Acid shown as coming soon), three save slots, Haptics and Reset view.<br>Changes apply live. While the sheet is open, the 3D view slides and zooms into the area left visible, and picking still lines up. |
| **Sound** | Procedural Web Audio, with no sample files:<br>• collisions: pentatonic tones, where heavy hits are low thuds and light hits are crisp ticks<br>• shatter: a crystalline burst<br>• slice: a whoosh plus a knife hiss<br>• Nitro: a sub-bass boom that rises in pitch along a chain<br>• singularities: a black-hole rumble and a pulsing repulsor hum<br>• tremor: an escalating rumble<br>• a shutter click for snapshots<br>• fire: a crackle loop that grows with the number of fires, a whoosh on each ignition (at most 4 a second), and a fizz when the Torch meets the 24-fire cap<br>The Mute state is remembered. |
| **Tremor** | Shake the phone hard (more than 18 m/s² of linear acceleration) or press **Tremor**. Every body and every grain of sand is woken, then horizontal gravity oscillates (`g_x = sin(2π·3.4·t)·6 m/s²`) for 1.2 s with small vertical bounces and a settling decay. It comes with a rumble and a `[40,60,40,80,50]` vibration pattern. |
| **Themes** | **Industrial** (default): charcoal, hazard yellow, safety orange, concrete. **Neon Synth**: dark violet, hot pink, cyan, lime. **Pastel Clay**: terracotta, sage, peach, sky blue. **Blueprint**: navy, white grid, wireframe shades. A theme retints the arena, lights and UI accent, and recolours every live body. |
| **Materials** | The material chip opens a sheet with four cards: **Standard** (the classic shapes), **Wood** (light and grippy; it burns), **Ice** (slippery and slightly see-through; melts when hot) and **Metal** (heavy and dead; glows when hot). The choice applies to every new body, Nitro included, and is remembered. Each material keeps its own tint, roughness and metalness in all four themes. |
| **Heat** | Temperature runs from 0 (ambient) to 1. Heat flows between bodies in real contact and fades slowly back to ambient. Metal conducts five times faster than the other materials. Above 0.3 metal glows, from cherry red to yellow-orange. Above 0.4 ice gets a water sheen and melts: it shrinks by 15% five times, with a short hiss each time, and then dissolves. Heat comes from the Torch and from fire. |
| **Fire** | Sandbox only. A Torch tap lights intact wood that has never burned. A burning block is held at T = 1 for 6 s, glowing orange and darkening, then it has burned for good. With **Destructible** on it crumbles into embers; with it off it chars in place, dark and cooling. Fire spreads only through contact: wood that touches a burning block, metal above 0.7 or an ember above 0.4 for 1 s catches. At most 24 blocks burn at once; a block that is ready while the fire is at the cap catches as soon as a slot frees. Embers are debris that glow with their heat, cool fast (0.3/s), conduct like anything else and fade like any debris. Nothing that is debris ever catches fire. Slicing a burning block gives two burning halves that finish its burn. Burning blocks carry flames, glowing embers throw sparks, and smoke puffs up when an ember burns out; a crackle grows with the number of fires and each new fire whooshes. |
| **Sand** | Sandbox only. Up to 2000 grains (radius 6 cm), simulated on the CPU apart from the rigid bodies and not counted toward the 150-body cap. Grains collide with the floor, walls and ceiling, with each other and with every body shape, at the current gravity preset. They pile at 30–40°, slide off moving bodies or ride on them, and fall asleep when still, so a settled pile costs nothing. Bodies are not pushed by sand yet. At 2000 grains, pouring stops with a soft tick; settled sand is never recycled. One draw call, coloured per theme. |
| **Freeze** | Stops `world.step()` while rendering continues: orbit, pinch and two-finger pan around the paused moment. Heat, melting, fire, the fire particles and the sand pause too, and the Torch and Pour can't be used. Sounds and the singularity drone cut out immediately; the fire crackle fades out and comes back on unfreeze. |
| **Save / load** | Three `localStorage` slots. Debris is never saved; sliced halves keep their cut shape. Sand is not saved yet, and loading a scene clears it. Each body's material is saved, and so is whether wood has burned (a block burning at save time saves as charred), but temperature, pins and melt progress are not: a loaded scene comes back cold, with no fire. Saves from before materials load as Standard. A loaded scene comes back frozen with zero velocity, and bodies that were at rest come back asleep. |
| **Snapshot** | Renders a clean full-frame image, encodes it as PNG, and opens a preview with **Download** (and **Share** where the browser supports sharing files). |
| **Haptics** | `navigator.vibrate`: 10 ms spawn tick; 15 ms grab and slice taps; 30 ms fling; 25 ms slingshot launch; 40 ms puzzle victory; 20 ms collision rumble (at most once every 120 ms); `[40, 30, 80]` per explosion (at most once every 200 ms); 15 ms when something catches fire (at most once every 500 ms); the tremor pattern. It no-ops where unsupported and can be toggled in Tools. |
| **Offline** | A Workbox service worker precaches everything (about 5 MB, mostly Rapier's inlined WASM). Updates prompt instead of auto-reloading, so a running simulation is never wiped. |
| **Puzzle mode** | Three levels, each a fixed pedestal with blocks that start asleep and can't break until the first shot, a red target block marked by a bobbing chevron, and a heavy ball (4 kg) in a slingshot:<br>• **L1 Topple**: a 4-block tower; knock the red top block off.<br>• **L2 Shielded**: the target sits at the back, behind a low wall. Lob the ball over it.<br>• **L3 Chain**: a heavy stack guards the target. Hit the Nitro block beside it, or hit the stack hard.<br>Touch the ball and drag back: it moves on a fixed aim plane through the launch point, the rubber bands stretch, camera orbit is off, and a dashed arc previews the flight. A longer pull is both stronger and steeper (25° → 70°), and sideways aims the shot. Let go to fire, with a twang and a 25 ms buzz. You get one shot (**1/1 → 0/1**); further drags just orbit the camera.<br>**Victory** comes the moment the target drops below the pedestal top; **Defeat** once everything has settled. A compact card offers **Retry**, **Next** and **Levels**, and the camera can still orbit behind it. **Reset** rebuilds the level and reloads the shot. Spawning, slicing, singularities, Tremor, Freeze, Clear All, Save/Load, the Torch, fire and Pour are off (any sand is cleared on entry and doesn't come back on exit); theme, Mute, Snapshot and camera orbit still work. |
| **Persistence** | Gravity, sliders, touch tool, theme, material, Mute, and the Destructible and Haptics toggles are remembered in `localStorage`, alongside the save slots. Puzzle progress (cleared levels and the last level played) has its own key, `pp.puzzle.progress`, separate from the save slots. If storage is unavailable the app still works, with in-memory settings. |

## How the key safeguards work

All physics and rendering live in `src/engine/PhysicsEngine.ts`, outside React. React talks to it through a few methods and a stats callback that fires about twice a second, so nothing in the 60 fps path re-renders React.

- **Fixed-step physics with interpolation.** Rapier steps at a fixed 1/60 s (at most 4 substeps per frame). Rendering interpolates between the last two physics states, so 90 and 120 Hz Android screens stay smooth.
- **Camera interference safeguard.** The engine's `pointerdown` listener is registered before `OrbitControls`, in the capture phase. On a hit it sets `controls.enabled = false` and stops propagation before OrbitControls ever sees the touch. Controls are re-enabled when the finger lifts (`pointerup`, `pointercancel` or `lostpointercapture`).
- **Collider sync safeguard.** A grabbed body is switched to `KinematicPositionBased`, and each physics step calls `setNextKinematicTranslation()` toward the finger's point on a camera-facing drag plane. Meshes only ever copy transforms out of Rapier. The target is clamped inside the glass and the step speed is capped, so a fast swipe can't tunnel the body through a pile.
- **Throw.** The finger's path on the drag plane is recorded from every coalesced pointer event, before clamping, so a swipe that pins the body against the glass still throws it into the glass. On release, the velocity over the last 80 ms (with the release moment as the final sample, so a finger that stopped first throws nothing) becomes an impulse `J = m·v` (capped at 26 m/s), plus a little tumble in the direction of travel.
- **Fat-finger picking.** Rapier `castRay` runs from the touch point first, then from rings of rays 14 px and 28 px around it, so small or distant bodies are still easy to grab.
- **Body cap.** Everything counts toward the 150 limit, debris included. When a spawn, fracture or slice needs room, the engine recycles in this order: oldest sleeping debris, oldest debris, oldest sleeping shape, oldest shape. Neighbours of a recycled body are woken so the pile resettles.
- **Sleeping.** Rapier sleeps each contact island on its own. On top of that, the engine applies explicit thresholds (`SLEEP_SPEED_LIMIT` 0.12 m/s, `SLEEP_ANGULAR_LIMIT` 0.25 rad/s, `SLEEP_TIME_LIMIT` 0.6 s). Once every awake body has stayed under them, the whole scene is put to sleep at once.
  - Forcing individual bodies to sleep inside a moving pile was tried and rejected: frozen bodies hovered when their support moved away, and some were squeezed out through the walls.
  - A settled pile of 150 drops to about 0.06 ms per physics step.
- **Rolling resistance.** Rapier has none, so slow spheres and cylinders lying on the floor get a small damping term, scaled by the friction slider (so "ice" still glides). Without it they roll for a very long time and never sleep.
- **Rendering budget.**
  - One `InstancedMesh` per form (8 forms), each sized per instance, so any mix of shapes, halves and debris costs at most 8 draw calls.
  - All effects (impact rings, explosions, the laser overlay, singularity visuals) are allocated once and reused. The explosion light always exists at intensity 0, so a blast never changes the light count and triggers shader recompiles.
  - The shadow map is only re-rendered when something moved, and frames are skipped entirely when nothing changed.
  - Pixel ratio is capped at 2, with no MSAA on high-DPI screens. It also steps down automatically if FPS stays under 45.
- **Viewport.** `100dvh`, `overscroll-behavior: none` and a `position: fixed` body; `touch-action: none` on the canvas; no pinch-zoom of the page; long-press menus and text selection disabled; safe-area insets respected.

## Phase 2 safeguards

- **Fracture trigger.** Contact-force events give the impact impulse J. The engine converts it to the normal approach speed v = J / (m·(1+e)), where e is the restitution, and shatters a body when ½v² ≥ 55 J/kg.
  - Calibrated against drops: the estimate matches ½v² = g·h within about 3%. A 7.2 m drop (64 J/kg) shatters; drops under about 5.6 m don't.
  - Freshly spawned bodies ignore their first landing, so the drop-in from the top of the arena never shatters them.
- **Anti-cascade.**
  - Fragments are tagged `isDebris`, and their colliders have `ActiveEvents.NONE`. They never report contact forces, so they can't flood the event queue or fracture again.
  - Fractures are queued and applied at most 2 per physics step.
  - Each fragment's mass is the parent's mass split by volume. It inherits the parent's v + ω × r plus a modest outward scatter impulse.
- **Debris lifecycle.** A shard fades and despawns once it has stayed below 0.1 m/s for 2 s, or has been resting (below 0.5 m/s) for 4 s. A 12 s lifetime cap catches debris that never settles, such as debris floating in zero-G or skidding on ice. In tests, debris clears 3.7–4.7 s after a shatter.
- **Slicing.**
  - The cut plane is the plane swept by the finger's ray: it contains the eye and both ends of each swipe segment, so the cut lands exactly on the drawn line.
  - Each shape the segment passes over is cut into convex pieces with matching colliders: boxes, cylinders, or convex hulls for hemispheres and half-cylinders. No CSG library is involved.
  - Halves are tagged `isSliced`. They and debris can't be sliced again.
  - Halves split the mass by volume, inherit the parent's motion, and get a separation impulse along the cut normal.
- **Softened singularities.** The pull is a = G / (r² + ε²) with ε = 1 m, so it peaks at G/ε² instead of growing without bound as r → 0.
  - Inside the 0.5 m event-horizon core the force also tapers to zero, and bodies get heavy linear and angular damping.
  - An accretion drag bleeds off the orbital energy the black hole's swirl adds; without it, bodies circled at the speed limit instead of spiralling in.
  - Every body in the field is clamped to 12 m/s.
  - The repulsor pushes continuously and also sends out a shockwave pulse every 1.3 s.
- **Staggered chain reactions.**
  - A blast queues nearby Nitro blocks instead of detonating them in the same frame. Queued blasts are kept at least 4 physics steps apart: 66.7 ms, inside the 60–80 ms window.
  - A cluster therefore rolls off as a wave, and no single frame computes more than one explosion.
  - The explosion haptic is throttled to once every 200 ms, and collision rumbles stay quiet briefly afterwards so they don't cut the pattern short.
  - Each blast's fireball, smoke and flash are cleared after 500 ms.
- **Taps that can't be swallowed.** HUD and dock buttons act on a clean pointer tap rather than waiting for the browser's synthesized `click`. In testing, Chrome sometimes dropped that click when a tap landed about 200 ms after a fast swipe on the arena. `click` still works for keyboards and screen readers, de-duplicated so nothing fires twice. The de-duplication is shared by every button: a tap that swaps the UI (Sandbox ⇄ Puzzle puts a different button in the same spot, such as **Exit puzzle** → **Clear all**) can't let its trailing `click` land on the newly mounted button.

## Phase 3A: sound, tremors, themes, freeze and saves

- **Audio graph and its lifecycle.**
  - The `AudioContext` is created on the first touch or key press and resumed whenever it is found suspended.
  - Each voice has its own gain node. Voices and the singularity drone feed a master gain, then a `DynamicsCompressor` (so a big collapse can't clip), then the output.
  - At most 8 transient voices play at once. A ninth steals the least-recently-started voice with a 10 ms fade.
  - Every oscillator and noise source binds `onended = () => node.disconnect()`. Each voice's own filters and gains are detached when its last source ends.
  - The tests assert that every node created is also disconnected after a flood of sounds.
  - Collision, slice and shatter sounds are rate-limited so a pile-up doesn't machine-gun voices.
- **Collision mapping.**
  - The contact impulse divided by (1 + restitution) gives m·v, which sets volume and brightness.
  - Mass picks the octave, and notes come from a major pentatonic scale, so a collapsing pile sounds musical.
- **Stub audio.** Where Web Audio is missing, the manager runs as a stub: it records events without playing them. The suite runs once with `AudioContext` deleted to prove the app still works.
- **Tremor safety.**
  - Rapier doesn't wake sleeping bodies when `world.gravity` changes, so a tremor calls `body.wakeUp()` on every body first.
  - It keeps re-waking them every 6 steps while shaking.
  - The scene-wide calm sleep is suspended until the quake ends, and gravity is then restored exactly.
- **Themes and instancing.**
  - Bodies store a palette index, not a colour. Switching theme re-derives each colour and marks every bucket dirty.
  - The next frame writes `mesh.setColorAt()` for each instance and sets `instanceColor.needsUpdate = true`.
  - Shader uniforms (grid, glass, glow) are shared objects, so they retint without recompiling.
  - The UI accent is a CSS variable switched on `<html data-theme>`, so Tailwind's `neon` colours follow the theme.
- **Freeze.**
  - The fixed-step accumulator stays at zero, so `world.step()` never runs. Rendering, effects and OrbitControls continue.
  - Grab, slice and singularity gestures are suspended while frozen, since they need the solver. One finger orbits and two fingers pinch or pan.
- **Save payload.** Each body is stored as `{ type, dimensions, scale, isSliced, position, rotation, colorIndex, material, mass, sleeping }`.
  - `dimensions` holds the form's own size, so a cut prism stays a prism.
  - Loading validates each record, rebuilds bodies through the normal body-creation path, and freezes the simulation.
- **Photo capture.** The engine clears any drawer framing and hides the drag tether. It calls `renderer.render()` immediately before `canvas.toBlob()` in the same task, so the drawing buffer is guaranteed to hold that frame, then restores the view.

## Pass 3B-A: Puzzle mode foundation

- **Stash, not save.** Entering Puzzle mode captures the sandbox with the same serializer as the save slots (debris skipped, sliced halves keep their cut size), plus the frozen state, gravity, bounce, friction and Destructible. The stash lives only in memory and the save slots are never touched. Exiting rebuilds the sandbox through the normal `loadScene` path, then puts the settings and the frozen state back.
- **Clean entry.** On entry the engine ends any gesture, stops a running tremor and restores gravity, dismisses the singularity (its drone fades out rather than cutting), and unfreezes. It then locks Earth gravity and fixed puzzle materials (bounce 0.30, friction 0.70, breakable on). Changing gravity or materials while in Puzzle mode, for example from a stale UI event, updates the stash instead of the puzzle's physics.
- **Locks in two layers.** The UI hides the spawner, the touch tools, the Forces drawer, Freeze and Clear All, and disables the Save/Load buttons and the sliders. The engine also refuses `spawn`, `clearAll`, singularities, `triggerTremor` (including the phone-shake path), freezing and `loadScene` while a puzzle is active, so nothing slips through.
- **The test range.** The pedestal is a fixed collider registered as an arena surface, so impacts on it ring and rumble like the floor. The blocks get infinite fracture grace until the ball is released. The ball is kinematic in its cradle and becomes dynamic on release, with a velocity proportional to the pull (16 m/s at full stretch). A pull shorter than 0.25 m cancels instead of firing.
- **Aiming.** The aim plane is fixed in world space through the launch point and tilted so that dragging toward the bottom of the screen pulls the ball back and down, while sideways aims the shot. It does not follow the camera. The arc is a ballistic prediction drawn as instanced 3D dashes, on top of the scene, because a 1 px GL line is too faint on a phone.
- **Bodies created asleep.** A body inserted asleep has no contacts yet. When Rapier woke the stack a step later, the blocks free-fell a few centimetres into each other, and the soft contacts took about a second to push them back out. Bodies that should start asleep (the puzzle stack, and resting bodies restored from a save or the stash) are now created awake and put to sleep right after their first step, when their contacts exist.
- **Reset view.** Resetting the camera now drops any leftover orbit momentum, so the view no longer drifts for a few frames after a reset.

## Pass 3B-B: Puzzle levels, win/loss and progression

- **Levels as data.** `src/engine/levels.ts` describes each level as a pedestal box, optional walls, a block list (`block`, `target` or `nitro`, with an optional size and density) and the ball start. The engine builds the fixed scenery colliders, the blocks and the ball from that data, and Reset or a level change rebuilds it. Blocks start asleep, and every block (the target included) is unbreakable until the first shot. The target also stays unbreakable after it, so it can't shatter into debris and dodge the win check.
- **The three levels.** In *Topple* the pedestal is 1.2× the block width, so the red top block clears its edge when knocked. In *Shielded* the target sits 5 cm from the back edge, behind a front wall 0.5 m tall (the target top is at 0.6 m), so a flat shot hits the wall; a lob lands with forward speed and shoves it off. At full power the ball clears the wall by about 3 m. In *Chain* three dense slabs (density 7 against 2 for the other blocks) stand between the slingshot and the target, which sits by the back edge. A Nitro block sits in front and to the side of the target, so its blast pushes the target out over the back edge; a strong direct hit on the stack also shoves the target off.
- **Aim.** Pull length sets the power, and the pitch and speed both follow it (25° → 70°, up to 11 m/s), so pulling further down on the aim plane lobs higher. Sideways sets the yaw (±40°). The ball's start was moved forward so a full pull isn't clamped by the front glass.
- **Win and loss.** The check runs every physics step after the shot. **Victory** is immediate once the target's centre drops more than half a block height (0.3 m) below the pedestal top. **Defeat** is evaluated from 6 s after launch, once every body has settled (asleep or nearly still, with no Nitro or fracture pending). While anything is still moving it waits, up to 10 s, and then decides on whatever the state is. Each shot is decided once, and Reset, Exit and changing level drop the pending check, so nothing from an old shot can land later.
- **Result card.** A compact card centred between the HUD and the deck, with *Victory* (a rising chime and a 40 ms buzz) or *Defeat* (a low falling tone). Its buttons are **Retry**, **Next** (after a win, when there is a next level) and **Levels**. Only the card itself takes touches, so the camera can still orbit around it.
- **Progression.** The level chip in the Puzzle HUD opens a level sheet with L1–L3 marked *Locked*, *Unlocked* or *Cleared*. L1 is always unlocked, and clearing a level unlocks the next. Locked cards are disabled, and the level switch checks progress again, so a locked level can't be opened. Puzzle mode reopens on the last level played.
- **Framing.** On entry and on every level change, the camera fits the level's pedestal, walls, blocks and ball into the band between the HUD and the deck, so the target is clearly visible at 360×740 and 740×360.
- **Snapshots while animating.** Chrome encodes `toBlob()` PNGs in main-thread idle time and only forces completion after about 5 s. The bobbing target marker keeps the frame loop rendering every frame, and on a slow renderer that left no idle time, so a snapshot could take 5 s or more. Rendering now pauses on the captured frame until the PNG is ready (at most 4 s), while physics keeps stepping. In the headless test, a Puzzle snapshot went from about 1.8 s to 0.4 s. This also helps sandbox scenes with pulsing Nitro blocks.

## Pass 4A-1: Materials, heat, ice and metal

- **Materials on top of shapes.** `src/engine/elements.ts` gives every body an element. The element scales the shape's own character rather than replacing it, so a wooden sphere still bounces more than a wooden cube:

  | Material | Density | Friction | Bounce | Notes |
  | --- | --- | --- | --- | --- |
  | Standard | ×1 | ×1 | ×1 | the original behaviour, unchanged |
  | Wood | ×0.55 | ×1 | ×0.85 | `flammable: true`: burns (see Pass 4A-2a) |
  | Ice | ×0.92 | ×0.08 | ×0.8 | slightly translucent, melts |
  | Metal | ×3 | ×0.85 | ×0.35 | glows when hot |

- **Looks without recompiles.** Each shape mesh carries a per-instance attribute holding the element index, glow and wetness. Roughness, metalness, sheen, glow strength and ice opacity are read from small uniform arrays shared by every shape material. A theme switch rewrites those uniform values and the instance colours, and nothing is recompiled: `renderer.info.programs.length` stays the same. Each theme has its own tuned values, so the four materials stay distinct from each other and from the floor (ΔE ≥ 15 between tints in every theme).
- **Ice is drawn separately.** Ice gets its own instanced mesh per shape. It is transparent with depth-write on and draws after the opaque shapes, so it doesn't flicker or sort wrongly against them.
- **The heat model.** The maths lives in a pure function, `heatTick()` in `src/engine/heat.ts`, with no Three.js or Rapier imports, so it is unit tested directly. One heat tick runs every 6 physics steps on simulation time, with a fixed `dt` of 0.1 s:
  - Conductivity is 0.6/s for Standard, Wood and Ice, and 3.0/s for Metal. A touching pair uses the harmonic mean, `2·kᵢ·kⱼ/(kᵢ+kⱼ)`.
  - Each pair moves `k·(Tⱼ − Tᵢ)·dt`. Every delta is computed from start-of-tick temperatures and applied together, so pair order doesn't matter. T is clamped to [0, 1].
  - Every body then cools by `e^(−0.05·dt)`, and T snaps to 0 below 0.01.
  - Mass is ignored. The floor, the walls and every fixed collider are excluded, so they never add or remove heat.
- **Real contacts only.** A pair conducts only when Rapier's narrow phase has at least one active solver contact between them, not when their bounding boxes merely overlap. Every body carries Rapier collision events, and the engine keeps a set of touching bodies per body from the start/stop events. That set was checked against the contact manifolds over thousands of steps with no mismatch, and it is far cheaper than walking manifolds every tick. A tick only builds pairs that include at least one hot body (T > 0.01), and returns at once when nothing is hot or pinned.
- **Debris and sliced halves conduct too.** Shards and halves inherit the parent's material, temperature and melt progress. Debris keep collision start/stop events and only drop contact-force events (the anti-cascade rule), so they join the touching sets like any other body. A probe confirmed it: shards touch each other on the first step after a fracture, their touching sets match the solver contacts exactly, and a metal shard set to T = 1 heated a cube resting on it to 0.29 in four ticks.
- **Sleeping bodies.** Rapier keeps the contact manifolds of a sleeping island, so a sleeping stack keeps conducting. Heat reads and writes temperatures without waking anything.
- **Melting.** While an ice body is above 0.4, its melt progress grows at `(T − 0.4) × 0.5` per second of simulation time, and never goes back down. Every 20% is one step: the body shrinks to 0.85 of its size around the same centre, and its collider and mesh are rebuilt together, with the mass scaled to match. At the fifth step it dissolves. Each step plays a short hiss through the audio pool and compressor, at most one every 0.25 s.
- **What a melt step wakes.** Replacing a collider makes Rapier wake everything touching it. The engine works out which bodies rest on the ice (directly or through a stack, following contact normals that point upward) and wakes only the ice and those bodies. Any other sleeping neighbour that Rapier woke is put back to sleep after the next step, as long as it is still at rest.
- **Debug heater (dev builds only).** The dev server exposes the engine as `window.__playground`:
  - `setTemp(id, T)` sets a temperature once.
  - `pinTemp(id, T)` holds a body at T on every heat tick until `pinTemp(id, null)` clears it. This is the hook fire uses.
  - `getTemp(id)` reads one back.

  None of them wake the body. In the normal UI, the Torch (Pass 4A-2a) is the heater.
- **Integration.** Freeze pauses heat ticks and melting. Clear All removes every body and resets the heat clock and melt log. Saves keep each body's material but come back cold, with no pins and no melt progress. Entering Puzzle mode stashes the materials with the rest of the sandbox and pauses heat; exiting restores them cold. Puzzle levels are built exactly as before.

Physics character per shape lives in `src/engine/constants.ts`:

- **Cube:** heaviest and most damped, so it settles and stacks well.
- **Sphere:** light, low damping, with its bounce scaled ×1.3, so it rolls and hops.
- **Cylinder:** tall enough to stand as a column or domino, and rolls when it tips over.
- **Nitro:** dense and dead, with little bounce.
- **Debris shards:** damped so they settle (and despawn) quickly.
- **Launcher ball:** dense (4 kg at 0.42 m radius), with little bounce, and rolls to a stop.

A body's material then scales its shape's density, friction and bounce (see the table above).

## Pass 4A-2a: Fire

Fire is the first heat source in the normal UI. This pass is the logic and the looks; particles, fire audio, the ignition haptic and burning slices came in 4A-2b (next section).

- **The core rule.** A body can burn only if it is Wood, is not debris and has never burned (`canIgnite()` in `src/engine/fire.ts`). It is checked wherever an ignition happens: Torch, spread and the engine's own `ignite()`. Debris never ignites, ember or impact shard alike, and every body burns at most once.
- **The rules are pure.** `fireTick()` in `src/engine/fire.ts` has no Three.js or Rapier imports, so it is unit tested directly. The engine runs it right after every heat tick (6 physics steps, 0.1 s of simulation time), so it shares the heat clock: paused while frozen and in Puzzle mode. Timers count ticks, not seconds, so they never drift. Each tick:
  1. Each body is marked as an ignition source or not, from the start-of-tick state: burning, metal above 0.7, or an ember above 0.4.
  2. Burns advance; at 60 ticks (6 s) a burn is over.
  3. Each intact, never-burned wood body builds its exposure timer while it touches any source. Without a source the timer survives two ticks and resets on the third (0.3 s). At 10 ticks (1 s) the body is ready.
  4. Burn-outs are handled, then ready bodies ignite while fewer than 24 burn. The rest are deferred: their timers stay full and they are retried on the next tick, as long as they still touch a source.
- **Burning.** Ignition pins the body at T = 1 through the 4A-1 `pinTemp` hook. It doesn't wake the body or anything it touches, so fire spreads through a sleeping stack while it sleeps. After 6 s the body is marked burned and then:
  - *Destructible on:* it crumbles into embers through the normal shatter path (`fracture()`), which wakes its neighbours as any shatter does. The crumble makes no shatter burst (the fire crackle covers it), but keeps the impact ring. A crumbling body keeps burning, and keeps its slot under the cap, until it breaks up a step or two later (at most 2 fractures per step). If the shatter cap leaves room for no fragments at all, the body is simply removed, in a puff of smoke.
  - *Destructible off:* it chars in place. It goes dark, is unpinned, cools normally and makes no embers. Turning Destructible off while a body waits to crumble chars it instead.
- **Shard type comes from the parent at the moment it breaks.** A burning parent makes embers, whether it burned out, was thrown into the floor or was caught in a Nitro blast. Any other parent makes impact shards: debris with the parent's look (charred wood keeps its char), never flammable, conducting and cooling normally.
- **Embers.** An ember is debris with `isEmber`. It is born at T = 1, charred, with a red glow of 0.6 × T. It conducts like any body, so embers melt ice and heat metal, and it is an ignition source while T > 0.4. Embers cool at 0.3/s, where everything else cools at 0.05/s (`heatTick()` now takes a per-body cooling rate), and they end through the normal debris lifecycle: 2 s slow, 4 s at rest, or 12 s at most. One ember cooling freely on a cold block is still at about 0.48 when the block catches, 1 s later.
- **Slices (Pass 4A-2b; in 4A-2a both halves were simply charred).**
  - Halves of a burning block both keep burning. Each starts from the parent's burn count, so it has the parent's remaining time, pinned at T = 1, and shows the same char.
  - Each half takes its own slot under the cap. The parent's slot is freed with it, so the first half always fits. If no other slot is free, the second half goes straight to charred: burned, unpinned and cooling from T = 1.
  - Halves are never embers. They end like any burn: crumbling into embers with Destructible on, or charring with it off, and they never burn again.
  - A slice carrying a burn on is logged with cause `slice`. It is not a new ignition.
  - Halves of unburned wood stay flammable, and halves of a block already crumbling are charred.
- **The Torch.** Switch it on in the Tools drawer and the drawer closes. The Tools button wears a flame, the three deck tools show unchecked, and a hint reads *Torch · tap wood to light it*. A tap:
  - on intact, never-burned wood lights it, unless 24 are already burning; then it does nothing and isn't queued
  - on metal, ice or Standard sets T = 1 once (no pin)
  - on debris, burning wood or charred wood does nothing

  Taps never grab or orbit. Picking a deck tool puts the Torch away. It is hidden in Puzzle mode, and while frozen the switch is disabled and taps go to the camera.
- **Looks.** Wood uses the two spare instance channels that metal and ice use for glow and wetness: one for the fire glow and one for char. A burning body glows a fixed warm orange through shared uniforms (`uFire`, `uEmber`, `uFireMax`). It darkens towards `uChar` as it burns (0.3 → 0.7) and is fully dark once burned. Embers glow red-orange, dimming with T. The colours are the same in every theme and never recompile: a theme switch leaves the fire uniforms alone.
- **Integration.**
  - Freeze pauses burns, exposure and ember cooling. Clear All removes every fire and ember and resets the fire log.
  - Saves store `hasBurned` on intact bodies, and a body burning at save time saves as charred. Debris is never saved.
  - Entering Puzzle mode stashes the sandbox through the same save path, so every fire goes out and burning bodies come back charred on exit. The levels play exactly as before.
- **Debug hooks (dev builds).** On `window.__playground`:
  - `debugTorch(id)` taps a body with the Torch, through the same code as a real tap.
  - `debugShatter(id)` and `debugSlice(id)` break or cut a body through the normal paths and return the new ids.
  - `debugPlace(id, x, y, z)` puts a body somewhere at rest.
  - `debugBlockRecycling(on)` makes the recycler find nothing.
  - `debugAdvanceTimed(s)` times every physics step.
  - `debugSnapshot().fire` holds the burning and ember counts, the peaks, and logs of ignitions (with their sources), burn-outs, crumbles and Torch taps.

Notes from building it:

- **Zero-fragment crumbles are rare.** At the 150 cap the shatter path recycles debris or the oldest body to make room, so a crumble nearly always gets its embers. A zero-fragment crumble happens only when nothing can be recycled, which the test forces with `debugBlockRecycling(true)`.
- **Ice needs more than one ember.** A single ember can't hold ice above the 0.4 melt threshold: it peaks around 0.33. Several embers on the ice melt it.
- **Hot metal debris lights wood.** Metal shards above 0.7 count as ignition sources, like any metal.

## Pass 4A-2b: Fire particles, sound and haptics

This pass adds what fire looks, sounds and feels like, and makes slices of burning wood carry the burn on (see **Slices** above). No 4A-2a fire rule changed apart from the slice rule. The core rule still holds: a body can burn only if it is Wood, not debris and has never burned.

- **One particle pool** (`src/engine/fireFx.ts`). 200 particles at most, allocated once and drawn as one `InstancedMesh` of camera-facing quads: one draw call. There are three kinds, in priority order:
  1. *Flames.* Each burning body keeps 6, so at most 24 × 6 = 144. They follow the body's interpolated position and rise from its upper half, shrinking and cooling from pale yellow to orange to deep red. A new fire's flames grow in over about 0.3 s. When a body stops burning, its flames finish the current rise where they are, within 0.3 s.
  2. *Sparks.* Each ember throws about 2.5 a second while its T is above 0.4. They fly up, slow down, fall back and fade in 0.5–0.9 s.
  3. *Smoke.* A puff of 4 when an ember expires, and of 8 when a burning body crumbles with no room for embers (a zero-fragment crumble). Each puff rises, swells and fades over 1.3–2 s.
- **The cap.** When the pool is full, a new smoke puff is dropped. A new spark replaces the oldest smoke, or is dropped if there is none. A new flame replaces the oldest smoke, then the oldest spark, then (only in a burst of fires starting and ending at once) the oldest finishing flame. 144 live flames always fit, so no flame is ever dropped. The pool counts what it spawned, dropped and replaced per kind.
- **Simulation time.** The pool advances once per physics step, right after the fire tick, so Freeze pauses every particle in place. Forced stepping while frozen doesn't move them either. They are written to the GPU on every render, including the photo render, so snapshots show them.
- **Fixed warm colours.** The colours are written straight to the canvas, the same in every theme. All three kinds share one premultiplied blend: flames and sparks are mostly additive glow with a little cover, so they still read on the light Pastel Clay floor, and smoke is normally blended.
- **Clean slates.** Clear All, entering Puzzle mode and loading a scene clear every particle and stop the crackle. In Puzzle mode there is no fire, so there are no particles.
- **Fire audio** (`src/engine/audio.ts`), through the same master gain and compressor as every other sound:
  - *Crackle.* One loop for all the fires: sparse random pops through a highpass, over a soft, slowly flickering low roar. Its gain is 0.07 × √(burning count), so 0.07 for one fire, 0.14 for four and 0.34 for 24. It fades in over 0.3 s with the first fire, follows the count (a 0.25 s ramp), and fades out over 0.5 s when the last fire goes out. Freeze fades it out the same way and unfreezing fades it back in. Clear All and Puzzle entry stop it within 0.1 s. The engine reports the burning count on every physics step.
  - *Whoosh* on every ignition (Torch or spread): band-passed noise swept up, over a soft low thump. At most 4 play in any one second, so a fast spread doesn't flood the mix; the rest are skipped and counted. A slice carrying a burn on is not an ignition, so it makes no whoosh.
  - *Fizz* when a Torch tap on wood meets the 24-fire cap: high noise chopped at about 34 Hz for 0.3 s. Nothing ignites.
  - *Mute* cuts the crackle at once and silences whooshes and fizzes. Their cues are still counted, but none is voiced. Unmuting brings the crackle back at the current level.
  - Dedicated counters, separate from the short rolling event log: `fireCues` counts whooshes (played, voiced, skipped by the limit), fizzes (played, voiced) and crackle starts and stops. `whooshTimes` holds the recent whoosh times, and `fireState` the crackle's wanted and live gain.
- **Haptics.** A 15 ms buzz on each ignition (Torch or spread), at most one per 500 ms. A fast spread lighting a dozen blocks gives one buzz per wave. The cap fizz never buzzes. `haptics.igniteCues` counts requests and buzzes.
- **Debug hooks (dev builds).** On `window.__playground`:
  - `debugSnapshot().fire.particles` holds the live count per kind, the peak, the spawned, dropped and replaced counters, what was last drawn, and the particle clock.
  - `debugSnapshot().fire.smoke` logs every smoke burst (cause `ember` or `crumble`), and `debugSnapshot().fire.igniteBuzz` holds the haptic counters.
  - `debugFireFx({ hidden, fill, n, at })` hides or shows the particles, or fills the pool with smoke or sparks.
  - `debugRenderAB(pairs)` times interleaved frames with and without the particles.
  - On `window.__audio`: `fireCues`, `whooshTimes` and `fireState`.

Notes from building it:

- **Self-healing flames.** Flames aren't handed out by the ignite and burn-out paths. Each step, every burning body is topped up to 6 and flames whose body stopped burning are let go. So a body that leaves by any path (crumble, char, slice, recycling, Clear) never leaves flames behind.
- **Measure the frame, not the submission.** `gl.finish()` returns at once in Chrome, so frame timings read 0.6 ms on SwiftShader. A 1-pixel `readPixels` waits for the frame to finish, which gives 26–70 ms on the CPU rasteriser. Interleaving with and without particles, after a warm-up frame, keeps the comparison steady.
- **Photo comparisons need settled bodies.** Fresh bodies pop in over 0.22 s of real time, frozen or not, so two snapshots taken right after a spawn differ even with identical physics. The photo test waits for the pop-in first.

## Pass 4B-1: Sand

Sand is a particle system of its own, separate from the Rapier bodies: grains poured from the Tools drawer that collide with the arena, with each other and with every body shape. They pile up, ride along on moving bodies, and fall asleep when still. In this pass they never push bodies (the coupling is one-way), and singularities don't touch them.

- **How sliced halves are stored** (checked before building the collisions; it decides how sand meets a half):
  - A cut cube becomes a `box` form: a plain cuboid at the cut size.
  - A sphere becomes two `hemisphere` forms: the sphere primitive plus the cut plane (local y = 0).
  - A cylinder cut across its axis becomes two shorter `cylinder` forms. Cut along its axis, it becomes two `halfcyl` forms: the cylinder primitive plus the cut plane (local x = 0).
  - Impact shards (`shard`) are convex hulls only, with no primitive.

  So halves are primitive + cut plane, and the sand uses exactly that. Shards use their hull's face planes, built once and cached on the body (20 for a shard).
- **The pool** (`src/engine/sand.ts`). 2000 grains of radius 0.06 m in flat typed arrays, allocated once. They are not bodies, so they don't count toward the 150-body cap. A free list hands slots out and takes them back: Clear All returns every one, and so does a grain that leaves the arena.
- **The step.** It runs once per physics step, right after Rapier's, with the same dt and the current gravity vector: the preset plus the Tremor's sideways sway. It is position based:
  1. Predict each awake grain's position from its velocity and gravity. Speed is capped at a terminal 4.5 m/s, so a grain moves at most about 1.25 radii a step and never tunnels through a resting grain or a thin shard.
  2. Gather contact pairs from a uniform spatial hash (one cell per diameter plus 1 cm). Grains are radix-sorted by cell so each neighbourhood is scanned in one contiguous run. When most grains are awake, each pair is visited once from a half-shell of cells. Overlap left over from the last step is pushed apart here, moving the start position too, so it doesn't turn into speed.
  3. Two Gauss-Seidel passes over the arena, the bodies and the grain pairs, then one more over the arena and the bodies, so nothing ends a step inside the glass or a body.
  4. Velocity is the step's displacement over dt. A correction may only speed a grain up to its own speed, the speed of a body carrying it, or 1 m/s, so a deep overlap untangles without flinging grains about.

  Between grains, the upper grain (along gravity) takes more of each correction ("mass scaling"), so a pile carries its weight down to the floor within a couple of passes. Grain-on-grain Coulomb friction is μ = 0.23; against the arena and bodies it is 0.7.

  The two hot loops, gathering the pairs (step 2) and the grain-pair pass of step 3, run in a small WebAssembly kernel (`src/engine/sandKernel.c`, about 2 KB compiled). Everything else stays in TypeScript. See the notes below.
- **Grain ↔ body.** A grain near a body is tested in the body's local frame at its current pose. If the signed distance d is below the radius r:
  1. Move the grain out along the contact normal by r − d.
  2. Take v_rel = v_grain − v_body at that point (linear + ω × r) and remove its inward normal part (restitution 0).
  3. Apply Coulomb friction (μ = 0.7) to the tangential part.
  4. The new velocity is v_body at the point + the corrected v_rel.

  So sand on a moving body is carried or pushed. The distance functions are:
  - *Sphere and box:* standard closest point. Cubes and Nitro blocks keep their rounded edges.
  - *Cylinder:* outside, clamp y to [−H, H] and the radial distance to R, with the normal from that point to the grain. Inside, leave by the shallower of side (R − d) and cap (H − |y|); ties and the axis itself use the cap.
  - *Sliced halves* never use the parent shape. A hemisphere is max(sphere, cut plane) and a half-cylinder max(cylinder, cut plane), each positive on the removed side. The push goes along whichever term is larger.
  - *Shards:* the maximum over the cached face planes, pushed along that face's normal. Past 32 planes the hull's bounding box would be used; no shard has that many.

  Body velocities come from the same current and previous poses that drive rendering. Bodies are found through a coarse grid of their world boxes, rebuilt each step.
- **Sleep and wake.**
  - *Sleep:* a grain sleeps once its speed stays below 0.02 m/s for 20 consecutive steps (1/3 s). Its "speed" is its real displacement per step, averaged over a few steps, so a grain wedged between neighbours and rocking by a millimetre still sleeps. Sleeping grains skip integration but stay fixed obstacles for awake ones.
  - *Body motion:* each step, every body faster than 0.05 m/s or 0.1 rad/s wakes the sleeping grains in hash cells overlapping its world box grown by 2r.
  - *Removal or shrink:* when a body shatters, melts a step, shrinks away on Clear, is recycled or despawns, the grains in its last world box (grown by 2r) wake.
  - *Neighbour:* a grain that moves more than r in one step wakes the 3×3×3 cells around it on the next step, one ring per step.
  - *Global:* a gravity preset change, the start of a Tremor and Freeze release wake every grain.
- **The Pour tool.** It lives in the Tools drawer next to a material picker: **Sand**, chosen, with **Water** and **Acid** shown disabled ("coming soon"). Arming it closes the drawer and marks the Tools button, and a hint reads *Pour · hold on the floor to pour sand*.
  - Holding a finger on the arena pours about 200 grains a second from a 15 cm spout 0.9 m above the surface under the finger: the top of the highest sleeping sand or body within 30 cm. The grains leave with a 1 m/s push along "down", so a Zero-G pour still lands somewhere, and an inverted pour comes from below. Sliding the finger moves the spout.
  - Camera orbit is off while the finger is down.
  - At 2000 grains, pouring stops with a soft tick (a quiet click and a short buzz, once per hold). Settled sand is never recycled to make room.
  - The Torch and Pour put each other away, and picking a deck tool puts Pour away. While frozen, the switch is disabled.
- **Rendering** (`src/engine/sandFx.ts`). One `InstancedMesh` of low-poly spheres (icosahedra): one draw call, and none when there is no sand. Awake grains are interpolated between physics steps like bodies. Each theme has its own sand colour (Industrial ochre, Neon peach, Pastel tan, Blueprint pale sand). A theme switch only changes the material's colour, so no new shader program is compiled. Grains receive shadows but don't cast them, and snapshots include them.
- **Around the sandbox.**
  - Clear All removes every grain.
  - Freeze halts the sand, and pouring is refused.
  - A Tremor wakes every grain, sways it with the same sideways gravity as the bodies, and gives grains near the floor the same small vertical kicks.
  - Gravity: sand follows all five presets. In Zero-G, resting grains float where they are; unlike bodies, they get no lift.
  - Puzzle mode hides and refuses Pour. Entering clears the sand, which is not stashed, so exiting doesn't bring it back.
  - **Saves don't include sand in this pass.** A saved scene holds bodies only, and loading a scene clears the sand.
- **Debug hooks (dev builds).** On `window.__playground`:
  - grains and stats: `debugSandStats()`, `debugSandGrains()`, `debugSandCheck()` (the smallest grain-to-body distance per body, using the sand's own shapes, plus grains below the floor, outside the arena or non-finite)
  - setup: `debugSandSpawn({ points | at, n, cols, spacing, velocity })`, `debugSandClear()`, `debugSandWakeAll()`, `debugSandReset()`
  - timing and tuning: `debugSandTimings(minAwake, maxAwake)`, `debugSandParams(patch)`
  - gestures without a finger: `debugPour({ start, move, stop })`, `debugDrag(id, { start, to, end })`
  - bodies: `debugSpawnForm(type, dims, at, euler)`
  - rendering: `debugSandRender()`, `debugSandDrawCalls()`, `debugSandFx({ hidden })`

  On `window.__audio`: `pourCues`.

Notes from building it:

- **Deviation: drift wakes.** Besides the neighbour rule above, a grain that has drifted more than r from where it woke also wakes the 3×3×3 cells around it, once per wake. A slow avalanche never moves r in a single step, so without this the grains it uncovered or leaned on stayed asleep as fixed obstacles, and piles settled into odd shapes. Turning it off didn't make anything settle sooner.
- **The sleep window is 20 steps, not 30.** The spec allows tuning μ and the sleep window. With 30, a cluster of grains creeping down a flank just above 0.02 m/s could keep a 1000-grain pour awake for up to about 12 s (1 pour in 40). With 20, the slowest of 120 simulated pours slept 9.4 s after the pour began, the median 8.2 s.
- **A contact bug the tests found.** A grain hitting the floor or a body at speed used to be put back where its step had started, stopping it up to a step's travel short of the surface. A lone grain could then hover up to g·dt² ≈ 2.7 mm above the floor. Now the grain ends on the surface and only the inward part of its velocity is removed, as the contact rule says.
- **The arena is closed** (floor, walls and a ceiling), so sand can't fall off an edge. A grain that ends a step more than 0.5 m outside the arena, or non-finite, is removed and its slot returns to the pool. This is a safety net, covered by the unit tests; play doesn't reach it.
- **Grain friction 0.23, body friction 0.7.** Equal spheres that can't roll lock into pockets, so a low grain friction already gives the 30–40° angle. At 0.23, simulated piles stand at 31–39°, median 35°; 0.25 reached 40.3°.
- **The WebAssembly kernel.** In plain TypeScript the awake 2000-grain step took 1.33–1.53 ms in the test browser, depending on the host, too close to the 1.5 ms budget: a run of the full suite failed it once at 1.58 ms, with the main page still animating next to it. Almost all of that time is in two loops: gathering the pairs (about 28 000 candidates a step, 6000 of them close enough to keep) and the grain-pair pass over those 6000. Tuning them in TypeScript (other memory layouts, Verlet lists, single precision, specialised loops) gained under 5%. So they moved, unchanged, into C compiled to WebAssembly:
  - `src/engine/sandKernel.c` is the source. `npm run build:kernel` (`scripts/build-sand-kernel.mjs`) compiles it with clang (`--target=wasm32 -O3`, no libc) and writes the binary as base64 into `src/engine/sandKernel.ts`, which is committed, so building the app needs no clang.
  - Each `SandSim` instantiates the module synchronously when it is made. The sand's working arrays live in the kernel's memory and TypeScript reads and writes them as typed-array views, so nothing is copied across.
  - The kernel does exactly the same arithmetic in the same order, so it gives bit-for-bit the same grains as the TypeScript loops did, and every pile, angle and settle time above still holds. The step went from about 1.42 to 1.19 ms in Node, and from 1.49–1.53 to 1.21–1.37 ms in the test browser.
  - Tried and dropped: visiting the grain pairs as four interleaved streams. Neighbouring pairs nearly always share a grain, so each correction waits for the last; pairs a quarter of the list apart rarely do. That ran the step at about 1.04 ms, and piles still stood at 32–39° and slept within 9.8 s. But the changed order left more slow grains after a disturbance: over 600 quakes, 16 took more than 3 s for the last grain to sleep and one more than 4 s, against 10 and none in gather order. A further unseeded run stayed awake for 8 s. The browser checks caught it too (a quake tail of 8 s, and a held-awake heap that didn't sleep within 15 s).
  - `tsconfig.json` now sets `allowImportingTsExtensions`, so the sand imports the kernel as `./sandKernel.ts` and the Node unit tests can load it directly.
- **Known limit: settling after a Tremor.** A quake loosens the whole pile. It is asleep again about 2 s after the quake ends, but in roughly 3% of quakes one or two grains slip or creep until 3–3.5 s. A block driven straight through a pile, rather than past it, settles in 2–2.7 s, up to about 3 s. Local disturbances (dragging past a pile, carrying sand, a shatter, a gravity change) settle well within 3 s.

## Performance

Physics cost was measured by stepping the real engine with rendering paused, on a 2.1 GHz Xeon. A mid-range phone is roughly 2–4× slower; a 60 fps frame is 16.7 ms.

| Scenario | Physics step: avg / p95 / max |
| --- | --- |
| Spawning 150 bodies (hold-to-spawn pace) | 1.0 / 1.8 / 8.3 ms (one spike) |
| The same pile settling; fully asleep 4.5 s after spawning stops | 0.4 / 1.7 / 2.8 ms |
| 150 bodies asleep | 0.06 / 0.2 / 0.4 ms |
| Black hole crushing 149 bodies into its core | 1.9 / 2.7 / 3.5 ms |
| 8-block Nitro chain through 100 breakables | 1.1 / 1.8 / 2.9 ms |
| One heat tick: 150 bodies, all hot, 160–190 touching pairs | 0.04–0.07 / 0.1–0.2 / 0.3 ms |
| A 40-block wood pile burning out (about 35 blocks burn, up to ~130 bodies with embers), 60 s | 0.15–0.25 / 1.3–2.3 / 2.5–4.5 ms |
| The same pile with fire particles (the pool at its 200 cap) | 0.20–0.28 / 1.9–3.3 / 2.6–5.4 ms |
| Sand step alone: 2000 grains all awake (a poured heap held awake, about 2700 contacts) | 1.21–1.37 / 1.4–1.7 / 2.1–3.8 ms |
| Sand step alone: the same 2000 grains settled and asleep | under 0.01 ms |

The sand numbers are the engine's own per-step sand timings, taken in the headless test browser on the same machine (budget: 1.5 ms average and 3 ms p95 awake, 0.2 ms settled). The awake figure is the median of three 400-step blocks. Before the WebAssembly kernel it was 1.33–1.53 ms, depending on the host. The sand adds exactly one draw call, and none when there is no sand.

A heat tick runs once every 6 physics steps, so it adds well under 0.01 ms per step on average. Walking Rapier's contact manifolds directly cost about 0.35 ms per tick, with garbage-collection spikes from the WASM wrappers; the event-driven contact sets replaced that.

Fire particles are a single draw call. With the pool full during the pile test, the main-thread cost per frame is within ±0.2 ms of a frame without them, below the timer's noise. Writing the instance buffer takes a median under 0.01 ms; the worst single frame took 0.5 ms. Frames with and without particles were interleaved on the CPU rasteriser of the headless test browser. Paired frame for frame, the median ratio was ×0.97–1.07 across runs, on whole frames of 22–28 ms. That only bounds the cost: on a phone's GPU, 200 small blended quads are a tiny fraction of a frame.

Other measures:

- Every material, including the pooled effects, is compiled at startup, so the first grab, cut or blast doesn't hitch on a shader compile.
- Pixel ratio drops automatically if FPS stays under 45.

## Project layout

```
src/
  App.tsx                 boot sequence: WebGL check → RAPIER.init() + lazy 3D bundle → Playground
  Playground.tsx          wires engine ⇄ UI, persisted settings, hints, toasts, dock framing
  engine/
    PhysicsEngine.ts      scene, Rapier world, step pipeline, gestures (grab / slice / singularity),
                          fracture, slicing, Nitro, singularity field, recycling
    forms.ts              every body form: render geometry, collider, volume, bounds, instance scale
    breakage.ts           pure geometry: fracture layouts and slice bisection
    effects.ts            pooled impact rings, explosions, laser overlay, singularity visuals
    fireFx.ts             fire particles: one pool of 200 flames / sparks / smoke, one draw call
    sand.ts               sand: a 2000-grain pool, position-based solver, spatial hash, body
                          distance functions (incl. sliced halves and shard hulls), sleep / wake
    sandKernel.c          the sand's two hot loops (pair gathering, the grain-pair pass) in C
    sandKernel.ts         generated: sandKernel.c compiled to WebAssembly, as base64
    sandFx.ts             sand rendering: one instanced mesh, themed colour
    nitro.ts              canvas-drawn hazard texture + pulsing emissive core
    audio.ts              procedural Web Audio: voices, LRU polyphony, compressor, drones, fire
                          crackle / whoosh / fizz, stub mode
    themes.ts             the four colour themes and the spawn colour cycle
    elements.ts           materials (Standard / Wood / Ice / Metal): physics scales and per-theme looks
    heat.ts               pure heat model: conduction tick, cooling, metal glow curve, ice melt steps
    fire.ts               pure fire rules: who can burn, ignition sources, exposure timers, the cap
    puzzle.ts             Puzzle mode constants, aim mapping, trajectory prediction, scenery /
                          slingshot / aim-arc / target-marker visuals
    levels.ts             the three puzzle levels as data
    constants.ts          arena, caps, thresholds and tuning for every system
    materials.ts          shader patches: neon shapes, grid floor, fresnel glass
    haptics.ts            navigator.vibrate wrapper: ticks, rate-limited rumble, throttled blasts,
                          debounced ignition buzz
    palette.ts            golden-angle neon colour assignment
  puzzleProgress.ts       cleared levels and the last level played, in localStorage
  components/             Hud, PuzzleHud, ControlDeck (with the Sandbox / Puzzle switch and the
                          material chip), MaterialSheet, SettingsDrawer (Forces / Environment /
                          Tools), ResultCard, LevelSheet,
                          PhotoModal, TapButton, LoadingScreen, PwaPrompt
scripts/
  touch-test.cjs          end-to-end Android touch test (Playwright)
  heat.test.mjs           unit tests for the pure heat model (node --test)
  fire.test.mjs           unit tests for the pure fire rules (node --test)
  sand.test.mjs           unit tests for the sand core (node --test)
  touch-sand.cjs          the sand part of the touch test, in a page of its own
  build-sand-kernel.mjs   `npm run build:kernel`: compiles sandKernel.c (clang, wasm32) into
                          sandKernel.ts
  generate-icons.mjs      renders public/favicon.svg into the PWA PNG icons
```

## Testing

`npm run test:unit` runs the unit tests for the pure heat and fire models and the sand core (`scripts/heat.test.mjs`, `scripts/fire.test.mjs` and `scripts/sand.test.mjs`, on Node's built-in test runner; Node 22.18 or later loads the TypeScript modules directly). `npm test` runs the unit tests and then the touch test.

The 11 heat unit tests cover:

- the constants
- harmonic-mean pairing
- exact temperatures for a synthetic 4-body chain (metal, wood, wood, metal) over 7 ticks, and for a pinned source
- independence from pair order and pair direction
- cooling and snap-to-0
- clamping
- reuse of the output buffer
- the glow curve
- melt progress and step counting
- a model-level check of the stack ratio

The 12 fire unit tests cover:

- the constants
- the core rule as a truth table: only intact, never-burned wood can burn
- ignition sources and their thresholds (metal above 0.7, embers above 0.4)
- exposure gaps: two quiet ticks are survived, the third resets the timer
- spread down a chain, one block per second, each burning 6 s
- a 40-body clique under the cap of 24: never more than 24 burning, deferred ignitions fire as slots free, every body burns exactly once, and the fire goes out
- a hub with 30 leaves: once the hub burns out, deferred leaves that lose their source reset and are dropped
- debris never ignites, whatever it touches
- a crumbling body keeps its slot under the cap
- the glow and char looks
- per-body cooling rates in `heatTick()`
- an ember cooling freely on cold wood lights it after 1 s, still above 0.4

The 9 sand unit tests cover:

- the cylinder distance rules: outside to the nearest surface point; inside out through the shallower of side and cap, with ties and the axis going to the cap
- sliced halves as max(primitive, cut plane), pushed along the larger term (hemisphere and half-cylinder)
- hull face planes (repeated points merged), the distance as the max over planes, and the bounding box past 32 planes
- the pool: 2100 spawns give exactly 2000 grains and 100 refusals, and nothing is removed to make room
- a non-finite grain is removed and its slot handed out again; Clear returns every slot
- 1000 grains poured at 200/s (three seeds): all asleep within 10 s, a 30–40° slope, and asleep is a fixed point
- after settling on a box, a sphere, upright and sideways cylinders, a hemisphere (flat and tilted), a half-cylinder and a shard hull: no grain centre closer than r − 1 mm, none below the floor
- free fall matching each gravity preset exactly, Zero-G drift without falling, resting on the floor or the ceiling
- a wake box wakes only the grains inside it, and wakeAll wakes all

`npm run test:touch` drives the dev server in an emulated Pixel 7 using real touch events over the Chrome DevTools Protocol. Start `npm run dev` first. It needs Playwright with Chromium available to Node (`npm i -D playwright && npx playwright install chromium` if you don't have it).

The script checks 338 behaviours.

**Phase 1**

- spawning, plus the HUD count and the haptic durations
- grab → kinematic → fling velocity, and the camera staying still during a drag
- `controls.enabled` toggling at grab and release
- the collision rumble's rate limit
- the touch tools
- the 150 cap and recycling
- every gravity preset, and the sliders applying live
- picking while the dock is open
- Clear All
- the overscroll and touch-action rules
- a clean console

**Slicing**

- a swipe bisects a cube into two `isSliced` prisms that split the parent's mass
- the 15 ms haptic fires
- halves can't be cut again
- one stroke turns a sphere into hemispheres and a cylinder into halves
- Clear still works right after slicing swipes

**Fracture**

- a normal spawn landing survives
- a drop from the ceiling shatters into 4–6 `isDebris` shards, which carry the parent's mass and have contact-force events disabled but collision start/stop events on
- the HUD shows the debris count
- debris fade out and despawn after resting
- Destructible Off prevents shattering

**Singularities**

- choosing one arms placement, and a tap places exactly one
- the black hole pulls bodies in (within 4 s of simulation their mean distance falls below 60% of the start, and the swirl still holds them under 75% at the end) without any body exceeding the 12 m/s clamp
- the core can be dragged
- switching to Repulsor replaces it and flings bodies outward
- tapping the core dismisses it

**Nitro**

- a laser cut sets off a row of 3, which detonates as a chain 66.7 ms apart, never two in the same frame
- one `[40,30,80]` haptic per 200 ms
- blast visuals are cleared after 500 ms
- the physics step stays within budget
- a 5-block chain through a crowd of 40 breakables stays under the cap, finite, and under one 60 fps frame per step

**Phase 3A**

- **Audio:** the context starts on first touch with a compressor; a dropped cube produces voiced pentatonic tones; heavy hits are lower than light ones; at most 8 voices with LRU stealing; every node created is disconnected; Mute silences sound and persists, and Unmute restores it; the stub mode works without Web Audio.
- **Tremor:** the button wakes every body (counted via a patched `wakeUp`); `g_x` oscillates up to 6 m/s²; the quake settles in 1.2 s with gravity restored; the haptic pattern fires; the rumble plays; a 24 m/s² `devicemotion` shake also triggers it.
- **Palettes:** a theme switch bumps `instanceColor` versions and recolours bodies to the new palette; the UI accent follows; the frame still renders; the choice persists.
- **Freeze:** voices and the drone go silent; the step count stays constant while frames keep rendering; a swipe orbits the camera without grabbing; unfreezing resumes stepping and the drone.
- **Save / load:** debris is excluded; all payload keys are present; sliced halves keep their cut dimensions; the slot list updates; loading restores identical shapes and positions, frozen with zero velocity, and stays stable after unfreezing.
- **Photo:** a PNG with a valid signature, at full canvas resolution, with pixel variance (not blank or black); the preview offers a download and closes.
- **HUD:** one row with three 32 px buttons, no clipping and no page overflow at 360×740 and 740×360, in the worst case (150/150 with debris and the recycle icon showing).

**Pass 3B-A: Puzzle mode**

- **Stash / restore:** the sandbox holds a sliced pair, a cylinder and live debris, with a black hole and a tremor active at the moment of entry. On entry: the switch stays in Puzzle mode; the tremor stops and gravity is restored; the black hole is gone and its drone faded (not cut); physics is unfrozen, Earth gravity and puzzle materials are applied; the in-memory stash skips debris and keeps both cut sizes and the user's Moon gravity, bounce and friction; Level 1 is built (3 blocks, the red target and the ball); the save slots and stored settings are untouched. On exit: exactly one `loadScene` call restores the same shapes, cut sizes and positions; gravity, bounce and friction come back; the stash is released; the Exit tap doesn't fall through to Clear All; a sandbox frozen at entry comes back frozen.
- **Stack settling:** L1's 4 blocks start asleep and stacked on the pedestal, with the red target on top; 3 s later they haven't moved and nothing has broken; a 14 m/s slam on the top block still doesn't fracture anything before the first shot.
- **Locks:** the spawner, Grab/Slice, Forces, Clear All and Freeze are hidden; Save/Load are disabled and inert, and the Forces tab is gone; the sliders are disabled; the engine refuses spawn, Clear All, a singularity, Tremor (button and a 30 m/s² shake), freeze and load; setting changes go to the stash; a swipe across the stack in slice mode only orbits. Theme, Mute, Snapshot and camera orbit still work.
- **Launcher:** touching the ball starts aiming with orbit disabled; the drag pulls it back on the aim plane and shows the arc; the hint updates; a longer pull raises both the pitch and the power; release fires it toward the tower, with the counter going 1/1 → 0/1, one launch sound and the 25 ms haptic; the shot reaches the tower and knocks the red block off for a Victory; further drags are ignored. **Reset** rebuilds the tower asleep at its start positions, clears the Victory card and reloads the shot, and a tiny pull cancels without firing.
- **Layout:** the puzzle HUD and the one-row deck fit at 360×740 and 740×360, with the full 150-body sandbox stashed, and exiting restores every stashed body.

**Pass 3B-B: Puzzle levels, win/loss and progression**

These run in their own browser context, so stored progress survives a reload.

- **Levels:** each level is built from its data with every block asleep: L1's 4-block tower with the red target on top and a pedestal about 1.2× the block width; L2's target by the back edge behind a front wall a little shorter than it; L3's Nitro on the far side of the target from its nearest edge, behind a stack more than 3× as dense as a normal block. The target is in view from the default camera on all three levels, inside the band between the HUD and the deck, at 360×740 and 740×360. The L3 Nitro can't go off before the first shot.
- **Scripted shots:** every level has a winning shot and a weak shot that loses: L1 a direct hit on the red block; L2 a lob over the wall; L3 both through the Nitro (the blast comes before the win) and through a strong direct hit on the stack (no Nitro). On L2, a longer pull raises the pitch, and the max-power lob clears the wall by more than 0.5 m. A real touch drag in the 3B-A section also wins L1.
- **Evaluation timing:** the win is decided on the very physics step the target crosses the line. A loss is never decided before 6 s, and a weak shot that has already settled is decided right at 6 s. A target kept spinning past 6 s extends the check until it stops; one that never stops is decided at exactly 10 s. Each shot gets one result, one cue and one card, even 10 s later. Reset during a weak shot or mid-flight before a win, and Exit during a shot, cancel the check: no result, no sound and no card.
- **Result cards:** *Victory* plays the chime and the 40 ms buzz, and offers Retry, Next and Levels. *Defeat* plays the low tone with no buzz, and offers Retry and Levels. The last level has no Next. Next opens the next level, and Retry reloads the shot. At 360×740 and 740×360 the card is centred between the HUD and the deck, is at most 170 px tall, keeps its buttons on one row with nothing clipped, and the camera still orbits when you swipe beside it.
- **Progression:** a fresh start shows L1 unlocked and L2/L3 locked, and tapping a locked card does nothing. Clearing a level unlocks the next and is stored under its own key, not in the save slots. After a reload, Puzzle mode resumes on the last level, with the cleared and unlocked states intact. The level sheet fits between the HUD and the deck at both sizes, with three cards on one row.
- **Sandbox restore:** after a round of shots, Reset and level changes, Exit brings back the same sandbox shapes and the exact camera view.
- **Fixed flake:** *resting bodies fall asleep* now drops its three shapes at fixed spots instead of random ones, and allows 20 s to fall asleep.

**Pass 4A-1: Materials, heat, ice and metal**

The heat checks drive the engine through the debug heater and `debugAdvance()`, and measure time in simulation seconds. The page's own frame loop keeps stepping between calls, so wall-clock time would be unreliable.

- **Picker:** the chip opens a sheet with Standard, Wood, Ice and Metal, with Standard selected by default. Picking Wood closes the sheet, is remembered, and makes every spawn button produce wood; Nitro keeps its own look.
- **Physics:** for every shape, the measured mass, friction and bounce match the material scales (wood ×0.55 mass; ice ×0.08 friction; metal ×3 mass, ×0.35 bounce). Only wood is flagged flammable.
- **Ice rendering:** ice bodies sit in their own transparent instanced mesh per shape, with depth-write on and drawn after the opaque meshes. An ice block renders identically on two consecutive frames.
- **Appearance:**
  - For each theme × material, the tint, roughness, metalness and opacity read through the debug hook match a table of expected values.
  - In every theme, the four tints differ from each other and from the floor and background by ΔE ≥ 15.
  - A coarse render with a fixed camera samples each body's centre pixel after a fresh frame. The four samples must differ from each other and from the background.
  - Switching theme with bodies present updates the uniforms with `renderer.info.programs.length` unchanged.
  - Metal glow follows the smoothstep curve from T = 0.3 to 1, and other materials never glow.
  - One screenshot per theme is saved as `46-materials-<theme>.png` for manual review; these are not asserted.
- **Heat:**
  - A 4-cube stack with its bottom pinned at 1 brings its top to 0.3 about 5.7× sooner in metal than in wood; the check requires 3.5–6.5×.
  - Sleeping stacks heat up without waking.
  - Sleeping islands keep their contact manifolds, and the touching sets match them exactly.
  - A hot block on the floor cools exactly as if it were alone, so the floor neither adds nor removes heat.
  - Bodies 2 cm apart (contact points but no active solver contact) and 4 cm apart (bounding-box overlap only) don't conduct.
- **Melting:**
  - A pinned ice block melts in exactly 5 steps, at 20% intervals of the expected progress, then dissolves. Each step scales it by 0.85 around its centre, and the collider and mesh always match.
  - The first step wakes only the ice and the body resting on it. The neighbour beside it and a far body stay asleep, and every later step wakes the ice and never the far body.
  - Melt steps hiss through the pool, rate-limited, and two blocks melting on the same tick make one hiss.
- **Integration:**
  - A settled cold pile of 16 mixed-material bodies falls asleep and stays asleep while heat ticks keep running.
  - Freeze pauses heat and melting.
  - Clear All resets everything.
  - Save/load round-trips the material and resets T, pins and melt; older saves load as Standard.
  - Puzzle mode stashes materials and pauses heat, and exiting restores them cold. The 3B-B scripted shots confirm the levels still play exactly as before.
- **Benchmark:** one heat tick with 150 hot bodies must average under 0.5 ms. The result is printed as a `BENCH heat tick:` line, typically about 0.05 ms.
- **Layout:** at 360×740 and 740×360, the switch, the material chip and the four spawn buttons share one row with nothing clipped and 44 px minimum targets. The picker sits between the HUD and the deck with four unclipped cards (screenshots `47-materials-sheet-<W>x<H>.png`), and picking Metal spawns metal.
- **Fixed flakes:**
  - *grab works with dock open* now tries up to three of the stillest visible bodies, each from a fresh snapshot. With friction 0 and bounce 1 still applied at that point, a sliding body could move out from under the finger.
  - The cold-pile check waits up to 20 s for low-friction ice to stop rolling before it holds the pile for 2 s.
  - The melt wake check reads the far body's state right after each step, and fails if a step woke it while it was asleep and untouched. It used to check only once at the very end, so a cylinder that toppled off the shrinking ice and rolled into the far body could fail it, even though no melt step had woken it.

**Pass 4A-2a: Fire**

Like the heat checks, these step the engine with `debugAdvance()` inside a single page call, and count heat ticks rather than wall-clock time.

- **1. Burn-out:** a lit block is pinned at T = 1, glowing and darkening, for 6 s (± one tick). Its crumble goes through the shatter path and makes only embers: `isEmber` and `isDebris`, non-flammable, burned, at T = 1 when made.
- **2. Ember spread:** an ember cooling freely (no pin) is dropped on intact wood. The wood catches after exactly 10 exposed ticks (1 s), from that ember, with its T still above 0.4 (about 0.48).
- **3. No debris fires:** embers touching other embers and impact shards (contacts confirmed) never build exposure or burn.
- **4. Ember lifecycle:** over 1 s alone, an ember's T falls by exactly e^−0.3 and an impact shard's by e^−0.05; ember glow is 0.6 × T. In Zero-G, where embers never rest, none outlives the 12 s debris cap.
- **5. Impact shards:** cold wood slammed into the floor breaks into plain shards: debris, not embers, never flammable, uncharred. A Torch tap on each does nothing. Pinned at T = 1 for 10 s and thrown back at a metal block held at T = 1 every second (in Zero-G, so they stay alive), none ever builds exposure or burns.
- **6. Breaking a fire:** burning wood caught in a Nitro blast, or flicked into the floor, breaks into embers at T = 1 (one heat tick cooler if the shatter's own physics step also ran a heat tick).
- **Slicing a fire (4A-2b test 1, replacing 4A-2a's charred-halves check):**
  - Halves of a block cut 2 s into its burn are both burning, pinned, not embers or debris, with the parent's burn count and char.
  - Both burn out on the very tick the parent would have, char (Destructible off), make no embers and can't be relit.
  - With Destructible on, they crumble into embers when their time runs out.
  - With 24 burning, slicing one keeps the first half burning and the second charred, unpinned and cooling, with the count staying at 24.
  - Halves of unburned wood stay flammable.
- **7. Loop test:** a block is lit in a dense 40-block wood pile (built with Destructible off, then switched on), then 60 s of simulation run. How the dropped pile settles varies from run to run (33–49 contacts seen), and a loose one can leave blocks the fire can't reach, so the pile must have at least 35 contacts; otherwise it is rebuilt with the next seed, up to three times. No body burns twice, never more than 24 burn at once, the fire goes out (in about 25 s), bodies stay at or under 150, no ignition event is ever on debris, and the physics step p95 stays under 16.7 ms. The step timings are printed as a `BENCH fire pile:` line.
- **8. Destructible off:** the block chars in place at 6 s, with no embers and no crumble. It stays dark, unpinned and cooling, can't relight against its burning neighbour, and a Torch tap is ignored.
- **Looks:** across all four themes, twice round:
  - Burning wood reads warm orange, charred wood dark, and plain wood in between, on rendered pixels.
  - The fire colours read back the same every time.
  - The program count doesn't change on the second round.
  - The screenshot `48-fire-looks.png` is saved for review.
- **9. Ice:** four embers dropped on an ice block heat it past 0.4 and advance its melt.
- **10. Save / load:** charred wood loads charred and non-flammable; a block burning at save time loads charred; unburned wood loads flammable; the embers lying about aren't saved.
- **11. Torch (real taps):**
  - The switch arms it: the drawer closes, the Tools button wears the flame, no deck tool is checked, and the toast explains it.
  - A tap lights wood and heats metal, ice and Standard to T = 1 without pinning.
  - Taps on burning wood, charred wood and fresh debris do nothing, with nothing grabbed and the camera unmoved.
  - While frozen, the switch is disabled and a tap does nothing.
  - In Puzzle mode the switch is gone and the Torch refuses. Back in the sandbox it stays off.
- **12. Torch at the cap:** with 24 burning, a tap on a 25th block reports `capped`. The block never burns or builds exposure while the others burn out, and a tap afterwards lights it.
- **13. Hot metal:** metal held at 0.72 lights the wood it rests on after exactly 10 exposed ticks; at 0.68 it never builds exposure.
- **14. Exposure gaps:** a hot metal block is lifted off and put back. After a 2-tick gap the timer resumes, so 5 + 5 ticks light the wood. After a 3-tick gap it has reset, and 10 more are needed.
- **15. Deferral:** with 24 burning, a block touching hot metal is ready at 1 s. It waits, retried on 45 ticks, and catches on the very tick the first fire burns out, which puts the count straight back to 24.
- **16. Sleeping wood:** lighting a sleeping stack wakes nothing. The fire spreads through it while it sleeps, and the next to metal heats, until the burn-out crumble wakes the neighbours.
- **17. Zero fragments:** at 150 bodies (five-high columns of cubes, asleep before shattering is switched back on) with recycling blocked, a burn-out crumble gets no fragments and the block is removed (149 left, no embers).
- **Cap sphere (regression):** with 149 sleeping cubes and one resting sphere (150 bodies) and recycling blocked, an impact shatter of the sphere makes no fragments and removes it completely: 149 bodies, and no rigid body, collider or instance left. The count never goes above 150, and positions stay finite. A burning wood sphere also takes its fire with it: no embers, at most 200 particles, and the crackle loop count matches the burning count on every step.
- **18. Freeze and Clear:**
  - Freeze holds burn ticks, exposure ticks and ember temperatures through 1 s of real time and forced stepping.
  - They all resume on unfreeze.
  - Clear All removes every fire, ember and log, and new wood starts fresh.
- **19. Puzzle:** with fire and embers in the sandbox, the 3B-B scripted shots on L1–L3 give the same wins and losses, with no wood, fire or heat ticks and the Torch refused. Exiting brings the sandbox back with the burning block charred.
- **20. Layout:** at 360×740 and 740×360:
  - The Torch switch and Snapshot share one row in the Tools drawer, 48 px tall and unclipped.
  - Arming closes the drawer and the deck stays one row with the flame on Tools.
  - The Torch hint fits between the HUD and the deck.
  - A real tap lights wood.
  - Screenshots are saved as `49-torch-drawer-<W>x<H>.png` and `50-torch-armed-<W>x<H>.png`.

**Pass 4A-2b: Fire particles, sound and haptics**

Test 1 (sliced burning wood) is listed with the 4A-2a slice checks above. Particle checks step the engine inside one page call. Audio and haptic checks run in real time, because the crackle fades and the rate limits are on the audio and wall clocks. Cues are read from the dedicated counters, never from the rolling audio log.

- **2. The 200 cap:** 300 spark requests leave 200 live and 100 dropped; through the loop test (12) the pool never holds more than 200.
- **3. Priority at the cap:** the pool is filled with 120 smoke and 80 sparks.
  - More smoke is dropped, and 10 more sparks replace 10 smoke.
  - Lighting 24 blocks then gives all 144 flames, by replacing the remaining 110 smoke and then 34 sparks.
  - With only flames and sparks left, new sparks are dropped. The 144 flames outlive every spark, and no flame is ever dropped.
- **4. Freeze, Clear, Puzzle:** frozen for 0.8 s of real time plus forced stepping, the particle clock and every particle's age stand still while still drawn; 0.2 s after unfreezing the clock has moved 0.2 s. A real tap on Clear All leaves no particles and nothing drawn. Entering Puzzle mode removes them too, and the L1 scripted shot still wins with no particle and no crackle.
- **5. Smoke:** every ember of a burn-out crumble that expires leaves one 4-particle puff (4 embers → 4 puffs, 16 particles). A zero-fragment crumble at the body cap leaves one 8-particle puff. The cap is filled with columns of cubes and upright cylinders; spheres stacked on spheres could roll off later and break, leaving the count one short.
- **6. Crackle:** the target gain is 0.07 with one fire and 0.14 with four (exactly √4 : √1), and the live gain matches within 6%. Freeze fades it out (live gain 0 within 0.8 s), and unfreezing brings it back to 0.14. When the last fire chars, it is still fading 0.1 s later and silent and torn down 0.8 s later: two starts and two stops in all. Clear All and Puzzle entry each stop it.
- **7. Whoosh limit:** a 5 × 5 block of touching wood is lit at the centre and spreads in real time. Every ignition asks for a whoosh, some are skipped, and no 1-second window holds more than 4 (typically 24 ignitions → 9 whooshes).
- **8. Fizz:** with 24 burning, a Torch tap on a 25th block reports `capped`, plays one voiced fizz, makes no whoosh and lights nothing.
- **9. Ignition haptic:** five Torch ignitions at once give one 15 ms buzz, and one more 600 ms later gives a second. During the real-time spread (7), the buzzes are at least 500 ms apart. The fizz requests no buzz.
- **10. Mute:** a real tap on Mute cuts the crackle (live gain 0, master 0). 18 more ignitions count their whooshes but voice none, and a fizz at the cap is counted but not voiced. Unmuting brings the crackle back at the 24-fire level.
- **11. Photo:** six burning blocks, frozen, photographed with the particles shown, hidden and shown again. Hiding them changes a patch of mostly warm pixels; the two shown photos match exactly.
- **12. Loop test with particles:** the 4A-2a pile (7) again, with the same density check, and particles on. It is timed in 1-second slices, with interleaved frames with and without particles after every 5 s.
  - Every 4A-2a loop assertion holds.
  - The pool peaks at 200 and drops sparks and smoke, never a flame, and every burning body has exactly 6 flames at every sample.
  - The physics step p95, particles included, stays under 16.7 ms.
  - The particles add exactly one draw call and under 1 ms of main-thread time per frame.
  - On the CPU rasteriser a whole frame grows by less than a third.
  - It prints a `BENCH fire particles:` line.
- **14. Layout:** at 360×740 and 740×360, a block lit by a real Torch tap carries its 6 flames, drawn, with the HUD and deck in place and no overflow. `51-fire-particles-<W>x<H>.png` is saved.
- **13** is the rest of the suite: every 4A-2a fire check and the Puzzle checks still pass unchanged.

**Pass 4B-1: Sand**

The sand checks live in `scripts/touch-sand.cjs` and run in a fresh page of their own, so their timings and error log are the sand's alone. Most of them step the engine inside one page call; the pour gesture uses a real finger.

- **1. The Pour tool:** the Tools drawer has the Pour switch and a material radio group, with Sand checked and Water and Acid disabled. The switch arms Pour: the drawer closes, the Tools button carries the Pour mark, and the toast explains it.
- **2. A real finger:** a held CDP touch on the arena pours (the pour is active and grains appear under it). While it is held, orbit is off and the camera doesn't move, even as the finger slides. Lifting it stops the pour, and no grains come after.
- **3. Torch and Pour** put each other away.
- **4. The pool:**
  - With 1750 grains on the floor, a long pour fills the pool to exactly 2000 and never past it; the rest is refused.
  - The first hold ticks once at the cap, and a second hold refused at once ticks again (two `pourCues.full`).
  - Once all 2000 settle, they are all still there: 2000 spawned, none removed.
- **5. Clear All** empties the pool and the mesh draws nothing; 2000 grains spawn again straight after.
- **6. A pile:** 1000 grains poured at one point are all asleep within 10 s of sim time, from the start of the pour. A further second moves nothing, and the slope is 30–40°. It prints a `SAND pile:` line.
- **7. Shapes:**
  - The bodies: a cube, a sphere, an upright and a sideways cylinder, a shard (hull, 20 planes), and the sliced halves of a cube (`box`), a sphere (`hemisphere`), an upright cylinder (`halfcyl`) and a sideways cylinder (`cylinder`). Sand is poured onto each one.
  - After settling, no grain centre is closer than r − 1 mm to any body (by the sand's own shape for it), sand rests on every body, and none is below the floor or outside the arena.
  - Even while pouring, no grain gets more than 1 cm into a body.
- **8. Carry:** a cube with sand on it is dragged 1.2 m at 0.5 m/s. The sand moves with it (at least 80% of the cube's travel, typically about 86%), most stays on top, and it is asleep again within 3 s.
- **9. Wake locality:** a cube is dragged at 1.4 m/s past a settled pile, brushing its foot.
  - Only a few grains near it wake (well under 60% of the pile; typically about 16 of 300).
  - A second pile about 5 m away never has a single grain awake, and there are no global wakes.
  - The woken grains are asleep again within 3 s.
- **10. Shatter:** a cube under a mound of sleeping sand is shattered. The grains over it wake on the next step, the rest of the mound within a second as the sand under it falls, and the mound drops to the floor. The sand is asleep again within 3 s of the last disturbance (a shard moving or going away).
- **11. Gravity:** on each preset (Moon, Mars, Zero-G, Inverted, Earth), a probe grain's 0.4 s fall matches g·dt²·n(n+1)/2 within 5 mm, and its sideways drift is exact. A settled patch stays on the floor, floats in place in Zero-G, or rises to the ceiling when inverted. Every preset change wakes every grain.
- **12. Tremor:** every grain wakes and the pile sways sideways (the mean offset peaks above 1 cm). After the quake ends, at least 99% of the grains are asleep within 3 s and all within 4 s (see the known limit above).
- **13. Freeze:** grains stop dead, whether stepped by force or by the frame loop. Pouring is refused and the switch is disabled with "Unfreeze to use it". Releasing Freeze wakes every grain.
- **14. Puzzle mode:** entering clears the sand and hides and refuses Pour. Exiting brings no sand back, and Pour stays put away.
- **15. Saves:** a saved scene holds only `version`, `savedAt` and `bodies`, with nothing about sand, and loading it clears the sand.
- **16. Rendering:**
  - With sand, a render has exactly one more draw call than with the sand hidden; with no sand, none.
  - Each theme sets its own sand colour, and the shader program count doesn't change.
  - A frozen photo changes over 500 pixels when the grains are hidden, and two photos with them shown match.
- **17. Benchmarks:**
  - A poured 2000-grain heap held awake (sleep switched off) is timed over three blocks of 400 steps. The median block must average at most 1.5 ms, with p95 at most 3 ms. The main touch-test page is parked on `about:blank` before the sand section starts, so nothing else animates while the sand is timed.
  - The same heap asleep averages at most 0.2 ms.
  - It prints a `BENCH sand step:` line.
- **18. Errors:** no page errors or warnings during the sand checks, and every position stays finite throughout (checked in 4, 6, 7, 8, 9, 10, 11 and 12).

Strokes that must be fast carry explicit event timestamps. Headless SwiftShader can stall a DevTools touch call for a whole slow frame, which would otherwise make a flick look like "move, pause, lift".

Under load the frame loop caps its substeps, so the simulation falls behind the wall clock. Checks that let the live app run for a while, such as the black hole's 4 s, therefore count simulation time where they can.

The headless browser renders with SwiftShader on the CPU, so the FPS it reports says nothing about real phones. Physics cost is measured separately; see **Performance** above.
