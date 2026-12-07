import * as THREE from 'three'
import type { Theme } from './themes'

import type { PuzzleLevel } from './levels'

/**
 * Puzzle mode: shared constants, the slingshot aim mapping and the range visuals
 * (pedestal, walls, launcher, rubber bands, aim arc, target marker). The levels
 * themselves are data (levels.ts).
 */
export const PUZZLE = {
  gravity: -9.81,
  restitution: 0.3,
  friction: 0.7,
  maxShots: 1,
  ballRadius: 0.42,
  ballMass: 4,
  /** Standard blocks are light next to the 4 kg ball; this keeps them from feeling like foam. */
  blockDensity: 2,
  /**
   * The aim plane: fixed in world space through the cradle (it never follows the
   * camera). Tilted so pulling the finger toward the bottom of the screen draws
   * the ball back and down; left/right aims the shot.
   */
  aimNormal: new THREE.Vector3(0, 0.8, 0.6).normalize(),
  maxPull: 1.4,
  minPull: 0.25,
  /** Launch speed at full pull (m/s); it scales with the pull. */
  maxLaunchSpeed: 11,
  /** Launch elevation rises with the pull: a short pull is a flat shot, a full pull a high lob. */
  minPitch: THREE.MathUtils.degToRad(25),
  maxPitch: THREE.MathUtils.degToRad(70),
  /** Widest sideways aim either side of straight ahead. */
  maxYaw: THREE.MathUtils.degToRad(40),
  forkHalfWidth: 0.6,
  /** Screen radius (CSS px) around the ball that starts a pull. */
  touchRadius: 52,
  /** Loss check: from `settleFrom` s after launch once everything has settled; forced at `settleMax` s. */
  settleFrom: 6,
  settleMax: 10,
  /** A body counts as settled below these speeds (or asleep). */
  settleSpeed: 0.15,
  settleSpin: 0.6,
} as const

/** In-plane unit vector for "pull toward the bottom of the screen" (back toward the camera and down). */
export const AIM_BACK = new THREE.Vector3(0, -PUZZLE.aimNormal.z, PUZZLE.aimNormal.y).normalize()

export interface LaunchAim {
  /** 0 → 1 share of the full pull. */
  power: number
  /** Elevation above the horizon (radians). */
  pitch: number
  /** Heading: 0 = straight at the range (−z), positive = toward +x. */
  yaw: number
  speed: number
}

/** Pitch / speed / heading for a pull fraction and heading. */
export function aimFor(power: number, yaw: number): LaunchAim {
  const t = THREE.MathUtils.clamp(power, 0, 1)
  return {
    power: t,
    pitch: THREE.MathUtils.lerp(PUZZLE.minPitch, PUZZLE.maxPitch, t),
    yaw: THREE.MathUtils.clamp(yaw, -PUZZLE.maxYaw, PUZZLE.maxYaw),
    speed: t * PUZZLE.maxLaunchSpeed,
  }
}

/**
 * The slingshot mapping. `pull` is the pouch's offset from the cradle on the aim
 * plane. Its length sets the power, and the pitch rises with it, so pulling further
 * down lobs the ball higher as well as harder. Sideways pull aims the other way.
 * Returns null when the pull is too short to fire.
 */
export function aimFromPull(pull: THREE.Vector3): LaunchAim | null {
  const len = pull.length()
  if (len < PUZZLE.minPull) return null
  const side = pull.x
  const back = Math.max(pull.dot(AIM_BACK), 1e-3)
  return aimFor(Math.min(len, PUZZLE.maxPull) / PUZZLE.maxPull, Math.atan2(-side, back))
}

/** The pouch offset that produces an aim (the inverse of aimFromPull, for scripted shots). */
export function pullForAim(power: number, yaw: number, out: THREE.Vector3): THREE.Vector3 {
  const r = THREE.MathUtils.clamp(power, 0, 1) * PUZZLE.maxPull
  const y = THREE.MathUtils.clamp(yaw, -PUZZLE.maxYaw, PUZZLE.maxYaw)
  return out.copy(AIM_BACK).multiplyScalar(Math.cos(y) * r).add(_side.set(-Math.sin(y) * r, 0, 0))
}

