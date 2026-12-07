import { useRef, type ButtonHTMLAttributes, type PointerEvent as ReactPointerEvent } from 'react'

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  onTap: () => void
}

const TAP_SLOP_PX = 12
const TAP_MAX_MS = 700
const DEDUPE_MS = 600
/**
 * Time of the last tap handled by ANY TapButton. A tap can swap the UI under the
 * finger (Sandbox ⇄ Puzzle puts a different button in the same spot, e.g. Exit
 * puzzle → Clear all), and the browser's follow-up click then lands on the newly
 * mounted button. Shared, so no button acts on the click that trails another's tap.
 */
let lastTapAt = -Infinity

/**
 * True for the browser's click that trails a TapButton tap (for other click
 * targets a tap can mount under the finger, e.g. a sheet's backdrop).
 */
export function isTrailingClick(timeStamp: number): boolean {
  return timeStamp - lastTapAt < DEDUPE_MS
}

/**
 * A button that acts on a clean pointer tap (down + up on the same pointer,
 * within a small slop) instead of waiting for the browser's synthesized click.
 * Chrome can drop that click when a tap lands right after a fast swipe on the
 * arena (it treats the tap as stopping the previous gesture), which made HUD
 * buttons feel dead mid-game. `click` still works for keyboards and screen
 * readers, de-duplicated so a normal tap never fires twice — on this button or
 * on whichever button the tap just put in its place.
 */
export function TapButton({ onTap, onPointerDown, onPointerUp, onPointerCancel, type = 'button', ...rest }: Props) {
  const down = useRef<{ id: number; x: number; y: number; t: number } | null>(null)

  return (
    <button
      {...rest}
      type={type}
      onPointerDown={(e: ReactPointerEvent<HTMLButtonElement>) => {
        onPointerDown?.(e)
        if (e.pointerType === 'mouse' && e.button !== 0) return
        down.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp }
      }}
      onPointerUp={(e: ReactPointerEvent<HTMLButtonElement>) => {
        onPointerUp?.(e)
        const d = down.current
        down.current = null
        if (!d || d.id !== e.pointerId || rest.disabled) return
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX || e.timeStamp - d.t > TAP_MAX_MS) return
        lastTapAt = e.timeStamp
        onTap()
      }}
      onPointerCancel={(e: ReactPointerEvent<HTMLButtonElement>) => {
        onPointerCancel?.(e)
        down.current = null
      }}
      onClick={(e) => {
        if (e.timeStamp - lastTapAt < DEDUPE_MS) return
        onTap()
      }}
    />
  )
}
