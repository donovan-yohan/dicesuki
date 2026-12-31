import type { DiceShape } from './geometries'
import type { DicePresentationMetadata } from './multiplayerMessages'
import { createBasicDicePresentation } from './basicDice'
import { getBundledGltfDiceAsset, getCatalogAssetVersion, getCatalogItemByKey } from './collectibleCatalog'

export const STANDARD_DICE_SETS = [
  { themeId: 'default', name: 'Classic', setId: undefined },
  { themeId: 'sunlit-glade-cel', name: 'Woodland', setId: 'woodland-sculpted-set' },
  { themeId: 'cyberpunk-cutline', name: 'Cutline', setId: 'cyberpunk-cutline-set' },
  { themeId: 'monster-dungeon', name: 'Dungeon', setId: 'monster-dungeon-set' },
] as const
const STANDARD_SHAPES = new Set<DiceShape>(['d4', 'd6', 'd8', 'd10', 'd12', 'd20'])

/** Infinite visual supply, not a collectible instance or an ownership grant. */
export function createThemeDicePresentation(themeId: string | undefined, shape: DiceShape): DicePresentationMetadata {
  const setId = STANDARD_DICE_SETS.find(set => set.themeId === themeId)?.setId
  const item = setId && STANDARD_SHAPES.has(shape) ? getCatalogItemByKey(`${setId}/${shape}`) : undefined
  const asset = item ? getCatalogAssetVersion(item.assetVersionId) : undefined
  if (!item || item.diceType !== shape || item.setId !== setId || !asset
    || asset.catalogItemId !== item.id || asset.assetKind !== 'gltf'
    || !getBundledGltfDiceAsset(item.catalogKey, asset.id, shape)) {
    return createBasicDicePresentation(shape)
  }
  return {
    customAssetId: item.catalogKey,
    customAssetVersionId: asset.id,
    customAssetName: asset.metadata.diceMetadata.name,
    displayName: asset.metadata.name,
    setId: item.setId,
    baseColor: asset.metadata.appearance.baseColor,
    accentColor: asset.metadata.appearance.accentColor,
    material: asset.metadata.appearance.material,
  }
}
