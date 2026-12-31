import { Environment } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { Star, X } from 'lucide-react'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { useGltfDiceLoader } from '../../hooks/useGltfDiceLoader'
import { useEnvironmentTheme } from '../../hooks/useEnvironmentTheme'
import { ManagedSculptedDieVisual } from '../dice/ManagedSculptedDieVisual'
import { managedSculptedSetId } from '../../lib/managedSculptedDice'
import type { GltfDiceAsset } from '../../types/gltfDice'
import type { Group, AnimationClip } from 'three'
import { useDiceMaterials } from '../../hooks/useDiceMaterials'
import { useNestedDialog } from '../../hooks/useNestedDialog'
import { getFaceRendererForShape } from '../../lib/faceRenderers'
import { createDiceGeometry } from '../../lib/geometries'
import { prepareGeometryForTexturing } from '../../lib/geometryTexturing'
import { getRarityColor } from '../../lib/rarityColor'
import {
  resolveDiceRenderLod,
  resolveRenderDeviceTier,
  type DiceRenderLodPolicy,
  type RenderDeviceTier,
} from '../../lib/renderLod'
import { HERO_ENVIRONMENT_MAP_URL } from '../../config/environmentMaps'
import { SceneAssetErrorBoundary } from '../SceneAssetErrorBoundary'
import { RarityLabel } from '../icons/RarityLabel'
import { useInventoryStore } from '../../store/useInventoryStore'
import type { InventoryDie } from '../../types/inventory'
import type { Theme } from '../../themes/tokens'

/** Static tilt applied to the previewed die so faces read clearly. */
const HERO_DIE_ROTATION: [number, number, number] = [0.45, 0.6, 0.2]

interface HeroDieInspectorProps {
  die: InventoryDie
  theme: Theme
  onClose: () => void
  onSpawn?: () => void
}

