import { ArrowRight, CircleX, LayoutGrid, RotateCcw, Trophy } from 'lucide-react'
import type { ReactNode } from 'react'
import type { PuzzleResult } from '../engine/PhysicsEngine'
import { TapButton } from './TapButton'

interface Props {
  result: PuzzleResult
  level: number
  levelName: string
  hasNext: boolean
  onRetry: () => void
  onNext: () => void
  onLevels: () => void
}

function CardButton({
  label,
  onTap,
  primary,
  children,
}: {
  label: string
  onTap: () => void
  primary?: boolean
  children: ReactNode
}) {
  return (
    <TapButton
      onTap={onTap}
      aria-label={label}
      className={`flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border px-2 text-[11px] font-bold tracking-[0.1em] uppercase active:scale-95 ${
        primary ? 'border-neon/60 bg-neon/15 text-neon' : 'border-white/10 bg-panel-2/90 text-ink'
      }`}
    >
      {children}
    </TapButton>
  )
}

/**
 * The shot's outcome: a compact card in the middle of the screen. Only the card
 * takes touches, so the camera can still be orbited around it.
 */
export function ResultCard({ result, level, levelName, hasNext, onRetry, onNext, onLevels }: Props) {
  const won = result === 'won'
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4">
      <section
        role="dialog"
        aria-modal="false"
        aria-labelledby="result-title"
        data-testid="result-card"
        data-result={result}
        className="hud-panel animate-card-pop pointer-events-auto w-[min(300px,100%)] rounded-2xl p-3.5 text-center"
      >
        <div className="flex items-center justify-center gap-2">
          {won ? (
            <Trophy className="size-5 text-lime" strokeWidth={2.2} />
          ) : (
            <CircleX className="size-5 text-danger" strokeWidth={2.2} />
          )}
          <h2
            id="result-title"
            className={`font-display text-lg font-bold tracking-[0.16em] uppercase ${won ? 'text-lime' : 'text-danger'}`}
          >
            {won ? 'Victory' : 'Defeat'}
          </h2>
        </div>
        <p className="mt-0.5 mb-3 text-xs text-ink-dim">
          L{level + 1} {levelName} · {won ? 'target down' : 'the target held'}
        </p>
        <div className="flex gap-2">
          <CardButton label="Retry level" onTap={onRetry} primary={!won}>
            <RotateCcw className="size-3.5 shrink-0" strokeWidth={2.4} /> Retry
          </CardButton>
          {won && hasNext && (
            <CardButton label="Next level" onTap={onNext} primary>
              Next <ArrowRight className="size-3.5 shrink-0" strokeWidth={2.4} />
            </CardButton>
          )}
          <CardButton label="Choose level" onTap={onLevels}>
            <LayoutGrid className="size-3.5 shrink-0" strokeWidth={2.4} /> Levels
          </CardButton>
        </div>
      </section>
    </div>
  )
}
