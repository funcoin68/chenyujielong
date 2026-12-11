/// <reference types="node" />
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WordFactory from './WordFactory'
import { WORD_FACTORY_FIXTURE } from '../lib/wordFactory'
import { memoryStorage } from '../auth/memoryStorage'

const here = dirname(fileURLToPath(import.meta.url))

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLButtonElement).click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

async function renderGame(embedded = false, onExit?: () => void): Promise<HTMLElement> {
  const container = document.createElement('div')
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<WordFactory embedded={embedded} onExit={onExit} />} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await flush()
  return container
}

const slotsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.wf-slot')).map((s) => s.textContent)

const candidateButton = (container: HTMLElement, char: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.wf-candidate')).find(
    (b) => b.textContent?.trim() === char,
  )!

const controlButton = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === label,
  )!

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Word Factory mockup (CYJ-95)', () => {
  it('renders English meaning, character length, pre-filled first slot, and CJK-only candidate bank (AC #3)', async () => {
    const container = await renderGame()
    const root = container.querySelector('.wf')!
    expect(root).not.toBeNull()

    expect(root.querySelector('.wf-meaning')?.textContent).toContain(WORD_FACTORY_FIXTURE.meaning)
    expect(root.querySelector('.wf-length')?.textContent?.trim()).toBe('2 characters')

    const slots = slotsOf(container)
    expect(slots).toHaveLength(2)
    expect(slots[0]).toBe('学')
    expect(slots[1]).toBe('')

    const candidates = Array.from(container.querySelectorAll<HTMLButtonElement>('.wf-candidate'))
    const labels = candidates.map((b) => b.textContent?.trim())
    expect(labels).toEqual(['校', '生', '习', '师', '友', '天'])
    // No English-letter answer options and no countdown timer.
    for (const label of labels) expect(label).toMatch(/^[㐀-䶿一-鿿]$/)
    expect(root.textContent).not.toMatch(/\d+:\d{2}|seconds?\s*left|time\s*remaining/i)
  })

  it('appends candidates to the next empty slot, disables full bank, and Undo/Clear keep slot 1 (AC #4)', async () => {
    const container = await renderGame()
    const submit = controlButton(container, 'Submit')!
    expect(submit.disabled).toBe(true)

    await click(candidateButton(container, '生'))
    expect(slotsOf(container)).toEqual(['学', '生'])
    expect(submit.disabled).toBe(false)
    for (const btn of container.querySelectorAll<HTMLButtonElement>('.wf-candidate')) {
      expect(btn.disabled).toBe(true)
    }

    // Undo removes only the most recently picked candidate.
    await click(controlButton(container, 'Undo')!)
    expect(slotsOf(container)).toEqual(['学', ''])
    expect(submit.disabled).toBe(true)
    expect(candidateButton(container, '生').disabled).toBe(false)

    await click(candidateButton(container, '友'))
    await click(controlButton(container, 'Clear')!)
    expect(slotsOf(container)).toEqual(['学', ''])
    // Undo at the pre-filled first character never clears slot 1.
    await click(controlButton(container, 'Undo')!)
    expect(slotsOf(container)).toEqual(['学', ''])
  })

  it('wrong submission shows inline role=alert and stays editable; fixing it succeeds with role=status (AC #5)', async () => {
    const container = await renderGame()
    const submit = controlButton(container, 'Submit')!
    expect(submit.disabled).toBe(true)
    await click(submit)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()

    await click(candidateButton(container, '生'))
    expect(submit.disabled).toBe(false)
    await click(submit)

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toMatch(/incorrect|not quite|try again/i)
    expect(container.querySelector('[role="status"]')).toBeNull()
    // Round stays editable after an incorrect submission.
    expect(slotsOf(container)).toEqual(['学', '生'])
    expect(submit.disabled).toBe(false)
    expect(candidateButton(container, '生').disabled).toBe(true)

    await click(controlButton(container, 'Undo')!)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await click(candidateButton(container, '校'))
    await click(submit)

    const status = container.querySelector('[role="status"]')
    expect(status).not.toBeNull()
    expect(status!.textContent).toMatch(/correct|school/i)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('makes zero backend calls and zero storage writes during a full play-through (AC #6)', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network not allowed')))
    const storage = memoryStorage()
    const setItemSpy = vi.spyOn(storage, 'setItem')
    const sessionStorageSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', { ...memoryStorage(), setItem: sessionStorageSpy })

    const container = await renderGame()
    await click(candidateButton(container, '天'))
    await click(submitOrThrow(container, 'Submit'))
    await click(controlButton(container, 'Undo')!)
    await click(candidateButton(container, '校'))
    await click(submitOrThrow(container, 'Submit'))
    expect(container.querySelector('[role="status"]')).not.toBeNull()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(sessionStorageSpy).not.toHaveBeenCalled()
    expect(storage.length).toBe(0)
  })

  it('embedded Back to plaza calls onExit and uses a div shell instead of a second <main>', async () => {
    const onExit = vi.fn()
    const container = await renderGame(true, onExit)
    expect(container.querySelector('main')).toBeNull()
    await click(controlButton(container, 'Back to plaza')!)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('locks narrow-screen containment and wrapping geometry in WordFactory.css (AC #7)', () => {
    const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const wfCss = stripComments(readFileSync(resolve(here, 'WordFactory.css'), 'utf8'))
    const modalCss = stripComments(readFileSync(resolve(here, '../ui/Modal.css'), 'utf8'))
    const decl = (css: string, selector: string, prop: string) =>
      (css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '').match(
        new RegExp(`${prop}\\s*:\\s*([^;]+);`),
      )?.[1].trim()

    expect(decl(modalCss, '\\.modal-panel', 'overflow-y')).toBe('auto')
    expect(decl(modalCss, '\\.modal-panel', 'overflow-x')).toBe('clip')

    expect(decl(wfCss, '\\.wf', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf', 'width')).toBe('100%')
    expect(decl(wfCss, '\\.wf', 'min-width')).toBe('0')
    expect(decl(wfCss, '\\.wf-meaning', 'overflow-wrap')).toBe('anywhere')
    expect(decl(wfCss, '\\.wf-slots', 'flex-wrap')).toBe('wrap')
    expect(decl(wfCss, '\\.wf-slot', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf-slot', 'min-width')).toBe('0')
    expect(decl(wfCss, '\\.wf-bank', 'flex-wrap')).toBe('wrap')
    expect(decl(wfCss, '\\.wf-candidate', 'box-sizing')).toBe('border-box')
    expect(decl(wfCss, '\\.wf-candidate', 'min-width')).toBe('44px')
    expect(decl(wfCss, '\\.wf-controls', 'flex-wrap')).toBe('wrap')

    const scrim = '\\.modal-scrim:has\\(\\.wf\\)'
    expect(decl(wfCss, scrim, 'justify-content')).toBe('center')
    expect(decl(wfCss, scrim, 'padding')).toBe('var(--space-3)')
    expect(decl(wfCss, scrim, 'z-index')).toBe('60')

    const panel = '\\.modal-panel:has\\(\\.wf\\)'
    expect(decl(wfCss, panel, 'min-width')).toBe('0')
    expect(decl(wfCss, panel, 'max-height')).toBe('calc(100dvh - 2 * var(--space-3))')
    expect(decl(wfCss, `${panel} \\.modal-body`, 'min-width')).toBe('0')

    // Narrow-viewport padding budget (390px → 322px content width).
    const narrow = wfCss.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(narrow).not.toBe('')
    expect(decl(narrow, panel, 'padding')).toBe('var(--space-3)')
    expect(decl(narrow, `${panel} \\.wf`, 'padding')).toBe('0')
  })
})

function submitOrThrow(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = controlButton(container, label)
  if (!btn) throw new Error(`Missing button ${label}`)
  return btn
}
