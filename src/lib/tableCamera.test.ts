import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three'
import { arenaDimensionsForViewport } from '../config/renderScale'
import { VIEW_ROTATIONS, swapsAxes } from './viewRotation'
import { boxRotation, frameTable } from './tableCamera'

const DIE_TOP = 1

describe.each([
  { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 667, height: 375 }, { width: 1366, height: 820 },
])('a solo box on a $width × $height screen', size => {
  const { width, depth } = arenaDimensionsForViewport(size.width, size.height)!
  const arena = { arenaHalfX: width / 2, arenaHalfZ: depth / 2 }

  it('puts all four walls on the edges of the screen', () => {
    const camera = new PerspectiveCamera(40, 1)
    frameTable(camera, arena, 0, size)
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const corner = new Vector3(x * arena.arenaHalfX, DIE_TOP, z * arena.arenaHalfZ).project(camera)
      expect(corner.x).toBeCloseTo(x, 5)
      expect(corner.y).toBeCloseTo(-z, 5)
    }
  })
})

it.each(VIEW_ROTATIONS)('keeps a shared 9:16 box whole and centered at %i°', angle => {
  const camera = new PerspectiveCamera(40, 1)
  frameTable(camera, { arenaHalfX: 4.5, arenaHalfZ: 8 }, angle, { width: 390, height: 844 })
  const corners = [-4.5, 4.5].flatMap(x => [-8, 8].map(z => new Vector3(x, DIE_TOP, z).project(camera)))
  const [x, y] = [Math.max(...corners.map(c => Math.abs(c.x))), Math.max(...corners.map(c => Math.abs(c.y)))]
  expect(x).toBeCloseTo(1, 5)
  expect(y).toBeLessThan(1)
  expect(new Vector3().project(camera).x).toBeCloseTo(0)
})

describe('boxRotation', () => {
  const tall = { arenaHalfX: 4, arenaHalfZ: 9 }
  const [upright, sideways] = [{ width: 390, height: 844 }, { width: 844, height: 390 }]
  afterEach(() => vi.unstubAllGlobals())

  it('turns a solo box with the phone, whichever way it is turned', () => {
    expect(boxRotation(0, tall, upright, true)).toBe(0)
    expect(swapsAxes(boxRotation(0, tall, sideways, true))).toBe(true)
    vi.stubGlobal('screen', { orientation: { angle: 90 } })
    const left = boxRotation(0, tall, sideways, true)
    vi.stubGlobal('screen', { orientation: { angle: 270 } })
    expect(Math.abs(left - boxRotation(0, tall, sideways, true))).toBe(180)
  })

  it('leaves the host\'s box the way the player rotated it', () => {
    expect(boxRotation(90, tall, sideways, false)).toBe(90)
  })
})
