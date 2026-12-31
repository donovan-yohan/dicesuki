# ADR 003 - Token-Based Theme System

* Date: 2026/02/15
* Status: Accepted
* Deciders: Donovan, Development Team

## Context

Dicesuki supports multiple visual themes as purchasable cosmetic skins. Themes affect the entire visual experience: UI colors and typography, dice materials and colors, 3D environment (floor, walls, lighting), and future assets (icons, sounds, backgrounds). Themes must be swappable at runtime without page reload, and a cosmetic should be able to restyle the interface of any theme.

The theme system must cover:
- **UI layer:** Colors, fonts, corners, borders, depth, shadows, icons
- **3D dice:** Per-type default colors, material properties (roughness, metalness, emissive), numbering style
- **3D environment:** Floor/wall/ceiling colors and materials, lighting setup, background/skybox
- **Assets:** UI backgrounds, button assets, icon sets, sound effects (all nullable for progressive enhancement)
- **Cosmetics:** Partial restyles of the UI layer, worn over any theme

## Decision

The theme system MUST use a **design token architecture** defined in `src/themes/tokens.ts`. Each theme is a complete `Theme` object containing nested token groups.

### Token Structure

```typescript
Theme {
  // Metadata
  id, name, description, price, category

  // Design tokens
  tokens: {
    colors: ThemeColors        // UI color palette
    typography: ThemeTypography // Font families
    effects: ThemeEffects      // Corners, border width, depth, table frame, shadows
  }

  // Asset references (all nullable)
  assets: {
    ui: ThemeUIAssets           // Navbar, button backgrounds
    backgrounds: ThemeBackgrounds
    icons: ThemeIcons
    sounds: ThemeSounds
  }

  // 3D customization
  dice: DiceCustomization      // Per-type colors, materials, numbering
  environment: EnvironmentCustomization  // Floor, walls, ceiling, lighting, background
}
```

### Theme Delivery

- Themes MUST be defined as TypeScript objects in `src/themes/tokens.ts`
- Each theme MUST implement the complete `Theme` interface (no partial themes)
- Asset references (icons, sounds, textures) SHOULD use nullable fields (`string | null`) to allow progressive enhancement; components MUST fall back gracefully when an asset is `null`
- The `defaultTheme` MUST always be available and have `price: 0`

### Theme Application

- `ThemeProvider` (React Context) MUST provide the active theme to the component tree
- `interfaceVariables()` in `src/themes/interfaceVariables.ts` MUST be the only place that turns a theme into CSS variables. `src/table.css` derives every other shade, line and shadow from those
- UI components MUST style themselves with the shared `ds-` classes or the Tailwind classes mapped to the theme, never with a literal color, border, corner, font or shadow. `src/themes/interfaceStyle.guard.test.ts` enforces this
- Layout MUST NOT depend on a theme. Sizes and spacing are not tokens
- 3D scene components MUST read dice and environment tokens from the active theme to configure materials, lighting, and geometry
- Theme switching MUST NOT require a page reload

### Cosmetics

- A `Cosmetic` names only what it changes; `withCosmetic(theme, cosmetic)` returns a complete `Theme`. The three worlds are built this way, from `src/themes/worldCosmetics.json`
- A cosmetic MUST NOT contain dice or environment tokens. Players bring their own dice, and the host chooses the room
- Every theme a cosmetic can be worn over MUST still pass `auditTheme()`

See [Cosmetics](../../guides/cosmetics.md) for each setting and how to add one.

### Current Themes

| ID | Name | Price |
|----|------|-------|
| `default` | Classic Dice | Free |
| `sunlit-glade-cel` | Sunlit Glade · Cel | Free |
| `cyberpunk-cutline` | Cyberpunk · Cutline | Free |
| `monster-dungeon` | Monster Dungeon | Free |

Older ids still resolve to these through `LEGACY_THEME_IDS`.

## Alternatives Considered

**CSS Custom Properties (CSS Variables):** Works well for UI colors and typography but cannot drive Three.js material properties, lighting parameters, or 3D environment configuration. A JavaScript token system is required to bridge both the 2D UI and 3D scene.

**Tailwind Theme Configuration:** Tailwind's `theme.extend` is compile-time only and cannot support runtime theme switching or the 3D customization layer. The app uses Tailwind for utility classes but not for theme token delivery.

**Separate config per theme (JSON files):** Would work but loses TypeScript type safety and IDE autocompletion. Inline TypeScript objects ensure themes conform to the `Theme` interface at compile time.

## Consequences

### Positive

- Single source of truth for all visual configuration across UI and 3D layers
- TypeScript interfaces enforce completeness: every theme must define every token
- Nullable asset fields enable progressive theme development (add icons/sounds later without breaking existing themes)
- One partial format restyles any theme, so a new look does not need a new theme
- Adding a new theme is a single object conforming to the `Theme` interface

### Negative / Considerations

- Theme objects are large (~200 lines each); `tokens.ts` file grows linearly with theme count. May need to split into per-theme files if the catalog grows significantly
- No hot-reload for theme changes during development (requires re-render)
- 3D material properties (roughness, metalness, emissive) require manual tuning per theme; no visual editor exists
- Asset references are currently all `null` (placeholder); the asset pipeline for icons, textures, and sounds is not yet built
- Price field exists but no purchase/unlock flow is implemented yet
