import { Check, X } from 'lucide-react'
import type { CSSProperties } from 'react'
import { ELEMENTS, ELEMENT_IDS, ELEMENT_LOOKS, type ElementId } from '../engine/elements'
import type { ThemeId } from '../engine/themes'
import { TapButton, isTrailingClick } from './TapButton'

/** Short labels for the spawner chip (it is narrow). */
export const ELEMENT_SHORT: Record<ElementId, string> = { standard: 'Std', wood: 'Wood', ice: 'Ice', metal: 'Metal' }

/**
 * A small CSS impression of each material for the chip and the sheet: wood grain,
 * translucent ice, brushed metal. Standard shows the next palette colour.
 */
export function elementSwatch(element: ElementId, theme: ThemeId, standardColor: string): CSSProperties {
  const tint = element === 'standard' ? standardColor : ELEMENT_LOOKS[theme][element].tint
  switch (element) {
    case 'wood':
      return {
        background: `repeating-linear-gradient(104deg, ${tint} 0 4px, color-mix(in srgb, ${tint} 72%, black) 4px 6px)`,
      }
    case 'ice':
      return {
        background: `linear-gradient(140deg, rgb(255 255 255 / 0.85) 0%, color-mix(in srgb, ${tint} 70%, transparent) 42%, color-mix(in srgb, ${tint} 45%, transparent) 100%)`,
        boxShadow: `inset 0 0 0 1px rgb(255 255 255 / 0.55)`,
      }
    case 'metal':
      return {
        background: `linear-gradient(135deg, color-mix(in srgb, ${tint} 40%, white) 0%, ${tint} 34%, color-mix(in srgb, ${tint} 55%, black) 62%, ${tint} 88%)`,
      }
    default:
      return {
        background: `radial-gradient(circle at 32% 30%, color-mix(in srgb, ${tint} 55%, white) 0%, ${tint} 55%)`,
        boxShadow: `0 0 8px ${tint}`,
      }
  }
}

interface Props {
  element: ElementId
  theme: ThemeId
  standardColor: string
  bottom: string
  onSelect: (element: ElementId) => void
  onClose: () => void
}

/** Material picker: what the spawn buttons make (Nitro is always itself). */
export function MaterialSheet({ element, theme, standardColor, bottom, onSelect, onClose }: Props) {
  return (
    <div
      className="absolute inset-0 z-30 bg-black/35"
      // Close on the backdrop's own click, but not on the click trailing the tap that opened it.
      onClick={(e) => {
        if (e.target === e.currentTarget && !isTrailingClick(e.timeStamp)) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Choose a material"
        data-testid="material-sheet"
        className="hud-panel absolute left-1/2 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 rounded-2xl p-3"
        style={{ bottom }}
      >
        <div className="mb-2 flex h-8 items-center justify-between gap-2">
          <h2 className="font-display text-xs font-bold tracking-[0.18em] text-ink uppercase">Material</h2>
          <TapButton
            onTap={onClose}
            aria-label="Close materials"
            className="relative grid size-8 place-items-center rounded-lg border border-white/10 bg-panel-2/80 text-ink before:absolute before:-inset-1.5 before:content-[''] active:scale-90"
          >
            <X className="size-4" strokeWidth={2} />
          </TapButton>
        </div>
        <div role="radiogroup" aria-label="Material" className="grid grid-cols-2 gap-2 min-[440px]:grid-cols-4">
          {ELEMENT_IDS.map((id) => {
            const on = id === element
            const spec = ELEMENTS[id]
            return (
              <TapButton
                key={id}
                role="radio"
                aria-checked={on}
                aria-label={spec.label}
                data-testid={`material-${id}`}
                onTap={() => onSelect(id)}
                className={`flex min-h-[64px] flex-col items-start gap-1.5 rounded-xl border p-2 text-left transition-colors active:scale-95 ${
                  on ? 'border-neon/70 bg-neon/10' : 'border-white/10 bg-panel-2/80'
                }`}
              >
                <span className="flex w-full items-center gap-2">
                  <span aria-hidden className="size-6 shrink-0 rounded-md" style={elementSwatch(id, theme, standardColor)} />
                  <span className="min-w-0 flex-1 truncate font-display text-[11px] font-bold tracking-[0.08em] text-ink uppercase">
                    {spec.label}
                  </span>
                  {on && <Check className="size-3.5 shrink-0 text-neon" strokeWidth={3} />}
                </span>
                <span className="line-clamp-2 text-[10px] leading-[1.3] text-ink-dim">{spec.blurb}</span>
              </TapButton>
            )
          })}
        </div>
      </section>
    </div>
  )
}
