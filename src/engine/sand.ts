/**
 * Sand: a fixed pool of small particles, simulated on the CPU next to (not inside)
 * Rapier. One step per physics step, same dt, same gravity vector (the tremor's
 * horizontal shake included).
 *
 *  - Position based: each step predicts x* = x + v·dt, pushes grains out of the arena,
 *    the bodies and each other over a few Gauss-Seidel passes (with Coulomb friction on
 *    the slide), and takes the velocity from the displacement.
 *  - Particle ↔ particle: uniform grid of hash cells (one contact reach wide) with a
 *    linked list per cell; contact pairs gathered once per step. Between two awake
 *    grains the lower one (along gravity) takes less of the correction ("mass
 *    scaling"), so a pile carries its weight down in a few passes.
 *  - Particle ↔ body: signed distance in the body's local frame at its current pose;
 *    push out by the penetration; the inward part of the velocity relative to the body
 *    point is removed (restitution 0) and Coulomb friction acts on the tangential part,
 *    so a grain ends at v_body(point) + corrected v_rel (carried or pushed).
 *  - Two-way: whatever a body contact does to an awake grain's velocity (Δv) the body
 *    gets back as −m·Δv at the contact point, summed per body over the step (the engine
 *    applies the sum once, capped, through Rapier). A sleeping grain resting on top of
 *    an awake body adds its weight there instead.
 *  - Particle ↔ arena: the glass box (floor, four walls, ceiling) as six planes.
 *  - Sleep: a grain that moved slower than SAND.sleepSpeed for SAND.sleepSteps
 *    consecutive steps sleeps (skips integration, stays a fixed obstacle). Wake rules:
 *    moving bodies, removed or shrunk bodies, fast or drifting neighbours, global events.
 *  - The two hottest loops (gathering the contact pairs, the pair pass) run in a small
 *    WebAssembly kernel (sandKernel.c, built by scripts/build-sand-kernel.mjs) on the
 *    same arrays, which live in the kernel's memory; everything else is TypeScript.
 *
 * Pure: no three.js, no DOM. Typed arrays throughout; nothing allocates per step.
 */

import { SAND_KERNEL_WASM } from './sandKernel.ts'

/** The kernel's exports (see sandKernel.c). Addresses are byte offsets into its memory. */
interface SandKernel {
  memory: WebAssembly.Memory
  __heap_base: WebAssembly.Global
  sand_gather(
    qx: number, qy: number, qz: number, qox: number, qoy: number, qoz: number,
    qst: number, kKey: number, cStart: number, cEnd: number, rows: number, kAct: number,
    nLive: number, nAct: number, pairA: number, pairB: number, pairW: number, cap: number,
    reach2: number, d0: number, hScale: number, massSpread: number, upX: number, upY: number, upZ: number,
  ): number
  sand_solve_pairs(
    qx: number, qy: number, qz: number, qox: number, qoy: number, qoz: number, qst: number,
    pairA: number, pairB: number, pairW: number, nPairs: number, apart: number, d0: number, mu: number,
  ): void
}

/** Compiled once (2 KB, synchronously); every SandSim gets its own instance and memory. */
let kernelModule: WebAssembly.Module | null = null
function newKernel(): SandKernel {
  if (!kernelModule) kernelModule = new WebAssembly.Module(Uint8Array.from(atob(SAND_KERNEL_WASM), (c) => c.charCodeAt(0)))
  return new WebAssembly.Instance(kernelModule).exports as unknown as SandKernel
}

export const SAND = {
  cap: 2000,
  /** Particle radius (m). */
  radius: 0.06,
  /**
   * Coulomb friction between grains. Equal-sized grains that cannot roll already lock
   * into pockets, so a low value gives the 30–40° angle of repose (0.2 sits near 32°,
   * 0.23 near 35° and lets a pour come to rest sooner).
   */
  friction: 0.23,
  /** Coulomb friction against bodies and the arena. */
  bodyFriction: 0.7,
  /** Sleep after moving slower than this (m/s) … */
  sleepSpeed: 0.02,
  /**
   * … for this many consecutive physics steps (1/3 s). The sleep window is tuned down
   * from 30: with 30, a few grains creeping down a flank just above the sleep speed
   * could keep a pile awake for seconds before they slipped and stopped.
   */
  sleepSteps: 20,
  /** Speed for the sleep test is the displacement averaged with this weight per step. */
  sleepSmoothing: 0.25,
  /** A body faster than this (m/s linear or rad/s angular) wakes the sand around it. */
  wakeLinear: 0.05,
  wakeAngular: 0.1,
  /** Gauss-Seidel passes per step. */
  iterations: 2,
  /**
   * Mass scaling: in a contact between two awake grains the upper one (along gravity)
   * takes 0.5 + this × (height difference / one diameter) of the correction, so a pile
   * carries its weight down to the ground within a few passes instead of squashing.
   */
  massScaling: 0.45,
  /** Extra reach when gathering contacts, so a pass can catch pairs that close in. */
  contactMargin: 0.01,
  /** Corrections may speed a grain up to this (m/s) beyond its own or a carrying body's speed. */
  maxSeparationSpeed: 1,
  /**
   * Terminal speed (m/s). A grain moves at most ~1.25 radii per step, so it can never
   * step through a resting grain or a thin shard (no tunnelling, no sub-stepping).
   */
  maxSpeed: 4.5,
  /** Out of the arena by more than this (m): the particle is gone (back to the pool). */
  escapeMargin: 0.5,
  /** Mass of one grain (kg): what it hands a body it hits or rests on. */
  mass: 0.02,
  /**
   * A grain that falls asleep touching a body counts as resting on it (its weight goes
   * to the body while the body is awake) when the contact normal is within 60° of "up".
   */
  restCos: 0.5,
  /** A grain closing on a body faster than this (m/s) strikes it (see SandBody.ix). */
  impactSpeed: 0.5,
  /**
   * A sleeping grain an awake body has moved into by more than this (m) wakes, however
   * slowly the body moves (sand pushing a body can creep it below wakeLinear).
   */
  pierceSlop: 0.0005,
  /**
   * Jam check, once per this many steps awake (1 s): a grain still within jamDistance
   * of where it was a check ago is jammed (rattling in a gap that sleeping neighbours
   * or a body leave too small, so the sleep speed test never passes); jamSleeps jams in
   * a row put it to sleep where it is. (Waking its neighbours to make room instead
   * slowed every pile down: most jams are grains about to settle anyway.)
   */
  jamSteps: 60,
  jamDistance: 0.03,
  jamSleeps: 3,
} as const

/** Body shapes the sand understands (local frame, body origin = local origin). */
export const SandShape = {
  /** radius a */
  Sphere: 0,
  /** half extents (a, b, c), rounded edges of radius r (r = 0: a sharp box) */
  Box: 1,
  /** radius a, half height b, axis local Y */
  Cylinder: 2,
  /** sphere of radius a, keeping y ≥ 0 (the cut plane is local y = 0) */
  Hemisphere: 3,
  /** cylinder (radius a, half height b), keeping x ≥ 0 (the cut plane is local x = 0) */
  HalfCylinder: 4,
  /** convex hull: face planes (nx, ny, nz, d) with n·p ≤ d inside; box (a, b, c) past 32 planes */
  Hull: 5,
} as const
export type SandShape = (typeof SandShape)[keyof typeof SandShape]

/** A live body as the sand sees it this step (filled in by the engine, reused). */
export interface SandBody {
  shape: SandShape
  a: number
  b: number
  c: number
  r: number
  planes: Float32Array | null
  /** Pose (world). */
  px: number
  py: number
  pz: number
  qx: number
  qy: number
  qz: number
  qw: number
  /** Velocity (world): linear, angular. */
  vx: number
  vy: number
  vz: number
  wx: number
  wy: number
  wz: number
  /** World AABB. */
  minX: number
  minY: number
  minZ: number
  maxX: number
  maxY: number
  maxZ: number
  /** The engine's id for the body (resting grains remember it). */
  id: number
  /** Takes impulses from the grains: a dynamic body (not fixed, not kinematic). */
  coupled: boolean
  /** Asleep in the rigid-body solver: resting grains put no weight on it. */
  asleep: boolean
  /**
   * Out, written by each step (coupled bodies only): the impulse the awake grains'
   * contacts gave the body (N·s, world), Σ|J| over them and Σ|J|·point, so their
   * impulse-weighted contact point is (jpx, jpy, jpz) / jw …
   */
  jx: number
  jy: number
  jz: number
  jw: number
  jpx: number
  jpy: number
  jpz: number
  /**
   * … the part of J from grains striking it (closing faster than SAND.impactSpeed): all
   * that counts toward waking a sleeping body, since grains merely pressing on it are
   * load, and a sleeping body takes no load …
   */
  ix: number
  iy: number
  iz: number
  /** … the resting load of the sleeping grains on it, in the same form as J … */
  lx: number
  ly: number
  lz: number
  lw: number
  lpx: number
  lpy: number
  lpz: number
  /**
   * … and the awake grains touching it at the end of the step: Σm (kg), Σm·p and
   * Σm·|p|² (how strongly they follow the body, linearly and in rotation).
   */
  jm: number
  jmx: number
  jmy: number
  jmz: number
  jmr: number
}

