import type { Page } from '@playwright/test'

// Start before navigation. A warm Vite server can load a store with ?t=…;
// importing the plain path then creates a second, empty Zustand instance.
export function watchStoreUrls(page: Page) {
  const loaded = new Map<string, string>()
  page.on('request', request => {
    if (request.resourceType() !== 'script') return
    const url = new URL(request.url())
    if (url.pathname.startsWith('/src/store/')) loaded.set(url.pathname, url.href)
  })
  return (name: 'useDiceStore' | 'useMultiplayerStore' | 'useDragStore' | 'useAuthStore') => {
    const url = loaded.get(`/src/store/${name}.ts`)
    if (!url || new URL(url).origin !== new URL(page.url()).origin) throw new Error(`Table did not load ${name}`)
    return url
  }
}
