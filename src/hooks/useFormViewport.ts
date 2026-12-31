import { useLayoutEffect, useRef, useState } from 'react'

// Move only the form's scroll area. Scrolling the whole page while Safari is
// panning to the keyboard can move a fixed dialog under the address bar.
function revealField(scroller: HTMLElement) {
  const field = document.activeElement
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !scroller.contains(field)) return
  const view = scroller.getBoundingClientRect()
  const input = field.getBoundingClientRect()
  const label = field.closest('label')?.getBoundingClientRect() ?? input
  const action = field.form?.querySelector('button[type="submit"]')?.getBoundingClientRect()
  const gap = 8
  const top = view.top + gap
  const bottom = view.bottom - gap
  const end = action && action.bottom - input.top <= bottom - top ? action.bottom : input.bottom
  const start = end - label.top <= bottom - top ? label.top : input.top
  if (start < top) scroller.scrollTop += start - top
  else if (end > bottom) scroller.scrollTop += end - bottom
}

export function useFormViewport<T extends HTMLElement>(active: boolean) {
  const scrollRef = useRef<T>(null)
  const [view, setView] = useState<{ height: number; bottom: number } | null>(null)
  useLayoutEffect(() => {
    if (!active) return
    const viewport = window.visualViewport
    function measure() {
      // Fixed elements use the layout viewport. On iOS, innerHeight can
      // already exclude the amount the browser has panned the visual viewport.
      const layoutHeight = document.documentElement.clientHeight || window.innerHeight
      const height = viewport?.height ?? window.innerHeight
      const bottom = Math.max(0, layoutHeight - height - (viewport?.offsetTop ?? 0))
      setView(prev => prev?.height === height && prev.bottom === bottom ? prev : { height, bottom })
    }
    measure()
    viewport?.addEventListener('resize', measure)
    viewport?.addEventListener('scroll', measure)
    window.addEventListener('resize', measure)
    return () => {
      viewport?.removeEventListener('resize', measure)
      viewport?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [active])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!active || !scroller || !view) return
    const reveal = () => revealField(scroller)
    reveal()
    scroller.addEventListener('focusin', reveal)
    return () => scroller.removeEventListener('focusin', reveal)
  }, [active, view])

  return { view, scrollRef }
}
