/**
 * Theme Contrast Model — WCAG 2.1 ratios for the pairings the UI really ships
 *
 * PO 2026-07-27 flagged "dark font over dark background" as a blocker for
 * theme scaling. This module is the machine-checkable answer: it declares, in
 * one place, every foreground/background pairing that components actually
 * render, so `contrast.guard.test.ts` can walk the whole theme registry and
 * fail closed when any theme — including one added next month — ships an
 * illegible combination.
 *
 * Adding a newly consumed pairing is one entry in `CONTRAST_PAIRINGS`.
 *
 * Scope note: this gate covers TEXT contrast (WCAG 1.4.3). Purely decorative
 * pairings are listed in `EXCLUDED_PAIRINGS` with a rationale rather than
 * being silently omitted.
 *
 * KNOWN STRUCTURAL LIMIT — read before trusting a green run.
 * ---------------------------------------------------------
 * This manifest is a *declaration*, not a discovery mechanism. It proves that
 * every pairing listed here is legible in every registered theme; it cannot
 * prove the list is complete. A component that starts consuming a new
 * combination — say, `text.muted` on an `accent` fill — is invisible to this
 * gate until someone adds the entry. That gap is real: the first pass of this
 * work shipped a green suite while eight live accent-filled controls still
 * painted `text.primary` on `accent`, because none of them were declared.
 *
 * `contrast.source.guard.test.ts` closes the highest-value slice of that gap
 * by scanning component source for accent-filled controls whose label is not
 * `onAccent`. It is a source-shape check, not a full render-tree audit — the
 * remaining exposure is other token combinations, which stay a review
 * responsibility until someone extends the scanner.
 */

import type { Theme } from './tokens'

// ============================================================================
// WCAG 2.1 math
// ============================================================================

/** Parse `#rgb` / `#rrggbb` into 0-255 channels. */
export function hexToRgb(hex: string): [number, number, number] {
  const raw = hex.trim().replace('#', '')
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    throw new Error(`Not a hex colour: "${hex}"`)
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ]
}