export function makeSandBody(): SandBody {
  return {
    shape: SandShape.Sphere,
    a: 0,
    b: 0,
    c: 0,
    r: 0,
    planes: null,
    px: 0,
    py: 0,
    pz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
    id: -1,
    coupled: false,
    asleep: false,
    jx: 0,
    jy: 0,
    jz: 0,
    jw: 0,
    jpx: 0,
    jpy: 0,
    jpz: 0,
    ix: 0,
    iy: 0,
    iz: 0,
    lx: 0,
    ly: 0,
    lz: 0,
    lw: 0,
    lpx: 0,
    lpy: 0,
    lpz: 0,
    jm: 0,
    jmx: 0,
    jmy: 0,
    jmz: 0,
    jmr: 0,
  }
}

/** Interior of the arena box (the engine's ARENA). */
export interface SandArena {
  halfX: number
  halfZ: number
  height: number
}

export const FREE = 0
export const AWAKE = 1
export const ASLEEP = 2

/** Coarse body grid over the floor plan: 0.75 m cells. */
const BODY_CELL = 0.75
/** Hulls with more planes than this collide as their bounding box. */
export const MAX_HULL_PLANES = 32

export interface SandStats {
  cap: number
  count: number
  awake: number
  asleep: number
  peak: number
  spawned: number
  refused: number
  removed: number
  escaped: number
  sleeps: number
  /** Grains put to sleep by the jam check (see SAND.jamSteps). */
  jammed: number
  wakes: { body: number; removal: number; neighbour: number; drift: number; global: number }
  pairs: number
  bodyChecks: number
  steps: number
}

/** Signed distance + outward normal (local frame), written by `sdf`. */
const _sd = { d: 0, nx: 0, ny: 1, nz: 0 }

export class SandSim {
  readonly cap: number
  readonly radius: number
  /** Hash cell size: one contact reach (a diameter plus the margin). */
  readonly cell: number

  // Particle state (structure of arrays).
  readonly px: Float32Array
  readonly py: Float32Array
  readonly pz: Float32Array
  /** Position at the start of the step (render interpolation, moved-distance and sleep checks). */
  readonly sx: Float32Array
  readonly sy: Float32Array
  readonly sz: Float32Array
  /** Solver start position: the start, less any leftover overlap pre-stabilisation removed. */
  private readonly ox: Float32Array
  private readonly oy: Float32Array
  private readonly oz: Float32Array
  readonly vx: Float32Array
  readonly vy: Float32Array
  readonly vz: Float32Array
  /** Where the particle was when it last woke (drift wake). */
  private readonly wx: Float32Array
  private readonly wy: Float32Array
  private readonly wz: Float32Array
  readonly state: Uint8Array
  private readonly calm: Uint8Array
  /** 1: moved more than one radius last step → wake its 3×3×3 cells this step. */
  private readonly fast: Uint8Array
  /** 1: has not yet drifted a radius from where it woke; 2: just did; 0: done. */
  private readonly drift: Uint8Array
  /** Per-slot shade (render variety), fixed for the slot. */
  readonly shade: Float32Array
  /** Smoothed displacement per step (sleep test): jiggle in place averages out. */
  private readonly ex: Float32Array
  private readonly ey: Float32Array
  private readonly ez: Float32Array
  /** Jam check (SAND.jamSteps): where the grain was at the last check, steps since, jams in a row. */
  private readonly jx: Float32Array
  private readonly jy: Float32Array
  private readonly jz: Float32Array
  private readonly jt: Uint8Array
  private readonly jn: Uint8Array
  /** Last step's displacement: the sleep test averages two steps, so a two-step jiggle cancels. */
  private readonly mx1: Float32Array
  private readonly my1: Float32Array
  private readonly mz1: Float32Array

  private readonly free: Int32Array
  private freeTop: number
  /** Highest slot ever used + 1 (loops stop here). */
  private hi = 0
  private _count = 0
  private _awake = 0

  // Uniform grid of hash cells over the arena (plus the escape margin), one linked list
  // per cell. A border layer of cells keeps the ±1 neighbours in range.
  private readonly gnx: number
  private readonly gny: number
  private readonly gnz: number
  private readonly gx0: number
  private readonly gy0: number
  private readonly gz0: number
  private readonly head: Int32Array
  private readonly next: Int32Array
  /** Cell each slot was linked into (−1: not linked). */
  private readonly cellOf: Int32Array
  /** Offsets of the 27 cells around a cell. */
  private readonly ring: Int32Array
  /** Particles moved since the grid was built. */
  private gridDirty = true
  /** Particles flagged to wake their neighbours at the next step. */
  private pendingFast = 0

  // Contact pairs (i, j, share of the correction i takes) gathered once per step, in
  // the kernel's memory (lay.pairA, pairB, pairW): room for pairCap of them.
  private pairCap = 0
  private nPairs = 0
  // Particle ↔ body candidates (i, body index).
  private bcA: Int32Array
  /** Clean-up pass grains (packed indices, once each) and the marks that dedupe them. */
  private clK: Int32Array
  private readonly clMark: Uint8Array
  private bcB: Int32Array
  private nBc = 0
  // Packed, cell-sorted copy of the live particles for the solve (k = packed index).
  private kSlot: Int32Array
  private kTmp: Int32Array
  private kKey!: Int32Array
  /** Awake packed particles this step. */
  private kAct!: Int32Array
  private nAct = 0
  private nLive = 0
  private readonly keyOfSlot: Int32Array
  private readonly radix = new Int32Array(1024)
  /** Per hash cell: first packed index (−1: empty) and one past the last. */
  private cStart!: Int32Array
  private cEnd!: Int32Array
  /** Offsets of the nine (dy, dz) rows around a cell. */
  private rows!: Int32Array
  private qx!: Float64Array
  private qy!: Float64Array
  private qz!: Float64Array
  private qox!: Float64Array
  private qoy!: Float64Array
  private qoz!: Float64Array
  private qst!: Uint8Array
  /** Per packed index: the 1 mm direction two grains exactly on top of each other part along. */
  private apart!: Float64Array

  // The kernel, its memory, and where each of the arrays above lives in it (bytes).
  private readonly kern: SandKernel
  private readonly cells: number
  private top: number
  private readonly lay = { qx: 0, qy: 0, qz: 0, qox: 0, qoy: 0, qoz: 0, qst: 0, apart: 0, kKey: 0, kAct: 0, cStart: 0, cEnd: 0, rows: 0, pairA: 0, pairB: 0, pairW: 0 }
  /** Fastest body point touched this step (velocity limit after the solve). */
  private readonly qcarry: Float32Array
  /**
   * Per packed index: the body it touched this step with the normal most along "up"
   * (−1: none), that normal's up part, and the contact point (a grain falling asleep
   * there rests on that body).
   */
  private readonly qtb: Int32Array
  private readonly qtu: Float32Array
  private readonly qtx: Float32Array
  private readonly qty: Float32Array
  private readonly qtz: Float32Array
  /** Per slot, while asleep: the id of the body it rests on (−1: none) and the contact point. */
  private readonly rest: Int32Array
  private readonly restX: Float32Array
  private readonly restY: Float32Array
  private readonly restZ: Float32Array
  /** Coupled, awake bodies this step: id → index (resting loads). */
  private readonly awakeById = new Map<number, number>()
  /**
   * Two-way coupling. Off: grains still collide with the bodies but never push them
   * back (the benchmark's A/B switch).
   */
  couple = true
  /** Coupling this step (switched on, and some body takes impulses). */
  private coupleOn = false
  /** The last body pass of the step (each grain–body contact counts its mass once). */
  private lastPass = false
  /** Friction against bodies and the glass (0 in the clean-up passes). */
  private mu: number = SAND.bodyFriction

  // Coarse body grid (floor plan).
  private readonly bgN: number
  private readonly bgStart: Int32Array
  private bgItems: Int32Array
  private readonly bgCount: Int32Array

  private readonly arena: SandArena
  private readonly st: SandStats
  /** Pending wake boxes (removed / shrunk bodies), processed at the next step. */
  private wakeBoxes: number[] = []
  private wakeAllPending = false
  /** This step's dt and unit "up" (against gravity; zero in Zero-G), read by the solvers. */
  private dt = 1 / 60
  private upX = 0
  private upY = 1
  private upZ = 0

  /** Live bodies for this step (set by the engine). */
  bodies: SandBody[] = []
  nBodies = 0

