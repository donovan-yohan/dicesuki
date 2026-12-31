import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ThemeContext } from '../../contexts/ThemeContext'
import { defaultTheme } from '../../themes/tokens'
import { UIToggleMini } from './UIToggleMini'

function renderToggle(isVisible: boolean, onClick = vi.fn()) {
  const view = render(
    <ThemeContext.Provider
      value={{
        currentTheme: defaultTheme,
        setTheme: vi.fn(),
        availableThemes: [defaultTheme],
        ownedThemes: [defaultTheme.id],
        purchaseTheme: vi.fn(async () => true),
      }}
    >
      <UIToggleMini isVisible={isVisible} onClick={onClick} />
    </ThemeContext.Provider>,
  )
  return { ...view, onClick }
}

describe('UIToggleMini', () => {
  it('brings the controls back from the same button that hid them', () => {
    const { rerender, onClick } = renderToggle(true)

    const hideUi = screen.getByRole('button', { name: 'Hide UI' })
    fireEvent.click(hideUi)
    expect(onClick).toHaveBeenCalledOnce()

    rerender(
      <ThemeContext.Provider
        value={{
          currentTheme: defaultTheme,
          setTheme: vi.fn(),
          availableThemes: [defaultTheme],
          ownedThemes: [defaultTheme.id],
          purchaseTheme: vi.fn(async () => true),
        }}
      >
        <UIToggleMini isVisible={false} onClick={onClick} />
      </ThemeContext.Provider>,
    )

    expect(screen.getByRole('button', { name: 'Show UI' })).toBe(hideUi)
  })
})
