/**
 * Roll dice picker
 *
 * The builder assembles the ROLL; this dialog decides which physical dice fill
 * it. It is the only place owned dice are chosen, replacing the always-visible
 * "Owned Dice" grid the builder used to carry (PO decision (g), 2026-07-28).
 *
 * ## Slots, not counts
 * An entry of N dice has N SLOTS. A slot is either PINNED to one owned die or
 * left to AUTO fill — owned-first, then a basic die once the player's dice of
 * that type run out (`spawnEntry` in `src/lib/savedRollExecution.ts`). Pinning
 * never changes N: it only decides which die lands in a slot the entry already
 * had, so the room-capacity rules the builder enforces cannot move underneath
 * it. A single pin can be replaced directly. With multiple dice, the player
 * chooses which one to release first.
 *
 * ## Percentile entries
 * A d100 is a `d10tens` + `d10` pair, and no player can own a tens die — it is
 * always a plain engine die (`expandDiceEntrySpawns`). The ONES half is an
 * ordinary owned d10, so pinning IS meaningful here and is offered, with copy
 * naming which half the pin applies to.
 *
 * ## One WebGL context
 * Tiles show the same animated 3D previews as the inventory, drawn by a SINGLE
 * `SharedInventoryDicePreviewCanvas` scissored across the grid. A per-tile
 * canvas would blow the browser's WebGL context limit on a large collection.
 */

import { Check, X } from 'lucide-react'
import { DiceIcon } from '../../icons/DiceIcon'
import { getBundledGltfDiceAsset } from '../../../lib/collectibleCatalog'
import { diceLabel, namedDieLabel } from '../../../lib/rollDiceLabels'
import { STANDARD_DICE_SETS } from '../../../lib/themeDicePresentation'
import { useCallback, useId, useMemo, useRef, useState } from 'react'

import { useNestedDialog } from '../../../hooks/useNestedDialog'
import { SharedInventoryDicePreviewCanvas } from '../SharedInventoryDicePreviewCanvas'
import { isPercentileEntry } from '../../../lib/percentileRolls'
import {
  getEntrySlotSummary,
  getSpecificDieIds,
  pinDieToEntry,
  unpinDieFromEntry,
} from '../../../lib/rollSources'
import type { DiceEntry } from '../../../types/savedRolls'
import type { InventoryDie } from '../../../types/inventory'

/**
 * Tiles rendered before "Show more". Each tile drives one 3D preview in the
 * shared canvas, and every visible preview is transformed and scissor-rendered
 * every frame — an unbounded grid drops the dialog to single-digit fps on a
 * large collection. Matches `InventoryPanel`'s own batch size.
 */
const VISIBLE_DICE_BATCH_SIZE = 24

interface RollDicePickerProps {
  /** The entry being composed. */
  entry: DiceEntry
  /** How the entry reads in the builder ("6d20"), for the dialog title. */
  entryLabel: string
  /** The player's whole collection; the picker filters it to the entry's type. */
  ownedDice: readonly InventoryDie[]
  /**
   * Dice pinned by OTHER entries of the same roll. One inventory die is one
   * physical die, so a second entry claiming it would quietly spawn a basic —
   * those tiles are offered as already-spoken-for rather than pinnable.
   */
  pinnedElsewhere?: ReadonlySet<string>
  onChange: (entry: DiceEntry) => void
  onClose: (commit?: boolean) => void
}

