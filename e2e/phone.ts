import { expect, type CDPSession, type Locator, type Page } from '@playwright/test'

// detect-gpu classifies touch-enabled desktop renderers as mobile GPUs. Keep
// desktop GPU admission and enable Chromium's native touch only after startup.
export const phone = { viewport: { width: 390, height: 844 }, hasTouch: false, isMobile: true }
const sessions = new WeakMap<Page, CDPSession>()

export async function setTouch(page: Page, enabled: boolean) {
  const session = sessions.get(page) ?? await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled, maxTouchPoints: 1 })
  sessions.set(page, session)
}

export async function tapTarget(target: Locator) {
  const page = target.page()
  if (!sessions.has(page)) await setTouch(page, true)
  const session = sessions.get(page)!
  await target.click({ trial: true })
  const point = await target.evaluate(element => {
    const box = element.getBoundingClientRect()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    return { x, y, hit: element.contains(document.elementFromPoint(x, y)) }
  })
  expect(point.hit, await target.innerText()).toBe(true)
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] })
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

export const tap = (page: Page, name: string) => tapTarget(page.getByRole('button', { name, exact: true }))
