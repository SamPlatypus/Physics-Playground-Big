import * as THREE from 'three'

/**
 * Fire particles: flames on burning bodies, sparks off glowing embers and smoke
 * puffs when fire ends. One pool of 200, allocated once, drawn as one
 * InstancedMesh (one draw call) of camera-facing quads.
 *
 * - Driven by simulation time: `step()` runs once per physics step (not while
 *   frozen), so Freeze pauses every particle where it is.
 * - Fixed warm colours, the same in every theme. Flames and sparks are mostly
 *   additive glow with a little coverage, so they still read on light themes;
 *   smoke is normally blended. All three share one premultiplied blend mode,
 *   which is what lets them share the draw call.
 * - At the cap, smoke goes first, then sparks; flames are never dropped (at most
 *   24 × 6 = 144 live flames, so a flame always finds a slot).
 */

export const FIRE_FX = {
  /** Hard cap on live particles. */
  cap: 200,
  /** Flames kept on each burning body. */
  flamesPerBody: 6,
  /** Sparks per second from each ember while its T > 0.4. */
  sparkRate: 2.5,
  /** Puffs when an ember expires. */
  emberSmoke: 4,
  /** Puffs when a burning body crumbles with no room for fragments (zero-fragment crumble). */
  crumbleSmoke: 8,
} as const

const CAP = FIRE_FX.cap
const FREE = 0
const FLAME = 1
const SPARK = 2
const SMOKE = 3
type Kind = typeof FLAME | typeof SPARK | typeof SMOKE
const NAMES = ['free', 'flame', 'spark', 'smoke'] as const

/** sRGB components, written straight to the (sRGB) canvas so the colours match their hex. */
const rgb = (hex: number): [number, number, number] => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
const FLAME_HOT = rgb(0xfff0b8)
const FLAME_MID = rgb(0xff8a1e)
const FLAME_END = rgb(0xc41d0c)
const SPARK_HOT = rgb(0xffe08a)
const SPARK_END = rgb(0xff6a10)
const SMOKE_NEW = rgb(0x6e625a)
const SMOKE_OLD = rgb(0x958b83)
/** How much a particle covers what is behind it: 0 = pure additive glow, 1 = normal blending. */
const COVER = [0, 0.35, 0.4, 1]

/** Anything flames can follow or sparks can fly from (a physics body). */
export interface FireAnchor {
  readonly prevPos: THREE.Vector3
  readonly currPos: THREE.Vector3
  readonly radius: number
}

type KindCounts = { flame: number; spark: number; smoke: number }

export interface FireFxStats {
  cap: number
  /** Live particles now. */
  count: number
  flames: number
  /** Flames finishing their last rise after their body stopped burning. */
  flameTails: number
  sparks: number
  smoke: number
  /** Highest live count since the last reset. */
  peak: number
  spawned: KindCounts
  /** Requests refused at the cap. */
  dropped: KindCounts
  /** Live particles replaced at the cap by a higher-priority kind ('tail': a flame tail, only ever for a live flame). */
  evicted: { spark: number; smoke: number; tail: number }
  /** Instances in the last draw. */
  drawn: number
  visible: boolean
  /** Simulation seconds the particles have been stepped (it stands still while frozen). */
  clock: number
  /** Sum of every live particle's age (s): unchanged while frozen. */
  ageSum: number
}

const VERTEX = /* glsl */ `
  attribute vec3 aPos;
  attribute vec4 aColor;
  attribute vec3 aParams; // size, vertical stretch, cover
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vCover;
  varying float vTaper;
  void main() {
    vUv = uv;
    vColor = aColor;
    vCover = aParams.z;
    vTaper = aParams.y > 1.01 ? 0.6 : 0.0;
    vec4 mv = viewMatrix * vec4(aPos, 1.0);
    mv.xy += position.xy * vec2(aParams.x, aParams.x * aParams.y);
    gl_Position = projectionMatrix * mv;
  }
`

const FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vCover;
  varying float vTaper;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    // Flames taper to a tip; sparks and smoke are round.
    float w = max(0.2, 1.0 - vTaper * (p.y * 0.5 + 0.5));
    float d = (p.x / w) * (p.x / w) + p.y * p.y;
    if (d >= 1.0) discard;
    float a = vColor.a * pow(1.0 - d, 1.5);
    // Premultiplied: rgb adds, alpha (the cover) hides what is behind.
    gl_FragColor = vec4(vColor.rgb * a, a * vCover);
  }
`

export class FireParticles {
  readonly mesh: THREE.InstancedMesh
  private readonly kind = new Uint8Array(CAP)
  private readonly anchor: (FireAnchor | null)[] = new Array<FireAnchor | null>(CAP).fill(null)
  // Flames on a body: offset from it. Everything else (and flame tails): world position.
  private readonly x = new Float32Array(CAP)
  private readonly y = new Float32Array(CAP)
  private readonly z = new Float32Array(CAP)
  private readonly vx = new Float32Array(CAP)
  private readonly vy = new Float32Array(CAP)
  private readonly vz = new Float32Array(CAP)
  /** Seconds of simulation time; negative = not shown yet (a staggered start). */
  private readonly age = new Float32Array(CAP)
  private readonly life = new Float32Array(CAP)
  private readonly size = new Float32Array(CAP)
  private readonly freeList = new Int16Array(CAP)
  private freeTop = CAP
  private readonly aPos: THREE.InstancedBufferAttribute
  private readonly aColor: THREE.InstancedBufferAttribute
  private readonly aParams: THREE.InstancedBufferAttribute
  /** Burning bodies this step → their flame count. */
  private readonly live = new Map<FireAnchor, number>()
  /** Rising direction: against gravity (+1 = world up). */
  private up = 1
  private dirty = false
  private hidden = false
  private clock = 0
  private peak = 0
  private drawn = 0
  private spawned: KindCounts = { flame: 0, spark: 0, smoke: 0 }
  private dropped: KindCounts = { flame: 0, spark: 0, smoke: 0 }
  private evicted = { spark: 0, smoke: 0, tail: 0 }

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.PlaneGeometry(1, 1)
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3).setUsage(THREE.DynamicDrawUsage)
    this.aColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4).setUsage(THREE.DynamicDrawUsage)
    this.aParams = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3).setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('aPos', this.aPos)
    geometry.setAttribute('aColor', this.aColor)
    geometry.setAttribute('aParams', this.aParams)
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: false,
    })
    this.mesh = new THREE.InstancedMesh(geometry, material, CAP)
    this.mesh.name = 'fireParticles'
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 4
    this.mesh.matrixAutoUpdate = false
    this.mesh.raycast = () => undefined
    scene.add(this.mesh)
    for (let i = 0; i < CAP; i++) this.freeList[i] = CAP - 1 - i
  }

  /** Live particles. */
  get count(): number {
    return CAP - this.freeTop
  }

  /** True when the canvas needs a redraw to show the particles' latest state. */
  get needsDraw(): boolean {
    return this.dirty
  }

  get stats(): FireFxStats {
    let flames = 0
    let tails = 0
    let sparks = 0
    let smoke = 0
    let ageSum = 0
    for (let i = 0; i < CAP; i++) {
      const k = this.kind[i]
      if (k !== FREE) ageSum += this.age[i]
      if (k === FLAME) {
        if (this.anchor[i]) flames++
        else tails++
      } else if (k === SPARK) sparks++
      else if (k === SMOKE) smoke++
    }
    return {
      cap: CAP,
      count: this.count,
      flames,
      flameTails: tails,
      sparks,
      smoke,
      peak: this.peak,
      spawned: { ...this.spawned },
      dropped: { ...this.dropped },
      evicted: { ...this.evicted },
      drawn: this.drawn,
      visible: this.mesh.visible,
      clock: this.clock,
      ageSum,
    }
  }

  resetStats(): void {
    this.peak = this.count
    this.spawned = { flame: 0, spark: 0, smoke: 0 }
    this.dropped = { flame: 0, spark: 0, smoke: 0 }
    this.evicted = { spark: 0, smoke: 0, tail: 0 }
  }

  /** Remove every particle (Clear All, Puzzle entry, scene load). */
  clear(): void {
    this.kind.fill(FREE)
    this.anchor.fill(null)
    for (let i = 0; i < CAP; i++) this.freeList[i] = CAP - 1 - i
    this.freeTop = CAP
    this.live.clear()
    this.dirty = true
  }

  get isHidden(): boolean {
    return this.hidden
  }

  /** Tests / photo comparisons: hide the particles without touching them. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden
    this.dirty = true
  }

  /**
   * One physics step (FIXED_DT of simulation time). `burning` are the bodies on fire
   * (each keeps 6 flames), `embers` the embers still above T 0.4 (they throw sparks),
   * `up` the direction flames and smoke rise (+1 world up, −1 under flipped gravity).
   */
  step(dt: number, burning: readonly FireAnchor[], embers: readonly FireAnchor[], up: number): void {
    const before = this.count
    this.clock += dt
    this.up = up < 0 ? -1 : 1
    const u = this.up
    const keep = Math.exp(-0.9 * dt)
    for (let i = 0; i < CAP; i++) {
      const k = this.kind[i]
      if (k === FREE) continue
      this.age[i] += dt
      if (this.age[i] < this.life[i]) {
        if (k === SPARK) {
          // Thrown up, slowed by the air, then falling back.
          this.vx[i] *= keep
          this.vz[i] *= keep
          this.vy[i] = this.vy[i] * keep - 2.6 * u * dt
          this.x[i] += this.vx[i] * dt
          this.y[i] += this.vy[i] * dt
          this.z[i] += this.vz[i] * dt
        } else if (k === SMOKE) {
          this.vx[i] *= keep
          this.vz[i] *= keep
          this.x[i] += this.vx[i] * dt
          this.y[i] += this.vy[i] * dt
          this.z[i] += this.vz[i] * dt
        }
        continue
      }
      // Finished. A flame on a burning body starts a new rise; anything else is freed.
      const a = this.anchor[i]
      if (k === FLAME && a) this.newFlame(i, a, 0)
      else this.free(i)
    }
    this.syncFlames(burning)
    for (const e of embers) if (Math.random() < dt * FIRE_FX.sparkRate) this.spawnSpark(e)
    if (before > 0 || this.count > 0) this.dirty = true
  }

  /** A short burst of smoke at `pos`. Returns how many puffs were made (smoke is dropped first at the cap). */
  smoke(pos: THREE.Vector3, n: number): number {
    let made = 0
    for (let k = 0; k < n; k++) {
      const i = this.alloc(SMOKE)
      if (i < 0) continue
      this.x[i] = pos.x + (Math.random() - 0.5) * 0.35
      this.y[i] = pos.y + Math.random() * 0.2 * this.up
      this.z[i] = pos.z + (Math.random() - 0.5) * 0.35
      this.vx[i] = (Math.random() - 0.5) * 0.3
      this.vy[i] = (0.35 + Math.random() * 0.3) * this.up
      this.vz[i] = (Math.random() - 0.5) * 0.3
      this.age[i] = -k * 0.04
      this.life[i] = 1.3 + Math.random() * 0.7
      this.size[i] = 0.28 + Math.random() * 0.16
      made++
    }
    this.dirty = true
    return made
  }

  /** Tests: spawn `n` sparks at `pos` (to fill the pool). Returns how many were made. */
  sparks(pos: THREE.Vector3, n: number): number {
    const at: FireAnchor = { prevPos: pos, currPos: pos, radius: 0.3 }
    let made = 0
    for (let k = 0; k < n; k++) if (this.spawnSpark(at)) made++
    return made
  }

  /** Write the live particles into the instance buffers (call before rendering; `alpha` interpolates bodies). */
  render(alpha: number): void {
    const P = this.aPos.array as Float32Array
    const C = this.aColor.array as Float32Array
    const Q = this.aParams.array as Float32Array
    const u = this.up
    let n = 0
    for (let i = 0; i < CAP; i++) {
      const k = this.kind[i]
      if (k === FREE) continue
      const age = this.age[i]
      if (age < 0) continue
      const t = Math.min(1, age / this.life[i])
      let px = this.x[i]
      let py = this.y[i]
      let pz = this.z[i]
      let size: number
      let stretch = 1
      let a: number
      let c0: readonly number[]
      let c1: readonly number[]
      let m: number
      if (k === FLAME) {
        const b = this.anchor[i]
        if (b) {
          px += b.prevPos.x + (b.currPos.x - b.prevPos.x) * alpha
          py += b.prevPos.y + (b.currPos.y - b.prevPos.y) * alpha
          pz += b.prevPos.z + (b.currPos.z - b.prevPos.z) * alpha
        }
        px += this.vx[i] * age
        py += this.vy[i] * age * u
        pz += this.vz[i] * age
        const grow = Math.min(1, t / 0.15)
        a = grow * Math.pow(1 - t, 1.1) * 0.95
        size = this.size[i] * (1 - 0.55 * t) * (0.6 + 0.4 * grow)
        stretch = 1.5
        if (t < 0.4) {
          c0 = FLAME_HOT
          c1 = FLAME_MID
          m = t / 0.4
        } else {
          c0 = FLAME_MID
          c1 = FLAME_END
          m = (t - 0.4) / 0.6
        }
      } else if (k === SPARK) {
        a = Math.pow(1 - t, 0.8)
        size = this.size[i] * (1 - 0.4 * t)
        c0 = SPARK_HOT
        c1 = SPARK_END
        m = t
      } else {
        a = 0.5 * Math.min(1, t / 0.12) * Math.pow(1 - t, 1.3)
        size = this.size[i] * (1 + 1.6 * t)
        c0 = SMOKE_NEW
        c1 = SMOKE_OLD
        m = t
      }
      P[n * 3] = px
      P[n * 3 + 1] = py
      P[n * 3 + 2] = pz
      C[n * 4] = c0[0] + (c1[0] - c0[0]) * m
      C[n * 4 + 1] = c0[1] + (c1[1] - c0[1]) * m
      C[n * 4 + 2] = c0[2] + (c1[2] - c0[2]) * m
      C[n * 4 + 3] = a
      Q[n * 3] = size
      Q[n * 3 + 1] = stretch
      Q[n * 3 + 2] = COVER[k]
      n++
    }
    this.mesh.count = n
    this.mesh.visible = n > 0 && !this.hidden
    if (n > 0) {
      this.aPos.needsUpdate = true
      this.aColor.needsUpdate = true
      this.aParams.needsUpdate = true
    }
    this.drawn = this.mesh.visible ? n : 0
    this.dirty = false
  }

  // -------------------------------------------------------------------------

  /** Flames follow burning bodies: detach those whose body stopped burning, top the rest up to 6. */
  private syncFlames(burning: readonly FireAnchor[]): void {
    const live = this.live
    live.clear()
    for (const b of burning) live.set(b, 0)
    for (let i = 0; i < CAP; i++) {
      if (this.kind[i] !== FLAME) continue
      const a = this.anchor[i]
      if (!a) continue
      const n = live.get(a)
      if (n === undefined) this.detach(i, a)
      else live.set(a, n + 1)
    }
    if (burning.length === 0) return
    for (const b of burning) {
      for (let n = live.get(b) ?? 0; n < FIRE_FX.flamesPerBody; n++) {
        const i = this.alloc(FLAME)
        if (i < 0) break
        this.anchor[i] = b
        // A fresh fire grows in over a third of a second instead of popping in at once.
        this.newFlame(i, b, Math.random() * 0.3)
      }
    }
    live.clear()
  }

  /** Start one rise of a flame somewhere on its body's upper half. */
  private newFlame(i: number, b: FireAnchor, delay: number): void {
    const r = Math.min(1.2, Math.max(0.3, b.radius))
    const ang = Math.random() * Math.PI * 2
    const d = r * Math.sqrt(Math.random()) * 0.5
    this.x[i] = Math.cos(ang) * d
    this.z[i] = Math.sin(ang) * d
    this.y[i] = r * (0.25 + Math.random() * 0.45) * this.up
    this.vx[i] = (Math.random() - 0.5) * 0.2
    this.vy[i] = r * (0.8 + Math.random() * 0.6)
    this.vz[i] = (Math.random() - 0.5) * 0.2
    this.age[i] = -delay
    this.life[i] = 0.45 + Math.random() * 0.3
    this.size[i] = r * (0.8 + Math.random() * 0.4)
  }

  /** The body stopped burning: the flame finishes its rise where it is, briefly, then goes. */
  private detach(i: number, a: FireAnchor): void {
    if (this.age[i] < 0) {
      this.free(i)
      return
    }
    this.x[i] += a.currPos.x
    this.y[i] += a.currPos.y
    this.z[i] += a.currPos.z
    this.anchor[i] = null
    this.life[i] = Math.min(this.life[i], this.age[i] + 0.3)
  }

  private spawnSpark(e: FireAnchor, speed = 1): boolean {
    const i = this.alloc(SPARK)
    if (i < 0) return false
    const r = Math.min(0.6, Math.max(0.1, e.radius)) * 0.6
    this.x[i] = e.currPos.x + (Math.random() - 0.5) * r
    this.y[i] = e.currPos.y + (Math.random() - 0.5) * r
    this.z[i] = e.currPos.z + (Math.random() - 0.5) * r
    this.vx[i] = (Math.random() - 0.5) * 1.2 * speed
    this.vy[i] = (1.2 + Math.random() * 1.3) * this.up * speed
    this.vz[i] = (Math.random() - 0.5) * 1.2 * speed
    this.age[i] = 0
    this.life[i] = 0.5 + Math.random() * 0.4
    this.size[i] = 0.09 + Math.random() * 0.05
    this.dirty = true
    return true
  }

  /**
   * A slot for a new particle. At the cap: smoke is simply dropped; a spark replaces
   * the oldest smoke puff or is dropped; a flame replaces the oldest smoke, else the
   * oldest spark, else the oldest flame tail — never a live flame.
   */
  private alloc(kind: Kind): number {
    const name = NAMES[kind] as keyof KindCounts
    let i = -1
    if (this.freeTop > 0) i = this.freeList[--this.freeTop]
    else if (kind !== SMOKE) {
      i = this.oldest(SMOKE, false)
      if (i >= 0) this.evicted.smoke++
      else if (kind === FLAME) {
        i = this.oldest(SPARK, false)
        if (i >= 0) this.evicted.spark++
        else {
          i = this.oldest(FLAME, true)
          if (i >= 0) this.evicted.tail++
        }
      }
    }
    if (i < 0) {
      this.dropped[name]++
      return -1
    }
    this.kind[i] = kind
    this.anchor[i] = null
    this.spawned[name]++
    if (this.count > this.peak) this.peak = this.count
    return i
  }

  /** The particle of `kind` furthest through its life (flames: only tails, when `tailsOnly`). */
  private oldest(kind: number, tailsOnly: boolean): number {
    let best = -1
    let bestT = -Infinity
    for (let i = 0; i < CAP; i++) {
      if (this.kind[i] !== kind || (tailsOnly && this.anchor[i])) continue
      const t = this.age[i] / this.life[i]
      if (t > bestT) {
        bestT = t
        best = i
      }
    }
    return best
  }

  private free(i: number): void {
    this.kind[i] = FREE
    this.anchor[i] = null
    this.freeList[this.freeTop++] = i
  }
}