export function aimVelocity(aim: LaunchAim, out: THREE.Vector3): THREE.Vector3 {
  const h = Math.cos(aim.pitch) * aim.speed
  return out.set(Math.sin(aim.yaw) * h, Math.sin(aim.pitch) * aim.speed, -Math.cos(aim.yaw) * h)
}

const _side = new THREE.Vector3()

const MAX_PREVIEW_POINTS = 48
const MAX_DASHES = MAX_PREVIEW_POINTS / 2
const DASH_RADIUS = 0.028 // m
const _up = new THREE.Vector3(0, 1, 0)
const _dir = new THREE.Vector3()
const _mid = new THREE.Vector3()
const _scale = new THREE.Vector3()
const _quat = new THREE.Quaternion()
const _m = new THREE.Matrix4()

/** Ballistic preview: positions every `dt` seconds until the ball would leave the arena. */
export function predictTrajectory(
  from: THREE.Vector3,
  velocity: THREE.Vector3,
  gravity: number,
  bounds: { halfX: number; halfZ: number; height: number },
  out: THREE.Vector3[],
  maxPoints = MAX_PREVIEW_POINTS,
  dt = 0.035,
): number {
  let n = 0
  for (let i = 0; i < maxPoints; i++) {
    const t = i * dt
    const p = out[i]
    p.set(from.x + velocity.x * t, from.y + velocity.y * t + 0.5 * gravity * t * t, from.z + velocity.z * t)
    n++
    if (p.y < 0 || p.y > bounds.height || Math.abs(p.x) > bounds.halfX || Math.abs(p.z) > bounds.halfZ) break
  }
  return n
}

/** Fixed red of the target block (the same in every theme). */
export const TARGET_COLOR = '#e3342f'

/** Visuals for the range: pedestal and walls, launch pad, fork, rubber bands, aim arc and target marker. */
export class PuzzleFx {
  readonly group = new THREE.Group()
  private readonly pedestalMat: THREE.MeshStandardMaterial
  private readonly wallMat: THREE.MeshStandardMaterial
  private readonly pedestalEdges: THREE.LineBasicMaterial
  private readonly padMat: THREE.MeshStandardMaterial
  private readonly ringMat: THREE.MeshBasicMaterial
  private readonly bandMat: THREE.LineBasicMaterial
  private readonly arcMat: THREE.MeshBasicMaterial
  private readonly markerMat: THREE.MeshBasicMaterial
  private readonly bands: THREE.LineSegments
  /** The aim arc's dashes: short thin rods (a 1 px GL line is too faint on a phone). */
  private readonly arc: THREE.InstancedMesh
  /** Pad, ring and fork posts: moved to each level's cradle. */
  private readonly launcher = new THREE.Group()
  private readonly posts: THREE.Mesh[] = []
  /** Pedestal + walls of the current level (rebuilt by setLevel). */
  private readonly scenery = new THREE.Group()
  private sceneryDisposables: { dispose(): void }[] = []
  /** Bobbing chevron above the target block. */
  readonly marker: THREE.Group
  private readonly forkTips: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly disposables: { dispose(): void }[] = []
  readonly trajectory: THREE.Vector3[] = Array.from({ length: MAX_PREVIEW_POINTS }, () => new THREE.Vector3())
  private _trajectoryCount = 0

