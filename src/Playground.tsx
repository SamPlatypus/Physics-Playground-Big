import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PhysicsEngine,
  type EngineStats,
  type PuzzleUiState,
  type RapierApi,
  type SavedScene,
  type SingularityState,
} from './engine/PhysicsEngine'
import {
  GRAVITY_PRESETS,
  MAX_BODIES,
  gravityValue,
  type GravityId,
  type InteractionMode,
  type ShapeKind,
  type SingularityType,
} from './engine/constants'
import { AudioManager } from './engine/audio'
import { ELEMENTS, isElementId, type ElementId } from './engine/elements'
import { haptics } from './engine/haptics'
import { DEFAULT_THEME, THEMES, isThemeId, peekColorIndex, type ThemeId } from './engine/themes'
import { usePersistentState } from './hooks/usePersistentState'
import { Hud } from './components/Hud'
import { PuzzleHud } from './components/PuzzleHud'
import { LevelSheet } from './components/LevelSheet'
import { MaterialSheet } from './components/MaterialSheet'
import { ResultCard } from './components/ResultCard'
import { PUZZLE_LEVELS } from './engine/levels'
import { isUnlocked, levelState, loadProgress, markCleared, saveProgress, type PuzzleProgress } from './puzzleProgress'
import { ControlDeck, type DrawerTab } from './components/ControlDeck'
import { SettingsDrawer, type SlotMeta } from './components/SettingsDrawer'
import { PhotoModal } from './components/PhotoModal'

export interface PlaygroundProps {
  rapier: RapierApi
}

const isGravityId = (v: unknown): v is GravityId => GRAVITY_PRESETS.some((p) => p.id === v)
const isUnit = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1
const isMode = (v: unknown): v is InteractionMode => v === 'interact' || v === 'camera' || v === 'slice'
const isBool = (v: unknown): v is boolean => typeof v === 'boolean'

/**
 * Control deck height (48px + 60px rows, gaps and padding) plus its bottom gap.
 * On short landscape screens the deck collapses to a single 60px strip.
 */
const TOOLBAR_OFFSET = 'calc(max(env(safe-area-inset-bottom), 12px) + var(--deck-h, 136px))'

const MODE_TOASTS: Record<InteractionMode, string> = {
  interact: 'Grab · drag shapes to fling them',
  camera: 'Camera · drag to orbit, pinch to zoom',
  slice: 'Slice · swipe across shapes to cut them',
  torch: 'Torch · tap wood to light it, metal or ice to heat it',
  pour: 'Pour · hold on the arena to pour sand',
}

const SINGULARITY_NAMES: Record<SingularityType, string> = {
  blackhole: 'black hole',
  repulsor: 'repulsor',
}

const PUZZLE_OFF: PuzzleUiState = { active: false, level: 0, shots: 0, maxShots: 1, ballState: 'ready', result: null }

function puzzleHintFor(p: PuzzleUiState): string {
  if (p.ballState === 'aiming') return 'Pull further down to lob higher · let go to fire'
  if (p.shots > 0) return 'Pull the ball back · release to fire'
  if (p.result === 'won') return 'Target down · pick Next or Retry'
  if (p.result === 'lost') return 'The target held · tap Retry'
  return 'Shot away · waiting for it to settle'
}

const SLOT_COUNT = 3
const slotKey = (slot: number) => `pp.scene.${slot}`

function readSlots(): (SlotMeta | null)[] {
  return Array.from({ length: SLOT_COUNT }, (_, i) => {
    try {
      const raw = localStorage.getItem(slotKey(i + 1))
      if (!raw) return null
      const scene = JSON.parse(raw) as SavedScene
      return { slot: i + 1, count: scene.bodies.length, savedAt: scene.savedAt }
    } catch {
      return null
    }
  })
}

