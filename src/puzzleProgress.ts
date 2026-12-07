import { PUZZLE_LEVELS } from './engine/levels'

/**
 * Puzzle progression, kept in its own localStorage key (never in the scene save
 * slots): which levels are cleared and which one was played last. Level 1 is
 * always unlocked; clearing a level unlocks the next.
 */
export const PROGRESS_KEY = 'pp.puzzle.progress'

export interface PuzzleProgress {
  /** Ids of cleared levels. */
  cleared: string[]
  /** Index of the level played last (where Puzzle mode starts). */
  last: number
}

export type LevelState = 'locked' | 'unlocked' | 'cleared'

const EMPTY: PuzzleProgress = { cleared: [], last: 0 }
const knownIds = new Set(PUZZLE_LEVELS.map((l) => l.id))

export function loadProgress(): PuzzleProgress {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    if (!raw) return EMPTY
    const data = JSON.parse(raw) as Partial<PuzzleProgress>
    const cleared = Array.isArray(data.cleared) ? data.cleared.filter((id) => typeof id === 'string' && knownIds.has(id)) : []
    const last = typeof data.last === 'number' && Number.isInteger(data.last) ? data.last : 0
    const progress = { cleared: [...new Set(cleared)], last: 0 }
    progress.last = isUnlocked(progress, last) ? last : 0
    return progress
  } catch {
    return EMPTY
  }
}

export function saveProgress(p: PuzzleProgress): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(p))
  } catch {
    /* storage full or blocked: progress just won't persist */
  }
}

export function isCleared(p: PuzzleProgress, index: number): boolean {
  const level = PUZZLE_LEVELS[index]
  return !!level && p.cleared.includes(level.id)
}

export function isUnlocked(p: PuzzleProgress, index: number): boolean {
  if (index < 0 || index >= PUZZLE_LEVELS.length) return false
  return index === 0 || isCleared(p, index - 1)
}

export function levelState(p: PuzzleProgress, index: number): LevelState {
  if (isCleared(p, index)) return 'cleared'
  return isUnlocked(p, index) ? 'unlocked' : 'locked'
}

export function markCleared(p: PuzzleProgress, index: number): PuzzleProgress {
  const level = PUZZLE_LEVELS[index]
  if (!level || p.cleared.includes(level.id)) return p
  return { ...p, cleared: [...p.cleared, level.id] }
}
