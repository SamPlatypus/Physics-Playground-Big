import { Check, Lock, Play, X } from 'lucide-react'
import { PUZZLE_LEVELS } from '../engine/levels'
import type { LevelState } from '../puzzleProgress'
import { TapButton, isTrailingClick } from './TapButton'

interface Props {
  current: number
  states: LevelState[]
  bottom: string
  onSelect: (index: number) => void
  onClose: () => void
}

const STATE_LABEL: Record<LevelState, string> = { locked: 'Locked', unlocked: 'Play', cleared: 'Cleared' }

/**
 * Level select: a compact sheet above the deck with one card per level. Locked
 * levels are shown but can't be opened; clearing a level unlocks the next.
 */
export function LevelSheet({ current, states, bottom, onSelect, onClose }: Props) {
  return (
    <div
      className="absolute inset-0 z-30 bg-black/45"
      // Close on the backdrop's own click (closing on pointerdown would let the
      // trailing click land on whatever button sits underneath), but not on the
      // click that trails the tap which opened the sheet.
      onClick={(e) => {
        if (e.target === e.currentTarget && !isTrailingClick(e.timeStamp)) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Choose a level"
        data-testid="level-sheet"
        className="hud-panel absolute left-1/2 w-[min(520px,calc(100vw-24px))] -translate-x-1/2 rounded-2xl p-3"
        style={{ bottom }}
      >
        <div className="mb-2 flex h-8 items-center justify-between gap-2">
          <h2 className="font-display text-xs font-bold tracking-[0.18em] text-ink uppercase">Levels</h2>
          <TapButton
            onTap={onClose}
            aria-label="Close levels"
            className="relative grid size-8 place-items-center rounded-lg border border-white/10 bg-panel-2/80 text-ink before:absolute before:-inset-1.5 before:content-[''] active:scale-90"
          >
            <X className="size-4" strokeWidth={2} />
          </TapButton>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {PUZZLE_LEVELS.map((level, i) => {
            const state = states[i] ?? 'locked'
            const locked = state === 'locked'
            const Icon = locked ? Lock : state === 'cleared' ? Check : Play
            return (
              <TapButton
                key={level.id}
                onTap={() => {
                  if (!locked) onSelect(i)
                }}
                disabled={locked}
                aria-disabled={locked}
                aria-current={i === current ? 'true' : undefined}
                aria-label={`L${i + 1} ${level.name} · ${STATE_LABEL[state].toLowerCase()}`}
                data-testid={`level-card-${i}`}
                data-state={state}
                className={`flex min-h-[104px] flex-col items-start gap-1 rounded-xl border p-2 text-left transition-colors active:scale-95 disabled:active:scale-100 ${
                  locked
                    ? 'border-white/5 bg-panel-2/40 text-ink-dim'
                    : i === current
                      ? 'border-neon/70 bg-neon/10 text-ink'
                      : 'border-white/10 bg-panel-2/80 text-ink'
                }`}
              >
                <span className="flex w-full items-center justify-between">
                  <span className={`font-mono text-sm font-bold ${locked ? 'text-ink-dim' : 'text-neon'}`}>L{i + 1}</span>
                  <span
                    className={`grid size-5 place-items-center rounded-full ${
                      state === 'cleared' ? 'bg-lime/20 text-lime' : locked ? 'bg-white/5' : 'bg-neon/15 text-neon'
                    }`}
                  >
                    <Icon className="size-3" strokeWidth={2.6} />
                  </span>
                </span>
                <span className="font-display text-[11px] font-bold tracking-[0.08em] uppercase">{level.name}</span>
                <span className="line-clamp-3 text-[10px] leading-[1.3] text-ink-dim">
                  {locked ? `Clear L${i} to unlock` : level.brief}
                </span>
              </TapButton>
            )
          })}
        </div>
      </section>
    </div>
  )
}