export function RollDicePicker({
  entry,
  entryLabel,
  ownedDice,
  pinnedElsewhere,
  onChange,
  onClose,
}: RollDicePickerProps) {
  // Focus, Escape, Tab and backdrop dismissal are the contract every dialog
  // nested inside a BottomSheet owes it (see `useNestedDialog`).
  const { dialogRef, onKeyDown, backdropProps } = useNestedDialog<HTMLDivElement>(onClose)
  const previewHostRef = useRef<HTMLDivElement>(null)
  const previewSlotRefs = useRef<Map<string, HTMLElement>>(new Map())
  const [visibleCount, setVisibleCount] = useState(VISIBLE_DICE_BATCH_SIZE)
  const titleId = useId()
  const summaryId = useId()

  const isPercentile = isPercentileEntry(entry)
  const typeLabel = isPercentile ? 'D100' : entry.type.toUpperCase()
  const summary = getEntrySlotSummary(entry)
  const setName = STANDARD_DICE_SETS.find(set => set.themeId === entry.standardThemeId)?.name
  const pinnedHere = useMemo(() => new Set(getSpecificDieIds(entry)), [entry])

  // Favourites first, then most recently rolled — the same ordering the
  // inventory uses, so a die is where the player last saw it.
  const candidates = useMemo(() => {
    return ownedDice
      .filter((die) => die.type === entry.type)
      .sort((a, b) => {
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1
        return (b.lastRolledAt ?? b.acquiredAt) - (a.lastRolledAt ?? a.acquiredAt)
      })
  }, [ownedDice, entry.type])

  const visibleDice = useMemo(
    () => candidates.slice(0, visibleCount),
    [candidates, visibleCount],
  )
  const hiddenCount = candidates.length - visibleDice.length

  // Thumbnailed managed assets render as images, so only the procedural dice
  // need a 3D slot — mirroring `InventoryPanel`. Scoped to the VISIBLE batch:
  // the shared canvas builds a geometry+material entry per die it is handed,
  // so feeding it the whole collection would pay the cost the batching exists
  // to avoid.
  const proceduralPreviewDice = useMemo(
    () => visibleDice.filter((die) => !die.customAsset?.thumbnailUrl),
    [visibleDice],
  )

  const registerPreviewSlot = useCallback((dieId: string, element: HTMLElement | null) => {
    if (element) previewSlotRefs.current.set(dieId, element)
    else previewSlotRefs.current.delete(dieId)
  }, [])

  const single = summary.total === 1
  const [onlyPin] = pinnedHere
  const replaceable = single && onlyPin ? unpinDieFromEntry(entry, onlyPin) : entry
  const selectSet = (standardThemeId?: DiceEntry['standardThemeId']) => {
    onChange({ ...replaceable, standardThemeId })
  }
  const handleToggle = (die: InventoryDie, isPinned: boolean) => {
    onChange(isPinned ? unpinDieFromEntry(entry, die.id) : pinDieToEntry(replaceable, die.id))
  }

  const missing = [...pinnedHere].filter(id => !candidates.some(die => die.id === id) || pinnedElsewhere?.has(id))
  const sets = STANDARD_DICE_SETS.filter(set => !set.setId || getBundledGltfDiceAsset(`${set.setId}/${entry.type}`))

  return (
    <div
      className="ds-scrim fixed inset-0 z-[70] flex items-end justify-center lg:justify-end lg:pr-[var(--table-x)]"
      {...backdropProps}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={summaryId}
        tabIndex={-1}
        data-testid="roll-dice-picker"
        className="theme-panel ds-sheet ds-compact-sheet flex max-h-[95dvh] flex-col overflow-hidden"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h3 id={titleId} className="ds-title">
              {`Choose ${typeLabel} dice`}
            </h3>
            <p
              id={summaryId}
              data-testid="roll-dice-picker-summary"
              className="mt-0.5 text-sm"
              style={{ color: 'var(--color-text-secondary)' }}
            >
              {single ? entryLabel : candidates.length || summary.pinned ? `${entryLabel} — ${summary.pinned} pinned, ${summary.auto} ${summary.auto && setName ? setName : 'auto'}` : entryLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="ds-button ds-quiet p-2"
            aria-label="Close dice picker"
          >
            <X />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5">
          {missing.map(id => (
            <button key={id} type="button" className="ds-button ds-outline w-full mb-3"
              onClick={() => onChange(unpinDieFromEntry(entry, id))}>
              <X size={18} /> Remove unavailable die · {id.slice(-6)}
            </button>
          ))}
          {(single || summary.auto > 0) && (
            <div className="space-y-2" role="group" aria-label="Dice set">
              <h4 className="font-extrabold">{!single && summary.pinned ? `Set for ${summary.auto} remaining` : 'Dice set'}</h4>
              <div className="grid grid-cols-2 gap-2 pb-1">
                {sets.map(set => {
                  const selected = summary.auto > 0 && entry.standardThemeId === set.themeId
                  const thumb = set.setId && getBundledGltfDiceAsset(`${set.setId}/${entry.type}`)?.thumbnailUrl
                  return (
                    <button key={set.themeId} type="button" aria-pressed={selected} aria-label={set.name}
                      className={`ds-button set-tile ${selected ? 'ds-light' : ''}`}
                      onClick={() => selectSet(set.themeId)}>
                      {thumb ? <img src={thumb} alt="" aria-hidden="true" width={52} height={52} /> : <DiceIcon type={entry.type} size={42} tone="currentColor" />}
                      <span>{set.name}</span>{selected && <Check size={17} />}
                    </button>
                  )
                })}
              </div>
              <button type="button" className="ds-button ds-outline w-full" aria-pressed={summary.auto > 0 && !entry.standardThemeId}
                onClick={() => selectSet()}>
                {summary.auto > 0 && !entry.standardThemeId && <Check size={18} />}Any {entry.type}
              </button>
              {summary.auto > 0 && !setName && <p className="text-sm text-theme-text-secondary">Use your available dice first, then basic dice.</p>}
            </div>
          )}
          {isPercentile && (
            <p
              data-testid="roll-dice-picker-percentile-notice"
              className="ds-inset mt-3 px-3 py-2 text-xs"
            >
              Choose the ONES die for your d100. The tens die stays plain.
            </p>
          )}

          {candidates.length > 0 && <h4 className="mt-4 font-extrabold">Your {entry.type} dice</h4>}
          {candidates.length === 0 ? (
            <p data-testid="roll-dice-picker-empty" className="mt-4 text-sm text-theme-text-secondary">
              {`You don’t own any ${entry.type} dice yet.`}
            </p>
          ) : (
            <div ref={previewHostRef} className="relative mt-4">
              {proceduralPreviewDice.length > 0 && (
                <SharedInventoryDicePreviewCanvas
                  dice={proceduralPreviewDice}
                  hostRef={previewHostRef}
                  slotRefs={previewSlotRefs}
                />
              )}
              <div className="relative grid grid-cols-2 gap-3">
                {visibleDice.map((die) => {
                  const name = namedDieLabel(die, candidates)
                  const isPinned = pinnedHere.has(die.id)
                  const isElsewhere = pinnedElsewhere?.has(die.id) ?? false
                  const isFull = !single && summary.auto === 0
                  const disabled = !isPinned && (isElsewhere || isFull)

                  return (
                    <button
                      key={die.id}
                      type="button"
                      aria-pressed={isPinned}
                      disabled={disabled}
                      onClick={() => handleToggle(die, isPinned)}
                      data-testid="roll-dice-picker-tile"
                      data-die-id={die.id}
                      data-pinned={isPinned ? 'true' : 'false'}
                      className={`ds-button owned-tile ${isPinned ? 'ds-light' : ''}`}
                      aria-label={
                        isPinned
                          ? `Unpin ${name}`
                          : isElsewhere
                            ? `${name} is already pinned to another entry`
                            : isFull
                              ? `${name} — every slot in this entry is already pinned`
                              : `Pin ${name}`
                      }
                    >
                      <span className="relative aspect-square overflow-hidden">
                        {die.customAsset?.thumbnailUrl ? (
                          <img
                            src={die.customAsset.thumbnailUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : (
                          <span
                            ref={(element) => registerPreviewSlot(die.id, element)}
                            data-testid="roll-dice-picker-preview"
                            data-preview-id={die.id}
                            aria-hidden="true"
                            className="absolute inset-0"
                          />
                        )}
                      </span>
                      <span>{name}</span>
                      <span className="text-xs font-bold capitalize">{die.rarity}</span>
                      <span className="flex items-center justify-center gap-1 text-sm">
                        {isPinned ? <><Check size={17} />Pinned</> : isElsewhere ? 'In another entry' : isFull ? 'All slots used' : single && onlyPin ? 'Replace die' : 'Pin die'}
                      </span>
                    </button>
                  )
                })}
              </div>

              {hiddenCount > 0 && (
                <div className="flex justify-center pt-3">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((count) => count + VISIBLE_DICE_BATCH_SIZE)}
                    data-testid="roll-dice-picker-show-more"
                    className="ds-button"
                  >
                    {`Show ${Math.min(VISIBLE_DICE_BATCH_SIZE, hiddenCount)} More`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:px-5">
          <p className="min-w-0 truncate text-sm font-bold text-theme-text-secondary" aria-live="polite">
            {single ? diceLabel(entry, candidates) || `Any ${entry.type}`
              : summary.auto === 0 ? 'Unpin a die to replace it.'
              : setName ? `${summary.auto} × ${setName}` : `${summary.auto} on auto`}
          </p>
          <button
            type="button"
            onClick={() => onClose(true)}
            className="ds-button ds-primary"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
