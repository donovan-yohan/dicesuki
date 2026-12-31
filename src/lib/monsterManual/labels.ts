export const systemLabels = { '5e': '5e', pf2e: 'Pathfinder 2e' } as const

export function formatCr(cr: number): string {
  return cr === 0.125 ? '1/8' : cr === 0.25 ? '1/4' : cr === 0.5 ? '1/2' : String(cr)
}
