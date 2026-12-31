// External libraries
import { Environment } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import * as THREE from 'three'

// Config
import { boxRotation, frameTable } from '../lib/tableCamera'
import { toTableDie } from '../lib/tableRoll'
import { useEngineConfig } from '../config/engineConfig'
import { TABLE_ENVIRONMENT_MAP_URL } from '../config/environmentMaps'

// Contexts
import { useDiceBackend } from '../contexts/DiceBackendContext'
import { useDeviceMotionState } from '../contexts/DeviceMotionContext'
import { useTheme } from '../contexts/ThemeContext'

// Hooks
import { useEconomyAccess } from '../hooks/useEconomyAccess'
import { useEnvironmentTheme } from '../hooks/useEnvironmentTheme'
import { PerformanceOverlay } from './effects/PerformanceOverlay'
import { WorldBloom } from './effects/WorldBloom'
import { useMultiplayerDrag } from '../hooks/useMultiplayerDrag'
import { useSnapshotInterpolation } from '../hooks/useSnapshotInterpolation'

// Utilities
import { detectRenderDeviceTier } from '../lib/deviceDetection'
import { resolveEnvironmentQuality, type EnvironmentQuality, type EnvironmentSceneRecipe } from '../lib/environmentQuality'
import { setDirectionalShadowMapSize } from '../lib/shadowMapSizing'
import { SceneEnvironment } from './environment/SceneEnvironment'
import {
  type DiceRenderContext,
  type RenderDeviceTier,
  resolveDiceRenderLod,
  resolveRenderDeviceTier,
} from '../lib/renderLod'

// Stores
import type { SavedRoll } from '../types/savedRolls'
import { useDragStore } from '../store/useDragStore'
import { useInventoryStore } from '../store/useInventoryStore'
import type { DiceShape } from '../types/diceShape'
import type { InventoryDie } from '../types/inventory'
import { SOLO_WORKER_SERVER_URL, useMultiplayerStore } from '../store/useMultiplayerStore'
import { useUIStore } from '../store/useUIStore'
import { isPaymentsEnabled } from '../lib/paymentsConfig'

// Components
import { HudFade } from './HudFade'
import { TableHud, type RoomAction } from './layout/TableHud'
import { ResultDisplay } from './layout/ResultDisplay'
import { SoloRoomControls } from './multiplayer/SoloRoomControls'
import { SceneAssetErrorBoundary } from './SceneAssetErrorBoundary'
import { MultiplayerArena } from './multiplayer/MultiplayerArena'
import { MultiplayerDie } from './multiplayer/MultiplayerDie'
import { PlayerPanel } from './multiplayer/PlayerPanel'
import { RoomNotices } from './multiplayer/RoomNotices'
import { MultiplayerMotionController } from './multiplayer/MultiplayerMotionController'
import { RoomMotionHint } from './multiplayer/RoomMotionHint'
import { STANDARD_ROLL_CONVERSION_AVAILABLE } from './economy/shopCatalog'
// Concrete modules rather than a `./panels` barrel. A barrel would create a
// static edge to the storefront and collapse its lazy import.
import { HeroDieInspector } from './panels/HeroDieInspector'
import { HistoryPanel } from './panels/HistoryPanel'
import { InventoryPanel } from './panels/InventoryPanel'
import { SavedRollsPanel } from './panels/SavedRollsPanel'
import { SettingsPanel } from './panels/SettingsPanel'

// The storefront is lazy so the economy gate is STRUCTURAL, not just visual:
// an un-flagged player never downloads the shop, the banner screen, the pull
// overlays, the Lunar Pass card, or the unreleased Star-bundle SKU strings.
// Same posture `src/App.tsx` already takes for the checkout tree.
const ShopPanel = lazy(() => import('./panels/ShopPanel'))
import type { TableDieSummary } from '../types/tableDice'

const LOD_DEBUG_NAMESPACE = 'RenderLOD'