  constructor(arena: SandArena, cap: number = SAND.cap, radius: number = SAND.radius) {
    this.cap = cap
    this.radius = radius
    this.cell = 2 * radius + SAND.contactMargin
    this.arena = arena
    const f = () => new Float32Array(cap)
    this.px = f()
    this.py = f()
    this.pz = f()
    this.sx = f()
    this.sy = f()
    this.sz = f()
    this.ox = f()
    this.oy = f()
    this.oz = f()
    this.vx = f()
    this.vy = f()
    this.vz = f()
    this.wx = f()
    this.wy = f()
    this.wz = f()
    this.shade = f()
    this.ex = f()
    this.mx1 = f()
    this.my1 = f()
    this.mz1 = f()
    this.ey = f()
    this.ez = f()
    this.qcarry = f()
    this.qtu = f()
    this.qtx = f()
    this.qty = f()
    this.qtz = f()
    this.restX = f()
    this.restY = f()
    this.restZ = f()
    this.qtb = new Int32Array(cap).fill(-1)
    this.rest = new Int32Array(cap).fill(-1)
    this.kSlot = new Int32Array(cap)
    this.kTmp = new Int32Array(cap)
    this.keyOfSlot = new Int32Array(cap)
    this.state = new Uint8Array(cap)
    this.calm = new Uint8Array(cap)
    this.fast = new Uint8Array(cap)
    this.drift = new Uint8Array(cap)
    this.jx = new Float32Array(cap)
    this.jy = new Float32Array(cap)
    this.jz = new Float32Array(cap)
    this.jt = new Uint8Array(cap)
    this.jn = new Uint8Array(cap)
    this.free = new Int32Array(cap)
    for (let i = 0; i < cap; i++) {
      this.free[i] = cap - 1 - i // pop order 0, 1, 2 …
      // Golden-ratio sequence: an even spread of shades with no visible pattern.
      this.shade[i] = (i * 0.6180339887) % 1
    }
    this.freeTop = cap
    // Grid: the arena plus the escape margin, plus one border cell each side.
    const pad = SAND.escapeMargin + this.cell
    this.gx0 = -arena.halfX - pad
    this.gy0 = -pad
    this.gz0 = -arena.halfZ - pad
    this.gnx = Math.ceil((2 * arena.halfX + 2 * pad) / this.cell) + 2
    this.gny = Math.ceil((arena.height + 2 * pad) / this.cell) + 2
    this.gnz = Math.ceil((2 * arena.halfZ + 2 * pad) / this.cell) + 2
    const cells = this.gnx * this.gny * this.gnz
    if (cells >= 1 << 20) throw new Error('sand: arena too large for the hash grid')
    this.head = new Int32Array(cells).fill(-1)
    // The kernel's memory: the packed particles, the cell ranges and the pairs.
    this.kern = newKernel()
    this.cells = cells
    this.top = this.kern.__heap_base.value
    const L = this.lay
    L.qx = this.alloc(cap * 8)
    L.qy = this.alloc(cap * 8)
    L.qz = this.alloc(cap * 8)
    L.qox = this.alloc(cap * 8)
    L.qoy = this.alloc(cap * 8)
    L.qoz = this.alloc(cap * 8)
    L.apart = this.alloc(cap * 24)
    L.qst = this.alloc(cap)
    L.kKey = this.alloc(cap * 4)
    L.kAct = this.alloc(cap * 4)
    L.cStart = this.alloc(cells * 4)
    L.cEnd = this.alloc(cells * 4)
    L.rows = this.alloc(9 * 4)
    this.reservePairs(cap * 8)
    this.cStart.fill(-1)
    for (let dz = -1, k = 0; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) this.rows[k++] = this.gnx * (dy + this.gny * dz)
    for (let i = 0; i < cap; i++) {
      const a = (i * 2.399963) % (Math.PI * 2)
      this.apart[3 * i] = Math.cos(a) * 1e-3
      this.apart[3 * i + 1] = 1e-3
      this.apart[3 * i + 2] = Math.sin(a) * 1e-3
    }
    this.next = new Int32Array(cap)
    this.cellOf = new Int32Array(cap).fill(-1)
    this.ring = new Int32Array(27)
    let k = 0
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) this.ring[k++] = dx + this.gnx * (dy + this.gny * dz)
    this.bcA = new Int32Array(cap * 2)
    this.clK = new Int32Array(cap * 2)
    this.clMark = new Uint8Array(cap)
    this.bcB = new Int32Array(cap * 2)
    this.bgN = Math.ceil((2 * Math.max(arena.halfX, arena.halfZ) + 2) / BODY_CELL)
    this.bgStart = new Int32Array(this.bgN * this.bgN + 1)
    this.bgCount = new Int32Array(this.bgN * this.bgN)
    this.bgItems = new Int32Array(1024)
    this.st = {
      cap,
      count: 0,
      awake: 0,
      asleep: 0,
      peak: 0,
      spawned: 0,
      refused: 0,
      removed: 0,
      escaped: 0,
      sleeps: 0,
      jammed: 0,
      wakes: { body: 0, removal: 0, neighbour: 0, drift: 0, global: 0 },
      pairs: 0,
      bodyChecks: 0,
      steps: 0,
    }
  }

  /** Room for `bytes` in the kernel's memory (8-byte aligned); its address. */
  private alloc(bytes: number): number {
    const at = (this.top + 7) & ~7
    this.top = at + bytes
    return at
  }

  /**
   * Room for `n` contact pairs (new arrays at the top of the kernel's memory; pairs do
   * not outlive a step), growing the memory if needed and binding every view afresh
   * (growing detaches the old ones).
   */
  private reservePairs(n: number): void {
    const L = this.lay
    this.pairCap = n
    L.pairA = this.alloc(n * 4)
    L.pairB = this.alloc(n * 4)
    L.pairW = this.alloc(n * 4)
    const mem = this.kern.memory
    const short = this.top - mem.buffer.byteLength
    if (short > 0) mem.grow(Math.ceil(short / 65536))
    const b = mem.buffer
    const cap = this.cap
    this.qx = new Float64Array(b, L.qx, cap)
    this.qy = new Float64Array(b, L.qy, cap)
    this.qz = new Float64Array(b, L.qz, cap)
    this.qox = new Float64Array(b, L.qox, cap)
    this.qoy = new Float64Array(b, L.qoy, cap)
    this.qoz = new Float64Array(b, L.qoz, cap)
    this.apart = new Float64Array(b, L.apart, cap * 3)
    this.qst = new Uint8Array(b, L.qst, cap)
    this.kKey = new Int32Array(b, L.kKey, cap)
    this.kAct = new Int32Array(b, L.kAct, cap)
    this.cStart = new Int32Array(b, L.cStart, this.cells)
    this.cEnd = new Int32Array(b, L.cEnd, this.cells)
    this.rows = new Int32Array(b, L.rows, 9)
  }

  get count(): number {
    return this._count
  }
  get awake(): number {
    return this._awake
  }
  get full(): boolean {
    return this.freeTop === 0
  }
  /** Slots in use run below this index. */
  get highWater(): number {
    return this.hi
  }
  /** Steps that did any work (a settled pile with nothing moving costs no step). */
  get stepsRun(): number {
    return this.st.steps
  }

  get stats(): SandStats {
    const s = this.st
    s.count = this._count
    s.awake = this._awake
    s.asleep = this._count - this._awake
    return { ...s, wakes: { ...s.wakes } }
  }

  resetStats(): void {
    const s = this.st
    s.peak = this._count
    s.spawned = s.refused = s.removed = s.escaped = s.sleeps = s.jammed = 0
    s.wakes = { body: 0, removal: 0, neighbour: 0, drift: 0, global: 0 }
    s.pairs = s.bodyChecks = s.steps = 0
  }

  /** Add an awake particle; −1 when the pool is full (nothing is ever recycled). */
  spawn(x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): number {
    if (this.freeTop === 0) {
      this.st.refused++
      return -1
    }
    const i = this.free[--this.freeTop]
    this.px[i] = this.ox[i] = this.sx[i] = this.wx[i] = this.jx[i] = x
    this.py[i] = this.oy[i] = this.sy[i] = this.wy[i] = this.jy[i] = y
    this.pz[i] = this.oz[i] = this.sz[i] = this.wz[i] = this.jz[i] = z
    this.jt[i] = this.jn[i] = 0
    this.vx[i] = vx
    this.vy[i] = vy
    this.vz[i] = vz
    this.state[i] = AWAKE
    this.calm[i] = 0
    this.fast[i] = 0
    this.drift[i] = 1
    this.ex[i] = this.ey[i] = this.ez[i] = 0
    this.mx1[i] = this.my1[i] = this.mz1[i] = 0
    this.rest[i] = -1
    if (i >= this.hi) this.hi = i + 1
    this._count++
    this._awake++
    this.gridDirty = true
    this.st.spawned++
    if (this._count > this.st.peak) this.st.peak = this._count
    return i
  }

  /** Return a particle to the pool. */
  remove(i: number): void {
    const s = this.state[i]
    if (s === FREE) return
    if (s === AWAKE) this._awake--
    this.state[i] = FREE
    this.rest[i] = -1
    this._count--
    this.free[this.freeTop++] = i
    this.st.removed++
    if (this.fast[i]) {
      this.fast[i] = 0
      this.pendingFast--
    }
    this.gridDirty = true
    // (hi only shrinks in rebuildGrid, which must still unlink this slot's cell.)
  }

  /** Every particle gone (Clear All, Puzzle entry, scene load). */
  clear(): void {
    this.state.fill(FREE)
    this.rest.fill(-1)
    this.freeTop = this.cap
    for (let i = 0; i < this.cap; i++) this.free[i] = this.cap - 1 - i
    this.head.fill(-1)
    this.cellOf.fill(-1)
    for (let k = 0; k < this.nLive; k++) this.cStart[this.kKey[k]] = -1
    this.nLive = 0
    this.hi = 0
    this._count = 0
    this._awake = 0
    this.nPairs = this.nBc = this.nAct = 0
    this.fast.fill(0)
    this.pendingFast = 0
    this.wakeBoxes.length = 0
    this.wakeAllPending = false
    this.gridDirty = true
  }

  /** Gravity change, tremor start, Freeze release: everything wakes (at the next step). */
  wakeAll(): void {
    if (this._count > this._awake) this.wakeAllPending = true
  }

  /** A body went away or shrank: wake the sand in hash cells overlapping this box. */
  wakeBox(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): void {
    if (this._count === this._awake) return
    this.wakeBoxes.push(minX, minY, minZ, maxX, maxY, maxZ)
  }

  /**
   * Tremor bounce: grains within `band` of the down surface (`up` = +1: the floor,
   * −1: the ceiling) wake and get a vertical kick of `dv` (×0.7–1.3 each), as bodies do.
   */
  bounce(up: number, band: number, dv: number): void {
    const h = this.arena.height
    for (let i = 0; i < this.hi; i++) {
      const s = this.state[i]
      if (s === FREE) continue
      const y = this.py[i]
      if (up > 0 ? y > band : y < h - band) continue
      if (s === ASLEEP) {
        this.wake(i)
        this.st.wakes.global++
      }
      this.vy[i] += up * dv * (0.7 + Math.random() * 0.6)
    }
  }

  /** Hash cell coordinates of a world point (clamped inside the grid's border). */
  cellX(x: number): number {
    const c = Math.floor((x - this.gx0) / this.cell)
    return c >= 1 ? (c <= this.gnx - 2 ? c : this.gnx - 2) : 1
  }
  cellY(y: number): number {
    const c = Math.floor((y - this.gy0) / this.cell)
    return c >= 1 ? (c <= this.gny - 2 ? c : this.gny - 2) : 1
  }
  cellZ(z: number): number {
    const c = Math.floor((z - this.gz0) / this.cell)
    return c >= 1 ? (c <= this.gnz - 2 ? c : this.gnz - 2) : 1
  }

  private wake(i: number): void {
    if (this.state[i] !== ASLEEP) return
    this.state[i] = AWAKE
    this.calm[i] = 0
    this.drift[i] = 1
    this.ex[i] = this.ey[i] = this.ez[i] = 0
    this.mx1[i] = this.my1[i] = this.mz1[i] = 0
    this.rest[i] = -1
    this.wx[i] = this.jx[i] = this.px[i]
    this.wy[i] = this.jy[i] = this.py[i]
    this.wz[i] = this.jz[i] = this.pz[i]
    this.jt[i] = this.jn[i] = 0
    this._awake++
  }

  /** Re-link every live particle into its cell (O(n)). */
  private rebuildGrid(): void {
    const { head, next, cellOf, state, px, py, pz } = this
    for (let i = 0; i < this.hi; i++) {
      const c = cellOf[i]
      if (c >= 0) {
        head[c] = -1
        cellOf[i] = -1
      }
    }
    while (this.hi > 0 && state[this.hi - 1] === FREE) this.hi--
    const nx = this.gnx
    const nxy = nx * this.gny
    for (let i = this.hi - 1; i >= 0; i--) {
      if (state[i] === FREE) continue
      const c = this.cellX(px[i]) + nx * this.cellY(py[i]) + nxy * this.cellZ(pz[i])
      next[i] = head[c]
      head[c] = i
      cellOf[i] = c
    }
    this.gridDirty = false
  }

  /** Wake every sleeping particle in hash cells overlapping the box. Returns how many woke. */
  private wakeCells(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number {
    const x0 = this.cellX(minX)
    const x1 = this.cellX(maxX)
    const y0 = this.cellY(minY)
    const y1 = this.cellY(maxY)
    const z0 = this.cellZ(minZ)
    const z1 = this.cellZ(maxZ)
    const { head, next, state } = this
    const nx = this.gnx
    const nxy = nx * this.gny
    let n = 0
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > this.hi) {
      // A big box: cheaper to test each particle's cell.
      for (let i = 0; i < this.hi; i++) {
        if (state[i] !== ASLEEP) continue
        const c = this.cellOf[i]
        const iz = Math.floor(c / nxy)
        const iy = Math.floor((c - iz * nxy) / nx)
        const ix = c - iz * nxy - iy * nx
        if (ix < x0 || ix > x1 || iy < y0 || iy > y1 || iz < z0 || iz > z1) continue
        this.wake(i)
        n++
      }
      return n
    }
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        let c = x0 + nx * y + nxy * z
        for (let x = x0; x <= x1; x++, c++) {
          for (let j = head[c]; j >= 0; j = next[j]) {
            if (state[j] !== ASLEEP) continue
            this.wake(j)
            n++
          }
        }
      }
    }
    return n
  }

  /** Wake the sleeping particles in the 3×3×3 cells around particle i's cell. */
  private wakeAround(i: number): number {
    const c = this.cellOf[i]
    if (c < 0) return 0
    const { head, next, state, ring } = this
    let n = 0
    for (let k = 0; k < 27; k++) {
      for (let j = head[c + ring[k]]; j >= 0; j = next[j]) {
        if (state[j] !== ASLEEP) continue
        this.wake(j)
        n++
      }
    }
    return n
  }

  /**
   * Wake the sleeping grains that an awake body overlaps by more than SAND.pierceSlop
   * (hash cells around its box; the body's own distance function), and the grains in
   * the cells around each. Returns how many woke.
   */
  private wakePierced(): number {
    let n = 0
    const lim = this.radius - SAND.pierceSlop
    const pad = this.radius
    const { head, next, state, px, py, pz } = this
    const nx = this.gnx
    const nxy = nx * this.gny
    const sd = _sd
    for (let k = 0; k < this.nBodies; k++) {
      const b = this.bodies[k]
      if (b.asleep) continue
      if (this.gridDirty) this.rebuildGrid()
      const x0 = this.cellX(b.minX - pad)
      const x1 = this.cellX(b.maxX + pad)
      const y0 = this.cellY(b.minY - pad)
      const y1 = this.cellY(b.maxY + pad)
      const z0 = this.cellZ(b.minZ - pad)
      const z1 = this.cellZ(b.maxZ + pad)
      for (let z = z0; z <= z1; z++) {
        for (let y = y0; y <= y1; y++) {
          let c = x0 + nx * y + nxy * z
          for (let x = x0; x <= x1; x++, c++) {
            for (let j = head[c]; j >= 0; j = next[j]) {
              if (state[j] !== ASLEEP) continue
              bodyDistance(b, px[j], py[j], pz[j], sd)
              if (sd.d >= lim) continue
              // With its neighbours, so it is not squeezed between the body and grains
              // that cannot move.
              this.wake(j)
              n += 1 + this.wakeAround(j)
            }
          }
        }
      }
    }
    return n
  }

  private rebuildBodyGrid(): void {
    const n = this.bgN
    const half = (n * BODY_CELL) / 2
    const { bgCount, bgStart } = this
    bgCount.fill(0)
    const pad = this.radius + SAND.contactMargin
    let total = 0
    for (let k = 0; k < this.nBodies; k++) {
      const b = this.bodies[k]
      const x0 = Math.max(0, Math.floor((b.minX - pad + half) / BODY_CELL))
      const x1 = Math.min(n - 1, Math.floor((b.maxX + pad + half) / BODY_CELL))
      const z0 = Math.max(0, Math.floor((b.minZ - pad + half) / BODY_CELL))
      const z1 = Math.min(n - 1, Math.floor((b.maxZ + pad + half) / BODY_CELL))
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          bgCount[z * n + x]++
          total++
        }
    }
    if (this.bgItems.length < total) this.bgItems = new Int32Array(total * 2)
    bgStart[0] = 0
    for (let c = 0; c < n * n; c++) bgStart[c + 1] = bgStart[c] + bgCount[c]
    bgCount.fill(0)
    for (let k = 0; k < this.nBodies; k++) {
      const b = this.bodies[k]
      const x0 = Math.max(0, Math.floor((b.minX - pad + half) / BODY_CELL))
      const x1 = Math.min(n - 1, Math.floor((b.maxX + pad + half) / BODY_CELL))
      const z0 = Math.max(0, Math.floor((b.minZ - pad + half) / BODY_CELL))
      const z1 = Math.min(n - 1, Math.floor((b.maxZ + pad + half) / BODY_CELL))
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const c = z * n + x
          this.bgItems[bgStart[c] + bgCount[c]++] = k
        }
    }
  }

  private bodyCellOf(x: number, z: number): number {
    const n = this.bgN
    const half = (n * BODY_CELL) / 2
    const gx = Math.floor((x + half) / BODY_CELL)
    const gz = Math.floor((z + half) / BODY_CELL)
    if (!(gx >= 0 && gz >= 0 && gx < n && gz < n)) return -1
    return gz * n + gx
  }

  /**
   * One physics step. Gravity is the full vector (tremor shake included).
   * Returns the number of awake particles after the step.
   */
  step(dt: number, gx: number, gy: number, gz: number): number {
    this.beginCoupling(dt, gx, gy, gz)
    if (this._count === 0) return 0
    const r = this.radius
    const st = this.st
    const wl2 = SAND.wakeLinear * SAND.wakeLinear
    const wa2 = SAND.wakeAngular * SAND.wakeAngular

    // Is any body moving fast enough to wake sand?
    let moving = false
    if (this._awake < this._count) {
      for (let k = 0; k < this.nBodies; k++) {
        const b = this.bodies[k]
        if (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz > wl2 || b.wx * b.wx + b.wy * b.wy + b.wz * b.wz > wa2) {
          moving = true
          break
        }
      }
    }
    // Sleeping grains an awake body has crept into wake (see SAND.pierceSlop).
    if (this._awake < this._count && !this.wakeAllPending) st.wakes.body += this.wakePierced()
    if (this._awake === 0 && !moving && !this.wakeAllPending && this.wakeBoxes.length === 0 && this.pendingFast === 0) return 0
    st.steps++
    this.dt = dt
    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz)
    this.upX = gl > 1e-3 ? -gx / gl : 0
    this.upY = gl > 1e-3 ? -gy / gl : 0
    this.upZ = gl > 1e-3 ? -gz / gl : 0
    const { px, py, pz, ox, oy, oz, sx, sy, sz, vx, vy, vz, state } = this

    // 1. Wakes: global, removed / shrunk bodies, moving bodies, fast or drifting neighbours.
    if (this.wakeAllPending) {
      this.wakeAllPending = false
      for (let i = 0; i < this.hi; i++) {
        if (state[i] === ASLEEP) {
          this.wake(i)
          st.wakes.global++
        }
      }
      this.wakeBoxes.length = 0
    }
    if (this._awake < this._count && (this.wakeBoxes.length || moving || this.pendingFast > 0)) {
      if (this.gridDirty) this.rebuildGrid()
      const w = this.wakeBoxes
      for (let k = 0; k < w.length; k += 6) st.wakes.removal += this.wakeCells(w[k], w[k + 1], w[k + 2], w[k + 3], w[k + 4], w[k + 5])
      if (moving) {
        const pad = 2 * r
        for (let k = 0; k < this.nBodies; k++) {
          const b = this.bodies[k]
          if (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz <= wl2 && b.wx * b.wx + b.wy * b.wy + b.wz * b.wz <= wa2) continue
          st.wakes.body += this.wakeCells(b.minX - pad, b.minY - pad, b.minZ - pad, b.maxX + pad, b.maxY + pad, b.maxZ + pad)
        }
      }
      // One ring per step: the 3×3×3 cells around each flagged particle.
      if (this.pendingFast > 0) {
        for (let i = 0; i < this.hi; i++) {
          if (!this.fast[i] || state[i] === FREE) continue
          const n = this.wakeAround(i)
          if (this.drift[i] === 2) st.wakes.drift += n
          else st.wakes.neighbour += n
        }
      }
    }
    this.wakeBoxes.length = 0
    if (this.pendingFast > 0) {
      for (let i = 0; i < this.hi; i++) {
        if (!this.fast[i]) continue
        this.fast[i] = 0
        if (this.drift[i] === 2) this.drift[i] = 0
      }
      this.pendingFast = 0
    }

    if (this._awake === 0) return 0

    // 2. Integrate the awake particles (symplectic Euler, terminal speed).
    const maxV2 = SAND.maxSpeed * SAND.maxSpeed
    for (let i = 0; i < this.hi; i++) {
      if (state[i] !== AWAKE) continue
      sx[i] = ox[i] = px[i]
      sy[i] = oy[i] = py[i]
      sz[i] = oz[i] = pz[i]
      let ux = vx[i] + gx * dt
      let uy = vy[i] + gy * dt
      let uz = vz[i] + gz * dt
      const u2 = ux * ux + uy * uy + uz * uz
      if (u2 > maxV2) {
        const k = SAND.maxSpeed / Math.sqrt(u2)
        ux *= k
        uy *= k
        uz *= k
      }
      vx[i] = ux
      vy[i] = uy
      vz[i] = uz
      px[i] += ux * dt
      py[i] += uy * dt
      pz[i] += uz * dt
    }

    // 3. Pack every live particle in cell order (cache-friendly solve); gather contact
    //    pairs and body candidates.
    this.pack()
    this.gatherPairs()
    this.preStabilize()
    if (this.nBodies > 0) {
      this.rebuildBodyGrid()
      this.gatherBodyCandidates()
    } else this.nBc = 0
    st.pairs += this.nPairs
    st.bodyChecks += this.nBc

    // 4. Gauss-Seidel passes: arena, bodies, particle pairs; then the arena and the
    //    bodies once more so no grain ends a step inside solid geometry.
    for (let it = 0; it < SAND.iterations; it++) {
      this.solveArena()
      this.solveBodies()
      this.solvePairs()
    }
    this.solveArena()
    this.lastPass = true
    this.solveBodies()
    this.lastPass = false
    // Then three times out of the bodies and the glass along the normals only (no
    // friction, no impulse): a grain wedged between two surfaces must not end the step
    // inside one because the other's friction dragged it back. Only grains near a body
    // can have been moved since the last arena pass.
    if (this.nBc > 0) {
      const nCl = this.cleanupList()
      this.mu = 0
      for (let it = 0; it < 3; it++) {
        this.solveBodies(true)
        this.solveArena(this.clK, nCl)
      }
      this.mu = SAND.bodyFriction
    }
    this.gridDirty = true

    // 5. Unpack; velocities, sleep, fast / drift flags, escapes.
    const sleep2 = SAND.sleepSpeed * SAND.sleepSpeed
    const invDt = 1 / dt
    const r2 = r * r
    const { halfX, halfZ, height } = this.arena
    const esc = SAND.escapeMargin
    const { wx, wy, wz, ex, ey, ez, kAct, kSlot, qx, qy, qz, qox, qoy, qoz, qcarry } = this
    const smooth = SAND.sleepSmoothing
    const { jx, jy, jz, jt, jn } = this
    const jam2 = SAND.jamDistance * SAND.jamDistance
    for (let a = 0; a < this.nAct; a++) {
      const k = kAct[a]
      const i = kSlot[k]
      const x = qx[k]
      const y = qy[k]
      const z = qz[k]
      px[i] = x
      py[i] = y
      pz[i] = z
      if (!(Math.abs(x) <= halfX + esc && Math.abs(z) <= halfZ + esc && y >= -esc && y <= height + esc)) {
        // Fell out of the arena (or a NaN): back to the pool.
        this.remove(i)
        st.escaped++
        continue
      }
      // Moved this step (from where it really started).
      const mx = x - sx[i]
      const my = y - sy[i]
      const mz = z - sz[i]
      const m2 = mx * mx + my * my + mz * mz
      if (m2 > r2) {
        this.fast[i] = 1
        this.pendingFast++
      } else if (this.drift[i] === 1) {
        // Drifted a radius from where it woke (once per wake): its old neighbours may
        // have been resting on it.
        const ex = x - wx[i]
        const ey = y - wy[i]
        const ez = z - wz[i]
        if (ex * ex + ey * ey + ez * ez > r2) {
          this.fast[i] = 1
          this.drift[i] = 2
          this.pendingFast++
        }
      }
      // Velocity from the solver's displacement (leftover overlap removed by the
      // pre-stabilisation does not count). Corrections may slow a grain but only speed
      // it up to what it had, what a touching body carries, or a gentle separation: a
      // deep overlap untangles without flinging grains about.
      let ux = (x - qox[k]) * invDt
      let uy = (y - qoy[k]) * invDt
      let uz = (z - qoz[k]) * invDt
      const u2 = ux * ux + uy * uy + uz * uz
      let lim = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i] + vz[i] * vz[i])
      if (qcarry[k] > lim) lim = qcarry[k]
      if (SAND.maxSeparationSpeed > lim) lim = SAND.maxSeparationSpeed
      if (u2 > lim * lim) {
        const f = lim / Math.sqrt(u2)
        ux *= f
        uy *= f
        uz *= f
      }
      vx[i] = ux
      vy[i] = uy
      vz[i] = uz
      // Speed for sleeping: how far it actually went, smoothed over a few steps. A grain
      // wedged between neighbours (or a body) it cannot satisfy all at once may keep a
      // solver velocity, or rock by a millimetre, while going nowhere. The average of
      // this step's and last step's displacement goes in, so rocking back and forth
      // every other step cancels out exactly.
      const { mx1, my1, mz1 } = this
      const ax = (ex[i] += ((mx + mx1[i]) * 0.5 - ex[i]) * smooth)
      const ay = (ey[i] += ((my + my1[i]) * 0.5 - ey[i]) * smooth)
      const az = (ez[i] += ((mz + mz1[i]) * 0.5 - ez[i]) * smooth)
      mx1[i] = mx
      my1[i] = my
      mz1[i] = mz
      let sleepNow = false
      if ((ax * ax + ay * ay + az * az) * invDt * invDt < sleep2) {
        if (++this.calm[i] >= SAND.sleepSteps) sleepNow = true
      } else this.calm[i] = 0
      if (!sleepNow && ++jt[i] >= SAND.jamSteps) {
        // Jam check (see SAND.jamSteps).
        jt[i] = 0
        const dx = x - jx[i]
        const dy = y - jy[i]
        const dz = z - jz[i]
        if (dx * dx + dy * dy + dz * dz < jam2) {
          if (++jn[i] >= SAND.jamSleeps) {
            sleepNow = true
            st.jammed++
          }
        } else jn[i] = 0
        jx[i] = x
        jy[i] = y
        jz[i] = z
      }
      if (sleepNow) {
        state[i] = ASLEEP
        // Resting on a body (touching it from above this step)?
        const tb = this.qtb[k]
        if (tb >= 0 && this.qtu[k] > SAND.restCos) {
          this.rest[i] = this.bodies[tb].id
          this.restX[i] = this.qtx[k]
          this.restY[i] = this.qty[k]
          this.restZ[i] = this.qtz[k]
        }
        vx[i] = vy[i] = vz[i] = 0
        sx[i] = ox[i] = x
        sy[i] = oy[i] = y
        sz[i] = oz[i] = z
        this._awake--
        st.sleeps++
      }
    }
    return this._awake
  }

  /**
   * Copy every live particle into the packed arrays, sorted by hash cell (LSD radix
   * sort on the cell key), and note each occupied cell's range. Neighbouring cells
   * along x are then adjacent in memory, so a 3 × 3 × 3 neighbourhood is nine
   * contiguous runs.
   */
  private pack(): void {
    const { state, px, py, pz, ox, oy, oz, keyOfSlot, radix, cStart, cEnd } = this
    let kKey = this.kKey
    for (let k = 0; k < this.nLive; k++) cStart[kKey[k]] = -1
    const nx = this.gnx
    const nxy = nx * this.gny
    let unsorted = this.kTmp
    let n = 0
    for (let i = 0; i < this.hi; i++) {
      if (state[i] === FREE) continue
      keyOfSlot[i] = this.cellX(px[i]) + nx * this.cellY(py[i]) + nxy * this.cellZ(pz[i])
      unsorted[n++] = i
    }
    // Two 10-bit passes (keys < 2^20).
    let sorted = this.kSlot
    for (let pass = 0; pass < 2; pass++) {
      const shift = pass * 10
      radix.fill(0)
      for (let a = 0; a < n; a++) radix[(keyOfSlot[unsorted[a]] >> shift) & 1023]++
      let sum = 0
      for (let b = 0; b < 1024; b++) {
        const c = radix[b]
        radix[b] = sum
        sum += c
      }
      for (let a = 0; a < n; a++) {
        const i = unsorted[a]
        sorted[radix[(keyOfSlot[i] >> shift) & 1023]++] = i
      }
      const t = unsorted
      unsorted = sorted
      sorted = t
    }
    // After the two passes the result is where the scan started (kTmp): swap the names.
    const kSlot = unsorted
    this.kTmp = this.kSlot
    this.kSlot = kSlot
    const { qx, qy, qz, qox, qoy, qoz, qst, qcarry, kAct } = this
    kKey = this.kKey
    let prev = -1
    let nAct = 0
    for (let k = 0; k < n; k++) {
      const i = kSlot[k]
      const key = keyOfSlot[i]
      kKey[k] = key
      if (key !== prev) {
        cStart[key] = k
        if (prev >= 0) cEnd[prev] = k
        prev = key
      }
      qx[k] = px[i]
      qy[k] = py[i]
      qz[k] = pz[i]
      qox[k] = ox[i]
      qoy[k] = oy[i]
      qoz[k] = oz[i]
      const s = state[i]
      qst[k] = s
      qcarry[k] = 0
      this.qtb[k] = -1
      if (s === AWAKE) kAct[nAct++] = k
    }
    if (prev >= 0) cEnd[prev] = n
    this.nLive = n
    this.nAct = nAct
  }

  /**
   * Contact pairs within reach (in the kernel, sand_gather). Each pair stores (i, j,
   * share of the correction i takes): i is always awake; j may sleep (then i takes all
   * of it); between awake grains the share goes by height along gravity (mass scaling).
   * Leftover overlap at the start positions is pre-stabilised as each pair is found.
   *
   * Mostly awake: every grain scans the forward half of its neighbourhood (its own run
   * after itself, then the four rows ahead), visiting each pair once. Mostly asleep:
   * only the awake grains scan, all nine rows.
   */
  private gatherPairs(): void {
    const L = this.lay
    const reach = 2 * this.radius + SAND.contactMargin
    const n = this.kern.sand_gather(
      L.qx, L.qy, L.qz, L.qox, L.qoy, L.qoz, L.qst, L.kKey, L.cStart, L.cEnd, L.rows, L.kAct,
      this.nLive, this.nAct, L.pairA, L.pairB, L.pairW, this.pairCap,
      reach * reach, 2 * this.radius, 1 / (2 * this.radius), SAND.massScaling, this.upX, this.upY, this.upZ,
    )
    this.nPairs = n < this.pairCap ? n : this.pairCap
    // More pairs than room (a burst of grains in one spot): those past it wait a step.
    if (n > this.pairCap) this.reservePairs(Math.ceil(n * 1.5))
  }

  /**
   * Pre-stabilisation: overlap left over from earlier steps (passes that did not fully
   * converge, a burst of spawns) is pushed apart at the start positions, moving both
   * the start and the predicted position, so it never turns into velocity. Without it
   * the leftover jiggle acts like a shaker table and piles slowly slump flat. The
   * overlap itself is resolved in gatherPairs as each pair is found (one pass over the
   * contacts instead of two); this keeps every start inside the glass afterwards.
   */
  private preStabilize(): void {
    const { qx, qy, qz, qox, qoy, qoz } = this
    // Never pre-stabilise a grain into the glass: that would come back out as velocity.
    const r = this.radius
    const { halfX, halfZ, height } = this.arena
    const hx = halfX - r
    const hz = halfZ - r
    const hiY = height - r
    const kAct = this.kAct
    for (let a = 0; a < this.nAct; a++) {
      const k = kAct[a]
      let e = 0
      if (qoy[k] < r) e = r - qoy[k]
      else if (qoy[k] > hiY) e = hiY - qoy[k]
      qoy[k] += e
      qy[k] += e
      e = 0
      if (qox[k] < -hx) e = -hx - qox[k]
      else if (qox[k] > hx) e = hx - qox[k]
      qox[k] += e
      qx[k] += e
      e = 0
      if (qoz[k] < -hz) e = -hz - qoz[k]
      else if (qoz[k] > hz) e = hz - qoz[k]
      qoz[k] += e
      qz[k] += e
    }
  }

  private gatherBodyCandidates(): void {
    let n = 0
    const pad = this.radius + SAND.contactMargin
    const { qx, qy, qz, kAct, bgStart, bgItems } = this
    for (let a = 0; a < this.nAct; a++) {
      const k = kAct[a]
      const x = qx[k]
      const y = qy[k]
      const z = qz[k]
      const c = this.bodyCellOf(x, z)
      if (c < 0) continue
      for (let s = bgStart[c], e = bgStart[c + 1]; s < e; s++) {
        const bi = bgItems[s]
        const b = this.bodies[bi]
        if (x < b.minX - pad || x > b.maxX + pad || y < b.minY - pad || y > b.maxY + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
        if (n >= this.bcA.length) {
          const na = new Int32Array(this.bcA.length * 2)
          na.set(this.bcA)
          const nb = new Int32Array(this.bcB.length * 2)
          nb.set(this.bcB)
          this.bcA = na
          this.bcB = nb
        }
        this.bcA[n] = k
        this.bcB[n] = bi
        n++
      }
    }
    this.nBc = n
  }

  /**
   * The glass box: floor, ceiling and four walls are static planes. Push out by the
   * penetration, then Coulomb friction on the slide (see `contact`).
   */
  /** The packed grains that are body candidates this step, once each, into clK. */
  private cleanupList(): number {
    const { bcA, clMark } = this
    if (this.clK.length < this.nBc) this.clK = new Int32Array(this.bcA.length)
    const clK = this.clK
    let n = 0
    for (let c = 0; c < this.nBc; c++) {
      const k = bcA[c]
      if (clMark[k]) continue
      clMark[k] = 1
      clK[n++] = k
    }
    for (let c = 0; c < n; c++) clMark[clK[c]] = 0
    return n
  }

  /**
   * The glass: every awake grain (or the `n` packed grains in `list`) against the floor,
   * ceiling and walls. The same rule as `contact` for a still, axis-aligned surface
   * (written out per axis: this runs over every awake grain several times a step).
   */
  private solveArena(list: Int32Array = this.kAct, n: number = this.nAct): void {
    const r = this.radius
    const { qx, qy, qz, qox, qoy, qoz } = this
    const { halfX, halfZ, height } = this.arena
    const lo = r
    const hiY = height - r
    const hx = halfX - r
    const hz = halfZ - r
    for (let a = 0; a < n; a++) {
      const k = list[a]
      if (qy[k] < lo) this.glass(qy, qoy, qx, qox, qz, qoz, k, 1, lo - qy[k])
      else if (qy[k] > hiY) this.glass(qy, qoy, qx, qox, qz, qoz, k, -1, qy[k] - hiY)
      if (qx[k] < -hx) this.glass(qx, qox, qy, qoy, qz, qoz, k, 1, -hx - qx[k])
      else if (qx[k] > hx) this.glass(qx, qox, qy, qoy, qz, qoz, k, -1, qx[k] - hx)
      if (qz[k] < -hz) this.glass(qz, qoz, qx, qox, qy, qoy, k, 1, -hz - qz[k])
      else if (qz[k] > hz) this.glass(qz, qoz, qx, qox, qy, qoy, k, -1, qz[k] - hz)
    }
  }

  /**
   * `contact` against a still pane whose normal is ±axis A (s = ±1): out by pen, the
   * closing part of the step removed, Coulomb friction on the slide along B and C.
   */
  private glass(A: Float64Array, OA: Float64Array, B: Float64Array, OB: Float64Array, C: Float64Array, OC: Float64Array, k: number, s: number, pen: number): void {
    A[k] += s * pen
    const dn = (A[k] - OA[k]) * s
    let push = pen
    if (dn < 0) {
      OA[k] += s * dn
      push -= dn
    }
    const rb = B[k] - OB[k]
    const rc = C[k] - OC[k]
    const t = Math.sqrt(rb * rb + rc * rc)
    const lim = this.mu * push
    const f = t < 1e-12 ? 0 : t <= lim ? 1 : lim / t
    B[k] -= rb * f
    C[k] -= rc * f
  }

  /**
   * Packed particle k touches a surface (outward normal n, penetration pen) moving at
   * (bvx, bvy, bvz) at the contact point. Velocities are implied by this step's
   * displacement, v = (x − x₀) / dt, so this is the body rule in position form:
   *  - move out along n by the penetration (the grain ends on the surface);
   *  - v_rel = v − v_body: its inward normal part is removed (restitution 0) by moving
   *    the step's start point x₀ along n, so the implied velocity no longer closes …
   *  - … and Coulomb friction (μ) removes up to μ × |normal change| of the tangential
   *    part, so the grain ends at v_body + corrected v_rel (carried or pushed).
   * `bi` is the body's index (−1: the arena). A coupled body gets the reaction −m·Δv at
   * the contact point (the grain's centre less a radius along n), where Δv is the
   * velocity the contact took away: the grain's closing speed on the surface (what it
   * moved toward it this step, gravity included) and the slide friction removed (at
   * most μ × that). Pushing out overlap the grain started the step with is position
   * repair, not momentum, and gives the body nothing.
   */
  private contact(k: number, nx: number, ny: number, nz: number, pen: number, bvx: number, bvy: number, bvz: number, bi: number): void {
    const { qx, qy, qz, qox, qoy, qoz } = this
    const dt = this.dt
    // Closing displacement on the surface this step, before the push (= v_in · dt).
    const vin = -((qx[k] - qox[k] - bvx * dt) * nx + (qy[k] - qoy[k] - bvy * dt) * ny + (qz[k] - qoz[k] - bvz * dt) * nz)
    qx[k] += nx * pen
    qy[k] += ny * pen
    qz[k] += nz * pen
    // Relative displacement this step (= v_rel · dt).
    let rx = qx[k] - qox[k] - bvx * dt
    let ry = qy[k] - qoy[k] - bvy * dt
    let rz = qz[k] - qoz[k] - bvz * dt
    const dn = rx * nx + ry * ny + rz * nz
    let push = pen
    if (dn < 0) {
      // Still closing on the surface: that part of the velocity goes (the position
      // stays on the surface; only where the step "started" moves).
      qox[k] += nx * dn
      qoy[k] += ny * dn
      qoz[k] += nz * dn
      push -= dn
    }
    rx -= nx * dn
    ry -= ny * dn
    rz -= nz * dn
    const t = Math.sqrt(rx * rx + ry * ry + rz * rz)
    const lim = this.mu * push
    const f = t < 1e-12 ? 0 : t <= lim ? 1 : lim / t
    qx[k] -= rx * f
    qy[k] -= ry * f
    qz[k] -= rz * f
    if (bi < 0) return
    // Contact point on the body's surface; note the most "upward" body touch (rest).
    const r = this.radius
    const cx = qx[k] - nx * r
    const cy = qy[k] - ny * r
    const cz = qz[k] - nz * r
    const u = nx * this.upX + ny * this.upY + nz * this.upZ
    if (this.qtb[k] < 0 || u > this.qtu[k]) {
      this.qtb[k] = bi
      this.qtu[k] = u
      this.qtx[k] = cx
      this.qty[k] = cy
      this.qtz[k] = cz
    }
    if (!this.coupleOn) return
    const b = this.bodies[bi]
    if (!b.coupled) return
    if (this.lastPass) {
      const m = SAND.mass
      b.jm += m
      b.jmx += m * cx
      b.jmy += m * cy
      b.jmz += m * cz
      b.jmr += m * (cx * cx + cy * cy + cz * cz)
    }
    if (vin <= 0) return
    const jn = push < vin ? push : vin
    const ts = t * f
    const ft = ts > 1e-12 ? (ts < SAND.bodyFriction * jn ? 1 : (SAND.bodyFriction * jn) / ts) * f : 0
    const s = -SAND.mass / dt
    const jx = (nx * jn - rx * ft) * s
    const jy = (ny * jn - ry * ft) * s
    const jz = (nz * jn - rz * ft) * s
    const w = Math.sqrt(jx * jx + jy * jy + jz * jz)
    b.jx += jx
    b.jy += jy
    b.jz += jz
    b.jw += w
    b.jpx += w * cx
    b.jpy += w * cy
    b.jpz += w * cz
    if (vin > SAND.impactSpeed * dt) {
      b.ix += jx
      b.iy += jy
      b.iz += jz
    }
  }

  /**
   * Start of a step: clear every body's impulse sums, then add the resting load: each
   * sleeping grain that fell asleep on top of a body puts its weight (m·g·dt along
   * this step's gravity) on it at its contact point, while that body is awake. A
   * sleeping body takes none.
   */
  private beginCoupling(dt: number, gx: number, gy: number, gz: number): void {
    let awake = 0
    let any = false
    const byId = this.awakeById
    byId.clear()
    for (let k = 0; k < this.nBodies; k++) {
      const b = this.bodies[k]
      b.jx = b.jy = b.jz = b.jw = b.jpx = b.jpy = b.jpz = 0
      b.ix = b.iy = b.iz = 0
      b.lx = b.ly = b.lz = b.lw = b.lpx = b.lpy = b.lpz = 0
      b.jm = b.jmx = b.jmy = b.jmz = b.jmr = 0
      if (!b.coupled) continue
      any = true
      if (!b.asleep) {
        byId.set(b.id, k)
        awake++
      }
    }
    this.coupleOn = this.couple && any
    if (!this.coupleOn || awake === 0 || this._count === this._awake) return
    const { state, rest, restX, restY, restZ } = this
    const m = SAND.mass * dt
    const w = m * Math.sqrt(gx * gx + gy * gy + gz * gz)
    for (let i = 0; i < this.hi; i++) {
      const id = rest[i]
      if (id < 0 || state[i] !== ASLEEP) continue
      const k = byId.get(id)
      if (k === undefined) continue
      const b = this.bodies[k]
      b.lx += m * gx
      b.ly += m * gy
      b.lz += m * gz
      b.lw += w
      b.lpx += w * restX[i]
      b.lpy += w * restY[i]
      b.lpz += w * restZ[i]
    }
  }

  /** Grain ↔ body contacts; `cleanup`: push out only (this.mu is 0), no impulse, no touch noted. */
  private solveBodies(cleanup = false): void {
    const n = this.nBc
    if (n === 0) return
    const r = this.radius
    const { qx, qy, qz, bcA, bcB, qcarry } = this
    const sd = _sd
    // Touching the glass (within 0.5 mm), for the clean-up pass.
    const e = 5e-4
    const lo = r + e
    const hiY = this.arena.height - r - e
    const hx = this.arena.halfX - r - e
    const hz = this.arena.halfZ - r - e
    for (let c = 0; c < n; c++) {
      const k = bcA[c]
      const b = this.bodies[bcB[c]]
      bodyDistance(b, qx[k], qy[k], qz[k], sd)
      if (sd.d >= r) continue
      // Local normal → world (rotate by the pose).
      const Qx = b.qx
      const Qy = b.qy
      const Qz = b.qz
      const qw = b.qw
      const tx = 2 * (Qy * sd.nz - Qz * sd.ny)
      const ty = 2 * (Qz * sd.nx - Qx * sd.nz)
      const tz = 2 * (Qx * sd.ny - Qy * sd.nx)
      let nx = sd.nx + qw * tx + (Qy * tz - Qz * ty)
      let ny = sd.ny + qw * ty + (Qz * tx - Qx * tz)
      let nz = sd.nz + qw * tz + (Qx * ty - Qy * tx)
      let pen = r - sd.d
      if (cleanup) {
        // Wedged against the glass (a body rolled onto a grain on the floor): leave along
        // the glass, i.e. the body's normal less its part into the pane, by up to 2r.
        // Which panes it is pressed against (1: x, 2: y, 4: z).
        let g = 0
        if (ny < 0 && qy[k] <= lo) (ny = 0), (g |= 2)
        else if (ny > 0 && qy[k] >= hiY) (ny = 0), (g |= 2)
        if (nx < 0 && qx[k] <= -hx) (nx = 0), (g |= 1)
        else if (nx > 0 && qx[k] >= hx) (nx = 0), (g |= 1)
        if (nz < 0 && qz[k] <= -hz) (nz = 0), (g |= 4)
        else if (nz > 0 && qz[k] >= hz) (nz = 0), (g |= 4)
        if (g) {
          let l = Math.sqrt(nx * nx + ny * ny + nz * nz)
          if (l < 0.3) {
            // Crushed under the body: out sideways (along the panes), away from its centre.
            const sx = g & 1 ? 0 : qx[k] - b.px
            const sy = g & 2 ? 0 : qy[k] - b.py
            const sz = g & 4 ? 0 : qz[k] - b.pz
            const sl = Math.sqrt(sx * sx + sy * sy + sz * sz)
            if (sl < 1e-6) continue
            nx = sx / sl
            ny = sy / sl
            nz = sz / sl
            l = 0.3
          } else {
            nx /= l
            ny /= l
            nz /= l
          }
          pen = Math.min(pen / l, 2 * r)
        }
      }
      // Velocity of the body at the contact point: v + ω × r.
      const cx = qx[k] - b.px
      const cy = qy[k] - b.py
      const cz = qz[k] - b.pz
      const bvx = b.vx + (b.wy * cz - b.wz * cy)
      const bvy = b.vy + (b.wz * cx - b.wx * cz)
      const bvz = b.vz + (b.wx * cy - b.wy * cx)
      const s = Math.sqrt(bvx * bvx + bvy * bvy + bvz * bvz)
      if (s > qcarry[k]) qcarry[k] = s
      this.contact(k, nx, ny, nz, pen, bvx, bvy, bvz, cleanup ? -1 : bcB[c])
    }
  }

  /**
   * Particle ↔ particle, position based (in the kernel, sand_solve_pairs): separate
   * overlapping pairs (by the pair's share, all of it when the partner sleeps), then
   * static / kinetic friction on the relative tangential displacement over the step
   * (Coulomb: limited to μ × penetration).
   */
  private solvePairs(): void {
    const L = this.lay
    this.kern.sand_solve_pairs(L.qx, L.qy, L.qz, L.qox, L.qoy, L.qoz, L.qst, L.pairA, L.pairB, L.pairW, this.nPairs, L.apart, 2 * this.radius, SAND.friction)
  }
}

