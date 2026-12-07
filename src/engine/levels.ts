/**
 * Puzzle levels as plain data. Each level is a fixed pedestal (plus optional
 * fixed walls), the dynamic blocks standing on it (one of them the red target,
 * optionally a Nitro block) and where the slingshot ball starts.
 *
 * Coordinates are world metres: x right, y up, z toward the default camera.
 * The slingshot sits near the front of the arena (+z), the pedestals toward the back.
 */

export type Vec3 = readonly [number, number, number]

export interface LevelBox {
  center: Vec3
  half: Vec3
}

export interface LevelBlock {
  kind: 'block' | 'target' | 'nitro'
  /** Centre of the block at rest. */
  pos: Vec3
  /** Half extents (ignored for Nitro, which is always the standard Nitro cube). */
  half?: Vec3
  /** kg / m³ (blocks default to 1). */
  density?: number
}

export interface PuzzleLevel {
  id: string
  name: string
  /** One-line goal shown in the level select sheet. */
  brief: string
  pedestal: LevelBox
  /** Fixed scenery on the pedestal (L2's front wall). */
  walls: readonly LevelBox[]
  blocks: readonly LevelBlock[]
  /** Slingshot cradle: where the ball waits and the aim plane passes through. */
  ball: Vec3
}

/** Standard block: a 0.6 m cube. */
export const BLOCK_HALF = 0.3
const B = BLOCK_HALF
const CUBE: Vec3 = [B, B, B]
/** Every pedestal is 1.5 m tall: a fallen target can't come to rest above the win line. */
export const PEDESTAL_HEIGHT = 1.5
const TOP = PEDESTAL_HEIGHT
const GAP = 0.002 // tiny clearance between stacked blocks
// Far enough from the front glass that a full pull (back and down) never hits it.
const BALL_START: Vec3 = [0, 1.4, 2.1]

/** Resting centre height of the n-th block (0 = on the pedestal) of `half`-high blocks. */
const tier = (n: number, half = B) => TOP + half + n * (half * 2 + GAP)

export const PUZZLE_LEVELS: readonly PuzzleLevel[] = [
  {
    id: 'topple',
    name: 'Topple',
    brief: 'Knock the red block off the top of the tower.',
    // About 1.2× the block width, so a toppled top block clears the edge.
    pedestal: { center: [0, TOP / 2, -1.0], half: [B * 1.2, TOP / 2, B * 1.2] },
    walls: [],
    blocks: [
      { kind: 'block', pos: [0, tier(0), -1.0], half: CUBE },
      { kind: 'block', pos: [0, tier(1), -1.0], half: CUBE },
      { kind: 'block', pos: [0, tier(2), -1.0], half: CUBE },
      { kind: 'target', pos: [0, tier(3), -1.0], half: CUBE },
    ],
    ball: BALL_START,
  },
  {
    id: 'shielded',
    name: 'Shielded',
    brief: 'Lob the ball over the wall and shove the target off.',
    pedestal: { center: [0, TOP / 2, -1.5], half: [1.0, TOP / 2, 1.3] },
    // Front wall along the pedestal's front edge, a little shorter than the target.
    walls: [{ center: [0, TOP + 0.25, -0.32], half: [1.0, 0.25, 0.12] }],
    // Target near the back edge, with room in front of it for the ball to land.
    blocks: [{ kind: 'target', pos: [0, tier(0), -2.8 + B + 0.05], half: CUBE }],
    ball: BALL_START,
  },
  {
    id: 'chain',
    name: 'Chain',
    brief: 'A heavy stack guards the target. Set off the Nitro.',
    pedestal: { center: [0, TOP / 2, -1.4], half: [1.3, TOP / 2, 1.0] },
    walls: [],
    blocks: [
      // Target near the back edge (its nearest edge).
      { kind: 'target', pos: [0, tier(0), -2.4 + B + 0.05], half: CUBE },
      // A low, heavy stack of slabs right against its front face (low, so the target stays in view).
      { kind: 'block', pos: [0, tier(0, 0.075), -1.49], half: [0.5, 0.075, 0.24], density: 7 },
      { kind: 'block', pos: [0, tier(1, 0.075), -1.49], half: [0.5, 0.075, 0.24], density: 7 },
      { kind: 'block', pos: [0, tier(2, 0.075), -1.49], half: [0.5, 0.075, 0.24], density: 7 },
      // Nitro on the target's front side (away from the back edge), off to the right:
      // its blast throws the target backward, over that edge.
      { kind: 'nitro', pos: [0.85, TOP + 0.475, -1.45] },
    ],
    ball: BALL_START,
  },
]

export const levelPedestalTop = (level: PuzzleLevel): number => level.pedestal.center[1] + level.pedestal.half[1]
