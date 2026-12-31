import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { auditTheme } from './contrast'
import { withCosmetic, type Cosmetic } from './cosmetics'
import { interfaceVariables } from './interfaceVariables'
import { THEME_REGISTRY } from './registry'
import { defaultTheme } from './tokens'

/** Everything a cosmetic may set, all at once and nothing like any shipped theme. */
const PAPER: Cosmetic = {
  colors: {
    primary: '#E8E0D0', secondary: '#8A7F6A', accent: '#8C2F1B', onAccent: '#FFFFFF',
    background: '#E4DBC8', surface: '#FAF6EC', error: '#9A1010',
    text: { primary: '#2A2118', secondary: '#4E4335', muted: '#5E5342' },
  },
  fonts: { primary: 'Verdana', display: 'Georgia', mono: 'Courier' },
  corners: { sm: '0px', md: '0px', lg: '0px' },
  borderWidth: 0,
  depth: 0,
  tableFrame: false,
  shadows: { md: 'none', lg: 'none' },
  icons: { roll: '/icons/woodland/roll.svg' },
}

describe('wearing a cosmetic', () => {
  it.each(THEME_REGISTRY)('restyles all of $id and leaves its dice, scenery and name alone', theme => {
    const worn = withCosmetic(theme, PAPER)

    expect(interfaceVariables(worn)).toEqual({
      'color-scheme': 'light',
      '--color-primary': '#E8E0D0',
      '--color-secondary': '#8A7F6A',
      '--color-accent': '#8C2F1B',
      '--color-on-accent': '#FFFFFF',
      '--color-background': '#E4DBC8',
      '--color-surface': '#FAF6EC',
      '--color-error': '#9A1010',
      '--color-text-primary': '#2A2118',
      '--color-text-secondary': '#4E4335',
      '--color-text-muted': '#5E5342',
      '--font-family-primary': 'Verdana',
      '--font-family-display': 'Georgia',
      '--font-family-mono': 'Courier',
      '--border-radius-sm': '0px',
      '--border-radius-md': '0px',
      '--border-radius-lg': '0px',
      '--border-width': '0',
      '--depth': '0px',
      '--shadow-md': 'none',
      '--shadow-lg': 'none',
      '--table-frame': 'none',
    })
    expect(worn.assets.icons).toEqual({ ...theme.assets.icons, roll: '/icons/woodland/roll.svg' })
    expect(worn.dice).toBe(theme.dice)
    expect(worn.environment).toBe(theme.environment)
    expect(worn.id).toBe(theme.id)
    expect(auditTheme(worn).filter(row => !row.passes)).toEqual([])
  })

  it.each<[string, Cosmetic, string[]]>([
    ['one font', { fonts: { display: 'Georgia' } }, ['--font-family-display']],
    ['one corner', { corners: { lg: '0px' } }, ['--border-radius-lg']],
    ['borders off', { borderWidth: 0 }, ['--border-width']],
    ['flat', { depth: 0 }, ['--depth']],
    ['one text color', { colors: { text: { muted: '#ffffff' } } }, ['--color-text-muted']],
    ['no table frame', { tableFrame: false }, ['--table-frame']],
    ['one shadow', { shadows: { md: 'none' } }, ['--shadow-md']],
    ['nothing', {}, []],
  ])('changes only what it names: %s', (_, cosmetic, changed) => {
    const before = interfaceVariables(defaultTheme)
    const after = interfaceVariables(withCosmetic(defaultTheme, cosmetic))
    expect(Object.keys(before).filter(name => before[name] !== after[name])).toEqual(changed)
  })

  it('does not alter the theme it is worn over', () => {
    const before = structuredClone(defaultTheme)
    withCosmetic(defaultTheme, PAPER)
    expect(defaultTheme).toEqual(before)
  })
})

describe('interface variables', () => {
  it('paints Classic before the app has loaded', () => {
    const css = readFileSync('src/index.css', 'utf8')
    const root = css.slice(css.indexOf(':root {'), css.indexOf('\n}'))
    const firstPaint = Object.fromEntries(Array.from(root.matchAll(/^ {2}([\w-]+): (.+);$/gm), ([, name, value]) => [name, value.toLowerCase()]))
    for (const [name, value] of Object.entries(interfaceVariables(defaultTheme))) {
      expect(firstPaint[name], name).toBe(value.toLowerCase())
    }
  })

  it('gives every world its own typeface, corners and icons', () => {
    const looks = THEME_REGISTRY.map(theme => {
      const css = interfaceVariables(theme)
      return [css['--font-family-mono'] + css['--font-family-primary'], css['--border-radius-md'], theme.assets.icons.roll].join()
    })
    expect(new Set(looks).size).toBe(THEME_REGISTRY.length)
  })
})