/** Signed distance from a world point to a body (and the local outward normal): `sdf` in the body's frame. */
export function bodyDistance(b: SandBody, x: number, y: number, z: number, out: { d: number; nx: number; ny: number; nz: number }): void {
  // World → local: rotate the offset by the inverse pose (t = 2 q × v; v' = v + w t + q × t).
  const ox = x - b.px
  const oy = y - b.py
  const oz = z - b.pz
  const qx = -b.qx
  const qy = -b.qy
  const qz = -b.qz
  const qw = b.qw
  const tx = 2 * (qy * oz - qz * oy)
  const ty = 2 * (qz * ox - qx * oz)
  const tz = 2 * (qx * oy - qy * ox)
  sdf(b, ox + qw * tx + (qy * tz - qz * ty), oy + qw * ty + (qz * tx - qx * tz), oz + qw * tz + (qx * ty - qy * tx), out)
}

/**
 * Signed distance from a local point to the body's shape, with the outward normal of
 * the term that decides it. Writes into `out`.
 */
export function sdf(b: SandBody, x: number, y: number, z: number, out: { d: number; nx: number; ny: number; nz: number }): void {
  switch (b.shape) {
    case SandShape.Sphere:
      sphereSdf(b.a, x, y, z, out)
      return
    case SandShape.Box:
      boxSdf(b.a, b.b, b.c, b.r, x, y, z, out)
      return
    case SandShape.Cylinder:
      cylinderSdf(b.a, b.b, x, y, z, out)
      return
    case SandShape.Hemisphere: {
      // Primitive ∩ half-space: max(sphere, plane), pushed along whichever term wins.
      sphereSdf(b.a, x, y, z, out)
      const plane = -y // positive on the removed side (y < 0)
      if (plane > out.d) {
        out.d = plane
        out.nx = 0
        out.ny = -1
        out.nz = 0
      }
      return
    }
    case SandShape.HalfCylinder: {
      cylinderSdf(b.a, b.b, x, y, z, out)
      const plane = -x // removed side: x < 0
      if (plane > out.d) {
        out.d = plane
        out.nx = -1
        out.ny = 0
        out.nz = 0
      }
      return
    }
    case SandShape.Hull: {
      const p = b.planes
      if (!p || p.length / 4 > MAX_HULL_PLANES) {
        boxSdf(b.a, b.b, b.c, 0, x, y, z, out)
        return
      }
      let best = -Infinity
      for (let k = 0; k < p.length; k += 4) {
        const d = p[k] * x + p[k + 1] * y + p[k + 2] * z - p[k + 3]
        if (d > best) {
          best = d
          out.nx = p[k]
          out.ny = p[k + 1]
          out.nz = p[k + 2]
        }
      }
      out.d = best
      return
    }
  }
}

