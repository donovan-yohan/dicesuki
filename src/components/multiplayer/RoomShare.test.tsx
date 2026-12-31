import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeContext } from '../../contexts/ThemeContext'
import { useMultiplayerStore } from '../../store/useMultiplayerStore'
import { defaultTheme } from '../../themes/tokens'
import { RoomShare } from './RoomShare'

function renderShare() {
  return render(
    <ThemeContext.Provider
      value={{
        currentTheme: defaultTheme,
        setTheme: vi.fn(),
        availableThemes: [defaultTheme],
        ownedThemes: [defaultTheme.id],
        purchaseTheme: vi.fn(async () => true),
      }}
    >
      <RoomShare />
    </ThemeContext.Provider>,
  )
}

describe('RoomShare', () => {
  beforeEach(() => {
    useMultiplayerStore.setState({ roomId: 'M7a_2K', connectionStatus: 'connected' })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    useMultiplayerStore.getState().reset()
  })

  const url = `${window.location.origin}/room/M7a_2K`

  it('offers one copy-link action when native sharing is unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    renderShare()
    expect(screen.queryByText('Share invite link')).toBeNull()
    fireEvent.click(screen.getByText('Copy link'))
    expect(await screen.findByText('Link copied')).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(url)
    fireEvent.click(screen.getByText('Copy code'))
    expect(await screen.findByText('Code copied')).toBeInTheDocument()
    expect(writeText).toHaveBeenLastCalledWith('M7a_2K')
  })

  it('does not offer an invite without a room', () => {
    useMultiplayerStore.setState({ roomId: null })
    expect(renderShare().container).toBeEmptyDOMElement()
  })

  it('shows a QR code encoding the same canonical URL', () => {
    renderShare()
    fireEvent.click(screen.getByText('QR code'))
    expect(screen.getByRole('img', { name: `QR code for ${url}` })).toBeInTheDocument()
    fireEvent.click(screen.getByText('Hide QR code'))
    expect(screen.queryByTestId('room-qr')).toBeNull()
  })

  it.each([['Copy link', url], ['Copy code', 'M7a_2K']])('selects a fallback if %s fails', async (label, value) => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } })
    renderShare()
    fireEvent.click(screen.getByText(label))
    const field = await screen.findByRole('textbox', { name: value === url ? 'Invite link' : 'Room code' })
    expect(field).toHaveValue(value)
    expect(field).toHaveFocus()
    expect(field).toHaveProperty('selectionEnd', value.length)
    expect(screen.getByRole('status')).toHaveTextContent('Couldn’t copy')
  })

  it('clears earlier success on native cancellation without copying', async () => {
    const share = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new DOMException('', 'AbortError'))
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { share, clipboard: { writeText } })
    renderShare()
    const action = screen.getByText('Share invite link')
    fireEvent.click(action)
    expect(await screen.findByText('Link shared')).toBeInTheDocument()
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url }))
    await act(async () => { fireEvent.click(action) })
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('discards late clipboard feedback after changing rooms', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    vi.stubGlobal('navigator', { clipboard: { writeText: () => pending } })
    renderShare()
    fireEvent.click(screen.getByText('Copy code'))
    act(() => useMultiplayerStore.setState({ roomId: 'other1' }))
    await act(async () => finish())
    expect(screen.getByText('other1')).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })
})
