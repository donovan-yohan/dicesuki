import { expect, test, type Page } from '@playwright/test'
import { watchStoreUrls } from './loadedStore'

/**
 * Advanced roll mechanics, measured in a real browser against the live wasm room.
 *
 * The mechanics themselves are unit-tested deterministically in
 * `src/lib/savedRollPlan.test.ts` (scoring) and
 * `src/lib/savedRollExecution.test.ts` (wave orchestration, against a fake room
 * with scripted faces). What cannot be faked there — and so lives here — is
 * that the *real* engine actually spawns the extra dice, that the HUD shows
 * which of them were kept, and that the panel lays out at 360px.
 *
 * Face values from the wasm room are genuinely random, so assertions are on
 * relationships that hold for every outcome (the kept d20 is the higher of the
 * two; the total equals the kept face) rather than on fixed numbers. Exploding
 * cannot be forced to trigger, so its browser coverage is the builder contract
 * plus a completed roll — the chain arithmetic is unit-tested.
 *
 * Manual run: `npm run test:e2e:roll-advanced`
 */

const VIEWPORTS = [
  { label: '360x640', width: 360, height: 640, desktop: false },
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

async function saveAdvanced(page: Page, name: string) {
  const save = page.getByRole('button', { name: 'Save roll', exact: true })
  await save.click()
  await page.getByLabel('Roll name').fill(name)
  await save.click()
}

async function press(page: Page, ...names: string[]) {
  for (const name of names) await page.getByRole('button', { name, exact: true }).click()
}

const term = (page: Page, formula: string) => page.getByRole('button', { name: `Select ${formula}`, exact: true })

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1)
}

