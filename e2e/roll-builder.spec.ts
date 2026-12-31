import { expect, test, type Page } from '@playwright/test'
import { watchStoreUrls } from './loadedStore'

const VIEWPORTS = [
  { label: '360x640', width: 360, height: 640, desktop: false },
  { label: '390x844', width: 390, height: 844, desktop: false },
  { label: '1280x800', width: 1280, height: 800, desktop: true },
] as const

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear())
})

async function openBuilder(page: Page) {
  await page.goto('/')
  // Wait for the table's own reveal edge instead of hiding a cold 3D boot inside
  // a click timeout (issue #222). A generous timeout on an action is a guess at
  // how long booting takes; this is the boot reporting that it finished.
  await expect(page.getByTestId('solo-room')).toHaveAttribute(
    'data-table-revealed',
    'true',
    { timeout: 60_000 },
  )
  await page.getByRole('button', { name: 'Saved rolls' }).click()
  await page.getByRole('button', { name: 'New roll', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Roll formula' })).toBeVisible()
}

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })

    test('builds a roll with real fields, free counts and a hard dice cap', async ({ page }) => {
      test.setTimeout(180_000)
      await openBuilder(page)

      const saveButton = page.getByRole('button', { name: 'Save roll', exact: true })
      const roll = page.getByRole('button', { name: 'Roll now' })
      await expect(saveButton).toBeDisabled()
      await expect(roll).toBeDisabled()
      await expect(page.getByText('Choose a die', { exact: true })).toBeVisible()

      const press = async (...names: string[]) => {
        for (const name of names) await page.getByRole('button', { name, exact: true }).click()
      }
      // ── A count, a die and a bonus on each one, typed the way they read ──
      await press('Numbers', '4', 'Dice', 'Add 1 D4 die')
      await expect(page.getByRole('button', { name: 'Select 4d4' })).toBeVisible()
      await press('Clear', 'Numbers', '4', 'Open bracket', 'Dice', 'Add 1 D4 die', 'Add', 'Numbers', '1', 'Close bracket')
      await expect(page.getByText('Range: 8 - 20')).toBeVisible()

      // ── The room dice cap ───────────────────────────────────────────────
      await press('Clear', '3', '1', 'Dice', 'Add 1 D4 die')
      const capacityError = page.getByTestId('roll-capacity-error')
      await expect(capacityError).toContainText('Rolls are limited to 30 dice')
      await expect(capacityError).toContainText('This roll uses 31')
      await expect(saveButton).toBeDisabled()

      // Back under the cap re-enables saving
      await press('One fewer die')
      await expect(capacityError).toHaveCount(0)
      await expect(saveButton).toBeEnabled()

      const formula = page.getByRole('group', { name: 'Roll formula' })
      await expect(formula.getByRole('button', { name: 'Select 30d4' })).toBeVisible()
      await expect(page.getByText('Range: 30 - 120')).toBeVisible()
      await expect(roll).toBeEnabled()

      // The compact calculator stacks the preview, keys and actions in one sheet.
      const dialog = page.getByRole('dialog')
      const sheet = (await dialog.boundingBox())!
      const preview = (await formula.boundingBox())!
      const key = (await page.getByRole('button', { name: 'Add 1 D4 die' }).boundingBox())!
      const save = (await saveButton.boundingBox())!
      expect(key.y).toBeGreaterThanOrEqual(preview.y + preview.height)
      expect(save.y).toBeGreaterThanOrEqual(key.y + key.height)
      expect(sheet.x + sheet.width).toBeLessThanOrEqual(viewport.width + 1)
      if (viewport.desktop) {
        expect(sheet.width).toBeCloseTo(456, 0)
        expect(sheet.x).toBeGreaterThan(viewport.width / 2)
      } else {
        expect(sheet.x).toBeCloseTo(0, 0)
        expect(sheet.width).toBeCloseTo(viewport.width, 0)
      }
      const content = dialog.locator('[data-sheet-content]')
      expect(await content.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await saveButton.scrollIntoViewIfNeeded()
      await expect(saveButton).toBeInViewport({ ratio: 1 })
      await expect(roll).toBeInViewport({ ratio: 1 })
      await saveButton.click()

      // ── The name/description fields render as fields ────────────────────
      const nameField = page.getByLabel('Roll name')
      const chrome = await nameField.evaluate((el) => {
        const style = getComputedStyle(el)
        return {
          borderWidth: parseFloat(style.borderTopWidth),
          borderStyle: style.borderTopStyle,
          background: style.backgroundColor,
        }
      })
      expect(chrome.borderStyle).toBe('solid')
      expect(chrome.borderWidth).toBeGreaterThan(0)
      expect(chrome.background).not.toBe('rgba(0, 0, 0, 0)')

      const descriptionField = page.getByLabel('Description')
      await expect(descriptionField).toBeEditable()

      // Focus produces a visible ring
      await nameField.focus()
      const ring = await nameField.evaluate((el) => {
        const style = getComputedStyle(el)
        return { width: parseFloat(style.outlineWidth), style: style.outlineStyle }
      })
      expect(ring.style).toBe('solid')
      expect(ring.width).toBeGreaterThanOrEqual(2)

      // ── Inline validation replaces alert() ──────────────────────────────
      let alerted = false
      page.on('dialog', async (dialog) => { alerted = true; await dialog.dismiss() })
      await nameField.press('Tab')
      await expect(descriptionField).toBeFocused()
      await expect(page.getByText('Enter a roll name.')).toBeVisible()
      await expect(nameField).toHaveAttribute('aria-invalid', 'true')
      await expect(page.getByRole('button', { name: /Save Roll/i })).toBeDisabled()

      await nameField.fill('Verification roll')

      await descriptionField.fill('Thirty four-sided dice')
      await expect(saveButton).toBeEnabled()
      expect(alerted).toBe(false)

      // Saving returns to the list
      await saveButton.click()
      await expect(page.getByRole('heading', { name: 'Verification roll' })).toBeVisible()
      await expect(page.getByText('Thirty four-sided dice')).toBeVisible()
      await expect(page.getByText('30d4', { exact: true })).toBeVisible()
    })
  })
}

