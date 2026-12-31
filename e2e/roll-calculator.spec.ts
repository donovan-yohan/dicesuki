import { expect, test, type Page } from '@playwright/test'
import { phone, setTouch, tap, tapTarget } from './phone'
import { projectedDice } from './diePosition'

test.use({ ...phone, channel: 'chrome' })

const storedIds = (page: Page) => page.evaluate(() => {
  const { state } = JSON.parse(localStorage.getItem('dicesuki-saved-rolls')!)
  return state.savedRolls.map((roll: { id: string }) => roll.id)
})

async function throwDice(page: Page, button: string, count: number) {
  const room = page.getByTestId('solo-room')
  const previous = Number(await room.getAttribute('data-roll-started-sequence'))
  await tap(page, button)
  await expect.poll(async () => Number(await room.getAttribute('data-roll-started-sequence'))).toBeGreaterThan(previous)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const total = page.getByTestId('roll-grand-total')
  await expect(total).toHaveText(/^-?\d+$/, { timeout: 20000 })
  const chips = page.getByTestId('result-die-chip')
  await expect(chips).toHaveCount(count)
  return Object.fromEntries(await chips.evaluateAll(nodes => nodes.map(chip => [
    chip.querySelector('span')!.textContent!, Number(chip.querySelector('strong')!.textContent),
  ] as const)))
}

/** What a screen reader hears, and everything the ticket shows. */
async function expectTicket(page: Page, label: string, text: string) {
  const ticket = page.getByTestId('edit-table-roll')
  await expect(ticket).toHaveAccessibleName(`Edit roll: ${label}`)
  await expect(ticket).toHaveText(text)
}

async function counterattack(page: Page, bonus: number) {
  const { D20, D6 } = await throwDice(page, 'Roll Counterattack', 2)
  const score = D20 - (D6 + bonus)
  await expectTicket(page, `Counterattack, total ${score}`, `${score}Counterattack`)
  await expect.poll(() => page.evaluate(() => {
    const table = JSON.parse(localStorage.getItem('dicesuki-solo-table:v1:guest')!)
    return table.dice.map((die: { presentation: { customAssetId: string } }) => die.presentation.customAssetId).sort()
  })).toEqual(['monster-dungeon-set/d6', 'woodland-sculpted-set/d20'])
  return score
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(90000)
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 30000 })
  await expect(page.getByTestId('roll-grand-total')).toHaveText(/^\d+$/, { timeout: 20_000 })
  await tapTarget(page.getByTestId('roll-grand-total'))
})

test('the result edits its own saved formula, preserves both sets and keeps the previous score intact', async ({ page }) => {
  const keys = async (...names: string[]) => {
    for (const name of names) await tap(page, name)
  }
  await keys('Choose dice for 1d20', 'Woodland', 'Done', 'Subtract', 'Open bracket', 'Add 1 D6 die')
  await keys('Choose dice for 1d6', 'Dungeon', 'Done', 'Add', 'Numbers', '2', 'Close bracket', 'Save roll')
  await page.getByLabel('Roll name', { exact: true }).fill('Counterattack')
  await tap(page, 'Save roll')
  const ids = await storedIds(page)
  expect(ids).toHaveLength(1)
  const first = await counterattack(page, 2)
  await tapTarget(page.getByTestId('roll-grand-total'))
  await keys('Edit number 2', '3', 'Update roll', 'Update roll')
  expect(await storedIds(page)).toEqual(ids)
  const second = await counterattack(page, 3)
  await tap(page, 'Roll History')
  const rolls = page.getByTestId('history-roll').filter({ hasText: 'Counterattack' })
  await expect(rolls).toHaveCount(2)
  await expect(rolls.nth(0)).toContainText('1d20 - (1d6 + 3)')
  await expect(rolls.nth(0).getByTestId('history-total')).toHaveText(String(second))
  await expect(rolls.nth(1)).toContainText('1d20 - (1d6 + 2)')
  await expect(rolls.nth(1).getByTestId('history-total')).toHaveText(String(first))
  await setTouch(page, false)
  await page.reload()
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 30000 })
  await setTouch(page, true)
  await tap(page, 'Saved rolls')
  expect(await storedIds(page)).toEqual(ids)
  await counterattack(page, 3)
})

