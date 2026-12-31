# Cosmetics

> Part of the [Harness documentation system](../../CLAUDE.md).

A cosmetic restyles the interface and can be worn over any theme. It lists only what it changes:

```ts
import { withCosmetic, type Cosmetic } from '../themes/cosmetics'

const paper: Cosmetic = {
  fonts: { display: '"American Typewriter", serif' },
  corners: { sm: '0px', md: '0px', lg: '0px' },
  borderWidth: 0,
}

withCosmetic(theme, paper) // a complete Theme
```

Sunlit Glade, Cyberpunk and Monster Dungeon get their interface this way, from `src/themes/worldCosmetics.json`.

Players cannot choose a cosmetic yet. When they can, apply it to the theme in `ThemeProvider`; every screen already follows from there.

## Settings

| Setting | Changes |
|---------|---------|
| `fonts.primary` | Body text, labels and buttons |
| `fonts.display` | Titles, the score and other large numbers |
| `fonts.mono` | Room codes and dice notation |
| `corners.sm` | Pills, chips and small controls |
| `corners.md` | Buttons, fields and tiles |
| `corners.lg` | Sheets, panels and the score |
| `borderWidth` | Outline thickness in pixels. `0` turns borders off |
| `depth` | How far buttons and panels stand up, in pixels. `0` is flat |
| `shadows.md`, `shadows.lg` | The soft shadow under panels, and under sheets and menus |
| `tableFrame` | The shaded lip along the edge of the screen |
| `icons` | Any of the ten control icons. `null` uses the plain one |
| `colors.background` | Fields, recessed areas and full pages |
| `colors.surface` | Sheets, panels and pills |
| `colors.secondary` | Mixed into button fills and borders |
| `colors.accent`, `colors.onAccent` | Main buttons, the score and links, and the text on an accent fill |
| `colors.text.primary` | Main text, and the fill of whatever is selected |
| `colors.text.secondary`, `colors.text.muted` | Labels, and quieter notes |
| `colors.error` | Problems with a field or a request |
| `colors.primary` | The theme preview and the artist tools only |

A light `colors.surface` also switches checkboxes, menus and scrollbars to their light versions.

A cosmetic never changes dice, scenery, sizes or spacing. Player colors, rarity colors and QR codes mean something on their own, so they stay as they are.

## Adding one

1. Write colors as hex. The contrast check cannot read anything else.
2. Run `auditTheme(withCosmetic(theme, cosmetic))` for every theme it can be worn over. Every row must pass.
3. Bundle the font, or end the list with one every device has. Pick a typeface whose digits share one height, because old-style digits make results look uneven.
4. Run `npm run test:e2e:cosmetics`. A typeface wider than a typewriter face may not fit the Roll button on a 320px phone.

## Writing a screen

Controls on the table float over the dice. Give each one the `hud-piece` class so moving dice show through it, and `hud-button` if it is only an icon.

Use the `ds-` classes in `src/table.css`, or a Tailwind class such as `rounded-md`, `border` or `text-theme-accent`. They all follow the theme. A literal color, border, corner, font or shadow in a component fails `src/themes/interfaceStyle.guard.test.ts`.

Put fields on a panel or sheet, not inside `.ds-inset`. The two share a fill, so a field there disappears when borders are off.
