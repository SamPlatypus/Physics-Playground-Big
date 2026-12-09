import * as THREE from 'three'
import { ASLEEP, AWAKE, FREE, type SandSim } from './sand'

/** Drawn grain size relative to the collision radius (an icosahedron's flats sit inside its corners). */
const GRAIN_SCALE = 1.12

/**
 * Sand grains: one InstancedMesh over the whole particle pool (a single draw call).
 * Slot i of the pool is instance i; free slots are drawn at zero scale, and the
 * instance count follows the pool's high-water mark. Each slot has a fixed random
 * tumble and a fixed shade, so only translations change: awake grains are written on
 * every render (interpolated between the last two physics steps), sleeping grains
 * once when they settle. The colour comes from the theme through the material, so a
 * theme switch is a uniform change, never a new shader.
 */
export class SandFx {
  readonly mesh: THREE.InstancedMesh
  private readonly material: THREE.MeshStandardMaterial
  private readonly sim: SandSim
  /** What each instance currently shows: FREE (zero scale), AWAKE (moving), ASLEEP (written at rest). */
  private readonly shown: Uint8Array
  /** Per slot: a random rotation times the drawn radius (3×3, column-major). */
  private readonly basis: Float32Array
  private hidden = false
  private lastDrawn = 0

  constructor(scene: THREE.Scene, sim: SandSim, color: string) {
    this.sim = sim
    const cap = sim.cap
    const geometry = new THREE.IcosahedronGeometry(1, 0)
    this.material = new THREE.MeshStandardMaterial({ color, roughness: 0.92, metalness: 0, flatShading: true })
    this.mesh = new THREE.InstancedMesh(geometry, this.material, cap)
    this.mesh.name = 'sandGrains'
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // Zero matrices: nothing is drawn until a slot is used.
    ;(this.mesh.instanceMatrix.array as Float32Array).fill(0)
    const colors = new Float32Array(cap * 3)
    for (let i = 0; i < cap; i++) {
      const s = sim.shade[i]
      // A little brightness and warmth variation per grain.
      const v = 0.74 + 0.3 * s
      const warm = 0.04 * (((i * 0.7548776662) % 1) - 0.5)
      colors[i * 3] = v * (1 + warm)
      colors[i * 3 + 1] = v
      colors[i * 3 + 2] = v * (1 - warm)
    }
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3)
    this.mesh.castShadow = false
    this.mesh.receiveShadow = true
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.raycast = () => undefined
    this.shown = new Uint8Array(cap)
    this.basis = new Float32Array(cap * 9)
    const q = new THREE.Quaternion()
    const m = new THREE.Matrix4()
    const e = new THREE.Euler()
    const k = sim.radius * GRAIN_SCALE
    for (let i = 0; i < cap; i++) {
      // Deterministic per slot (a fixed tumble; the same grain always looks the same).
      const a = (i * 0.6180339887) % 1
      const b = (i * 0.7548776662) % 1
      const c = (i * 0.5698402910) % 1
      q.setFromEuler(e.set(a * Math.PI * 2, b * Math.PI * 2, c * Math.PI * 2))
      m.makeRotationFromQuaternion(q)
      const me = m.elements
      const o = i * 9
      // Slightly squashed grains read as sand rather than marbles.
      this.basis[o] = me[0] * k
      this.basis[o + 1] = me[1] * k
      this.basis[o + 2] = me[2] * k
      this.basis[o + 3] = me[4] * k * 0.86
      this.basis[o + 4] = me[5] * k * 0.86
      this.basis[o + 5] = me[6] * k * 0.86
      this.basis[o + 6] = me[8] * k
      this.basis[o + 7] = me[9] * k
      this.basis[o + 8] = me[10] * k
    }
    scene.add(this.mesh)
  }

  setColor(color: string): void {
    this.material.color.set(color)
  }

  /** Photo comparisons and benchmarks. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden
    this.mesh.visible = !hidden && this.mesh.count > 0
  }
  get isHidden(): boolean {
    return this.hidden
  }
  /** Instances submitted in the last render. */
  get drawn(): number {
    return this.lastDrawn
  }

  /**
   * Sync the instance buffer with the pool. `alpha` interpolates awake grains between
   * the last two physics steps. Returns true when anything was written.
   */
  render(alpha: number): boolean {
    const sim = this.sim
    const hi = sim.highWater
    const n = Math.max(hi, this.mesh.count)
    if (n === 0) return false
    const { state, px, py, pz, sx, sy, sz } = sim
    const shown = this.shown
    const basis = this.basis
    const arr = this.mesh.instanceMatrix.array as Float32Array
    let lo = n
    let top = -1
    for (let i = 0; i < n; i++) {
      const s = state[i]
      const was = shown[i]
      if (s === FREE) {
        if (was === FREE) continue
        const o = i * 16
        for (let k = 0; k < 16; k++) arr[o + k] = 0
        shown[i] = FREE
      } else {
        if (s === ASLEEP && was === ASLEEP) continue
        const o = i * 16
        if (was === FREE) {
          const b = i * 9
          arr[o] = basis[b]
          arr[o + 1] = basis[b + 1]
          arr[o + 2] = basis[b + 2]
          arr[o + 3] = 0
          arr[o + 4] = basis[b + 3]
          arr[o + 5] = basis[b + 4]
          arr[o + 6] = basis[b + 5]
          arr[o + 7] = 0
          arr[o + 8] = basis[b + 6]
          arr[o + 9] = basis[b + 7]
          arr[o + 10] = basis[b + 8]
          arr[o + 11] = 0
          arr[o + 15] = 1
        }
        if (s === AWAKE) {
          arr[o + 12] = sx[i] + (px[i] - sx[i]) * alpha
          arr[o + 13] = sy[i] + (py[i] - sy[i]) * alpha
          arr[o + 14] = sz[i] + (pz[i] - sz[i]) * alpha
        } else {
          arr[o + 12] = px[i]
          arr[o + 13] = py[i]
          arr[o + 14] = pz[i]
        }
        shown[i] = s
      }
      if (i < lo) lo = i
      top = i
    }
    const count = hi
    const changed = top >= 0 || count !== this.mesh.count
    if (top >= 0) {
      const attr = this.mesh.instanceMatrix
      attr.clearUpdateRanges()
      attr.addUpdateRange(lo * 16, (top - lo + 1) * 16)
      attr.needsUpdate = true
    }
    this.mesh.count = count
    this.mesh.visible = !this.hidden && count > 0
    this.lastDrawn = this.mesh.visible ? count : 0
    return changed
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.mesh.removeFromParent()
  }
}