function isRenderLodDebugEnabled(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.get('lod') === '1' || params.get('lodDebug') === '1') return true

    const debugConfig = window.localStorage.getItem('debug')
    if (!debugConfig) return false
    if (debugConfig === '*') return true
    return debugConfig.split(',').some((namespace) => namespace.trim() === LOD_DEBUG_NAMESPACE)
  } catch {
    return false
  }
}

function getRenderDeviceTierOverride(): RenderDeviceTier | null {
  try {
    const tier = new URLSearchParams(window.location.search).get('lodTier')
    return tier === 'low' || tier === 'mid' || tier === 'high' ? tier : null
  } catch {
    return null
  }
}

function RenderLodDebugOverlay({
  isVisible,
  deviceTier,
  tableDiceCount,
  isMultiplayer,
}: {
  isVisible: boolean
  deviceTier: RenderDeviceTier
  tableDiceCount: number
  isMultiplayer: boolean
}) {
  if (!isVisible) return null

  const contexts: DiceRenderContext[] = ['hero', 'tray', 'grid', 'offscreen']
  const policies = contexts.map((context) => resolveDiceRenderLod({
    context,
    deviceTier,
    isVisible: context !== 'offscreen',
    isFocused: context === 'hero',
    isInteracting: context === 'tray',
  }))

  return (
    <div
      data-testid="render-lod-debug"
      className="fixed bottom-20 left-3 z-50 max-w-[min(92vw,360px)] rounded-xl border border-[#f98797]/30 bg-black/75 px-3 py-2 font-mono text-[10px] text-white/90 shadow-xl backdrop-blur"
      style={{ pointerEvents: 'none' }}
    >
      <div className="mb-1 text-xs font-bold uppercase tracking-wide text-[#f98797]">
        render lod · {deviceTier} · {isMultiplayer ? 'multiplayer' : 'local'} · table {tableDiceCount}
      </div>
      <div className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-0.5">
        {policies.map((policy) => {
          const textureSizeLabel = policy.textureSize > 0 ? `${policy.textureSize}px` : 'none'

          return (
            <div key={policy.context} className="contents">
              <span className="text-[#f98797]">{policy.context}</span>
              <span>{policy.fidelity} · {textureSizeLabel} · {policy.physicsMode}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Compute camera frustum width and height at a given distance from the camera.
 * @param camera - An object with a fov property (degrees)
 * @param distance - The distance along the camera's view axis (e.g. camera height above ground)
 * @param aspect - Aspect ratio (width / height)
 */
function getCameraFrustumDimensions(
  camera: { fov: number },
  distance: number,
  aspect: number
): { width: number; height: number } {
  const vFOV = THREE.MathUtils.degToRad(camera.fov)
  const height = 2 * Math.tan(vFOV / 2) * distance
  const width = height * aspect
  return { width, height }
}

/**
 * Themed background component
 * Sets the Three.js scene background color from theme
 */
function ThemedBackground() {
  const { scene } = useThree()
  const currentTheme = useEnvironmentTheme()
  const bgColor = currentTheme.environment.background.color

  useEffect(() => {
    console.log(`[ThemedBackground] Setting scene background to: ${bgColor} for theme: ${currentTheme.id}`)
    const color = new THREE.Color(bgColor)
    scene.background = color
    console.log(`[ThemedBackground] Scene background object:`, scene.background, 'R:', scene.background.r, 'G:', scene.background.g, 'B:', scene.background.b)
  }, [scene, bgColor, currentTheme.id])

  return null
}

/**
 * Themed lighting component
 * Uses theme's lighting configuration for ambient and directional lights
 */
function ThemedLighting({ quality }: { quality?: EnvironmentQuality }) {
  const currentTheme = useEnvironmentTheme()
  const lighting = currentTheme.environment.lighting
  const sceneKind = currentTheme.environment.scene?.kind
  const { size, invalidate } = useThree()
  const dirLightRef = useRef<THREE.DirectionalLight>(null)

  // Size the shadow frustum to the arena's half-diagonal × 1.4 (tilt allowance for
  // the angled light) + margin: a fixed ±10 box clipped corner dice out of the
  // shadow map. Bounds from the room EngineConfig (Shared-ADR-007); fallback pre-config.
  const config = useEngineConfig()
  const shadowExtent = useMemo(() => {
    const hx = config?.arenaHalfX
    const hz = config?.arenaHalfZ
    if (hx === undefined || hz === undefined) return 16
    const halfDiagonal = Math.hypot(hx, hz)
    return halfDiagonal * 1.4 + 3 // tilt allowance (~1/cos40°) + margin
  }, [config])

  useEffect(() => {
    const light = dirLightRef.current
    if (!light) return
    const cam = light.shadow.camera as THREE.OrthographicCamera
    cam.left = -shadowExtent
    cam.right = shadowExtent
    cam.top = shadowExtent
    cam.bottom = -shadowExtent
    // Depth range along the light axis: generous so no die is clipped near/far even
    // for a large arena viewed from the angled light.
    cam.near = 0.5
    cam.far = shadowExtent * 4 + 40
    cam.updateProjectionMatrix()
  }, [shadowExtent])

  // Mobile detection for performance optimization
  const isMobile = size.width < 768

  // Calculate wall positions for torch placement (for dungeon theme)
  const isDungeonTheme = currentTheme.id === 'dungeon-castle'

  // Calculate viewport bounds for torch positioning
  const aspect = size.width / size.height
  const distance = 15 // camera height
  const { width, height } = getCameraFrustumDimensions({ fov: 40 }, distance, aspect)
  const margin = -0.05

  const wallPositions = {
    left: -(width / 2) * (1 + margin),
    right: (width / 2) * (1 + margin),
    top: (height / 2) * (1 + margin),
    bottom: -(height / 2) * (1 + margin),
  }

  // Performance optimization: lower shadow quality on mobile
  const shadowMapSize = quality?.shadowMapSize ?? (isMobile ? 512 : 2048)

  // Own mapSize and its allocation together, before the next frame. Declarative
  // mapSize props only mutate the Vector2; Three otherwise keeps the old target.
  useLayoutEffect(() => {
    const light = dirLightRef.current
    if (!light) return
    setDirectionalShadowMapSize(light.shadow, shadowMapSize)
    invalidate()
  }, [shadowMapSize, invalidate])

  return (
    <>
      <ambientLight
        color={lighting.ambient.color}
        intensity={lighting.ambient.intensity}
      />
      <directionalLight
        ref={dirLightRef}
        position={lighting.directional.position}
        color={lighting.directional.color}
        intensity={lighting.directional.intensity}
        castShadow
        shadow-intensity={currentTheme.id === 'default' ? 0.6 : 1}
        shadow-bias={currentTheme.environment.scene?.shading === 'cel' ? -0.00015 : 0}
        shadow-normalBias={currentTheme.environment.scene?.shading === 'cel' ? 0.015 : 0}
        // Frustum bounds are set to the arena size in the effect above.
      />

      {/* Torch lights on walls for dungeon theme */}
      {isDungeonTheme && (
        <>
          {/* North wall torch - no shadows on mobile for performance */}
          <pointLight
            position={[0, 3, wallPositions.top - 1.5]}
            color="#ff8c42"
            intensity={16.0}
            distance={15}
            decay={1.5}

          />
          {/* South wall torch */}
          <pointLight
            position={[0, 3, wallPositions.bottom + 1.5]}
            color="#ff8c42"
            intensity={16.0}
            distance={15}
            decay={1.5}

          />
          {/* East wall torch */}
          <pointLight
            position={[wallPositions.right - 1.5, 3, 0]}
            color="#ff8c42"
            intensity={16.0}
            distance={15}
            decay={1.5}

          />
          {/* West wall torch */}
          <pointLight
            position={[wallPositions.left + 1.5, 3, 0]}
            color="#ff8c42"
            intensity={16.0}
            distance={15}
            decay={1.5}

          />
        </>
      )}

      {/* Architectural night worlds own their local light; legacy worlds keep HDR fill. */}
      {sceneKind !== 'cyberpunk-alley' && sceneKind !== 'monster-dungeon' && <ThemedEnvironmentMap />}
    </>
  )
}

/**
 * HDR image-based lighting for the table.
 *
 * The map is served from our own origin and precached by the service worker
 * (issue #222), so the common failure it used to have — drei's asset CDN being
 * slow, blocked, or simply unreachable offline — is gone, and an offline boot
 * now gets the same lighting as an online one.
 *
 * It stays isolated on BOTH failure axes anyway (issue #210), because "same
 * origin" is not "cannot fail": a corrupted precache entry, an evicted cache on
 * a storage-pressured device, or a partial response still reject or hang here.
 *
 * - `Suspense`, because `<Canvas>` puts every child in a single Suspense
 *   boundary: an unguarded suspend here also suspends {@link SceneReadySignal},
 *   so a slow or never-landing request left the startup splash mounted with
 *   nothing on screen to explain it.
 * - {@link SceneAssetErrorBoundary}, because a *rejected* request re-throws out
 *   of the Canvas into the DOM tree, where nothing catches it and the app blanks.
 *
 * Both fallbacks are `null`, which is a real but survivable downgrade rather
 * than a no-op: without the map the table is lit only by `ThemedLighting`'s
 * ambient/directional/point lights, and metallic dice lose roughly 30-38% of
 * their body brightness because most of a metal's diffuse response comes from
 * the environment. Hue, speculars and numeral contrast all survive, so the
 * table stays readable and playable — which is the trade we want against a
 * splash that never leaves.
 *
 * `resetKey` is constant on purpose. The URL never changes, and re-mounting a
 * request that just failed on every re-render would be worse than the dimmer
 * lighting; the map is retried on the next page load.
 */
function ThemedEnvironmentMap() {
  return (
    <SceneAssetErrorBoundary resetKey={TABLE_ENVIRONMENT_MAP_URL} fallback={null}>
      <Suspense fallback={null}>
        <Environment files={TABLE_ENVIRONMENT_MAP_URL} />
      </Suspense>
    </SceneAssetErrorBoundary>
  )
}

/**
 * Renders multiplayer dice with interpolation (no physics).
 * Used inside Canvas when mode === 'multiplayer'.
 */
function MultiplayerDiceRenderer({ renderDeviceTier, tRef }: { renderDeviceTier: RenderDeviceTier; tRef: MutableRefObject<number> }) {
  const dice = useMultiplayerStore((s) => s.dice)
  const players = useMultiplayerStore((s) => s.players)
  const localPlayerId = useMultiplayerStore((s) => s.localPlayerId)
  const { onPointerDown } = useMultiplayerDrag()

  return (
    <>
      {Array.from(dice.values()).map((die) => (
        <MultiplayerDie
          key={die.id}
          dieId={die.id}
          diceType={die.diceType}
          color={players.get(die.ownerId)?.color ?? '#ffffff'}
          presentation={die.presentation}
          tRef={tRef}
          isOwnedByLocalPlayer={die.ownerId === localPlayerId}
          renderDeviceTier={renderDeviceTier}
          onDragStart={onPointerDown}
        />
      ))}
    </>
  )
}

/** Dice and responsive grass consume the same pre-frame interpolation clock. */
function RoomVisuals({ renderDeviceTier, recipe, quality }: {
  renderDeviceTier: RenderDeviceTier
  recipe: EnvironmentSceneRecipe | undefined
  quality: EnvironmentQuality
}) {
  const tRef = useSnapshotInterpolation()
  return (
    <>
      <MultiplayerCamera />
      <HudFade />
      {recipe ? <SceneEnvironment recipe={recipe} quality={quality} tRef={tRef} /> : <MultiplayerArena />}
      <MultiplayerDiceRenderer renderDeviceTier={renderDeviceTier} tRef={tRef} />
    </>
  )
}

function MultiplayerCamera() {
  const { camera, size, invalidate } = useThree()
  const engineConfig = useEngineConfig()
  const viewRotation = useUIStore(s => s.viewRotation)
  const solo = useMultiplayerStore(state => state.serverUrl === SOLO_WORKER_SERVER_URL)

  useLayoutEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return
    frameTable(camera, engineConfig, boxRotation(viewRotation, engineConfig, size, solo), size)
    invalidate()
  }, [camera, size, engineConfig, viewRotation, solo, invalidate])

  return null
}

/**
 * Main 3D scene content — must be rendered inside a DiceBackendProvider.
 *
 * All dice play (solo and multiplayer) flows through the room backend: dice are
 * rendered as positioned meshes driven by snapshot interpolation, never local
 * `<Physics>` bodies. The server (native for multiplayer, the in-browser WASM
 * room worker for solo) owns physics and face detection.
 *
 * CRITICAL ARCHITECTURE:
 * - The Canvas must NEVER re-render due to UI state changes
 * - UI state (settledDice, rollHistory) is in Zustand store
 * - Only UI components subscribe to store, not the Scene component
 */
interface SceneProps {
  onReady?: () => void
  openInvite?: boolean
  onLeaveRoom?: () => void
}

/**
 * Fires `onReady` on the first frame the renderer actually draws — the signal
 * that lets the startup splash uncover the table (`StartupGate`).
 *
 * MUST stay outside the scene-content `Suspense` boundary below. `<Canvas>`
 * renders its children inside ONE boundary of its own, so a sibling that
 * suspends on an asset also unmounts this subscriber and the splash waits on
 * that asset instead of on the renderer (issue #210). Keeping the signal above
 * a boundary that owns everything else makes the handoff depend only on the
 * frame loop, which starts as soon as the WebGL context exists.
 */
function SceneReadySignal({ onReady }: SceneProps) {
  const didSignalRef = useRef(false)

  useFrame(() => {
    if (!onReady || didSignalRef.current) return
    didSignalRef.current = true
    onReady()
  })

  return null
}

function SceneContent({ onReady, openInvite, onLeaveRoom }: SceneProps) {
  // Get requestPermission from state context
  const { requestPermission } = useDeviceMotionState()

  // Room-authoritative dice (positioned meshes, snapshot-interpolated)
  const multiplayerDice = useMultiplayerStore((state) => state.dice)
  const localPlayerId = useMultiplayerStore((state) => state.localPlayerId)

  // Subscribe to inventory dice for reactive lookup during render
  const inventoryDice = useInventoryStore((state) => state.dice)

  // O(1) lookup map for inventory dice by id, avoiding O(n*m) .find() inside .map()
  const inventoryDiceMap = useMemo(() => {
    const map = new Map<string, InventoryDie>()
    for (const die of inventoryDice) {
      map.set(die.id, die)
    }
    return map
  }, [inventoryDice])

  // Subscribe to drag store
  const setOnDiceDelete = useDragStore((state) => state.setOnDiceDelete)

  // UI state
  const { isUIVisible, toggleUIVisibility, motionMode, toggleMotionMode } = useUIStore()
  const { currentTheme } = useTheme()
  const environmentTheme = useEnvironmentTheme()
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [coarsePointer, setCoarsePointer] = useState(() => window.matchMedia('(pointer: coarse)').matches)
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const pointer = window.matchMedia('(pointer: coarse)')
    const update = () => {
      setReducedMotion(motion.matches)
      setCoarsePointer(pointer.matches)
    }
    motion.addEventListener('change', update)
    pointer.addEventListener('change', update)
    return () => {
      motion.removeEventListener('change', update)
      pointer.removeEventListener('change', update)
    }
  }, [])
  const [isDiceManagerOpen, setIsDiceManagerOpen] = useState(false)
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [rollSurface, setRollSurface] = useState<SavedRoll | 'library' | 'new' | null>(null)
  const [isInventoryOpen, setIsInventoryOpen] = useState(false)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [isShopOpen, setIsShopOpen] = useState(false)
  const [roomAction, setRoomAction] = useState<RoomAction | null>(openInvite ? 'invite' : null)
  const [inspectedInventoryDieId, setInspectedInventoryDieId] = useState<string | null>(null)
  const [renderDeviceTier, setRenderDeviceTier] = useState<RenderDeviceTier>(() => getRenderDeviceTierOverride() ?? 'low')
  const [showRenderLodDebug, setShowRenderLodDebug] = useState(false)
  const detectedRenderDeviceTierRef = useRef<RenderDeviceTier | null>(null)
  const railBeforeOverlayRef = useRef(false)

  // Detect if mobile. Resolved synchronously on the first render, not in the
  // effect below: the dock loses a slot when the motion toggle is absent, so a
  // `false` first paint would lay a phone out as desktop and then reflow the
  // whole dock when the effect landed.
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  )
  useEffect(() => {
    let isCancelled = false

    const checkMobile = () => {
      const nextIsMobile = window.innerWidth < 768
      const tierOverride = getRenderDeviceTierOverride()
      setIsMobile(nextIsMobile)
      setRenderDeviceTier(tierOverride ?? detectedRenderDeviceTierRef.current ?? resolveRenderDeviceTier({
        isMobile: nextIsMobile,
        viewportWidth: window.innerWidth,
        devicePixelRatio: window.devicePixelRatio,
      }))
      setShowRenderLodDebug(isRenderLodDebugEnabled())
    }

    checkMobile()
    detectRenderDeviceTier().then((detectedTier) => {
      if (!isCancelled) {
        detectedRenderDeviceTierRef.current = detectedTier
        setRenderDeviceTier(getRenderDeviceTierOverride() ?? detectedTier)
      }
    })

    window.addEventListener('resize', checkMobile)
    return () => {
      isCancelled = true
      window.removeEventListener('resize', checkMobile)
    }
  }, [])


  // No inventory seeding on first load: an empty collection is the default, and
  // basic dice (`lib/basicDice.ts`) are the playable floor.

  // Get the active backend — always provided by SoloRoom / MultiplayerRoom
  const activeBackend = useDiceBackend()
  const isMultiplayer = activeBackend.mode === 'multiplayer'

  // THE economy gate for the table UI. Both the HUD entry point and the panel
  // mount hang off this one predicate, so there is exactly one way in.
  // Un-flagged players (and every guest) get a clean tabletop dice roller with
  // no shop button, no wallet, no banners, no pass — see
  // `src/hooks/useEconomyAccess.ts`. Gating the button alone would not be
  // enough: `ShopPanel` owns the whole economy subtree and would still be
  // mountable through `isShopOpen`.
  const economyAccess = useEconomyAccess()
  const showShop = economyAccess && (isPaymentsEnabled() || STANDARD_ROLL_CONVERSION_AVAILABLE)

  // Delegate add/remove/clear through the active room backend
  const handleAddDice = useCallback(
    (type: string, specificInventoryDieId?: string) => {
      if (specificInventoryDieId !== undefined) {
        activeBackend.addDie(type as DiceShape, specificInventoryDieId)
      } else {
        activeBackend.addStandardDie(type as DiceShape)
      }
    },
    [activeBackend]
  )

  const tableDice = useMemo<TableDieSummary[]>(() => {
    return Array.from(multiplayerDice.values())
      .filter((die) => !localPlayerId || die.ownerId === localPlayerId)
      .map(toTableDie)
  }, [localPlayerId, multiplayerDice])
  const inspectedInventoryDie = inspectedInventoryDieId
    ? inventoryDiceMap.get(inspectedInventoryDieId)
    : undefined

  const handleToggleMotion = useCallback(async () => {
    if (!motionMode) {
      // Enabling motion mode - request permission first
      console.log('Requesting device motion permission...')
      await requestPermission()
    }
    // Toggle the mode
    toggleMotionMode()
  }, [motionMode, requestPermission, toggleMotionMode])

  // Register delete callback with drag store
  useEffect(() => {
    setOnDiceDelete(activeBackend.removeDie)
    return () => setOnDiceDelete(undefined)
  }, [setOnDiceDelete, activeBackend.removeDie])

  // Hiding the HUD is a structural state, not an animation preference. Closing
  // transient chrome prevents reduced-motion users from retaining controls
  // that are visually supposed to collapse to the total and the eye button.
  useEffect(() => {
    if (isUIVisible) return
    setIsDiceManagerOpen(false)
    setIsHistoryOpen(false)
    setRollSurface(null)
    setIsInventoryOpen(false)
    setIsSettingsOpen(false)
    setIsShopOpen(false)
    setRoomAction(null)
    setInspectedInventoryDieId(null)
    railBeforeOverlayRef.current = false
  }, [isUIVisible])

  // Losing economy access (sign-out, or an operator disabling the flag) must
  // not strand `isShopOpen` set: the panel unmounts, but the stale flag would
  // keep `isOverlayOpen` true and suppress the HUD with nothing on screen.
  useEffect(() => {
    if (economyAccess) return
    setIsShopOpen(false)
  }, [economyAccess])

  // Any overlay that owns the screen (full-screen shop, bottom sheets, the
  // settings flyout, the hero inspector). While one is open the HUD must not
  // paint over it or steal its taps.
  const isOverlayOpen =
    isShopOpen ||
    isSettingsOpen ||
    isInventoryOpen ||
    isHistoryOpen ||
    rollSurface !== null ||
    roomAction !== null ||
    inspectedInventoryDieId !== null

  // Auto-close the dice toolbar rail while an overlay owns the screen, and
  // restore it afterwards so the player's rail state survives the round trip.
  useEffect(() => {
    if (isOverlayOpen) {
      setIsDiceManagerOpen(open => {
        railBeforeOverlayRef.current = open
        return false
      })
      return
    }
    if (railBeforeOverlayRef.current) {
      railBeforeOverlayRef.current = false
      setIsDiceManagerOpen(true)
    }
  }, [isOverlayOpen])

  const environmentRecipe = environmentTheme.environment.scene
  const environmentQuality = useMemo(() => resolveEnvironmentQuality({
    deviceTier: renderDeviceTier,
    compactViewport: isMobile,
    coarsePointer,
    reducedMotion,
  }), [renderDeviceTier, isMobile, coarsePointer, reducedMotion])

  const content = (
    <>
      <span
        className="pointer-events-none absolute h-px w-px overflow-hidden"
        aria-hidden="true"
        data-environment-kind={environmentRecipe?.kind ?? 'classic'}
        data-environment-tier={environmentQuality.tier}
        data-environment-motion={environmentQuality.animate ? 'animated' : 'static'}
      />
      <Canvas
        shadows
        gl={{ antialias: true, alpha: false }}
        dpr={[1, environmentRecipe ? environmentQuality.maxDpr : 2]}
        camera={{
          position: [0, 15, 0],
          fov: 40
        }}
        // Enable pointer events for touch and mouse
        // This ensures pointer events reach the mesh components
        style={{
          touchAction: 'none',
          width: '100%',
          height: '100%',
          display: 'block',
          position: 'absolute',
          top: 0,
          left: 0
        }}
      >
        {/* Outside the boundary below on purpose — see SceneReadySignal. */}
        <SceneReadySignal onReady={onReady} />
        <WorldBloom environmentRecipe={environmentRecipe} environmentQuality={environmentQuality} />
        {/* Camera already configured via Canvas props */}

        {/* Backstop boundary for the scene's assets. Each loader already owns a
            nearer `Suspense` + `SceneAssetErrorBoundary` pair (the dice GLBs in
            `MultiplayerDie`, the HDR map in `ThemedEnvironmentMap`), so this one
            should never actually catch a suspend. It exists so that if a future
            child DOES load an asset unguarded, it stalls only the scene content
            — never the ready signal above it, and never the whole app through
            `<Canvas>`'s own boundary, which re-throws into the DOM tree. */}
        <Suspense fallback={null}>
          {/* Themed Background */}
          <ThemedBackground />

          {/* Themed Lighting */}
          <ThemedLighting quality={environmentRecipe ? environmentQuality : undefined} />

          {/* Room dice: positioned meshes driven by snapshot interpolation. */}
          <RoomVisuals renderDeviceTier={renderDeviceTier} recipe={environmentRecipe} quality={environmentQuality} />
          <MultiplayerMotionController />

          {/* Performance monitoring */}
          <PerformanceOverlay />
        </Suspense>
      </Canvas>

      <TableHud
        isUIVisible={isUIVisible}
        isOverlayOpen={isOverlayOpen}
        // A phone on its side is wider than the mobile breakpoint, and must
        // still be able to switch this off.
        hasMotion={isMobile || coarsePointer}
        motionMode={motionMode}
        showShop={showShop}
        isDiceManagerOpen={isDiceManagerOpen}
        // Roll is reentrant; the backend supersedes any pending wave observer.
        canRoll={tableDice.length > 0}
        onToggleUIVisibility={toggleUIVisibility}
        onOpenDiceManager={() => setIsDiceManagerOpen(!isDiceManagerOpen)}
        onOpenSavedRolls={() => setRollSurface('library')}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onRoomAction={setRoomAction}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenShop={() => setIsShopOpen(true)}
        onRotateView={() => useUIStore.getState().rotateViewCW()}
        onToggleMotion={handleToggleMotion}
        // Called, not passed by reference: the HUD button ends up as a DOM
        // `onClick`, which would otherwise hand the click event in as the
        // saved-roll name (#244). A HUD roll is anonymous by definition.
        onRoll={() => activeBackend.roll()}
        onStartRoll={() => setRollSurface('new')}
        onAddDice={handleAddDice}
        onClearAllDice={activeBackend.clearAll}
        onOpenInventory={() => {
          setIsInventoryOpen(true)
          setIsDiceManagerOpen(false)
        }}
      >
        <ResultDisplay tableDice={tableDice} onEdit={setRollSurface} railOpen={isDiceManagerOpen} totalOnly={!isUIVisible}>
          {isMultiplayer && <RoomNotices />}
          <RoomMotionHint />
        </ResultDisplay>
      </TableHud>

      {isUIVisible && (
        <>
          <RenderLodDebugOverlay
            isVisible={showRenderLodDebug}
            deviceTier={renderDeviceTier}
            tableDiceCount={useMultiplayerStore.getState().dice.size}
            isMultiplayer={isMultiplayer}
          />

          <HistoryPanel
            isOpen={isHistoryOpen}
            onClose={() => setIsHistoryOpen(false)}
          />

          <SavedRollsPanel
            isOpen={rollSurface !== null}
            result={rollSurface && rollSurface !== 'library' ? rollSurface : undefined}
            onClose={() => setRollSurface(null)}
            tableDice={tableDice}
          />

          <InventoryPanel
            isOpen={isInventoryOpen}
            onClose={() => setIsInventoryOpen(false)}
            onSpawnDie={handleAddDice}
          />

          <SettingsPanel
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
          />

          {/* Economy subtree: shop, wallet HUD, banners/pulls, odds & fairness
              modal, Stars→rolls conversion, Lunar Pass, Star bundles. Mounted
              only for accounts an operator has flagged on. */}
          {economyAccess && (
            <Suspense fallback={null}>
              <ShopPanel
                isOpen={isShopOpen}
                onClose={() => setIsShopOpen(false)}
                initialTab="banners"
                onAddDie={(type, inventoryDieId) => activeBackend.addDie(type, inventoryDieId)}
                tableDiceCount={multiplayerDice.size}
                deviceTier={renderDeviceTier}
              />
            </Suspense>
          )}

          {inspectedInventoryDie && (
            <HeroDieInspector
              die={inspectedInventoryDie}
              theme={currentTheme}
              onClose={() => setInspectedInventoryDieId(null)}
              onSpawn={() => {
                handleAddDice(inspectedInventoryDie.type, inspectedInventoryDie.id)
                setInspectedInventoryDieId(null)
              }}
            />
          )}

          <SoloRoomControls
            active={roomAction === 'rooms'}
            onClose={() => setRoomAction(null)}
          />
          <PlayerPanel
            isOpen={roomAction === 'players' || roomAction === 'invite'}
            view={roomAction === 'invite' ? 'invite' : 'players'}
            onClose={() => setRoomAction(null)}
            onLeave={onLeaveRoom}
          />
        </>
      )}
    </>
  )

  return content
}

/**
 * Scene entry point. Must be rendered inside a DiceBackendProvider — SoloRoom
 * (WASM worker room) and MultiplayerRoom (network room) each supply their own
 * room backend before mounting Scene.
 */
export default SceneContent
