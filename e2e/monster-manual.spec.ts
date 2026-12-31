import { expect, test, type Page } from '@playwright/test'

async function boot(page: Page) {
  await page.addInitScript(()=>{if(!sessionStorage.getItem('qol-init')){localStorage.clear();sessionStorage.setItem('qol-init','1')}})
  await page.goto('/')
  const room=page.getByTestId('solo-room')
  await expect(room).toHaveAttribute('data-connection-status','connected',{timeout:60000})
  await expect(room).toHaveAttribute('data-engine-ready','true')
  await expect(room).toHaveAttribute('data-table-revealed','true',{timeout:60000})
  return room
}
async function library(page: Page) {
  const panel = page.locator('[role="dialog"]')
  if (!await panel.isVisible()) await page.getByRole('button', { name: 'Saved rolls', exact: true }).click()
  return panel
}
async function manual(page: Page) {
  const panel = await library(page)
  await panel.getByRole('tab', { name: 'Monster rolls' }).click()
  await panel.getByRole('button', { name: 'Monster manual' }).click()
  await expect(panel.getByRole('heading', { name: 'Monster manual' })).toBeVisible()
  return panel
}
async function find(page: Page, name: string) {
  const panel = page.locator('[role="dialog"]')
  await panel.getByLabel('Search monsters').fill(name)
  await panel.getByRole('button', { name: new RegExp(`^${name}(?= ?CR| ?Pathfinder)`) }).first().click()
  await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible()
  return panel
}
/** Waits for the throw to land, then checks the total against the faces on the table. */
async function total(page: Page, sequence: number, types: string[], bonus: number, keep = false) {
  const room = page.getByTestId('solo-room')
  await expect(room).toHaveAttribute('data-roll-started-sequence', String(sequence), { timeout: 30000 })
  await expect(room).toHaveAttribute('data-room-dice-types', types.join(','))
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await expect(page.getByTestId('roll-grand-total')).toHaveText(/^-?\d+$/, { timeout: 30000 })
  const faces = (await page.getByTestId('result-die-chip').locator('strong').allTextContents()).map(Number)
  expect(faces).toHaveLength(types.length)
  expect(Number(await page.getByTestId('roll-grand-total').textContent())).toBe((keep ? Math.max(...faces) : faces.reduce((a, b) => a + b, 0)) + bonus)
}
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('dicesuki-roll-library:v1:guest')!).instances.map((entry: { displayName: string }) => entry.displayName))

test('find a monster, attack, then roll its damage from the same page', async ({ page }) => {
  test.setTimeout(180000)
  await boot(page)
  await manual(page)
  let panel = await find(page, 'Giant Spider')
  await panel.getByRole('radio', { name: 'Advantage', exact: true }).click()
  await panel.getByRole('button', { name: /^Roll Giant Spider · Bite attack/ }).click()
  await total(page, 1, ['d20', 'd20'], 5, true)
  await expect(page.getByTestId('edit-table-roll')).toHaveAccessibleName(/Giant Spider · Bite attack/)

  panel = await library(page)
  await expect(panel.getByRole('heading', { name: 'Giant Spider' })).toBeVisible()
  const damage = panel.getByRole('button', { name: /^Roll Giant Spider · Bite poison damage/ })
  await expect(damage).toBeEnabled({ timeout: 30000 })
  await damage.click()
  await total(page, 2, ['d8', 'd8'], 0)

  panel = await library(page)
  await panel.getByRole('button', { name: /^Roll Giant Spider · Intelligence save/ }).click()
  await total(page, 3, ['d20', 'd20'], -4, true)
  // Rolling never saves anything.
  expect(await page.evaluate(() => localStorage.getItem('dicesuki-roll-library:v1:guest'))).toBeNull()
})

test('Pathfinder attacks drop with each strike in a turn', async ({ page }) => {
  await boot(page)
  await manual(page)
  await page.getByLabel('Game', { exact: true }).selectOption('pf2e')
  const panel = await find(page, 'Guard')
  await panel.getByRole('radio', { name: '3rd or later' }).click()
  await panel.getByRole('button', { name: /^Roll Guard · Fist attack/ }).click()
  await total(page, 1, ['d20'], -1)
})