export function sphereSdf(rad: number, x: number, y: number, z: number, out: { d: number; nx: number; ny: number; nz: number }): void {
  const l = Math.sqrt(x * x + y * y + z * z)
  out.d = l - rad
  if (l > 1e-9) {
    out.nx = x / l
    out.ny = y / l
    out.nz = z / l
  } else {
    out.nx = 0
    out.ny = 1
    out.nz = 0
  }
}

/** Box with half extents (hx, hy, hz) and edges rounded to radius `round`. */
export function boxSdf(hx: number, hy: number, hz: number, round: number, x: number, y: number, z: number, out: { d: number; nx: number; ny: number; nz: number }): void {
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  const qx = ax - (hx - round)
  const qy = ay - (hy - round)
  const qz = az - (hz - round)
  const ox = qx > 0 ? qx : 0
  const oy = qy > 0 ? qy : 0
  const oz = qz > 0 ? qz : 0
  const len = Math.sqrt(ox * ox + oy * oy + oz * oz)
  if (len > 1e-9) {
    out.d = len - round
    out.nx = (x < 0 ? -ox : ox) / len
    out.ny = (y < 0 ? -oy : oy) / len
    out.nz = (z < 0 ? -oz : oz) / len
    return
  }
  // Inside the inner box: leave through the nearest face.
  if (qx >= qy && qx >= qz) {
    out.d = qx - round
    out.nx = x < 0 ? -1 : 1
    out.ny = 0
    out.nz = 0
  } else if (qy >= qz) {
    out.d = qy - round
    out.nx = 0
    out.ny = y < 0 ? -1 : 1
    out.nz = 0
  } else {
    out.d = qz - round
    out.nx = 0
    out.ny = 0
    out.nz = z < 0 ? -1 : 1
  }
}

