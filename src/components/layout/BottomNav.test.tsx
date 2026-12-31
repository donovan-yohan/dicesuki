import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ThemeContext } from '../../contexts/ThemeContext'
import { ICONLESS_THEME } from '../../test/themeFixtures'
import { defaultTheme, type Theme } from '../../themes/tokens'
import { BottomNav } from './BottomNav'

function renderNav(empty = false, theme: Theme = defaultTheme) {
  const handlers = {
    onOpenDiceManager: vi.fn(),
    onOpenSavedRolls: vi.fn(),
    onOpenHistory: vi.fn(),
    onRoll: vi.fn(),
    onStartRoll: vi.fn(),
  }

  render(
    <ThemeContext.Provider
      value={{
        currentTheme: theme,
        setTheme: vi.fn(),
        availableThemes: [theme],
        ownedThemes: [theme.id],
        purchaseTheme: vi.fn(async () => true),
      }}
    >
      <BottomNav canRoll={!empty} {...handlers} />
    </ThemeContext.Provider>,
  )

  return handlers
}

describe('BottomNav', () => {
  it.each([defaultTheme, ICONLESS_THEME])('keeps the same four labelled actions with or without icons ($id)', theme => {
    const handlers = renderNav(false, theme)
    expect(screen.getAllByRole('button')).toHaveLength(4)
    for (const name of ['Manage Dice', 'Saved rolls', 'Roll dice', 'Roll History']) {
      fireEvent.click(screen.getByRole('button', { name }))
    }
    expect(handlers.onStartRoll).not.toHaveBeenCalled()
    expect(handlers.onOpenDiceManager).toHaveBeenCalledOnce()
    expect(handlers.onOpenSavedRolls).toHaveBeenCalledOnce()
    expect(handlers.onOpenHistory).toHaveBeenCalledOnce()
    expect(handlers.onRoll).toHaveBeenCalledWith()
  })

  it('offers to build a roll instead of a dead button when the player has no dice', () => {
    const { onRoll, onStartRoll } = renderNav(true)
    fireEvent.click(screen.getByRole('button', { name: 'New roll' }))
    expect(onStartRoll).toHaveBeenCalledOnce()
    expect(onRoll).not.toHaveBeenCalled()
  })
})
