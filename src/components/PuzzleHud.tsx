import { LogOut, RotateCcw, Target, Volume2, VolumeX } from 'lucide-react'
import { HudIconButton } from './Hud'

interface Props {
  shots: number
  maxShots: number
  muted: boolean
  onMute: () => void
  onReset: () => void
  onExit: () => void
}

/**
 * Puzzle HUD: the same single row as the sandbox HUD (never wraps at 360 px or
 * in landscape) with the shot counter on the left and Mute / Reset / Exit.
 */
export function PuzzleHud({ shots, maxShots, muted, onMute, onReset, onExit }: Props) {
  const MuteIcon = muted ? VolumeX : Volume2
  return (
    <header
      className="pointer-events-none absolute inset-x-0 top-0 z-20 px-3"
      style={{ paddingTop: 'max(env(safe-area-inset-top), 10px)' }}
    >
      <div className="hud-panel pointer-events-auto relative flex h-12 flex-nowrap items-center gap-2 overflow-hidden rounded-2xl pr-2 pl-2.5 whitespace-nowrap">
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden font-mono text-xs font-semibold tabular-nums"
          aria-label={`${shots} of ${maxShots} shots left`}
          data-testid="shot-counter"
        >
          <Target className="size-4 shrink-0 text-neon" strokeWidth={1.9} />
          <span className="font-display text-[10px] font-bold tracking-[0.18em] text-ink-dim uppercase">Shots</span>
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
