/**
 * renderScale — the single source for the fixed on-screen dice scale (ADR-008
 * amendment).
 *
 * The solo/table view holds a die at a constant CSS-pixel size so it reads as a
 * real 16 mm die on a phone; a larger canvas reveals a bigger arena instead of
 * magnifying the dice. Only a table too small for a full throw draws them smaller
 * (see MIN_SOLO_FLOOR_AREA). TWO things must agree on that scale, and both read it
 * from here so they can never drift:
 *   1. the camera (`MultiplayerCamera` in `Scene.tsx`) — sets a fixed zoom, and
 *   2. the arena footprint the solo room is asked to build (`useMultiplayerStore`
 *      → worker → wasm `ArenaBounds::from_half_extents`).
 *
 * Because the arena world size is derived from the same (viewport px ÷ scale) the
 * camera uses, the walls exactly frame the visible viewport.
 */

/**
 * CSS pixels covered by one world unit (a die edge) at the floor plane.
 * `65` (current): dialed in on-device to read as a real 16 mm die on a phone.
 * Recommended ~40–80 CSS px/unit. Override live with `?ppu=NN` for tuning.
 */
export const DICE_PIXELS_PER_UNIT = 65

/**
 * On-screen scale for phone-sized screens. The desktop-calibrated
 * {@link DICE_PIXELS_PER_UNIT} makes dice dominate a small viewport (few
 * dice-widths across), so phones use a smaller fixed scale: dice read smaller and
 * the tray fits more of them. Still a *fixed* real-world size (ADR-008), just
 * calibrated for small screens. Live-tune with `?ppu=NN`.
 * - `46` (current): ~29% smaller than desktop. Recommended ~40–56.
 */
export const MOBILE_DICE_PIXELS_PER_UNIT = 46

/**
 * A viewport whose SHORTER side is ≤ this (CSS px) is treated as a phone and uses
 * {@link MOBILE_DICE_PIXELS_PER_UNIT}. Short-side keying catches phones in either
 * orientation while leaving tablets/desktops on the desktop scale.
 */
export const MOBILE_VIEWPORT_MAX_PX = 600

/**
 * The device-appropriate base scale before any `?ppu` override: the smaller mobile
 * scale on phone-sized viewports, else the desktop scale. DOM-guarded (falls back
 * to desktop off-DOM / in tests).
 */
function baseDicePixelsPerUnit(): number {
  if (typeof window !== 'undefined') {
    const shortSide = Math.min(window.innerWidth, window.innerHeight)
    if (shortSide > 0 && shortSide <= MOBILE_VIEWPORT_MAX_PX) {
      return MOBILE_DICE_PIXELS_PER_UNIT
    }
  }
  return DICE_PIXELS_PER_UNIT
}

/**
 * Fraction of the screen the arena fills (each dimension). `1` (current): the walls
 * are the edges of the phone. Override live with `?fill=NN` (percent, e.g. `?fill=90`).
 */
export const ARENA_VIEWPORT_FILL = 1

/**
 * Smallest solo floor (square world units). A batch drops in layers, and on a
 * floor too small for two of them the rest start above the lid and settle on top
 * of it. Below this the tray keeps its shape and the dice are drawn smaller, so
 * every phone can throw a full table.
 * - `84` (current): the least area that drops 30 dice in two layers at any aspect
 *   from 0.3 to 3.6. `soloFloor.guard.test.ts` checks it against the engine.
 */
export const MIN_SOLO_FLOOR_AREA = 84

/**
 * Resolve the active scale: the `?ppu=NN` query override when present and valid,
 * otherwise {@link DICE_PIXELS_PER_UNIT}. Guarded for non-DOM/test contexts.
 */
export function resolvePixelsPerUnit(): number {
  return readNumberParam('ppu', baseDicePixelsPerUnit(), (v) => v > 0)
}

/**
 * Resolve the active arena fill fraction: `?fill=NN` (a percent, 1–100) when
 * present and valid, otherwise {@link ARENA_VIEWPORT_FILL}. Clamped to (0, 1].
 */
export function resolveArenaFill(): number {
  const pct = readNumberParam('fill', ARENA_VIEWPORT_FILL * 100, (v) => v > 0 && v <= 100)
  return pct / 100
}

/**
 * Camera height (world units) for the top-down perspective camera of vertical
 * field-of-view `fovDeg` to frame an arena of half-extents `arenaHalfX`×`arenaHalfZ`
 * inside a `viewportW`×`viewportH` px window, inset by `fill` (Shared-ADR-009).
 *
 * Both axes must fit, so the tighter constraint wins and the slack axis is
 * letterboxed — a host-chosen shared arena shape then fits any viewport. When the
 * arena aspect equals the viewport aspect (solo fit-to-window, or 9:16 on a 9:16
 * screen) the two constraints coincide and this equals the fixed-scale framing —
 * the 9:16 fixed point is preserved.
 */
export function arenaFitCameraHeight(
  arenaHalfX: number,
  arenaHalfZ: number,
  viewportW: number,
  viewportH: number,
  fovDeg: number,
  fill: number = resolveArenaFill(),
): number {
  const halfFovV = ((fovDeg * Math.PI) / 180) / 2
  const viewportAspect = viewportW / viewportH
  const needForDepth = (2 * arenaHalfZ) / fill
  const needForWidth = (2 * arenaHalfX) / fill / viewportAspect
  const worldHeightVisible = Math.max(needForDepth, needForWidth)
  return worldHeightVisible / (2 * Math.tan(halfFovV))
}

/** Read a positive numeric query param, validated, else `fallback`. DOM-guarded. */
function readNumberParam(
  key: string,
  fallback: number,
  valid: (v: number) => boolean,
): number {
  try {
    if (typeof window !== 'undefined') {
      const raw = new URLSearchParams(window.location.search).get(key)
      if (raw) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed) && valid(parsed)) return parsed
      }
    }
  } catch {
    // ignore — fall through to the default
  }
  return fallback
}

/**
 * Longest solo wall (world units), twice the engine's `ARENA_MAX_HALF_EXTENT`. The
 * engine limits each side on its own, which would bend the box out of the screen's shape.
 */
export const MAX_SOLO_SIDE = 48

/**
 * The full arena world dimensions (width across the screen, depth down it) for a
 * viewport of `widthPx` × `heightPx` CSS pixels, `size` times as long as the box that
 * shows dice at the active scale. Kept between {@link MIN_SOLO_FLOOR_AREA} and
 * {@link MAX_SOLO_SIDE} without changing shape. The camera fits whatever comes back,
 * so the walls always frame the viewport. Returns `undefined` in non-DOM/degenerate
 * cases so the room falls back to the fixed 9:16 arena.
 */
export function arenaDimensionsForViewport(
  widthPx: number,
  heightPx: number,
  size = 1,
  pixelsPerUnit: number = resolvePixelsPerUnit(),
): { width: number; depth: number } | undefined {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0 ||
    !(pixelsPerUnit > 0)
  ) {
    return undefined
  }
  const least = Math.sqrt(MIN_SOLO_FLOOR_AREA / (widthPx * heightPx))
  const most = MAX_SOLO_SIDE / Math.max(widthPx, heightPx)
  const within = (scale: number) => Math.max(least, Math.min(most, scale))
  const scale = within(size * within(resolveArenaFill() / pixelsPerUnit))
  return { width: widthPx * scale, depth: heightPx * scale }
}
