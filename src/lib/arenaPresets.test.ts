import { describe, it, expect } from 'vitest'
import {
  ARENA_PRESETS, footprint, normalizeTableSize, presetForAspect, roomArena, roomTableSize, soloArena, soloTable, soloTableSizes, TABLE_SIZES,
} from './arenaPresets'

describe('table shape', () => {
  it('recovers a preset from its aspect and calls anything else custom', () => {
    for (const { id, aspect } of ARENA_PRESETS) expect(presetForAspect(aspect)).toBe(id)
    expect(presetForAspect(7 / 5)).toBeNull()
  })
})

describe('room table size', () => {
  it('reads the size back from the walls it asked for, in any shape', () => {
    for (const { id } of TABLE_SIZES) for (const aspect of [9 / 16, 1, 2.2]) {
      const walls = footprint(roomArena({ size: id, aspect }))
      expect(walls.halfX / walls.halfZ).toBeCloseTo(aspect)
      expect(roomTableSize(walls.halfX, walls.halfZ)).toBe(id)
    }
  })

  it('is Medium for the room every server starts with', () => {
    expect(roomTableSize(4.5, 8)).toBe('medium')
    expect(footprint(roomArena({ size: 'medium', aspect: 9 / 16 }))).toEqual({ halfX: 4.5, halfZ: 8 })
  })
})

describe('solo table size', () => {
  it('keeps the shape of the screen and only changes how long its sides are', () => {
    const medium = soloTable('medium', 1280, 800)!
    for (const { id, scale } of TABLE_SIZES) {
      const table = soloTable(id, 1280, 800)!
      expect(table.width / table.depth).toBeCloseTo(1.6)
      expect(table.width / medium.width).toBeCloseTo(scale)
    }
  })

  it('offers only sizes that look different on this screen', () => {
    expect([...soloTableSizes(1280, 800)]).toEqual(['small', 'medium', 'large', 'huge'])
    // Already at the longest wall the engine allows.
    expect([...soloTableSizes(3840, 2160)]).toEqual(['small', 'medium'])
    const wall = soloTable('huge', 3840, 2160)!
    expect(wall.width).toBeCloseTo(48)
    expect(wall.width / wall.depth).toBeCloseTo(3840 / 2160)
  })

  it('leaves the box the way round it is when the phone has been turned', () => {
    const upright = { arenaHalfX: 4.2, arenaHalfZ: 9.2 }
    const before = soloArena('large', 1000, 2000, upright)!
    const turned = soloArena('large', 2000, 1000, upright)!
    expect(before.aspect).toBeCloseTo(0.5)
    expect(turned.aspect).toBeCloseTo(0.5)
    expect(turned.area).toBeCloseTo(before.area)
  })

  it('ignores a saved size it does not know', () => {
    expect(normalizeTableSize('gigantic')).toBe('medium')
    expect(normalizeTableSize('huge')).toBe('huge')
  })
})
