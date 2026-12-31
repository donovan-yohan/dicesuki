import { expect, test, type Page } from '@playwright/test'

/**
 * d100 percentile end-to-end (slice S5).
 *
 * Builds a percentile roll in the real builder, executes it against the live
 * in-browser wasm room, and proves that the tens+ones PAIR settles and reads as
 * one combined 1-100 result. Also guards the d10 regression: a plain d10 entry
 * must still spawn one die and read 0-9.
 *
 * Manual run: `npm run test:e2e:d100`
 */

async function openBuilder(page: Page) {
  await page.goto('/')
  const room = page.getByTestId('solo-room')
  await expect(room).toHaveAttribute('data-connection-status', 'connected', { timeout: 30_000 })
  // Connected only means the room answered — the renderer behind it is still
  // cold-starting, and this suite then drives the HUD and reads result chips off
  // real rolls. Wait for the table to actually be up (issue #222).
  await expect(room).toHaveAttribute('data-table-revealed', 'true', { timeout: 30_000 })

  await page.getByRole('button', { name: 'Saved rolls' }).click()
  await page.getByRole('button', { name: 'New roll', exact: true }).click()
  return room
}

async function saveAndRoll(page: Page, name: string) {
  const save = page.getByRole('button', { name: 'Save roll', exact: true })
  await save.click()
  await page.getByLabel('Roll name').fill(name)
  await save.click()
  await page.getByRole('button', { name: `Roll ${name}`, exact: true }).click()
}

test('rolls a d100 as a tens+ones pair and reports one 1-100 result', async ({ page }) => {
  test.setTimeout(90_000)

  const room = await openBuilder(page)
  await page.getByRole('button', { name: 'Add 1 D100 roll' }).click()

  // The builder reads the pair as a single d100 with a 1-100 range.
  await expect(page.getByRole('button', { name: 'Select 1d100', exact: true })).toBeVisible()
  await expect(page.getByText('Range: 1 - 100')).toBeVisible()

  await saveAndRoll(page, 'Percentile check')

  // Exactly two physical dice hit the table: the tens die and the ones d10.
  await expect(room).toHaveAttribute('data-room-dice-count', '2')
  await expect(room).toHaveAttribute('data-room-dice-types', 'd10,d10tens')
  await expect(room).toHaveAttribute('data-roll-started-sequence', '1')

  // Both settle, and the HUD collapses them into ONE combined D100 chip.
  // (DiceChip renders the label as `<span title="...">`; matching on the text
  // alone would also match a D10 chip's container, whose text is "D10" + "0".)
  const chip = page.getByTestId('result-die-chip').filter({ has: page.getByText('D100', { exact: true }) })
  await expect(chip).toBeVisible({ timeout: 30_000 })

  await expect(page.getByTestId('result-die-chip')).toHaveCount(1)
  const combined = await chip.locator('strong').textContent()
  const value = Number(combined)
  expect(Number.isInteger(value)).toBe(true)
  expect(value).toBeGreaterThanOrEqual(1)
  expect(value).toBeLessThanOrEqual(100)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(String(value))

  await page.screenshot({ path: test.info().outputPath('d100-percentile-result.png'), fullPage: true })

  // History records the same combined value, not two loose halves.
  await page.getByRole('button', { name: 'Roll History' }).click()
  // The history rows collapse the pair into a D100 row whose sub-label spells it
  // out as `<tens padded> + <ones>` (the HUD chip keeps its own D100 label).
  const history = page.getByTestId('history-roll')
  await expect(history).toHaveCount(1)
  await expect(history.getByText('D100', { exact: true })).toHaveCount(1)
  const halves = history.getByText(/^\d{2} \+ \d$/)
  await expect(halves).toBeVisible()
  const [tens, ones] = (await halves.innerText()).split(' + ').map(Number)
  expect(value).toBe(tens + ones || 100)
  await expect(history.getByText(String(value), { exact: true }).first()).toBeVisible()

  await page.screenshot({ path: test.info().outputPath('d100-percentile-history.png'), fullPage: true })
})

test('keeps the pair combined with or without the roll that threw it', async ({ page }) => {
  test.setTimeout(90_000)

  const room = await openBuilder(page)
  await page.getByRole('button', { name: 'Add 1 D100 roll' }).click()
  await saveAndRoll(page, 'Percentile edit')

  await expect(room).toHaveAttribute('data-room-dice-count', '2')
  const ticket = page.getByTestId('edit-table-roll')
  const chip = page.getByTestId('result-die-chip').filter({ has: page.getByText('D100', { exact: true }) })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  const before = Number(await chip.locator('strong').textContent())
  await expect(ticket).toHaveAccessibleName(`Edit roll: Percentile edit, total ${before}`)

  // A die added by hand joins the roll beside the pair, not inside it.
  await page.getByRole('button', { name: 'Manage Dice' }).click()
  await page.getByTestId('dice-quick-slot-d6').click()
  await expect(room).toHaveAttribute('data-room-dice-count', '3')
  await expect(ticket).toHaveAccessibleName(/^Edit roll: Percentile edit \(edited\), total \d+$/)
  await expect(chip.locator('strong')).toHaveText(String(before))

  // A reload keeps the dice and forgets the roll. The pairing lives on the dice's
  // presentation, so the pair must STILL read as one D100 — this is the regression
  // that motivated moving it off roll state. Under the old model the HUD degraded
  // here to two raw halves (and 00+0 read 0).
  await page.reload()
  await expect(room).toHaveAttribute('data-room-dice-count', '3', { timeout: 30_000 })
  await expect(ticket).toHaveAccessibleName(/^Edit roll: total \d+$/, { timeout: 30_000 })
  await expect(chip).toHaveCount(1)
  const value = Number(await chip.locator('strong').textContent())
  expect(value).toBeGreaterThanOrEqual(1)
  expect(value).toBeLessThanOrEqual(100)
  // The engine-only shape must never surface raw.
  await expect(page.getByText('D10TENS')).toHaveCount(0)

  await page.screenshot({ path: test.info().outputPath('d100-table-edit.png'), fullPage: true })
})

test('leaves an ordinary d10 roll unchanged (0-9, one die, no pairing)', async ({ page }) => {
  test.setTimeout(90_000)

  const room = await openBuilder(page)
  await page.getByRole('button', { name: 'Add 1 D10 die' }).click()
  await expect(page.getByText('1d10', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Range: 0 - 9')).toBeVisible()

  await saveAndRoll(page, 'Plain d10')

  await expect(room).toHaveAttribute('data-room-dice-count', '1')
  await expect(room).toHaveAttribute('data-room-dice-types', 'd10')
  await expect(page.getByTestId('result-die-chip').filter({ has: page.getByText('D100', { exact: true }) })).toHaveCount(0)

  // A basic die reads as its bare shape in a result chip, so this stays "D10" —
  // the point of the assertion is that it is ONE ordinary d10 chip, not half of
  // a pair.
  const chip = page.getByTestId('result-die-chip').filter({ has: page.getByText('D10', { exact: true }) })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('result-die-chip')).toHaveCount(1)
  const face = await chip.locator('strong').textContent()
  const value = Number(face)
  expect(Number.isInteger(value)).toBe(true)
  expect(value).toBeGreaterThanOrEqual(0)
  expect(value).toBeLessThanOrEqual(9)

  await page.screenshot({ path: test.info().outputPath('d100-d10-regression.png'), fullPage: true })
})
