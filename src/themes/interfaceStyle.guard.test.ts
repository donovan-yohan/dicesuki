/**
 * No screen paints its own look.
 *
 * Fonts, corners, borders, shadows and colors come from the active theme, so a
 * cosmetic can change them. A literal in a component is a spot no cosmetic can
 * reach. Use a `ds-` class from `src/table.css`, or a Tailwind class such as
 * `rounded-md`, `border` or `text-theme-accent`, which follow the theme too.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const COMPONENTS = join(process.cwd(), 'src', 'components')

/** Colors that mean something other than the theme. */
const EXEMPT: Record<string, string> = {
  'Scene.tsx': 'scene lights, and a readout only developers see',
  'multiplayer/QrCode.tsx': 'cameras need black on white',
  'multiplayer/RoomEntry.tsx': 'the player colors on offer',
  'panels/SharedInventoryDicePreviewCanvas.tsx': 'materials of 3D dice',
}
const NOT_INTERFACE = /^(dice|environment|effects|test)\//

const LITERALS = {
  color: /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:white|black|gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/i,
  border: /['"`][\d.]+px (?:solid|dashed)|\bborderWidth:|\bborder-\[/,
  corner: /\bborderRadius:|\brounded-\[/,
  font: /\bfontFamily:|\bfont-\[/,
  shadow: /\b(?:box|text)Shadow:|\bshadow-(?:sm|md|lg|xl|2xl|\[)/,
}

function literals(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '')
  return code.split('\n').flatMap((line, index) =>
    Object.entries(LITERALS).filter(([, pattern]) => pattern.test(line)).map(([kind]) => `${index + 1} ${kind}: ${line.trim()}`))
}

const screens = (readdirSync(COMPONENTS, { recursive: true }) as string[])
  .filter(file => file.endsWith('.tsx') && !file.endsWith('.test.tsx') && !NOT_INTERFACE.test(file))

describe('interface style comes from the theme', () => {
  it('finds every screen', () => expect(screens.length).toBeGreaterThan(40))

  it.each(screens.filter(file => !EXEMPT[file]))('%s', file => {
    expect(literals(readFileSync(join(COMPONENTS, file), 'utf8'))).toEqual([])
  })

  it.each(Object.keys(EXEMPT))('%s still needs its exemption', file => {
    expect(literals(readFileSync(join(COMPONENTS, file), 'utf8'))).not.toEqual([])
  })

  it.each([
    [`<p style={{ color: '#fff' }}>`, 'color'],
    [`<p style={{ background: 'rgba(0, 0, 0, 0.3)' }}>`, 'color'],
    [`<p className="text-white">`, 'color'],
    [`<p style={{ border: '1px solid var(--ds-edge)' }}>`, 'border'],
    [`<p style={{ borderRadius: 8 }}>`, 'corner'],
    [`<p style={{ fontFamily: 'Arial' }}>`, 'font'],
    [`<p className="shadow-lg">`, 'shadow'],
  ])('catches %s', (line, kind) => expect(literals(line)).toEqual([`1 ${kind}: ${line}`]))

  it('lets theme classes and comments through', () => {
    expect(literals(`// was #fff\n/* border: '1px solid red' */\n<p className="ds-panel rounded-md border text-theme-text" />`)).toEqual([])
  })
})
