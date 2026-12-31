import { Check } from 'lucide-react'
import { useTheme } from '../contexts/ThemeContext'
import { getBundledGltfDiceAsset } from '../lib/collectibleCatalog'
import { STANDARD_DICE_SETS } from '../lib/themeDicePresentation'
import { DiceIcon } from './icons/DiceIcon'
import { BottomSheet } from './panels/BottomSheet'
import { useEconomyAccess } from '../hooks/useEconomyAccess'

interface ThemeSelectorProps {
  isOpen: boolean
  onClose: () => void
}

export function ThemeSelector({ isOpen, onClose }: ThemeSelectorProps) {
  const { currentTheme, setTheme, availableThemes, ownedThemes, purchaseTheme } = useTheme()

  // Priced themes are a storefront, so they obey the same per-user monetization
  // gate as everything under `ShopPanel` (`src/hooks/useEconomyAccess.ts`).
  // Today `ThemeProvider` dev-grants every theme id, so `isOwned` is always true
  // and none of this is reachable — which is exactly why it needs the gate now:
  // the day theme ownership becomes real, dollar prices and a "click to
  // purchase" affordance would otherwise appear in Settings for every player.
  const economyAccess = useEconomyAccess()
  const canPurchase = (theme: { id: string; price: number }) =>
    economyAccess && !ownedThemes.includes(theme.id) && theme.price > 0

  const handleThemeSelect = async (themeId: string) => {
    // Check if user owns the theme
    if (ownedThemes.includes(themeId)) {
      setTheme(themeId)
      onClose()
      return
    }
    // Gate on PRICE, not on access. `purchaseTheme` doubles as the free-theme
    // grant path (`ThemeProvider`: `price === 0` just marks it owned), and a
    // free unowned theme is a designed state that belongs to the un-flagged
    // experience. Only a real money purchase needs the flag.
    const theme = availableThemes.find(candidate => candidate.id === themeId)
    if (theme && theme.price > 0 && !economyAccess) return
    const success = await purchaseTheme(themeId)
    if (success) {
      setTheme(themeId)
      onClose()
    }
  }

  const choices = availableThemes.filter(theme => ownedThemes.includes(theme.id) || theme.price === 0 || economyAccess)
  return (
    <BottomSheet isOpen={isOpen} title="Table theme" height="auto" onClose={onClose} onBack={onClose}
      handleOnlyDrag constrainToViewport desktopClassName="ds-compact-sheet">
      <div className="grid gap-3">
        {choices.map(theme => {
          const selected = currentTheme.id === theme.id
          const setId = STANDARD_DICE_SETS.find(set => set.themeId === theme.id)?.setId
          const art = setId && getBundledGltfDiceAsset(`${setId}/d20`)?.thumbnailUrl
          return (
            <button key={theme.id} type="button" className="ds-button settings-row theme-choice"
              aria-pressed={selected} onClick={() => void handleThemeSelect(theme.id)}>
              {art ? <img src={art} alt="" width={54} height={54} /> : <DiceIcon type="d20" size={46} tone="currentColor" />}
              <div>
                <h3>{theme.name}</h3>
                <small>{theme.description}</small>
                {canPurchase(theme) && <small>Click to purchase and activate</small>}
              </div>
              {selected ? (
                <span className="theme-active"><Check size={18} /><span>Active</span></span>
              ) : canPurchase(theme) ? (
                <span>${(theme.price / 100).toFixed(2)}</span>
              ) : ownedThemes.includes(theme.id) && theme.price > 0 ? <span>Owned</span> : null}
            </button>
          )
        })}
      </div>
    </BottomSheet>
  )
}
