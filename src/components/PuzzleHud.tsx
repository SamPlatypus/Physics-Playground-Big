import { ChevronDown, LogOut, RotateCcw, Target, Volume2, VolumeX } from 'lucide-react'
import { HudIconButton } from './Hud'
import { TapButton } from './TapButton'

interface Props {
  /** 0-based level index and its name. */
  level: number
  levelName: string
  shots: number
  maxShots: number
  muted: boolean
  levelsOpen: boolean
  onLevels: () => void
  onMute: () => void
  onReset: () => void
  onExit: () => void
}

/**
 * Puzzle HUD: the same single row as the sandbox HUD (never wraps at 360 px or
 * in landscape). Left: the level label (tap for the level select sheet) and the
 * shot counter. Right: Mute / Reset / Exit.
 */
export function PuzzleHud({
  level,
  levelName,
  shots,
  maxShots,
  muted,
  levelsOpen,
  onLevels,
  onMute,
  onReset,
  onExit,
}: Props) {
  const MuteIcon = muted ? VolumeX : Volume2
  return (
    <header
      className="pointer-events-none absolute inset-x-0 top-0 z-20 px-3"
      style={{ paddingTop: 'max(env(safe-area-inset-top), 10px)' }}
    >
      <div className="hud-panel pointer-events-auto relative flex h-12 flex-nowrap items-center gap-2 overflow-hidden rounded-2xl pr-2 pl-2 whitespace-nowrap">
        <TapButton
          onTap={onLevels}
          aria-label={`Levels · L${level + 1} ${levelName}`}
          aria-haspopup="dialog"
          aria-expanded={levelsOpen}
          data-testid="level-label"
          className="relative flex h-8 min-w-0 shrink items-center gap-1.5 rounded-lg border border-white/10 bg-panel-2/80 pr-1.5 pl-1 text-ink transition-colors before:absolute before:-inset-1.5 before:content-[''] active:scale-95 aria-expanded:border-neon/60"
        >
          <span className="grid h-6 shrink-0 place-items-center rounded-md bg-neon/15 px-1.5 font-mono text-[11px] font-bold text-neon">
            L{level + 1}
          </span>
          <span className="min-w-0 truncate font-display text-[11px] font-bold tracking-[0.08em] uppercase">{levelName}</span>
          <ChevronDown className="size-3.5 shrink-0 text-ink-dim" strokeWidth={2.4} />
        </TapButton>

        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden font-mono text-xs font-semibold tabular-nums"
          aria-label={`${shots} of ${maxShots} shots left`}
          data-testid="shot-counter"
        >
          <Target className="size-4 shrink-0 text-neon" strokeWidth={1.9} />
          <span className="hidden font-display text-[10px] font-bold tracking-[0.18em] text-ink-dim uppercase min-[420px]:inline">
            Shots
          </span>
          <span className={shots > 0 ? 'text-ink' : 'text-danger'}>
            {shots}
            <span className="text-ink-dim">/{maxShots}</span>
          </span>
          <span className="flex items-center gap-1" aria-hidden>
            {Array.from({ length: maxShots }, (_, i) => (
              <span
                key={i}
                className={`size-2 rounded-full ${i < shots ? 'bg-neon shadow-[0_0_8px_var(--color-neon)]' : 'border border-ink-dim/50'}`}
              />
            ))}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <HudIconButton label="Mute sound" pressed={muted} onTap={onMute}>
            <MuteIcon className="size-4" strokeWidth={2} />
          </HudIconButton>
          <HudIconButton label="Reset puzzle" onTap={onReset}>
            <RotateCcw className="size-4" strokeWidth={2} />
          </HudIconButton>
          <HudIconButton label="Exit puzzle" tone="danger" onTap={onExit}>
            <LogOut className="size-4" strokeWidth={2} />
          </HudIconButton>
        </div>
      </div>
    </header>
  )
}
