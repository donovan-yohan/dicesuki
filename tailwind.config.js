/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      // Fonts, corners and borders follow the active theme. Sizes and spacing never do.
      fontFamily: {
        sans: ['var(--font-family-primary)'],
        mono: ['var(--font-family-mono)'],
      },
      // `rounded-full` stays a true circle, for dots, avatars and spinners.
      borderRadius: {
        DEFAULT: 'var(--border-radius-sm)',
        sm: 'var(--border-radius-sm)',
        md: 'var(--border-radius-md)',
        lg: 'var(--border-radius-md)',
        xl: 'var(--border-radius-md)',
        '2xl': 'var(--border-radius-lg)',
        '3xl': 'var(--border-radius-lg)',
      },
      // `border-2` stays put, for rings that carry meaning such as a player's color.
      borderWidth: { DEFAULT: 'var(--ds-hairline)' },
      borderColor: { DEFAULT: 'var(--ds-edge)' },
      // Theme-aware colors using CSS variables
      colors: {
        'theme-primary': 'var(--color-primary)',
        'theme-accent': 'var(--color-accent)',
        // Label colour for anything sitting ON an accent fill. Use
        // `text-theme-on-accent` with `bg-theme-accent` — never `text-white`
        // or `text-theme-primary`, which are not guaranteed to read on it.
        'theme-on-accent': 'var(--color-on-accent)',
        'theme-bg': 'var(--color-background)',
        'theme-surface': 'var(--color-surface)',
        'theme-border': 'var(--ds-edge)',
        'theme-error': 'var(--color-error)',
        'theme-text': 'var(--color-text-primary)',
        'theme-text-secondary': 'var(--color-text-secondary)',
        'theme-text-muted': 'var(--color-text-muted)',
      },
    },
  },
  // A phone held sideways, at the same height as the short layout in src/table.css.
  plugins: [({ addVariant }) => addVariant('short', '@media (max-height: 545px)')],
}
