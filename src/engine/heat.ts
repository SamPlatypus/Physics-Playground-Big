/**
 * Heat model: pure maths, no engine or Three.js imports, so it can be unit-tested
 * directly with Node (`npm run test:unit`).
 *
 * Temperature T is unitless, 0 (ambient) … 1. Mass is ignored. The engine runs
 * one tick every HEAT.tickSteps physics steps with the fixed HEAT.dt, so the
 * clock is simulation time: freezing the simulation freezes heat as well.
 *
 * One tick:
 *  1. Pinned bodies are set to their pin (a heat source holds its temperature).
 *  2. Every touching pair (i, j) exchanges ΔT = k_pair · (Tj − Ti) · dt, with
 *     k_pair the harmonic mean of the two conductivities. All deltas are computed
 *     from the start-of-tick temperatures and applied together, so the result
 *     doesn't depend on the order of the pairs.
 *  3. T is clamped to [0, 1], then cools toward ambient: T ×= e^(−cooling·dt)
 *     (cooling is per body when given: embers cool faster than anything else).
 *  4. T below the snap threshold becomes exactly 0.
 *  5. Pins are applied again, so a pinned body reads its pin at all times.
 */

export const HEAT = {
  /** One heat tick every this many physics steps (6 × 1/60 s = 0.1 s). */
  tickSteps: 6,
  /** Fixed tick length in seconds of simulation time. */
  dt: 0.1,
  /** Newtonian cooling rate toward ambient (1/s). */
  cooling: 0.05,
  /** T below this snaps to 0. */
  snap: 0.01,
  /** A body is "hot" (worth processing) above this. */
  hot: 0.01,
} as const

/** Conductivity (1/s) of each element. */
export const CONDUCTIVITY = {
  standard: 0.6,
  wood: 0.6,
  ice: 0.6,
  metal: 3.0,
} as const

/** Harmonic mean 2·ki·kj / (ki + kj): a pair conducts no better than its worse half. */
export function pairConductivity(ki: number, kj: number): number {
  const sum = ki + kj
  return sum > 0 ? (2 * ki * kj) / sum : 0
}

/** Unset pin marker (any non-finite value means "not pinned"). */
export const NO_PIN = Number.NaN

/**
 * One heat tick over a set of bodies.
 *
 * @param temps start-of-tick temperatures (not modified)
 * @param conductivity per-body conductivity (1/s)
 * @param pairs flat list of touching pairs: [i0, j0, i1, j1, …] (indices into temps)
 * @param pins per-body pinned temperature, or a non-finite value when not pinned (optional)
 * @param dt tick length in seconds
 * @param out optional output array (may not alias `temps`)
 * @param cooling optional per-body cooling rate (1/s); HEAT.cooling when omitted (embers cool faster)
 * @returns the end-of-tick temperatures
 */
export function heatTick(
  temps: ArrayLike<number>,
  conductivity: ArrayLike<number>,
  pairs: ArrayLike<number>,
  pins: ArrayLike<number> | null = null,
  dt: number = HEAT.dt,
  out: number[] | Float64Array = new Array<number>(temps.length),
  cooling: ArrayLike<number> | null = null,
): number[] | Float64Array {
  const n = temps.length
  // 1. Start-of-tick temperatures (pins applied) and zeroed deltas, in module-level
  //    scratch buffers so a tick allocates nothing when `out` is reused.
  const start = scratch(n, 0)
  const delta = scratch(n, 1)
  for (let i = 0; i < n; i++) {
    const pin = pins ? pins[i] : NO_PIN
    start[i] = Number.isFinite(pin) ? clamp01(pin) : temps[i]
    delta[i] = 0
  }
  // 2. Pair transfer from the start-of-tick values only.
  for (let p = 0; p + 1 < pairs.length; p += 2) {
    const i = pairs[p]
    const j = pairs[p + 1]
    if (i === j) continue
    const d = pairConductivity(conductivity[i], conductivity[j]) * (start[j] - start[i]) * dt
    delta[i] += d
    delta[j] -= d
  }
  // 3–5. Apply together, clamp, cool, snap, hold pins.
  const keepDefault = Math.exp(-HEAT.cooling * dt)
  for (let i = 0; i < n; i++) {
    const c = cooling ? cooling[i] : HEAT.cooling
    const keep = c === HEAT.cooling ? keepDefault : Math.exp(-c * dt)
    let t = clamp01(start[i] + delta[i]) * keep
    if (t < HEAT.snap) t = 0
    const pin = pins ? pins[i] : NO_PIN
    out[i] = Number.isFinite(pin) ? clamp01(pin) : t
  }
  return out
}

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

// ---------------------------------------------------------------------------
// Metal glow
// ---------------------------------------------------------------------------

export const GLOW = {
  /** No glow at or below this temperature. */
  from: 0.3,
  /** Full glow at this temperature. */
  to: 1,
  /** Emissive intensity at full glow. */
  max: 1.8,
} as const

/** Glow amount 0…1 (smoothstep from GLOW.from to GLOW.to). */
export function glowAmount(t: number): number {
  return t <= GLOW.from ? 0 : smoothstep(GLOW.from, GLOW.to, t)
}

/** Emissive intensity for a metal body at temperature `t`. */
export function glowIntensity(t: number): number {
  return glowAmount(t) * GLOW.max
}

// ---------------------------------------------------------------------------
// Ice melting
// ---------------------------------------------------------------------------

export const MELT = {
  /** Melting only progresses above this temperature. */
  threshold: 0.4,
  /** Progress per second per unit of temperature above the threshold. */
  rate: 0.5,
  /** Progress per shrink step (5 steps from 0 to 1). */
  stepSize: 0.2,
  /** Linear scale applied at each shrink step. */
  shrink: 0.85,
  steps: 5,
} as const

/** Melt progress gained over `dt` seconds at temperature `t` (never negative). */
export function meltGain(t: number, dt: number): number {
  return t > MELT.threshold ? (t - MELT.threshold) * MELT.rate * dt : 0
}

/** How many shrink steps a melt progress has earned (0…5). */
export function meltStepsFor(progress: number): number {
  // A hair of tolerance so 0.2 accumulated in floating point still counts as one step.
  return Math.min(MELT.steps, Math.floor(progress / MELT.stepSize + 1e-9))
}

// ---------------------------------------------------------------------------

const scratchBuffers: [Float64Array, Float64Array] = [new Float64Array(64), new Float64Array(64)]
function scratch(n: number, which: 0 | 1): Float64Array {
  if (scratchBuffers[which].length < n) scratchBuffers[which] = new Float64Array(Math.max(n, scratchBuffers[which].length * 2))
  return scratchBuffers[which]
}
