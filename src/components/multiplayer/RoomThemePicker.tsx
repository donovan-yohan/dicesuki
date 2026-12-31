/**
 * Room Theme Picker
 *
 * Preview-card grid for choosing the shared room environment theme (#76).
 * Each card renders a lightweight visual identity built directly from the
 * theme's own tokens (background gradient/color + a few accent swatches) so the
 * host can see what they are choosing without loading any heavy 3D preview.
 *
 * Reused by:
 * - the room creation flow (Settings panel) to pick a theme before creating,
 * - the host settings panel (PlayerPanel) to switch the theme live.
 *
 * The `null` value ("Each player's own") maps to no shared room theme, letting
 * every client fall back to their personal theme (see resolveRoomEnvironmentTheme).
 */

import { Check } from 'lucide-react'
import type { Theme } from '../../themes/tokens'
import { getThemeById, THEME_REGISTRY } from '../../themes/registry'

interface RoomThemePickerProps {
  /** Currently selected room theme id, or null for "each player's own". */
  value: string | null
  /** Called with the chosen theme id, or null for "each player's own". */
  onChange: (themeId: string | null) => void
  /** When true, cards render read-only (non-host view). */
  disabled?: boolean
  /** Optional accessible label for the radio group. */
  label?: string
}

/**
 * Build a compact CSS background for a card from a theme's environment so the
 * swatch reads as that theme's table look.
 */
function cardBackground(theme: Theme): string {
  const bg = theme.environment.background
  if (bg.gradient) {
    const dir =
      bg.gradient.direction === 'horizontal'
        ? 'to right'
        : bg.gradient.direction === 'radial'
          ? 'circle at 30% 20%'
          : 'to bottom'
    const prefix = bg.gradient.direction === 'radial' ? 'radial-gradient' : 'linear-gradient'
    return `${prefix}(${dir}, ${bg.gradient.from}, ${bg.gradient.to})`
  }
  return bg.color
}

function ThemeCard({
  theme,
  selected,
  disabled,
  onSelect,
}: {
  theme: Theme | null
  selected: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  const name = theme ? theme.name : "Each player's own"
  const testId = theme ? `room-theme-card-${theme.id}` : 'room-theme-card-none'

  // Swatches: for a real theme, pull identity colors from its tokens; for the
  // "none" option, show a neutral placeholder strip.
  const swatches = theme
    ? [
        theme.tokens.colors.primary,
        theme.tokens.colors.accent,
        theme.environment.floor.color,
      ]
    : ['var(--color-primary)', 'var(--color-accent)', 'var(--color-background)']

  const preview = theme
    ? { background: cardBackground(theme) }
    : {
        background:
          'repeating-linear-gradient(45deg, var(--ds-key) 0 6px, var(--color-surface) 6px 12px)',
      }

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={name}
      data-testid={testId}
      disabled={disabled}
      onClick={onSelect}
      className="ds-choice flex flex-col"
    >
      {/* Mini preview strip built from theme identity */}
      <div
        className="relative h-10 w-full"
        style={preview}
        aria-hidden="true"
      >
        <div className="absolute bottom-1 left-1 flex gap-1">
          {swatches.map((color, i) => (
            <span key={i} className="player-dot" style={{ backgroundColor: color }} />
          ))}
        </div>
        {selected && (
          <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-theme-accent text-theme-on-accent" aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </span>
        )}
      </div>
      <span className="w-full break-words px-2 py-2 text-sm font-semibold leading-tight">{name}</span>
    </button>
  )
}

export function RoomThemePicker({
  value,
  onChange,
  disabled = false,
  label = 'Room theme',
}: RoomThemePickerProps) {
  const selectedThemeId = value === null ? null : getThemeById(value)?.id

  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-testid="room-theme-picker"
      className="grid gap-2"
      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(116px, 100%), 1fr))' }}
    >
      <ThemeCard
        theme={null}
        selected={value === null}
        disabled={disabled}
        onSelect={() => !disabled && onChange(null)}
      />
      {THEME_REGISTRY.map((theme) => (
        <ThemeCard
          key={theme.id}
          theme={theme}
          selected={selectedThemeId === theme.id}
          disabled={disabled}
          onSelect={() => !disabled && onChange(theme.id)}
        />
      ))}
    </div>
  )
}
