import { expect, test, type Page } from '@playwright/test'
import { withCosmetic, type Cosmetic } from '../src/themes/cosmetics'
import { interfaceVariables } from '../src/themes/interfaceVariables'
import { defaultTheme } from '../src/themes/tokens'
import { phone } from './phone'

/** Everything off, in typefaces no theme uses, so whatever a cosmetic cannot reach stands out. */
const BARE: Cosmetic = {
  fonts: { primary: 'Verdana', display: 'Georgia', mono: 'Courier' },
  corners: { sm: '0px', md: '0px', lg: '0px' },
  borderWidth: 0,
  depth: 0,
  tableFrame: false,
  shadows: { md: 'none', lg: 'none' },
}

async function openTable(page: Page, themeId = 'default') {
  await page.addInitScript(themeId => {
    localStorage.clear()
    localStorage.setItem('dicesuki-settings', JSON.stringify({ version: 1, state: { themeId } }))
  }, themeId)
  await page.goto('/')
  await expect(page.getByTestId('solo-room')).toHaveAttribute('data-table-revealed', 'true', { timeout: 60_000 })
  await expect(page.locator('html')).toHaveAttribute('data-theme', themeId)
}

/** Whatever still has a border, corner, shadow or typeface of its own. Circles, such as player colors, and grab handles keep their shape. */
function leftovers() {
  return Array.from(document.querySelectorAll('.theme-hud, .theme-hud *, .theme-panel, .theme-panel *')).flatMap(element => {
    const { width, height } = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    if (!width || height <= 8 || style.visibility === 'hidden' || element.closest('svg, canvas, .sr-only')) return []
    const radius = parseFloat(style.borderTopRightRadius)
    if (Math.abs(width - height) < 1 && radius >= width / 2) return []
    const hasText = Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
    const found = [
      parseFloat(style.borderTopWidth) + parseFloat(style.borderLeftWidth) > 0 && `border ${style.borderTopWidth} ${style.borderLeftWidth}`,
      radius > 0 && `corner ${style.borderTopRightRadius}`,
      /[1-9][\d.]*px/.test(style.boxShadow) && `shadow ${style.boxShadow}`,
      hasText && !['Verdana', 'Georgia', 'Courier'].includes(style.fontFamily) && `font ${style.fontFamily}`,
    ].filter(Boolean)
    return found.length ? [`${element.tagName} ${element.getAttribute('aria-label') ?? element.className}: ${found.join(', ')}`] : []
  })
}

test.use({ ...phone, channel: 'chrome' })

test('a cosmetic changes the type, corners, borders and depth of every screen', async ({ page }) => {
  test.setTimeout(150_000)
  await openTable(page)
  await page.evaluate(variables => {
    for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value)
  }, interfaceVariables(withCosmetic(defaultTheme, BARE)))

  const press = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).first().click({ timeout: 10_000 })
  const open = async (name: string | RegExp) => {
    await press(name)
    // Buttons ease to their new depth.
    await expect.poll(() => page.evaluate(leftovers), { message: `after ${name}` }).toEqual([])
  }

  await open('Manage Dice')
  await press('Manage Dice')
  await open('Rooms')
  await open('Create')
  await press('Close panel')
  await open(/^Edit roll:/)
  await open('Numbers')
  await open('Rules')
  await open('Keep best')
  await press('Undo')
  await open(/^Choose dice for/)
  await press('Close dice picker')
  // Closing either of these goes back to the calculator.
  await open('Save roll')
  await press('Close panel')
  await press('Close panel')
  await open('Saved rolls')
  await press('Close panel')
  await open('Roll History')
  await press('Close panel')
  await open('Table menu')
  await open('Inventory')
  await press('Close panel')
  await press('Table menu')
  await open('Settings')
  await open(/Change Theme/)
})

for (const themeId of ['default', 'sunlit-glade-cel', 'cyberpunk-cutline', 'monster-dungeon']) {
  test(`every dock label fits its button in ${themeId}`, async ({ page }) => {
    test.setTimeout(90_000)
    await openTable(page, themeId)
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 700 })
      const spill = await page.locator('.table-dock button').evaluateAll(buttons => buttons.flatMap(button => {
        const box = button.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(button)
        const { left, right } = text.getBoundingClientRect()
        return left < box.left || right > box.right ? [button.textContent] : []
      }))
      expect(spill, `${width}px`).toEqual([])
    }
  })
}
