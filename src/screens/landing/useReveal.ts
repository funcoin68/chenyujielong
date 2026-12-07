import { useEffect } from 'react'

/**
 * Adds .is-in to all .rise elements when they enter the viewport.
 * jsdom (tests) has no IntersectionObserver — everything is revealed
 * immediately there.
 */
export function useReveal(dep: unknown = null) {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('.miaoyu .rise'))
    if (!('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add('is-in'))
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in')
            io.unobserve(entry.target)
          }
        }
      },
      { threshold: 0.12 },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [dep])
}
