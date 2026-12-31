import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import './Modal.css'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  /** When false (CYJ-71 Pinyin Pop), Esc, backdrop click, and the close
   *  button are all disabled — the consumer must provide an in-content exit.
   *  Defaults to true (every other modal keeps all three paths). */
  dismissable?: boolean
}

/**
 * Modal / bottom sheet (spec §5: same component, two presentations by
 * breakpoint — see Modal.css). Esc + backdrop close, focus moves in on open
 * and returns on close. Rendered inline (no portal) so it stays SSR-safe.
 */
export function Modal({ open, onClose, title, children, dismissable = true }: ModalProps) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<Element | null>(null)

  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement
    panelRef.current?.focus()
    const onKeyDown = (e: KeyboardEvent) => {
      if (dismissable && e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (restoreRef.current instanceof HTMLElement) restoreRef.current.focus()
    }
  }, [open, onClose, dismissable])

  // CYJ-131: lock background document scroll while open (same capture/restore
  // pattern as CharQuest's expanded-card lock). The cleanup releases on close
  // and on unmount; nested modals restore each other's value, so an inner
  // confirm dialog never releases the outer lock early.
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="modal-scrim"
      onClick={(e) => {
        if (dismissable && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={panelRef}
      >
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">
            {title}
          </h2>
          {dismissable && (
            <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path
                  d="M6 6l12 12M18 6L6 18"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}
