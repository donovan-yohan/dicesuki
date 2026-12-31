import { expect, test, type Page } from '@playwright/test'
import { phone, setTouch, tap, tapTarget } from './phone'

test.use({ ...phone, channel: 'chrome' })

async function solo(page: Page) {
  await page.context().route(/^https?:\/\/(?!127\.0\.0\.1:|localhost:)/, route => route.abort())
  await page.context().routeWebSocket(/^wss?:\/\/(?!127\.0\.0\.1:|localhost:)/, socket => socket.close())
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 30000 })
}

async function admitted(page: Page, count: number) {
  const room = page.getByTestId('multiplayer-room')
  await expect(room).toHaveAttribute('data-connection-status', 'connected', { timeout: 17000 })
  await expect(room).toHaveAttribute('data-local-player-ready', 'true')
  await expect(room).toHaveAttribute('data-engine-ready', 'true')
  await expect(room).toHaveAttribute('data-player-count', String(count))
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const openPlayers = (page: Page) => tapTarget(page.getByRole('button', { name: /^Players in room/ }))

for (const method of ['code', 'link'] as const) {
  test(`two phones join by ${method}, share a throw and return to solo`, async ({ browser, page: host, baseURL }) => {
    test.setTimeout(100000)
    const visitor = await browser.newContext({ ...phone, baseURL })
    try {
      const guest = await visitor.newPage()
      await Promise.all([solo(host), solo(guest)])
      await tap(host, 'Rooms')
      await tap(host, 'Create')
      await host.getByLabel('Display name', { exact: true }).fill('Rowan')
      await tapTarget(host.getByTestId('go-online-create'))
      await admitted(host, 1)
      const code = await host.getByTestId('room-share').locator('code').innerText()
      expect(code).toMatch(/^[\w-]{6}$/)
      await host.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
      await host.bringToFront()
      await tap(host, `Copy ${method}`)
      const invite = method === 'code' ? code : `${new URL(host.url()).origin}/room/${code}`
      await expect.poll(() => host.evaluate(() => navigator.clipboard.readText())).toBe(invite)
      await tap(host, 'Close panel')
      await guest.bringToFront()
      if (method === 'code') {
        await tap(guest, 'Rooms')
        await guest.getByLabel('Room code or invite link', { exact: true }).fill('A-1')
      } else {
        await guest.goto(invite)
        await expect(guest.getByLabel('Display name', { exact: true })).toBeFocused()
        await expect(guest.getByLabel('Room code or invite link', { exact: true })).toHaveCount(0)
        await setTouch(guest, true)
      }
      const identity = guest.getByLabel('Display name', { exact: true })
      await identity.fill('Sora')
      const join = guest.locator('form').getByRole('button', { name: 'Join room' })
      if (method === 'code') {
        await tapTarget(join)
        await expect(guest.getByRole('alert')).toContainText('six')
        const input = guest.getByLabel('Room code or invite link', { exact: true })
        await expect(input).toHaveValue('A-1')
        await input.fill(invite)
        await expect(identity).toHaveValue('Sora')
      }
      await tapTarget(join)
      await Promise.all([admitted(host, 2), admitted(guest, 2)])
      await expect(guest).toHaveURL(host.url())
      await openPlayers(guest)
      await tapTarget(guest.getByRole('button', { name: /^Filter by Rowan/ }))
      // The room sends a newcomer the dice, not the faces: a name, but no score yet.
      await expect(guest.locator('.result-filter')).toHaveText(/^RowanShow everyone/)
      const scores = [host, guest].map(page => page.getByTestId('roll-grand-total'))
      const start = scores.map(score => expect(score).toHaveText('?', { timeout: 10000 }))
      await tap(host, 'Roll dice')
      await Promise.all(start)
      await Promise.all(scores.map(score => expect(score).toHaveText(/^\d+$/, { timeout: 20000 })))
      expect(await scores[1].innerText()).toBe(await scores[0].innerText())
      const total = await scores[0].innerText()
      await tap(guest, 'New roll')
      await expect(guest.getByRole('dialog', { name: 'New roll' })).toBeVisible()
      await expect(guest.getByRole('group', { name: 'Roll formula' })).toHaveText('Choose a die')
      await tap(guest, 'Close panel')
      await expect(button(guest, 'New roll')).toBeFocused()
      await tapTarget(guest.getByRole('button', { name: /^Use these dice: Rowan rolled/ }))
      await expect(button(guest, 'Select 1d20')).toBeVisible()
      await tap(guest, 'Close panel')
      await expect(scores[1]).toHaveText(total)
      await openPlayers(host)
      await tapTarget(host.getByRole('button', { name: /^Filter by Sora/ }))
      await expect(button(host, 'Show everyone')).toBeVisible()
      await tap(guest, 'Show everyone')
      await openPlayers(guest)
      await tap(guest, 'Leave room')
      await expect(guest).toHaveURL('/')
      await expect(button(guest, 'Rooms')).toBeVisible()
      await admitted(host, 1)
      await expect(button(host, 'Show everyone')).toHaveCount(0)
      await expect(scores[0]).toHaveText(total)
    } finally {
      await visitor.close()
    }
  })
}
test('a named public room is discoverable by a second phone without typing a code', async ({ browser, page: host, baseURL }) => {
  test.setTimeout(100000)
  const visitor = await browser.newContext({ ...phone, baseURL })
  try {
    const guest = await visitor.newPage()
    await Promise.all([solo(host), solo(guest)])
    await tap(host, 'Rooms')
    await tap(host, 'Create')
    await expect(button(host, 'Unlisted')).toHaveAttribute('aria-pressed', 'true')
    const name = `Orbit ${Date.now()}`
    await tap(host, 'Public')
    await host.getByLabel('Public room name (optional)').fill(name)
    await host.getByLabel('Display name', { exact: true }).fill('Rowan')
    await tapTarget(host.getByTestId('go-online-create'))
    await admitted(host, 1)
    const code = await host.getByTestId('room-share').locator('code').innerText()
    await tap(host, 'Close panel')
    await guest.bringToFront()
    await tap(guest, 'Rooms')
    const identity = guest.getByLabel('Display name', { exact: true })
    await identity.fill('Sora')
    await tap(guest, 'Mint')
    await tap(guest, 'Browse public rooms')
    await expect(button(guest, `Join ${name}`)).toBeVisible({ timeout: 10000 })
    await tap(guest, `Join ${name}`)
    await expect(guest.getByLabel('Room code or invite link', { exact: true })).toHaveValue(code)
    await expect(identity).toHaveValue('Sora')
    await expect(button(guest, 'Mint')).toHaveAttribute('aria-pressed', 'true')
    await tapTarget(guest.locator('form').getByRole('button', { name: 'Join room' }))
    await Promise.all([admitted(host, 2), admitted(guest, 2)])
    await expect(guest).toHaveURL(host.url())
    await openPlayers(host)
    await tap(host, 'Host settings')
    const roomName = host.getByTestId('room-name-input')
    await expect(roomName).toHaveValue(name)
    await roomName.fill(`${name} redux`)
    await tapTarget(host.getByRole('radio', { name: 'Unlisted' }))
    await openPlayers(guest)
    await tap(guest, 'Room settings')
    await expect(guest.getByRole('radio', { name: 'Unlisted' })).toHaveAttribute('aria-checked', 'true')
    await tap(guest, 'Leave room')
    await admitted(host, 1)
    await tapTarget(host.getByRole('radio', { name: 'Public' }))
    await expect(roomName).toHaveValue(`${name} redux`)
    await tap(host, 'Leave room')
    await expect(host).toHaveURL('/')
  } finally {
    await visitor.close()
  }
})

test('the host picks the table before and after opening a room, and guests see it change', async ({ browser, page: host, baseURL }) => {
  test.setTimeout(100000)
  const visitor = await browser.newContext({ ...phone, baseURL })
  const floor = (page: Page) => page.evaluate(async () => {
    const { useMultiplayerStore } = await import(performance.getEntriesByType('resource').map(entry => entry.name).find(name => name.includes('/store/useMultiplayerStore'))!)
    const { arenaHalfX, arenaHalfZ } = useMultiplayerStore.getState().engineConfig
    return { area: Math.round(4 * arenaHalfX * arenaHalfZ), aspect: Number((arenaHalfX / arenaHalfZ).toFixed(2)) }
  })
  try {
    const guest = await visitor.newPage()
    await solo(host)
    const before = await floor(host)
    await tap(host, 'Rooms')
    await tap(host, 'Create')
    await host.getByLabel('Display name', { exact: true }).fill('Rowan')
    await tapTarget(host.getByText(/^Table · Medium, 9:16/))
    await tapTarget(host.getByRole('radio', { name: 'Large', exact: true }))
    await tapTarget(host.getByRole('radio', { name: '1:1', exact: true }))
    expect(await floor(host)).toEqual(before)
    await tapTarget(host.getByTestId('go-online-create'))
    await admitted(host, 1)
    await expect.poll(() => floor(host)).toEqual({ area: 225, aspect: 1 })
    const invite = host.url()

    await guest.goto(invite)
    await guest.getByLabel('Display name', { exact: true }).fill('Sora')
    await tapTarget(guest.locator('form').getByRole('button', { name: 'Join room' }))
    await admitted(guest, 2)
    expect(await floor(guest)).toEqual({ area: 225, aspect: 1 })

    for (const page of [host, guest]) {
      if (page === host) await tap(host, 'Close panel')
      await openPlayers(page)
      await tapTarget(page.getByRole('button', { name: /^(Host|Room) settings$/ }))
    }
    for (const option of await guest.getByRole('radio').all()) await expect(option).toBeDisabled()
    await tapTarget(host.getByRole('radio', { name: 'Huge', exact: true }))
    for (const page of [host, guest]) {
      await expect.poll(() => floor(page)).toEqual({ area: 369, aspect: 1 })
      await expect(page.getByRole('radio', { name: 'Huge', exact: true })).toBeChecked()
    }
  } finally {
    await visitor.close()
  }
})
