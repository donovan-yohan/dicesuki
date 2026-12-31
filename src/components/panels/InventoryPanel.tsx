/**
 * Inventory Panel
 *
 * Main panel for viewing and managing the player's dice collection.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useInventoryStore } from '../../store/useInventoryStore'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { getRarityColor } from '../../lib/rarityColor'
import { RarityLabel } from '../icons/RarityLabel'
import { INVENTORY_DICE_SHAPES, type DiceShape } from '../../types/diceShape'
import type { DieRarity, InventoryDie } from '../../types/inventory'
import { useTheme } from '../../contexts/ThemeContext'
import type { Theme } from '../../themes/tokens'
import { BottomSheet } from './BottomSheet'
import { HeroDieInspector } from './HeroDieInspector'
import { SharedInventoryDicePreviewCanvas } from './SharedInventoryDicePreviewCanvas'

interface InventoryPanelProps {
  isOpen: boolean
  onClose: () => void
  onSpawnDie?: (dieType: string, inventoryDieId?: string) => void
  now?: () => number
}

type StatusFilter = 'all' | 'favorites' | 'recent'
type SortOption = 'date' | 'name' | 'rarity' | 'set' | 'rolls'

const DICE_SHAPES = INVENTORY_DICE_SHAPES
const RARITY_DISPLAY: DieRarity[] = ['mythic', 'legendary', 'epic', 'rare', 'uncommon', 'common']
const VISIBLE_DICE_BATCH_SIZE = 24
const RECENT_ROLL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
const RECENT_FIRST_COPY_WINDOW_MS = 24 * 60 * 60 * 1000
const rarityOrder: Record<DieRarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
  mythic: 5,
}

export function InventoryPanel({
  isOpen,
  onClose,
  onSpawnDie,
  now = Date.now,
}: InventoryPanelProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [shapeFilter, setShapeFilter] = useState<'all' | DiceShape>('all')
  const [rarityFilter, setRarityFilter] = useState<'all' | DieRarity>('all')
  const [setFilter, setSetFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortBy, setSortBy] = useState<SortOption>('date')
  const [visibleCount, setVisibleCount] = useState(VISIBLE_DICE_BATCH_SIZE)
  const [selectedDie, setSelectedDie] = useState<InventoryDie | null>(null)
  const [hasHydratedInventory, setHasHydratedInventory] = useState(() => (
    useInventoryStore.persist.hasHydrated()
  ))
  const previewHostRef = useRef<HTMLDivElement>(null)
  const previewSlotRefs = useRef<Map<string, HTMLElement>>(new Map())

  const { currentTheme } = useTheme()
  const dice = useInventoryStore(state => state.dice)
  const serverCopiesActive = useInventoryStore(state => state.serverCopiesActive)
  const removeAllDevDice = useInventoryStore(state => state.removeAllDevDice)

  // Inventory dice currently on the local player's table (spawned or in-flight), so
  // a card can show "Added" + a disabled button instead of "Add". Selected as raw
  // pieces and memoized into a Set so the reference is stable across renders.
  const tableDice = useMultiplayerStore((s) => s.dice)
  const pendingInventoryDieIds = useMultiplayerStore((s) => s.pendingInventoryDieIds)
  const localPlayerId = useMultiplayerStore((s) => s.localPlayerId)
  const onTableInventoryIds = useMemo(() => {
    const ids = new Set<string>(pendingInventoryDieIds)
    for (const die of tableDice.values()) {
      const invId = die.presentation?.inventoryDieId
      if (invId && (!localPlayerId || die.ownerId === localPlayerId)) ids.add(invId)
    }
    return ids
  }, [tableDice, pendingInventoryDieIds, localPlayerId])
  const devDice = useMemo(() => dice.filter(die => die.isDev), [dice])
  const hasDevDice = devDice.length > 0
  const liveCopyCountsByCatalogItem = useMemo(() => {
    const counts = new Map<string, number>()
    if (!serverCopiesActive) return counts
    for (const die of dice) {
      const itemId = die.catalogRef?.itemId
      if (itemId) counts.set(itemId, (counts.get(itemId) ?? 0) + 1)
    }
    return counts
  }, [dice, serverCopiesActive])
  const currentTime = now()

  const availableSets = useMemo(() => {
    return Array.from(new Set(dice.map(die => die.setId))).sort((a, b) => a.localeCompare(b))
  }, [dice])

  const availableTags = useMemo(() => {
    return Array.from(new Set(dice.flatMap(die => die.tags ?? []))).sort((a, b) => a.localeCompare(b))
  }, [dice])

  const favoriteCount = useMemo(() => dice.filter(die => die.isFavorite).length, [dice])
  const recentCount = useMemo(() => dice.filter(die => isRecentlyRolled(die)).length, [dice])

  const filteredDice = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()

    return dice
      .filter(die => {
        if (statusFilter === 'favorites' && !die.isFavorite) return false
        if (statusFilter === 'recent' && !isRecentlyRolled(die)) return false
        if (shapeFilter !== 'all' && die.type !== shapeFilter) return false
        if (rarityFilter !== 'all' && die.rarity !== rarityFilter) return false
        if (setFilter !== 'all' && die.setId !== setFilter) return false
        if (tagFilter !== 'all' && !(die.tags ?? []).includes(tagFilter)) return false

        if (!query) return true

        return [
          die.name,
          die.type,
          die.setId,
          die.rarity,
          die.description ?? '',
          die.id,
          ...(die.tags ?? []),
        ].some(value => value.toLowerCase().includes(query))
      })
      .sort((a, b) => sortInventoryDice(a, b, sortBy))
  }, [dice, rarityFilter, searchQuery, setFilter, shapeFilter, sortBy, statusFilter, tagFilter])

  const visibleDice = useMemo(() => {
    return filteredDice.slice(0, visibleCount)
  }, [filteredDice, visibleCount])
  const proceduralPreviewDice = useMemo(
    () => visibleDice.filter(die => !die.customAsset?.thumbnailUrl),
    [visibleDice],
  )
  const selectedInventoryDie = useMemo(() => {
    if (!selectedDie) return null
    return dice.find(die => die.id === selectedDie.id) ?? null
  }, [dice, selectedDie])

  const hasMoreDice = visibleDice.length < filteredDice.length
  const hasActiveFilters =
    statusFilter !== 'all' ||
    shapeFilter !== 'all' ||
    rarityFilter !== 'all' ||
    setFilter !== 'all' ||
    tagFilter !== 'all' ||
    searchQuery.trim().length > 0

  useEffect(() => {
    setVisibleCount(VISIBLE_DICE_BATCH_SIZE)
  }, [rarityFilter, searchQuery, setFilter, shapeFilter, sortBy, statusFilter, tagFilter])

  useEffect(() => {
    const unsubscribe = useInventoryStore.persist.onFinishHydration(() => {
      setHasHydratedInventory(true)
    })

    setHasHydratedInventory(useInventoryStore.persist.hasHydrated())

    return unsubscribe
  }, [])

  useEffect(() => {
    if (selectedDie && !selectedInventoryDie) {
      setSelectedDie(null)
    }
  }, [selectedDie, selectedInventoryDie])

  const handleRemoveDevDice = async () => {
    if (confirm(`Remove all ${devDice.length} dev/test dice?`)) {
      await removeAllDevDice()
    }
  }

  const clearFilters = () => {
    setStatusFilter('all')
    setShapeFilter('all')
    setRarityFilter('all')
    setSetFilter('all')
    setTagFilter('all')
    setSearchQuery('')
  }

  const handleSpawnDie = (die: InventoryDie) => {
    onSpawnDie?.(die.type, die.id)
  }

  const registerPreviewSlot = useCallback((dieId: string, element: HTMLElement | null) => {
    if (element) {
      previewSlotRefs.current.set(dieId, element)
    } else {
      previewSlotRefs.current.delete(dieId)
    }
  }, [])

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Dice Collection">
      <div className="space-y-5 pb-52 md:pb-0">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-theme-text-secondary">
            {dice.length} {dice.length === 1 ? 'owned die' : 'owned dice'} · {filteredDice.length} matching
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {hasDevDice && (
              <button type="button" onClick={handleRemoveDevDice} className="ds-button ds-compact">
                Remove Dev Dice ({devDice.length})
              </button>
            )}
            {hasActiveFilters && (
              <button type="button" onClick={clearFilters} className="ds-button ds-compact">Clear Filters</button>
            )}
          </div>
        </header>

        <div className="ds-menus">
          <label className="col-span-full">
            <span className="ds-label">Search</span>
            <input
              type="text"
              placeholder="Name, set, tag, or id"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              className="ds-field"
            />
          </label>

          <FilterSelect
            label="Shape"
            value={shapeFilter}
            onChange={(value) => setShapeFilter(value as 'all' | DiceShape)}
            ariaLabel="Filter by shape"
          >
            <option value="all">All Shapes</option>
            {DICE_SHAPES.map(shape => (
              <option key={shape} value={shape}>{shape.toUpperCase()}</option>
            ))}
          </FilterSelect>

          <FilterSelect
            label="Rarity"
            value={rarityFilter}
            onChange={(value) => setRarityFilter(value as 'all' | DieRarity)}
            ariaLabel="Filter by rarity"
          >
            <option value="all">All Rarities</option>
            {RARITY_DISPLAY.map(rarity => (
              <option key={rarity} value={rarity}>{capitalize(rarity)}</option>
            ))}
          </FilterSelect>

          <FilterSelect
            label="Set"
            value={setFilter}
            onChange={setSetFilter}
            ariaLabel="Filter by set"
          >
            <option value="all">All Sets</option>
            {availableSets.map(setId => (
              <option key={setId} value={setId}>{setId}</option>
            ))}
          </FilterSelect>

          <FilterSelect
            label="Tag"
            value={tagFilter}
            onChange={setTagFilter}
            ariaLabel="Filter by tag"
          >
            <option value="all">All Tags</option>
            {availableTags.map(tag => (
              <option key={tag} value={tag}>{tag}</option>
            ))}
          </FilterSelect>

          <FilterSelect
            label="Sort"
            value={sortBy}
            onChange={(value) => setSortBy(value as SortOption)}
            ariaLabel="Sort dice"
          >
            <option value="date">Newest</option>
            <option value="name">Name</option>
            <option value="rarity">Rarity</option>
            <option value="set">Set</option>
            <option value="rolls">Most Rolled</option>
          </FilterSelect>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Inventory quick filters">
          <StatusButton
            label="All"
            count={dice.length}
            active={statusFilter === 'all'}
            onClick={() => setStatusFilter('all')}
          />
          <StatusButton
            label="Favorites"
            count={favoriteCount}
            active={statusFilter === 'favorites'}
            onClick={() => setStatusFilter('favorites')}
          />
          <StatusButton
            label="Recent"
            count={recentCount}
            active={statusFilter === 'recent'}
            onClick={() => setStatusFilter('recent')}
          />
        </div>

        {!hasHydratedInventory ? (
          <EmptyState
            title="Loading Dice"
            description="Restoring your dice collection."
          />
        ) : dice.length === 0 ? (
          <EmptyState
            title="No Dice Yet"
            description="Your dice collection will appear here after you acquire dice."
          />
        ) : filteredDice.length === 0 ? (
          <EmptyState
            title="No Matching Dice"
            description="Adjust filters or search to find another die."
            action={hasActiveFilters ? <button type="button" onClick={clearFilters} className="ds-button ds-primary mt-4">Clear Filters</button> : null}
          />
        ) : (
          <section className="space-y-4" aria-label="Inventory dice grid">
            <p className="text-sm text-theme-text-secondary">
              Showing {visibleDice.length} of {filteredDice.length} dice
            </p>

            <div ref={previewHostRef} className="relative">
              {proceduralPreviewDice.length > 0 && (
                <SharedInventoryDicePreviewCanvas
                  dice={proceduralPreviewDice}
                  hostRef={previewHostRef}
                  slotRefs={previewSlotRefs}
                />
              )}
              <div className="relative grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                {visibleDice.map(die => (
                  <InventoryDieCard
                    key={die.id}
                    die={die}
                    theme={currentTheme}
                    onSelect={() => setSelectedDie(die)}
                    onSpawn={onSpawnDie ? () => handleSpawnDie(die) : undefined}
                    isOnTable={onTableInventoryIds.has(die.id)}
                    registerPreviewSlot={registerPreviewSlot}
                    liveCopyCount={
                      serverCopiesActive && die.catalogRef
                        ? liveCopyCountsByCatalogItem.get(die.catalogRef.itemId) ?? 1
                        : 1
                    }
                    showRecentFirstCopy={
                      serverCopiesActive &&
                      die.serverCopyMetadata?.isFirstCopy === true &&
                      currentTime >= die.acquiredAt &&
                      currentTime - die.acquiredAt <= RECENT_FIRST_COPY_WINDOW_MS
                    }
                  />
                ))}
              </div>
            </div>

            {hasMoreDice && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount(count => count + VISIBLE_DICE_BATCH_SIZE)}
                  className="ds-button"
                >
                  Show {Math.min(VISIBLE_DICE_BATCH_SIZE, filteredDice.length - visibleDice.length)} More
                </button>
              </div>
            )}
          </section>
        )}
      </div>

      {selectedInventoryDie && (
        <HeroDieInspector
          die={selectedInventoryDie}
          theme={currentTheme}
          onClose={() => setSelectedDie(null)}
          onSpawn={onSpawnDie ? () => {
            handleSpawnDie(selectedInventoryDie)
            setSelectedDie(null)
            onClose()
          } : undefined}
        />
      )}
    </BottomSheet>
  )
}

interface FilterSelectProps {
  label: string
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  children: ReactNode
}

function FilterSelect({ label, value, onChange, ariaLabel, children }: FilterSelectProps) {
  return (
    <label className="min-w-0">
      <span className="ds-label">{label}</span>
      <select aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} className="ds-field">
        {children}
      </select>
    </label>
  )
}

interface StatusButtonProps {
  label: string
  count: number
  active: boolean
  onClick: () => void
}

function StatusButton({ label, count, active, onClick }: StatusButtonProps) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={`ds-button shrink-0 ${active ? 'ds-light' : ''}`}>
      {label} <span>({count})</span>
    </button>
  )
}

interface InventoryDieCardProps {
  die: InventoryDie
  theme: Theme
  onSelect: () => void
  onSpawn?: () => void
  isOnTable?: boolean
  registerPreviewSlot: (dieId: string, element: HTMLElement | null) => void
  liveCopyCount?: number
  showRecentFirstCopy?: boolean
}

const InventoryDieCard = memo(function InventoryDieCard({
  die,
  theme,
  onSelect,
  onSpawn,
  isOnTable = false,
  registerPreviewSlot,
  liveCopyCount = 1,
  showRecentFirstCopy = false,
}: InventoryDieCardProps) {
  const rarityColor = getRarityColor(die.rarity, theme)

  return (
    <article className="ds-panel overflow-hidden scroll-mb-56 md:scroll-mb-0" style={{ borderColor: rarityColor }}>
      <button
        type="button"
        onClick={onSelect}
        className="block w-full scroll-mb-56 p-3 text-left md:scroll-mb-0"
        aria-label={`Inspect ${die.name}`}
      >
        <div className="relative aspect-square w-full overflow-hidden rounded-md bg-theme-bg">
          {die.customAsset?.thumbnailUrl ? (
            <img
              src={die.customAsset.thumbnailUrl}
              alt={`${die.name} preview`}
              loading="lazy"
              decoding="async"
              className="absolute inset-0 h-full w-full object-cover"
              data-testid="dice-thumbnail"
            />
          ) : (
            <div
              ref={(element) => registerPreviewSlot(die.id, element)}
              data-testid="dice-preview"
              data-preview-id={die.id}
              role="img"
              aria-label={`${die.name} 3D preview`}
              className="absolute inset-0"
            />
          )}
          <div className="absolute left-2 top-2 z-20 flex gap-1">
            {die.isFavorite && <span className="ds-chip">Fav</span>}
            {die.isLocked && <span className="ds-chip">Lock</span>}
          </div>
          <div className="absolute right-2 top-2 z-20 flex flex-col items-end gap-1">
            {die.isDev && <span className="ds-chip">DEV</span>}
            {liveCopyCount > 1 && <span className="ds-chip" aria-label={`${liveCopyCount} live copies`}>×{liveCopyCount}</span>}
            {showRecentFirstCopy && <span className="ds-chip bg-theme-accent text-theme-on-accent" aria-label="New first copy">New first</span>}
          </div>
        </div>

        <div className="mt-3 min-h-[86px]">
          <div className="truncate text-sm font-bold">{die.name}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-theme-text-secondary">
            <span>{die.type.toUpperCase()}</span>
            <span aria-hidden="true">·</span>
            <RarityLabel rarity={die.rarity} color={rarityColor} />
          </div>
          <div className="mt-1 truncate text-xs text-theme-text-muted">{die.setId}</div>
          {die.tags && die.tags.length > 0 && (
            <div className="mt-2 flex min-h-[20px] flex-wrap gap-1">
              {die.tags.slice(0, 2).map(tag => <span key={tag} className="ds-chip">{tag}</span>)}
            </div>
          )}
        </div>
      </button>

      {onSpawn && (
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={isOnTable ? undefined : onSpawn}
            disabled={isOnTable}
            className={`ds-button w-full ${isOnTable ? '' : 'ds-primary'}`}
            aria-label={isOnTable ? `${die.name} is on the table` : `Add ${die.name} to table`}
          >
            {isOnTable ? 'Added' : 'Add'}
          </button>
        </div>
      )}
    </article>
  )
})

interface EmptyStateProps {
  title: string
  description: string
  action?: ReactNode
}

function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="ds-inset px-4 py-12 text-center">
      <div className="text-xl font-bold">{title}</div>
      <p className="mx-auto mt-2 max-w-sm text-sm text-theme-text-secondary">{description}</p>
      {action}
    </div>
  )
}

function sortInventoryDice(a: InventoryDie, b: InventoryDie, sortBy: SortOption) {
  switch (sortBy) {
    case 'name':
      return a.name.localeCompare(b.name)
    case 'rarity':
      return rarityOrder[b.rarity] - rarityOrder[a.rarity] || b.acquiredAt - a.acquiredAt
    case 'set':
      return a.setId.localeCompare(b.setId) || a.name.localeCompare(b.name)
    case 'rolls':
      return b.stats.timesRolled - a.stats.timesRolled || b.acquiredAt - a.acquiredAt
    case 'date':
    default:
      return b.acquiredAt - a.acquiredAt
  }
}

function isRecentlyRolled(die: InventoryDie) {
  if ((die.recentRollValues?.length ?? 0) > 0) return true
  if (!die.lastRolledAt) return false
  return Date.now() - die.lastRolledAt <= RECENT_ROLL_WINDOW_MS
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