test.describe('owned dice safety at 1280x800', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  /**
   * The default inventory is EMPTY — basic dice are the playable floor and
   * nothing is seeded any more — so a test about OWNED dice has to bring its
   * own. Written at the current persist version so the store hydrates it as-is.
   */
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const die = {
        id: 'die_owned_d20_1',
        type: 'd20',
        setId: 'adventurer-starter',
        rarity: 'common',
        appearance: { baseColor: '#2563eb', accentColor: '#ffffff', material: 'plastic' },
        vfx: {},
        name: 'Owned d20',
        isFavorite: false,
        isLocked: false,
        source: 'gacha_standard',
        assignedToRolls: [],
        acquiredAt: 1_700_000_000_000,
        stats: { timesRolled: 0, totalValue: 0, critsRolled: 0, failsRolled: 0 },
      }
      window.localStorage.setItem('dicesuki-player-inventory', JSON.stringify({
        state: {
          dice: [die],
          localDice: [die],
          assignments: {},
          localAssignments: {},
          serverCopiesActive: false,
          currency: { coins: 0, gems: 0, standardTokens: 0, premiumTokens: 0 },
        },
        version: 5,
      }))
    })
  })

  test('keeps an owned die while a multi-digit count is typed', async ({ page }) => {
    test.setTimeout(180_000)
    const storeUrl = watchStoreUrls(page)
    await openBuilder(page)

    // Arrange — an entry backed by a real owned die. Owned dice are chosen in
    // the per-entry picker now; the builder no longer carries a standing grid.
    await page.getByRole('button', { name: 'Add 1 D20 die' }).click()
    await page.getByTestId('dice-entry-picker-trigger').click()
    const picker = page.getByTestId('roll-dice-picker')
    const ownedTile = picker.getByRole('button', { name: /^Pin / }).first()
    await expect(ownedTile).toBeVisible()
    const dieName = (await ownedTile.getAttribute('aria-label'))!.replace(/^Pin /, '')
    await ownedTile.click()
    await picker.getByRole('button', { name: 'Done' }).click()

    const trigger = page.getByTestId('dice-entry-picker-trigger')
    await expect(trigger).toBeFocused()
    await expect(trigger).toContainText(dieName)

    // Act — type "12" over the die; passing through "1" must not lose the pin
    for (const name of ['Select 1d20', 'Numbers', '1', '2']) await page.getByRole('button', { name, exact: true }).click()

    // Assert — still one specific owned die, now padded with generic dice
    await expect(page.getByRole('button', { name: 'Select 12d20' })).toBeVisible()
    await expect(page.getByText(/Removed from this roll/)).toHaveCount(0)
    await expect(trigger).toContainText(`${dieName}, 11 auto`)
    const save = page.getByRole('button', { name: 'Save roll', exact: true })
    await save.click()
    await page.getByLabel('Roll name').fill('Owned die growth')
    await save.click()
    await page.getByRole('button', { name: 'Roll Owned die growth' }).click()
    await expect(page.getByTestId('solo-room')).toHaveAttribute('data-room-dice-count', '12')
    const chips = page.getByTestId('result-type-chip')
    await expect(chips).toHaveText(/^12 D20\d+$/, { timeout: 60_000 })
    const ownedIds = await page.evaluate(async path => {
      const { useMultiplayerStore } = await import(path)
      const ids: string[] = []
      for (const die of useMultiplayerStore.getState().dice.values()) {
        if (die.presentation?.inventoryDieId) ids.push(die.presentation.inventoryDieId)
      }
      return ids
    }, storeUrl('useMultiplayerStore'))
    expect(ownedIds).toEqual(['die_owned_d20_1'])

    // The result ticket must reopen the actual recipe, including its pin.
    const ticket = page.getByTestId('edit-table-roll')
    await expect(ticket).toHaveAccessibleName(/^Edit roll: Owned die growth, total \d+$/)
    await ticket.click()
    await expect(trigger).toContainText(`${dieName}, 11 auto`)
    for (const name of ['Add', 'Numbers', '3', 'Select 12d20', 'Open bracket', 'Close bracket', 'Multiply', '2']) {
      await page.getByRole('button', { name, exact: true }).click()
    }
    await expect(page.getByText('Range: 30 - 486')).toBeVisible()
    await page.getByRole('button', { name: 'Roll now' }).click()
    await expect(ticket).toHaveAccessibleName(/^Edit roll: Owned die growth \(edited\), total \d+$/, { timeout: 60_000 })
    await expect(chips).toHaveText(/^12 D20\d+$/)
    const score = (Number(await chips.locator('strong').innerText()) + 3) * 2
    await expect(page.getByTestId('roll-grand-total')).toHaveText(String(score))
    await page.getByRole('button', { name: 'Roll History' }).click()
    const history = page.getByTestId('history-roll')
    await expect(history).toHaveCount(2)
    await expect(history.first().getByTestId('history-total')).toHaveText(String(score))
  })
})

