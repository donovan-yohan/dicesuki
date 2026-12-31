import type { LucideIcon } from 'lucide-react'
import { useTheme } from '../../contexts/ThemeContext'
import type { ThemeIcons } from '../../themes/tokens'
import { ThemeIcon } from './ThemeIcon'

interface HudIconProps {
  name: keyof ThemeIcons
  /** Drawn when the theme leaves this icon out. */
  fallback: LucideIcon
  className?: string
}

/** One of the active theme's own icons. The button around it says what it does. */
export function HudIcon({ name, fallback: Fallback, className }: HudIconProps) {
  const src = useTheme().currentTheme.assets.icons[name]
  return src ? <ThemeIcon src={src} className={className} /> : <Fallback className={className} aria-hidden />
}