test('saved monsters survive a reload, a rename and an undone removal', async ({ page }) => {
  test.setTimeout(150000)
  const room = await boot(page)
  const panel = await manual(page)
  for (const name of ['Goblin', 'Owlbear']) {
    await panel.getByLabel('Search monsters').fill(name)
    await panel.getByRole('button', { name: `Save ${name}`, exact: true }).click()
  }
  await panel.getByRole('button', { name: 'Back' }).click()
  await panel.getByRole('button', { name: /^Goblin ?CR/ }).click()
  await panel.getByRole('button', { name: 'Rename Goblin' }).click()
  await panel.getByLabel('Monster name').fill('Snik')
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'Snik' })).toBeVisible()
  expect(await stored(page)).toEqual(['Snik', 'Owlbear'])

  await page.reload()
  await expect(room).toHaveAttribute('data-table-revealed', 'true', { timeout: 60000 })
  await library(page)
  await panel.getByRole('tab', { name: 'Monster rolls' }).click()
  await panel.getByRole('button', { name: 'Remove Owlbear' }).click()
  expect(await stored(page)).toEqual(['Snik'])
  await panel.getByRole('button', { name: 'Undo' }).click()
  expect(await stored(page)).toEqual(['Snik', 'Owlbear'])
  await panel.getByRole('button', { name: /^Snik/ }).first().click()
  await panel.getByRole('button', { name: /^Roll Snik · Scimitar attack/ }).click()
  await total(page, 1, ['d20'], 4)
})

test('personal groups, move, rename, duplicate, pin and removal preserve rolls',async({page})=>{
 const room=await boot(page)
 const panel=await library(page)
 await panel.getByRole('button',{name:'New roll'}).click()
 await page.getByRole('button',{name:'Add 1 D20 die'}).click()
 for(const name of ['Add','Numbers','2'])await page.getByRole('button',{name,exact:true}).click()
 await page.getByRole('button',{name:'Save roll',exact:true}).click()
 await page.getByLabel('Roll name',{exact:true}).fill('Lucky check')
 await page.getByRole('button',{name:'Save roll',exact:true}).click()
 await expect(panel.getByRole('button',{name:'Roll Lucky check',exact:true})).toBeVisible()
 await panel.getByRole('button',{name:'New group'}).click();await panel.getByLabel('Group name').fill('Combat');await panel.getByRole('button',{name:'Save',exact:true}).click()
 await panel.getByLabel('More actions for Lucky check').click();await panel.getByRole('button',{name:'Move to group'}).click();await panel.getByLabel('Destination group').selectOption({label:'Combat'});await panel.getByRole('button',{name:'Apply',exact:true}).click()
 const group=panel.getByRole('region',{name:'Combat group'});await expect(group.getByRole('button',{name:'Roll Lucky check',exact:true})).toBeVisible()
 await group.getByLabel('Add to favorites').click();await group.getByLabel('More actions for Lucky check').click();await group.getByRole('button',{name:'Duplicate',exact:true}).click()
 await panel.getByLabel('Group options for Combat').click();await panel.getByRole('button',{name:'Rename group'}).click();await panel.getByLabel('Group name').fill('Battle');await panel.getByRole('button',{name:'Save',exact:true}).click()
 page.once('dialog',dialog=>dialog.accept());await panel.getByRole('button',{name:'Remove group'}).click()
 await expect(panel.getByRole('region',{name:'Ungrouped group'}).getByRole('button',{name:'Roll Lucky check',exact:true})).toBeVisible()
 await page.reload();await expect(room).toHaveAttribute('data-table-revealed','true',{timeout:60000});await library(page)
 await expect(panel.getByRole('button',{name:'Roll Lucky check',exact:true})).toBeVisible();await expect(panel.getByRole('button',{name:'Roll Lucky check (Copy)',exact:true})).toBeVisible()
 await expect(room).toHaveAttribute('data-roll-started-sequence','0')
})

test('every control stays reachable from small phones to desktop, by touch and keyboard', async ({ page }) => {
  test.setTimeout(150000)
  await boot(page)
  const panel = await manual(page)
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height })
    await find(page, 'Adult Red Dragon')
    const boxes = await panel.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect()
      return { name: button.getAttribute('aria-label') ?? button.textContent, width: box.width, height: box.height, left: box.left, right: box.right, cut: button.scrollWidth > button.clientWidth + 1 }
    }))
    for (const box of boxes) {
      expect.soft(box.height, `${box.name} at ${width}`).toBeGreaterThanOrEqual(43.5)
      expect.soft(box.width, `${box.name} at ${width}`).toBeGreaterThanOrEqual(43.5)
      expect.soft(box.left >= 0 && box.right <= width && !box.cut, `${box.name} fits at ${width}`).toBe(true)
    }
    await panel.getByRole('button', { name: 'Back' }).click()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await panel.getByLabel('Search monsters').fill('owlbear')
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('button', { name: 'Monster manual' })).toBeFocused()
  await panel.getByRole('tab', { name: 'Monster rolls' }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(panel.getByRole('tab', { name: 'Your rolls' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Saved rolls', exact: true })).toBeFocused()
})
