import {
  Bomb,
  Box,
  Boxes,
  Circle,
  Cylinder,
  Flame,
  Globe,
  Hand,
  Hourglass,
  Orbit,
  Rotate3d,
  Slice,
  Target,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { InteractionMode, ShapeKind } from '../engine/constants'
import { ELEMENTS, ELEMENT_LOOKS, type ElementId } from '../engine/elements'
import type { ThemeId } from '../engine/themes'
import { ELEMENT_SHORT, elementSwatch } from './MaterialSheet'
import { TapButton } from './TapButton'

export type DrawerTab = 'forces' | 'environment' | 'tools'

interface Props {
  /** Active touch tool. 'torch' (armed from the Tools drawer) leaves the three deck tools unchecked. */
  mode: InteractionMode
  onMode: (mode: InteractionMode) => void
  onSpawn: (kind: ShapeKind) => void
  nextColor: string
  /** Material the spawn buttons make, and the picker sheet. */
  element: ElementId
  theme: ThemeId
  materialsOpen: boolean
  onMaterials: () => void
  drawer: DrawerTab | null
  onDrawer: (tab: DrawerTab) => void
  puzzle: boolean
  onTogglePuzzle: () => void
  /** Short instruction shown in place of the tools while in Puzzle mode. */
  puzzleHint: string
}

/**
 * Compact two-state Sandbox / Puzzle switch (48 × 60 px, the whole button toggles),
 * pinned to the bottom-left of the deck in both modes so it never moves.
 */
function GameSwitch({ puzzle, onToggle }: { puzzle: boolean; onToggle: () => void }) {
  const half = 'flex min-h-0 flex-1 flex-col items-center justify-center gap-0.5 text-[8.5px] font-bold tracking-[0.02em] uppercase transition-colors'
  const on = 'bg-neon/18 text-neon'
  const off = 'text-ink-dim'
  return (
    <TapButton
      role="switch"
      aria-checked={puzzle}
      aria-label="Puzzle mode"
      onTap={onToggle}
      className="flex h-[60px] w-12 shrink-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-panel-2/80 active:scale-95 [@media(max-height:500px)]:h-12"
    >
      <span className={`${half} ${puzzle ? off : on}`}>
        <Boxes className="size-3.5" strokeWidth={2} />
        Sandbox
      </span>
      <span className={`${half} ${puzzle ? on : off}`}>
        <Target className="size-3.5" strokeWidth={2} />
        Puzzle
      </span>
    </TapButton>
  )
}

const DRAWERS: { id: DrawerTab; label: string; aria: string; Icon: LucideIcon }[] = [
  { id: 'forces', label: 'Forces', aria: 'Forces drawer', Icon: Orbit },
  { id: 'environment', label: 'World', aria: 'Environment drawer', Icon: Globe },
  { id: 'tools', label: 'Tools', aria: 'Tools drawer', Icon: Wrench },
]

const MODES: { id: InteractionMode; label: string; Icon: LucideIcon; active: string }[] = [
  {
    id: 'interact',
    label: 'Grab',
    Icon: Hand,
    active: 'bg-neon/18 text-neon shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-neon)_55%,transparent),0_0_16px_-4px_color-mix(in_srgb,var(--color-neon)_70%,transparent)]',
  },
  {
    id: 'camera',
    label: 'Camera',
    Icon: Rotate3d,
    active: 'bg-neon/18 text-neon shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-neon)_55%,transparent),0_0_16px_-4px_color-mix(in_srgb,var(--color-neon)_70%,transparent)]',
  },
  {
    id: 'slice',
    label: 'Slice',
    Icon: Slice,
    active: 'bg-plasma/18 text-plasma shadow-[inset_0_0_0_1px_rgb(255_90_216/0.6),0_0_16px_-4px_rgb(255_90_216/0.8)]',
  },
]

const SHAPES: { kind: ShapeKind; label: string; Icon: LucideIcon }[] = [
  { kind: 'cube', label: 'Cube', Icon: Box },
  { kind: 'sphere', label: 'Sphere', Icon: Circle },
  { kind: 'cylinder', label: 'Cylinder', Icon: Cylinder },
  { kind: 'nitro', label: 'Nitro', Icon: Bomb },
]

const HOLD_DELAY_MS = 380
const HOLD_INTERVAL_MS = 110

/**
 * Bottom control deck, two thumb-height rows:
 *   1. touch tool (Grab / Camera / Slice) + the Forces / Environment / Tools drawers
 *   2. quick spawner (Cube / Sphere / Cylinder / Nitro) — tap for one, hold to keep spawning
 */
export function ControlDeck({
  mode,
  onMode,
  onSpawn,
  nextColor,
  element,
  theme,
  materialsOpen,
  onMaterials,
  drawer,
  onDrawer,
  puzzle,
  onTogglePuzzle,
  puzzleHint,
}: Props) {
  const holdTimer = useRef<number | undefined>(undefined)
  const repeatTimer = useRef<number | undefined>(undefined)

  const stopHold = () => {
    window.clearTimeout(holdTimer.current)
    window.clearInterval(repeatTimer.current)
    holdTimer.current = undefined
    repeatTimer.current = undefined
  }
  useEffect(() => stopHold, [])

  const startHold = (kind: ShapeKind) => {
    stopHold()
    onSpawn(kind)
    holdTimer.current = window.setTimeout(() => {
      repeatTimer.current = window.setInterval(() => onSpawn(kind), HOLD_INTERVAL_MS)
    }, HOLD_DELAY_MS)
  }

  const drawerButton = ({ id, label, aria, Icon }: (typeof DRAWERS)[number], tall = false) => {
    const open = drawer === id
    // The Torch and Pour live in the Tools drawer: while one is the touch tool, that
    // button wears its icon (a flame, an hourglass).
    const torch = id === 'tools' && mode === 'torch'
    const pour = id === 'tools' && mode === 'pour'
    const ToolIcon = torch ? Flame : pour ? Hourglass : Icon
    return (
      <TapButton
        key={id}
        onTap={() => onDrawer(id)}
        aria-expanded={open}
        aria-controls="settings-drawer"
        aria-label={aria}
        data-torch={torch || undefined}
        data-pour={pour || undefined}
        className={`flex ${tall ? 'h-[60px] [@media(max-height:500px)]:h-12' : 'h-12'} w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-2xl border transition-colors active:scale-95 ${
          open ? 'border-neon/50 bg-neon/15 text-neon' : torch || pour ? 'border-amber/55 bg-amber/12 text-amber' : 'border-white/5 bg-panel-2/80 text-ink'
        }`}
      >
        <ToolIcon className="size-4" strokeWidth={1.9} />
        <span className="max-w-full truncate text-[9px] font-bold tracking-[0.04em] uppercase">{label}</span>
      </TapButton>
    )
  }

  if (puzzle) {
    // Puzzle mode: no spawning or sandbox tools; one row with the switch, a hint,
    // and the drawers that still apply (theme, photo).
    return (
      <nav
        aria-label="Puzzle controls"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-3"
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
      >
        <div className="hud-panel pointer-events-auto flex gap-1.5 rounded-[20px] p-1.5">
          <GameSwitch puzzle onToggle={onTogglePuzzle} />
          <div
            className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl border border-white/5 bg-panel-2/70 px-3 text-[11px] leading-snug font-semibold text-ink-dim"
            data-testid="puzzle-hint"
          >
            <Target className="size-4 shrink-0 text-neon" strokeWidth={2} />
            <span className="line-clamp-2">{puzzleHint}</span>
          </div>
          {DRAWERS.filter((d) => d.id !== 'forces').map((d) => drawerButton(d, true))}
        </div>
      </nav>
    )
  }

  return (
    <nav
      aria-label="Tools and spawner"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-3"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
    >
      {/* Two rows on phones; one strip on short landscape screens. */}
      <div className="hud-panel pointer-events-auto flex flex-col gap-1.5 rounded-[20px] p-1.5 [@media(max-height:500px)]:flex-row">
        {/* Row 1: touch tool + drawers */}
        <div className="flex gap-1 [@media(max-height:500px)]:flex-1">
          <div
            role="radiogroup"
            aria-label="Touch tool"
            className="flex flex-1 gap-1 rounded-2xl border border-white/5 bg-panel-2/70 p-1"
          >
            {MODES.map(({ id, label, Icon, active }) => {
              const on = mode === id
              return (
                <TapButton
                  key={id}
                  role="radio"
                  aria-checked={on}
                  onTap={() => onMode(id)}
                  className={`flex h-10 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[9.5px] font-bold tracking-[0.06em] uppercase transition-colors active:scale-95 ${
                    on ? active : 'text-ink-dim'
                  }`}
                >
                  <Icon className="size-4 shrink-0" strokeWidth={on ? 2.3 : 1.9} />
                  <span className="max-w-full truncate px-0.5">{label}</span>
                </TapButton>
              )
            })}
          </div>
          {DRAWERS.map((d) => drawerButton(d))}
        </div>

        {/* Row 2: game-mode switch + material + quick spawner */}
        <div className="flex gap-1 [@media(max-height:500px)]:flex-1">
          <GameSwitch puzzle={false} onToggle={onTogglePuzzle} />
          <TapButton
            onTap={onMaterials}
            aria-label={`Material: ${ELEMENTS[element].label}`}
            aria-haspopup="dialog"
            aria-expanded={materialsOpen}
            data-testid="material-chip"
            data-element={element}
            className={`flex h-[60px] w-11 shrink-0 flex-col items-center justify-center gap-1 rounded-2xl border transition-colors active:scale-95 [@media(max-height:500px)]:h-12 ${
              materialsOpen ? 'border-neon/50 bg-neon/15' : 'border-white/5 bg-panel-2/80'
            }`}
          >
            <span aria-hidden className="size-[22px] rounded-md [@media(max-height:500px)]:size-[18px]" style={elementSwatch(element, theme, nextColor)} />
            <span className="max-w-full truncate text-[9px] font-bold tracking-[0.04em] text-ink uppercase">
              {ELEMENT_SHORT[element]}
            </span>
          </TapButton>
          {SHAPES.map(({ kind, label, Icon }) => {
            const nitro = kind === 'nitro'
            const tint = nitro ? '#ff4a3a' : element === 'standard' ? nextColor : ELEMENT_LOOKS[theme][element].tint
            return (
              <button
                key={kind}
                type="button"
                aria-label={`Spawn ${label}`}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' && e.button !== 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  startHold(kind)
                }}
                onPointerUp={stopHold}
                onPointerCancel={stopHold}
                onLostPointerCapture={stopHold}
                onClick={(e) => {
                  // Keyboard activation (detail 0); pointer presses already spawned on down.
                  if (e.detail === 0) onSpawn(kind)
                }}
                onContextMenu={(e) => e.preventDefault()}
                className={`relative flex h-[60px] min-w-0 flex-1 flex-col [@media(max-height:500px)]:h-12 items-center justify-center gap-1 overflow-hidden rounded-2xl border bg-panel-2/80 transition-[transform,background-color] duration-75 active:scale-[0.94] ${
                  nitro ? 'border-amber/25 active:bg-danger/15' : 'border-white/5 active:bg-neon/12'
                }`}
              >
                {nitro && <span aria-hidden className="hazard-stripes absolute inset-x-0 top-0 h-1.5 opacity-80" />}
                <Icon
                  className="size-[22px] transition-colors"
                  strokeWidth={1.8}
                  style={{ color: tint, filter: `drop-shadow(0 0 6px ${tint})` }}
                />
                <span className="max-w-full truncate text-[10px] font-bold tracking-[0.03em] text-ink uppercase">
                  {label}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </nav>
  )
}