for (const viewport of VIEWPORTS) {
  test.describe(`advanced options at ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })

    test('puts every rule on the keypad and keeps the formula honest', async ({ page }) => {
      test.setTimeout(180_000)
      await openBuilder(page)
      await press(page, 'Numbers', '4', 'Dice', 'Add 1 D6 die', 'Rules')

      // One tap turns a rule on, the steppers adjust it, another tap turns it off.
      await press(page, 'Keep best')
      await expect(term(page, '4d6 kh3')).toBeVisible()
      await press(page, 'Lower Keep best')
      await expect(term(page, '4d6 kh2')).toBeVisible()
      await press(page, 'Keep worst', 'Lower Keep worst')
      await expect(term(page, '4d6 kl2')).toBeVisible()

      await press(page, 'Explode on')
      await expect(term(page, '4d6! kl2')).toBeVisible()
      await press(page, 'Lower Explode on')
      await expect(term(page, '4d6!5 kl2')).toBeVisible()
      await press(page, 'Raise Explode on')

      await press(page, 'Reroll ≤', 'Raise Reroll ≤')
      await expect(term(page, '4d6! kl2 r≤2')).toBeVisible()

      await press(page, 'Count successes ≥')
      await expect(term(page, '4d6! kl2 r≤2 ≥5')).toBeVisible()
      await press(page, 'Count successes ≥ 5')

      // Limits on a face are not part of the notation.
      await press(page, 'At least')
      await expect(term(page, '4d6! kl2 r≤2')).toBeVisible()
      await expect(page.getByText('Range: 4 - 12+', { exact: true })).toBeVisible()

      await expectNoSidewaysScroll(page)
      await expect(page.getByRole('button', { name: 'Save roll' })).toBeEnabled()
    })

    test('gives a single die advantage or disadvantage in one tap', async ({ page }) => {
      test.setTimeout(180_000)
      await openBuilder(page)
      await press(page, 'Add 1 D20 die', 'Rules', 'Keep best')
      await expect(term(page, '2d20 kh1')).toBeVisible()
      await press(page, 'Keep worst')
      await expect(term(page, '2d20 kl1')).toBeVisible()
      await expectNoSidewaysScroll(page)
    })
  })
}

test.describe('percentile entries at 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('offers keep/drop for a d100 but not exploding or reroll', async ({ page }) => {
    test.setTimeout(180_000)
    await openBuilder(page)
    await press(page, 'Add 1 D100 roll', 'Rules')
    await expect(page.getByRole('button', { name: 'Explode on', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Reroll ≤', exact: true })).toBeDisabled()

    // Keep/drop works on whole pairs, and limits on the combined 1-100 result.
    await press(page, 'Keep best', 'At most')
    await expect(term(page, '2d100 kh1')).toBeVisible()
    await expect(page.getByText('Range: 1 - 99', { exact: true })).toBeVisible()

    // A pair consumes two slots. Check the actual limit instead of a counter.
    await press(page, 'Select 2d100 kh1', 'Numbers', '1', '6')
    await expect(page.getByTestId('roll-capacity-error')).toContainText('This roll uses 32')
    await press(page, 'Backspace', '5')
    await expect(page.getByTestId('roll-capacity-error')).toHaveCount(0)
    await expectNoSidewaysScroll(page)
  })
})

for (const saved of [false, true]) {
  test(`HUD spam Roll stays reentrant during ${saved ? 'saved-roll waves' : 'ordinary rolling'}`, async ({ page }) => {
    test.setTimeout(120_000)
    const storeUrl = watchStoreUrls(page)
    if (saved) {
      await openBuilder(page)
      await press(page, 'Add 1 D6 die', 'Rules', 'Reroll ≤')
      await saveAdvanced(page, 'Reentrant saved roll')
      await expect(page.getByRole('button', { name: 'Roll Reentrant saved roll' })).toBeVisible()
    } else {
      await page.goto('/')
      await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 60_000 })
    }

    // Observe the real stores read-only; every launch goes through the native
    // pointer target, so disabled controls or a tap-stealing overlay cannot pass.
    await page.evaluate(async ([mpPath, dicePath]) => {
      const { useMultiplayerStore: mp } = await import(mpPath)
      const { useDiceStore: dice } = await import(dicePath)
      const clicks: Array<{ trusted: boolean; rolling: number; pending: boolean; sequence: number }> = []
      const probe = { clicks, read: () => ({
        sequence: mp.getState().rollStartedSequence,
        pending: dice.getState().savedRollWavesPending,
        rolling: dice.getState().rollingDice.size,
        rows: dice.getState().rollHistory.length,
        requests: mp.getState().pendingLocalRolls.length,
        savedName: dice.getState().activeSavedRoll?.name,
      }) }
      Reflect.set(window, '__reentrantRollProbe', probe)
      document.addEventListener('click', (event) => {
        if (!(event.target instanceof Element)) return
        if (!event.target.closest('button[data-nav-item="ROLL"]')) return
        const state = probe.read()
        clicks.push({ trusted: event.isTrusted, rolling: state.rolling, pending: state.pending, sequence: state.sequence })
      }, true)
    }, [storeUrl('useMultiplayerStore'), storeUrl('useDiceStore')])
    const readState = () => page.evaluate(() => Reflect.get(window, '__reentrantRollProbe').read())
    const initialSequence = (await readState()).sequence
    await page.getByRole('button', {
      name: saved ? 'Roll Reentrant saved roll' : 'Roll dice', exact: true,
    }).click()
    await expect.poll(async () => {
      const state = await readState()
      return state.sequence > initialSequence && state.rolling > 0
    }).toBe(true)

    const button = page.getByRole('button', { name: 'Roll dice', exact: true })
    await expect(button).toBeVisible()
    await expect(button).toBeEnabled()
    // The saved-roll sheet exits above the already-visible HUD for 200ms.
    // Wait for its native hit target to be released, not a fixed delay.
    await expect.poll(() => button.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })).toBe(true)
    const before = await readState()
    expect(before.pending).toBe(saved)
    expect(before.rolling).toBeGreaterThan(0)
    const bounds = await button.boundingBox()
    expect(bounds).not.toBeNull()
    // Fixed target, no actionability retries between taps: this is a rapid
    // native burst, not five DOM .click() calls that bypass browser hit testing.
    for (let i = 0; i < 5; i++) {
      await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2)
    }
    await expect.poll(async () => (await readState()).sequence).toBe(before.sequence + 5)
    const clicks = await page.evaluate(() => Reflect.get(window, '__reentrantRollProbe').clicks)
    expect(clicks).toHaveLength(saved ? 5 : 6)
    for (const click of clicks.slice(saved ? 0 : 1)) {
      expect(click.trusted).toBe(true)
      expect(click.rolling).toBeGreaterThan(0)
      expect(click.pending).toBe(saved)
    }
    await expect.poll(async () => {
      const { pending, rolling, rows, requests } = await readState()
      return { pending, rolling, rows, requests }
    }, { timeout: 60_000 }).toEqual({ pending: false, rolling: 0, rows: 1, requests: 0 })
    if (saved) expect((await readState()).savedName).toBe('Reentrant saved roll')
  })
}

test.describe('physical execution at 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('rolls advantage as two real dice and scores only the kept one', async ({ page }) => {
    test.setTimeout(240_000)
    await openBuilder(page)

    // Arrange — 2d20 keep highest 1
    await press(page, 'Add 1 D20 die', 'Rules', 'Keep best')
    await expect(term(page, '2d20 kh1')).toBeVisible()
    await saveAdvanced(page, 'Advantage attack')

    // Act — execute it in the live wasm room
    await page.getByRole('button', { name: 'Roll Advantage attack' }).click()

    // Assert — the panel closes and both dice physically land
    await expect(page.getByRole('button', { name: 'Roll Advantage attack' })).toHaveCount(0)
    const chips = page.getByTestId('result-die-chip')
    await expect(chips).toHaveCount(2, { timeout: 60_000 })
    await expect(page.getByTestId('roll-grand-total')).not.toHaveText('?', { timeout: 60_000 })

    // Exactly one die is kept and one is dropped
    const kept = page.getByTestId('result-die-chip').and(page.locator('[data-dropped="false"]'))
    const dropped = page.getByTestId('result-die-chip').and(page.locator('[data-dropped="true"]'))
    await expect(kept).toHaveCount(1)
    await expect(dropped).toHaveCount(1)
    await expect(page.getByTestId('roll-dropped-hint')).toHaveText('1 dropped')

    // The kept die is the higher roll, and it alone is the total
    const keptValue = Number(await kept.locator('strong').innerText())
    const droppedValue = Number(await dropped.locator('strong').innerText())
    const total = Number(await page.getByTestId('roll-grand-total').innerText())

    expect(Number.isFinite(keptValue)).toBe(true)
    expect(Number.isFinite(droppedValue)).toBe(true)
    expect(keptValue).toBeGreaterThanOrEqual(droppedValue)
    expect(total).toBe(keptValue)

    // A dropped die is visibly struck out, not silently missing
    await expect(dropped).toHaveCSS('text-decoration-line', 'line-through')
  })

  test('completes an exploding roll without stranding the table', async ({ page }) => {
    test.setTimeout(240_000)
    await openBuilder(page)

    // Arrange — 3d4!, which triggers often enough to exercise the wave path
    await press(page, 'Numbers', '3', 'Dice', 'Add 1 D4 die', 'Rules', 'Explode on')
    await expect(term(page, '3d4!')).toBeVisible()
    await saveAdvanced(page, 'Exploding burst')

    // Act
    await page.getByRole('button', { name: 'Roll Exploding burst' }).click()

    // Assert — the roll resolves; explosions may or may not have fired, but the
    // table always comes to rest with at least the three base dice and a total.
    await expect(page.getByRole('button', { name: 'Roll Exploding burst' })).toHaveCount(0)

    // Read the total and every face in ONE evaluate, retried as a unit. An
    // explosion wave can land between two separate reads, which would compare
    // a total from before the wave against faces from after it.
    await expect(async () => {
      const snapshot = await page.evaluate(() => {
        const totalText = document.querySelector('[data-testid="roll-grand-total"]')?.textContent
        // A long chain folds into one "9 D4" chip that carries the sum.
        const chips = Array.from(document.querySelectorAll('[data-testid="result-die-chip"], [data-testid="result-type-chip"]'))
        return {
          totalText,
          dice: Number(document.querySelector('[data-testid="solo-room"]')?.getAttribute('data-room-dice-count')),
          dropped: chips.filter((c) => c.getAttribute('data-dropped') === 'true').length,
          faces: chips.map((c) => Number(c.querySelector('strong')?.textContent ?? 'NaN')),
        }
      })

      expect(snapshot.totalText).toBeDefined()
      expect(snapshot.totalText).not.toBe('?')
      expect(snapshot.dice).toBeGreaterThanOrEqual(3)
      expect(snapshot.faces.length).toBeGreaterThan(0)
      expect(snapshot.faces.every(Number.isFinite)).toBe(true)
      // Exploding never drops dice — every face that landed counts
      expect(snapshot.dropped).toBe(0)
      expect(Number(snapshot.totalText)).toBe(
        snapshot.faces.reduce((sum, face) => sum + face, 0),
      )
    }).toPass({ timeout: 90_000 })
  })

  test('resets an exploded roll to its own dice, and the next throw explodes afresh', async ({ page }) => {
    test.setTimeout(240_000)
    await openBuilder(page)
    // Twenty d4s all miss their 4 about once in 300 throws, so allow a few.
    await press(page, 'Numbers', '2', '0', 'Dice', 'Add 1 D4 die', 'Rules', 'Explode on')
    await saveAdvanced(page, 'Exploding burst')
    await press(page, 'Roll Exploding burst')
    const reset = page.getByRole('button', { name: 'Reset to 20 dice', exact: true })
    const table = page.getByTestId('solo-room')
    const total = page.getByTestId('roll-grand-total')

    for (let round = 0; round < 2; round++) {
      await expect(async () => {
        if (await reset.isVisible()) return
        if (/^\d+$/.test(await total.innerText())) await press(page, 'Roll dice')
        await expect(reset).toBeVisible({ timeout: 30_000 })
      }).toPass({ timeout: 90_000 })
      expect(Number(await table.getAttribute('data-room-dice-count'))).toBeGreaterThan(20)
      if (round === 0) await page.screenshot({ path: 'e2e/screenshots/roll-reset.png' })
      const before = Number(await total.innerText())
      await reset.click()
      await expect(table).toHaveAttribute('data-room-dice-count', '20')
      await expect(reset).toHaveCount(0)
      expect(Number(await total.innerText())).toBeLessThan(before)
      await expect(page.getByTestId('edit-table-roll')).toHaveAccessibleName(/^Edit roll: Exploding burst, total \d+$/)
      await press(page, 'Roll dice')
    }
  })
})
