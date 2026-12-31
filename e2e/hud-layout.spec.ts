import { expect, test, type Locator, type Page } from '@playwright/test'
import { watchStoreUrls } from './loadedStore'

const VIEWPORTS = [
  { label: '360x640', width: 360, height: 640 },
  { label: '375x667', width: 375, height: 667 },
  { label: '360x780', width: 360, height: 780 },
  { label: '390x844', width: 390, height: 844 },
  { label: '320x568', width: 320, height: 568 },
  { label: '667x375', width: 667, height: 375 },
  { label: '740x360', width: 740, height: 360 },
  { label: '1280x800', width: 1280, height: 800 },
] as const

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear())
})

async function openTable(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute(
    'data-connection-status',
    'connected',
    { timeout: 45_000 },
  )
  // Wait for the gate's handover, not for a HUD button to appear (issue #222).
  // `Manage Dice` is rendered *underneath* the startup splash, so its visibility
  // was never evidence that the table was up: this suite measures bounding boxes,
  // and it could take them while the splash still covered the screen. The reveal
  // edge is the state the measurements actually depend on.
  await expect(page.getByTestId('solo-room')).toHaveAttribute(
    'data-table-revealed',
    'true',
    { timeout: 30_000 },
  )
  await expect(page.getByRole('button', { name: 'Manage Dice' })).toBeVisible()
}

async function centerX(page: Page, name: string) {
  const box = await page.getByRole('button', { name }).boundingBox()
  if (!box) throw new Error(`No bounding box for ${name}`)
  return box.x + box.width / 2
}

/**
 * The empty-favorites hint puts a full-screen tap catcher over the HUD so that
 * any tap dismisses it. jsdom cannot see stacking or hit tests, so the thing
 * that would actually hurt — a catcher that outlives its hint and silently eats
 * every tap — is only visible in a browser.
 */
test.describe('empty-favorites hint at 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('dismisses on a tap anywhere and hands the HUD back', async ({ page }) => {
    test.setTimeout(120_000)
    await openTable(page)

    await page.getByRole('button', { name: 'Manage Dice' }).click()
    const star = page.getByTestId('quick-slot-star-d20')
    // Visible with a stock (favorite-free) inventory — that is the whole point.
    await expect(star).toBeVisible({ timeout: 30_000 })

    await star.click()
    await expect(page.getByTestId('favorite-dice-empty-hint')).toBeVisible()

    // A tap on unrelated screen furniture, not on a close button.
    await page.mouse.click(195, 300)
    await expect(page.getByTestId('favorite-dice-empty-hint')).toHaveCount(0)
    await expect(page.getByTestId('favorite-dice-hint-backdrop')).toHaveCount(0)

    // The catcher is gone from the hit test too: the rail takes taps again.
    const slot = page.getByTestId('dice-quick-slot-d20')
    const box = (await slot.boundingBox())!
    // Reported as a testid rather than a boolean so a `null` hit (slot scrolled
    // out, layout shifted) fails loudly instead of passing as "not the catcher".
    const hitTestId = await page.evaluate(([x, y]) => {
      const element = document.elementFromPoint(x, y)
      return element?.closest('[data-testid]')?.getAttribute('data-testid') ?? null
    }, [box.x + box.width / 2, box.y + box.height / 2])
    expect(hitTestId).toBe('dice-quick-slot-d20')
  })
})