/**
 * Cylinder of radius R and half height H about local Y. Outside: distance to the
 * nearest point (y clamped to [−H, H], radial to R). Inside: exit along the shallower
 * of radial (R − d) or cap (H − |y|); ties and d ≈ 0 use the cap.
 */
export function cylinderSdf(R: number, H: number, x: number, y: number, z: number, out: { d: number; nx: number; ny: number; nz: number }): void {
  const d = Math.sqrt(x * x + z * z)
  const ay = Math.abs(y)
  if (d > R || ay > H) {
    const cy = y > H ? H : y < -H ? -H : y
    let cx = x
    let cz = z
    if (d > R) {
      cx = (x / d) * R
      cz = (z / d) * R
    }
    const vx = x - cx
    const vy = y - cy
    const vz = z - cz
    const l = Math.sqrt(vx * vx + vy * vy + vz * vz)
    out.d = l
    if (l > 1e-9) {
      out.nx = vx / l
      out.ny = vy / l
      out.nz = vz / l
    } else {
      out.nx = 0
      out.ny = y < 0 ? -1 : 1
      out.nz = 0
    }
    return
  }
  const radial = R - d
  const cap = H - ay
  if (d < 1e-6 || cap <= radial) {
    out.d = -cap
    out.nx = 0
    out.ny = y < 0 ? -1 : 1
    out.nz = 0
  } else {
    out.d = -radial
    out.nx = x / d
    out.ny = 0
    out.nz = z / d
  }
}

