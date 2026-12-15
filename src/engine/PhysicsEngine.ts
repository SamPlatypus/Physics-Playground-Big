import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type * as RAPIER from '@dimforge/rapier3d-compat'
import {
  ARENA,
  BLAST_FRACTURE_RADIUS,
  CUBE_BEVEL,
  CUBE_SIZE,
  BLAST_MAX_SPEED,
  BLAST_RADIUS,
  CHAIN_DELAY_STEPS,
  DEBRIS_FADE_SECONDS,
  DEBRIS_MAX_LIFETIME,
  DEBRIS_REST_SECONDS,
  DEBRIS_REST_SPEED,
  DEBRIS_SLOW_SECONDS,
  DEBRIS_SLOW_SPEED,
  DRAG_MAX_SPEED,
  FIRST_IMPACT_GRACE_SECONDS,
  FIXED_DT,
  FLING_HAPTIC_SPEED,
  FRACTURE_ENERGY_PER_KG,
  FRACTURE_SCATTER_SPEED,
  IMPACT_ACCEL_THRESHOLD,
  MATERIAL_SPECS,
  MAX_BODIES,
  MAX_FRACTURES_PER_STEP,
  MAX_SUBSTEPS,
  NITRO_TRIGGER_ENERGY_PER_KG,
  ROLLING_RESISTANCE_MAX_SPEED,
  SINGULARITY,
  SLEEP_ANGULAR_LIMIT,
  SLEEP_SPEED_LIMIT,
  SLEEP_TIME_LIMIT,
  SLICE_SEGMENT_PX,
  SLICE_SEPARATION_SPEED,
  SPAWN_GRACE_SECONDS,
  TREMOR,
  THROW_MAX_SPEED,
  THROW_SAMPLE_WINDOW_MS,
  materialDensity,
  materialFriction,
  materialRestitution,
  type InteractionMode,
  type MaterialClass,
  type ShapeKind,
  type SingularityType,
} from './constants'
import { fractureLayout, sliceLayout } from './breakage'
import { ELEMENTS, ELEMENT_IDS, ELEMENT_INDEX, ELEMENT_LOOKS, WOOD_GRAIN, isElementId, type ElementId } from './elements'
import { CONDUCTIVITY, GLOW, HEAT, MELT, NO_PIN, clamp01, glowAmount, heatTick, meltGain, meltStepsFor, smoothstep } from './heat'
import { FIRE, canIgnite, charAmount, fireGlow, fireTick, type FireBody, type FireHooks, type FireTickStats } from './fire'
import { Explosions, ImpactRings, LaserOverlay, SingularityFx } from './effects'
import { FIRE_FX, FireParticles, type FireFxStats } from './fireFx'
import {
  CUBE_FORM,
  CYLINDER_FORM,
  FORM_TYPES,
  NITRO_FORM,
  SPHERE_FORM,
  createColliderDesc,
  createFormGeometries,
  formBoundingRadius,
  formHullPoints,
  formLocalBounds,
  formVisualScale,
  formVolume,
  makeForm,
  type Form,
  type FormType,
} from './forms'
import { haptics } from './haptics'
import { ASLEEP, FREE, SAND, SandShape, SandSim, bodyDistance, hullPlanes, makeSandBody, sdf, type SandBody, type SandStats } from './sand'
import { SandFx } from './sandFx'
import {
  createFloorMaterial,
  createGlassMaterial,
  createOuterGroundMaterial,
  createShapeMaterial,
  type ShapeUniforms,
} from './materials'
import { createNitroMaterial, type NitroMaterial } from './nitro'
import { DEFAULT_THEME, THEMES, nextColorIndex, type Theme, type ThemeId } from './themes'
import {
  PUZZLE,
  PuzzleFx,
  TARGET_COLOR,
  aimFromPull,
  aimVelocity,
  predictTrajectory,
  pullForAim,
  type LaunchAim,
} from './puzzle'
import { BLOCK_HALF, PUZZLE_LEVELS, levelPedestalTop, type LevelBox, type PuzzleLevel } from './levels'

export type RapierApi = typeof RAPIER

export interface EngineStats {
  fps: number
  bodies: number
  debris: number
  max: number
}

export interface SingularityState {
  /** Type that is placed, or armed and waiting for a tap. */
  type: SingularityType | null
  placed: boolean
}

/** Where the engine sends sound cues (the AudioManager, or nothing). */
export interface AudioSink {
  collision(momentum: number, mass: number, material: MaterialClass): void
  shatter(size: number): void
  slice(): void
  /** Ice melt step: a short hiss (rate-limited by the sink). */
  melt(): void
  /** Something caught fire: a whoosh (rate-limited by the sink to 4 a second). */
  ignite(): void
  /** A Torch tap at the 24-fire cap: a short fizz. */
  fizz(): void
  /** Pouring reached the sand pool's cap: one soft tick per hold. */
  pourFull(): void
  /** Bodies burning now: the crackle loop follows it (gain ∝ √n, fading out at 0). */
  fire(burning: number): void
  /** Every fire is out at once (Clear All, Puzzle entry, scene load): stop the crackle. */
  stopFire(): void
  explosion(hop: number): void
  tremor(duration: number): void
  singularity(type: SingularityType | null): void
  freeze(frozen: boolean): void
  shutter(): void
  launch(power: number): void
  victory(): void
  defeat(): void
  cancel(kind: 'tremor'): void
}

export type BallState = 'ready' | 'aiming' | 'flying'

/** What the UI needs to know about Puzzle mode. */
export type PuzzleResult = 'won' | 'lost'

export interface PuzzleUiState {
  active: boolean
  /** Index into PUZZLE_LEVELS. */
  level: number
  shots: number
  maxShots: number
  ballState: BallState
  /** The current shot's outcome, once decided (null while undecided / before the shot). */
  result: PuzzleResult | null
}

export interface EngineOptions {
  gravity: number
  restitution: number
  friction: number
  mode: InteractionMode
  destructible: boolean
  theme?: ThemeId
  audio?: AudioSink
  onStats?: (stats: EngineStats) => void
  onDragChange?: (dragging: boolean) => void
  onSingularityChange?: (state: SingularityState) => void
  onFrozenChange?: (frozen: boolean) => void
  onTremorChange?: (active: boolean) => void
  onPuzzleChange?: (state: PuzzleUiState) => void
}

/** One body in a saved scene ("digital taxidermy"). Debris is never saved. */
export interface SavedBody {
  type: FormType
  /** Form dimensions (radius / half extents, see forms.ts). */
  dimensions: [number, number, number]
  /** Render scale derived from the dimensions (kept for completeness / inspection). */
  scale: [number, number, number]
  isSliced: boolean
  position: [number, number, number]
  /** Quaternion x, y, z, w. */
  rotation: [number, number, number, number]
  /** Index into the active theme's shape palette (−1 = Nitro). */
  colorIndex: number
  material: MaterialClass
  /** What the body is made of (missing in saves from before elements: Standard). */
  element?: ElementId
  /** Charred wood (a body burning when saved is saved as charred). Missing = never burned. */
  hasBurned?: boolean
  mass: number
  sleeping: boolean
}

export interface SavedScene {
  version: 1
  savedAt: number
  bodies: SavedBody[]
}

/**
 * One instanced mesh: the bodies of one form drawn with one material. Every form
 * has an opaque bucket; the shape forms also have an ice bucket (transparent).
 */
interface Bucket {
  key: string
  form: FormType
  ice: boolean
  mesh: THREE.InstancedMesh
  list: PhysObject[]
  colorDirty: boolean
  /** Per-instance element index, glow 0…1 and wet sheen 0…1 (null for Nitro's own material). */
  mat: THREE.InstancedBufferAttribute | null
  matDirty: boolean
}

/** Outcome of a Torch tap. */
export type TorchResult = 'ignited' | 'heated' | 'ignored' | 'capped' | 'unavailable'

interface PhysObject extends FireBody {
  id: number
  form: Form
  material: MaterialClass
  element: ElementId
  bucket: Bucket
  /** Temperature, 0 (ambient) … 1. */
  temp: number
  /** Held temperature (a heat source), NaN when not pinned. */
  pin: number
  /** Ice melt progress 0 … 1 (never goes back down) and shrink steps taken. */
  melt: number
  meltSteps: number
  /** Glow and wet sheen last written to the instance attribute. */
  glow: number
  wet: number
  /** Wood only: fire glow (1 burning, T on an ember) and char amount, written to the same channels. */
  fireGlow: number
  char: number
  /** Index into the heat tick's arrays (set at the start of each tick). */
  heatIdx: number
  /**
   * Bodies this one is touching: pairs whose contact manifold has at least one active
   * (solver) contact point, kept from Rapier's collision start / stop events. Bounding-box
   * overlaps never count. Sleeping islands keep their manifolds and send no events, so
   * a resting pile keeps its contacts while asleep.
   */
  touching: Set<PhysObject>
  body: RAPIER.RigidBody | null
  collider: RAPIER.Collider | null
  mass: number
  color: THREE.Color
  /** Per-instance scale mapping the bucket geometry onto this body's form. */
  scale: THREE.Vector3
  /** Bounding radius around the body origin. */
  radius: number
  prevPos: THREE.Vector3
  currPos: THREE.Vector3
  prevQuat: THREE.Quaternion
  currQuat: THREE.Quaternion
  settled: boolean
  /** 0 → 1 pop-in animation progress. */
  spawnT: number
  /** null while alive; 0 → 1 shrink-out progress once despawned. */
  dieT: number | null
  /** Debris fade (darken + shrink) instead of the plain shrink. */
  fadeOut: boolean
  lastImpactAt: number
  highlighted: boolean
  /** Index into the theme's shape palette (−1 = Nitro); colour is re-derived on theme change. */
  colorIndex: number
  /** Lightness offset (debris shards vary a little from their parent). */
  shade: number
  /** Nitro: how many blasts deep in a chain reaction this block is. */
  chainHop: number
  /** Fracture shard: no contact-force events, never fractures or slices again. */
  isDebris: boolean
  /** Product of a laser cut: can't be sliced again. */
  isSliced: boolean
  isNitro: boolean
  /** Impacts before this sim time never break / detonate the body. */
  graceUntil: number
  /** Spawn grace ends shortly after the first impact (the landing). */
  awaitingFirstImpact: boolean
  /** 1 → 0 glow on fresh laser cuts. */
  heat: number
  bornAt: number
  debrisSlow: number
  debrisRest: number
  pendingFracture: boolean
  /** Nitro detonation queued. */
  armed: boolean
  inField: boolean
  inCore: boolean
  /** Puzzle range body: a block (Nitro included), the target or the slingshot ball. */
  role: PuzzleRole | null
  /** Never fractures or detonates (the slingshot ball, the target). */
  unbreakable: boolean
  /** Hull forms (shards): the collider's face planes for the sand, built once at creation (and on a melt step). */
  sandPlanes: Float32Array | null
  /** The awake grains' contact impulse as applied last step (J, Σ|J|, Σ|J|·point), low-passed; null until sand touches it. */
  sandImp: Float64Array | null
}

interface BodyInit {
  form: Form
  material: MaterialClass
  /** Standard when omitted; Nitro is always Standard. */
  element?: ElementId
  /** Inherited heat state (fragments and halves keep their parent's). */
  temp?: number
  melt?: number
  meltSteps?: number
  /** Fire: an ember (debris from burning wood), or charred / burned wood. */
  isEmber?: boolean
  hasBurned?: boolean
  pos: THREE.Vector3
  quat: THREE.Quaternion
  linvel?: THREE.Vector3
  angvel?: THREE.Vector3
  /** Explicit mass (fragments / halves split their parent's); otherwise density × volume. */
  mass?: number
  colorIndex: number
  shade?: number
  isDebris?: boolean
  isSliced?: boolean
  popIn?: boolean
  /** 'spawn' = protected until shortly after the first landing; a number = seconds of protection. */
  grace?: 'spawn' | number
  /**
   * Start the body asleep (restored scenes that were at rest, the puzzle stack).
   * It is created awake and put to sleep right after its first step: Rapier finds
   * no contacts for a body inserted asleep, so once something woke it, it would
   * free-fall into its supports for a few steps before the solver caught it.
   */
  sleeping?: boolean
  /** Start as a kinematic body (the slingshot ball waiting in its cradle). */
  kinematic?: boolean
  role?: PuzzleRole
  unbreakable?: boolean
}

type PuzzleRole = 'block' | 'target' | 'ball'

interface PuzzleState {
  levelIndex: number
  level: PuzzleLevel
  /** Where the ball waits in the cradle (the aim plane passes through it). */
  anchor: THREE.Vector3
  shots: number
  maxShots: number
  fired: boolean
  ballState: BallState
  ball: PhysObject | null
  target: PhysObject | null
  /** Fixed body carrying the pedestal and wall colliders. */
  scenery: RAPIER.RigidBody
  sceneryColliders: number[]
  /** The target has fallen off once its centre is below this height. */
  winBelow: number
  /** Sim time the current shot was fired (null before it). */
  launchedAt: number | null
  /** Decided once per shot. */
  result: PuzzleResult | null
}

/** Special palette indices (theme-independent colours). */
const TARGET_INDEX = -2
const STONE_INDEX = -3
const HEAVY_INDEX = -4
const STONE_COLOR = '#d2c4ad'
const HEAVY_COLOR = '#7d7871'
/** Heavy blocks (density at or above this) get the darker colour. */
const HEAVY_DENSITY = 4

/** The sandbox as it was when Puzzle mode started (kept in memory only). */
interface SandboxStash {
  scene: SavedScene
  frozen: boolean
  gravity: number
  restitution: number
  friction: number
  destructible: boolean
  /** Where the player's camera was (Puzzle mode reframes it). */
  camera: { position: THREE.Vector3; target: THREE.Vector3 }
}

interface LaunchDrag {
  pointerId: number
  /** Where the finger is pulling the ball to (on the fixed aim plane). */
  pouch: THREE.Vector3
}

/** Finger position on the drag plane (unclamped), stamped with the pointer event time in ms. */
interface DragSample {
  t: number
  p: THREE.Vector3
}

interface DragState {
  obj: PhysObject
  pointerId: number
  plane: THREE.Plane
  offset: THREE.Vector3
  target: THREE.Vector3
  samples: DragSample[]
}

interface SliceState {
  pointerId: number
  lastX: number
  lastY: number
  cut: Set<number>
}

interface SingularityGesture {
  pointerId: number
  startX: number
  startY: number
  startTime: number
  moved: boolean
  placing: boolean
}

interface Singularity {
  type: SingularityType
  pos: THREE.Vector3
  pulseT: number
}

interface ArenaSurface {
  normal: THREE.Vector3
  /** Which world axis the surface is perpendicular to and where it sits. */
  axis: 'x' | 'y' | 'z'
  coord: number
}

export interface DetonationRecord {
  id: number
  step: number
  time: number
}

const POP_IN_SECONDS = 0.22
const SHRINK_OUT_SECONDS = 0.26
const HEAT_SECONDS = 0.9
const PICK_RINGS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [14, 8],
  [28, 12],
]
const STEP_TIMING_SAMPLES = 240

// Scratch objects reused every frame so the hot loop doesn't allocate.
const _v1 = new THREE.Vector3()
const _sbMin = new THREE.Vector3()
const _sbMax = new THREE.Vector3()
const _sq1 = new THREE.Quaternion()
/** A scratch body for wake boxes (despawn, melt). */
const _wakeBody = makeSandBody()
const _sdOut = { d: 0, nx: 0, ny: 1, nz: 0 }

/** Pour tool: grains per second, spout height above the surface under it, column spread, start speed. */
export const POUR = {
  rate: 200,
  height: 0.9,
  spread: 0.15,
  speed: 1,
  /** Column (m) searched for the surface under the spout. */
  column: 0.3,
} as const

/** Sand step timings kept for the benchmark (one per physics step while there is sand). */
const SAND_TIMING_SAMPLES = 1200
/** Particle impulse cap per body per step: 0.5 × 9.81 × 4 (× mass × dt). */
const SAND_IMPULSE_CAP = 0.5 * 9.81 * 4
/** A sleeping body wakes for more than this × its mass (N·s) from the particles in one step. */
const SAND_WAKE_IMPULSE = 0.02
const _sandJ = { x: 0, y: 0, z: 0 }
const _sandP = { x: 0, y: 0, z: 0 }

function shardPlanes(f: Form): Float32Array | null {
  if (f.type !== 'shard') return null
  const pts = formHullPoints(f)
  return pts ? hullPlanes(pts) : null
}

/**
 * World AABB of a body at a pose (from its form's local bounds), written into `b`.
 */
function worldAabb(f: Form, pos: THREE.Vector3, q: THREE.Quaternion, b: SandBody): void {
  formLocalBounds(f, _sbMin, _sbMax)
  const cx = (_sbMin.x + _sbMax.x) / 2
  const cy = (_sbMin.y + _sbMax.y) / 2
  const cz = (_sbMin.z + _sbMax.z) / 2
  const ex = (_sbMax.x - _sbMin.x) / 2
  const ey = (_sbMax.y - _sbMin.y) / 2
  const ez = (_sbMax.z - _sbMin.z) / 2
  const { x: qx, y: qy, z: qz, w: qw } = q
  const m00 = 1 - 2 * (qy * qy + qz * qz)
  const m01 = 2 * (qx * qy - qz * qw)
  const m02 = 2 * (qx * qz + qy * qw)
  const m10 = 2 * (qx * qy + qz * qw)
  const m11 = 1 - 2 * (qx * qx + qz * qz)
  const m12 = 2 * (qy * qz - qx * qw)
  const m20 = 2 * (qx * qz - qy * qw)
  const m21 = 2 * (qy * qz + qx * qw)
  const m22 = 1 - 2 * (qx * qx + qy * qy)
  const wx = pos.x + m00 * cx + m01 * cy + m02 * cz
  const wy = pos.y + m10 * cx + m11 * cy + m12 * cz
  const wz = pos.z + m20 * cx + m21 * cy + m22 * cz
  const hx = Math.abs(m00) * ex + Math.abs(m01) * ey + Math.abs(m02) * ez
  const hy = Math.abs(m10) * ex + Math.abs(m11) * ey + Math.abs(m12) * ez
  const hz = Math.abs(m20) * ex + Math.abs(m21) * ey + Math.abs(m22) * ez
  b.minX = wx - hx
  b.minY = wy - hy
  b.minZ = wz - hz
  b.maxX = wx + hx
  b.maxY = wy + hy
  b.maxZ = wz + hz
}
const _v2 = new THREE.Vector3()
const _v3 = new THREE.Vector3()
const _q1 = new THREE.Quaternion()
const _m1 = new THREE.Matrix4()
const _scale = new THREE.Vector3()
const _ndc = new THREE.Vector2()
const _white = new THREE.Color('#ffffff')
const _hot = new THREE.Color('#ff8a3a')
const _void = new THREE.Color('#03050a')
const _tmpColor = new THREE.Color()
const _up = new THREE.Vector3(0, 1, 0)
const _pull = new THREE.Vector3()
const _arenaCenter = new THREE.Vector3(0, 2, 0)
/** Default Puzzle camera: view angle from vertical, and how much of the band the range may fill. */
const PUZZLE_VIEW = { polarDeg: 62, fill: 0.9 }
const _puzzleViewDir = new THREE.Vector3(
  0,
  Math.cos(THREE.MathUtils.degToRad(PUZZLE_VIEW.polarDeg)),
  Math.sin(THREE.MathUtils.degToRad(PUZZLE_VIEW.polarDeg)),
)

