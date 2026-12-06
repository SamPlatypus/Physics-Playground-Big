import * as THREE from 'three'
import type { Theme } from './themes'

/**
 * Puzzle mode foundation: one fixed test range (a 3-block stack on a pedestal
 * and a slingshot launcher). Levels, win/loss and progression come later.
 */
export const PUZZLE = {
  gravity: -9.81,
  restitution: 0.3,
  friction: 0.7,
  maxShots: 1,
  /** Fixed pedestal the stack stands on (centre + half extents, metres). */
  pedestalCenter: new THREE.Vector3(0, 0.4, -1.6),
  pedestalHalf: new THREE.Vector3(0.85, 0.4, 0.85),
  stackCount: 3,
  /** Rest position of the ball in the slingshot cradle. */
  anchor: new THREE.Vector3(0, 1.05, 2.7),
  ballRadius: 0.42,
  ballMass: 4,
  /**
   * The aim plane: fixed in world space through the anchor (it never follows the
   * camera). Tilted so pulling the finger toward the bottom of the screen draws
   * the ball back and down; left/right aims the shot.
   */
  aimNormal: new THREE.Vector3(0, 0.8, 0.6).normalize(),
  maxPull: 1.4,
  minPull: 0.25,
  maxLaunchSpeed: 16,
  forkHalfWidth: 0.6,
  /** Screen radius (CSS px) around the ball that starts a pull. */
  touchRadius: 52,
} as const

export const PEDESTAL_TOP = PUZZLE.pedestalCenter.y + PUZZLE.pedestalHalf.y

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

/** Visuals for the test range: pedestal, launch pad, fork, rubber bands and the dashed aim arc. */
export class PuzzleFx {
  readonly group = new THREE.Group()
  private readonly pedestalMat: THREE.MeshStandardMaterial
  private readonly pedestalEdges: THREE.LineBasicMaterial
  private readonly padMat: THREE.MeshStandardMaterial
  private readonly ringMat: THREE.MeshBasicMaterial
  private readonly bandMat: THREE.LineBasicMaterial
  private readonly arcMat: THREE.MeshBasicMaterial
  private readonly bands: THREE.LineSegments
  /** The aim arc's dashes: short thin rods (a 1 px GL line is too faint on a phone). */
  private readonly arc: THREE.InstancedMesh
  private readonly forkTips: [THREE.Vector3, THREE.Vector3]
  private readonly disposables: { dispose(): void }[] = []
  readonly trajectory: THREE.Vector3[] = Array.from({ length: MAX_PREVIEW_POINTS }, () => new THREE.Vector3())
  private _trajectoryCount = 0

  constructor(scene: THREE.Scene) {
    this.group.visible = false
    scene.add(this.group)
    const { pedestalCenter: pc, pedestalHalf: ph, anchor, forkHalfWidth } = PUZZLE

    // Pedestal
    const pedGeo = new THREE.BoxGeometry(ph.x * 2, ph.y * 2, ph.z * 2)
    this.pedestalMat = new THREE.MeshStandardMaterial({ color: '#5a5d62', roughness: 0.85, metalness: 0.05 })
    const pedestal = new THREE.Mesh(pedGeo, this.pedestalMat)
    pedestal.position.copy(pc)
    pedestal.castShadow = true
    pedestal.receiveShadow = true
    const pedEdgesGeo = new THREE.EdgesGeometry(pedGeo)
    this.pedestalEdges = new THREE.LineBasicMaterial({ color: '#f5b800', transparent: true, opacity: 0.7 })
    const edges = new THREE.LineSegments(pedEdgesGeo, this.pedestalEdges)
    edges.position.copy(pc)
    this.group.add(pedestal, edges)

    // Launch pad + glowing ring
    const padGeo = new THREE.CylinderGeometry(0.8, 0.9, 0.1, 40)
    this.padMat = new THREE.MeshStandardMaterial({ color: '#3a3d42', roughness: 0.6, metalness: 0.3 })
    const pad = new THREE.Mesh(padGeo, this.padMat)
    pad.position.set(anchor.x, 0.05, anchor.z)
    pad.receiveShadow = true
    const ringGeo = new THREE.RingGeometry(0.62, 0.7, 48)
    ringGeo.rotateX(-Math.PI / 2)
    this.ringMat = new THREE.MeshBasicMaterial({ color: '#ffc21a', transparent: true, opacity: 0.85, fog: false })
    const ring = new THREE.Mesh(ringGeo, this.ringMat)
    ring.position.set(anchor.x, 0.105, anchor.z)
    this.group.add(pad, ring)

    // Fork posts (a simple Y) either side of the cradle
    const postGeo = new THREE.CylinderGeometry(0.045, 0.06, 1, 12)
    postGeo.translate(0, 0.5, 0)
    this.forkTips = [
      new THREE.Vector3(anchor.x - forkHalfWidth, anchor.y + 0.12, anchor.z),
      new THREE.Vector3(anchor.x + forkHalfWidth, anchor.y + 0.12, anchor.z),
    ]
    for (const tip of this.forkTips) {
      const post = new THREE.Mesh(postGeo, this.padMat)
      post.position.set(tip.x, 0.1, tip.z)
      post.scale.y = tip.y - 0.1
      post.castShadow = true
      this.group.add(post)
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

    this.disposables.push(
      pedGeo,
      this.pedestalMat,
      pedEdgesGeo,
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
    )
    this.updateBands(anchor)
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
    for (const d of this.disposables) d.dispose()
    this.group.removeFromParent()
  }
}