for (const [width, height] of [[320, 568], [390, 844], [667, 375], [1280, 800]]) {
  test(`the calculator holds still at ${width}x${height}, whatever is typed`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height })
    await openBuilder(page)
    const press = async (...names: string[]) => {
      for (const name of names) await page.getByRole('button', { name, exact: true }).click()
    }
    const measure = () => page.evaluate(() => ['[role=dialog]', '.term-strip', '.roll-source', '.roll-pad', '.pad-pages', '.pad-clear', '.roll-commit'].map(part => {
      const { x, y, width, height } = document.querySelector(part)!.getBoundingClientRect()
      return [part, x, y, width, height].join(' ')
    }))
    // Wait for the sheet to finish sliding in.
    await expect.poll(() => page.evaluate(() => document.querySelector('[role=dialog]')!.getBoundingClientRect().bottom - innerHeight)).toBe(0)
    const settled = await measure()

    const steps = [
      ['Numbers', '2'], ['Open bracket'], ['Dice', 'Add 1 D20 die'], ['Add', 'Numbers', '1'], ['Close bracket'], ['Rules'], ['Reroll ≤', 'At least'],
      ['Dice', 'Add', 'Add 1 D4 die', 'Add 1 D6 die', 'Add 1 D8 die', 'Add 1 D12 die', 'Add 1 D100 roll'], ['Numbers', 'Select 1d6', '9', '9'], ['Clear'],
    ]
    for (const step of steps) {
      await press(...step)
      expect(await measure(), step.join(', ')).toEqual(settled)
    }
    // Every key on every page can be hit without scrolling, from the moment the page is chosen.
    await press('Dice', 'Add 1 D6 die')
    for (const name of ['Numbers', 'Dice', 'Rules']) {
      expect(await page.evaluate(async page => {
        document.querySelector<HTMLElement>(`.pad-pages [aria-label="${page}"]`)!.click()
        await Promise.resolve()
        return [...document.querySelectorAll('.roll-calculator button')].filter(button => {
          if (button.closest('[inert]')) return false
          const box = button.getBoundingClientRect()
          return !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }).map(button => button.getAttribute('aria-label') ?? button.textContent)
      }, name), name).toEqual([])
    }
  })
}
