// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { renderToString } from 'react-dom/server'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { Modal } from './Modal'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('Modal (spec §5: Esc + backdrop close, labelled dialog)', () => {
  it('renders nothing when closed', () => {
    expect(
      renderToString(
        <Modal open={false} onClose={() => {}} title="How to play">
          <p>body</p>
        </Modal>,
      ),
    ).toBe('')
  })

  it('exposes dialog semantics and an accessible name when open', () => {
    const html = renderToString(
      <Modal open={true} onClose={() => {}} title="How to play">
        <p>body</p>
      </Modal>,
    )
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toMatch(/aria-labelledby="[^"]+"/)
    expect(html).toContain('How to play')
    expect(html).toContain('body')
  })

  it('has a real <button> close control with an accessible label', () => {
    const html = renderToString(
      <Modal open={true} onClose={() => {}} title="Create Room">
        <p>body</p>
      </Modal>,
    )
    expect(html).toMatch(/<button[^>]*aria-label="Close"/)
  })

  it('omits the close control when dismissable={false}', () => {
    const html = renderToString(
      <Modal open={true} onClose={() => {}} title="Pinyin Pop" dismissable={false}>
        <p>body</p>
      </Modal>,
    )
    expect(html).not.toContain('modal-close')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('body')
  })
})

// CYJ-132: per human direction, the modal never touches body overflow — the
// main page behind it stays scrollable while a quest modal is open.
describe('Modal does not lock body scroll (CYJ-132)', () => {
  const roots: Root[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount())
    }
    document.body.innerHTML = ''
    document.body.style.overflow = ''
  })

  async function renderModal(open: boolean): Promise<Root> {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <Modal open={open} onClose={() => {}} title="Quest">
          <p>body</p>
        </Modal>,
      )
    })
    return root
  }

  it('keeps body scroll untouched while open (no CYJ-131 lock)', async () => {
    await renderModal(true)
    expect(document.body.style.overflow).toBe('')
  })

  it('leaves body scroll untouched after an open→close cycle', async () => {
    const root = await renderModal(true)
    expect(document.body.style.overflow).toBe('')

    await act(async () => {
      root.render(
        <Modal open={false} onClose={() => {}} title="Quest">
          <p>body</p>
        </Modal>,
      )
    })
    expect(document.body.style.overflow).toBe('')
  })

  it('leaves body scroll untouched when the modal unmounts mid-open', async () => {
    const root = await renderModal(true)
    expect(document.body.style.overflow).toBe('')

    await act(async () => root.unmount())
    expect(document.body.style.overflow).toBe('')
  })

  it('leaves body scroll untouched when never opened', async () => {
    await renderModal(false)
    expect(document.body.style.overflow).toBe('')
  })
})
