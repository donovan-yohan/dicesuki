import { expect, test, type Page } from '@playwright/test'
import type { RootState } from '@react-three/fiber'
import { watchStoreUrls } from './loadedStore'

test.use({ viewport: { width: 390, height: 844 }, channel: 'chrome' })

async function openTable(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 60_000 })
  await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 20_000 })
}

/** Where the four walls meet the height of a die's top, in screen pixels. */
const walls = (page: Page) => page.evaluate(async () => {
  const { _roots } = await import('/node_modules/.vite/deps/@react-three_fiber.js' as string) as { _roots: Map<Element, { store: { getState(): RootState } }> }
  const { camera, size } = _roots.get(document.querySelector('canvas')!)!.store.getState()
  const { useMultiplayerStore } = await import(performance.getEntriesByType('resource').map(entry => entry.name).find(name => name.includes('/store/useMultiplayerStore'))!)
  const { arenaHalfX, arenaHalfZ } = useMultiplayerStore.getState().engineConfig
  const corners = [-1, 1].flatMap(x => [-1, 1].map(z => camera.position.clone().set(x * arenaHalfX, 1, z * arenaHalfZ).project(camera)))
  const xs = corners.map(corner => (1 + corner.x) * size.width / 2)
  const ys = corners.map(corner => (1 - corner.y) * size.height / 2)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(edge => Math.round(edge) + 0)
})

test('the walls are the edges of the phone, and stay there when it turns or the controls hide', async ({ page }) => {
  test.setTimeout(90_000)
  await openTable(page)
  await expect.poll(() => walls(page)).toEqual([0, 0, 390, 844])
  await page.getByRole('button', { name: 'Manage Dice' }).click()
  await page.getByRole('button', { name: 'Hide UI' }).click()
  await expect.poll(() => walls(page)).toEqual([0, 0, 390, 844])
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(() => walls(page)).toEqual([0, 0, 844, 390])
})

test('controls let the player\'s own moving dice show through, then come back', async ({ page }) => {
  test.setTimeout(90_000)
  const storeUrl = watchStoreUrls(page)
  await openTable(page)
  const roll = page.locator('[data-nav-item=ROLL]')
  const menu = page.getByRole('button', { name: 'Table menu' })
  const opacity = (target: typeof roll) => target.evaluate(element => Number(getComputedStyle(element).opacity))
  await expect.poll(() => opacity(roll)).toBe(1)

  // Hold one die under the Roll button. The room is stopped first, so nothing else moves it.
  const place = (ownerId: 'mine' | 'theirs', moving: boolean) => page.evaluate(async ([url, owner, moving]) => {
    const { _roots } = await import('/node_modules/.vite/deps/@react-three_fiber.js' as string) as { _roots: Map<Element, { store: { getState(): RootState } }> }
    const { camera, size } = _roots.get(document.querySelector('canvas')!)!.store.getState()
    const { useMultiplayerStore } = await import(url as string)
    const box = document.querySelector('[data-nav-item="ROLL"]')!.getBoundingClientRect()
    const ray = camera.position.clone().set((box.x + box.width / 2) / size.width * 2 - 1, 1 - (box.y + box.height / 2) / size.height * 2, 0.5)
      .unproject(camera).sub(camera.position)
    const [x, , z] = camera.position.clone().addScaledVector(ray, -camera.position.y / ray.y).toArray()
    const { dice, localPlayerId } = useMultiplayerStore.getState()
    const [id, die] = [...dice][0]
    useMultiplayerStore.setState({ dice: new Map([[id, {
      ...die, isRolling: moving, ownerId: owner === 'mine' ? localPlayerId : 'someone-else', targetPosition: [x, 0, z], prevPosition: [x + (moving ? 1 : 0), 0, z],
    }]]) })
  }, [storeUrl('useMultiplayerStore'), ownerId, moving] as const)

  await place('mine', true)
  await expect.poll(() => opacity(roll)).toBeLessThan(0.3)
  expect(await opacity(menu)).toBe(1)
  await place('mine', false)
  await expect.poll(() => opacity(roll)).toBe(1)
  await place('theirs', true)
  await page.waitForTimeout(400)
  expect(await opacity(roll)).toBe(1)
})
test('every control is back once a full throw lands', async ({ page }) => {
  test.setTimeout(150_000)
  await page.addInitScript(() => localStorage.setItem('dicesuki-saved-rolls', JSON.stringify({ version: 1, state: { currentlyEditing: null, savedRolls: [{
    id: 'full', name: 'Full table', createdAt: 1, flatBonus: 0, dice: [{ id: 'a', type: 'd6', quantity: 30, perDieBonus: 0, sources: [{ kind: 'generic', quantity: 30 }] }],
  }] } })))
  await openTable(page)
  await page.getByRole('button', { name: 'Saved rolls', exact: true }).click()
  await page.getByRole('button', { name: 'Roll Full table', exact: true }).click()
  for (let throws = 1; throws <= 4; throws++) {
    await expect(page.getByTestId('solo-room')).toHaveAttribute('data-roll-started-sequence', String(throws))
    await expect(page.locator('.hud-piece[data-under]').first()).toBeAttached()
    await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 25_000 })
    await expect(page.locator('.hud-piece[data-under]')).toHaveCount(0, { timeout: 2_000 })
    if (throws < 4) await page.getByRole('button', { name: 'Roll dice' }).click()
  }
})

test('a bigger solo table fills the same screen with smaller dice, and is remembered', async ({ page }) => {
  test.setTimeout(120_000)
  await openTable(page)
  const floor = () => page.evaluate(async () => {
    const { useMultiplayerStore } = await import(performance.getEntriesByType('resource').map(entry => entry.name).find(name => name.includes('/store/useMultiplayerStore'))!)
    const { arenaHalfX, arenaHalfZ } = useMultiplayerStore.getState().engineConfig
    return [arenaHalfX * 2, arenaHalfZ * 2]
  })
  const choose = async (size: string) => {
    await page.getByRole('button', { name: 'Table menu' }).click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('radio', { name: size, exact: true }).click()
    await expect(page.getByRole('radio', { name: size, exact: true })).toBeChecked()
    await page.getByRole('button', { name: 'Close panel' }).click()
  }
  const total = await page.getByTestId('roll-grand-total').innerText()
  const [medium] = await floor()

  await choose('Huge')
  await expect.poll(async () => (await floor())[0] / medium).toBeCloseTo(1.6, 2)
  await expect.poll(() => walls(page)).toEqual([0, 0, 390, 844])
  // Resizing the table is not a throw.
  await expect(page.getByTestId('roll-grand-total')).toHaveText(total)

  await page.reload()
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 60_000 })
  expect((await floor())[0] / medium).toBeCloseTo(1.6, 2)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 20_000 })

  // Shrinking around a settled table keeps every die inside the walls, on the same faces.
  const settled = await page.getByTestId('roll-grand-total').innerText()
  await choose('Small')
  await expect(page.getByTestId('roll-grand-total')).toHaveText(settled, { timeout: 20_000 })
  await expect.poll(async () => (await floor())[0] / medium).toBeCloseTo(0.8, 2)
  await expect.poll(() => walls(page)).toEqual([0, 0, 390, 844])
  await page.getByRole('button', { name: 'Roll dice' }).click()
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-roll-started-sequence', '1')
  await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 20_000 })
})
