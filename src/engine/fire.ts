/**
 * Fire: pure rules, no engine or Three.js imports, so they can be unit-tested
 * directly with Node (`npm run test:unit`). The engine owns the bodies and calls
 * fireTick() once per heat tick (0.1 s of simulation time), right after the
 * heat tick, so freezing the simulation freezes fire too.
 *
 * Core rule (never relaxed): a body can burn only if it is Wood, is not debris and
 * has not burned before. Debris (embers and impact shards) never ignites, and every
 * body burns at most once.
 */
// Type-only imports: Node loads this module as-is for the unit tests.
import type { ElementId } from './elements'

export const FIRE = {
  /** A burning body is held at T = 1 for this long (simulation seconds), then it has burned. */
  burnSeconds: 6,
  /** The same, in heat ticks. */
  burnTicks: 60,
  /** Exposure needed to catch fire from a touching ignition source (1 s, in heat ticks). */
  exposureTicks: 10,
  /** The exposure timer resets after this many consecutive heat ticks with no source (0.3 s). */
  gapTicks: 3,
  /** At most this many bodies burn at once (embers don't count). */
  maxBurning: 24,
  /** Metal above this temperature ignites wood it touches. */
  metalIgnite: 0.7,
  /** An ember above this temperature ignites wood it touches. */
  emberIgnite: 0.4,
  /** Embers cool toward ambient at this rate (1/s) instead of HEAT.cooling. */
  emberCooling: 0.3,
  /** Char on a burning body: from this at ignition up to burnChar at the end of its burn (charred is 1). */
  burnCharStart: 0.3,
  burnChar: 0.7,
  /** An ember's glow is this × T (a burning body's is 1). */
  emberGlow: 0.6,
} as const

/** The fire state a body carries (PhysicsEngine's bodies implement this directly). */
export interface FireBody {
  element: ElementId
  isDebris: boolean
  /** Debris made by burning wood breaking up: a short-lived ignition source. */
  isEmber: boolean
  /** It has burned (charred, or a crumble on its way): it can never ignite again. */
  hasBurned: boolean
  burning: boolean
  /** Burned out and waiting to break up into embers (still burning until it does). */
  crumbling: boolean
  /** Heat ticks spent burning. */
  burnTicks: number
  /** Heat ticks of exposure to an ignition source, and consecutive ticks since the last one. */
  exposureTicks: number
  exposureGap: number
  temp: number
  /** Scratch: an ignition source at the start of the current fire tick. */
  fireSource: boolean
}

/** The core rule: Wood AND not debris AND never burned (and not already burning). */
export function canIgnite(b: FireBody): boolean {
  return b.element === 'wood' && !b.isDebris && !b.hasBurned && !b.burning
}

/** A burning body, metal above 0.7 or an ember above 0.4. */
export function isIgnitionSource(b: FireBody): boolean {
  if (b.burning) return true
  if (b.element === 'metal') return b.temp > FIRE.metalIgnite
  return b.isEmber && b.temp > FIRE.emberIgnite
}

/**
 * Advance one body's exposure timer by one heat tick. It builds while the body
 * touches a source and survives gaps of up to two ticks; the third consecutive
 * tick without a source resets it. Returns true once it has reached 1 s.
 */
export function stepExposure(b: FireBody, exposed: boolean): boolean {
  if (exposed) {
    b.exposureTicks = Math.min(FIRE.exposureTicks, b.exposureTicks + 1)
    b.exposureGap = 0
  } else if (b.exposureTicks > 0 && ++b.exposureGap >= FIRE.gapTicks) {
    b.exposureTicks = 0
    b.exposureGap = 0
  }
  return b.exposureTicks >= FIRE.exposureTicks
}

/** Emissive glow 0…1: full while burning, scaled by T for an ember (dimmer than a flame). */
export function fireGlow(b: FireBody): number {
  if (b.burning) return 1
  return b.isEmber ? FIRE.emberGlow * Math.min(1, Math.max(0, b.temp)) : 0
}

/** Char (dark tint) 0…1: grows over the burn, full once burned and on embers. */
export function charAmount(b: FireBody): number {
  if (b.burning) return FIRE.burnCharStart + (FIRE.burnChar - FIRE.burnCharStart) * Math.min(1, b.burnTicks / FIRE.burnTicks)
  return b.hasBurned || b.isEmber ? 1 : 0
}

export interface FireHooks<T> {
  /**
   * A burning body reached the end of its burn. The engine either chars it in place
   * (burning becomes false: its slot frees now) or crumbles it into embers (it keeps
   * burning, and its slot, until it breaks up).
   */
  burnOut(b: T): void
  /** Start a burn: the hook sets `burning` and holds the body at T = 1. */
  ignite(b: T): void
}

export interface FireTickStats {
  /** Bodies burning after the tick. */
  burning: number
  ignited: number
  /** Ready to ignite (exposure at 1 s) but over the cap: retried next tick. */
  deferred: number
  burnedOut: number
  /** Ignition sources at the start of the tick. */
  sources: number
}

const _burnOut: FireBody[] = []
const _ready: FireBody[] = []

/**
 * One fire tick over the live bodies (call it right after the heat tick):
 *  1. ignition sources are taken from the start-of-tick state;
 *  2. burning bodies advance their burn; those at 6 s burn out (hook);
 *  3. every body that can ignite updates its exposure from the sources it touches;
 *  4. bodies whose exposure reached 1 s ignite in order while fewer than
 *     `maxBurning` burn; the rest are deferred and retried next tick for as long
 *     as their timer holds.
 * Spread only follows `touching` (contacts), never distance.
 */
export function fireTick<T extends FireBody>(
  bodies: readonly T[],
  touching: (b: T) => Iterable<T>,
  hooks: FireHooks<T>,
  maxBurning: number = FIRE.maxBurning,
): FireTickStats {
  let sources = 0
  for (const b of bodies) {
    b.fireSource = isIgnitionSource(b)
    if (b.fireSource) sources++
  }
  _burnOut.length = 0
  _ready.length = 0
  for (const b of bodies) {
    if (b.burning) {
      if (!b.crumbling && ++b.burnTicks >= FIRE.burnTicks) _burnOut.push(b)
      continue
    }
    if (!canIgnite(b)) continue
    let exposed = false
    if (sources > 0) {
      for (const o of touching(b)) {
        if (o.fireSource) {
          exposed = true
          break
        }
      }
    }
    if (stepExposure(b, exposed)) _ready.push(b)
  }
  const burnedOut = _burnOut.length
  for (const b of _burnOut) hooks.burnOut(b as T)
  let burning = 0
  for (const b of bodies) if (b.burning) burning++
  let ignited = 0
  let deferred = 0
  for (const b of _ready) {
    if (!canIgnite(b)) continue
    if (burning < maxBurning) {
      hooks.ignite(b as T)
      if (b.burning) {
        burning++
        ignited++
      }
    } else {
      deferred++
    }
  }
  _burnOut.length = 0
  _ready.length = 0
  return { burning, ignited, deferred, burnedOut, sources }
}