function easeOutBack(t: number): number {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

/** Fire colours (sRGB), fixed in every theme: burning glow, a cooling ember's red, the char tint. */
const FIRE_LOOK = { fire: '#ff7418', ember: '#ff2a06', char: '#1a120e', max: 1.15 } as const

/** Ice's thin water sheen (visual only): it turns glossy as it warms toward melting. */
function iceWetness(t: number): number {
  return smoothstep(0.3, 0.6, t)
}

/** Body colliders report contact start / stop; only non-debris report contact forces. */
function bodyEvents(R: RapierApi, isDebris: boolean): RAPIER.ActiveEvents {
  return isDebris ? R.ActiveEvents.COLLISION_EVENTS : R.ActiveEvents.COLLISION_EVENTS | R.ActiveEvents.CONTACT_FORCE_EVENTS
}

/** Half-size of a collider along its local axes (border radius included). Diagnostics. */
function colliderExtent(c: RAPIER.Collider): number[] {
  const sh = c.shape as unknown as {
    halfExtents?: { x: number; y: number; z: number }
    borderRadius?: number
    radius?: number
    halfHeight?: number
    vertices?: Float32Array
  }
  const br = sh.borderRadius ?? 0
  if (sh.halfExtents) return [sh.halfExtents.x + br, sh.halfExtents.y + br, sh.halfExtents.z + br]
  if (sh.halfHeight !== undefined && sh.radius !== undefined) return [sh.radius + br, sh.halfHeight + br, sh.radius + br]
  if (sh.radius !== undefined) return [sh.radius, sh.radius, sh.radius]
  if (sh.vertices) {
    const e = [0, 0, 0]
    for (let i = 0; i < sh.vertices.length; i++) e[i % 3] = Math.max(e[i % 3], Math.abs(sh.vertices[i]))
    return e.map((v) => v + br)
  }
  return [0, 0, 0]
}

function spawnForm(kind: ShapeKind): Form {
  switch (kind) {
    case 'cube':
      return CUBE_FORM()
    case 'sphere':
      return SPHERE_FORM()
    case 'cylinder':
      return CYLINDER_FORM()
    case 'nitro':
      return NITRO_FORM()
  }
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  const t = len2 > 0 ? THREE.MathUtils.clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * Owns the Three.js scene, the Rapier world and the fixed-step loop.
 * React only talks to it through the public methods and the stats callback, so
 * nothing in the 60 fps path triggers a React render.
 */
export class PhysicsEngine {
  private readonly R: RapierApi
  private readonly host: HTMLElement
  private readonly opts: EngineOptions

  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly controls: OrbitControls
  private readonly canvas: HTMLCanvasElement

  private readonly world: RAPIER.World
  private readonly eventQueue: RAPIER.EventQueue
  private readonly ray: RAPIER.Ray
  private readonly raycaster = new THREE.Raycaster()
  private readonly arenaSurfaces = new Map<number, ArenaSurface>()

  /** Every instanced mesh, opaque buckets first (draw order is stable). */
  private readonly buckets: Bucket[] = []
  private readonly opaqueBuckets = {} as Record<FormType, Bucket>
  private readonly iceBuckets = {} as Record<FormType, Bucket>
  /** Uniforms shared by the opaque and the ice body materials. */
  private readonly shapeUniforms: ShapeUniforms
  /** Live bodies in spawn order (oldest first). */
  private alive: PhysObject[] = []
  private readonly byCollider = new Map<number, PhysObject>()
  private nextId = 1

  private readonly geometries: THREE.BufferGeometry[] = []
  private readonly materials: THREE.Material[] = []
  private readonly textures: THREE.Texture[] = []
  private readonly nitroMaterial: NitroMaterial

  private readonly dirLight: THREE.DirectionalLight
  private readonly hemiLight: THREE.HemisphereLight
  private readonly rimLight: THREE.DirectionalLight
  /** Materials a theme retints. */
  private readonly themed = {} as {
    floor: THREE.MeshStandardMaterial
    outer: THREE.MeshBasicMaterial
    wall: THREE.ShaderMaterial
    ceiling: THREE.ShaderMaterial
    edges: THREE.LineBasicMaterial
    stars: THREE.PointsMaterial
    shape: THREE.MeshStandardMaterial
    ice: THREE.MeshStandardMaterial
  }
  private theme: Theme
  private readonly audio: AudioSink | null
  private frozen = false
  private puzzle: PuzzleState | null = null
  private stash: SandboxStash | null = null
  private launch: LaunchDrag | null = null
  private readonly puzzleFx: PuzzleFx
  /** Diagnostics: every puzzle result decided since entering Puzzle mode. */
  private puzzleResults: {
    level: number
    outcome: PuzzleResult
    sinceLaunch: number
    simTime: number
    targetY: number | null
    targetMoving: boolean
    settled: boolean
  }[] = []
  private lastLaunch: {
    power: number
    pitchDeg: number
    yawDeg: number
    speed: number
    from: number[]
    velocity: number[]
  } | null = null
  private tremor: { t: number; duration: number; bounces: number } | null = null
  /** Sim times of the last tremor (diagnostics / tests). */
  private lastTremor: { start: number; end: number | null } | null = null
  private lastShakeAt = -Infinity
  /** Diagnostics: bodies woken by the last tremor trigger. */
  private tremorWoken = 0
  private readonly tether: THREE.Group
  private readonly tetherLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>
  private readonly impactRings: ImpactRings
  private readonly explosions: Explosions
  /** Flames, ember sparks and smoke: one pool of 200, one draw call. */
  private readonly fireFx: FireParticles
  private readonly fxBurning: PhysObject[] = []
  private readonly fxEmbers: PhysObject[] = []
  /** Diagnostics: smoke bursts since the last Clear (ember expiry / zero-fragment crumble). */
  private readonly smokeLog: { id: number; time: number; cause: 'ember' | 'crumble'; made: number }[] = []
  private readonly laser: LaserOverlay
  private readonly singularityFx: SingularityFx

  private mode: InteractionMode
  private gravityY: number
  /** Sign of the most recent non-zero gravity: tells zero-G which way to lift. */
  private gravitySign = -1
  private restitution: number
  private friction: number
  private destructible: boolean

  private drag: DragState | null = null
  private slice: SliceState | null = null
  private singularity: Singularity | null = null
  private armedSingularity: SingularityType | null = null
  private singularityGesture: SingularityGesture | null = null
  private readonly activePointers = new Set<number>()

  private fractureQueue: PhysObject[] = []
  /** Physics steps since the last heat tick. */
  private heatStepCounter = 0
  private heatTicks = 0
  /** Wall-clock cost of recent heat ticks (ms; melt rebuilds excluded). */
  private readonly heatTimings = new Float64Array(STEP_TIMING_SAMPLES)
  private heatTimingCursor = 0
  private heatPairsLast = 0
  /** Scratch for the heat tick (sized for the body cap, allocated once). */
  private readonly heatBuf = {
    objs: new Array<PhysObject | null>(MAX_BODIES).fill(null),
    temps: new Float64Array(MAX_BODIES),
    cond: new Float64Array(MAX_BODIES),
    pins: new Float64Array(MAX_BODIES),
    cool: new Float64Array(MAX_BODIES),
    out: new Float64Array(MAX_BODIES),
    hot: new Uint8Array(MAX_BODIES),
    pairs: new Int32Array(MAX_BODIES * 48),
  }
  private heatPairCount = 0
  /** Diagnostics: every ice shrink step (and dissolve) since the last Clear. */
  private readonly meltLog: {
    id: number
    step: number
    time: number
    dims: number[]
    collider: number[]
    mass: number
    woken: number[]
    dissolved: boolean
  }[] = []
  /** Bodies Rapier wakes when a melting collider changes, but that don't rest on it: back to sleep. */
  private resleepAfterStep: PhysObject[] = []
  /** Fire (the rules are in fire.ts): live bodies handed to the fire tick (scratch). */
  private readonly fireLive: PhysObject[] = []
  private readonly fireHooks: FireHooks<PhysObject> = {
    ignite: (o) => {
      this.ignite(o, 'spread')
    },
    burnOut: (o) => this.burnOut(o),
  }
  /** Diagnostics since the last Clear / load: every ignition, burn-out, crumble and Torch tap. */
  private readonly fireLog: {
    id: number
    time: number
    /** 'slice': a half of burning wood carrying on its parent's burn (not a new ignition). */
    cause: 'torch' | 'spread' | 'slice'
    isDebris: boolean
    burningAfter: number
    sleeping: boolean
    sources: { id: number; kind: 'burning' | 'metal' | 'ember'; temp: number }[]
  }[] = []
  private readonly burnLog: { id: number; time: number; outcome: 'crumble' | 'char' }[] = []
  private readonly crumbleLog: { id: number; time: number; embers: number[]; reason: 'burn-out' | 'shatter' }[] = []
  private readonly torchLog: { id: number; time: number; result: TorchResult }[] = []
  private fireStats = { maxBurning: 0, refused: 0, peakBodies: 0, deferredTicks: 0, last: null as FireTickStats | null }
  /** Test hook: the recycler finds nothing to recycle (as if every slot were held). */
  private recycleBlocked = false
  /** A Torch tap in progress (the pointer is ours until it lifts). */
  private torchPointer: number | null = null
  /** Sand: the particle pool and its one instanced draw call. */
  private readonly sand: SandSim
  private readonly sandFx: SandFx
  /** The Pour tool's held finger (null when not pouring). */
  private pour: { pointerId: number; x: number; z: number; acc: number; ticked: boolean; rate: number } | null = null
  /** A fixed body without colliders that test hinges (debugPivot) hang from. */
  private debugAnchor: RAPIER.RigidBody | null = null
  /** Pour diagnostics: holds started, grains made, grains refused at the cap, soft ticks. */
  private pourStats = { holds: 0, emitted: 0, refused: 0, fullTicks: 0 }
  /** Per physics step with sand: the whole sand step (ms) and the awake count after it. */
  private readonly sandTimings = new Float32Array(SAND_TIMING_SAMPLES)
  private readonly sandAwakeAt = new Uint16Array(SAND_TIMING_SAMPLES)
  private sandTimingCursor = 0
  private sandTimingCount = 0
  /** The body behind each sand body slot this step. */
  private readonly sandBodyObjs: PhysObject[] = []
  /**
   * Two-way coupling diagnostics since the last reset: impulses applied, how many were
   * capped, sleeping bodies woken / left asleep, the largest applied and raw impulse
   * as a fraction of the cap, and the time spent applying them (ms).
   */
  private sandCouple = { applied: 0, capped: 0, woke: 0, dropped: 0, maxApplied: 0, maxRaw: 0, ms: 0 }
  /** Bodies created "asleep": put to sleep after the next step, once their contacts exist. */
  private sleepAfterStep: PhysObject[] = []
  private detonations: { obj: PhysObject; dueStep: number }[] = []
  private lastScheduledDetonation = -Infinity
  private readonly detonationLog: DetonationRecord[] = []
  /** Recent impact energies (J/kg) for diagnostics and tests. */
  private readonly impactLog: { id: number; energyPerKg: number; time: number }[] = []
  private fieldMaxSpeed = 0

  private rafId = 0
  private lastFrameAt = -1
  private accumulator = 0
  private simTime = 0
  private stepCount = 0
  private disposed = false
  /** How long every awake body has stayed under the sleep thresholds. */
  private calmTime = 0
  /** The first body that kept the scene from counting as calm last step (debug). */
  private calmBreaker = { id: -1, lin: 0, ang: 0 }

  private needsRender = true
  /**
   * Set while a snapshot is being encoded. Chrome encodes toBlob() PNGs in main-thread
   * idle time and only forces completion after ~5 s; with a continuously animating scene
   * (the puzzle marker, pulsing Nitro) on a slow device there is no idle time, so the
   * frame loop skips rendering until the blob arrives (physics keeps stepping).
   */
  private captureHold = 0
  private captureToken = 0
  private shadowDirty = true
  private animating = false
  /** True while any body was awake on the last physics step (render every frame to interpolate). */
  private hasMotion = false
  private statsDirty = true

  /** Screen-space framing: lets the arena slide/zoom into the area left uncovered by the dock. */
  private view = { cx: 0.5, cy: 0.5, zoom: 1 }
  /** Test hook: exact drop points for the next spawn() calls. */
  private spawnPlacements: THREE.Vector3[] = []
  /** Puzzle mode: the visible band between the HUD and the deck (CSS px). */
  private puzzleBand: { left: number; top: number; right: number; bottom: number } | null = null
  /** The camera is where resetCamera put it (the player hasn't orbited since). */
  private cameraAtDefault = true
  private viewTarget = { cx: 0.5, cy: 0.5, zoom: 1 }

  private fpsFrames = 0
  private fpsWindowStart = 0
  private fps = 0
  private slowWindows = 0
  private pixelRatio: number
  private readonly resizeObserver: ResizeObserver
  private readonly stepTimings = new Float32Array(STEP_TIMING_SAMPLES)
  private stepTimingCursor = 0

  constructor(R: RapierApi, host: HTMLElement, opts: EngineOptions) {
    this.R = R
    this.host = host
    this.opts = opts
    this.mode = opts.mode
    this.gravityY = opts.gravity
    if (Math.abs(opts.gravity) > 0.01) this.gravitySign = Math.sign(opts.gravity)
    this.restitution = opts.restitution
    this.friction = opts.friction
    this.destructible = opts.destructible
    this.theme = THEMES[opts.theme ?? DEFAULT_THEME]
    this.audio = opts.audio ?? null

    // ---------- Renderer ----------
    const dpr = window.devicePixelRatio || 1
    this.pixelRatio = Math.min(dpr, 2)
    this.renderer = new THREE.WebGLRenderer({
      // High-DPI phones already oversample; skip MSAA there to protect the frame budget.
      antialias: dpr < 2,
      powerPreference: 'high-performance',
      stencil: false,
    })
    this.renderer.setPixelRatio(this.pixelRatio)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    // Shadows are only re-rendered when something actually moved.
    this.renderer.shadowMap.autoUpdate = false
    this.canvas = this.renderer.domElement
    this.canvas.className = 'playground-canvas'
    this.canvas.setAttribute('aria-label', '3D physics arena')
    host.appendChild(this.canvas)

    // ---------- Scene ----------
    const bg = new THREE.Color('#03050a')
    this.scene.background = bg
    this.scene.fog = new THREE.Fog(bg.clone(), 22, 58)

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200)

    this.hemiLight = new THREE.HemisphereLight('#9fdcff', '#0a0f1c', 1.15)
    this.scene.add(this.hemiLight)
    this.dirLight = new THREE.DirectionalLight('#ffffff', 2.4)
    this.dirLight.position.set(5, 14, 7)
    this.dirLight.castShadow = true
    this.dirLight.shadow.mapSize.set(1024, 1024)
    const sc = this.dirLight.shadow.camera
    sc.left = -7
    sc.right = 7
    sc.top = 7
    sc.bottom = -7
    sc.near = 2
    sc.far = 34
    this.dirLight.shadow.bias = -0.0004
    this.dirLight.shadow.normalBias = 0.025
    this.scene.add(this.dirLight)
    this.rimLight = new THREE.DirectionalLight('#5fb8ff', 0.6)
    this.rimLight.position.set(-8, 6, -10)
    this.scene.add(this.rimLight)

    this.buildArenaVisuals()
    this.buildStarfield()

    // ---------- Instanced body meshes: one draw call per form and material, whatever the body count ----------
    // The opaque and the ice material share one set of uniforms (a theme retunes them in
    // place, so a switch never recompiles), and every element shares a program: the
    // element, glow and wet sheen are per-instance attributes.
    this.shapeUniforms = {
      uGlow: { value: 0 },
      uRim: { value: 0 },
      uElemRough: { value: [0.5, 0.5, 0.5, 0.5] },
      uElemMetal: { value: [0, 0, 0, 0] },
      uElemSheen: { value: [0, 0, 0, 0] },
      uGrain: { value: WOOD_GRAIN },
      uGlowMax: { value: GLOW.max },
      // Fire looks: fixed warm colours, the same in every theme (applyTheme never touches them).
      uFire: { value: new THREE.Color(FIRE_LOOK.fire) },
      uEmber: { value: new THREE.Color(FIRE_LOOK.ember) },
      uChar: { value: new THREE.Color(FIRE_LOOK.char) },
      uFireMax: { value: FIRE_LOOK.max },
    }
    const shapeMaterial = createShapeMaterial(this.shapeUniforms)
    const iceMaterial = createShapeMaterial(this.shapeUniforms, { transparent: true })
    this.themed.shape = shapeMaterial
    this.themed.ice = iceMaterial
    this.nitroMaterial = createNitroMaterial()
    this.materials.push(shapeMaterial, iceMaterial, this.nitroMaterial.material)
    this.textures.push(...this.nitroMaterial.textures)
    const geometries = createFormGeometries()
    const makeBucket = (type: FormType, ice: boolean): Bucket => {
      // Instanced attributes live on the geometry, so each bucket gets its own copy.
      const geo = ice ? geometries[type].clone() : geometries[type]
      this.geometries.push(geo)
      let mat: THREE.InstancedBufferAttribute | null = null
      if (type !== 'nitro') {
        mat = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BODIES * 3), 3)
        mat.setUsage(THREE.DynamicDrawUsage)
        geo.setAttribute('aMat', mat)
      }
      const mesh = new THREE.InstancedMesh(
        geo,
        type === 'nitro' ? this.nitroMaterial.material : ice ? iceMaterial : shapeMaterial,
        MAX_BODIES,
      )
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BODIES * 3), 3)
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.count = 0
      mesh.visible = false
      // Instances roam the whole arena; skip per-mesh frustum culling.
      mesh.frustumCulled = false
      // Ice is drawn after every opaque shape, in a fixed order (it writes depth, so
      // its own instances never blend in an order that changes with the camera).
      mesh.renderOrder = ice ? 1 : 0
      this.scene.add(mesh)
      const bucket: Bucket = {
        key: ice ? `${type}:ice` : type,
        form: type,
        ice,
        mesh,
        list: [],
        colorDirty: true,
        mat,
        matDirty: true,
      }
      this.buckets.push(bucket)
      return bucket
    }
    for (const type of FORM_TYPES) this.opaqueBuckets[type] = makeBucket(type, false)
    for (const type of FORM_TYPES) {
      this.iceBuckets[type] = type === 'nitro' ? this.opaqueBuckets.nitro : makeBucket(type, true)
    }

    // ---------- Drag tether (floor marker + vertical guide) ----------
    this.tether = new THREE.Group()
    this.tether.visible = false
    const tetherRingGeo = new THREE.RingGeometry(0.42, 0.52, 40)
    tetherRingGeo.rotateX(-Math.PI / 2)
    const tetherMat = new THREE.MeshBasicMaterial({
      color: '#7cf3ff',
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
    })
    this.tether.add(new THREE.Mesh(tetherRingGeo, tetherMat))
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)])
    const lineMat = new THREE.LineBasicMaterial({ color: '#7cf3ff', transparent: true, opacity: 0.55, depthWrite: false })
    this.tetherLine = new THREE.Line(lineGeo, lineMat)
    this.tetherLine.frustumCulled = false
    this.tetherLine.visible = false
    this.scene.add(this.tetherLine, this.tether)
    this.geometries.push(tetherRingGeo, lineGeo)
    this.materials.push(tetherMat, lineMat)

    // ---------- Pooled effects ----------
    this.impactRings = new ImpactRings(this.scene)
    this.explosions = new Explosions(this.scene)
    this.fireFx = new FireParticles(this.scene)
    this.sand = new SandSim({ halfX: ARENA.halfX, halfZ: ARENA.halfZ, height: ARENA.height })
    this.sandFx = new SandFx(this.scene, this.sand, this.theme.sand)
    this.singularityFx = new SingularityFx(this.scene)
    this.laser = new LaserOverlay(host)
    this.puzzleFx = new PuzzleFx(this.scene)

    // ---------- Physics ----------
    this.world = new R.World({ x: 0, y: this.gravityY, z: 0 })
    this.world.timestep = FIXED_DT
    this.eventQueue = new R.EventQueue(true)
    this.ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })
    this.buildArenaColliders()

    // ---------- Input ----------
    // Our pointer handlers are registered BEFORE OrbitControls and in the capture
    // phase, so a grab / slice / singularity gesture can disable the controls
    // before they ever see the touch.
    this.canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true })
    this.canvas.addEventListener('pointermove', this.onPointerMove, { capture: true })
    this.canvas.addEventListener('pointerup', this.onPointerUp, { capture: true })
    this.canvas.addEventListener('pointercancel', this.onPointerUp, { capture: true })
    this.canvas.addEventListener('lostpointercapture', this.onLostCapture)
    // Pointers lifted over the HUD never reach the canvas; forget them globally.
    window.addEventListener('pointerup', this.onGlobalPointerEnd, true)
    window.addEventListener('pointercancel', this.onGlobalPointerEnd, true)
    this.canvas.addEventListener('contextmenu', this.onContextMenu)
    this.canvas.addEventListener('webglcontextlost', this.onContextLost)
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.controls = new OrbitControls(this.camera, this.canvas)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.09
    this.controls.enablePan = false
    this.controls.rotateSpeed = 0.75
    this.controls.zoomSpeed = 0.9
    this.controls.minDistance = 5
    this.controls.maxDistance = 34
    this.controls.maxPolarAngle = Math.PI * 0.49
    this.controls.target.set(0, 2, 0)
    this.controls.addEventListener('change', this.onControlsChange)
    this.controls.addEventListener('start', this.onControlsStart)
    this.applyModeToControls()

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(host)
    this.resize()
    this.resetCamera()

    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('devicemotion', this.onDeviceMotion)
    this.applyTheme()
    this.warmUpShaders()
    this.fpsWindowStart = performance.now()
    this.rafId = requestAnimationFrame(this.frame)
    this.emitStats()
  }

  /**
   * Compile every material up front, including pooled effects that start hidden
   * (tether, explosions, singularity, Nitro). Otherwise the first grab, cut or
   * blast stalls the main thread on a shader compile — a visible hitch on phones,
   * during which queued touch moves get merged.
   */
  private warmUpShaders(): void {
    const hidden: THREE.Object3D[] = []
    this.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o)
        o.visible = true
      }
    })
    const restore = () => {
      for (const o of hidden) o.visible = false
    }
    try {
      // Async where the driver can compile in parallel (traversal still happens
      // synchronously, so visibility can be restored right after); otherwise a
      // one-off synchronous compile while the loading screen fades out.
      if (this.renderer.extensions.has('KHR_parallel_shader_compile')) {
        void this.renderer.compileAsync(this.scene, this.camera).catch(() => undefined)
      } else {
        this.renderer.compile(this.scene, this.camera)
      }
    } catch {
      /* compile is an optimisation only */
    }
    restore()
  }

  // =====================================================================
  // Public API
  // =====================================================================

  /** Drop a new body. `element` is what it is made of (Nitro is always Standard). */
  spawn(kind: ShapeKind, element: ElementId = 'standard'): void {
    if (this.disposed || this.puzzle) return // no spawning in Puzzle mode
    if (!this.ensureCapacity(1)) return
    const g = this.gravityY
    const spread = Math.min(ARENA.halfX, ARENA.halfZ) - 1.2
    // Tests can queue exact drop points (upright, no spin) for the next spawns.
    const placed = this.spawnPlacements.shift()
    const pos =
      placed ??
      new THREE.Vector3(
        (Math.random() * 2 - 1) * spread,
        // Drop in from the side gravity pulls away from; float in the middle for zero-G.
        g > 0.01 ? 1.2 + Math.random() * 0.8 : g < -0.01 ? ARENA.height - 1.3 - Math.random() * 0.6 : ARENA.height * 0.5,
        (Math.random() * 2 - 1) * spread,
      )
    const quat = placed
      ? new THREE.Quaternion()
      : new THREE.Quaternion().setFromEuler(
          new THREE.Euler(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI),
        )
    const rnd = () => (placed ? 0 : (Math.random() - 0.5) * 2)
    this.createBody({
      form: spawnForm(kind),
      material: kind,
      element,
      pos,
      quat,
      angvel: new THREE.Vector3(rnd(), rnd(), rnd()),
      linvel: Math.abs(g) < 0.01 ? new THREE.Vector3(rnd() * 0.75, rnd() * 0.75, rnd() * 0.75) : undefined,
      colorIndex: kind === 'nitro' ? -1 : nextColorIndex(),
      popIn: true,
      grace: 'spawn',
    })
    haptics.tick()
  }

  clearAll(): void {
    if (this.puzzle) return // Clear All is a sandbox tool
    if (this.drag) this.endDrag(false)
    for (const obj of [...this.alive]) this.despawn(obj, 'shrink')
    this.fractureQueue = []
    this.detonations = []
    this.resetHeat()
    // Every grain goes too (back to the pool).
    this.sand.clear()
    this.markActive()
  }

  setGravity(y: number): void {
    // Puzzle mode locks gravity to Earth; remember the choice for when the sandbox returns.
    if (this.puzzle && this.stash) {
      this.stash.gravity = y
      return
    }
    const wasZero = Math.abs(this.gravityY) < 0.01
    this.gravityY = y
    const g = this.world.gravity
    this.world.gravity = { x: this.tremor ? g.x : 0, y, z: this.tremor ? g.z : 0 }
    const nowZero = Math.abs(y) < 0.01
    for (const obj of this.alive) {
      if (!obj.body || obj === this.drag?.obj) continue
      obj.body.wakeUp()
      // Entering zero-G: a gentle lift so resting bodies visibly drift off the floor.
      if (nowZero && !wasZero) {
        obj.body.applyImpulse(
          {
            x: (Math.random() - 0.5) * 0.8 * obj.mass,
            y: (0.6 + Math.random() * 0.9) * obj.mass * (this.gravitySign < 0 ? 1 : -1),
            z: (Math.random() - 0.5) * 0.8 * obj.mass,
          },
          true,
        )
      }
    }
    if (!nowZero) this.gravitySign = Math.sign(y)
    // Sand follows the new gravity: every grain wakes.
    this.sand.wakeAll()
    this.markActive()
  }

  setMaterial(restitution: number, friction: number): void {
    if (this.puzzle && this.stash) {
      this.stash.restitution = restitution
      this.stash.friction = friction
      return
    }
    const frictionChanged = friction !== this.friction
    this.restitution = restitution
    this.friction = friction
    for (const obj of this.alive) {
      if (!obj.collider) continue
      obj.collider.setRestitution(materialRestitution(obj.material, restitution, obj.element))
      obj.collider.setFriction(materialFriction(obj.material, friction, obj.element))
      // Resting bodies only notice a friction change (e.g. ice) once they're awake;
      // restitution takes effect on the next impact anyway.
      if (frictionChanged && obj !== this.drag?.obj) obj.body?.wakeUp()
    }
    this.markActive()
  }

  setDestructible(on: boolean): void {
    if (this.puzzle && this.stash) {
      this.stash.destructible = on
      return
    }
    this.destructible = on
    if (!on) {
      for (const obj of this.fractureQueue) {
        obj.pendingFracture = false
        // A burned-out body waiting to crumble chars in place instead.
        if (obj.crumbling) this.charInPlace(obj)
      }
      this.fractureQueue = []
    }
  }

  setMode(mode: InteractionMode): void {
    this.mode = mode
    if (mode !== 'interact' && this.drag) this.endDrag(true)
    if (mode !== 'slice' && this.slice) this.endSlice()
    if (mode !== 'torch') this.endTorch()
    if (mode !== 'pour') this.endPour()
    this.applyModeToControls()
  }

  /**
   * Choose a singularity. With none placed, the type is armed and the next tap
   * in the arena places it; with one placed, it switches type in place (there is
   * never more than one). `null` dismisses it.
   */
  setSingularity(type: SingularityType | null): void {
    if (this.puzzle && type !== null) return // no singularities in Puzzle mode
    if (type === null) {
      this.dismissSingularity()
      return
    }
    if (this.singularity) {
      if (this.singularity.type !== type) {
        this.releaseCore()
        this.singularity.type = type
        this.singularity.pulseT = 0
        this.singularityFx.setType(type)
        this.wakeAll()
      }
      this.armedSingularity = null
    } else {
      this.armedSingularity = type
    }
    this.notifySingularity()
    this.markActive()
  }

  resetCamera(): void {
    const aspect = this.camera.aspect || 1
    const vFov = THREE.MathUtils.degToRad(this.camera.fov)
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect)
    // Drop any leftover orbit momentum first (damping would keep turning the
    // camera for a few frames after the reset otherwise).
    this.controls.enableDamping = false
    this.controls.update()
    this.controls.enableDamping = true
    if (this.puzzle) {
      // Puzzle: fit just this level's range into the band the HUD and deck leave.
      const { look, dist } = this.fitPuzzleCamera(this.puzzle.level)
      this.controls.target.copy(look)
      this.camera.position.copy(look).addScaledVector(_puzzleViewDir, dist)
      this.controls.maxDistance = 34
      this.controls.update()
      this.cameraAtDefault = true
      this.needsRender = true
      return
    }
    // Sandbox: the whole arena.
    const needH = (ARENA.halfX * 1.32) / Math.tan(hFov / 2)
    const needV = (ARENA.height * 0.62) / Math.tan(vFov / 2)
    const dist = THREE.MathUtils.clamp(Math.max(needH, needV), 11, 30)
    const polar = THREE.MathUtils.degToRad(57)
    const target = _arenaCenter
    this.controls.target.copy(target)
    this.camera.position.set(target.x, target.y + Math.cos(polar) * dist, target.z + Math.sin(polar) * dist)
    this.controls.maxDistance = Math.max(34, dist * 1.4)
    this.controls.update()
    this.needsRender = true
  }

  /**
   * The default Puzzle view: looking down the range at a fixed angle, at the
   * distance that fits the level (cradle, pedestal, blocks and the target marker)
   * inside the visible band, with the look-at point centred on that content.
   */
  private fitPuzzleCamera(level: PuzzleLevel): { look: THREE.Vector3; dist: number } {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    const band = this.puzzleBand ?? { left: 0, top: 0, right: w, bottom: h }
    const fitX = ((band.right - band.left) / w) * PUZZLE_VIEW.fill
    const fitY = ((band.bottom - band.top) / h) * PUZZLE_VIEW.fill
    const pts: THREE.Vector3[] = []
    // The ball in its cradle (the pad and fork feet may run under the deck).
    const [bx, by, bz] = level.ball
    const r = PUZZLE.ballRadius
    pts.push(new THREE.Vector3(bx, by + r, bz), new THREE.Vector3(bx, by - r, bz + r))
    pts.push(new THREE.Vector3(bx - r, by, bz), new THREE.Vector3(bx + r, by, bz))
    const boxTop = (c: readonly number[], hx: number, hy: number, hz: number) => {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push(new THREE.Vector3(c[0] + sx * hx, c[1] + hy, c[2] + sz * hz))
    }
    boxTop(level.pedestal.center, ...level.pedestal.half)
    for (const wall of level.walls) boxTop(wall.center, ...wall.half)
    for (const b of level.blocks) {
      const [hx, hy, hz] = b.half ?? (b.kind === 'nitro' ? [0.475, 0.475, 0.475] : [BLOCK_HALF, BLOCK_HALF, BLOCK_HALF])
      boxTop(b.pos, hx, hy, hz)
      if (b.kind === 'target') pts.push(new THREE.Vector3(b.pos[0], b.pos[1] + hy + 0.5, b.pos[2]))
    }
    const cam = new THREE.PerspectiveCamera(this.camera.fov, w / h, 0.1, 200)
    const look = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3())
    const extent = (dist: number) => {
      cam.position.copy(look).addScaledVector(_puzzleViewDir, dist)
      cam.lookAt(look)
      cam.updateMatrixWorld()
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (const p of pts) {
        const q = _v1.copy(p).project(cam)
        x0 = Math.min(x0, q.x)
        x1 = Math.max(x1, q.x)
        y0 = Math.min(y0, q.y)
        y1 = Math.max(y1, q.y)
      }
      return { w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 }
    }
    let dist = 12
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)
    for (let iter = 0; iter < 4; iter++) {
      let lo = 3
      let hi = 40
      for (let k = 0; k < 28; k++) {
        const mid = (lo + hi) / 2
        const e = extent(mid)
        if (e.w <= 2 * fitX && e.h <= 2 * fitY) hi = mid
        else lo = mid
      }
      dist = hi
      // Re-centre the content (the projection isn't linear in depth, so iterate).
      const e = extent(dist)
      const up = _v2.setFromMatrixColumn(cam.matrixWorld, 1).normalize()
      const right = _v3.setFromMatrixColumn(cam.matrixWorld, 0).normalize()
      look.addScaledVector(up, e.cy * tanV * dist).addScaledVector(right, e.cx * tanV * cam.aspect * dist)
    }
    return { look, dist: THREE.MathUtils.clamp(dist, 4, 30) }
  }

  /**
   * Frame the arena inside a rectangle of the canvas (CSS px), e.g. the area left
   * uncovered by an open drawer. Pass null to use the full screen again.
   * 'zoom' scales the whole view into the rectangle; 'band' only moves its centre
   * there (Puzzle mode, which fits its own camera to the band instead).
   */
  setFocusRect(
    rect: { left: number; top: number; right: number; bottom: number } | null,
    fit: 'zoom' | 'band' = 'zoom',
  ): void {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    if (!rect) {
      this.viewTarget = { cx: 0.5, cy: 0.5, zoom: 1 }
      return
    }
    const left = THREE.MathUtils.clamp(rect.left, 0, w - 1)
    const right = THREE.MathUtils.clamp(rect.right, left + 1, w)
    const top = THREE.MathUtils.clamp(rect.top, 0, h - 1)
    const bottom = THREE.MathUtils.clamp(rect.bottom, top + 1, h)
    this.viewTarget = {
      cx: (left + right) / 2 / w,
      cy: (top + bottom) / 2 / h,
      zoom: fit === 'band' ? 1 : THREE.MathUtils.clamp(Math.min((right - left) / w, (bottom - top) / h), 0.5, 1),
    }
    if (fit === 'band') {
      const prev = this.puzzleBand
      this.puzzleBand = { left, top, right, bottom }
      const changed =
        !prev ||
        Math.abs(prev.top - top) > 1 ||
        Math.abs(prev.bottom - bottom) > 1 ||
        Math.abs(prev.right - prev.left - (right - left)) > 1
      // Refit the default Puzzle view when the band changes (rotation, deck swap),
      // unless the player has moved the camera since.
      if (changed && this.puzzle && this.cameraAtDefault) this.resetCamera()
    }
  }

  get bodyCount(): number {
    return this.alive.length
  }

  get isFrozen(): boolean {
    return this.frozen
  }

  // ---------- Themes ----------

  setTheme(id: ThemeId): void {
    const next = THEMES[id]
    if (!next || next === this.theme) return
    this.theme = next
    this.applyTheme()
  }

  /** Retint the arena, lights and every live instance for the active theme. */
  private applyTheme(): void {
    const t = this.theme
    const bg = this.scene.background as THREE.Color
    bg.set(t.background)
    const fog = this.scene.fog as THREE.Fog
    fog.color.set(t.background)
    fog.near = t.fogNear
    fog.far = t.fogFar
    this.hemiLight.color.set(t.hemiSky)
    this.hemiLight.groundColor.set(t.hemiGround)
    this.hemiLight.intensity = t.hemiIntensity
    this.dirLight.intensity = t.sunIntensity
    this.rimLight.color.set(t.rim)
    const m = this.themed
    m.floor.color.set(t.floor)
    m.floor.userData.uniforms.uLine.value.set(t.floorLine)
    m.floor.userData.uniforms.uLineStrength.value = t.floorLineStrength
    m.outer.color.set(t.outerGround)
    m.outer.userData.uniforms.uLine.value.set(t.outerLine)
    m.wall.uniforms.uColor.value.set(t.glass)
    m.wall.uniforms.uOpacity.value = t.glassOpacity
    m.ceiling.uniforms.uColor.value.set(t.glass)
    m.ceiling.uniforms.uOpacity.value = t.glassOpacity * 0.5
    m.edges.color.set(t.edges)
    m.edges.opacity = t.edgesOpacity
    m.stars.color.set(t.stars)
    m.stars.opacity = t.starsOpacity
    m.stars.visible = t.starsOpacity > 0
    this.sandFx.setColor(t.sand)
    this.puzzleFx.applyTheme(t)
    // Element looks are uniform values (shared by the opaque and the ice material),
    // so a theme switch retunes them without compiling a shader.
    const u = this.shapeUniforms
    u.uGlow.value = t.shapeGlow
    u.uRim.value = t.shapeRim
    const looks = ELEMENT_LOOKS[t.id]
    for (const id of ELEMENT_IDS) {
      const i = ELEMENT_INDEX[id]
      u.uElemRough.value[i] = looks[id].roughness
      u.uElemMetal.value[i] = looks[id].metalness
      u.uElemSheen.value[i] = looks[id].sheen
    }
    m.shape.roughness = looks.standard.roughness
    m.ice.opacity = looks.ice.opacity
    // Bodies keep palette indices; re-derive their colours and flag every bucket so
    // the next frame rewrites instanceColor via setColorAt + needsUpdate.
    for (const b of this.buckets) {
      for (const obj of b.list) obj.color = this.colorFor(obj.colorIndex, obj.shade, obj.element)
      b.colorDirty = true
    }
    this.markActive()
  }

  /** Base colour of a body: Standard keeps the palette colour, other elements use their own tint. */
  private colorFor(index: number, shade: number, element: ElementId = 'standard'): THREE.Color {
    if (element !== 'standard' && index !== TARGET_INDEX) {
      const c = new THREE.Color().setStyle(ELEMENT_LOOKS[this.theme.id][element].tint, THREE.SRGBColorSpace)
      if (shade) c.offsetHSL(0, 0, shade)
      return c
    }
    if (index < 0) {
      // Puzzle pieces keep fixed colours in every theme; Nitro's texture carries its own.
      const fixed =
        index === TARGET_INDEX ? TARGET_COLOR : index === STONE_INDEX ? STONE_COLOR : index === HEAVY_INDEX ? HEAVY_COLOR : null
      if (!fixed) return new THREE.Color('#ffffff')
      const c = new THREE.Color().setStyle(fixed, THREE.SRGBColorSpace)
      if (shade) c.offsetHSL(0, 0, shade)
      return c
    }
    const palette = this.theme.shapes
    const c = new THREE.Color().setStyle(palette[index % palette.length], THREE.SRGBColorSpace)
    if (shade) c.offsetHSL(0, 0, shade)
    return c
  }

  // ---------- Freeze ----------

  /**
   * Freeze stops world.step() but keeps rendering, so the camera can orbit, pan
   * and zoom around the paused action. Grab / slice / singularity gestures are
   * suspended (they need the solver); one finger orbits, two fingers pinch/pan.
   */
  setFrozen(frozen: boolean): void {
    if (frozen === this.frozen) return
    if (frozen && this.puzzle) return // the puzzle runs in real time
    this.frozen = frozen
    if (frozen) {
      if (this.drag) this.endDrag(false)
      if (this.slice) this.endSlice()
      if (this.singularityGesture) this.endSingularityGesture(false)
      this.endTorch()
      this.endPour()
      this.accumulator = 0
    } else {
      // Freeze release: every grain wakes (the world may have changed around it).
      this.sand.wakeAll()
    }
    this.audio?.freeze(frozen)
    this.applyModeToControls()
    this.markActive()
    this.opts.onFrozenChange?.(frozen)
  }

  // ---------- Tremor ----------

  /**
   * Earthquake: oscillate horizontal gravity (g_x = sin(2πft)·6 m/s²) for 1.2 s
   * with a few small vertical bounces, then let it decay. Rapier does not wake
   * sleeping bodies when world.gravity changes, so every body is woken first.
   */
  triggerTremor(): boolean {
    if (this.disposed || this.frozen || this.tremor || this.puzzle) return false
    this.tremorWoken = 0
    for (const obj of this.alive) {
      if (!obj.body || obj === this.drag?.obj) continue
      obj.body.wakeUp()
      this.tremorWoken++
    }
    this.tremor = { t: 0, duration: TREMOR.duration, bounces: 0 }
    this.lastTremor = { start: this.simTime, end: null }
    this.sand.wakeAll()
    this.calmTime = 0
    haptics.tremor()
    this.audio?.tremor(TREMOR.duration)
    this.opts.onTremorChange?.(true)
    this.markActive()
    return true
  }

  /** Shake gesture: a linear-acceleration spike above 18 m/s² starts a tremor. */
  private onDeviceMotion = (e: DeviceMotionEvent): void => {
    const a = e.acceleration
    let magnitude: number
    if (a && a.x !== null && a.y !== null && a.z !== null) {
      magnitude = Math.hypot(a.x, a.y, a.z)
    } else {
      const g = e.accelerationIncludingGravity
      if (!g || g.x === null || g.y === null || g.z === null) return
      magnitude = Math.abs(Math.hypot(g.x, g.y, g.z) - 9.81)
    }
    if (magnitude < TREMOR.shakeThreshold) return
    const now = performance.now()
    if (now - this.lastShakeAt < TREMOR.shakeCooldownMs) return
    this.lastShakeAt = now
    this.triggerTremor()
  }

  private stepTremor(): void {
    const tr = this.tremor
    if (!tr) return
    tr.t += FIXED_DT
    const { duration, frequency, amplitude, attack, release } = TREMOR
    if (tr.t >= duration) {
      this.tremor = null
      if (this.lastTremor) this.lastTremor.end = this.simTime
      this.world.gravity = { x: 0, y: this.gravityY, z: 0 }
      this.opts.onTremorChange?.(false)
      return
    }
    // Envelope: quick attack, sustain, then a settling decay to zero at `duration`.
    const env = Math.min(1, tr.t / attack) * Math.min(1, (duration - tr.t) / release)
    const gx = Math.sin(2 * Math.PI * frequency * tr.t) * amplitude * env
    const gz = Math.sin(2 * Math.PI * frequency * 0.73 * tr.t + 1.3) * amplitude * 0.35 * env
    this.world.gravity = { x: gx, y: this.gravityY, z: gz }
    // Keep everything awake while the ground shakes (bodies could doze off mid-quake).
    if (this.stepCount % 6 === 0) {
      for (const obj of this.alive) if (obj.body && obj !== this.drag?.obj) obj.body.wakeUp()
      this.sand.wakeAll()
    }
    // A few subtle vertical bounces off the "down" surface.
    const due = Math.floor((tr.t / duration) * TREMOR.bounces)
    if (due > tr.bounces && Math.abs(this.gravityY) > 0.01) {
      tr.bounces = due
      const up = this.gravityY < 0 ? 1 : -1
      for (const obj of this.alive) {
        const body = obj.body
        if (!body || obj === this.drag?.obj) continue
        const nearDown =
          up > 0 ? obj.currPos.y < obj.radius + 0.6 : obj.currPos.y > ARENA.height - obj.radius - 0.6
        if (!nearDown) continue
        const dv = TREMOR.bounceSpeed * env * (0.7 + Math.random() * 0.6)
        body.applyImpulse({ x: 0, y: up * dv * obj.mass, z: 0 }, true)
      }
      // Grains near the down surface get the same kick.
      this.sand.bounce(up, 0.6 + SAND.radius, TREMOR.bounceSpeed * env)
    }
  }

  // ---------- Puzzle mode ----------

  get isPuzzle(): boolean {
    return this.puzzle !== null
  }

  /**
   * Swap the sandbox for the puzzle test range. The sandbox is captured with the
   * save serializer (debris skipped, sliced sizes kept) into memory only — the
   * save slots are never touched — and restored through loadScene on exit.
   */
  enterPuzzle(levelIndex = 0): boolean {
    if (this.disposed || this.puzzle) return false
    this.stash = {
      scene: this.serializeScene(),
      frozen: this.frozen,
      gravity: this.gravityY,
      restitution: this.restitution,
      friction: this.friction,
      destructible: this.destructible,
      camera: { position: this.camera.position.clone(), target: this.controls.target.clone() },
    }
    // Clean slate: no gestures, no quake (gravity restored), no singularity (its
    // drone fades out), and the clock running.
    if (this.drag) this.endDrag(false)
    if (this.slice) this.endSlice()
    if (this.singularityGesture) this.endSingularityGesture(false)
    this.stopTremor()
    this.setSingularity(null)
    this.setFrozen(false)
    for (const obj of [...this.alive]) this.despawn(obj, 'instant')
    this.fractureQueue = []
    this.detonations = []
    // Sand is not stashed: every grain is gone for good, and Pour is off in Puzzle mode.
    this.endPour()
    this.sand.clear()
    // Heat and fire pause in Puzzle mode; every fire goes out (burning bodies are in the
    // stash as charred) and the sandbox comes back cold.
    this.endTorch()
    this.resetHeat()
    this.explosions.clear()
    // Puzzle physics: Earth gravity, fixed materials, breakable structures.
    this.setGravity(PUZZLE.gravity)
    this.setMaterial(PUZZLE.restitution, PUZZLE.friction)
    this.destructible = true
    this.puzzleResults = []
    this.lastLaunch = null
    this.puzzle = this.buildRange(levelIndex)
    this.spawnPuzzleBodies()
    this.puzzleFx.setVisible(true)
    this.resetCamera()
    this.applyModeToControls()
    this.markActive()
    this.notifyPuzzle()
    return true
  }

  /** Leave Puzzle mode: tear the range down, restore the player's settings and their sandbox. */
  exitPuzzle(): boolean {
    const p = this.puzzle
    if (!p) return false
    if (this.launch) this.endLaunch(false)
    this.clearRange(p)
    this.puzzleFx.setVisible(false)
    this.puzzle = null
    const stash = this.stash
    this.stash = null
    if (stash) {
      this.setGravity(stash.gravity)
      this.setMaterial(stash.restitution, stash.friction)
      this.setDestructible(stash.destructible)
      // The existing load path (zero velocities, resting bodies asleep). It freezes
      // the scene; put the clock back the way the player left it.
      this.loadScene(stash.scene)
      this.setFrozen(stash.frozen)
      this.controls.enableDamping = false
      this.controls.update()
      this.controls.enableDamping = true
      this.controls.target.copy(stash.camera.target)
      this.camera.position.copy(stash.camera.position)
      this.controls.update()
    }
    this.applyModeToControls()
    this.markActive()
    this.notifyPuzzle()
    return true
  }

  /** Rebuild the level and reload the shot (any pending result is dropped). */
  resetPuzzle(): void {
    const p = this.puzzle
    if (!p) return
    if (this.launch) this.endLaunch(false)
    this.clearBodies()
    p.shots = p.maxShots
    p.fired = false
    p.ballState = 'ready'
    p.launchedAt = null
    p.result = null
    this.spawnPuzzleBodies()
    this.markActive()
    this.notifyPuzzle()
  }

  /** Switch to another level (the UI only offers unlocked ones). */
  setPuzzleLevel(index: number): boolean {
    const p = this.puzzle
    if (!p || !Number.isInteger(index) || index < 0 || index >= PUZZLE_LEVELS.length) return false
    if (this.launch) this.endLaunch(false)
    this.clearRange(p)
    this.puzzle = this.buildRange(index)
    this.spawnPuzzleBodies()
    this.resetCamera()
    this.applyModeToControls()
    this.markActive()
    this.notifyPuzzle()
    return true
  }

  get puzzleLevelCount(): number {
    return PUZZLE_LEVELS.length
  }

  /** The level's fixed scenery (pedestal + walls) and a fresh puzzle state. */
  private buildRange(levelIndex: number): PuzzleState {
    const index = THREE.MathUtils.clamp(Math.floor(levelIndex) || 0, 0, PUZZLE_LEVELS.length - 1)
    const level = PUZZLE_LEVELS[index]
    const R = this.R
    const scenery = this.world.createRigidBody(R.RigidBodyDesc.fixed())
    const sceneryColliders: number[] = []
    const addBox = (box: LevelBox, surface: ArenaSurface) => {
      const [hx, hy, hz] = box.half
      const [cx, cy, cz] = box.center
      const collider = this.world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(cx, cy, cz)
          .setFriction(1)
          .setRestitution(0)
          .setFrictionCombineRule(R.CoefficientCombineRule.Min)
          .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
          .setContactForceEventThreshold(1e12),
        scenery,
      )
      // Impacts on the scenery ring, rumble and can fracture, like the arena itself.
      this.arenaSurfaces.set(collider.handle, surface)
      sceneryColliders.push(collider.handle)
    }
    const top = levelPedestalTop(level)
    addBox(level.pedestal, { normal: new THREE.Vector3(0, 1, 0), axis: 'y', coord: top })
    for (const wall of level.walls) {
      addBox(wall, { normal: new THREE.Vector3(0, 0, 1), axis: 'z', coord: wall.center[2] + wall.half[2] })
    }
    this.puzzleFx.setLevel(level)
    return {
      levelIndex: index,
      level,
      anchor: new THREE.Vector3(...level.ball),
      shots: PUZZLE.maxShots,
      maxShots: PUZZLE.maxShots,
      fired: false,
      ballState: 'ready',
      ball: null,
      target: null,
      scenery,
      sceneryColliders,
      // More than half a block height below the pedestal top.
      winBelow: top - BLOCK_HALF,
      launchedAt: null,
      result: null,
    }
  }

  private clearBodies(): void {
    for (const obj of [...this.alive]) this.despawn(obj, 'instant')
    this.fractureQueue = []
    this.detonations = []
    this.explosions.clear()
    this.calmTime = 0
  }

  private clearRange(p: PuzzleState): void {
    this.clearBodies()
    for (const h of p.sceneryColliders) this.arenaSurfaces.delete(h)
    this.world.removeRigidBody(p.scenery)
  }

  /**
   * The level's blocks (asleep, unbreakable until the first shot), the target and
   * the heavy ball, held kinematic in the slingshot cradle until it is fired.
   */
  private spawnPuzzleBodies(): void {
    const p = this.puzzle
    if (!p) return
    const { ballRadius, ballMass } = PUZZLE
    p.target = null
    for (const b of p.level.blocks) {
      const pos = new THREE.Vector3(...b.pos)
      let obj: PhysObject
      if (b.kind === 'nitro') {
        obj = this.createBody({
          form: NITRO_FORM(),
          material: 'nitro',
          pos,
          quat: new THREE.Quaternion(),
          colorIndex: -1,
          popIn: true,
          sleeping: true,
          role: 'block',
        })
      } else {
        const [hx, hy, hz] = b.half ?? [BLOCK_HALF, BLOCK_HALF, BLOCK_HALF]
        const density = b.density ?? PUZZLE.blockDensity
        const target = b.kind === 'target'
        obj = this.createBody({
          form: makeForm('box', hx, hy, hz),
          material: 'cube',
          pos,
          quat: new THREE.Quaternion(),
          mass: density * 8 * hx * hy * hz,
          colorIndex: target ? TARGET_INDEX : density >= HEAVY_DENSITY ? HEAVY_INDEX : STONE_INDEX,
          popIn: true,
          sleeping: true,
          role: target ? 'target' : 'block',
          // The target never shatters: it has to be knocked off whole.
          unbreakable: target,
        })
        if (target) p.target = obj
      }
      obj.graceUntil = Infinity // no breaking or detonating until the first shot
      obj.awaitingFirstImpact = false
    }
    p.ball = this.createBody({
      form: makeForm('sphere', ballRadius),
      material: 'launcher',
      pos: p.anchor.clone(),
      quat: new THREE.Quaternion(),
      mass: ballMass,
      colorIndex: 3,
      popIn: true,
      kinematic: true,
      role: 'ball',
      unbreakable: true,
    })
    this.puzzleFx.updateBands(p.anchor)
  }

  private notifyPuzzle(): void {
    const p = this.puzzle
    this.opts.onPuzzleChange?.({
      active: p !== null,
      level: p?.levelIndex ?? 0,
      shots: p?.shots ?? 0,
      maxShots: p?.maxShots ?? PUZZLE.maxShots,
      ballState: p?.ballState ?? 'ready',
      result: p?.result ?? null,
    })
  }

  /** End a quake immediately and put gravity back to normal. */
  private stopTremor(): void {
    if (!this.tremor) return
    this.tremor = null
    if (this.lastTremor) this.lastTremor.end = this.simTime
    this.world.gravity = { x: 0, y: this.gravityY, z: 0 }
    this.audio?.cancel('tremor')
    this.opts.onTremorChange?.(false)
  }

  private hitsBall(clientX: number, clientY: number): boolean {
    const ball = this.puzzle?.ball
    if (!ball) return false
    const rect = this.canvas.getBoundingClientRect()
    const c = _v1.copy(ball.currPos).project(this.camera)
    const cx = rect.left + ((c.x + 1) / 2) * rect.width
    const cy = rect.top + ((1 - c.y) / 2) * rect.height
    const screenUp = _v3.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize()
    const e = _v2.copy(ball.currPos).addScaledVector(screenUp, ball.radius).project(this.camera)
    const pr = Math.hypot((e.x - c.x) * 0.5 * rect.width, (e.y - c.y) * 0.5 * rect.height)
    return Math.hypot(clientX - cx, clientY - cy) <= Math.max(PUZZLE.touchRadius, pr * 1.3)
  }

  /** Keep a pouch position inside the reachable space (above the floor, inside the arena). */
  private clampPouch(pouch: THREE.Vector3): void {
    const r = PUZZLE.ballRadius
    pouch.y = Math.max(pouch.y, r + 0.12)
    pouch.x = THREE.MathUtils.clamp(pouch.x, -ARENA.halfX + r, ARENA.halfX - r)
    pouch.z = THREE.MathUtils.clamp(pouch.z, -ARENA.halfZ + r, ARENA.halfZ - r)
  }

  /** Move the pouch to the finger's point on the fixed aim plane and refresh the arc. */
  private updateLaunch(clientX: number, clientY: number): void {
    const l = this.launch
    const p = this.puzzle
    if (!l || !p) return
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(PUZZLE.aimNormal, p.anchor)
    if (!this.pointerToPlane(clientX, clientY, plane, _v2)) return
    const pull = _v2.sub(p.anchor)
    if (pull.length() > PUZZLE.maxPull) pull.setLength(PUZZLE.maxPull)
    l.pouch.copy(p.anchor).add(pull)
    this.clampPouch(l.pouch)
    const aim = this.launchAim(l.pouch)
    const n = aim
      ? predictTrajectory(l.pouch, aimVelocity(aim, _v3), PUZZLE.gravity, ARENA, this.puzzleFx.trajectory)
      : 0
    this.puzzleFx.setTrajectory(n)
    this.needsRender = true
  }

  /** The aim for a pouch position, or null when the pull is too short to fire. */
  private launchAim(pouch: THREE.Vector3): LaunchAim | null {
    const p = this.puzzle
    return p ? aimFromPull(_pull.subVectors(pouch, p.anchor)) : null
  }

  /** Finger lifted: fire if the pull was long enough, otherwise let the ball return to the cradle. */
  private endLaunch(fire: boolean): void {
    const l = this.launch
    const p = this.puzzle
    if (!l) return
    this.launch = null
    try {
      if (this.canvas.hasPointerCapture(l.pointerId)) this.canvas.releasePointerCapture(l.pointerId)
    } catch {
      /* pointer already gone */
    }
    this.puzzleFx.setTrajectory(0)
    const aim = fire ? this.launchAim(l.pouch) : null
    if (p && aim && p.shots > 0 && p.ball?.body) {
      this.fireBall(aim)
    } else if (p) {
      p.ballState = 'ready'
    }
    this.applyModeToControls()
    this.markActive()
    this.notifyPuzzle()
  }

  /** Release the ball with an aim: one shot spent, the level goes live and the result clock starts. */
  private fireBall(aim: LaunchAim): void {
    const p = this.puzzle
    const ball = p?.ball
    if (!p || !ball?.body) return
    const v = aimVelocity(aim, new THREE.Vector3())
    ball.body.setBodyType(this.R.RigidBodyType.Dynamic, true)
    ball.body.setLinvel({ x: v.x, y: v.y, z: v.z }, true)
    ball.body.setAngvel({ x: -v.z * 0.6, y: 0, z: v.x * 0.6 }, true)
    p.shots--
    p.fired = true
    p.ballState = 'flying'
    p.launchedAt = this.simTime
    p.result = null
    // From the first shot on, blocks can break and Nitro can go off.
    for (const obj of this.alive) if (obj.role === 'block' || obj.role === 'target') obj.graceUntil = this.simTime
    this.lastLaunch = {
      power: aim.power,
      pitchDeg: THREE.MathUtils.radToDeg(aim.pitch),
      yawDeg: THREE.MathUtils.radToDeg(aim.yaw),
      speed: aim.speed,
      from: ball.currPos.toArray(),
      velocity: v.toArray(),
    }
    this.puzzleFx.updateBands(p.anchor)
    haptics.launch()
    this.audio?.launch(aim.power)
  }

  /**
   * Decide the shot, once. A win is immediate: the target's centre dropped more
   * than half a block below the pedestal top. A loss waits until everything has
   * settled, checked from PUZZLE.settleFrom s after launch, and is forced at
   * PUZZLE.settleMax s (a still-moving target keeps it open until then).
   */
  private evaluatePuzzle(): void {
    const p = this.puzzle
    if (!p || !p.fired || p.result || p.launchedAt === null) return
    const target = p.target
    if (!target?.body) return
    const since = this.simTime - p.launchedAt
    if (target.currPos.y < p.winBelow) {
      this.decidePuzzle('won', since)
    } else if (since >= PUZZLE.settleMax - 1e-6) {
      this.decidePuzzle('lost', since)
    } else if (since >= PUZZLE.settleFrom - 1e-6 && this.puzzleSettled()) {
      this.decidePuzzle('lost', since)
    }
  }

  private isSettled(obj: PhysObject): boolean {
    const body = obj.body
    if (!body || body.isSleeping()) return true
    const lv = body.linvel()
    const av = body.angvel()
    return (
      lv.x * lv.x + lv.y * lv.y + lv.z * lv.z <= PUZZLE.settleSpeed ** 2 &&
      av.x * av.x + av.y * av.y + av.z * av.z <= PUZZLE.settleSpin ** 2
    )
  }

  /** Every body at rest (asleep or slower than the settle thresholds), nothing about to go off. */
  private puzzleSettled(): boolean {
    if (this.detonations.length || this.fractureQueue.length) return false
    for (const obj of this.alive) if (obj.dieT === null && !this.isSettled(obj)) return false
    return true
  }

  /** The target while the marker should show (alive, shot not yet decided). */
  private markedTarget(): PhysObject | null {
    const p = this.puzzle
    const t = p?.target
    return p && t && t.body && t.dieT === null && !p.result ? t : null
  }

  private decidePuzzle(outcome: PuzzleResult, since: number): void {
    const p = this.puzzle
    if (!p || p.result) return
    p.result = outcome
    const target = p.target
    this.puzzleResults.push({
      level: p.levelIndex,
      outcome,
      sinceLaunch: since,
      simTime: this.simTime,
      targetY: target?.currPos.y ?? null,
      targetMoving: target ? !this.isSettled(target) : false,
      settled: this.puzzleSettled(),
    })
    if (outcome === 'won') {
      this.audio?.victory()
      haptics.victory()
    } else {
      this.audio?.defeat()
    }
    this.markActive()
    this.notifyPuzzle()
  }

  // ---------- Digital taxidermy (save / load) ----------

  /** Snapshot of the permanent bodies: debris and despawning bodies are skipped. */
  serializeScene(): SavedScene {
    const bodies: SavedBody[] = []
    for (const o of this.alive) {
      if (o.isDebris || !o.body || o.dieT !== null) continue
      bodies.push({
        type: o.form.type,
        dimensions: [o.form.d.x, o.form.d.y, o.form.d.z],
        scale: [o.scale.x, o.scale.y, o.scale.z],
        isSliced: o.isSliced,
        position: [o.currPos.x, o.currPos.y, o.currPos.z],
        rotation: [o.currQuat.x, o.currQuat.y, o.currQuat.z, o.currQuat.w],
        colorIndex: o.colorIndex,
        material: o.material,
        element: o.element,
        // Burning (or crumbling) bodies are saved as charred: a load never relights them.
        ...(o.hasBurned || o.burning ? { hasBurned: true } : {}),
        mass: o.mass,
        sleeping: o.body.isSleeping(),
      })
    }
    return { version: 1, savedAt: Date.now(), bodies }
  }

  /**
   * Replace the world with a saved scene. Bodies come back with zero velocity
   * and the simulation frozen, so the scene holds still until the player thaws it
   * (bodies that were resting are restored asleep and stay put even then).
   */
  loadScene(scene: SavedScene): number {
    if (this.puzzle) return 0 // save slots are sandbox-only
    if (this.drag) this.endDrag(false)
    if (this.slice) this.endSlice()
    for (const obj of [...this.alive]) this.despawn(obj, 'instant')
    this.fractureQueue = []
    this.detonations = []
    // Saves hold no sand: a loaded scene starts without any.
    this.endPour()
    this.sand.clear()
    // Elements and charred wood are saved; temperatures, pins, melt progress and
    // fires start over (cold, nothing burning).
    this.resetHeat()
    let restored = 0
    for (const b of scene.bodies.slice(0, MAX_BODIES)) {
      if (!FORM_TYPES.includes(b.type) || !(b.material in MATERIAL_SPECS)) continue
      const [x, y, z] = b.position
      const [qx, qy, qz, qw] = b.rotation
      if (![x, y, z, qx, qy, qz, qw, ...b.dimensions].every(Number.isFinite)) continue
      const obj = this.createBody({
        form: makeForm(b.type, b.dimensions[0], b.dimensions[1], b.dimensions[2]),
        material: b.material,
        element: isElementId(b.element) ? b.element : 'standard',
        hasBurned: b.hasBurned === true,
        pos: new THREE.Vector3(x, y, z),
        quat: new THREE.Quaternion(qx, qy, qz, qw).normalize(),
        mass: b.mass > 0 ? b.mass : undefined,
        colorIndex: b.colorIndex,
        isSliced: b.isSliced,
        popIn: true,
        grace: 1,
        sleeping: b.sleeping,
      })
      obj.spawnT = 0.4
      restored++
    }
    this.setFrozen(true)
    this.markActive()
    return restored
  }

  // ---------- Photo mode ----------

  /**
   * Render a clean full-frame image and encode it as PNG. The render happens
   * immediately before toBlob (same task), so the drawing buffer is guaranteed
   * to hold this frame and the capture can't come out blank or black.
   */
  capturePhoto(): Promise<Blob | null> {
    const saved = { ...this.view }
    // Full framing (no drawer offset) and no drag tether in the picture.
    this.view = { cx: 0.5, cy: 0.5, zoom: 1 }
    this.applyFraming()
    const tether = [this.tether.visible, this.tetherLine.visible]
    this.tether.visible = this.tetherLine.visible = false
    this.updateVisuals(1, 0, performance.now() / 1000)
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.render(this.scene, this.camera)
    // Hold the view on this frame while it encodes (at most 4 s), then render again.
    const token = ++this.captureToken
    this.captureHold = performance.now() + 4000
    const release = () => {
      if (this.captureToken !== token) return
      this.captureHold = 0
      this.needsRender = true
    }
    const blob = new Promise<Blob | null>((resolve) => {
      try {
        this.canvas.toBlob((b) => {
          release()
          resolve(b)
        }, 'image/png')
      } catch {
        release()
        resolve(null)
      }
    })
    ;[this.tether.visible, this.tetherLine.visible] = tether
    this.view = saved
    this.applyFraming()
    this.audio?.shutter()
    return blob
  }

  // ---------- Test / debug hooks (exposed on window in dev builds only) ----------

  /** The next spawn() calls (e.g. the spawn buttons) drop at these points, upright and without spin. */
  debugQueueSpawns(points: [number, number, number][]): void {
    this.spawnPlacements = points.map(([x, y, z]) => new THREE.Vector3(x, y, z))
  }

  /** Spawn at an exact spot with no spawn grace (for deterministic tests). */
  debugSpawnAt(kind: ShapeKind, x: number, y: number, z: number, yaw = 0, element: ElementId = 'standard'): number {
    if (!this.ensureCapacity(1)) return -1
    const obj = this.createBody({
      form: spawnForm(kind),
      material: kind,
      element,
      pos: new THREE.Vector3(x, y, z),
      quat: new THREE.Quaternion().setFromAxisAngle(_up, yaw),
      colorIndex: kind === 'nitro' ? -1 : nextColorIndex(),
      popIn: true,
      grace: 0,
    })
    return obj.id
  }

  /** Screen (client px) position of a world point. */
  debugProject(x: number, y: number, z: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect()
    const p = new THREE.Vector3(x, y, z).project(this.camera)
    return [rect.left + ((p.x + 1) / 2) * rect.width, rect.top + ((1 - p.y) / 2) * rect.height]
  }

  debugDetonate(id: number): boolean {
    const obj = this.alive.find((o) => o.id === id)
    if (!obj?.isNitro) return false
    this.queueDetonation(obj, 0)
    return true
  }

  /** Fire the puzzle ball as if pulled with `power` (0..1) at a heading in degrees (+ = toward +x). */
  debugFire(power: number, yawDeg = 0): boolean {
    const p = this.puzzle
    const ball = p?.ball
    if (!p || !ball?.body || p.shots <= 0 || p.ballState === 'flying') return false
    if (this.launch) this.endLaunch(false)
    const pouch = pullForAim(power, THREE.MathUtils.degToRad(yawDeg), new THREE.Vector3()).add(p.anchor)
    this.clampPouch(pouch)
    const aim = this.launchAim(pouch)
    if (!aim) return false
    ball.body.setTranslation({ x: pouch.x, y: pouch.y, z: pouch.z }, true)
    ball.currPos.copy(pouch)
    ball.prevPos.copy(pouch)
    this.fireBall(aim)
    this.applyModeToControls()
    this.markActive()
    this.notifyPuzzle()
    return true
  }

  /** Set a body's velocities (null keeps one as it is) and wake it. */
  debugSetVelocity(id: number, lin: [number, number, number] | null, ang: [number, number, number] | null): boolean {
    const body = this.alive.find((o) => o.id === id)?.body
    if (!body) return false
    if (lin) body.setLinvel({ x: lin[0], y: lin[1], z: lin[2] }, true)
    if (ang) body.setAngvel({ x: ang[0], y: ang[1], z: ang[2] }, true)
    body.wakeUp()
    return true
  }

  /** Run the simulation synchronously for `seconds` of sim time (fast-forward for tests). */
  debugAdvance(seconds: number): number {
    const n = Math.max(0, Math.round(seconds / FIXED_DT))
    for (let i = 0; i < n; i++) this.stepPhysics()
    this.markActive()
    return this.simTime
  }

  /** debugAdvance, timing every physics step (ms): the frame budget under load. */
  debugAdvanceTimed(seconds: number) {
    const n = Math.max(0, Math.round(seconds / FIXED_DT))
    const t: number[] = []
    for (let i = 0; i < n; i++) {
      const t0 = performance.now()
      this.stepPhysics()
      t.push(performance.now() - t0)
    }
    this.markActive()
    const sorted = [...t].sort((a, b) => a - b)
    return {
      simTime: this.simTime,
      steps: n,
      avg: t.reduce((a, b) => a + b, 0) / (n || 1),
      p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      p99: sorted[Math.floor(sorted.length * 0.99)] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
      over16: t.filter((x) => x > 1000 / 60).length,
      bodies: this.alive.length,
    }
  }

  /**
   * Frame timing with and without the fire particles, in the current state: `pairs`
   * frames of each, interleaved (after a warm-up frame of each) so drift hits both
   * alike. Per side: `cpu` is the main-thread cost (visuals and draw submission),
   * `frame` adds waiting for the GPU to finish (a 1-pixel read-back), `calls` the draw
   * calls. `particleWrite` is the particle buffer upload on its own. Medians, in ms.
   */
  debugRenderAB(pairs: number) {
    const gl = this.renderer.getContext()
    const px = new Uint8Array(4)
    const alpha = this.frozen ? 1 : this.accumulator / FIXED_DT
    const wasHidden = this.fireFx.isHidden
    const median = (t: number[]) => {
      const s = [...t].sort((a, b) => a - b)
      return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
    }
    const side = () => ({ frame: [] as number[], cpu: [] as number[], calls: 0, drawn: 0 })
    const shown = side()
    const hidden = side()
    const write: number[] = []
    for (let i = -1; i < pairs; i++) {
      for (const [s, hide] of [[shown, false], [hidden, true]] as const) {
        this.fireFx.setHidden(hide)
        const t0 = performance.now()
        this.updateVisuals(alpha, 0, t0 / 1000)
        this.renderer.render(this.scene, this.camera)
        const t1 = performance.now()
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px) // waits for the frame to finish
        const t2 = performance.now()
        if (i < 0) continue // warm-up
        s.cpu.push(t1 - t0)
        s.frame.push(t2 - t0)
        s.calls = this.renderer.info.render.calls
        s.drawn = this.fireFx.stats.drawn
        if (!hide) {
          const t3 = performance.now()
          this.fireFx.render(alpha)
          write.push(performance.now() - t3)
        }
      }
    }
    this.fireFx.setHidden(wasHidden)
    this.markActive()
    const out = (s: ReturnType<typeof side>) => ({ frame: median(s.frame), cpu: median(s.cpu), calls: s.calls, drawn: s.drawn })
    return { pairs, shown: out(shown), hidden: out(hidden), particleWrite: { median: median(write), max: Math.max(0, ...write) }, particles: this.fireFx.count }
  }

  /** Sand pool, wake and pour counters (diagnostics). */
  debugSandStats(): SandStats & { pour: { holds: number; emitted: number; refused: number; fullTicks: number; active: boolean } } {
    return { ...this.sand.stats, pour: { ...this.pourStats, active: this.pour !== null } }
  }

  /** Forget the sand counters (peaks, wakes, steps) and the timing samples; the grains stay. */
  debugSandReset(): void {
    this.sand.resetStats()
    this.pourStats = { holds: 0, emitted: 0, refused: 0, fullTicks: 0 }
    this.sandTimingCursor = 0
    this.sandTimingCount = 0
    this.sandCouple = { applied: 0, capped: 0, woke: 0, dropped: 0, maxApplied: 0, maxRaw: 0, ms: 0 }
  }

  /**
   * Two-way coupling: switch it (`on`), and read its diagnostics since the last
   * debugSandReset (impulses applied / capped, sleeping bodies woken / left asleep,
   * the largest applied and raw impulse as a fraction of the cap, ms spent applying).
   */
  debugSandCouple(opts: { on?: boolean } = {}) {
    if (opts.on !== undefined) this.sand.couple = opts.on
    return { on: this.sand.couple, ...this.sandCouple }
  }

  /** One grain against every body: signed distance (the sand's own shape) per body id. */
  debugSandProbe(slot: number) {
    const s = this.sand
    this.fillSandBodies()
    const out: { id: number; d: number; n: number[] }[] = []
    for (let k = 0; k < s.nBodies; k++) {
      const b = s.bodies[k]
      bodyDistance(b, s.px[slot], s.py[slot], s.pz[slot], _sdOut)
      if (_sdOut.d < 0.3) out.push({ id: b.id, d: _sdOut.d, n: [_sdOut.nx, _sdOut.ny, _sdOut.nz] })
    }
    return { pos: [s.px[slot], s.py[slot], s.pz[slot]], v: [s.vx[slot], s.vy[slot], s.vz[slot]], state: s.state[slot], bodies: out }
  }

  /** Last sand step's summed particle impulse per coupled body (before the cap): J, Σ|J|, point. */
  debugSandImpulses() {
    const sim = this.sand
    const out: { id: number; j: number[]; load: number[]; applied: number[]; jw: number; jm: number; at: number[]; mass: number; asleep: boolean }[] = []
    for (let k = 0; k < sim.nBodies; k++) {
      const b = sim.bodies[k]
      if (!b.coupled) continue
      const iw = b.jw > 0 ? 1 / b.jw : 0
      const f = this.sandBodyObjs[k].sandImp
      out.push({ id: b.id, j: [b.jx, b.jy, b.jz], load: [b.lx, b.ly, b.lz], applied: f ? [f[0] + b.lx, f[1] + b.ly, f[2] + b.lz] : [b.lx, b.ly, b.lz], jw: b.jw, jm: b.jm, at: [b.jpx * iw, b.jpy * iw, b.jpz * iw], mass: this.sandBodyObjs[k].body?.mass() ?? 0, asleep: b.asleep })
    }
    return out
  }

  /**
   * Put grains in the arena directly: `points` (x, y, z each), or a block of
   * `n` grains on a lattice centred at `at`, `cols` × `cols` per layer at `spacing`.
   * Returns how many were made (the pool may refuse some).
   */
  debugSandSpawn(opts: { points?: number[][]; at?: [number, number, number]; n?: number; cols?: number; spacing?: number; velocity?: [number, number, number] }): number {
    const v = opts.velocity ?? [0, 0, 0]
    let made = 0
    if (opts.points) {
      for (const p of opts.points) if (this.sand.spawn(p[0], p[1], p[2], v[0], v[1], v[2]) >= 0) made++
    } else if (opts.at) {
      const n = opts.n ?? 100
      const cols = opts.cols ?? 10
      const sp = opts.spacing ?? 2 * SAND.radius + 0.004
      const [cx, cy, cz] = opts.at
      for (let k = 0; k < n; k++) {
        const layer = Math.floor(k / (cols * cols))
        const i = k % cols
        const j = Math.floor(k / cols) % cols
        const x = cx + (i - (cols - 1) / 2) * sp
        const z = cz + (j - (cols - 1) / 2) * sp
        if (this.sand.spawn(x, cy + layer * sp, z, v[0], v[1], v[2]) >= 0) made++
      }
    }
    this.markActive()
    return made
  }

  /**
   * Benchmarks and tests only: override sand tuning values (e.g. sleepSteps to hold every
   * grain awake). Returns the values in force. Call with {} to read them.
   */
  debugSandParams(patch: Partial<Record<keyof typeof SAND, number>>): Record<string, number> {
    Object.assign(SAND as unknown as Record<string, number>, patch)
    return { ...SAND }
  }

  /** Every grain away (the Clear All path for the sand alone). */
  debugSandClear(): void {
    this.sand.clear()
    this.markActive()
  }

  /** Wake every grain now (as a gravity change does). */
  debugSandWakeAll(): void {
    this.sand.wakeAll()
  }

  /** Live grains: [x, y, z, awake (1) / asleep (0), slot] each. */
  debugSandGrains(): number[][] {
    const s = this.sand
    const out: number[][] = []
    for (let i = 0; i < s.highWater; i++) {
      const st = s.state[i]
      if (st === FREE) continue
      out.push([s.px[i], s.py[i], s.pz[i], st === ASLEEP ? 0 : 1, i])
    }
    return out
  }

  /**
   * Geometry check of every live grain against every live body and the arena:
   * the smallest signed distance from a grain centre to each body (the sand's own
   * shape for that body: sliced halves as primitive + cut plane, shards as hull
   * planes), grains below the floor, and non-finite positions or velocities.
   */
  debugSandCheck() {
    const s = this.sand
    this.fillSandBodies()
    const bodies: { id: number; form: FormType; shape: number; planes: number; minSd: number; near: number; worst: number[] }[] = []
    for (let k = 0; k < s.nBodies; k++) {
      const b = s.bodies[k]
      const o = this.sandBodyObjs[k]
      _sq1.set(b.qx, b.qy, b.qz, b.qw).invert()
      let minSd = Infinity
      let near = 0
      let worst = -1
      for (let i = 0; i < s.highWater; i++) {
        if (s.state[i] === FREE) continue
        _v1.set(s.px[i] - b.px, s.py[i] - b.py, s.pz[i] - b.pz).applyQuaternion(_sq1)
        sdf(b, _v1.x, _v1.y, _v1.z, _sdOut)
        if (_sdOut.d < minSd) {
          minSd = _sdOut.d
          worst = i
        }
        if (_sdOut.d < SAND.radius + 0.02) near++
      }
      // The deepest grain: slot, awake (1) / asleep (0), position.
      const w = worst >= 0 ? [worst, s.state[worst] === ASLEEP ? 0 : 1, s.px[worst], s.py[worst], s.pz[worst]] : []
      bodies.push({ id: o.id, form: o.form.type, shape: b.shape, planes: b.planes ? b.planes.length / 4 : 0, minSd, near, worst: w })
    }
    let belowFloor = 0
    let nonFinite = 0
    let minY = Infinity
    let maxY = -Infinity
    let outside = 0
    const r = SAND.radius
    for (let i = 0; i < s.highWater; i++) {
      if (s.state[i] === FREE) continue
      const vals = [s.px[i], s.py[i], s.pz[i], s.vx[i], s.vy[i], s.vz[i]]
      if (!vals.every(Number.isFinite)) nonFinite++
      if (s.py[i] < r - 0.001) belowFloor++
      if (Math.abs(s.px[i]) > ARENA.halfX - r + 0.001 || Math.abs(s.pz[i]) > ARENA.halfZ - r + 0.001 || s.py[i] > ARENA.height - r + 0.001) outside++
      minY = Math.min(minY, s.py[i])
      maxY = Math.max(maxY, s.py[i])
    }
    return { radius: r, count: s.count, awake: s.awake, bodies, belowFloor, outside, nonFinite, minY, maxY }
  }

  /**
   * Sand step timings since the last reset (ms per physics step with sand, the whole
   * sand step: bodies, spout and solve), split by how many grains were awake.
   */
  debugSandTimings(minAwake = 0, maxAwake = Infinity) {
    const n = Math.min(this.sandTimingCount, SAND_TIMING_SAMPLES)
    const t: number[] = []
    for (let k = 0; k < n; k++) {
      const a = this.sandAwakeAt[k]
      if (a >= minAwake && a <= maxAwake) t.push(this.sandTimings[k])
    }
    const sorted = [...t].sort((a, b) => a - b)
    return {
      samples: t.length,
      avg: t.reduce((a, b) => a + b, 0) / (t.length || 1),
      p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
    }
  }

  /**
   * The Pour gesture without a finger: start at a ground point (x, z), move it, or
   * stop. Emission runs in the physics step exactly as a held finger's does.
   */
  debugPour(opts: { start?: [number, number]; move?: [number, number]; stop?: boolean; rate?: number }): boolean {
    if (opts.stop) {
      this.endPour()
      return false
    }
    if (opts.start) {
      if (this.puzzle || this.mode !== 'pour' || this.frozen) return false
      this.endPour()
      this.startPour(-1, opts.start[0], opts.start[1], opts.rate ?? POUR.rate)
    }
    if (opts.move && this.pour) {
      this.pour.x = opts.move[0]
      this.pour.z = opts.move[1]
    }
    return this.pour !== null
  }

  /**
   * A grab without a finger: `start` takes hold of a body where it is, `to` moves the
   * drag target (the body follows through the solver as under a finger, at most
   * 32 m/s), `end` lets go without a fling.
   */
  debugDrag(id: number, opts: { start?: boolean; to?: [number, number, number]; end?: boolean }): boolean {
    if (opts.end) {
      if (this.drag) this.endDrag(false)
      return false
    }
    if (opts.start) {
      const obj = this.alive.find((o) => o.id === id)
      if (!obj?.body || this.frozen || this.puzzle) return false
      if (this.drag) this.endDrag(false)
      this.startDrag(obj, obj.currPos.clone(), -1, performance.now())
    }
    if (opts.to && this.drag) this.drag.target.set(opts.to[0], opts.to[1], opts.to[2])
    return this.drag !== null
  }

  /**
   * Hinge a body to the world: a revolute joint through `anchor` (world point) about
   * `axis` (world direction), for see-saw tests. The joint goes when the body does.
   */
  debugPivot(id: number, anchor: [number, number, number], axis: [number, number, number]): boolean {
    const obj = this.alive.find((o) => o.id === id)
    if (!obj?.body || !obj.body.isDynamic()) return false
    const R = this.R
    if (!this.debugAnchor) this.debugAnchor = this.world.createRigidBody(R.RigidBodyDesc.fixed())
    const t = obj.body.translation()
    const q = obj.body.rotation()
    const inv = new THREE.Quaternion(q.x, q.y, q.z, q.w).invert()
    const local = new THREE.Vector3(anchor[0] - t.x, anchor[1] - t.y, anchor[2] - t.z).applyQuaternion(inv)
    const ax = new THREE.Vector3(...axis).normalize()
    // Rapier's revolute axis is in each body's frame; the anchor body has none (identity).
    const axLocal = ax.clone().applyQuaternion(inv)
    if (axLocal.distanceTo(ax) > 1e-6) return false
    const data = R.JointData.revolute({ x: anchor[0], y: anchor[1], z: anchor[2] }, { x: local.x, y: local.y, z: local.z }, { x: ax.x, y: ax.y, z: ax.z })
    this.world.createImpulseJoint(data, this.debugAnchor, obj.body, true)
    obj.body.wakeUp()
    this.markActive()
    return true
  }

  /**
   * A body of any form at a pose (Euler angles in radians), not debris, protected from
   * breaking: a long-lived shard (hull) or a hand-made half for geometry tests.
   */
  debugSpawnForm(type: FormType, dims: [number, number, number], at: [number, number, number], euler: [number, number, number] = [0, 0, 0]): number | null {
    if (!FORM_TYPES.includes(type) || this.puzzle || !this.ensureCapacity(1)) return null
    const obj = this.createBody({
      form: makeForm(type, dims[0], dims[1], dims[2]),
      material: type === 'shard' ? 'shard' : type === 'sphere' || type === 'hemisphere' ? 'sphere' : type === 'cylinder' || type === 'halfcyl' ? 'cylinder' : 'cube',
      pos: new THREE.Vector3(...at),
      quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(...euler)),
      colorIndex: 0,
      isSliced: type === 'box' || type === 'hemisphere' || type === 'halfcyl',
      grace: 1e6,
    })
    this.markActive()
    return obj.id
  }

  /** What the GPU draws for the sand: one instanced mesh. */
  debugSandRender() {
    this.updateVisuals(this.frozen ? 1 : this.accumulator / FIXED_DT, 0, performance.now() / 1000)
    const mesh = this.sandFx.mesh
    const mat = mesh.material as THREE.MeshStandardMaterial
    return {
      count: mesh.count,
      visible: mesh.visible,
      drawn: this.sandFx.drawn,
      castShadow: mesh.castShadow,
      color: '#' + mat.color.getHexString(THREE.SRGBColorSpace),
      themeSand: this.theme.sand,
      programs: this.renderer.info.programs?.length ?? -1,
      grains: this.sand.count,
    }
  }

  /** Draw calls in one render with the sand shown and hidden (same frame otherwise). */
  debugSandDrawCalls() {
    const alpha = this.frozen ? 1 : this.accumulator / FIXED_DT
    const was = this.sandFx.isHidden
    const calls = (hide: boolean) => {
      this.sandFx.setHidden(hide)
      this.updateVisuals(alpha, 0, performance.now() / 1000)
      this.renderer.render(this.scene, this.camera)
      return this.renderer.info.render.calls
    }
    const hidden = calls(true)
    const shown = calls(false)
    this.sandFx.setHidden(was)
    this.markActive()
    return { shown, hidden, grains: this.sand.count }
  }

  /** Hide or show the sand mesh (tests: a photo with and without the grains). */
  debugSandFx(opts: { hidden?: boolean }) {
    if (opts.hidden !== undefined) this.sandFx.setHidden(opts.hidden)
    this.markActive()
    return { hidden: this.sandFx.isHidden, drawn: this.sandFx.drawn }
  }

  /** The Torch on one body, exactly as a tap on it. */
  debugTorch(id: number): TorchResult | null {
    const obj = this.alive.find((o) => o.id === id)
    return obj ? this.applyTorch(obj) : null
  }

  /** Break a body through the shatter path right now (as an impact would). Returns the new shard ids. */
  debugShatter(id: number): number[] | null {
    const obj = this.alive.find((o) => o.id === id)
    if (!obj) return null
    const before = this.nextId
    this.fracture(obj)
    return this.alive.filter((o) => o.id >= before).map((o) => o.id)
  }

  /** Slice a body in two with a vertical cut through its centre (the laser's own path). Returns the halves' ids. */
  debugSlice(id: number): number[] | null {
    const obj = this.alive.find((o) => o.id === id)
    if (!obj?.body || obj.isDebris || obj.isSliced || obj.isNitro) return null
    const before = this.nextId
    if (!this.sliceObject(obj, new THREE.Vector3(1, 0, 0), obj.currPos.clone())) return null
    return this.alive.filter((o) => o.id >= before).map((o) => o.id)
  }

  /** Put a body at a point, at rest (velocities zeroed), and wake it. */
  debugPlace(id: number, x: number, y: number, z: number): boolean {
    const obj = this.alive.find((o) => o.id === id)
    const body = obj?.body
    if (!obj || !body) return false
    body.setTranslation({ x, y, z }, true)
    body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    obj.currPos.set(x, y, z)
    obj.prevPos.set(x, y, z)
    obj.settled = false
    this.markActive()
    return true
  }

  /** Test hook: while on, the recycler finds nothing it may recycle (every slot is held). */
  debugBlockRecycling(on: boolean): void {
    this.recycleBlocked = on
  }

  /** Forget the fire diagnostics (logs and peaks) without touching any body. */
  debugFireReset(): void {
    this.resetFireStats()
    this.fireFx.resetStats()
    this.smokeLog.length = 0
  }

  /**
   * Fire particle test hooks: hide / show them (photo comparisons), or fill the pool
   * with `n` smoke puffs or sparks at a point. Returns the particle stats.
   */
  debugFireFx(opts: { hidden?: boolean; fill?: 'smoke' | 'spark'; n?: number; at?: [number, number, number] } = {}): FireFxStats {
    if (opts.hidden !== undefined) this.fireFx.setHidden(opts.hidden)
    if (opts.fill) {
      const at = new THREE.Vector3(...(opts.at ?? [0, 2, 0]))
      const n = opts.n ?? FIRE_FX.cap
      if (opts.fill === 'smoke') for (let k = 0; k < n; k++) this.fireFx.smoke(at, 1)
      else this.fireFx.sparks(at, n)
    }
    this.markActive()
    return this.fireFx.stats
  }

  /** The resolved look of every element in the active theme, read back from the live materials. */
  debugElementLooks() {
    const u = this.shapeUniforms
    const looks = Object.fromEntries(
      ELEMENT_IDS.map((id) => {
        const i = ELEMENT_INDEX[id]
        const material = id === 'ice' ? this.themed.ice : this.themed.shape
        return [
          id,
          {
            tint: '#' + this.colorFor(0, 0, id).getHexString(THREE.SRGBColorSpace),
            roughness: u.uElemRough.value[i],
            metalness: u.uElemMetal.value[i],
            sheen: u.uElemSheen.value[i],
            opacity: material.opacity,
            transparent: material.transparent,
            depthWrite: material.depthWrite,
          },
        ]
      }),
    )
    return {
      theme: this.theme.id,
      looks,
      fire: {
        fire: '#' + u.uFire.value.getHexString(THREE.SRGBColorSpace),
        ember: '#' + u.uEmber.value.getHexString(THREE.SRGBColorSpace),
        char: '#' + u.uChar.value.getHexString(THREE.SRGBColorSpace),
        max: u.uFireMax.value,
      },
      floor: '#' + this.themed.floor.color.getHexString(THREE.SRGBColorSpace),
      background: '#' + (this.scene.background as THREE.Color).getHexString(THREE.SRGBColorSpace),
      glowMax: u.uGlowMax.value,
      programs: this.renderer.info.programs?.length ?? -1,
    }
  }

  /**
   * What the GPU will draw for one body: its bucket, instance index, the scale in
   * its instance matrix, the base geometry's half-size and its material attribute
   * (element index, glow, wet). Instance buffers are synced first.
   */
  debugBodyRender(id: number) {
    const o = this.alive.find((b) => b.id === id)
    if (!o) return null
    this.updateVisuals(1, 0, performance.now() / 1000)
    const b = o.bucket
    const index = b.list.indexOf(o)
    if (index < 0) return null
    b.mesh.getMatrixAt(index, _m1)
    _m1.decompose(_v1, _q1, _scale)
    const geo = b.mesh.geometry
    if (!geo.boundingBox) geo.computeBoundingBox()
    const half = geo.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(0.5)
    const m = b.mat ? Array.from((b.mat.array as Float32Array).subarray(index * 3, index * 3 + 3)) : null
    return {
      bucket: b.key,
      ice: b.ice,
      transparent: (b.mesh.material as THREE.Material).transparent,
      renderOrder: b.mesh.renderOrder,
      index,
      matrixScale: [_scale.x, _scale.y, _scale.z],
      geometryHalf: [half.x, half.y, half.z],
      visualExtent: [_scale.x * half.x, _scale.y * half.y, _scale.z * half.z],
      colliderExtent: o.collider ? colliderExtent(o.collider) : null,
      aMat: m,
      emissive: m ? m[1] * (o.element === 'wood' ? this.shapeUniforms.uFireMax.value : this.shapeUniforms.uGlowMax.value) : 0,
    }
  }

  /** Render a fresh frame and read the canvas pixels (sRGB 0…255) at client points. */
  debugReadPixels(points: [number, number][]): number[][] {
    this.updateVisuals(1, 0, performance.now() / 1000)
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.render(this.scene, this.camera)
    const gl = this.renderer.getContext()
    const rect = this.canvas.getBoundingClientRect()
    const sx = this.canvas.width / rect.width
    const sy = this.canvas.height / rect.height
    const px = new Uint8Array(4)
    return points.map(([cx, cy]) => {
      const x = Math.round((cx - rect.left) * sx)
      const y = Math.round(this.canvas.height - (cy - rect.top) * sy)
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
      return [px[0], px[1], px[2]]
    })
  }

  /**
   * A body's contact pairs as Rapier reports them: every candidate pair (bounding
   * boxes overlapping) with its contact and solver-contact counts.
   */
  debugContacts(id: number) {
    const o = this.alive.find((b) => b.id === id)
    if (!o?.collider || !o.body) return null
    const h1 = o.collider.handle
    const np = this.world.narrowPhase
    const pairs: { other: number | 'static'; manifolds: number; contacts: number; solver: number }[] = []
    np.contactPairsWith(h1, (h2) => {
      const other = this.byCollider.get(h2)
      let manifolds = 0
      let contacts = 0
      let solver = 0
      np.contactPair(h1, h2, this.world.bodies, (m) => {
        manifolds++
        contacts += m.numContacts()
        solver += m.numSolverContacts()
      })
      pairs.push({ other: other ? other.id : 'static', manifolds, contacts, solver })
    })
    // `touching` is what the heat tick uses (from contact events); it should list exactly
    // the bodies with solver contacts above.
    return { id, sleeping: o.body.isSleeping(), pairs, touching: [...o.touching].map((b) => b.id).sort((a, b) => a - b) }
  }

  /**
   * Time the heat tick on the current scene (no melting) and put every temperature
   * back afterwards. Browsers coarsen performance.now() to ~0.1 ms, so ticks are
   * timed in batches of 10: `avg` is the mean over every tick, `p95` / `max` are
   * per-tick means of the slowest batches.
   */
  debugHeatBench(iterations = 300) {
    const saved = this.alive.map((o) => [o.temp, o.glow, o.wet] as const)
    const hot = saved.filter(([t]) => t > HEAT.hot).length
    const batch = 10
    const batches: number[] = []
    let total = 0
    for (let k = 0; k < iterations; k += batch) {
      const t0 = performance.now()
      for (let b = 0; b < batch; b++) this.runHeatTick(false)
      const dt = performance.now() - t0
      total += dt
      batches.push(dt / batch)
    }
    const pairs = this.heatPairsLast
    this.alive.forEach((o, i) => {
      ;[o.temp, o.glow, o.wet] = saved[i]
      o.bucket.matDirty = true
    })
    batches.sort((a, b) => a - b)
    return {
      bodies: this.alive.length,
      hot,
      pairs,
      ticks: batches.length * batch,
      avg: total / (batches.length * batch),
      p95: batches[Math.floor(batches.length * 0.95)],
      max: batches[batches.length - 1],
    }
  }

  /**
   * Where the target block appears on screen and how much of it the camera can
   * see: rays from the camera to its centre and 9 points on its surface, blocked
   * by the scenery or any other body (the arena's glass is ignored).
   */
  debugTargetVisibility() {
    const t = this.puzzle?.target
    if (!t) return null
    // Sync the instance matrices first: right after a rebuild (before the next frame)
    // they still hold the previous layout, and the rays would hit stale boxes.
    this.updateVisuals(1, 0, performance.now() / 1000)
    this.camera.updateMatrixWorld()
    const rect = this.canvas.getBoundingClientRect()
    const toScreen = (v: THREE.Vector3) => {
      const q = v.clone().project(this.camera)
      return [rect.left + ((q.x + 1) / 2) * rect.width, rect.top + ((1 - q.y) / 2) * rect.height]
    }
    const blockers: THREE.Object3D[] = [...this.puzzleFx.sceneryMeshes]
    for (const { mesh } of this.buckets) {
      if (!mesh.visible || mesh.count === 0) continue
      mesh.computeBoundingSphere()
      blockers.push(mesh)
    }
    const d = t.form.d
    const offsets: [number, number, number][] = [[0, 0, 0], [0, 0.95, 0]]
    for (const x of [-0.8, 0.8]) for (const y of [-0.8, 0.8]) for (const z of [-0.8, 0.8]) offsets.push([x, y, z])
    const cam = this.camera.position
    const ray = new THREE.Raycaster()
    const points = offsets.map(([x, y, z]) => {
      const w = new THREE.Vector3(x * d.x, y * d.y, z * d.z).applyQuaternion(t.currQuat).add(t.currPos)
      const dir = w.clone().sub(cam)
      const dist = dir.length()
      ray.set(cam, dir.divideScalar(dist))
      ray.far = dist - 0.02
      const hits = ray.intersectObjects(blockers, false)
      const blocked = hits.some((h) => {
        if (h.instanceId === undefined) return true
        const bucket = this.buckets.find((b) => b.mesh === h.object)
        return !bucket || bucket.list[h.instanceId] !== t
      })
      return { screen: toScreen(w), visible: !blocked }
    })
    const xs = points.map((q) => q.screen[0])
    const ys = points.map((q) => q.screen[1])
    return {
      screen: toScreen(t.currPos),
      bounds: { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
      visibleFraction: points.filter((q) => q.visible).length / points.length,
      points,
    }
  }

  debugSnapshot() {
    const rect = this.canvas.getBoundingClientRect()
    const toScreen = (v: THREE.Vector3) => {
      const p = v.clone().project(this.camera)
      return [rect.left + ((p.x + 1) / 2) * rect.width, rect.top + ((1 - p.y) / 2) * rect.height]
    }
    const timings = Array.from(this.stepTimings).filter((t) => t > 0).sort((a, b) => a - b)
    return {
      controlsEnabled: this.controls.enabled,
      dragging: this.drag !== null,
      slicing: this.slice !== null,
      mode: this.mode,
      gravity: this.gravityY,
      destructible: this.destructible,
      camera: this.camera.position.toArray(),
      simTime: this.simTime,
      stepCount: this.stepCount,
      fps: this.fps,
      stepMs: {
        count: timings.length,
        avg: timings.reduce((a, b) => a + b, 0) / (timings.length || 1),
        p95: timings[Math.floor(timings.length * 0.95)] ?? 0,
        max: timings[timings.length - 1] ?? 0,
      },
      frozen: this.frozen,
      calm: { time: this.calmTime, ...this.calmBreaker },
      theme: this.theme.id,
      programs: this.renderer.info.programs?.length ?? -1,
      heat: {
        ticks: this.heatTicks,
        counter: this.heatStepCounter,
        pairs: this.heatPairsLast,
        timing: (() => {
          const t = Array.from(this.heatTimings).filter((x) => x > 0).sort((a, b) => a - b)
          return {
            count: t.length,
            avg: t.reduce((a, b) => a + b, 0) / (t.length || 1),
            p95: t[Math.floor(t.length * 0.95)] ?? 0,
            max: t[t.length - 1] ?? 0,
          }
        })(),
        meltLog: this.meltLog.map((e) => ({ ...e })),
      },
      fire: {
        burning: this.burningCount(),
        embers: this.alive.filter((o) => o.isEmber).length,
        maxBurning: this.fireStats.maxBurning,
        refused: this.fireStats.refused,
        peakBodies: this.fireStats.peakBodies,
        deferredTicks: this.fireStats.deferredTicks,
        last: this.fireStats.last ? { ...this.fireStats.last } : null,
        ignitions: this.fireLog.map((e) => ({ ...e, sources: e.sources.map((x) => ({ ...x })) })),
        burnOuts: this.burnLog.map((e) => ({ ...e })),
        crumbles: this.crumbleLog.map((e) => ({ ...e, embers: [...e.embers] })),
        torch: this.torchLog.map((e) => ({ ...e })),
        torchArmed: this.mode === 'torch',
        particles: this.fireFx.stats,
        smoke: this.smokeLog.map((e) => ({ ...e })),
        igniteBuzz: haptics.igniteCues,
      },
      restitution: this.restitution,
      friction: this.friction,
      puzzle: this.puzzle
        ? {
            shots: this.puzzle.shots,
            maxShots: this.puzzle.maxShots,
            fired: this.puzzle.fired,
            ballState: this.puzzle.ballState,
            aiming: this.launch !== null,
            trajectoryPoints: this.puzzleFx.trajectoryCount,
            level: this.puzzle.levelIndex,
            levelId: this.puzzle.level.id,
            levelData: JSON.parse(JSON.stringify(this.puzzle.level)) as PuzzleLevel,
            result: this.puzzle.result,
            launchedAt: this.puzzle.launchedAt,
            sinceLaunch: this.puzzle.launchedAt === null ? null : this.simTime - this.puzzle.launchedAt,
            winBelow: this.puzzle.winBelow,
            anchor: this.puzzle.anchor.toArray(),
            markerVisible: this.puzzleFx.marker.visible,
            target: this.puzzle.target
              ? {
                  id: this.puzzle.target.id,
                  pos: this.puzzle.target.currPos.toArray(),
                  screen: toScreen(this.puzzle.target.currPos),
                  settled: this.isSettled(this.puzzle.target),
                }
              : null,
            aim: (() => {
              const a = this.launch ? this.launchAim(this.launch.pouch) : null
              return a
                ? { power: a.power, pitchDeg: THREE.MathUtils.radToDeg(a.pitch), yawDeg: THREE.MathUtils.radToDeg(a.yaw), speed: a.speed }
                : null
            })(),
            lastLaunch: this.lastLaunch,
            results: this.puzzleResults.map((r) => ({ ...r })),
            ball: this.puzzle.ball
              ? {
                  id: this.puzzle.ball.id,
                  pos: this.puzzle.ball.currPos.toArray(),
                  screen: toScreen(this.puzzle.ball.currPos),
                  kinematic: this.puzzle.ball.body?.isKinematic() ?? false,
                }
              : null,
          }
        : null,
      stashCount: this.stash ? this.stash.scene.bodies.length : null,
      worldGravity: (({ x, y, z }) => [x, y, z])(this.world.gravity),
      tremor: this.tremor ? { t: this.tremor.t } : null,
      tremorWoken: this.tremorWoken,
      lastTremor: this.lastTremor ? { ...this.lastTremor } : null,
      instanceColorVersions: Object.fromEntries(
        this.buckets.map((b) => [b.key, b.mesh.instanceColor?.version ?? 0]),
      ),
      detonations: [...this.detonationLog],
      impacts: [...this.impactLog],
      pendingDetonations: this.detonations.length,
      explosionsActive: this.explosions.activeCount,
      singularity: this.singularity
        ? { type: this.singularity.type, pos: this.singularity.pos.toArray(), screen: toScreen(this.singularity.pos) }
        : null,
      armedSingularity: this.armedSingularity,
      fieldMaxSpeed: this.fieldMaxSpeed,
      bodies: this.alive.map((o) => {
        const v = o.body?.linvel()
        return {
          id: o.id,
          form: o.form.type,
          material: o.material,
          element: o.element,
          // Can catch fire now: Wood, not debris, never burned (and not already burning).
          flammable: canIgnite(o) && ELEMENTS[o.element].flammable,
          burning: o.burning,
          hasBurned: o.hasBurned,
          isEmber: o.isEmber,
          crumbling: o.crumbling,
          burnTicks: o.burnTicks,
          exposureTicks: o.exposureTicks,
          exposureGap: o.exposureGap,
          fireGlow: o.fireGlow,
          char: o.char,
          bornAt: o.bornAt,
          temp: o.temp,
          pin: Number.isFinite(o.pin) ? o.pin : null,
          melt: o.melt,
          meltSteps: o.meltSteps,
          glow: o.glow,
          wet: o.wet,
          bucket: o.bucket.key,
          mass: o.mass,
          pos: o.currPos.toArray(),
          screen: toScreen(o.currPos),
          vel: v ? [v.x, v.y, v.z] : [0, 0, 0],
          ang: o.body ? ((a) => [a.x, a.y, a.z])(o.body.angvel()) : [0, 0, 0],
          sleeping: o.body?.isSleeping() ?? false,
          kinematic: o.body?.isKinematic() ?? false,
          restitution: o.collider?.restitution() ?? 0,
          friction: o.collider?.friction() ?? 0,
          isDebris: o.isDebris,
          activeEvents: o.collider?.activeEvents() ?? -1,
          isSliced: o.isSliced,
          isNitro: o.isNitro,
          armed: o.armed,
          role: o.role,
          colorIndex: o.colorIndex,
          color: '#' + o.color.getHexString(THREE.SRGBColorSpace),
          dims: o.form.d.toArray(),
          rot: o.currQuat.toArray(),
        }
      }),
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('devicemotion', this.onDeviceMotion)
    this.audio?.singularity(null)
    this.resizeObserver.disconnect()
    this.canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
    this.canvas.removeEventListener('pointermove', this.onPointerMove, { capture: true })
    this.canvas.removeEventListener('pointerup', this.onPointerUp, { capture: true })
    this.canvas.removeEventListener('pointercancel', this.onPointerUp, { capture: true })
    this.canvas.removeEventListener('lostpointercapture', this.onLostCapture)
    window.removeEventListener('pointerup', this.onGlobalPointerEnd, true)
    window.removeEventListener('pointercancel', this.onGlobalPointerEnd, true)
    this.canvas.removeEventListener('contextmenu', this.onContextMenu)
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.controls.removeEventListener('change', this.onControlsChange)
    this.controls.removeEventListener('start', this.onControlsStart)
    this.controls.dispose()
    for (const g of this.geometries) g.dispose()
    for (const m of this.materials) m.dispose()
    for (const t of this.textures) t.dispose()
    for (const b of this.buckets) b.mesh.dispose()
    this.impactRings.dispose()
    this.explosions.dispose()
    this.sandFx.dispose()
    this.singularityFx.dispose()
    this.puzzleFx.dispose()
    this.laser.dispose()
    this.renderer.dispose()
    this.canvas.remove()
    this.eventQueue.free()
    this.world.free()
  }

  // =====================================================================
  // Scene construction
  // =====================================================================

  private buildArenaVisuals(): void {
    const { halfX, halfZ, height } = ARENA

    const floorGeo = new THREE.PlaneGeometry(halfX * 2, halfZ * 2)
    floorGeo.rotateX(-Math.PI / 2)
    const floorMat = createFloorMaterial(halfX, halfZ)
    this.themed.floor = floorMat
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.receiveShadow = true
    this.scene.add(floor)

    const outerGeo = new THREE.PlaneGeometry(90, 90)
    outerGeo.rotateX(-Math.PI / 2)
    const outerMat = createOuterGroundMaterial()
    this.themed.outer = outerMat
    const outer = new THREE.Mesh(outerGeo, outerMat)
    outer.position.y = -0.02
    this.scene.add(outer)

    // Glass walls.
    const wallMat = createGlassMaterial({ verticalGradient: true })
    const ceilingMat = createGlassMaterial({ verticalGradient: false })
    ceilingMat.uniforms.uOpacity.value = 0.015
    this.themed.wall = wallMat
    this.themed.ceiling = ceilingMat
    const wallXGeo = new THREE.PlaneGeometry(halfZ * 2, height)
    const wallZGeo = new THREE.PlaneGeometry(halfX * 2, height)
    const ceilingGeo = new THREE.PlaneGeometry(halfX * 2, halfZ * 2)
    const addPanel = (geo: THREE.PlaneGeometry, mat: THREE.Material, pos: THREE.Vector3, rotY: number, rotX = 0) => {
      const m = new THREE.Mesh(geo, mat)
      m.position.copy(pos)
      m.rotation.set(rotX, rotY, 0)
      m.renderOrder = 2
      this.scene.add(m)
    }
    addPanel(wallXGeo, wallMat, new THREE.Vector3(halfX, height / 2, 0), -Math.PI / 2)
    addPanel(wallXGeo, wallMat, new THREE.Vector3(-halfX, height / 2, 0), Math.PI / 2)
    addPanel(wallZGeo, wallMat, new THREE.Vector3(0, height / 2, halfZ), Math.PI)
    addPanel(wallZGeo, wallMat, new THREE.Vector3(0, height / 2, -halfZ), 0)
    addPanel(ceilingGeo, ceilingMat, new THREE.Vector3(0, height, 0), 0, Math.PI / 2)

    // Glowing frame along the box edges.
    const boxGeo = new THREE.BoxGeometry(halfX * 2, height, halfZ * 2)
    const edgesGeo = new THREE.EdgesGeometry(boxGeo)
    boxGeo.dispose()
    const edgesMat = new THREE.LineBasicMaterial({ color: '#56e3ff', transparent: true, opacity: 0.55 })
    this.themed.edges = edgesMat
    const edges = new THREE.LineSegments(edgesGeo, edgesMat)
    edges.position.y = height / 2
    this.scene.add(edges)

    this.geometries.push(floorGeo, outerGeo, wallXGeo, wallZGeo, ceilingGeo, edgesGeo)
    this.materials.push(floorMat, outerMat, wallMat, ceilingMat, edgesMat)
  }

  private buildStarfield(): void {
    const count = 420
    const positions = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      // Upper hemisphere shell, well outside the arena.
      const u = Math.random()
      const v = Math.random() * 0.85 + 0.1
      const theta = u * Math.PI * 2
      const phi = Math.acos(v)
      const r = 70 + Math.random() * 30
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta)
      positions[i * 3 + 1] = r * Math.cos(phi) - 6
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const mat = new THREE.PointsMaterial({
      color: '#9fdcff',
      size: 1.6,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.55,
      fog: false,
      depthWrite: false,
    })
    this.scene.add(new THREE.Points(geo, mat))
    this.themed.stars = mat
    this.geometries.push(geo)
    this.materials.push(mat)
  }

  private buildArenaColliders(): void {
    const R = this.R
    const { halfX, halfZ, height, wallThickness: t } = ARENA
    const ht = t / 2
    const fixed = this.world.createRigidBody(R.RigidBodyDesc.fixed())
    const add = (hx: number, hy: number, hz: number, x: number, y: number, z: number, surface: ArenaSurface) => {
      const desc = R.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(x, y, z)
        .setFriction(1)
        .setRestitution(0)
        .setFrictionCombineRule(R.CoefficientCombineRule.Min)
        .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
        // Never let the arena itself trigger force events (the bodies opt in).
        .setContactForceEventThreshold(1e12)
      const c = this.world.createCollider(desc, fixed)
      this.arenaSurfaces.set(c.handle, surface)
    }
    // Floor & ceiling.
    add(halfX + t, ht, halfZ + t, 0, -ht, 0, { normal: new THREE.Vector3(0, 1, 0), axis: 'y', coord: 0 })
    add(halfX + t, ht, halfZ + t, 0, height + ht, 0, {
      normal: new THREE.Vector3(0, -1, 0),
      axis: 'y',
      coord: height,
    })
    // Walls (taller than the interior so corners are sealed).
    const wy = height / 2
    const why = height / 2 + t
    add(ht, why, halfZ + t, halfX + ht, wy, 0, { normal: new THREE.Vector3(-1, 0, 0), axis: 'x', coord: halfX })
    add(ht, why, halfZ + t, -halfX - ht, wy, 0, { normal: new THREE.Vector3(1, 0, 0), axis: 'x', coord: -halfX })
    add(halfX + t, why, ht, 0, wy, halfZ + ht, { normal: new THREE.Vector3(0, 0, -1), axis: 'z', coord: halfZ })
    add(halfX + t, why, ht, 0, wy, -halfZ - ht, { normal: new THREE.Vector3(0, 0, 1), axis: 'z', coord: -halfZ })
  }

  // =====================================================================
  // Bodies: creation, removal, recycling
  // =====================================================================

  private createBody(init: BodyInit): PhysObject {
    const R = this.R
    const spec = MATERIAL_SPECS[init.material]
    const element: ElementId = init.form.type === 'nitro' ? 'standard' : (init.element ?? 'standard')
    const density = materialDensity(init.material, element)
    const isDebris = !!init.isDebris
    const { pos, quat } = init

    const bodyDesc = (init.kinematic ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.dynamic())
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinearDamping(spec.linearDamping)
      .setAngularDamping(spec.angularDamping)
      .setCanSleep(true)
      // Debris are small and slow-ish; skipping CCD keeps big shatters cheap.
      .setCcdEnabled(!isDebris)
    if (init.linvel) bodyDesc.setLinvel(init.linvel.x, init.linvel.y, init.linvel.z)
    if (init.angvel) bodyDesc.setAngvel({ x: init.angvel.x, y: init.angvel.y, z: init.angvel.z })
    const body = this.world.createRigidBody(bodyDesc)

    const colliderDesc = createColliderDesc(R, init.form)
    if (init.mass !== undefined) colliderDesc.setMass(init.mass)
    else colliderDesc.setDensity(density)
    colliderDesc
      .setRestitution(materialRestitution(init.material, this.restitution, element))
      .setFriction(materialFriction(init.material, this.friction, element))
      // Combine rules: with the arena at restitution 0 / friction 1, the sliders map 1:1.
      .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
      .setFrictionCombineRule(R.CoefficientCombineRule.Min)
      // Anti-cascade: debris never report contact forces, so they can neither
      // flood the event queue nor be fractured again. Every body reports contact
      // start / stop (heat conduction follows who touches whom).
      .setActiveEvents(bodyEvents(R, isDebris))
    const collider = this.world.createCollider(colliderDesc, body)
    const reported = body.mass()
    const mass = reported > 0 ? reported : (init.mass ?? density * formVolume(init.form))
    if (!isDebris) collider.setContactForceEventThreshold(mass * IMPACT_ACCEL_THRESHOLD)

    const grace = init.grace
    const bucket = element === 'ice' ? this.iceBuckets[init.form.type] : this.opaqueBuckets[init.form.type]
    const temp = clamp01(init.temp ?? 0)
    const isEmber = isDebris && !!init.isEmber
    const hasBurned = isEmber || !!init.hasBurned
    const obj: PhysObject = {
      id: this.nextId++,
      form: init.form,
      material: init.material,
      element,
      bucket,
      temp,
      pin: NO_PIN,
      melt: init.melt ?? 0,
      meltSteps: init.meltSteps ?? 0,
      glow: element === 'metal' ? glowAmount(temp) : 0,
      wet: element === 'ice' ? iceWetness(temp) : 0,
      fireGlow: element === 'wood' && isEmber ? FIRE.emberGlow * clamp01(temp) : 0,
      char: element === 'wood' && hasBurned ? 1 : 0,
      isEmber,
      hasBurned,
      burning: false,
      crumbling: false,
      burnTicks: 0,
      exposureTicks: 0,
      exposureGap: 0,
      fireSource: false,
      heatIdx: -1,
      touching: new Set(),
      body,
      collider,
      mass,
      color: this.colorFor(init.colorIndex, init.shade ?? 0, element),
      colorIndex: init.colorIndex,
      shade: init.shade ?? 0,
      chainHop: 0,
      scale: formVisualScale(init.form, new THREE.Vector3()),
      radius: formBoundingRadius(init.form),
      prevPos: pos.clone(),
      currPos: pos.clone(),
      prevQuat: quat.clone(),
      currQuat: quat.clone(),
      settled: false,
      spawnT: init.popIn ? 0 : 1,
      dieT: null,
      fadeOut: false,
      lastImpactAt: -1,
      highlighted: false,
      isDebris,
      isSliced: !!init.isSliced,
      isNitro: init.form.type === 'nitro',
      graceUntil:
        grace === 'spawn' ? this.simTime + SPAWN_GRACE_SECONDS : typeof grace === 'number' ? this.simTime + grace : 0,
      awaitingFirstImpact: grace === 'spawn',
      heat: 0,
      bornAt: this.simTime,
      debrisSlow: 0,
      debrisRest: 0,
      pendingFracture: false,
      armed: false,
      inField: false,
      inCore: false,
      role: init.role ?? null,
      unbreakable: !!init.unbreakable,
      sandPlanes: shardPlanes(init.form),
      sandImp: null,
    }
    this.alive.push(obj)
    if (this.alive.length > this.fireStats.peakBodies) this.fireStats.peakBodies = this.alive.length
    bucket.list.push(obj)
    bucket.colorDirty = true
    bucket.matDirty = true
    this.byCollider.set(collider.handle, obj)
    this.markActive()
    if (init.sleeping) this.sleepAfterStep.push(obj)
    this.statsDirty = true
    return obj
  }

  /**
   * Remove a body from the simulation. Visually it shrinks out ('shrink'),
   * darkens and shrinks ('fade', debris), or disappears at once ('instant', when
   * it is replaced in place by halves / fragments / a blast).
   */
  private despawn(obj: PhysObject, mode: 'shrink' | 'fade' | 'instant'): void {
    if (obj === this.drag?.obj) this.endDrag(false)
    // Sand that rested on or against it wakes (its last box, grown by two grain radii).
    if (obj.body) this.wakeSandAround(obj)
    this.untouch(obj)
    if (obj.collider) this.byCollider.delete(obj.collider.handle)
    if (obj.body) this.world.removeRigidBody(obj.body)
    obj.body = null
    obj.collider = null
    obj.highlighted = false
    obj.inField = false
    obj.inCore = false
    obj.pendingFracture = false
    obj.dieT = mode === 'instant' ? 1 : 0
    obj.fadeOut = mode === 'fade'
    obj.prevPos.copy(obj.currPos)
    obj.prevQuat.copy(obj.currQuat)
    const i = this.alive.indexOf(obj)
    if (i >= 0) this.alive.splice(i, 1)
    obj.bucket.colorDirty = true
    this.markActive()
    this.statsDirty = true
  }

  /**
   * Make room for `extra` new bodies under the 150 cap. Recycling order:
   * oldest sleeping debris → oldest debris → oldest sleeping shape → oldest shape.
   */
  private ensureCapacity(extra: number): boolean {
    while (this.alive.length + extra > MAX_BODIES) {
      if (!this.recycleOne()) return false
    }
    return true
  }

  private recycleOne(): boolean {
    if (this.recycleBlocked) return false
    const dragged = this.drag?.obj
    const find = (pred: (o: PhysObject) => boolean) => this.alive.find((o) => o !== dragged && pred(o))
    const victim =
      find((o) => o.isDebris && !!o.body?.isSleeping()) ??
      find((o) => o.isDebris) ??
      find((o) => !!o.body?.isSleeping()) ??
      find(() => true)
    if (!victim) return false
    const where = victim.currPos.clone()
    this.despawn(victim, victim.isDebris ? 'fade' : 'shrink')
    // Wake whatever was resting on it so the pile settles naturally.
    for (const obj of this.alive) {
      if (obj.body && obj.currPos.distanceToSquared(where) < 4) obj.body.wakeUp()
    }
    return true
  }

  private wakeAll(): void {
    for (const obj of this.alive) if (obj.body && obj !== this.drag?.obj) obj.body.wakeUp()
  }

  private readBodyState(obj: PhysObject) {
    const body = obj.body!
    const t = body.translation()
    const r = body.rotation()
    const lv = body.linvel()
    const av = body.angvel()
    return {
      pos: new THREE.Vector3(t.x, t.y, t.z),
      quat: new THREE.Quaternion(r.x, r.y, r.z, r.w),
      linvel: new THREE.Vector3(lv.x, lv.y, lv.z),
      angvel: new THREE.Vector3(av.x, av.y, av.z),
    }
  }

  // =====================================================================
  // Fracture
  // =====================================================================

  /**
   * An impact was registered on `obj`. `impulse` is the contact impulse (N·s) and
   * `e` the combined restitution, so the normal approach speed is J / (m·(1+e))
   * and the impact's kinetic energy per kg is ½·v².
   */
  private noteImpact(obj: PhysObject, impulse: number, e: number): void {
    if (!obj.body || obj.dieT !== null || obj.isDebris || obj === this.drag?.obj) return
    if (obj.awaitingFirstImpact) {
      obj.awaitingFirstImpact = false
      obj.graceUntil = Math.min(obj.graceUntil, this.simTime + FIRST_IMPACT_GRACE_SECONDS)
      return
    }
    if (this.simTime < obj.graceUntil) return
    const v = impulse / (obj.mass * (1 + e))
    const energyPerKg = 0.5 * v * v
    this.impactLog.push({ id: obj.id, energyPerKg, time: this.simTime })
    if (this.impactLog.length > 48) this.impactLog.shift()
    if (obj.unbreakable) return
    if (obj.isNitro) {
      if (energyPerKg >= NITRO_TRIGGER_ENERGY_PER_KG) this.queueDetonation(obj, 0)
      return
    }
    if (this.destructible && energyPerKg >= FRACTURE_ENERGY_PER_KG) this.queueFracture(obj)
  }

  private queueFracture(obj: PhysObject): void {
    if (obj.pendingFracture || obj.isDebris || obj.isNitro || obj.unbreakable || !obj.body) return
    obj.pendingFracture = true
    this.fractureQueue.push(obj)
  }

  /**
   * Shatter into 4–6 debris shards that share the parent's mass and momentum.
   * The parent's state when it breaks decides the shards: a burning parent (a
   * burn-out crumble, or burning wood hit hard or caught in a blast) breaks into
   * embers; anything else into plain impact shards. At the body cap the usual
   * recycling makes room; if it can't, there are no shards and the parent is gone.
   */
  private fracture(obj: PhysObject): void {
    if (!obj.body || obj.dieT !== null || obj.isDebris || obj.unbreakable) return
    const parent = this.readBodyState(obj)
    const layout = fractureLayout(obj.form)
    const totalVolume = layout.reduce((s, c) => s + c.volume, 0)
    const parentMass = obj.mass
    const color = obj.color
    const embers = obj.burning
    const crumble = obj.crumbling
    const crumbleEntry = embers ? { id: obj.id, time: this.simTime, embers: [] as number[], reason: crumble ? ('burn-out' as const) : ('shatter' as const) } : null
    if (crumbleEntry) {
      this.crumbleLog.push(crumbleEntry)
      if (this.crumbleLog.length > 256) this.crumbleLog.shift()
    }
    this.despawn(obj, 'instant')
    if (!this.ensureCapacity(layout.length)) {
      // No room for fragments: a burning body that crumbles away leaves only smoke.
      if (embers) this.puffSmoke(obj, 'crumble', parent.pos)
      return
    }

    const toCamera = this.camera.position.clone().sub(parent.pos).normalize()
    this.impactRings.spawn(parent.pos, toCamera, color, 0.9)
    // Crystalline burst at the moment of fracture (debris report no contact forces, so no
    // impact sounds of their own). A burn-out crumble is silent: fire audio comes later.
    if (!crumble) this.audio?.shatter(Math.min(1, parentMass))

    for (const child of layout) {
      const pos = child.pos.clone().applyQuaternion(parent.quat).add(parent.pos)
      const quat = parent.quat.clone().multiply(child.quat)
      const offset = pos.clone().sub(parent.pos)
      // Rigid-body velocity at the fragment's location: v + ω × r.
      const linvel = parent.linvel.clone().add(new THREE.Vector3().crossVectors(parent.angvel, offset))
      const mass = (parentMass * child.volume) / totalVolume
      const frag = this.createBody({
        form: child.form,
        material: 'shard',
        element: obj.element,
        // Embers are born at T = 1 and charred; impact shards keep the parent's heat (and its char).
        temp: embers ? 1 : obj.temp,
        melt: obj.melt,
        meltSteps: obj.meltSteps,
        isEmber: embers,
        hasBurned: embers || obj.hasBurned,
        pos,
        quat,
        linvel,
        angvel: parent.angvel.clone().add(
          new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(8),
        ),
        mass,
        colorIndex: obj.colorIndex,
        shade: obj.shade + (Math.random() - 0.5) * 0.16,
        isDebris: true,
      })
      crumbleEntry?.embers.push(frag.id)
      // Modest outward scatter impulse: J = m · Δv along the shard's direction.
      const push = child.push.clone().applyQuaternion(parent.quat)
      const dv = FRACTURE_SCATTER_SPEED * (0.7 + Math.random() * 0.6)
      frag.body!.applyImpulse({ x: push.x * dv * frag.mass, y: push.y * dv * frag.mass, z: push.z * dv * frag.mass }, true)
    }
  }

  // =====================================================================
  // Slicing
  // =====================================================================

  /** Bisect `obj` with the world plane (normal `n` through `point`). */
  private sliceObject(obj: PhysObject, n: THREE.Vector3, point: THREE.Vector3): boolean {
    if (!obj.body) return false
    const parent = this.readBodyState(obj)
    const inv = parent.quat.clone().invert()
    const nLocal = n.clone().applyQuaternion(inv)
    const pLocal = point.clone().sub(parent.pos).applyQuaternion(inv)
    const layout = sliceLayout(obj.form, nLocal, pLocal)
    if (!layout) return false
    const totalVolume = layout[0].volume + layout[1].volume
    const parentMass = obj.mass
    // Burning wood: both halves carry on the parent's burn (its remaining time), each in
    // its own slot under the cap. A body already crumbling has burned out: halves char.
    const burnTicks = obj.burning && !obj.crumbling ? obj.burnTicks : -1
    this.despawn(obj, 'instant')
    if (!this.ensureCapacity(2)) return true

    for (const child of layout) {
      const pos = child.pos.clone().applyQuaternion(parent.quat).add(parent.pos)
      const quat = parent.quat.clone().multiply(child.quat)
      const offset = pos.clone().sub(parent.pos)
      const half = this.createBody({
        form: child.form,
        material: obj.material,
        element: obj.element,
        temp: obj.temp,
        melt: obj.melt,
        meltSteps: obj.meltSteps,
        // Halves are never embers (not debris). Unburned halves stay flammable; halves of
        // burned wood stay charred; halves of burning wood are set alight below.
        hasBurned: obj.hasBurned || obj.burning,
        pos,
        quat,
        // Inherit the parent's motion: v + ω × r, same spin.
        linvel: parent.linvel.clone().add(new THREE.Vector3().crossVectors(parent.angvel, offset)),
        angvel: parent.angvel,
        mass: (parentMass * child.volume) / totalVolume,
        colorIndex: obj.colorIndex,
        shade: obj.shade,
        isSliced: true,
        grace: 0.3,
      })
      half.heat = 1
      if (burnTicks >= 0) {
        // The parent's slot was freed with it, so the first half always fits; the second
        // burns only if another slot is free, else it stays charred (unpinned, cooling).
        if (this.burningCount() < FIRE.maxBurning) this.continueBurn(half, burnTicks)
        else this.refreshHeatLook(half)
      }
      // Slight separation impulse perpendicular to the cut.
      const push = child.push.clone().applyQuaternion(parent.quat).multiplyScalar(SLICE_SEPARATION_SPEED * half.mass)
      half.body!.applyImpulse({ x: push.x, y: push.y, z: push.z }, true)
    }
    return true
  }

  private startSlice(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect()
    this.slice = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY, cut: new Set() }
    this.laser.begin(e.clientX - rect.left, e.clientY - rect.top, performance.now())
  }

  private extendSlice(x: number, y: number): void {
    const s = this.slice
    if (!s) return
    const rect = this.canvas.getBoundingClientRect()
    this.laser.extend(x - rect.left, y - rect.top, performance.now())
    if (Math.hypot(x - s.lastX, y - s.lastY) < SLICE_SEGMENT_PX) return
    this.sliceSegment(s.lastX, s.lastY, x, y, rect)
    s.lastX = x
    s.lastY = y
  }

  private endSlice(): void {
    const s = this.slice
    if (!s) return
    this.slice = null
    this.laser.end()
    try {
      if (this.canvas.hasPointerCapture(s.pointerId)) this.canvas.releasePointerCapture(s.pointerId)
    } catch {
      /* pointer already gone */
    }
    this.applyModeToControls()
  }

  /**
   * One stroke of the blade from screen point A to B. The cutting plane is the
   * plane swept by the finger's ray: it contains the eye and both rays, so the
   * cut lands exactly along the line the player drew.
   */
  private sliceSegment(ax: number, ay: number, bx: number, by: number, rect: DOMRect): void {
    const s = this.slice
    if (!s) return
    const eye = this.camera.position
    const dirA = this.screenRay(ax, ay, rect, new THREE.Vector3())
    const dirB = this.screenRay(bx, by, rect, new THREE.Vector3())
    const n = new THREE.Vector3().crossVectors(dirA, dirB)
    if (n.lengthSq() < 1e-12) return
    n.normalize()
    const screenUp = _v3.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize()
    const sdx = bx - ax
    const sdy = by - ay
    const slen = Math.hypot(sdx, sdy) || 1

    for (const obj of [...this.alive]) {
      if (!obj.body || obj.dieT !== null || obj.isDebris || obj.isSliced || s.cut.has(obj.id)) continue
      if (Math.abs(n.dot(_v1.subVectors(obj.currPos, eye))) > obj.radius * 0.85) continue
      const centre = _v1.copy(obj.currPos).project(this.camera)
      if (centre.z > 1) continue // behind the camera
      const cx = rect.left + ((centre.x + 1) / 2) * rect.width
      const cy = rect.top + ((1 - centre.y) / 2) * rect.height
      const edge = _v2.copy(obj.currPos).addScaledVector(screenUp, obj.radius).project(this.camera)
      const pr = Math.hypot(
        (edge.x - centre.x) * 0.5 * rect.width,
        (edge.y - centre.y) * 0.5 * rect.height,
      )
      if (distToSegment(cx, cy, ax, ay, bx, by) > pr * 0.9) continue

      s.cut.add(obj.id)
      this.laser.burst(cx - rect.left, cy - rect.top, -sdy / slen, sdx / slen)
      haptics.slice()
      this.audio?.slice()
      if (obj.isNitro) {
        this.queueDetonation(obj, 0)
        continue
      }
      this.sliceObject(obj, n, eye)
    }
  }

  private screenRay(clientX: number, clientY: number, rect: DOMRect, out: THREE.Vector3): THREE.Vector3 {
    _ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    return out.set(_ndc.x, _ndc.y, 0.5).unproject(this.camera).sub(this.camera.position).normalize()
  }

  // =====================================================================
  // Heat (the maths is in heat.ts; this is the plumbing)
  // =====================================================================

  /**
   * One heat tick: conduction between touching bodies, cooling, metal glow and
   * ice wetness, then ice melt steps. Sleeping bodies are read and written
   * without waking them (temperatures live on our side, not in the solver).
   */
  private runHeatTick(allowMelt = true): void {
    const t0 = performance.now()
    const B = this.heatBuf
    let n = 0
    let active = false
    for (const o of this.alive) {
      if (!o.body || !o.collider) {
        o.heatIdx = -1
        continue
      }
      o.heatIdx = n
      B.objs[n] = o
      B.temps[n] = o.temp
      B.cond[n] = CONDUCTIVITY[o.element]
      // Embers cool fast (0.3/s); everything else at the heat model's rate.
      B.cool[n] = o.isEmber ? FIRE.emberCooling : HEAT.cooling
      B.pins[n] = o.pin
      const pinned = Number.isFinite(o.pin)
      B.hot[n] = (pinned ? clamp01(o.pin) : o.temp) > HEAT.hot ? 1 : 0
      if (o.temp > 0 || pinned) active = true
      n++
    }
    this.heatTicks++
    this.heatPairCount = 0
    if (!active) {
      // Everything is at ambient: nothing to conduct, cool or melt.
      for (let i = 0; i < n; i++) B.objs[i] = null
      this.recordHeatTiming(t0)
      return
    }

    // Touching pairs with at least one hot body (see PhysObject.touching): only pairs
    // with an active contact point conduct, never bounding-box overlaps. Sleeping
    // islands keep their contacts, so a resting pile conducts without being woken.
    // The floor and static colliders are not bodies, so they never take part.
    const pairs = B.pairs
    for (let i = 0; i < n; i++) {
      if (!B.hot[i]) continue
      for (const other of B.objs[i]!.touching) {
        const j = other.heatIdx
        if (j < 0 || B.objs[j] !== other) continue
        // Two hot bodies: take the pair once, from the lower index.
        if (B.hot[j] && j < i) continue
        const k = this.heatPairCount
        if (k * 2 + 1 >= pairs.length) break
        pairs[k * 2] = i
        pairs[k * 2 + 1] = j
        this.heatPairCount = k + 1
      }
    }
    this.heatPairsLast = this.heatPairCount
    const out = heatTick(
      B.temps.subarray(0, n),
      B.cond.subarray(0, n),
      B.pairs.subarray(0, this.heatPairCount * 2),
      B.pins.subarray(0, n),
      HEAT.dt,
      B.out.subarray(0, n),
      B.cool.subarray(0, n),
    )

    let melting: PhysObject[] | null = null
    let changed = false
    for (let i = 0; i < n; i++) {
      const o = B.objs[i]!
      B.objs[i] = null
      o.temp = out[i]
      if (this.refreshHeatLook(o)) changed = true
      if (allowMelt && o.element === 'ice' && o.temp > MELT.threshold) {
        // Melt progress only ever builds up.
        o.melt = Math.min(1, o.melt + meltGain(o.temp, HEAT.dt))
        if (meltStepsFor(o.melt) > o.meltSteps) (melting ??= []).push(o)
      }
    }
    this.recordHeatTiming(t0)
    if (changed) this.needsRender = true
    if (melting) {
      for (const o of melting) {
        while (o.body && o.meltSteps < meltStepsFor(o.melt)) this.meltStep(o)
      }
    }
  }

  private recordHeatTiming(t0: number): void {
    this.heatTimings[this.heatTimingCursor] = performance.now() - t0
    this.heatTimingCursor = (this.heatTimingCursor + 1) % STEP_TIMING_SAMPLES
  }

  private readonly onCollisionEvent = (h1: number, h2: number, started: boolean): void => {
    const a = this.byCollider.get(h1)
    const b = this.byCollider.get(h2)
    if (!a || !b || a === b) return
    if (started) {
      a.touching.add(b)
      b.touching.add(a)
    } else {
      a.touching.delete(b)
      b.touching.delete(a)
    }
  }

  /**
   * Update a body's look from its temperature and fire state: metal glow, ice wet
   * sheen, and on wood the fire glow and char. True if the instance attribute changed.
   */
  private refreshHeatLook(o: PhysObject): boolean {
    const wood = o.element === 'wood'
    const glow = o.element === 'metal' ? glowAmount(o.temp) : 0
    const wet = o.element === 'ice' ? iceWetness(o.temp) : 0
    const fg = wood ? fireGlow(o) : 0
    const ch = wood ? charAmount(o) : 0
    // Skip invisible changes, but always land exactly on 0 (the glow switches off).
    const differs = (a: number, b: number) => Math.abs(a - b) > 1e-3 || (a === 0) !== (b === 0)
    if (!differs(glow, o.glow) && !differs(wet, o.wet) && !differs(fg, o.fireGlow) && !differs(ch, o.char)) return false
    o.glow = glow
    o.wet = wet
    o.fireGlow = fg
    o.char = ch
    o.bucket.matDirty = true
    return true
  }

  /**
   * One ice shrink step: ×0.85 about the body's centre, collider and mesh rebuilt
   * together. Wakes only the ice and whatever rests on it; the fifth step dissolves it.
   */
  private meltStep(obj: PhysObject): void {
    const body = obj.body
    const collider = obj.collider
    if (!body || !collider) return
    const R = this.R
    obj.meltSteps++
    const dissolve = obj.meltSteps >= MELT.steps

    // Before the collider changes: what rests on the ice (it must wake and settle
    // down onto the smaller block), and what else is asleep. Rapier wakes every body
    // touching a collider that is replaced or removed; the ones that don't rest on
    // the ice are put back to sleep right after the next step.
    const resting = this.restingOn(obj)
    for (const o of this.alive) {
      if (o !== obj && !resting.has(o) && o.body?.isSleeping()) this.resleepAfterStep.push(o)
    }

    // Sand on the shrinking block wakes and settles onto the smaller one.
    this.wakeSandAround(obj)
    const k = MELT.shrink
    const d = obj.form.d
    const form = makeForm(obj.form.type, d.x * k, d.y * k, d.z * k)
    const mass = obj.mass * k * k * k
    this.byCollider.delete(collider.handle)
    this.world.removeCollider(collider, false)
    const desc = createColliderDesc(R, form)
      .setMass(mass)
      .setRestitution(materialRestitution(obj.material, this.restitution, obj.element))
      .setFriction(materialFriction(obj.material, this.friction, obj.element))
      .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
      .setFrictionCombineRule(R.CoefficientCombineRule.Min)
      .setActiveEvents(bodyEvents(R, obj.isDebris))
    // The old collider's contacts go with it; the new one reports its own next step.
    this.untouch(obj)
    const next = this.world.createCollider(desc, body)
    if (!obj.isDebris) next.setContactForceEventThreshold(mass * IMPACT_ACCEL_THRESHOLD)
    obj.collider = next
    this.byCollider.set(next.handle, obj)
    obj.form = form
    obj.sandPlanes = shardPlanes(form)
    formVisualScale(form, obj.scale)
    obj.radius = formBoundingRadius(form)
    obj.mass = mass
    body.wakeUp()
    for (const o of resting) o.body?.wakeUp()

    this.meltLog.push({
      id: obj.id,
      step: obj.meltSteps,
      time: this.simTime,
      dims: [form.d.x, form.d.y, form.d.z],
      collider: colliderExtent(next),
      mass,
      woken: [obj.id, ...[...resting].map((o) => o.id)],
      dissolved: dissolve,
    })
    if (this.meltLog.length > 64) this.meltLog.shift()
    this.audio?.melt()
    obj.settled = false
    this.shadowDirty = true
    if (dissolve) this.despawn(obj, 'shrink')
    this.markActive()
  }

  /** Bodies resting on `base`, directly or stacked on top of one that does (by contact normals). */
  private restingOn(base: PhysObject): Set<PhysObject> {
    const out = new Set<PhysObject>()
    if (Math.abs(this.gravityY) < 0.01) return out // nothing rests on anything in zero-G
    const up = this.gravityY < 0 ? 1 : -1
    const np = this.world.narrowPhase
    const queue = [base]
    while (queue.length) {
      const cur = queue.shift()!
      const h1 = cur.collider?.handle
      if (h1 === undefined) continue
      np.contactPairsWith(h1, (h2) => {
        const other = this.byCollider.get(h2)
        if (!other || other === base || out.has(other) || !other.body) return
        let rests = false
        np.contactPair(h1, h2, this.world.bodies, (m, flipped) => {
          if (m.numSolverContacts() === 0) return
          // The manifold normal points from its first collider to its second; make it
          // point from `cur` to `other`: the other body rests on it when that is "up".
          const ny = m.normal().y * (flipped ? -1 : 1)
          if (ny * up > 0.5) rests = true
        })
        if (rests) {
          out.add(other)
          queue.push(other)
        }
      })
    }
    return out
  }

  /** Drop a body from every contact set (its collider is going away). */
  private untouch(obj: PhysObject): void {
    for (const other of obj.touching) other.touching.delete(obj)
    obj.touching.clear()
  }

  /** Clear All / load / Puzzle: no heat or fire state outlives the bodies. */
  private resetHeat(): void {
    this.heatStepCounter = 0
    this.resleepAfterStep = []
    this.meltLog.length = 0
    this.resetFireStats()
    // Every fire is out: no particles, no crackle.
    this.fireFx.clear()
    this.fireFx.resetStats()
    this.smokeLog.length = 0
    this.audio?.stopFire()
  }

  private resetFireStats(): void {
    this.fireLog.length = 0
    this.burnLog.length = 0
    this.crumbleLog.length = 0
    this.torchLog.length = 0
    this.fireStats = { maxBurning: this.burningCount(), refused: 0, peakBodies: this.alive.length, deferredTicks: 0, last: null }
  }

  /** Set a body's temperature once (0…1). Sleeping bodies stay asleep. Dev / test heater. */
  setTemp(id: number, t: number): boolean {
    const o = this.alive.find((b) => b.id === id)
    if (!o || !Number.isFinite(t)) return false
    this.heatTo(o, t)
    return true
  }

  private heatTo(o: PhysObject, t: number): void {
    o.temp = clamp01(t)
    if (this.refreshHeatLook(o)) this.markActive()
  }

  /**
   * Hold a body at a temperature every heat tick until cleared with null. This is
   * the hook heat sources (fire) use; it doesn't wake the body.
   */
  pinTemp(id: number, t: number | null): boolean {
    const o = this.alive.find((b) => b.id === id)
    if (!o) return false
    this.holdTemp(o, t)
    return true
  }

  private holdTemp(o: PhysObject, t: number | null): void {
    if (t === null || !Number.isFinite(t)) {
      o.pin = NO_PIN
      return
    }
    o.pin = clamp01(t)
    o.temp = o.pin
    if (this.refreshHeatLook(o)) this.markActive()
  }

  // =====================================================================
  // Fire (the rules are in fire.ts; this is the plumbing)
  // =====================================================================

  private burningCount(): number {
    let n = 0
    for (const o of this.alive) if (o.burning) n++
    return n
  }

  /**
   * One fire tick, right after the heat tick (so it shares its clock: paused while
   * frozen and in Puzzle mode). Burns advance, burned-out bodies crumble or char,
   * exposure timers build from the ignition sources each body touches, and bodies
   * at 1 s ignite while fewer than 24 burn. Sleeping bodies are never woken.
   */
  private runFireTick(): void {
    const live = this.fireLive
    live.length = 0
    for (const o of this.alive) if (o.body && o.collider) live.push(o)
    const stats = fireTick(live, (o) => o.touching, this.fireHooks)
    this.fireStats.last = stats
    if (stats.deferred) this.fireStats.deferredTicks++
    if (stats.burning > this.fireStats.maxBurning) this.fireStats.maxBurning = stats.burning
    // Burning wood darkens as it burns; embers dim as they cool (refreshed with the heat look).
    let changed = false
    for (const o of live) if (o.burning && this.refreshHeatLook(o)) changed = true
    if (changed) this.needsRender = true
    live.length = 0
  }

  /** One particle step: flames on every burning body, sparks from embers still above T 0.4; the crackle level. */
  private stepFireFx(): void {
    const burning = this.fxBurning
    const embers = this.fxEmbers
    burning.length = 0
    embers.length = 0
    for (const o of this.alive) {
      if (!o.body) continue
      if (o.burning) burning.push(o)
      else if (o.isEmber && o.temp > FIRE.emberIgnite) embers.push(o)
    }
    if (burning.length || embers.length || this.fireFx.count) this.fireFx.step(FIXED_DT, burning, embers, this.gravitySign < 0 ? 1 : -1)
    // The crackle follows the number of fires (√n) and fades out when the last goes out.
    this.audio?.fire(burning.length)
    burning.length = 0
    embers.length = 0
  }

  /** A short burst of smoke where `o` was (an expired ember, or a crumble with no room for embers). */
  private puffSmoke(o: PhysObject, cause: 'ember' | 'crumble', at: THREE.Vector3 = o.currPos): void {
    const made = this.fireFx.smoke(at, cause === 'ember' ? FIRE_FX.emberSmoke : FIRE_FX.crumbleSmoke)
    this.smokeLog.push({ id: o.id, time: this.simTime, cause, made })
    if (this.smokeLog.length > 128) this.smokeLog.shift()
  }

  /**
   * Set a body on fire: held at T = 1 through the pinTemp hook for 6 s. Enforces the
   * core rule itself (Wood, not debris, never burned), whatever the caller checked.
   * It does not wake the body or anything it touches.
   */
  private ignite(o: PhysObject, cause: 'torch' | 'spread'): boolean {
    if (!canIgnite(o) || !o.body || o.dieT !== null) {
      this.fireStats.refused++
      return false
    }
    o.burning = true
    o.burnTicks = 0
    o.exposureTicks = 0
    o.exposureGap = 0
    this.holdTemp(o, 1)
    this.refreshHeatLook(o)
    const burning = this.burningCount()
    if (burning > this.fireStats.maxBurning) this.fireStats.maxBurning = burning
    this.fireLog.push({
      id: o.id,
      time: this.simTime,
      cause,
      isDebris: o.isDebris,
      burningAfter: burning,
      sleeping: o.body.isSleeping(),
      sources:
        cause === 'spread'
          ? [...o.touching]
              .filter((t) => t.fireSource)
              .map((t) => ({ id: t.id, kind: t.burning ? ('burning' as const) : t.isEmber ? ('ember' as const) : ('metal' as const), temp: t.temp }))
          : [],
    })
    if (this.fireLog.length > 512) this.fireLog.shift()
    // A whoosh (at most 4 a second), the crackle picks up, and a short buzz (at most 2 a second).
    this.audio?.ignite()
    this.audio?.fire(burning)
    haptics.ignite()
    this.markActive()
    return true
  }

  /**
   * A half of sliced burning wood carries on its parent's burn: burning from the same
   * tick count (the parent's remaining time), pinned at T = 1. It is not a new ignition
   * (no whoosh, no buzz) and, like any burn, ends in a crumble or char.
   */
  private continueBurn(o: PhysObject, burnTicks: number): void {
    o.hasBurned = false
    o.burning = true
    o.burnTicks = burnTicks
    o.exposureTicks = 0
    o.exposureGap = 0
    this.holdTemp(o, 1)
    this.refreshHeatLook(o)
    const burning = this.burningCount()
    if (burning > this.fireStats.maxBurning) this.fireStats.maxBurning = burning
    this.fireLog.push({ id: o.id, time: this.simTime, cause: 'slice', isDebris: o.isDebris, burningAfter: burning, sleeping: !!o.body?.isSleeping(), sources: [] })
    if (this.fireLog.length > 512) this.fireLog.shift()
    this.audio?.fire(burning)
    this.markActive()
  }

  /**
   * A burn is over: it has burned. With Destructible on it crumbles into embers
   * through the shatter path (it keeps burning, and its slot, until it breaks up a
   * step or two later); with it off it chars in place.
   */
  private burnOut(o: PhysObject): void {
    o.hasBurned = true
    if (this.destructible && !o.unbreakable && !o.isNitro && o.body) {
      o.crumbling = true
      this.queueFracture(o)
      this.burnLog.push({ id: o.id, time: this.simTime, outcome: 'crumble' })
    } else {
      this.charInPlace(o)
      this.burnLog.push({ id: o.id, time: this.simTime, outcome: 'char' })
    }
    if (this.burnLog.length > 512) this.burnLog.shift()
  }

  /** Put a fire out in place: charred (dark), unpinned, cooling normally, never to burn again. */
  private charInPlace(o: PhysObject): void {
    o.burning = false
    o.crumbling = false
    o.hasBurned = true
    o.burnTicks = FIRE.burnTicks
    this.holdTemp(o, null)
    if (this.refreshHeatLook(o)) this.markActive()
  }

  /**
   * The Torch: intact, never-burned wood ignites; metal, ice and standard bodies are
   * heated to T = 1 once. Debris, burning and charred wood are left alone, and at the
   * cap a wood tap does nothing (it is not queued). Sandbox only, and not while frozen.
   */
  private applyTorch(obj: PhysObject): TorchResult {
    let result: TorchResult
    if (this.puzzle || this.frozen || this.disposed) result = 'unavailable'
    else if (!obj.body || obj.dieT !== null || obj.isDebris) result = 'ignored'
    else if (obj.element === 'wood') {
      if (!canIgnite(obj)) result = 'ignored'
      else if (this.burningCount() >= FIRE.maxBurning) {
        // At the cap the tap fizzles: a short fizz, no ignition, no buzz.
        result = 'capped'
        this.audio?.fizz()
      }
      else result = this.ignite(obj, 'torch') ? 'ignited' : 'ignored'
    } else {
      this.heatTo(obj, 1)
      result = 'heated'
    }
    this.torchLog.push({ id: obj.id, time: this.simTime, result })
    if (this.torchLog.length > 128) this.torchLog.shift()
    return result
  }

  private endTorch(): void {
    const id = this.torchPointer
    if (id === null) return
    this.torchPointer = null
    try {
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id)
    } catch {
      /* pointer already gone */
    }
    this.applyModeToControls()
  }

  // =====================================================================
  // Sand
  // =====================================================================

  /**
   * One sand step: the spout (while pouring), the live bodies as the grains see them
   * (pose and velocity at the end of this physics step), then the particle solve.
   */
  private stepSand(): void {
    const sim = this.sand
    if (!this.pour && sim.count === 0) return
    const t0 = performance.now()
    this.fillSandBodies()
    if (this.pour) this.emitPour()
    const ran = sim.stepsRun
    if (sim.count > 0) {
      const g = this.world.gravity
      sim.step(FIXED_DT, g.x, g.y, g.z)
      this.applySandImpulses()
    }
    const ms = performance.now() - t0
    if (sim.count > 0 || sim.stepsRun !== ran) {
      const c = this.sandTimingCursor
      this.sandTimings[c] = ms
      this.sandAwakeAt[c] = sim.awake
      this.sandTimingCursor = (c + 1) % SAND_TIMING_SAMPLES
      this.sandTimingCount++
    }
    if (sim.stepsRun !== ran) this.needsRender = true
  }

  /** Every live body, as the sand sees it this step. */
  private fillSandBodies(): void {
    const sim = this.sand
    const list = sim.bodies
    let n = 0
    for (const o of this.alive) {
      if (!o.body) continue
      let b = list[n]
      if (!b) list[n] = b = makeSandBody()
      this.toSandBody(o, b)
      b.id = o.id
      b.coupled = o.body.isDynamic()
      b.asleep = o.body.isSleeping()
      this.sandBodyObjs[n] = o
      n++
    }
    sim.nBodies = n
    this.sandBodyObjs.length = n
  }

  /**
   * Two-way coupling: each coupled body gets the step's particle impulse once, at the
   * impulse-weighted contact point: the awake grains' contacts plus the resting load of
   * the sleeping grains on it.
   *
   * The grains were solved against the body as if it could not move, and the body only
   * answers a step later, so sand riding on a light body would hand back more momentum
   * than the body has and the two would shake each other ever harder (a lag-one loop
   * with gain G = Σm/M + Σm·r²/I over the touching grains). So the contact part is
   * low-passed per body with weight 1 / (1 + G): the same steady push, without the
   * overshoot; a lone grain hitting a body (G ≈ 0) still lands in full at once.
   *
   * The total is capped at 0.5 × M × 9.81 × dt × 4 (twice the body's weight over the
   * step) so a pour cannot launch it. A sleeping body takes no load: it wakes only when
   * grains strike it (closing faster than 0.5 m/s) with more than 0.02 × M in one step;
   * grains merely pressing on it, and smaller strikes, are dropped, so sand piled on a
   * settled body, or a trickle onto a settled stack, does not keep it awake. (Never runs
   * while frozen.)
   */
  private applySandImpulses(): void {
    const sim = this.sand
    if (!sim.couple) return
    const t0 = performance.now()
    const st = this.sandCouple
    for (let k = 0; k < sim.nBodies; k++) {
      const b = sim.bodies[k]
      if (!b.coupled) continue
      const o = this.sandBodyObjs[k]
      const body = o.body
      if (!body) continue
      let f = o.sandImp
      if (b.jw <= 0 && b.lw <= 0 && (!f || f[3] === 0)) continue
      const m = body.mass()
      if (b.asleep || body.isSleeping()) {
        if (f) f.fill(0)
        const raw = Math.sqrt(b.ix * b.ix + b.iy * b.iy + b.iz * b.iz)
        if (raw <= SAND_WAKE_IMPULSE * m) {
          if (b.jw > 0) st.dropped++
          continue
        }
        st.woke++
      }
      // Low-pass the contact part (see above).
      if (!f) f = o.sandImp = new Float64Array(7)
      let w = 1
      if (b.jm > 0) {
        const c = body.worldCom()
        const inertia = body.principalInertia()
        const iMin = Math.max(1e-6, Math.min(inertia.x, inertia.y, inertia.z))
        const mr2 = Math.max(0, b.jmr - 2 * (c.x * b.jmx + c.y * b.jmy + c.z * b.jmz) + (c.x * c.x + c.y * c.y + c.z * c.z) * b.jm)
        w = 1 / (1 + b.jm / m + mr2 / iMin)
      }
      f[0] += w * (b.jx - f[0])
      f[1] += w * (b.jy - f[1])
      f[2] += w * (b.jz - f[2])
      f[3] += w * (b.jw - f[3])
      f[4] += w * (b.jpx - f[4])
      f[5] += w * (b.jpy - f[5])
      f[6] += w * (b.jpz - f[6])
      if (f[3] < 1e-12) f.fill(0)
      const jw = f[3] + b.lw
      if (jw <= 0) continue
      let jx = f[0] + b.lx
      let jy = f[1] + b.ly
      let jz = f[2] + b.lz
      const j = Math.sqrt(jx * jx + jy * jy + jz * jz)
      if (j < 1e-9) continue
      const raw = j / (SAND_IMPULSE_CAP * m * FIXED_DT)
      if (raw > 1) {
        st.capped++
        jx /= raw
        jy /= raw
        jz /= raw
      }
      if (raw > st.maxRaw) st.maxRaw = raw
      if (Math.min(raw, 1) > st.maxApplied) st.maxApplied = Math.min(raw, 1)
      st.applied++
      _sandJ.x = jx
      _sandJ.y = jy
      _sandJ.z = jz
      _sandP.x = (f[4] + b.lpx) / jw
      _sandP.y = (f[5] + b.lpy) / jw
      _sandP.z = (f[6] + b.lpz) / jw
      body.applyImpulseAtPoint(_sandJ, _sandP, true)
    }
    st.ms += performance.now() - t0
  }

  /**
   * A body's shape, pose, velocity and world box for the sand. Velocities come from
   * the last physics step's motion (a resting or sleeping body reads exactly zero).
   * Sliced halves keep their own shape: a sphere half is a sphere cut by local y = 0, a
   * lengthwise cylinder half a cylinder cut by local x = 0, cube halves are boxes, and
   * shards use their hull's face planes (built once).
   */
  private toSandBody(o: PhysObject, b: SandBody): void {
    const f = o.form
    const { x, y, z } = f.d
    b.a = x
    b.b = y
    b.c = z
    b.r = 0
    b.planes = null
    switch (f.type) {
      case 'cube':
      case 'nitro':
        b.shape = SandShape.Box
        b.r = CUBE_BEVEL * (x / (CUBE_SIZE / 2))
        break
      case 'box':
        b.shape = SandShape.Box
        break
      case 'sphere':
        b.shape = SandShape.Sphere
        break
      case 'cylinder':
        b.shape = SandShape.Cylinder
        break
      case 'hemisphere':
        b.shape = SandShape.Hemisphere
        break
      case 'halfcyl':
        b.shape = SandShape.HalfCylinder
        break
      case 'shard':
        b.shape = SandShape.Hull
        if (!o.sandPlanes) o.sandPlanes = shardPlanes(f)
        b.planes = o.sandPlanes
        break
    }
    const p = o.currPos
    const q = o.currQuat
    b.px = p.x
    b.py = p.y
    b.pz = p.z
    b.qx = q.x
    b.qy = q.y
    b.qz = q.z
    b.qw = q.w
    const inv = 1 / FIXED_DT
    b.vx = (p.x - o.prevPos.x) * inv
    b.vy = (p.y - o.prevPos.y) * inv
    b.vz = (p.z - o.prevPos.z) * inv
    // Angular velocity from the rotation over the step: dq = q · prev⁻¹ (axis · angle / dt).
    const dq = _sq1.copy(o.prevQuat).invert().premultiply(q)
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w)
    const sn = Math.sqrt(dq.x * dq.x + dq.y * dq.y + dq.z * dq.z)
    if (sn > 1e-9) {
      const k = (2 * Math.atan2(sn, dq.w) * inv) / sn
      b.wx = dq.x * k
      b.wy = dq.y * k
      b.wz = dq.z * k
    } else {
      b.wx = b.wy = b.wz = 0
    }
    worldAabb(f, p, q, b)
  }

  /** A body is going away or shrinking: wake the sand in its last box, grown by two radii. */
  private wakeSandAround(o: PhysObject): void {
    if (this.sand.count === 0) return
    worldAabb(o.form, o.currPos, o.currQuat, _wakeBody)
    const pad = 2 * SAND.radius
    const b = _wakeBody
    this.sand.wakeBox(b.minX - pad, b.minY - pad, b.minZ - pad, b.maxX + pad, b.maxY + pad, b.maxZ + pad)
  }

  /** The ground-plane (y = 0) point under a screen point, kept inside the arena. */
  private pourPoint(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const plane = new THREE.Plane(_up, 0)
    if (!this.pointerToPlane(clientX, clientY, plane, out)) return false
    const m = POUR.spread + SAND.radius
    out.set(THREE.MathUtils.clamp(out.x, -ARENA.halfX + m, ARENA.halfX - m), 0, THREE.MathUtils.clamp(out.z, -ARENA.halfZ + m, ARENA.halfZ - m))
    return true
  }

  private startPour(pointerId: number, x: number, z: number, rate: number = POUR.rate): void {
    // The first grain comes out on the next step.
    this.pour = { pointerId, x, z, acc: 1 - rate * FIXED_DT, ticked: false, rate }
    this.pourStats.holds++
    this.applyModeToControls()
    if (this.sand.full) this.pourCapped()
  }

  private endPour(): void {
    const p = this.pour
    if (!p) return
    this.pour = null
    try {
      if (this.canvas.hasPointerCapture(p.pointerId)) this.canvas.releasePointerCapture(p.pointerId)
    } catch {
      /* pointer already gone */
    }
    this.applyModeToControls()
  }

  /** The pool is full: pouring stops, with one soft tick per hold. Settled sand stays. */
  private pourCapped(): void {
    const p = this.pour
    if (!p || p.ticked) return
    p.ticked = true
    this.pourStats.fullTicks++
    this.audio?.pourFull()
    haptics.tick()
  }

  /**
   * ~200 grains a second from a spout above the surface under the finger (the highest
   * settled sand or body top in a small column; mirrored when gravity points up). The
   * grains start with a gentle push along "down", so Zero-G pours still land.
   */
  private emitPour(): void {
    const p = this.pour!
    const sim = this.sand
    p.acc += p.rate * FIXED_DT
    const n = Math.floor(p.acc)
    if (n <= 0) return
    p.acc -= n
    if (sim.full) {
      this.pourStats.refused += n
      this.pourCapped()
      return
    }
    const up = this.gravitySign < 0 ? 1 : -1
    const r = SAND.radius
    const col2 = POUR.column * POUR.column
    let surf = up > 0 ? 0 : ARENA.height
    const { px, py, pz, state } = sim
    for (let i = 0, hi = sim.highWater; i < hi; i++) {
      if (state[i] !== ASLEEP) continue
      const dx = px[i] - p.x
      const dz = pz[i] - p.z
      if (dx * dx + dz * dz > col2) continue
      surf = up > 0 ? Math.max(surf, py[i] + r) : Math.min(surf, py[i] - r)
    }
    for (let k = 0; k < sim.nBodies; k++) {
      const b = sim.bodies[k]
      if (p.x < b.minX - POUR.column || p.x > b.maxX + POUR.column || p.z < b.minZ - POUR.column || p.z > b.maxZ + POUR.column) continue
      surf = up > 0 ? Math.max(surf, b.maxY) : Math.min(surf, b.minY)
    }
    const lo = r + 0.05
    const top = ARENA.height - r - 0.05
    const y0 = THREE.MathUtils.clamp(surf + up * POUR.height, lo, top)
    const mx = ARENA.halfX - r
    const mz = ARENA.halfZ - r
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2
      const d = POUR.spread * Math.sqrt(Math.random())
      const x = THREE.MathUtils.clamp(p.x + Math.cos(a) * d, -mx, mx)
      const z = THREE.MathUtils.clamp(p.z + Math.sin(a) * d, -mz, mz)
      // Grains made in the same step start a diameter apart along the stream.
      const y = THREE.MathUtils.clamp(y0 + up * k * 2.2 * r, lo, top)
      if (sim.spawn(x, y, z, 0, -up * POUR.speed, 0) < 0) {
        this.pourStats.refused += n - k
        this.pourCapped()
        return
      }
      this.pourStats.emitted++
    }
  }

  getTemp(id: number): number | null {
    return this.alive.find((b) => b.id === id)?.temp ?? null
  }

  // =====================================================================
  // Nitro
  // =====================================================================

  private queueDetonation(obj: PhysObject, delaySteps: number, hop = 0): void {
    if (!obj.isNitro || obj.armed || !obj.body) return
    obj.armed = true
    obj.chainHop = hop
    // Keep blasts at least CHAIN_DELAY_STEPS apart: a cluster rolls off as a wave.
    const due = Math.max(this.stepCount + delaySteps, this.lastScheduledDetonation + CHAIN_DELAY_STEPS)
    this.lastScheduledDetonation = due
    this.detonations.push({ obj, dueStep: due })
    obj.bucket.colorDirty = true
  }

  private explode(obj: PhysObject): void {
    if (!obj.body) return
    const centre = obj.currPos.clone()
    this.detonationLog.push({ id: obj.id, step: this.stepCount, time: this.simTime })
    if (this.detonationLog.length > 64) this.detonationLog.shift()
    this.despawn(obj, 'instant')
    this.explosions.spawn(centre, BLAST_RADIUS * 0.6)
    haptics.explosion()
    this.audio?.explosion(obj.chainHop)

    const lift = this.gravityY < -0.01 ? 0.35 : this.gravityY > 0.01 ? -0.35 : 0
    for (const other of [...this.alive]) {
      const body = other.body
      if (!body) continue
      const d = _v1.subVectors(other.currPos, centre)
      const dist = d.length()
      if (dist > BLAST_RADIUS) continue
      // Shockwave sets off neighbouring Nitro — staggered, never in this frame.
      if (other.isNitro) this.queueDetonation(other, CHAIN_DELAY_STEPS, obj.chainHop + 1)
      if (other === this.drag?.obj) continue
      const k = Math.pow(1 - dist / BLAST_RADIUS, 1.5)
      const dir =
        dist > 1e-3
          ? d.divideScalar(dist)
          : d.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize()
      dir.y += lift
      dir.normalize()
      const dv = BLAST_MAX_SPEED * k
      body.applyImpulse({ x: dir.x * dv * other.mass, y: dir.y * dv * other.mass, z: dir.z * dv * other.mass }, true)
      const tq = 0.25 * k * other.mass
      body.applyTorqueImpulse(
        { x: (Math.random() - 0.5) * tq, y: (Math.random() - 0.5) * tq, z: (Math.random() - 0.5) * tq },
        true,
      )
      if (this.destructible && !other.isDebris && !other.isNitro && dist < BLAST_FRACTURE_RADIUS) {
        this.queueFracture(other)
      }
    }
    this.markActive()
  }

  // =====================================================================
  // Singularities
  // =====================================================================

  private notifySingularity(): void {
    this.audio?.singularity(this.singularity?.type ?? null)
    this.opts.onSingularityChange?.({
      type: this.singularity?.type ?? this.armedSingularity,
      placed: this.singularity !== null,
    })
  }

  private placeSingularity(type: SingularityType, pos: THREE.Vector3): void {
    if (this.puzzle) return
    this.singularity = { type, pos: pos.clone(), pulseT: 0 }
    this.armedSingularity = null
    this.singularityFx.setType(type)
    this.singularityFx.setPosition(this.singularity.pos)
    this.wakeAll()
    this.notifySingularity()
    this.markActive()
  }

  private dismissSingularity(): void {
    this.releaseCore()
    const had = this.singularity !== null
    this.singularity = null
    this.armedSingularity = null
    this.singularityFx.setType(null)
    for (const obj of this.alive) obj.inField = false
    if (had) this.wakeAll()
    this.notifySingularity()
    this.markActive()
  }

  /** Restore normal damping on bodies that were inside the event-horizon core. */
  private releaseCore(): void {
    for (const obj of this.alive) {
      if (!obj.inCore || !obj.body) continue
      const spec = MATERIAL_SPECS[obj.material]
      obj.body.setLinearDamping(spec.linearDamping)
      obj.body.setAngularDamping(spec.angularDamping)
      obj.inCore = false
    }
  }

  /** Point on the singularity's horizontal plane under a screen position (clamped inside the arena). */
  private singularityPoint(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SINGULARITY.height)
    if (!this.pointerToPlane(clientX, clientY, plane, out)) return false
    const m = 0.6
    out.set(
      THREE.MathUtils.clamp(out.x, -ARENA.halfX + m, ARENA.halfX - m),
      SINGULARITY.height,
      THREE.MathUtils.clamp(out.z, -ARENA.halfZ + m, ARENA.halfZ - m),
    )
    return true
  }

  private hitsSingularity(clientX: number, clientY: number): boolean {
    const s = this.singularity
    if (!s) return false
    const rect = this.canvas.getBoundingClientRect()
    const p = _v1.copy(s.pos).project(this.camera)
    const sx = rect.left + ((p.x + 1) / 2) * rect.width
    const sy = rect.top + ((1 - p.y) / 2) * rect.height
    return Math.hypot(clientX - sx, clientY - sy) <= SINGULARITY.touchRadius
  }

  /**
   * Softened inverse-square field, applied as per-step impulses:
   *   a = G / (r² + ε²)   (ε = 1 m, so the pull peaks at G/ε² instead of → ∞)
   * Inside the 0.5 m core the pull also tapers linearly to zero and bodies get
   * heavy linear/angular damping, so anything dragged to the centre settles
   * into a slow orbit rather than oscillating through it at huge speed.
   */
  private applySingularity(): void {
    const s = this.singularity
    if (!s) return
    const isHole = s.type === 'blackhole'
    const G = isHole ? SINGULARITY.blackHoleG : SINGULARITY.repulsorG
    const eps2 = SINGULARITY.softening ** 2
    const infl2 = SINGULARITY.influence ** 2
    // Resting bodies only need waking if the field can actually beat gravity there.
    const wakeAccel = Math.max(0.5, Math.abs(this.gravityY) * 0.5)

    let pulse = false
    if (!isHole) {
      s.pulseT += FIXED_DT
      if (s.pulseT >= SINGULARITY.pulseInterval) {
        s.pulseT = 0
        pulse = true
        this.singularityFx.pulse()
      }
    }

    for (const obj of this.alive) {
      const body = obj.body
      if (!body || obj === this.drag?.obj) continue
      const d = _v1.subVectors(s.pos, obj.currPos)
      const r2 = d.lengthSq()
      if (r2 > infl2) {
        obj.inField = false
        if (obj.inCore) this.exitCore(obj)
        continue
      }
      const r = Math.sqrt(r2)
      let a = G / (r2 + eps2)
      if (r < SINGULARITY.core) a *= r / SINGULARITY.core
      if (body.isSleeping()) {
        if (a < wakeAccel && !pulse) {
          obj.inField = false
          continue
        }
        body.wakeUp()
      }
      obj.inField = true
      const inv = r > 1e-4 ? 1 / r : 0
      const dir = d.multiplyScalar(isHole ? inv : -inv)
      let ix = dir.x * a
      let iy = dir.y * a
      let iz = dir.z * a
      if (isHole && r > 1e-4) {
        // Tangential swirl around the vertical axis: bodies spiral in.
        const sw = a * SINGULARITY.swirl
        ix += dir.z * sw
        iz -= dir.x * sw
      }
      const m = obj.mass * FIXED_DT
      body.applyImpulse({ x: ix * m, y: iy * m, z: iz * m }, true)
      if (pulse) {
        const k = Math.pow(1 - r / SINGULARITY.influence, 2) * SINGULARITY.pulseSpeed * obj.mass
        body.applyImpulse({ x: dir.x * k, y: dir.y * k + 0.15 * k, z: dir.z * k }, true)
      }

      if (isHole && r < SINGULARITY.core && !obj.inCore) {
        obj.inCore = true
        body.setLinearDamping(SINGULARITY.coreLinearDamping)
        body.setAngularDamping(SINGULARITY.coreAngularDamping)
      } else if (obj.inCore && (!isHole || r > SINGULARITY.core * 1.25)) {
        this.exitCore(obj)
      }
    }
  }

  private exitCore(obj: PhysObject): void {
    obj.inCore = false
    if (!obj.body) return
    const spec = MATERIAL_SPECS[obj.material]
    obj.body.setLinearDamping(spec.linearDamping)
    obj.body.setAngularDamping(spec.angularDamping)
  }

  // =====================================================================
  // Main loop
  // =====================================================================

  private frame = (now: number): void => {
    if (this.disposed) return
    this.rafId = requestAnimationFrame(this.frame)

    if (this.lastFrameAt < 0) this.lastFrameAt = now
    // Clamp so a backgrounded tab doesn't come back to a spiral of catch-up steps.
    const dt = Math.min((now - this.lastFrameAt) / 1000, 0.1)
    this.lastFrameAt = now
    this.trackFps(now)

    // Frozen: no world.step(); the render loop (and camera) keep running.
    this.accumulator = this.frozen ? 0 : this.accumulator + dt
    let steps = 0
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      const t0 = performance.now()
      this.stepPhysics()
      this.stepTimings[this.stepTimingCursor] = performance.now() - t0
      this.stepTimingCursor = (this.stepTimingCursor + 1) % STEP_TIMING_SAMPLES
      this.accumulator -= FIXED_DT
      steps++
    }
    if (steps === MAX_SUBSTEPS && this.accumulator > FIXED_DT) this.accumulator = FIXED_DT * 0.5

    this.controls.update()
    this.updateFraming(dt)

    // Effects that animate independently of the bodies.
    const time = now / 1000
    let fx = this.impactRings.update(dt)
    fx = this.explosions.update(dt) || fx
    if (this.fireFx.needsDraw) fx = true
    if (this.sand.awake > 0 && !this.frozen) fx = true
    if (this.singularity) {
      this.singularityFx.update(dt, time)
      fx = true
    }
    if (this.opaqueBuckets.nitro.list.length > 0) {
      this.nitroMaterial.update(time, this.detonations.length > 0)
      fx = true
    }
    if (this.markedTarget()) fx = true // the marker bobs
    this.laser.update(now, dt)

    if (this.captureHold && now >= this.captureHold) {
      this.captureHold = 0
      this.needsRender = true
    }
    if (!this.captureHold && (this.needsRender || this.animating || this.hasMotion || this.drag || this.launch || fx)) {
      this.updateVisuals(this.frozen ? 1 : this.accumulator / FIXED_DT, dt, time)
      if (this.shadowDirty) {
        this.renderer.shadowMap.needsUpdate = true
        this.shadowDirty = false
      }
      this.renderer.render(this.scene, this.camera)
      this.needsRender = false
    }
    if (this.statsDirty) {
      this.statsDirty = false
      this.emitStats()
    }
  }

  private stepPhysics(): void {
    // 1. Detonations that are due (staggered chain reactions).
    if (this.detonations.length) {
      const due = this.detonations.filter((d) => d.dueStep <= this.stepCount)
      if (due.length) {
        this.detonations = this.detonations.filter((d) => d.dueStep > this.stepCount)
        for (const d of due) this.explode(d.obj)
      }
    }

    // 2. Singularity field and tremor.
    this.applySingularity()
    this.stepTremor()

    // 3. Drive the grabbed body through the physics engine (kinematic target), never the mesh.
    const drag = this.drag
    if (drag && drag.obj.body) {
      const cur = drag.obj.currPos
      _v1.subVectors(drag.target, cur)
      const maxStep = DRAG_MAX_SPEED * FIXED_DT
      if (_v1.lengthSq() > maxStep * maxStep) _v1.setLength(maxStep)
      _v1.add(cur)
      drag.obj.body.setNextKinematicTranslation({ x: _v1.x, y: _v1.y, z: _v1.z })
    }

    // 3b. The slingshot ball is kinematic until fired: it follows the pull (or
    // returns to the cradle) through the solver, never by moving the mesh.
    const ball = this.puzzle?.ball
    if (ball?.body && this.puzzle && this.puzzle.ballState !== 'flying') {
      const target = this.launch ? this.launch.pouch : this.puzzle.anchor
      _v1.subVectors(target, ball.currPos)
      const maxStep = DRAG_MAX_SPEED * FIXED_DT
      if (_v1.lengthSq() > maxStep * maxStep) _v1.setLength(maxStep)
      if (_v1.lengthSq() > 1e-10) {
        _v1.add(ball.currPos)
        if (ball.body.isSleeping()) ball.body.wakeUp()
        ball.body.setNextKinematicTranslation({ x: _v1.x, y: _v1.y, z: _v1.z })
      }
    }

    // 4. Step.
    this.world.step(this.eventQueue)
    this.simTime += FIXED_DT
    this.stepCount++
    if (this.sleepAfterStep.length) {
      for (const obj of this.sleepAfterStep) obj.body?.sleep()
      this.sleepAfterStep = []
    }
    if (this.resleepAfterStep.length) {
      // A melt step replaced a collider and Rapier woke everything touching it; only
      // the ice and what rests on it stay awake. A body that something else set
      // moving in the meantime (a blast, a drag) is left alone.
      for (const obj of this.resleepAfterStep) {
        const body = obj.body
        if (!body || body.isSleeping() || obj === this.drag?.obj) continue
        const v = body.linvel()
        if (v.x * v.x + v.y * v.y + v.z * v.z < 0.05 * 0.05) body.sleep()
      }
      this.resleepAfterStep = []
    }

    // 4b. Who touches whom: contact start / stop between bodies (the arena and
    // static scenery are ignored). Feeds heat conduction.
    this.eventQueue.drainCollisionEvents(this.onCollisionEvent)

    // 5. Impacts → rumble, rings, fracture / detonation triggers.
    this.eventQueue.drainContactForceEvents((event) => {
      const h1 = event.collider1()
      const h2 = event.collider2()
      const force = event.totalForceMagnitude()
      const impulse = force * FIXED_DT
      const s1 = this.arenaSurfaces.get(h1)
      const s2 = this.arenaSurfaces.get(h2)
      const surface = s1 ?? s2
      if (surface) {
        const obj = this.byCollider.get(s1 ? h2 : h1)
        if (!obj || obj.mass <= 0) return
        if (force / obj.mass >= IMPACT_ACCEL_THRESHOLD && this.simTime - obj.lastImpactAt >= 0.15) {
          obj.lastImpactAt = this.simTime
          haptics.rumble()
          this.spawnImpactRing(obj, surface, force / obj.mass)
        }
        const eArena = materialRestitution(obj.material, this.restitution, obj.element)
        this.audio?.collision(impulse / (1 + eArena), obj.mass, obj.material)
        this.noteImpact(obj, impulse, eArena)
        return
      }
      const a = this.byCollider.get(h1)
      const b = this.byCollider.get(h2)
      if (!a || !b) return
      const dragged = this.drag?.obj
      if (a === dragged || b === dragged) return // squeezing with a held body isn't an impact
      const e = Math.max(
        materialRestitution(a.material, this.restitution, a.element),
        materialRestitution(b.material, this.restitution, b.element),
      )
      this.audio?.collision(impulse / (1 + e), Math.min(a.mass, b.mass), a.mass < b.mass ? a.material : b.material)
      this.noteImpact(a, impulse, e)
      this.noteImpact(b, impulse, e)
    })

    // 6. A bounded number of fractures per step.
    for (let n = 0; n < MAX_FRACTURES_PER_STEP && this.fractureQueue.length; ) {
      const obj = this.fractureQueue.shift()!
      if (!obj.pendingFracture) continue
      obj.pendingFracture = false
      if (obj.body && obj.crumbling && !this.destructible) this.charInPlace(obj)
      if (!obj.body || !this.destructible) continue
      this.fracture(obj)
      n++
    }

    // 7. Sync transforms; sleep, rolling resistance, debris lifecycle, speed clamp.
    // Velocity checks run at 12 Hz; that's plenty for sleep and rolling resistance.
    const checkSleep = this.stepCount % 5 === 0
    const checkDt = FIXED_DT * 5
    const hasGravity = Math.abs(this.gravityY) > 0.01
    const field = this.singularity !== null
    const blackHole = this.singularity?.type === 'blackhole'
    const accretionKeep = Math.exp(-SINGULARITY.accretionDrag * FIXED_DT)
    let anyAwake = false
    let allCalm = true
    const expired: PhysObject[] = []
    for (const obj of this.alive) {
      const body = obj.body
      if (!body) continue
      if (obj.isDebris && this.simTime - obj.bornAt > DEBRIS_MAX_LIFETIME) expired.push(obj)
      if (body.isSleeping()) {
        if (!obj.settled) {
          obj.prevPos.copy(obj.currPos)
          obj.prevQuat.copy(obj.currQuat)
          obj.settled = true
          this.shadowDirty = true
          this.needsRender = true
        }
        if (obj.isDebris && checkSleep) {
          obj.debrisSlow += checkDt
          obj.debrisRest += checkDt
          if (obj.debrisSlow >= DEBRIS_SLOW_SECONDS || obj.debrisRest >= DEBRIS_REST_SECONDS) expired.push(obj)
        }
        continue
      }
      anyAwake = true
      obj.settled = false
      obj.prevPos.copy(obj.currPos)
      obj.prevQuat.copy(obj.currQuat)
      const t = body.translation()
      const r = body.rotation()
      obj.currPos.set(t.x, t.y, t.z)
      obj.currQuat.set(r.x, r.y, r.z, r.w)

      // Safety net: anything that tunnels out of the box is put back inside.
      if (
        Math.abs(t.x) > ARENA.halfX + 2 ||
        Math.abs(t.z) > ARENA.halfZ + 2 ||
        t.y < -2 ||
        t.y > ARENA.height + 2
      ) {
        body.setTranslation({ x: 0, y: ARENA.height * 0.5, z: 0 }, true)
        body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        obj.currPos.set(0, ARENA.height * 0.5, 0)
        obj.prevPos.copy(obj.currPos)
      }

      // Inside a singularity's field: accretion drag (black hole) + escape-velocity clamp.
      if (field && obj.inField && obj !== drag?.obj) {
        const lv = body.linvel()
        let sp = Math.hypot(lv.x, lv.y, lv.z)
        let k = blackHole ? accretionKeep : 1
        if (sp * k > SINGULARITY.maxSpeed) k = SINGULARITY.maxSpeed / sp
        if (k < 1) body.setLinvel({ x: lv.x * k, y: lv.y * k, z: lv.z * k }, true)
        sp *= k
        this.fieldMaxSpeed = Math.max(this.fieldMaxSpeed, sp)
      }

      if (!checkSleep || obj === drag?.obj) continue
      const lv = body.linvel()
      const av = body.angvel()
      let lin2 = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z
      let ang2 = av.x * av.x + av.y * av.y + av.z * av.z

      // Rolling resistance for slow bodies resting on the "down" surface, scaled by
      // the friction slider (ice keeps gliding). Rapier has no rolling friction.
      const spec = MATERIAL_SPECS[obj.material]
      if (hasGravity && spec.rollingResistance > 0 && lin2 < ROLLING_RESISTANCE_MAX_SPEED ** 2) {
        const onDownSurface =
          this.gravityY < 0 ? t.y < obj.radius + 0.06 : t.y > ARENA.height - obj.radius - 0.06
        const k = Math.exp(-spec.rollingResistance * this.friction * checkDt)
        if (onDownSurface && k < 0.9999) {
          body.setLinvel({ x: lv.x * k, y: lv.y, z: lv.z * k }, false)
          body.setAngvel({ x: av.x * k, y: av.y * k, z: av.z * k }, false)
          lin2 *= k * k
          ang2 *= k * k
        }
      }

      // Debris lifecycle: despawn after 2 s below 0.1 m/s, or 4 s of resting.
      if (obj.isDebris) {
        obj.debrisSlow = lin2 < DEBRIS_SLOW_SPEED ** 2 ? obj.debrisSlow + checkDt : 0
        obj.debrisRest = lin2 < DEBRIS_REST_SPEED ** 2 ? obj.debrisRest + checkDt : 0
        if (obj.debrisSlow >= DEBRIS_SLOW_SECONDS || obj.debrisRest >= DEBRIS_REST_SECONDS) expired.push(obj)
      }

      if (lin2 > SLEEP_SPEED_LIMIT ** 2 || ang2 > SLEEP_ANGULAR_LIMIT ** 2) {
        if (allCalm) {
          this.calmBreaker.id = obj.id
          this.calmBreaker.lin = Math.sqrt(lin2)
          this.calmBreaker.ang = Math.sqrt(ang2)
        }
        allCalm = false
      }
    }
    if (allCalm) this.calmBreaker.id = -1
    for (const obj of expired) {
      if (!obj.body) continue
      // An ember burning itself out goes up in a little smoke.
      if (obj.isEmber) this.puffSmoke(obj, 'ember')
      this.despawn(obj, 'fade')
    }

    // 8. Explicit sleep thresholds (sleepSpeedLimit / sleepTimeLimit), applied island-safely.
    // Rapier already sleeps each contact island on its own; forcing individual bodies to
    // sleep inside a moving pile would leave them hovering when their support moves away.
    // So bodies are only forced asleep once *every* awake body has been calm for
    // SLEEP_TIME_LIMIT, which lets a settled scene drop out of the solver quickly.
    if (checkSleep) {
      if (anyAwake && allCalm && hasGravity && !drag && !field && !this.tremor && !this.detonations.length) {
        this.calmTime += checkDt
        if (this.calmTime >= SLEEP_TIME_LIMIT) {
          for (const obj of this.alive) {
            if (obj.body && !obj.body.isSleeping()) obj.body.sleep()
          }
          this.calmTime = 0
        }
      } else {
        this.calmTime = 0
      }
    }

    // 9. Heat, then fire: one tick every HEAT.tickSteps physics steps (simulation time,
    // fixed dt). Both pause while frozen and in Puzzle mode.
    if (!this.frozen && !this.puzzle && ++this.heatStepCounter >= HEAT.tickSteps) {
      this.heatStepCounter = 0
      this.runHeatTick()
      this.runFireTick()
    }

    // 9b. Fire particles run on the same simulation clock (so Freeze pauses them).
    if (!this.frozen) this.stepFireFx()

    // 9c. Sand (and the Pour tool's spout), on the same clock, after the bodies moved.
    if (!this.frozen) this.stepSand()

    // 10. Puzzle: decide the shot (once).
    if (this.puzzle) this.evaluatePuzzle()

    this.hasMotion = anyAwake
    if (anyAwake) {
      this.needsRender = true
      this.shadowDirty = true
    }
  }

  private updateVisuals(alpha: number, dt: number, time: number): void {
    let animating = false
    for (const bucket of this.buckets) {
      const { list, mesh, mat } = bucket
      if (list.length === 0 && mesh.count === 0) continue

      // Advance animations and compact finished despawns out of the bucket.
      let write = 0
      let liveColors = false
      for (let i = 0; i < list.length; i++) {
        const obj = list[i]
        if (obj.dieT !== null) {
          obj.dieT += dt / (obj.fadeOut ? DEBRIS_FADE_SECONDS : SHRINK_OUT_SECONDS)
          if (obj.dieT >= 1) continue
          animating = true
          if (obj.fadeOut) liveColors = true
        } else if (obj.spawnT < 1) {
          obj.spawnT = Math.min(1, obj.spawnT + dt / POP_IN_SECONDS)
          animating = true
        }
        if (obj.heat > 0) {
          obj.heat = Math.max(0, obj.heat - dt / HEAT_SECONDS)
          liveColors = true
          animating = true
        }
        if (obj.armed) liveColors = true
        list[write++] = obj
      }
      if (write !== list.length) {
        list.length = write
        bucket.colorDirty = true // instance indices shifted
        this.shadowDirty = true
      }

      const writeColors = bucket.colorDirty || liveColors
      const writeMats = mat !== null && (writeColors || bucket.matDirty)
      const matArray = mat ? (mat.array as Float32Array) : null
      for (let i = 0; i < list.length; i++) {
        const obj = list[i]
        let s =
          obj.dieT !== null
            ? obj.fadeOut
              ? 1 - obj.dieT * 0.6
              : 1 - obj.dieT * obj.dieT
            : obj.spawnT < 1
              ? 0.25 + 0.75 * easeOutBack(obj.spawnT)
              : 1
        if (obj.armed) s *= 1.06 + 0.06 * Math.sin(time * 60)
        _v1.lerpVectors(obj.prevPos, obj.currPos, alpha)
        _q1.slerpQuaternions(obj.prevQuat, obj.currQuat, alpha)
        _scale.copy(obj.scale).multiplyScalar(s)
        _m1.compose(_v1, _q1, _scale)
        mesh.setMatrixAt(i, _m1)
        if (writeColors) {
          _tmpColor.copy(obj.color)
          if (obj.heat > 0) _tmpColor.lerp(_hot, obj.heat * 0.75)
          if (obj.armed) _tmpColor.lerp(_white, 0.5 + 0.5 * Math.sin(time * 60))
          if (obj.highlighted) _tmpColor.lerp(_white, 0.4)
          if (obj.fadeOut && obj.dieT !== null) _tmpColor.lerp(_void, obj.dieT)
          mesh.setColorAt(i, _tmpColor)
        }
        if (writeMats && matArray) {
          // Wood carries its fire glow and char in the channels metal and ice use for heat.
          const wood = obj.element === 'wood'
          matArray[i * 3] = ELEMENT_INDEX[obj.element]
          matArray[i * 3 + 1] = wood ? obj.fireGlow : obj.glow
          matArray[i * 3 + 2] = wood ? obj.char : obj.wet
        }
      }
      mesh.count = list.length
      mesh.visible = list.length > 0
      mesh.instanceMatrix.needsUpdate = true
      if (writeColors && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true
        bucket.colorDirty = false
      }
      if (writeMats && mat) {
        mat.needsUpdate = true
        bucket.matDirty = false
      }
    }

    // Slingshot bands follow the (interpolated) ball until it is fired.
    const ball = this.puzzle?.ball
    if (ball && this.puzzle?.ballState !== 'flying' && ball.dieT === null) {
      _v1.lerpVectors(ball.prevPos, ball.currPos, alpha)
      this.puzzleFx.updateBands(_v1)
    }
    // The target marker floats above the target until the shot is decided.
    const target = this.markedTarget()
    if (target) _v1.lerpVectors(target.prevPos, target.currPos, alpha)
    this.puzzleFx.setTarget(target ? _v1 : null, time)

    // Drag tether follows the interpolated body.
    if (this.drag) {
      const obj = this.drag.obj
      _v1.lerpVectors(obj.prevPos, obj.currPos, alpha)
      this.tether.visible = true
      this.tether.position.set(_v1.x, 0.02, _v1.z)
      const pos = this.tetherLine.geometry.attributes.position as THREE.BufferAttribute
      pos.setXYZ(0, _v1.x, 0.02, _v1.z)
      pos.setXYZ(1, _v1.x, _v1.y, _v1.z)
      pos.needsUpdate = true
      this.tetherLine.visible = true
      animating = true
    } else if (this.tether.visible) {
      this.tether.visible = false
      this.tetherLine.visible = false
      this.needsRender = true
    }

    // Fire particles: flames follow their bodies' interpolated positions. Written on
    // every render, so photos include them.
    this.fireFx.render(alpha)
    // Sand grains: awake ones interpolated, settled ones written once.
    this.sandFx.render(alpha)

    if (animating) this.shadowDirty = true
    this.animating = animating
  }

  private spawnImpactRing(obj: PhysObject, surface: ArenaSurface, strength: number): void {
    _v2.copy(obj.currPos)
    const inset = 0.03
    if (surface.axis === 'x') _v2.x = surface.coord + surface.normal.x * inset
    else if (surface.axis === 'y') _v2.y = surface.coord + surface.normal.y * inset
    else _v2.z = surface.coord + surface.normal.z * inset
    this.impactRings.spawn(_v2, surface.normal, obj.color, THREE.MathUtils.clamp(strength / 700, 0.7, 1.3))
    this.needsRender = true
  }

  private markActive(): void {
    this.needsRender = true
    this.shadowDirty = true
  }

  private emitStats(): void {
    let debris = 0
    for (const o of this.alive) if (o.isDebris) debris++
    this.opts.onStats?.({ fps: this.fps, bodies: this.alive.length, debris, max: MAX_BODIES })
  }

  // =====================================================================
  // Picking & dragging
  // =====================================================================

  private pick(clientX: number, clientY: number): { obj: PhysObject; point: THREE.Vector3 } | null {
    const R = this.R
    const rect = this.canvas.getBoundingClientRect()
    const origin = this.camera.position
    // Fat-finger assist: centre ray first, then rings of rays around the touch point.
    for (const [radius, count] of PICK_RINGS) {
      let best: { obj: PhysObject; toi: number; dir: THREE.Vector3 } | null = null
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2
        const dir = this.screenRay(clientX + Math.cos(a) * radius, clientY + Math.sin(a) * radius, rect, new THREE.Vector3())
        this.ray.origin = { x: origin.x, y: origin.y, z: origin.z }
        this.ray.dir = { x: dir.x, y: dir.y, z: dir.z }
        const hit = this.world.castRay(
          this.ray,
          200,
          true,
          R.QueryFilterFlags.EXCLUDE_FIXED,
          undefined,
          undefined,
          undefined,
          (c) => this.byCollider.has(c.handle),
        )
        if (!hit) continue
        const obj = this.byCollider.get(hit.collider.handle)
        if (!obj || obj.dieT !== null) continue
        if (!best || hit.timeOfImpact < best.toi) best = { obj, toi: hit.timeOfImpact, dir }
      }
      if (best) {
        const point = origin.clone().addScaledVector(best.dir, best.toi)
        return { obj: best.obj, point }
      }
    }
    return null
  }

  private pointerToPlane(clientX: number, clientY: number, plane: THREE.Plane, out: THREE.Vector3): boolean {
    const rect = this.canvas.getBoundingClientRect()
    _ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    const raycaster = this.raycaster
    raycaster.setFromCamera(_ndc, this.camera)
    return raycaster.ray.intersectPlane(plane, out) !== null
  }

  private startDrag(obj: PhysObject, point: THREE.Vector3, pointerId: number, time: number): void {
    const body = obj.body
    if (!body) return
    const R = this.R
    const t = body.translation()
    const bodyPos = new THREE.Vector3(t.x, t.y, t.z)
    const normal = this.camera.getWorldDirection(new THREE.Vector3()).negate()
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point)

    // Hand the body over to kinematic control: the solver now moves it to our target
    // each step, and it still shoves everything it touches.
    body.setBodyType(R.RigidBodyType.KinematicPositionBased, true)
    if (obj.inCore) this.exitCore(obj)
    obj.currPos.copy(bodyPos)
    obj.prevPos.copy(bodyPos)
    obj.highlighted = true
    obj.settled = false
    obj.bucket.colorDirty = true

    this.drag = {
      obj,
      pointerId,
      plane,
      offset: point.clone().sub(bodyPos),
      target: bodyPos.clone(),
      samples: [{ t: time, p: bodyPos.clone() }],
    }
    haptics.tap()
    this.markActive()
    this.opts.onDragChange?.(true)
  }

  private updateDragTarget(clientX: number, clientY: number, time: number): void {
    const drag = this.drag
    if (!drag) return
    if (!this.pointerToPlane(clientX, clientY, drag.plane, _v2)) return
    _v2.sub(drag.offset)
    this.recordDragSample(drag, time, _v2)
    const r = drag.obj.radius
    drag.target.set(
      THREE.MathUtils.clamp(_v2.x, -ARENA.halfX + r, ARENA.halfX - r),
      THREE.MathUtils.clamp(_v2.y, r, ARENA.height - r),
      THREE.MathUtils.clamp(_v2.z, -ARENA.halfZ + r, ARENA.halfZ - r),
    )
  }

  /**
   * Keeps the finger's recent path. Samples are the *unclamped* drag-plane points,
   * so a swipe that drives the body against the glass still throws it into the glass.
   */
  private recordDragSample(drag: DragState, t: number, p: THREE.Vector3): void {
    const samples = drag.samples
    const last = samples[samples.length - 1]
    if (last && t <= last.t) {
      last.p.copy(p)
      return
    }
    samples.push({ t, p: p.clone() })
    // Keep one anchor sample at or before the window start; drop anything older.
    while (samples.length > 2 && t - samples[1].t >= THROW_SAMPLE_WINDOW_MS) samples.shift()
  }

  /**
   * Finger velocity over the last ~80 ms before release (m/s). The release moment
   * itself is the final sample, so a finger that stopped before lifting throws nothing.
   */
  private releaseVelocity(drag: DragState, releaseTime: number, out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0, 0)
    const samples = drag.samples
    const last = samples[samples.length - 1]
    let anchor = samples[0]
    for (const s of samples) {
      if (s.t <= releaseTime - THROW_SAMPLE_WINDOW_MS) anchor = s
      else break
    }
    const dt = (Math.max(releaseTime, last.t) - anchor.t) / 1000
    if (dt > 0.008) out.subVectors(last.p, anchor.p).divideScalar(dt)
    if (out.length() > THROW_MAX_SPEED) out.setLength(THROW_MAX_SPEED)
    return out
  }

  /** Release the grabbed body back to the solver, optionally throwing it. */
  private endDrag(throwIt: boolean, releaseTime: number = performance.now()): void {
    const drag = this.drag
    if (!drag) return
    this.drag = null
    const obj = drag.obj
    obj.highlighted = false
    obj.bucket.colorDirty = true

    try {
      if (this.canvas.hasPointerCapture(drag.pointerId)) this.canvas.releasePointerCapture(drag.pointerId)
    } catch {
      /* pointer already gone */
    }

    const body = obj.body
    if (body) {
      const velocity = new THREE.Vector3()
      if (throwIt) this.releaseVelocity(drag, releaseTime, velocity)

      body.setBodyType(this.R.RigidBodyType.Dynamic, true)
      body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      // A little tumble in the direction of travel makes throws feel physical.
      const spin = new THREE.Vector3(velocity.z, 0, -velocity.x).multiplyScalar(0.35)
      if (spin.length() > 9) spin.setLength(9)
      body.setAngvel({ x: spin.x, y: spin.y, z: spin.z }, true)
      // Linear throw impulse: J = m · v.
      const m = obj.mass
      body.applyImpulse({ x: velocity.x * m, y: velocity.y * m, z: velocity.z * m }, true)
      if (velocity.length() >= FLING_HAPTIC_SPEED) haptics.fling()
    }

    // Camera interference safeguard: controls come back the moment the finger lifts.
    this.applyModeToControls()
    this.markActive()
    this.opts.onDragChange?.(false)
  }

  // =====================================================================
  // Input
  // =====================================================================

  /** Take ownership of a touch: OrbitControls never sees it. */
  private claimPointer(e: PointerEvent): void {
    // Camera interference safeguard: disable OrbitControls *before* its own
    // pointerdown handler runs, so the orbit never fights the gesture.
    this.controls.enabled = false
    e.stopImmediatePropagation()
    e.preventDefault()
    try {
      this.canvas.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    const othersDown = this.activePointers.size > 0
    this.activePointers.add(e.pointerId)
    if (this.drag || this.slice || this.singularityGesture || this.launch || this.torchPointer !== null || this.pour || othersDown) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // Frozen: every touch belongs to the camera.
    if (this.frozen) return

    // Puzzle mode: the only tool is the slingshot. A touch on the loaded ball pulls
    // it back; anything else (and any drag once the shot is spent) orbits the camera.
    if (this.puzzle) {
      const p = this.puzzle
      if (p.shots > 0 && p.ballState === 'ready' && this.hitsBall(e.clientX, e.clientY)) {
        this.claimPointer(e)
        this.launch = { pointerId: e.pointerId, pouch: p.anchor.clone() }
        p.ballState = 'aiming'
        p.ball?.body?.wakeUp()
        this.updateLaunch(e.clientX, e.clientY)
        haptics.tap()
        this.notifyPuzzle()
      }
      return
    }

    // Singularity gestures take precedence in every mode: drag/tap its core, or place an armed one.
    if (this.singularity && this.hitsSingularity(e.clientX, e.clientY)) {
      this.claimPointer(e)
      this.singularityGesture = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: e.timeStamp,
        moved: false,
        placing: false,
      }
      return
    }
    if (this.armedSingularity) {
      const p = new THREE.Vector3()
      if (this.singularityPoint(e.clientX, e.clientY, p)) {
        this.claimPointer(e)
        this.placeSingularity(this.armedSingularity, p)
        haptics.tap()
        this.singularityGesture = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startTime: e.timeStamp,
          moved: true,
          placing: true,
        }
      }
      return
    }

    if (this.mode === 'slice') {
      this.claimPointer(e)
      this.startSlice(e)
      return
    }
    if (this.mode === 'torch') {
      // A tap on a body: light wood, heat anything else. A tap on nothing does nothing.
      const hit = this.pick(e.clientX, e.clientY)
      if (!hit) return
      this.claimPointer(e)
      this.torchPointer = e.pointerId
      this.applyTorch(hit.obj)
      return
    }
    if (this.mode === 'pour') {
      // Hold to pour at the ground-plane point under the finger (orbit is off meanwhile).
      if (!this.pourPoint(e.clientX, e.clientY, _v3)) return
      this.claimPointer(e)
      this.startPour(e.pointerId, _v3.x, _v3.z)
      return
    }
    if (this.mode !== 'interact') return

    const hit = this.pick(e.clientX, e.clientY)
    if (!hit) return
    this.claimPointer(e)
    this.startDrag(hit.obj, hit.point, e.pointerId, e.timeStamp)
  }

  private onPointerMove = (e: PointerEvent): void => {
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
    const samples = events.length ? events : [e]

    if (this.drag && e.pointerId === this.drag.pointerId) {
      e.stopImmediatePropagation()
      // Coalesced events give the full-rate finger path between frames (better throws).
      for (const ce of samples) this.updateDragTarget(ce.clientX, ce.clientY, ce.timeStamp)
      return
    }
    if (this.slice && e.pointerId === this.slice.pointerId) {
      e.stopImmediatePropagation()
      for (const ce of samples) this.extendSlice(ce.clientX, ce.clientY)
      return
    }
    if (this.launch && e.pointerId === this.launch.pointerId) {
      e.stopImmediatePropagation()
      const last = samples[samples.length - 1]
      this.updateLaunch(last.clientX, last.clientY)
      return
    }
    if (this.pour && e.pointerId === this.pour.pointerId) {
      e.stopImmediatePropagation()
      const last = samples[samples.length - 1]
      if (this.pourPoint(last.clientX, last.clientY, _v3)) {
        this.pour.x = _v3.x
        this.pour.z = _v3.z
      }
      return
    }
    const g = this.singularityGesture
    if (g && e.pointerId === g.pointerId) {
      e.stopImmediatePropagation()
      if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 10) g.moved = true
      if (g.moved && this.singularity) {
        const p = new THREE.Vector3()
        if (this.singularityPoint(e.clientX, e.clientY, p)) {
          this.singularity.pos.copy(p)
          this.singularityFx.setPosition(p)
          this.wakeAll()
          this.needsRender = true
        }
      }
    }
  }

  private onPointerUp = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId)
    if (this.drag && e.pointerId === this.drag.pointerId) {
      e.stopImmediatePropagation()
      // The lift position is the final sample: moves can arrive one frame apart on a
      // slow frame, but pointerup always carries where the finger actually left the glass.
      if (e.type !== 'pointercancel') this.updateDragTarget(e.clientX, e.clientY, e.timeStamp)
      this.endDrag(e.type !== 'pointercancel', e.timeStamp)
      return
    }
    if (this.slice && e.pointerId === this.slice.pointerId) {
      e.stopImmediatePropagation()
      this.endSlice()
      return
    }
    if (this.launch && e.pointerId === this.launch.pointerId) {
      e.stopImmediatePropagation()
      if (e.type !== 'pointercancel') this.updateLaunch(e.clientX, e.clientY)
      this.endLaunch(e.type !== 'pointercancel')
      return
    }
    const g = this.singularityGesture
    if (g && e.pointerId === g.pointerId) {
      e.stopImmediatePropagation()
      this.endSingularityGesture(e.type !== 'pointercancel' && !g.moved && !g.placing && e.timeStamp - g.startTime < 350)
      return
    }
    if (this.torchPointer === e.pointerId) {
      e.stopImmediatePropagation()
      this.endTorch()
      return
    }
    if (this.pour && this.pour.pointerId === e.pointerId) {
      e.stopImmediatePropagation()
      this.endPour()
    }
  }

  private endSingularityGesture(tapped: boolean): void {
    const g = this.singularityGesture
    if (!g) return
    this.singularityGesture = null
    try {
      if (this.canvas.hasPointerCapture(g.pointerId)) this.canvas.releasePointerCapture(g.pointerId)
    } catch {
      /* ignore */
    }
    // Tapping the core dismisses the singularity.
    if (tapped) {
      this.dismissSingularity()
      haptics.tap()
    }
    this.applyModeToControls()
  }

  private onLostCapture = (e: PointerEvent): void => {
    if (this.drag && e.pointerId === this.drag.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endDrag(true, e.timeStamp)
    } else if (this.slice && e.pointerId === this.slice.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endSlice()
    } else if (this.singularityGesture && e.pointerId === this.singularityGesture.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endSingularityGesture(false)
    } else if (this.launch && e.pointerId === this.launch.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endLaunch(true)
    } else if (this.torchPointer === e.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endTorch()
    } else if (this.pour && this.pour.pointerId === e.pointerId) {
      this.activePointers.delete(e.pointerId)
      this.endPour()
    }
  }

  private onGlobalPointerEnd = (e: PointerEvent): void => {
    const owned =
      e.pointerId === this.drag?.pointerId ||
      e.pointerId === this.slice?.pointerId ||
      e.pointerId === this.singularityGesture?.pointerId ||
      e.pointerId === this.launch?.pointerId ||
      e.pointerId === this.torchPointer ||
      e.pointerId === this.pour?.pointerId
    if (!owned) this.activePointers.delete(e.pointerId)
  }

  private onContextMenu = (e: Event): void => {
    e.preventDefault()
  }

  private applyModeToControls(): void {
    // Frozen behaves like Camera mode, plus two-finger pan to inspect the paused scene.
    // Puzzle mode: one finger orbits unless it grabbed the slingshot ball.
    const camera = this.mode === 'camera' || this.frozen || this.puzzle !== null
    // Grab / Slice: one finger is reserved for the tool; two-finger pinch still zooms.
    // Camera: one finger orbits, two-finger pinch zooms.
    this.controls.touches.ONE = camera ? THREE.TOUCH.ROTATE : null
    this.controls.touches.TWO = THREE.TOUCH.DOLLY_PAN
    this.controls.enablePan = this.frozen
    this.controls.mouseButtons.LEFT = camera ? THREE.MOUSE.ROTATE : null
    this.controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE
    // Camera interference safeguard: no orbiting while any tool owns the finger.
    this.controls.enabled =
      !this.drag && !this.slice && !this.singularityGesture && !this.launch && this.torchPointer === null && this.pour === null
  }

  private onControlsChange = (): void => {
    this.needsRender = true
  }

  private onControlsStart = (): void => {
    this.cameraAtDefault = false
  }

  // =====================================================================
  // Housekeeping
  // =====================================================================

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(w, h, false)
    this.laser.resize(w, h, Math.min(window.devicePixelRatio || 1, 2))
    this.camera.aspect = w / h
    this.applyFraming()
    this.needsRender = true
  }

  private updateFraming(dt: number): void {
    const v = this.view
    const t = this.viewTarget
    const settled =
      Math.abs(v.cx - t.cx) < 1e-4 && Math.abs(v.cy - t.cy) < 1e-4 && Math.abs(v.zoom - t.zoom) < 1e-4
    if (settled) {
      if (v.cx !== t.cx || v.cy !== t.cy || v.zoom !== t.zoom) {
        Object.assign(v, t)
        this.applyFraming()
      }
      return
    }
    const k = 1 - Math.exp(-dt * 12)
    v.cx += (t.cx - v.cx) * k
    v.cy += (t.cy - v.cy) * k
    v.zoom += (t.zoom - v.zoom) * k
    this.applyFraming()
  }

  /**
   * Uses a camera view offset so the whole projection (and therefore picking)
   * moves and scales together: the virtual image is zoom × the canvas, with its
   * centre placed at the focus rectangle's centre.
   */
  private applyFraming(): void {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    const { cx, cy, zoom } = this.view
    if (Math.abs(cx - 0.5) < 1e-4 && Math.abs(cy - 0.5) < 1e-4 && Math.abs(zoom - 1) < 1e-4) {
      this.camera.clearViewOffset()
    } else {
      const fullW = w * zoom
      const fullH = h * zoom
      this.camera.setViewOffset(fullW, fullH, fullW / 2 - cx * w, fullH / 2 - cy * h, w, h)
    }
    this.camera.updateProjectionMatrix()
    this.needsRender = true
  }

  private trackFps(now: number): void {
    this.fpsFrames++
    const elapsed = now - this.fpsWindowStart
    if (elapsed < 500) return
    this.fps = Math.round((this.fpsFrames * 1000) / elapsed)
    this.fpsFrames = 0
    this.fpsWindowStart = now
    this.statsDirty = true

    // Adaptive resolution: if we're consistently missing the budget while the
    // scene is busy, shave the render resolution (never below 1×).
    if (this.fps < 45 && document.visibilityState === 'visible') {
      this.slowWindows++
      if (this.slowWindows >= 4 && this.pixelRatio > 1) {
        this.pixelRatio = Math.max(1, this.pixelRatio - 0.25)
        this.renderer.setPixelRatio(this.pixelRatio)
        this.resize()
        this.slowWindows = 0
      }
    } else {
      this.slowWindows = 0
    }
  }

  private onVisibility = (): void => {
    if (document.visibilityState === 'visible') {
      this.lastFrameAt = -1
      this.accumulator = 0
      this.fpsFrames = 0
      this.fpsWindowStart = performance.now()
      this.slowWindows = 0
      this.needsRender = true
    } else {
      this.activePointers.clear()
      if (this.drag) this.endDrag(false)
      if (this.slice) this.endSlice()
      if (this.singularityGesture) this.endSingularityGesture(false)
      if (this.launch) this.endLaunch(false)
      this.endTorch()
    }
  }

  private onContextLost = (e: Event): void => {
    e.preventDefault()
    cancelAnimationFrame(this.rafId)
  }

  private onContextRestored = (): void => {
    this.lastFrameAt = -1
    this.needsRender = true
    this.shadowDirty = true
    this.rafId = requestAnimationFrame(this.frame)
  }
}