// Native coordinate input deliberately avoids locator auto-scrolling trash into view.
for (const mode of [
  { label: '360x640 pointer', width: 360, height: 640, touch: false, reduced: false },
  { label: '360x640 touch', width: 360, height: 640, touch: true, reduced: false },
  { label: '390x844 pointer', width: 390, height: 844, touch: false, reduced: false },
  { label: '390x844 touch', width: 390, height: 844, touch: true, reduced: false },
  { label: '1280x800 desktop', width: 1280, height: 800, touch: false, reduced: false },
  { label: '360x640 reduced touch', width: 360, height: 640, touch: true, reduced: true },
]) {
  test.describe(`menu lane regression ${mode.label}`, () => {
    test.use({
      viewport: { width: mode.width, height: mode.height },
      // Admit the ordinary desktop GPU before enabling native touch below.
      hasTouch: false,
      isMobile: false,
    })

    test('keeps trash painted and natively tappable without scrolling', async ({ page }, testInfo) => {
      test.setTimeout(90_000)
      await page.emulateMedia({ reducedMotion: mode.reduced ? 'reduce' : 'no-preference' })
      await page.addInitScript(() => localStorage.setItem('dicesuki-settings', JSON.stringify({ version: 1, state: { themeId: 'sunlit-glade-cel' } })))
      const storeUrl = watchStoreUrls(page)
      await openTable(page)
      const touchSession = mode.touch ? await page.context().newCDPSession(page) : null
      if (touchSession) await touchSession.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      await expect(page.getByTestId('solo-room')).not.toHaveAttribute('data-room-dice-count', '0')
      const activate = async (name: string) => {
        const button = page.getByRole('button', { name, exact: true })
        // Settle startup/overlay hit ownership for setup. Never auto-scroll trash.
        if (name !== 'Clear all dice') await button.click({ trial: true })
        const box = (await button.boundingBox())!
        if (touchSession) {
          await touchSession.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
          await touchSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        } else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      }
      await activate('Manage Dice')
      const trash = page.locator('#trash-drop-zone')
      await expect.poll(() => trash.evaluate(element => Number(getComputedStyle(element.parentElement!).opacity))).toBe(1)
      const bounds = await trash.evaluate(element => {
        const box = element.getBoundingClientRect()
        const scroll = document.querySelector('[data-testid="dice-toolbar-scroll"]')!
        const clips = []
        for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY)) {
            const rect = ancestor.getBoundingClientRect()
            clips.push({ top: rect.top + ancestor.clientTop, bottom: rect.top + ancestor.clientTop + ancestor.clientHeight })
          }
        }
        return {
          box: box.toJSON(), clips, scrollTop: scroll.scrollTop,
          inScroll: scroll.contains(element),
          hits: [4, box.height / 2, box.height - 4].map(y => {
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + y)
            return hit === element || element.contains(hit)
          }),
        }
      })
      await testInfo.attach('trash-paint-and-hit-bounds', { body: JSON.stringify(bounds, null, 2), contentType: 'application/json' })
      expect(bounds.scrollTop).toBe(0)
      expect(bounds.inScroll).toBe(false)
      expect(bounds.box.top).toBeGreaterThanOrEqual(0)
      expect(bounds.box.bottom).toBeLessThanOrEqual(mode.height - 70)
      expect(bounds.box.width).toBeGreaterThanOrEqual(48)
      expect(bounds.box.height).toBeGreaterThanOrEqual(44)
      expect(bounds.hits).toEqual([true, true, true])
      for (const clip of bounds.clips) {
        expect(bounds.box.top).toBeGreaterThanOrEqual(clip.top)
        expect(bounds.box.bottom).toBeLessThanOrEqual(clip.bottom)
      }
      await expect(page.getByTestId('rotate-view-button')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('menu-open.png') })
      await activate('Clear all dice')
      await expect(page.getByTestId('solo-room')).toHaveAttribute('data-room-dice-count', '0')
      await activate('Manage Dice')
      await expect(trash).toHaveCount(0)
      await activate('Table menu')
      await expect(page.getByTestId('rotate-view-button')).toBeVisible()
      await activate('Table menu')
      await expect(page.getByRole('button', { name: 'Shake to roll' })).toHaveCount(mode.width < 768 ? 1 : 0)
      await activate('Manage Dice')
      await expect(trash).toBeVisible()
      await activate('Roll History')
      await expect(page.getByRole('heading', { name: 'Roll History' })).toBeVisible()
      await expect(trash).toHaveCount(0)
      await page.getByRole('button', { name: 'Close panel' }).click()
      await expect(page.getByRole('button', { name: 'Close panel' })).toHaveCount(0)
      await expect(trash).toBeVisible()
      // Controlled drag presentation uses the same native target and retires on exit.
      await page.evaluate(async url => {
        const { useDragStore } = await import(url)
        useDragStore.setState({ draggedDiceId: 'hud-drop-presentation' })
      }, storeUrl('useDragStore'))
      await expect(trash).toHaveAttribute('aria-label', 'Drop die to remove from table')
      await activate('Manage Dice')
      await expect(trash).toHaveCount(0)
      await page.evaluate(async url => {
        const { useDragStore } = await import(url)
        useDragStore.setState({ draggedDiceId: null })
      }, storeUrl('useDragStore'))
    })
  })
}

