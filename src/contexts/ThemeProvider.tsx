/**
 * Theme Provider
 *
 * Provides theme management across the application.
 * Handles theme switching, CSS variable updates, and asset preloading.
 */

import { useEffect, useState, type ReactNode } from 'react'
import { defaultTheme, type Theme } from '../themes/tokens'
import { interfaceVariables } from '../themes/interfaceVariables'
import { THEME_REGISTRY, getThemeById } from '../themes/registry'
import { useSettingsStore } from '../store/useSettingsStore'
import { ThemeContext, type ThemeContextValue } from './ThemeContext'

const STORAGE_KEY_OWNED_THEMES = 'dicesuki-owned-themes'

interface ThemeProviderProps {
  children: ReactNode
}

/** Resolve a theme id to a Theme, falling back to the default. */
function resolveTheme(themeId: string): Theme {
  return getThemeById(themeId) ?? defaultTheme
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  // The selected theme id lives in useSettingsStore (issue #82) so it can be
  // synced per-account. ThemeProvider stays the source of the resolved Theme
  // object + owned-themes/purchase concerns, and reacts to remote sync updates.
  const [currentTheme, setCurrentTheme] = useState<Theme>(() =>
    resolveTheme(useSettingsStore.getState().themeId),
  )

  // Keep the resolved theme in step with the settings store — covers remote
  // hydration on sign-in (theme applied without reload) and any other writer.
  useEffect(() => {
    return useSettingsStore.subscribe((state) => {
      setCurrentTheme((prev) => {
        const next = resolveTheme(state.themeId)
        return next.id === prev.id ? prev : next
      })
    })
  }, [])

  // For now, all themes are owned by default for development/testing
  const [ownedThemes, setOwnedThemes] = useState<string[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEY_OWNED_THEMES)
    if (saved) {
      try {
        const parsed = JSON.parse(saved)
        return Array.isArray(parsed) ? parsed : THEME_REGISTRY.map(t => t.id)
      } catch {
        return THEME_REGISTRY.map(t => t.id)
      }
    }
    return THEME_REGISTRY.map(t => t.id)
  })

  useEffect(() => {
    applyCSSVariables(currentTheme)
    preloadThemeAssets(currentTheme)
  }, [currentTheme])

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_OWNED_THEMES, JSON.stringify(ownedThemes))
  }, [ownedThemes])

  // Migration: ensure all themes are owned in development/testing.
  useEffect(() => {
    const allThemeIds = THEME_REGISTRY.map(t => t.id)
    const missingThemes = allThemeIds.filter(id => !ownedThemes.includes(id))

    if (missingThemes.length > 0) {
      console.log('[ThemeProvider] Granting access to all themes:', missingThemes)
      setOwnedThemes([...ownedThemes, ...missingThemes])
    }
  }, [ownedThemes])

  const setTheme = (themeId: string): boolean => {
    const theme = getThemeById(themeId)
    if (!theme) {
      console.error(`Theme "${themeId}" not found in registry`)
      return false
    }

    if (!ownedThemes.some(id => getThemeById(id)?.id === theme.id)) {
      console.warn(`Cannot switch to theme "${themeId}" - not owned by user`)
      return false
    }

    // Write to the settings store (persisted + synced); the subscription above
    // updates the resolved currentTheme.
    useSettingsStore.getState().setThemeId(theme.id)
    setCurrentTheme(theme)
    return true
  }

  const purchaseTheme = async (themeId: string): Promise<boolean> => {
    const theme = getThemeById(themeId)
    if (!theme) {
      console.error(`Theme "${themeId}" not found`)
      return false
    }

    if (theme.price === 0) {
      if (!ownedThemes.includes(themeId)) {
        setOwnedThemes([...ownedThemes, themeId])
      }
      return true
    }

    // TODO: Implement payment flow. For now, just add to owned themes.
    console.log(`[DEV] Simulating purchase of "${theme.name}" for $${theme.price / 100}`)

    if (!ownedThemes.includes(themeId)) {
      setOwnedThemes([...ownedThemes, themeId])
    }

    return true
  }

  const value: ThemeContextValue = {
    currentTheme,
    setTheme,
    availableThemes: THEME_REGISTRY,
    ownedThemes,
    purchaseTheme,
  }

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

function applyCSSVariables(theme: Theme) {
  const root = document.documentElement
  root.dataset.theme = theme.id
  for (const [name, value] of Object.entries(interfaceVariables(theme))) root.style.setProperty(name, value)
}

function preloadThemeAssets(theme: Theme) {
  const imagesToPreload = [
    theme.assets.ui.navbar.background,
    theme.assets.ui.navbar.pattern,
    theme.assets.ui.buttons.primary,
    theme.assets.ui.buttons.secondary,
    theme.assets.backgrounds.main,
    theme.assets.backgrounds.dice,
    ...Object.values(theme.assets.icons),
  ].filter(Boolean) as string[]

  imagesToPreload.forEach((src) => {
    const img = new Image()
    img.src = src
  })
}