test('a one-off multiplier applies to the whole group without overwriting a saved roll', async ({ page }) => {
  for (const name of ['Add', 'Numbers', '4', 'Save roll']) await tap(page, name)
  await page.getByLabel('Roll name', { exact: true }).fill('Strike')
  await tap(page, 'Save roll')
  await tap(page, 'Edit roll')
  for (const name of ['Select 1d20', 'Open bracket', 'Close bracket', 'Multiply', 'Numbers', '2']) await tap(page, name)
  const doubled = await throwDice(page, 'Roll now', 1)
  const score = (doubled.D20 + 4) * 2
  await expectTicket(page, `Strike (edited), total ${score}`, `${score}Strike*`)
  await tap(page, 'Saved rolls')
  const original = await throwDice(page, 'Roll Strike', 1)
  await expectTicket(page, `Strike, total ${original.D20 + 4}`, `${original.D20 + 4}Strike`)
  expect(await storedIds(page)).toHaveLength(1)
})

test('dice added by hand count toward a saved roll, mark it edited, and can be saved into it', async ({ page }) => {
  for (const name of ['Add', 'Numbers', '4', 'Save roll']) await tap(page, name)
  await page.getByLabel('Roll name', { exact: true }).fill('Strike')
  await tap(page, 'Save roll')
  const ids = await storedIds(page)
  const { D20 } = await throwDice(page, 'Roll Strike', 1)
  await expectTicket(page, `Strike, total ${D20 + 4}`, `${D20 + 4}Strike`)

  await tap(page, 'Manage Dice')
  await tap(page, 'Add D6 to table')
  await tap(page, 'Manage Dice')
  const d6 = page.getByTestId('result-die-chip').filter({ has: page.getByText('D6', { exact: true }) }).locator('strong')
  await expect(d6).toHaveText(/^\d$/, { timeout: 20000 })
  const added = D20 + 4 + Number(await d6.innerText())
  await expectTicket(page, `Strike (edited), total ${added}`, `${added}Strike*`)

  const both = await throwDice(page, 'Roll dice', 2)
  const thrown = both.D20 + both.D6 + 4
  await expectTicket(page, `Strike (edited), total ${thrown}`, `${thrown}Strike*`)
  await tapTarget(page.getByTestId('roll-grand-total'))
  for (const name of ['Update roll', 'Update roll']) await tap(page, name)
  await tap(page, 'Close panel')
  await expectTicket(page, `Strike, total ${thrown}`, `${thrown}Strike`)
  expect(await storedIds(page)).toEqual(ids)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('dicesuki-saved-rolls')!).state.savedRolls)
  expect(saved[0]).toMatchObject({ name: 'Strike', flatBonus: 4, dice: [{ type: 'd20', quantity: 1 }, { type: 'd6', quantity: 1 }] })
})

test('a second tab can update a roll without the first tab overwriting it or losing its own draft', async ({ page }) => {
  for (const name of ['Add', 'Numbers', '4', 'Save roll']) await tap(page, name)
  await page.getByLabel('Roll name', { exact: true }).fill('Strike')
  await tap(page, 'Save roll')
  const [id] = await storedIds(page)
  for (const name of ['Edit roll', 'Edit number 4', '5', 'Update roll']) await tap(page, name)

  const second = await page.context().newPage()
  await second.goto('/')
  await expect(second.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 30000 })
  for (const name of ['Saved rolls', 'Edit roll', 'Edit number 4', '6', 'Update roll', 'Update roll']) {
    await tap(second, name)
  }
  await expect(second.getByRole('button', { name: 'Roll Strike' })).toBeVisible()
  await second.close()
  await page.bringToFront()

  await tap(page, 'Update roll')
  await expect(page.getByRole('alert')).toContainText(/save a copy/i)
  await tap(page, 'Save a copy')
  await page.getByLabel('Roll name', { exact: true }).fill('Alternate')
  await tap(page, 'Save roll')
  const ids = await storedIds(page)
  expect(new Set(ids).size).toBe(2)
  const rolls = await page.evaluate(() => JSON.parse(localStorage.getItem('dicesuki-saved-rolls')!).state.savedRolls)
  expect(rolls).toHaveLength(2)
  expect(rolls).toContainEqual(expect.objectContaining({ id, name: 'Strike', flatBonus: 6 }))
  expect(rolls).toContainEqual(expect.objectContaining({ name: 'Alternate', flatBonus: 5 }))
})

