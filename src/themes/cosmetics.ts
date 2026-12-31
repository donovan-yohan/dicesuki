import type { Theme, ThemeColors, ThemeEffects, ThemeIcons, ThemeTypography } from './tokens'

/**
 * A restyle worn over any theme. It names only what it changes.
 *
 * Dice and scenery are never part of one: players bring their own dice, and the
 * host chooses the room.
 */
export interface Cosmetic {
  colors?: Partial<Omit<ThemeColors, 'text'>> & { text?: Partial<ThemeColors['text']> }
  fonts?: Partial<ThemeTypography['fontFamily']>
  corners?: Partial<ThemeEffects['borderRadius']>
  borderWidth?: ThemeEffects['borderWidth']
  depth?: ThemeEffects['depth']
  tableFrame?: ThemeEffects['tableFrame']
  shadows?: Partial<ThemeEffects['shadows']>
  icons?: Partial<ThemeIcons>
}

export function withCosmetic(theme: Theme, cosmetic: Cosmetic): Theme {
  const { colors, typography, effects } = theme.tokens
  return {
    ...theme,
    tokens: {
      colors: { ...colors, ...cosmetic.colors, text: { ...colors.text, ...cosmetic.colors?.text } },
      typography: { fontFamily: { ...typography.fontFamily, ...cosmetic.fonts } },
      effects: {
        borderRadius: { ...effects.borderRadius, ...cosmetic.corners },
        borderWidth: cosmetic.borderWidth ?? effects.borderWidth,
        depth: cosmetic.depth ?? effects.depth,
        tableFrame: cosmetic.tableFrame ?? effects.tableFrame,
        shadows: { ...effects.shadows, ...cosmetic.shadows },
      },
    },
    assets: { ...theme.assets, icons: { ...theme.assets.icons, ...cosmetic.icons } },
  }
}