export function HeroDieInspector({ die, theme, onClose, onSpawn }: HeroDieInspectorProps) {
  const [name, setName] = useState(die.name)
  const [description, setDescription] = useState(die.description ?? '')
  const [tagsText, setTagsText] = useState((die.tags ?? []).join(', '))
  const [deviceTier, setDeviceTier] = useState<RenderDeviceTier>('high')
  const { renameDie, toggleFavorite, updateDie } = useInventoryStore()
  const rarityColor = getRarityColor(die.rarity, theme)
  // This dialog is opened from INSIDE the inventory's BottomSheet, which yields
  // Escape and its focus trap the moment a nested `aria-modal` dialog mounts.
  // Declaring `aria-modal` without handling either left Escape dead and let Tab
  // walk out onto the HUD behind the sheet; `useNestedDialog` is the other half
  // of that contract.
  const { dialogRef, onKeyDown, backdropProps } = useNestedDialog<HTMLDivElement>(onClose)

  useEffect(() => {
    setName(die.name)
    setDescription(die.description ?? '')
    setTagsText((die.tags ?? []).join(', '))
  }, [die.description, die.id, die.name, die.tags])

  useEffect(() => {
    setDeviceTier(resolveRenderDeviceTier({
      isMobile: window.innerWidth < 768,
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
    }))
  }, [])

  const heroLod = useMemo(() => resolveDiceRenderLod({
    context: 'hero',
    deviceTier,
    isFocused: true,
    isVisible: true,
  }), [deviceTier])

  const handleSave = () => {
    const nextName = name.trim()
    if (!nextName) return

    renameDie(die.id, nextName)
    updateDie(die.id, {
      description: description.trim() || undefined,
      tags: parseTags(tagsText),
    })
  }

  return (
    <div className="ds-scrim fixed inset-0 z-[70] flex items-center justify-center p-3" {...backdropProps}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${die.name} inspector`}
        tabIndex={-1}
        data-testid="hero-die-inspector"
        className="theme-panel ds-panel max-h-[92vh] w-full max-w-5xl overflow-y-auto p-4 md:p-5"
        style={{ borderColor: rarityColor }}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <header className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="ds-title [overflow-wrap:anywhere]">{die.name}</h3>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-theme-text-secondary">
              <RarityLabel rarity={die.rarity} color={rarityColor} />
              {die.type.toUpperCase()} · {die.setId}
            </p>
          </div>
          <button type="button" onClick={onClose} className="ds-button ds-quiet p-2" aria-label="Close die inspector">
            <X />
          </button>
        </header>

        {/* The grid sits inside the scroller: as the scroller itself, its rows shrank to fit and the die covered the rest. */}
        <div className="grid gap-4 md:grid-cols-[minmax(280px,0.9fr)_minmax(320px,1fr)]">
          <HeroDieStage die={die} theme={theme} heroLod={heroLod} />

          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <DetailStat label="Rolls" value={die.stats.timesRolled.toString()} />
              <DetailStat label="Highest" value={die.stats.highestRoll?.toString() ?? '-'} />
              <DetailStat label="Source" value={die.source.replace(/_/g, ' ')} />
              <DetailStat label="LOD" value={heroLod.fidelity} />
            </dl>

            <div className="grid gap-3">
              <label>
                <span className="ds-label">Name</span>
                <input type="text" className="ds-field" value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label>
                <span className="ds-label">Tags</span>
                <input type="text" className="ds-field" value={tagsText} placeholder="combat, lucky, fire"
                  onChange={(event) => setTagsText(event.target.value)} />
              </label>
              <label>
                <span className="ds-label">Notes</span>
                <textarea className="ds-field resize-none" rows={3} value={description}
                  onChange={(event) => setDescription(event.target.value)} />
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => toggleFavorite(die.id)} aria-pressed={die.isFavorite}
                className={`ds-button ${die.isFavorite ? 'ds-light' : ''}`}>
                <Star size={18} fill={die.isFavorite ? 'currentColor' : 'none'} />
                {die.isFavorite ? 'Favorited' : 'Favorite'}
              </button>
              <button type="button" onClick={handleSave} disabled={!name.trim()} className="ds-button ds-primary">
                Save Identity
              </button>
              {onSpawn && <button type="button" onClick={onSpawn} className="ds-button">Add to Table</button>}
              <button type="button" disabled className="ds-button"
                title="Texture and model customization will plug into this inspector.">
                Customize Skin
              </button>
            </div>

            <p className="break-all text-xs text-theme-text-muted">ID: {die.id}</p>
          </div>
        </div>
      </div>
    </div>
  )
}

function HeroDieStage({
  die,
  theme,
  heroLod,
}: {
  die: InventoryDie
  theme: Theme
  heroLod: DiceRenderLodPolicy
}) {
  return (
    <div
      className="relative aspect-square min-h-[260px] overflow-hidden rounded-lg border bg-theme-bg"
      data-testid="hero-die-stage"
      data-lod={heroLod.debugLabel}
    >
      <Canvas
        camera={{ position: [0, 0, 5], fov: 38 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}
      >
        <ambientLight intensity={1.1} />
        <directionalLight position={[3, 5, 4]} intensity={2.4} castShadow />
        <directionalLight position={[-4, 2, -3]} intensity={0.8} />
        {/* Static preview — no physics. The die is a positioned mesh, matching the
            room-authoritative rendering model (issue #115). */}
        {die.customAsset ? (
          // A rejected GLB must degrade to the procedural die, not blank the
          // panel: `<Canvas>`'s own boundary re-throws into the DOM tree, where
          // nothing catches it (issue #210). `resetKey` is the model URL, so
          // picking a different die retries the load.
          <SceneAssetErrorBoundary
            resetKey={die.customAsset.modelUrl}
            fallback={<StandardHeroDie die={die} theme={theme} heroLod={heroLod} />}
          >
            <Suspense fallback={null}>
              <GltfHeroDie die={die} />
            </Suspense>
          </SceneAssetErrorBoundary>
        ) : (
          <StandardHeroDie die={die} theme={theme} heroLod={heroLod} />
        )}
        {/* Decorative image-based lighting, served from our own origin and
            precached (issue #222). Isolated on both axes like the table's map
            (`Scene.tsx`) because same-origin is not the same as infallible — a
            corrupted or evicted cache entry still rejects or hangs: its own
            `Suspense` so a slow request cannot suspend the die alongside it, and
            its own boundary so a failed one cannot blank the panel. `resetKey`
            is constant on purpose — the URL never changes, and a load that just
            failed should not be retried on every re-render. */}
        <SceneAssetErrorBoundary resetKey={HERO_ENVIRONMENT_MAP_URL} fallback={null}>
          <Suspense fallback={null}>
            <Environment files={HERO_ENVIRONMENT_MAP_URL} />
          </Suspense>
        </SceneAssetErrorBoundary>
      </Canvas>
    </div>
  )
}

/**
 * Static standard-die preview: a positioned, textured mesh (no physics body).
 */
function StandardHeroDie({
  die,
  theme,
  heroLod,
}: {
  die: InventoryDie
  theme: Theme
  heroLod: DiceRenderLodPolicy
}) {
  const geometry = useMemo(
    () => prepareGeometryForTexturing(createDiceGeometry(die.type, 1.75), die.type),
    [die.type],
  )

  const diceMats = theme.dice.materials
  const materials = useDiceMaterials({
    shape: die.type,
    color: die.appearance.baseColor,
    roughness: diceMats.roughness,
    metalness: diceMats.metalness,
    emissiveIntensity: diceMats.emissiveIntensity,
    faceRenderer: getFaceRendererForShape(die.type),
    lodPolicy: heroLod,
  })

  return (
    <mesh
      geometry={geometry}
      material={materials}
      rotation={HERO_DIE_ROTATION}
      castShadow
      receiveShadow
    />
  )
}

/**
 * Static managed-GLB preview: the loaded scene as a positioned mesh.
 */
function GltfHeroDie({ die }: { die: InventoryDie }) {
  const asset = useMemo(
    () => ({
      id: die.customAsset?.assetId ?? die.id,
      modelUrl: die.customAsset!.modelUrl,
      metadata: die.customAsset!.metadata,
    }),
    [die],
  )

  const managed = Boolean(managedSculptedSetId(asset))
  const { scene, metadata, animations } = useGltfDiceLoader(asset, managed ? { useDraco: false } : undefined)
  const scale = metadata?.scale ?? 1.0

  if (!scene) return null
  if (managed) return <ManagedGltfHeroDie scene={scene} asset={asset} animations={animations} scale={scale} />

  return <primitive object={scene} scale={scale} rotation={HERO_DIE_ROTATION} dispose={null} />
}

/** Only the managed visual uses room lighting; personal identity and inspector layout stay independent. */
function ManagedGltfHeroDie({ scene, asset, animations, scale }: {
  scene: Group
  asset: GltfDiceAsset
  animations: AnimationClip[]
  scale: number
}) {
  const environment = useEnvironmentTheme()
  return (
    <group scale={scale} rotation={HERO_DIE_ROTATION}>
      <ManagedSculptedDieVisual scene={scene} asset={asset} animations={animations} cel={environment.environment.scene?.shading === 'cel'} response={environment.environment.scene?.kind === 'cyberpunk-alley' || environment.environment.scene?.kind === 'monster-dungeon' ? 'night' : 'original'} />
    </group>
  )
}

function DetailStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="ds-inset min-w-0 p-3">
      <dt className="text-xs text-theme-text-muted">{label}</dt>
      <dd className="mt-1 break-words font-bold capitalize">{value}</dd>
    </div>
  )
}

function parseTags(value: string) {
  return Array.from(new Set(value
    .split(',')
    .map(tag => tag.trim().toLowerCase())
    .filter(Boolean)))
}
