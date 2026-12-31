/**
 * How big a table is and what shape it has (Shared-ADR-009). The room owns the walls
 * and gets both as `set_arena { aspect, area }`; the screen always fits the walls, so
 * a bigger floor is what makes the dice look smaller.
 */
import { arenaDimensionsForViewport } from '../config/renderScale'

export type ArenaPresetId = '9:16' | '1:1' | '16:9'

export interface ArenaPreset {
  id: ArenaPresetId
  label: string
  aspect: number
}

export const ARENA_PRESETS: ArenaPreset[] = [
  { id: '9:16', label: 'Portrait', aspect: 9 / 16 },
  { id: '1:1', label: 'Square', aspect: 1 },
  { id: '16:9', label: 'Landscape', aspect: 16 / 9 },
]

export type TableSizeId = 'small' | 'medium' | 'large' | 'huge'

/** Each step is a length, so a die on a Huge table is drawn 1.6 times smaller than on a Medium one. */
export const TABLE_SIZES: ReadonlyArray<{ id: TableSizeId; label: string; scale: number }> = [
  { id: 'small', label: 'Small', scale: 0.8 },
  { id: 'medium', label: 'Medium', scale: 1 },
  { id: 'large', label: 'Large', scale: 1.25 },
  { id: 'huge', label: 'Huge', scale: 1.6 },
]

/** Floor of a Medium room in square world units, the engine's own default (`soloFloor.guard.test.ts`). */
export const STANDARD_ROOM_AREA = 144

export interface TableChoice {
  size: TableSizeId
  /** Width / height. */
  aspect: number
}

export interface ArenaRequest {
  aspect: number
  area: number
}

const scaleOf = (size: TableSizeId) => TABLE_SIZES.find(({ id }) => id === size)!.scale

export function normalizeTableSize(value: unknown): TableSizeId {
  return TABLE_SIZES.find(({ id }) => id === value)?.id ?? 'medium'
}

export function roomArena({ size, aspect }: TableChoice): ArenaRequest {
  return { aspect, area: STANDARD_ROOM_AREA * scaleOf(size) ** 2 }
}

/** Walls the room will build for a request, for laying out carried dice before it answers. */
export function footprint({ aspect, area }: ArenaRequest) {
  return { halfX: Math.sqrt(area * aspect) / 2, halfZ: Math.sqrt(area / aspect) / 2 }
}

/** The size a room's walls are closest to. */
export function roomTableSize(arenaHalfX: number, arenaHalfZ: number): TableSizeId {
  const scale = Math.sqrt(4 * arenaHalfX * arenaHalfZ / STANDARD_ROOM_AREA)
  return TABLE_SIZES.reduce((best, size) => Math.abs(size.scale - scale) < Math.abs(best.scale - scale) ? size : best).id
}

/** Full floor of a solo table, whose walls are the edges of this screen. */
export function soloTable(size: TableSizeId, width: number, height: number) {
  return arenaDimensionsForViewport(width, height, scaleOf(size))
}

/**
 * What to ask a solo room for when its size changes. The box takes the window's current
 * shape but stays the way round it is, because a turned phone turns the view instead.
 */
export function soloArena(size: TableSizeId, width: number, height: number, walls: { arenaHalfX: number; arenaHalfZ: number }): ArenaRequest | null {
  const floor = soloTable(size, width, height)
  if (!floor) return null
  const aspect = floor.width / floor.depth
  return {
    aspect: (walls.arenaHalfX > walls.arenaHalfZ) === (aspect > 1) ? aspect : 1 / aspect,
    area: floor.width * floor.depth,
  }
}

/**
 * Sizes that would look different on this screen. The smallest phones already sit at the
 * least floor that takes a full throw, and the largest monitors at the most the engine allows.
 */
export function soloTableSizes(width: number, height: number): ReadonlySet<TableSizeId> {
  const widths = TABLE_SIZES.map(({ id }) => soloTable(id, width, height)?.width ?? 0)
  const medium = TABLE_SIZES.findIndex(({ id }) => id === 'medium')
  return new Set(TABLE_SIZES.filter((_, i) => {
    if (i === medium) return true
    const next = i < medium ? widths[i + 1] / widths[i] : widths[i] / widths[i - 1]
    return next > 1.05
  }).map(({ id }) => id))
}

/**
 * Aspect (width / height) of the current browser window, for the host "Fit my
 * window" preset. Falls back to portrait 9:16 in non-DOM or degenerate
 * (zero-height) cases.
 */
export function windowAspect(): number {
  if (typeof window === 'undefined' || window.innerHeight === 0) return 9 / 16
  return window.innerWidth / window.innerHeight
}

/** The preset with this aspect, or `null` for a custom shape such as a fitted window. */
export function presetForAspect(aspect: number): ArenaPresetId | null {
  return ARENA_PRESETS.find(preset => Math.abs(preset.aspect - aspect) < 0.02)?.id ?? null
}