export default function Playground({ rapier }: PlaygroundProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const engineRef = useRef<PhysicsEngine | null>(null)

  const [gravity, setGravity] = usePersistentState<GravityId>('pp.gravity', 'earth', isGravityId)
  const [restitution, setRestitution] = usePersistentState('pp.restitution', 0.35, isUnit)
  const [friction, setFriction] = usePersistentState('pp.friction', 0.6, isUnit)
  const [mode, setMode] = usePersistentState<InteractionMode>('pp.mode', 'interact', isMode)
  const [hapticsOn, setHapticsOn] = usePersistentState('pp.haptics', true, isBool)
  const [hasGrabbed, setHasGrabbed] = usePersistentState('pp.hasGrabbed', false, isBool)
  const [destructible, setDestructible] = usePersistentState('pp.destructible', true, isBool)
  const [theme, setTheme] = usePersistentState<ThemeId>('pp.theme', DEFAULT_THEME, isThemeId)
  const [muted, setMuted] = usePersistentState('pp.muted', false, isBool)
  const [element, setElement] = usePersistentState<ElementId>('pp.element', 'standard', isElementId)

  // One audio manager for the app's lifetime; the AudioContext itself is created on first touch.
  const [audio] = useState(() => new AudioManager(muted))

  const [stats, setStats] = useState<EngineStats>({ fps: 0, bodies: 0, debris: 0, max: MAX_BODIES })
  const [singularity, setSingularity] = useState<SingularityState>({ type: null, placed: false })
  const [drawer, setDrawer] = useState<DrawerTab | null>(null)
  const [frozen, setFrozen] = useState(false)
  const [tremorActive, setTremorActive] = useState(false)
  const [slots, setSlots] = useState(readSlots)
  const [photo, setPhoto] = useState<Blob | null>(null)
  const [, setColorTick] = useState(0)
  const [flashKey, setFlashKey] = useState(0)
  const [toast, setToast] = useState<{ key: number; text: string } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [puzzle, setPuzzle] = useState<PuzzleUiState>(PUZZLE_OFF)
  const [progress, setProgress] = useState<PuzzleProgress>(loadProgress)
  const [levelsOpen, setLevelsOpen] = useState(false)
  const [materialsOpen, setMaterialsOpen] = useState(false)
  /** The Torch is armed (from the Tools drawer): it overrides the deck's touch tool until put away. */
  const [torch, setTorch] = useState(false)
  /** Pour (Tools drawer) works the same way; it and the Torch put each other away. */
  const [pour, setPour] = useState(false)
  // Sandbox only: Puzzle mode puts them away.
  const torchOn = torch && !puzzle.active
  const pourOn = pour && !puzzle.active && !torchOn
  const touchMode: InteractionMode = torchOn ? 'torch' : pourOn ? 'pour' : mode

  // Latest settings, read once when the engine boots (later changes go through setters).
  const initial = useRef({ gravity, restitution, friction, mode, destructible, theme })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const s = initial.current
    const engine = new PhysicsEngine(rapier, host, {
      gravity: gravityValue(s.gravity),
      restitution: s.restitution,
      friction: s.friction,
      mode: s.mode,
      destructible: s.destructible,
      theme: s.theme,
      audio,
      onStats: (next) =>
        setStats((prev) =>
          prev.fps === next.fps && prev.bodies === next.bodies && prev.debris === next.debris && prev.max === next.max
            ? prev
            : next,
        ),
      onSingularityChange: setSingularity,
      onFrozenChange: setFrozen,
      onTremorChange: setTremorActive,
      onPuzzleChange: setPuzzle,
      onDragChange: (d) => {
        setDragging(d)
        if (d) setHasGrabbed(true)
      },
    })
    engineRef.current = engine
    if (import.meta.env.DEV) {
      const w = window as unknown as { __playground?: PhysicsEngine; __audio?: AudioManager }
      w.__playground = engine
      w.__audio = audio
    }
    return () => {
      engine.dispose()
      engineRef.current = null
    }
  }, [rapier, audio, setHasGrabbed])

  // Web Audio may only start after a user gesture: unlock (or resume) on touches and keys.
  useEffect(() => {
    const unlock = () => audio.unlock()
    window.addEventListener('pointerdown', unlock, true)
    window.addEventListener('keydown', unlock, true)
    return () => {
      window.removeEventListener('pointerdown', unlock, true)
      window.removeEventListener('keydown', unlock, true)
    }
  }, [audio])

  // Real-time environment updates.
  useEffect(() => {
    engineRef.current?.setGravity(gravityValue(gravity))
  }, [gravity])
  useEffect(() => {
    engineRef.current?.setMaterial(restitution, friction)
  }, [restitution, friction])
  useEffect(() => {
    engineRef.current?.setMode(touchMode)
  }, [touchMode])
  useEffect(() => {
    if (puzzle.active) {
      setTorch(false)
      setPour(false)
    }
  }, [puzzle.active])
  useEffect(() => {
    engineRef.current?.setDestructible(destructible)
  }, [destructible])
  useEffect(() => {
    haptics.setEnabled(hapticsOn)
  }, [hapticsOn])
  useEffect(() => {
    audio.setMuted(muted)
  }, [audio, muted])
  useEffect(() => {
    engineRef.current?.setTheme(theme)
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES[theme].background)
  }, [theme])

  // Lets CSS size the deck for the active game mode (Puzzle uses a single row).
  useEffect(() => {
    document.documentElement.dataset.game = puzzle.active ? 'puzzle' : 'sandbox'
  }, [puzzle.active])

  // While a drawer is open, slide/zoom the arena into the area it leaves uncovered:
  // the strip above it on phones, or the space beside it on wide/landscape screens.
  // Puzzle mode always frames the range in the band between the HUD and the deck.
  useEffect(() => {
    const engine = engineRef.current
    const sheet = drawerRef.current
    const root = rootRef.current
    if (!engine) return
    const drawerOpen = !!drawer && !!sheet
    if (!root || (!drawerOpen && !puzzle.active)) {
      engine.setFocusRect(null)
      return
    }
    const update = () => {
      const width = root.clientWidth
      const top = (root.querySelector('header')?.getBoundingClientRect().bottom ?? 70) + 6
      const toolbarTop = root.querySelector('nav')?.getBoundingClientRect().top ?? root.clientHeight
      if (!drawerOpen || !sheet) {
        engine.setFocusRect({ left: 0, top, right: width, bottom: toolbarTop - 6 }, 'band')
        return
      }
      const side = sheet.offsetLeft > width * 0.3
      engine.setFocusRect(
        side
          ? { left: 0, top, right: sheet.offsetLeft - 6, bottom: toolbarTop - 6 }
          : { left: 0, top, right: width, bottom: sheet.offsetTop - 6 },
      )
    }
    update()
    const ro = new ResizeObserver(update)
    if (drawerOpen && sheet) ro.observe(sheet)
    ro.observe(root)
    const nav = root.querySelector('nav')
    if (nav) ro.observe(nav)
    return () => ro.disconnect()
  }, [drawer, puzzle.active])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 1900)
    return () => window.clearTimeout(t)
  }, [toast])

  const showToast = useCallback((text: string) => setToast({ key: Date.now(), text }), [])

  const spawn = useCallback(
    (kind: ShapeKind) => {
      engineRef.current?.spawn(kind, element)
      setColorTick((n) => n + 1) // refresh the next-colour preview on the spawn buttons
    },
    [element],
  )

  const openMaterials = useCallback(() => {
    setDrawer(null)
    setMaterialsOpen((o) => !o)
    haptics.tick()
  }, [])

  const chooseElement = useCallback(
    (id: ElementId) => {
      setElement(id)
      setMaterialsOpen(false)
      haptics.tick()
      showToast(`Material · ${ELEMENTS[id].label}`)
    },
    [setElement, showToast],
  )

  const clearAll = useCallback(() => {
    engineRef.current?.clearAll()
    haptics.tick()
    setFlashKey((k) => k + 1)
  }, [])

  const toggleFreeze = useCallback(() => {
    const engine = engineRef.current
    if (!engine) return
    const next = !engine.isFrozen
    engine.setFrozen(next)
    haptics.tick()
    showToast(next ? 'Frozen · orbit, pinch and pan around the moment' : 'Physics resumed')
  }, [showToast])

  const changeMode = useCallback(
    (next: InteractionMode) => {
      setTorch(false) // picking a deck tool puts the Torch (and Pour) away
      setPour(false)
      setMode(next)
      showToast(MODE_TOASTS[next])
    },
    [setMode, showToast],
  )

  const toggleTorch = useCallback(
    (on: boolean) => {
      const engine = engineRef.current
      if (!engine || engine.isPuzzle || (on && engine.isFrozen)) return
      setTorch(on)
      if (on) setPour(false)
      haptics.tick()
      if (on) {
        // Out of the way, so the arena can be tapped.
        setDrawer(null)
        showToast(MODE_TOASTS.torch)
      } else {
        showToast(MODE_TOASTS[mode])
      }
    },
    [mode, showToast],
  )

  const togglePour = useCallback(
    (on: boolean) => {
      const engine = engineRef.current
      if (!engine || engine.isPuzzle || (on && engine.isFrozen)) return
      setPour(on)
      if (on) setTorch(false)
      haptics.tick()
      if (on) {
        // Out of the way, so the arena can be held.
        setDrawer(null)
        showToast(MODE_TOASTS.pour)
      } else {
        showToast(MODE_TOASTS[mode])
      }
    },
    [mode, showToast],
  )

  const chooseSingularity = useCallback(
    (type: SingularityType | null) => {
      engineRef.current?.setSingularity(type)
      // Arming a new one: get the drawer out of the way so the arena can be tapped.
      if (type && !singularity.placed) {
        setDrawer(null)
        showToast(`Tap the arena to place the ${SINGULARITY_NAMES[type]}`)
      }
    },
    [singularity.placed, showToast],
  )

  const changeGravity = useCallback(
    (id: GravityId) => {
      setGravity(id)
      haptics.tick()
    },
    [setGravity],
  )

  const tremor = useCallback(() => {
    if (engineRef.current?.triggerTremor()) showToast('Earthquake!')
  }, [showToast])

  const saveSlot = useCallback(
    (slot: number) => {
      const engine = engineRef.current
      if (!engine || engine.isPuzzle) return
      const scene = engine.serializeScene()
      try {
        localStorage.setItem(slotKey(slot), JSON.stringify(scene))
        showToast(`Saved ${scene.bodies.length} shapes to slot ${slot}`)
      } catch {
        showToast('Could not save: storage is unavailable or full')
      }
      setSlots(readSlots())
      haptics.tick()
    },
    [showToast],
  )

  const loadSlot = useCallback(
    (slot: number) => {
      const engine = engineRef.current
      if (!engine || engine.isPuzzle) return
      try {
        const raw = localStorage.getItem(slotKey(slot))
        if (!raw) return
        const n = engine.loadScene(JSON.parse(raw) as SavedScene)
        setDrawer(null)
        showToast(`Restored ${n} shapes · frozen — tap ❄ to resume`)
      } catch {
        showToast('That save could not be read')
      }
      haptics.tick()
    },
    [showToast],
  )

  const takePhoto = useCallback(async () => {
    const engine = engineRef.current
    if (!engine) return
    const blob = await engine.capturePhoto()
    if (blob && blob.size > 0) setPhoto(blob)
    else showToast('Snapshot failed on this device')
  }, [showToast])

  const togglePuzzle = useCallback(() => {
    const engine = engineRef.current
    if (!engine) return
    haptics.tick()
    setLevelsOpen(false)
    setMaterialsOpen(false)
    if (engine.isPuzzle) {
      engine.exitPuzzle()
      showToast('Sandbox restored')
      return
    }
    // Start on the level played last (if it is still unlocked).
    const p = loadProgress()
    const start = isUnlocked(p, p.last) ? p.last : 0
    if (engine.enterPuzzle(start)) {
      // The Forces drawer doesn't exist in Puzzle mode; close whatever is open.
      setDrawer(null)
      showToast(`L${start + 1} ${PUZZLE_LEVELS[start].name} · ${PUZZLE_LEVELS[start].brief}`)
    }
  }, [showToast])

  const resetPuzzle = useCallback(() => {
    engineRef.current?.resetPuzzle()
    setLevelsOpen(false)
    haptics.tick()
    showToast('Level reset · shot reloaded')
  }, [showToast])

  /** Open a level from the sheet or the result card. Locked levels can't be opened. */
  const selectLevel = useCallback(
    (index: number) => {
      const engine = engineRef.current
      if (!engine?.isPuzzle || !isUnlocked(progress, index)) return
      if (!engine.setPuzzleLevel(index)) return
      const next = { ...progress, last: index }
      setProgress(next)
      saveProgress(next)
      setLevelsOpen(false)
      setDrawer(null)
      haptics.tick()
      showToast(`L${index + 1} ${PUZZLE_LEVELS[index].name} · ${PUZZLE_LEVELS[index].brief}`)
    },
    [progress, showToast],
  )

  const openLevels = useCallback(() => {
    setDrawer(null)
    setLevelsOpen((o) => !o)
    haptics.tick()
  }, [])

  // The result card takes the stage: drop any toast that would sit on top of it.
  useEffect(() => {
    if (puzzle.result) setToast(null)
  }, [puzzle.result])

  // A cleared level unlocks the next one (stored apart from the save slots).
  useEffect(() => {
    if (!puzzle.active || puzzle.result !== 'won') return
    setProgress((p) => {
      const next = markCleared(p, puzzle.level)
      if (next !== p) saveProgress(next)
      return next
    })
  }, [puzzle.active, puzzle.result, puzzle.level])

  const toggleDrawer = useCallback((tab: DrawerTab) => {
    setMaterialsOpen(false)
    setDrawer((cur) => (cur === tab ? null : tab))
  }, [])

  const nextColor = THEMES[theme].shapes[peekColorIndex()]

  // Sandbox hints only; Puzzle mode shows its instructions in the deck.
  let hint: string | null = null
  if (puzzle.active) {
    // no floating hint
  } else if (singularity.type && !singularity.placed) hint = `Tap inside the arena to place the ${SINGULARITY_NAMES[singularity.type]}`
  else if (torchOn && !frozen && !drawer) hint = 'Torch · tap wood to light it'
  else if (pourOn && !frozen && !drawer) hint = 'Pour · hold on the floor to pour sand'
  else if (stats.bodies === 0) hint = 'Tap a shape below to spawn it'
  else if (!hasGrabbed && mode === 'interact' && !drawer && !frozen) hint = 'Touch & drag a shape — let go to fling'

  return (
    <div ref={rootRef} className="absolute inset-0">
      <div ref={hostRef} className="absolute inset-0" />

      {frozen && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[5] bg-[radial-gradient(ellipse_at_center,transparent_55%,rgb(159_232_255/0.16))] shadow-[inset_0_0_0_2px_rgb(159_232_255/0.25)]"
        />
      )}

      {flashKey > 0 && (
        <div key={flashKey} className="pointer-events-none absolute inset-0 z-10" aria-hidden>
          <div className="animate-clear-flash absolute inset-0 bg-[radial-gradient(ellipse_at_center,color-mix(in_srgb,var(--color-neon)_28%,transparent),transparent_70%)]" />
          <div className="animate-clear-sweep absolute inset-x-0 top-0 h-[3px] bg-neon shadow-[0_0_24px_6px_color-mix(in_srgb,var(--color-neon)_55%,transparent)]" />
        </div>
      )}

      {puzzle.active ? (
        <PuzzleHud
          level={puzzle.level}
          levelName={PUZZLE_LEVELS[puzzle.level]?.name ?? ''}
          shots={puzzle.shots}
          maxShots={puzzle.maxShots}
          muted={muted}
          levelsOpen={levelsOpen}
          onLevels={openLevels}
          onMute={() => setMuted((m) => !m)}
          onReset={resetPuzzle}
          onExit={togglePuzzle}
        />
      ) : (
        <Hud
          fps={stats.fps}
          bodies={stats.bodies}
          debris={stats.debris}
          max={stats.max}
          muted={muted}
          onMute={() => setMuted((m) => !m)}
          frozen={frozen}
          onFreeze={toggleFreeze}
          onClear={clearAll}
        />
      )}

      {frozen && (
        <div
          className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-full border border-[#9fe8ff]/40 bg-panel/85 px-3 py-1 text-[10px] font-bold tracking-[0.18em] whitespace-nowrap text-[#c8f3ff] uppercase"
          style={{ top: 'calc(max(env(safe-area-inset-top), 10px) + 56px)' }}
        >
          Frozen · drag to orbit
        </div>
      )}

      {hint && !dragging && (
        <div
          className="animate-hint pointer-events-none absolute left-1/2 z-10 rounded-full border border-neon/25 bg-panel/85 px-4 py-2 text-center text-xs font-semibold tracking-[0.08em] whitespace-nowrap text-neon-soft"
          style={{ bottom: `calc(${TOOLBAR_OFFSET} + 14px)` }}
        >
          {hint}
        </div>
      )}

      {toast && (
        <div
          key={toast.key}
          role="status"
          className="hud-panel animate-toast pointer-events-none absolute left-1/2 z-20 max-w-[calc(100vw-32px)] truncate rounded-xl px-4 py-2.5 text-xs font-semibold tracking-[0.08em] whitespace-nowrap text-ink"
          style={{ top: 'calc(max(env(safe-area-inset-top), 10px) + 84px)' }}
        >
          {toast.text}
        </div>
      )}

      <SettingsDrawer
        tab={drawer}
        onTab={setDrawer}
        onClose={() => setDrawer(null)}
        bottom={TOOLBAR_OFFSET}
        sectionRef={drawerRef}
        gravity={gravity}
        onGravity={changeGravity}
        singularity={singularity.type}
        singularityPlaced={singularity.placed}
        onSingularity={chooseSingularity}
        destructible={destructible}
        onDestructible={setDestructible}
        onTremor={tremor}
        tremorActive={tremorActive}
        frozen={frozen}
        theme={theme}
        onTheme={setTheme}
        restitution={restitution}
        onRestitution={setRestitution}
        friction={friction}
        onFriction={setFriction}
        torch={torchOn}
        onTorch={toggleTorch}
        pour={pourOn}
        onPour={togglePour}
        slots={slots}
        onSave={saveSlot}
        onLoad={loadSlot}
        onPhoto={() => void takePhoto()}
        hapticsOn={hapticsOn}
        hapticsSupported={haptics.supported}
        onHaptics={setHapticsOn}
        onResetCamera={() => engineRef.current?.resetCamera()}
        puzzle={puzzle.active}
      />

      <ControlDeck
        mode={touchMode}
        onMode={changeMode}
        onSpawn={spawn}
        nextColor={nextColor}
        element={element}
        theme={theme}
        materialsOpen={materialsOpen}
        onMaterials={openMaterials}
        drawer={drawer}
        onDrawer={toggleDrawer}
        puzzle={puzzle.active}
        onTogglePuzzle={togglePuzzle}
        puzzleHint={puzzleHintFor(puzzle)}
      />

      {puzzle.active && puzzle.result && !levelsOpen && (
        <ResultCard
          result={puzzle.result}
          level={puzzle.level}
          levelName={PUZZLE_LEVELS[puzzle.level]?.name ?? ''}
          hasNext={puzzle.level + 1 < PUZZLE_LEVELS.length}
          onRetry={resetPuzzle}
          onNext={() => selectLevel(puzzle.level + 1)}
          onLevels={openLevels}
        />
      )}

      {puzzle.active && levelsOpen && (
        <LevelSheet
          current={puzzle.level}
          states={PUZZLE_LEVELS.map((_, i) => levelState(progress, i))}
          bottom={`calc(${TOOLBAR_OFFSET} + 8px)`}
          onSelect={selectLevel}
          onClose={() => setLevelsOpen(false)}
        />
      )}

      {!puzzle.active && materialsOpen && (
        <MaterialSheet
          element={element}
          theme={theme}
          standardColor={nextColor}
          bottom={`calc(${TOOLBAR_OFFSET} + 8px)`}
          onSelect={chooseElement}
          onClose={() => setMaterialsOpen(false)}
        />
      )}

      {photo && <PhotoModal blob={photo} onClose={() => setPhoto(null)} />}
    </div>
  )
}