/** WCAG 2.1 relative luminance (sRGB). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio between two opaque colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Composite `fg` at `alpha` over opaque `bg` (source-over), returning hex. */
export function compositeOver(fg: string, alpha: number, bg: string): string {
  const f = hexToRgb(fg)
  const b = hexToRgb(bg)
  const mixed = f.map((channel, i) => Math.round(channel * alpha + b[i] * (1 - alpha)))
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

// ============================================================================
// Token addressing
// ============================================================================

/**
 * Every colour token that can act as a foreground or an opaque backdrop.
 * Kept as an explicit union so a typo in the manifest is a type error.
 */
export type ColorTokenPath =
  | 'primary'
  | 'secondary'
  | 'accent'
  | 'onAccent'
  | 'background'
  | 'surface'
  | 'error'
  | 'text.primary'
  | 'text.secondary'
  | 'text.muted'

export function resolveToken(theme: Theme, path: ColorTokenPath): string {
  const c = theme.tokens.colors
  switch (path) {
    case 'primary':
      return c.primary
    case 'secondary':
      return c.secondary
    case 'accent':
      return c.accent
    case 'onAccent':
      return c.onAccent
    case 'background':
      return c.background
    case 'surface':
      return c.surface
    case 'error':
      return c.error
    case 'text.primary':
      return c.text.primary
    case 'text.secondary':
      return c.text.secondary
    case 'text.muted':
      return c.text.muted
  }
}

/**
 * A backdrop is a theme token, optionally with another mixed into it. Mixing
 * `alpha` of one color over another here equals the same percentage in CSS
 * `color-mix(in srgb, …)`.
 */
export interface Backdrop {
  /** Human name used in failure messages. */
  readonly id: string
  readonly base: ColorTokenPath
  readonly overlay?: { readonly color: ColorTokenPath; readonly alpha: number }
  /** Where this backdrop is painted, so a reviewer can verify the claim. */
  readonly source: string
}

/** Every fill the shared classes in `src/table.css` put text on. */
export const BACKDROPS = {
  background: {
    id: 'background',
    base: 'background',
    source: '.ds-inset, .ds-field, .ds-chip and .ds-choice; full pages and pull overlays',
  },
  surface: {
    id: 'surface',
    base: 'surface',
    source: '.ds-panel, .ds-sheet and .ds-notice; the result pills over the table',
  },
  control: {
    id: 'control',
    base: 'surface',
    overlay: { color: 'secondary', alpha: 0.18 },
    source: '.ds-button, through --ds-key',
  },
  accentFill: {
    id: 'accent-fill',
    base: 'accent',
    source: '.ds-primary and bg-theme-accent',
  },
  textFill: {
    id: 'text-fill',
    base: 'text.primary',
    source: '.ds-light, the fill of whatever is selected',
  },
  primaryFill: {
    id: 'primary-fill',
    base: 'primary',
    source: 'bg-theme-primary controls in artist-tools',
  },
} as const satisfies Record<string, Backdrop>

export function resolveBackdrop(theme: Theme, backdrop: Backdrop): string {
  const base = resolveToken(theme, backdrop.base)
  return backdrop.overlay
    ? compositeOver(resolveToken(theme, backdrop.overlay.color), backdrop.overlay.alpha, base)
    : base
}

// ============================================================================
// Threshold classes (WCAG 2.1 SC 1.4.3)
// ============================================================================

/**
 * `normal` — body text below 18.66px bold / 24px regular. 4.5:1.
 * `large`  — 18.66px bold or 24px+. 3:1.
 *
 * Classify honestly: a pairing is only `large` if EVERY site that renders it
 * is genuinely large.
 */
export type ThresholdClass = 'normal' | 'large'

export const THRESHOLDS: Record<ThresholdClass, number> = {
  normal: 4.5,
  large: 3,
}

// ============================================================================
// The manifest
// ============================================================================

export interface ContrastPairing {
  /** Stable name, quoted verbatim in failure messages. */
  readonly name: string
  readonly fg: ColorTokenPath
  readonly bg: Backdrop
  readonly threshold: ThresholdClass
  /** A real render site, so the manifest can be audited against the code. */
  readonly usedBy: string
}

/** Every text pairing the UI renders through the theme tokens. */
export const CONTRAST_PAIRINGS: readonly ContrastPairing[] = [
  // ── text.primary ─────────────────────────────────────────────────────────
  { name: 'text.primary on background', fg: 'text.primary', bg: BACKDROPS.background, threshold: 'normal', usedBy: 'field values, room codes, history rolls, the public rooms page' },
  { name: 'text.primary on surface', fg: 'text.primary', bg: BACKDROPS.surface, threshold: 'normal', usedBy: 'sheet titles and body copy, table menu, result pill numbers' },
  { name: 'text.primary on control', fg: 'text.primary', bg: BACKDROPS.control, threshold: 'normal', usedBy: 'the label of every plain button' },
  { name: 'text.primary on primary fill', fg: 'text.primary', bg: BACKDROPS.primaryFill, threshold: 'normal', usedBy: 'artist-tools file input label (file:bg-theme-primary file:text-theme-text)' },

  // ── text.secondary ───────────────────────────────────────────────────────
  { name: 'text.secondary on background', fg: 'text.secondary', bg: BACKDROPS.background, threshold: 'normal', usedBy: 'chips, history details, rules sections, pull results' },
  { name: 'text.secondary on surface', fg: 'text.secondary', bg: BACKDROPS.surface, threshold: 'normal', usedBy: 'field labels, dock labels, result pill dice types, quiet buttons' },
  { name: 'text.secondary on control', fg: 'text.secondary', bg: BACKDROPS.control, threshold: 'normal', usedBy: 'settings row descriptions, the unselected library tab' },
  { name: 'text.secondary on primary fill', fg: 'text.secondary', bg: BACKDROPS.primaryFill, threshold: 'normal', usedBy: 'artist-tools inactive tab buttons (bg-theme-primary text-theme-text-secondary)' },

  // ── text.muted ───────────────────────────────────────────────────────────
  { name: 'text.muted on background', fg: 'text.muted', bg: BACKDROPS.background, threshold: 'normal', usedBy: 'field placeholders, die inspector labels, wallet notes' },
  { name: 'text.muted on surface', fg: 'text.muted', bg: BACKDROPS.surface, threshold: 'normal', usedBy: 'advanced rule help, inventory set names, account note' },
  { name: 'text.muted on primary fill', fg: 'text.muted', bg: BACKDROPS.primaryFill, threshold: 'normal', usedBy: 'artist-tools secondary labels on bg-theme-primary rows' },

  // ── accent as text ───────────────────────────────────────────────────────
  { name: 'accent text on background', fg: 'accent', bg: BACKDROPS.background, threshold: 'normal', usedBy: 'saved roll formulas, calculator operators, owned dice chips' },
  { name: 'accent text on surface', fg: 'accent', bg: BACKDROPS.surface, threshold: 'normal', usedBy: 'the score, table bonus pill' },
  { name: 'accent text on control', fg: 'accent', bg: BACKDROPS.control, threshold: 'normal', usedBy: 'the open dock button, creature roll formulas' },

  // ── the label on a solid fill ────────────────────────────────────────────
  { name: 'onAccent on accent fill', fg: 'onAccent', bg: BACKDROPS.accentFill, threshold: 'normal', usedBy: 'Roll, Join room, Save roll and every other .ds-primary' },
  { name: 'background on text fill', fg: 'background', bg: BACKDROPS.textFill, threshold: 'normal', usedBy: 'the selected tab, filter, die or player' },

  // ── destructive / validation ─────────────────────────────────────────────
  { name: 'error text on background', fg: 'error', bg: BACKDROPS.background, threshold: 'normal', usedBy: 'missing dice chips, Discord posting errors, pull overlay alerts' },
  { name: 'error text on surface', fg: 'error', bg: BACKDROPS.surface, threshold: 'normal', usedBy: 'room code and roll name errors, blocked motion notice' },
] as const

/**
 * Pairings deliberately NOT gated, each with why. Kept in code so the omission
 * is a reviewed decision rather than an oversight.
 */
export const EXCLUDED_PAIRINGS = [
  {
    pairing: 'borders and outlines against their own backdrop',
    reason:
      'Non-text UI boundary (WCAG 1.4.11), not covered by this text gate. A theme may turn borders off ' +
      'entirely, so every control also has its own fill and label.',
  },
  {
    pairing: 'dice.* and environment.* colours',
    reason: 'Decorative 3D materials and lighting; no text is rendered on them.',
  },
] as const

// ============================================================================
// Audit
// ============================================================================

export interface PairingResult {
  readonly pairing: ContrastPairing
  readonly foreground: string
  readonly background: string
  readonly ratio: number
  readonly threshold: number
  readonly passes: boolean
}

/** Evaluate every manifest pairing for one theme. */
export function auditTheme(
  theme: Theme,
  pairings: readonly ContrastPairing[] = CONTRAST_PAIRINGS,
): PairingResult[] {
  return pairings.map((pairing) => {
    const foreground = resolveToken(theme, pairing.fg)
    const background = resolveBackdrop(theme, pairing.bg)
    const ratio = contrastRatio(foreground, background)
    const threshold = THRESHOLDS[pairing.threshold]
    return { pairing, foreground, background, ratio, threshold, passes: ratio >= threshold }
  })
}

/** Format one result for a test failure message. */
export function describeFailure(themeId: string, result: PairingResult): string {
  return (
    `[${themeId}] "${result.pairing.name}" is ${result.ratio.toFixed(2)}:1 ` +
    `(needs ${result.threshold}:1 for ${result.pairing.threshold} text) — ` +
    `${result.pairing.fg} ${result.foreground} on ${result.pairing.bg.id} ${result.background}. ` +
    `Rendered by: ${result.pairing.usedBy}.`
  )
}
