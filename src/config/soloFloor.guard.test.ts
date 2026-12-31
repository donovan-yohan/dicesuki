import { describe, expect, it } from 'vitest'
import { roomArena, STANDARD_ROOM_AREA, TABLE_SIZES } from '../lib/arenaPresets'
import { arenaDimensionsForViewport, MAX_SOLO_SIDE, MIN_SOLO_FLOOR_AREA, MOBILE_DICE_PIXELS_PER_UNIT } from './renderScale'
import { ROOM_DICE_CAPACITY } from './roomCapacity'
import physics from '../../server/core/src/physics.rs?raw'

/**
 * A batch drops in layers. If the floor is too small for two of them, the rest
 * start above the lid and come to rest on top of it, outside the tray. Read the
 * engine's own spawn grid so neither side can drift.
 */
function engine(name: string) {
  const match = physics.match(new RegExp(`^pub const ${name}: f32 = ([\\d.]+);`, 'm'))
  expect(match, `${name} not found in server/core/src/physics.rs`).not.toBeNull()
  return Number(match![1])
}

/** Height of the last die of a full table, as `generate_spawn_position` places it. */
function highestSpawn(widthPx: number, heightPx: number) {
  // The smallest table a player can pick.
  const floor = arenaDimensionsForViewport(widthPx, heightPx, TABLE_SIZES[0].scale, MOBILE_DICE_PIXELS_PER_UNIT)!
  const cells = (length: number, spacing: number) => {
    const half = Math.max(length / 2, engine('ARENA_MIN_HALF_EXTENT')) - engine('SPAWN_WALL_MARGIN')
    return Math.floor(half * 2 / spacing) + 1
  }
  const perLayer = cells(floor.width, engine('SPAWN_LANE_SPACING')) * cells(floor.depth, engine('SPAWN_ROW_SPACING'))
  return engine('SPAWN_HEIGHT') + Math.floor((ROOM_DICE_CAPACITY - 1) / perLayer) * engine('SPAWN_LAYER_SPACING')
}

describe('table sizes', () => {
  it('starts from the room the engine makes and stays within its limits', () => {
    expect(STANDARD_ROOM_AREA).toBe(4 * engine('WALL_HALF_X') * engine('WALL_HALF_Z'))
    expect(MIN_SOLO_FLOOR_AREA).toBe(engine('ARENA_MIN_FLOOR_AREA'))
    expect(MAX_SOLO_SIDE).toBe(2 * engine('ARENA_MAX_HALF_EXTENT'))
    for (const { id } of TABLE_SIZES) for (const aspect of [0.45, 1, 2.2]) {
      const { area } = roomArena({ size: id, aspect })
      expect(area).toBeGreaterThan(engine('ARENA_MIN_FLOOR_AREA'))
      expect(Math.sqrt(area * Math.max(aspect, 1 / aspect))).toBeLessThanOrEqual(MAX_SOLO_SIDE)
    }
  })
})

describe('solo floor', () => {
  it('drops a full table from under the lid on any screen shape', () => {
    // A die this close to the lid would still touch it.
    const lid = engine('CEILING_Y') - 1
    for (let aspect = 0.3; aspect <= 3.6; aspect += 0.01) {
      for (const depth of [150, 215, 290, 380, 550]) {
        expect(highestSpawn(depth * aspect, depth), `${Math.round(depth * aspect)}x${depth}`).toBeLessThan(lid)
      }
    }
  })
})