  constructor(scene: THREE.Scene) {
    this.group.visible = false
    scene.add(this.group)
    this.group.add(this.scenery, this.launcher)

    this.pedestalMat = new THREE.MeshStandardMaterial({ color: '#5a5d62', roughness: 0.85, metalness: 0.05 })
    this.wallMat = new THREE.MeshStandardMaterial({ color: '#6a6d72', roughness: 0.7, metalness: 0.1 })
    this.pedestalEdges = new THREE.LineBasicMaterial({ color: '#f5b800', transparent: true, opacity: 0.7 })

    // Launch pad + glowing ring
    const padGeo = new THREE.CylinderGeometry(0.8, 0.9, 0.1, 40)
    this.padMat = new THREE.MeshStandardMaterial({ color: '#3a3d42', roughness: 0.6, metalness: 0.3 })
    const pad = new THREE.Mesh(padGeo, this.padMat)
    pad.position.set(0, 0.05, 0)
    pad.receiveShadow = true
    const ringGeo = new THREE.RingGeometry(0.62, 0.7, 48)
    ringGeo.rotateX(-Math.PI / 2)
    this.ringMat = new THREE.MeshBasicMaterial({ color: '#ffc21a', transparent: true, opacity: 0.85, fog: false })
    const ring = new THREE.Mesh(ringGeo, this.ringMat)
    ring.position.set(0, 0.105, 0)
    this.launcher.add(pad, ring)

    // Fork posts (a simple Y) either side of the cradle
    const postGeo = new THREE.CylinderGeometry(0.045, 0.06, 1, 12)
    postGeo.translate(0, 0.5, 0)
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, this.padMat)
      post.position.set(side * PUZZLE.forkHalfWidth, 0.1, 0)
      post.castShadow = true
      this.posts.push(post)
      this.launcher.add(post)
    }

    // Rubber bands: fork tip → ball, both sides
    const bandGeo = new THREE.BufferGeometry()
    bandGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3))
    this.bandMat = new THREE.LineBasicMaterial({ color: '#ff5a8a' })
    this.bands = new THREE.LineSegments(bandGeo, this.bandMat)
    this.bands.frustumCulled = false
    this.group.add(this.bands)

    // Dashed trajectory arc: one dash per pair of preview points, drawn on top.
    const arcGeo = new THREE.CylinderGeometry(DASH_RADIUS, DASH_RADIUS, 1, 6, 1)
    this.arcMat = new THREE.MeshBasicMaterial({
      color: '#ffc21a',
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      fog: false,
    })
    this.arc = new THREE.InstancedMesh(arcGeo, this.arcMat, MAX_DASHES)
    this.arc.frustumCulled = false
    this.arc.renderOrder = 8
    this.arc.count = 0
    this.arc.visible = false
    this.group.add(this.arc)

    // Target marker: a downward chevron, drawn on top so walls never hide it.
    const chevronGeo = new THREE.ConeGeometry(0.17, 0.3, 4)
    chevronGeo.rotateX(Math.PI)
    chevronGeo.rotateY(Math.PI / 4)
    this.markerMat = new THREE.MeshBasicMaterial({
      color: TARGET_COLOR,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      fog: false,
    })
    const chevron = new THREE.Mesh(chevronGeo, this.markerMat)
    chevron.renderOrder = 9
    this.marker = new THREE.Group()
    this.marker.add(chevron)
    this.marker.visible = false
    this.group.add(this.marker)

    this.disposables.push(
      this.pedestalMat,
      this.wallMat,
      this.pedestalEdges,
      padGeo,
      this.padMat,
      ringGeo,
      this.ringMat,
      postGeo,
      bandGeo,
      this.bandMat,
      arcGeo,
      this.arcMat,
      chevronGeo,
      this.markerMat,
    )
  }

  /** Build the level's pedestal and walls and move the launcher to its cradle. */
  setLevel(level: PuzzleLevel): void {
    for (const d of this.sceneryDisposables) d.dispose()
    this.sceneryDisposables = []
    this.scenery.clear()
    const boxes = [
      { box: level.pedestal, mat: this.pedestalMat },
      ...level.walls.map((box) => ({ box, mat: this.wallMat })),
    ]
    for (const { box, mat } of boxes) {
      const [hx, hy, hz] = box.half
      const geo = new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(...box.center)
      mesh.castShadow = true
      mesh.receiveShadow = true
      const edgesGeo = new THREE.EdgesGeometry(geo)
      const edges = new THREE.LineSegments(edgesGeo, this.pedestalEdges)
      edges.position.copy(mesh.position)
      this.scenery.add(mesh, edges)
      this.sceneryDisposables.push(geo, edgesGeo)
    }
    const [x, y, z] = level.ball
    this.launcher.position.set(x, 0, z)
    for (const post of this.posts) post.scale.y = y + 0.12 - 0.1
    this.forkTips[0].set(x - PUZZLE.forkHalfWidth, y + 0.12, z)
    this.forkTips[1].set(x + PUZZLE.forkHalfWidth, y + 0.12, z)
    this.updateBands(_mid.set(x, y, z))
  }

  /** Scenery meshes (for visibility checks). */
  get sceneryMeshes(): THREE.Object3D[] {
    return this.scenery.children.filter((c) => (c as THREE.Mesh).isMesh)
  }

  /** Float the marker above the target (null hides it). */
  setTarget(pos: THREE.Vector3 | null, time: number): void {
    if (!pos) {
      this.marker.visible = false
      return
    }
    this.marker.visible = true
    this.marker.position.set(pos.x, pos.y + 0.62 + Math.sin(time * 3.2) * 0.06, pos.z)
  }

  get trajectoryCount(): number {
    return this.arc.visible ? this._trajectoryCount : 0
  }

  setVisible(on: boolean): void {
    this.group.visible = on
    if (!on) this.setTrajectory(0)
  }

  applyTheme(t: Theme): void {
    this.pedestalMat.color.set(t.floor).offsetHSL(0, 0, 0.1)
    this.wallMat.color.set(t.floor).offsetHSL(0, 0, 0.18)
    this.pedestalEdges.color.set(t.edges)
    this.padMat.color.set(t.outerGround).offsetHSL(0, 0, 0.12)
    this.ringMat.color.set(t.accent)
    this.arcMat.color.set(t.accent)
  }

  /** Stretch both bands from the fork tips to the ball's centre. */
  updateBands(ball: THREE.Vector3): void {
    const pos = this.bands.geometry.attributes.position as THREE.BufferAttribute
    const [a, b] = this.forkTips
    pos.setXYZ(0, a.x, a.y, a.z)
    pos.setXYZ(1, ball.x, ball.y, ball.z)
    pos.setXYZ(2, b.x, b.y, b.z)
    pos.setXYZ(3, ball.x, ball.y, ball.z)
    pos.needsUpdate = true
  }

  /**
   * Show the first `count` points of `trajectory` as a dashed arc (0 hides it):
   * a dash from point 2k to 2k+1, a gap from 2k+1 to 2k+2.
   */
  setTrajectory(count: number): void {
    this._trajectoryCount = count
    if (count < 2) {
      this.arc.visible = false
      return
    }
    let dashes = 0
    for (let i = 0; i + 1 < count && dashes < MAX_DASHES; i += 2) {
      const a = this.trajectory[i]
      const b = this.trajectory[i + 1]
      _dir.subVectors(b, a)
      const len = _dir.length()
      if (len < 1e-4) continue
      _mid.addVectors(a, b).multiplyScalar(0.5)
      _quat.setFromUnitVectors(_up, _dir.divideScalar(len))
      _scale.set(1, len, 1)
      _m.compose(_mid, _quat, _scale)
      this.arc.setMatrixAt(dashes++, _m)
    }
    this.arc.count = dashes
    this.arc.instanceMatrix.needsUpdate = true
    this.arc.visible = dashes > 0
  }

  dispose(): void {
    for (const d of this.sceneryDisposables) d.dispose()
    for (const d of this.disposables) d.dispose()
    this.group.removeFromParent()
  }
}
