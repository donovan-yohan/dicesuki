import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { watchStoreUrls } from './loadedStore'
import { phone, tap } from './phone'

test.use({ ...phone, channel: 'chrome' })

type Vector = [number, number, number]
const STILL: Record<string, Vector> = { accelerometer: [0, 0, 9.8], 'linear-acceleration': [0, 0, 0], gyroscope: [0, 0, 0] }

/** Chrome's sensor override feeds the same devicemotion path a phone does. */
async function phoneSensors(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page)
  const read = async (readings: Record<string, Vector>) => {
    for (const [type, [x, y, z]] of Object.entries(readings)) {
      await cdp.send('Emulation.setSensorOverrideReadings', { type: type as never, reading: { xyz: { x, y, z } } })
    }
  }
  for (const type of Object.keys(STILL)) {
    await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type: type as never, metadata: { available: true, maximumFrequency: 60 } })
  }
  await read(STILL)
  return {
    /** Shake until `done` settles, whatever it is waiting for. */
    async shakeWhile(done: () => Promise<unknown>) {
      let shaking = true
      const hand = (async () => {
        for (let side = 1; shaking; side = -side) {
          await read({ accelerometer: [22 * side, 14 * side, 18.8], 'linear-acceleration': [22 * side, 14 * side, 9], gyroscope: [3 * side, -4 * side, 2] })
          await page.waitForTimeout(90)
        }
        await read(STILL)
      })()
      try { await done() } finally { shaking = false; await hand }
    },
  }
}

test('Shake decides whether moving the phone moves the dice', async ({ page }) => {
  test.setTimeout(90_000)
  const storeUrl = watchStoreUrls(page)
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 30_000 })
  const total = page.getByTestId('roll-grand-total')
  await expect(total).toHaveText(/^\d+$/, { timeout: 20_000 })
  const position = () => page.evaluate(async url => {
    const { useMultiplayerStore } = await import(url)
    const [die] = useMultiplayerStore.getState().dice.values()
    return die.targetPosition as Vector
  }, storeUrl('useMultiplayerStore'))
  const shake = page.getByRole('button', { name: 'Shake to roll', exact: true })
  const sensors = await phoneSensors(page)
  const start = await position()

  await expect(shake).toHaveAttribute('aria-pressed', 'false')
  await sensors.shakeWhile(() => page.waitForTimeout(1200))
  expect(await position()).toEqual(start)
  await expect(total).toHaveText(/^\d+$/)

  await tap(page, 'Shake to roll')
  await expect(shake).toHaveAttribute('aria-pressed', 'true')
  await sensors.shakeWhile(() => expect(total).toHaveText('?', { timeout: 10_000 }))
  await expect(total).toHaveText(/^\d+$/, { timeout: 20_000 })
  expect(await position()).not.toEqual(start)

  // Turning it off hands the dice back to the table while the phone keeps moving.
  await sensors.shakeWhile(async () => {
    await expect(total).toHaveText('?', { timeout: 10_000 })
    await tap(page, 'Shake to roll')
    await expect(shake).toHaveAttribute('aria-pressed', 'false')
    await expect(total).toHaveText(/^\d+$/, { timeout: 20_000 })
    const rest = await position()
    await page.waitForTimeout(800)
    expect(await position()).toEqual(rest)
  })
})