/**
 * Face planes of a convex point set (n·p ≤ d inside), outward normals, duplicates
 * merged. For the small hulls here (≤ 40 points) a brute-force triple scan is fine,
 * and it runs once per body.
 */
export function hullPlanes(input: ArrayLike<number>): Float32Array {
  // Merge repeated points first (mesh-derived point lists repeat every shared vertex).
  const pts: number[] = []
  for (let i = 0; i + 2 < input.length; i += 3) {
    const x = input[i]
    const y = input[i + 1]
    const z = input[i + 2]
    let seen = false
    for (let k = 0; k < pts.length; k += 3) {
      if (Math.abs(pts[k] - x) < 1e-6 && Math.abs(pts[k + 1] - y) < 1e-6 && Math.abs(pts[k + 2] - z) < 1e-6) {
        seen = true
        break
      }
    }
    if (!seen) pts.push(x, y, z)
  }
  const points = pts
  const n = points.length / 3
  const out: number[] = []
  const eps = 1e-5
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (let c = b + 1; c < n; c++) {
        const ax = points[a * 3]
        const ay = points[a * 3 + 1]
        const az = points[a * 3 + 2]
        const ux = points[b * 3] - ax
        const uy = points[b * 3 + 1] - ay
        const uz = points[b * 3 + 2] - az
        const vx = points[c * 3] - ax
        const vy = points[c * 3 + 1] - ay
        const vz = points[c * 3 + 2] - az
        let nx = uy * vz - uz * vy
        let ny = uz * vx - ux * vz
        let nz = ux * vy - uy * vx
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
        if (l < 1e-9) continue
        nx /= l
        ny /= l
        nz /= l
        let d = nx * ax + ny * ay + nz * az
        // Every point on one side? Flip so the rest are inside.
        let pos = 0
        let neg = 0
        for (let k = 0; k < n; k++) {
          const s = nx * points[k * 3] + ny * points[k * 3 + 1] + nz * points[k * 3 + 2] - d
          if (s > eps) pos++
          else if (s < -eps) neg++
          if (pos && neg) break
        }
        if (pos && neg) continue
        if (pos) {
          nx = -nx
          ny = -ny
          nz = -nz
          d = -d
        }
        let dup = false
        for (let k = 0; k < out.length; k += 4) {
          if (Math.abs(out[k] - nx) < 1e-4 && Math.abs(out[k + 1] - ny) < 1e-4 && Math.abs(out[k + 2] - nz) < 1e-4) {
            dup = true
            break
          }
        }
        if (!dup) out.push(nx, ny, nz, d)
      }
    }
  }
  return new Float32Array(out)
}
