import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BottomSheet } from './BottomSheet'

describe('BottomSheet accessibility', () => {
  it('exposes a modal dialog, closes on Escape, and restores focus', () => {
    const onClose = vi.fn()
    const trigger = document.createElement('button')
    trigger.textContent = 'Open'
    document.body.appendChild(trigger)
    trigger.focus()

    const { unmount } = render(
      <BottomSheet isOpen onClose={onClose} title="Rates">
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </BottomSheet>,
    )

    const dialog = screen.getByRole('dialog', { name: 'Rates' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()

    unmount()
    expect(trigger).toHaveFocus()
    trigger.remove()
  })

  it('sizes compact forms to their contents and limits their height to the viewport', () => {
    render(<BottomSheet title="Join room" height="auto" isOpen onClose={() => {}} constrainToViewport><input /></BottomSheet>)
    const sheet = screen.getByRole('dialog')
    expect(sheet.style.height).toBe('auto')
    expect(parseFloat(sheet.style.maxHeight)).toBeLessThan(window.innerHeight)
  })

  it('keeps the name and submit action above a panned phone keyboard', () => {
    const view = Object.assign(new EventTarget(), { height: 389, offsetTop: 147 })
    vi.stubGlobal('visualViewport', view)
    // Safari shrinks innerHeight when it scrolls a focused field, not the fixed containing block.
    vi.stubGlobal('innerHeight', 552)
    const layout = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(699)
    try {
      const { unmount } = render(
        <BottomSheet title="Join room" height="auto" isOpen onClose={() => {}} constrainToViewport>
          <form><input aria-label="Display name" /><button type="submit">Join room</button></form>
        </BottomSheet>,
      )
      const dialog = screen.getByRole('dialog')
      const scroll = dialog.querySelector<HTMLElement>('[data-sheet-content]')!
      const name = screen.getByRole('textbox')
      const join = screen.getByRole('button', { name: 'Join room' })
      expect(dialog.style.bottom).toBe('163px')
      vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 92, 390, 270))
      vi.spyOn(name, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 248, 350, 48))
      vi.spyOn(join, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 372, 350, 52))
      name.focus()
      expect(424 - scroll.scrollTop).toBeLessThanOrEqual(362)
      expect(248 - scroll.scrollTop).toBeGreaterThanOrEqual(92)
      view.height = 699
      view.offsetTop = 0
      act(() => { view.dispatchEvent(new Event('resize')) })
      expect(dialog.style.bottom).toBe('0px')
      unmount()
    } finally {
      layout.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('keeps its size and focus through a rerender', async () => {
    const { rerender } = render(
      <BottomSheet isOpen onClose={vi.fn()} title="My Dice Rolls">
        <input aria-label="Search rolls" />
      </BottomSheet>,
    )
    const dialog = screen.getByRole('dialog', { name: 'My Dice Rolls' })
    expect(dialog).toHaveStyle({ height: '80vh', maxHeight: '90vh' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close panel' })).toHaveFocus())
    const search = screen.getByRole('textbox', { name: 'Search rolls' })
    search.focus()
    rerender(<BottomSheet isOpen onClose={vi.fn()} title="My Dice Rolls"><input aria-label="Search rolls" /></BottomSheet>)
    expect(search).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(screen.getByRole('button', { name: 'Close panel' })).toHaveFocus()
  })

  it('keeps focus in place when a parent rerender replaces onClose', async () => {
    const firstOnClose = vi.fn()
    const nextOnClose = vi.fn()
    const { rerender } = render(
      <BottomSheet isOpen onClose={firstOnClose} title="Rates">
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </BottomSheet>,
    )
    const lastAction = screen.getByRole('button', { name: 'Last action' })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Close panel' })).toHaveFocus()
    })
    lastAction.focus()

    rerender(
      <BottomSheet isOpen onClose={nextOnClose} title="Rates">
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </BottomSheet>,
    )

    expect(lastAction).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(firstOnClose).not.toHaveBeenCalled()
    expect(nextOnClose).toHaveBeenCalledOnce()
  })
})
