import { relativeLuminance } from './contrast'
import type { Theme } from './tokens'

/**
 * Everything about the interface a theme or cosmetic can change, as CSS.
 * `table.css` derives every other shade, line and shadow from these.
 */
export function interfaceVariables({ tokens }: Theme): Record<string, string> {
  const { colors, effects, typography: { fontFamily } } = tokens
  return {
    // Native checkboxes, menus and scrollbars follow the panel they sit on.
    'color-scheme': relativeLuminance(colors.surface) > 0.18 ? 'light' : 'dark',
    '--color-primary': colors.primary,
    '--color-secondary': colors.secondary,
    '--color-accent': colors.accent,
    '--color-on-accent': colors.onAccent,
    '--color-background': colors.background,
    '--color-surface': colors.surface,
    '--color-error': colors.error,
    '--color-text-primary': colors.text.primary,
    '--color-text-secondary': colors.text.secondary,
    '--color-text-muted': colors.text.muted,
    '--font-family-primary': fontFamily.primary,
    '--font-family-display': fontFamily.display,
    '--font-family-mono': fontFamily.mono,
    '--border-radius-sm': effects.borderRadius.sm,
    '--border-radius-md': effects.borderRadius.md,
    '--border-radius-lg': effects.borderRadius.lg,
    '--border-width': String(effects.borderWidth),
    '--depth': `${effects.depth}px`,
    '--shadow-md': effects.shadows.md,
    '--shadow-lg': effects.shadows.lg,
    '--table-frame': effects.tableFrame ? 'block' : 'none',
  }
}