async function expectTarget(button: Locator) {
  await expect(button).toBeVisible()
  await expect.poll(() => button.evaluate(element => {
    const box = element.getBoundingClientRect()
    const owner = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return {
      large: box.width >= 44 && box.height >= 44,
      inside: box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
      hittable: element.contains(owner),
    }
  })).toEqual({ large: true, inside: true, hittable: true })
}

for (const viewport of VIEWPORTS) {
  test.describe(`table controls at ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })

    test('keeps the score editable and every control in reach around the edge of the box', async ({ page }) => {
      test.setTimeout(90_000)
      await openTable(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const ticket = page.getByTestId('edit-table-roll')
      await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 20_000 })
      const shake = viewport.width < 768 ? ['Shake to roll'] : []
      for (const name of ['Table menu', 'Manage Dice', 'Saved rolls', 'Roll dice', 'Roll History', 'Rooms', ...shake]) {
        await expectTarget(button(name))
      }
      await expectTarget(ticket)
      // Multiplayer is one tap away in the header, and nowhere else.
      await expect(page.getByRole('banner').getByRole('button', { name: 'Rooms' })).toHaveCount(1)
      await expect(page.getByRole('button', { name: /join|create/i })).toHaveCount(0)
      const roll = await centerX(page, 'Roll dice')
      expect(roll).toBeGreaterThan(await centerX(page, 'Saved rolls'))
      expect(roll).toBeLessThan(await centerX(page, 'Roll History'))
      const navBox = (await page.getByRole('navigation', { name: 'Table actions' }).boundingBox())!
      const rollBox = (await button('Roll dice').boundingBox())!
      expect(rollBox.y + rollBox.height / 2).toBeCloseTo(navBox.y + navBox.height / 2, 0)

      await page.getByTestId('roll-grand-total').click()
      await expect(page.getByRole('dialog', { name: 'Edit roll' })).toBeVisible()
      await expect(button('Rooms').locator('xpath=ancestor::*[@inert]')).toHaveCount(1)
      expect(await button('Rooms').evaluate(element => {
        const rect = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      })).toBe(false)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(ticket).toBeFocused()

      await button('Manage Dice').click()
      const rail = page.getByTestId('dice-toolbar-rail')
      await expect(rail).toBeVisible()
      await expectTarget(button('Rooms'))
      await expectTarget(ticket)
      const railBox = (await rail.boundingBox())!
      const menuBox = (await button('Table menu').boundingBox())!
      expect(railBox.y).toBeGreaterThanOrEqual(menuBox.y + menuBox.height)
      expect(railBox.y + railBox.height).toBeLessThanOrEqual(navBox.y)
      const slots = page.locator('[data-testid^="dice-quick-slot-"]')
      await expect(slots).toHaveCount(6)
      for (const slot of await slots.all()) {
        await slot.scrollIntoViewIfNeeded()
        await expectTarget(slot)
      }
      await expectTarget(button('Clear all dice'))
      await button('Roll History').click()
      await expect(page.getByRole('heading', { name: 'Roll History' })).toBeVisible()
      await expect(rail).toHaveCount(0)
      await expect(button('Table menu').locator('xpath=ancestor::*[@inert]')).toHaveCount(1)
      await button('Close panel').click()
      await expect(rail).toBeVisible()
      await button('Manage Dice').click()

      // The logo and the occasional controls share a sidebar. The table keeps neither.
      const sidebar = page.getByRole('group', { name: 'Table options' })
      await expect(page.getByRole('img', { name: 'Dicesuki' })).toHaveCount(0)
      await button('Table menu').click()
      await expect(sidebar.getByRole('img', { name: 'Dicesuki' })).toBeInViewport({ ratio: 1 })
      await expectTarget(button('Table menu'))
      for (const item of await sidebar.getByRole('button').all()) await expectTarget(item)
      await page.mouse.click(viewport.width - 12, viewport.height / 2)
      await expect(sidebar).toHaveCount(0)
      await expect(button('Table menu')).toBeFocused()

      // One tap leaves the total and nothing else. The same spot brings it all back.
      const total = await page.getByTestId('roll-grand-total').innerText()
      const eye = (await button('Hide UI').boundingBox())!
      await page.mouse.click(eye.x + eye.width / 2, eye.y + eye.height / 2)
      await expect(ticket).toHaveCount(0)
      await expect(page.locator('.theme-hud').getByRole('button')).toHaveCount(1)
      await expect(page.getByTestId('roll-grand-total')).toHaveText(total)
      await expect(page.getByTestId('roll-grand-total')).toBeInViewport({ ratio: 1 })
      await page.mouse.click(eye.x + eye.width / 2, eye.y + eye.height / 2)
      await expectTarget(ticket)
      await expectTarget(button('Rooms'))
    })
  })
}

for (const viewport of VIEWPORTS) {
  test.describe(`shop at ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })
    test('only offers the shop with economy access and hands hit testing to it', async ({ page }) => {
      test.setTimeout(90_000)
      const storeUrl = watchStoreUrls(page)
      await openTable(page)
      const menu = page.getByRole('button', { name: 'Table menu' })
      const rail = page.getByTestId('dice-toolbar-rail')
      const rotate = page.getByTestId('rotate-view-button')
      await menu.click()
      await expect(rotate).toBeVisible()
      // Guests have no economy chrome. Exercise shop geometry only after a
      // local presentation fixture enables the existing account gate. No
      // credentials, entitlement, backend grant or purchase is involved.
      await expect(page.getByRole('button', { name: 'Shop', exact: true })).toHaveCount(0)
      await menu.click()
      await page.evaluate(async url => {
        const { useAuthStore } = await import(url)
        useAuthStore.setState({
          status: 'authenticated',
          economyAccess: true,
          user: {
            id: 'hud-layout-fixture-user',
            aud: 'authenticated',
            app_metadata: {},
            user_metadata: {},
            created_at: '2026-01-01T00:00:00Z',
          },
        })
      }, storeUrl('useAuthStore'))
      await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true')
      await menu.click()
      await page.getByRole('button', { name: 'Shop' }).click()
      const shop = page.getByRole('dialog', { name: 'Shop' })
      await expect(shop).toBeVisible()
      // Visibility precedes the native slide-in finishing. Measure the settled
      // dialog, not a still-translated descendant below the viewport.
      await expect.poll(() => shop.evaluate(element => ({
        top: element.getBoundingClientRect().top,
        opacity: Number(getComputedStyle(element).opacity),
      }))).toEqual({ top: 0, opacity: 1 })

      await expect(rotate).toHaveCount(0)
      await expect(rail).toHaveCount(0)

      // The odds/pity entry point is on screen without scrolling…
      const details = page.getByRole('button', { name: /banner details/i })
      await expect(details).toHaveCount(1)
      await expect(details).toBeVisible()
      const detailsBox = (await details.boundingBox())!
      expect(detailsBox.y).toBeGreaterThanOrEqual(0)
      expect(detailsBox.y + detailsBox.height).toBeLessThanOrEqual(viewport.height)

      // …and the topmost element over every pull CTA is that CTA.
      const ctas = page.locator('[data-testid="pull-cta-footer"] button')
      const ctaCount = await ctas.count()
      expect(ctaCount).toBeGreaterThan(0)
      for (let index = 0; index < ctaCount; index += 1) {
        const box = (await ctas.nth(index).boundingBox())!
        const hit = await page.evaluate(([x, y]) => {
          const element = document.elementFromPoint(x, y)
          return {
            inFooter: Boolean(element?.closest('[data-testid="pull-cta-footer"]')),
            tag: element?.tagName ?? null,
          }
        }, [box.x + box.width / 2, box.y + box.height / 2])
        expect(hit).toMatchObject({ inFooter: true })
      }

      // The pull controls end on screen, and leave room to see the banner.
      const controls = (await page.getByTestId('pull-cta-footer').boundingBox())!
      expect(controls.y + controls.height).toBeLessThanOrEqual(viewport.height)
      const banner = (await page.getByRole('tablist', { name: 'Banner class' }).locator('..').boundingBox())!
      expect(banner.height).toBeGreaterThan(100)

      // ── The shell has one close affordance plus Escape ──────────────────
      await expect(page.getByRole('button', { name: 'Close Banners' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Close Shop' })).toBeVisible()
      await expect(page.getByRole('tab', { name: /wallet & bundles/i })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(shop).toHaveCount(0)
      // The synthetic guest → account transition above remounts the solo room,
      // so this new table has no retained open menu. Its room entry returns.
      await expect(rail).toHaveCount(0)
      await expectTarget(page.getByRole('button', { name: 'Rooms' }))
    })
  })
}

for (const viewport of VIEWPORTS) {
  test.describe(`score ticket at ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })
    test('folds a crowd into one chip per type without moving or widening the ticket', async ({ page }) => {
      test.setTimeout(90_000)
      const storeUrl = watchStoreUrls(page)
      await openTable(page)
      const total = page.getByTestId('roll-grand-total')
      await expect(total).toHaveText(/^\d+$/, { timeout: 20_000 })
      const ticket = page.getByTestId('edit-table-roll')
      const top = (await ticket.boundingBox())!.y
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Saved rolls').click()
      await button('New roll').click()
      for (const type of ['D4', 'D6', 'D8', 'D10', 'D12', 'D20']) await button(`Add 1 ${type} die`).click()
      for (const key of ['Select 1d6', 'Numbers', '1', '2']) await button(key).click()
      await button('Roll now').click()
      await expect(page.getByTestId('solo-room')).toHaveAttribute('data-roll-started-sequence', '1', { timeout: 30_000 })
      const chips = page.getByTestId('result-type-chip')
      await expect(chips.locator('span')).toHaveText(['D4', '12 D6', 'D8', 'D10', 'D12', 'D20'], { timeout: 30_000 })
      await expect(total).toHaveText(/^\d+$/, { timeout: 30_000 })
      await expect(page.getByTestId('result-die-chip')).toHaveCount(0)
      const faces = await page.evaluate(async url => {
        const { useMultiplayerStore } = await import(url)
        const sums: Record<string, number> = {}
        for (const { diceType, faceValue } of useMultiplayerStore.getState().dice.values()) sums[diceType] = (sums[diceType] ?? 0) + faceValue
        return sums
      }, storeUrl('useMultiplayerStore'))
      const sums = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'].map(type => faces[type])
      await expect(chips.locator('strong')).toHaveText(sums.map(String))
      // Type and number read as one line of text. Only the weight tells them apart.
      for (const chip of await chips.all()) {
        const [type, number] = await chip.evaluate(pill => [...pill.children].map(part => {
          const { top, bottom } = part.getBoundingClientRect()
          return { line: [getComputedStyle(part).fontSize, top, bottom], weight: Number(getComputedStyle(part).fontWeight) }
        }))
        expect(number.line).toEqual(type.line)
        expect(number.weight).toBeGreaterThan(type.weight)
      }
      await expect(total).toHaveText(String(sums.reduce((sum, value) => sum + value, 0)))
      await expectTarget(ticket)
      expect((await ticket.boundingBox())!.y).toBe(top)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
      for (const chip of await chips.all()) await expect(chip).toBeInViewport({ ratio: 1 })
      // Nor may the dice rail push any of them off the edge. Where they no longer fit, a player can scroll to the last one.
      await button('Manage Dice').click()
      await expect(page.getByTestId('dice-toolbar-rail')).toBeVisible()
      const row = chips.first().locator('..')
      if (await row.evaluate(element => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight)) {
        await expect(chips.first()).toBeInViewport({ ratio: 1 })
        await row.hover()
        await page.mouse.wheel(600, 600)
        // Scrolling stops on a whole pixel, which can leave a sliver out of view.
        await expect(chips.last()).toBeInViewport({ ratio: 0.95 })
        await page.mouse.wheel(-600, -600)
      } else {
        for (const chip of await chips.all()) await expect(chip).toBeInViewport({ ratio: 1 })
      }
      // The longest notice a roll can leave still ends above the dock.
      await page.evaluate(async url => {
        const { useDiceStore } = await import(url)
        useDiceStore.getState().setRollNotice('2 dice in this roll are no longer in your collection, so basic dice were rolled instead. You ran out of owned dice, so 10 basic dice filled in.')
      }, storeUrl('useDiceStore'))
      const notice = (await page.getByTestId('roll-notice').boundingBox())!
      const dock = (await page.getByRole('navigation', { name: 'Table actions' }).boundingBox())!
      expect(notice.y + notice.height).toBeLessThanOrEqual(dock.y)
      await expect(chips.first()).toBeInViewport({ ratio: 1 })
      await button('Manage Dice').click()
      await button('Table menu').click()
      await button('Settings').click()
      await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    })
  })
}