test('browsing rooms preserves the solo throw, history and unfinished invitation on either Back action', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.route('**/api/rooms*', route => route.abort())
  for (const name of ['Add', 'Numbers', '4', 'Select 1d20', 'Open bracket', 'Close bracket', 'Multiply', '2']) await tap(page, name)
  const { D20 } = await throwDice(page, 'Roll now', 1)
  const total = String((D20 + 4) * 2)
  const sequence = await page.getByTestId('solo-room').getAttribute('data-roll-started-sequence')
  const formula = '(1d20 + 4) × 2'
  await expectTicket(page, `total ${total}`, total)
  await tap(page, 'Rooms')
  const code = page.getByLabel('Room code or invite link', { exact: true })
  const name = page.getByLabel('Display name', { exact: true })
  await code.fill('Za1_9-')
  await name.fill('Sora')
  await tap(page, 'Gold')
  for (const back of ['browser', 'button']) {
    await tap(page, 'Browse public rooms')
    await expect(page.getByTestId('room-browser')).toBeVisible()
    if (back === 'browser') await page.goBack()
    else await tap(page, 'Back')
    await expect(code).toHaveValue('Za1_9-')
    await expect(name).toHaveValue('Sora')
    await expect(page.getByRole('button', { name: 'Gold' })).toHaveAttribute('aria-pressed', 'true')
  }
  await tap(page, 'Close panel')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-roll-started-sequence', sequence!)
  await expectTicket(page, `total ${total}`, total)
  await tap(page, 'Roll History')
  const history = page.getByTestId('history-roll').filter({ hasText: formula })
  await expect(history.getByTestId('history-total')).toHaveText(total)
})

test('throwing out one physical die lets the formula go instead of multiplying by a missing face', async ({ page }) => {
  for (const name of ['Add 1 D6 die', 'Change operator +', 'Multiply']) await tap(page, name)
  const faces = await throwDice(page, 'Roll now', 2)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(String(faces.D20 * faces.D6))
  await tap(page, 'Manage Dice')
  const trash = page.locator('#trash-drop-zone')
  await expect(trash).toBeVisible()
  await expect.poll(() => projectedDice(page)).toHaveLength(2)
  // Dice can come to rest under a button or the drawer. Throw again until one can be picked up.
  const reachable = async () => (await projectedDice(page)).find(({ visible }) => visible)
  let die = await reachable()
  for (let again = 0; !die && again < 5; again++) {
    await throwDice(page, 'Roll dice', 2)
    die = await reachable()
  }
  if (!die) throw new Error('Every throw landed under the controls')
  const box = (await trash.boundingBox())!
  await page.mouse.move(die.x, die.y)
  await page.mouse.down()
  await expect(trash).toHaveAttribute('data-dragging', 'true')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 })
  await page.mouse.up()
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-room-dice-count', '1')
  // The die left behind scores as itself, not as one side of a product.
  const left = page.getByTestId('result-die-chip').locator('strong')
  await expect(left).toHaveCount(1, { timeout: 20000 })
  await expect.poll(async () => await page.getByTestId('roll-grand-total').innerText() === await left.innerText()).toBe(true)
  const [face] = Object.values(await throwDice(page, 'Roll dice', 1))
  expect(face).toBeGreaterThan(0)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(String(face))
})

test('a number before a bracket rolls everything inside it that many times', async ({ page }) => {
  for (const name of ['Clear', 'Numbers', '2', 'Open bracket', 'Dice', 'Add 1 D20 die', 'Add', 'Add 1 D6 die', 'Add', 'Numbers', '3', 'Close bracket']) {
    await tap(page, name)
  }
  await expect(page.getByText('Range: 10 - 58', { exact: true })).toBeVisible()
  await tap(page, 'Roll now')
  const chips = page.getByTestId('result-die-chip')
  await expect(chips).toHaveCount(4, { timeout: 20_000 })
  expect((await chips.locator('span').allInnerTexts()).sort()).toEqual(['D20', 'D20', 'D6', 'D6'])
  const faces = (await chips.locator('strong').allInnerTexts()).map(Number)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(String(faces.reduce((sum, face) => sum + face, 6)))
  await tap(page, 'Roll History')
  await expect(page.getByTestId('history-roll').first()).toContainText('2(1d20 + 1d6 + 3)')
})
