import { useCallback, useEffect, useRef, useState } from 'react'
import { PROGRESS_CHANGED_EVENT, fetchLearnerProgress } from './questClient'

export type LearnerProgressState =
  | { status: 'loading' }
  | { status: 'ready'; totalXp: number }
  | { status: 'error'; message: string }

export interface LearnerProgressController {
  state: LearnerProgressState
  refresh: () => Promise<void>
}

/**
 * CYJ-89: shared signed-in XP lookup + live refresh (CYJ-84's
 * PROGRESS_CHANGED_EVENT / focus / visibilitychange listeners). Lifted out
 * of ForParents so Landing's hero button and #progress panel share one
 * fetch; disabled entirely for signed-out visitors.
 */
export function useLearnerProgress(
  enabled: boolean,
  userId: string | null = null,
): LearnerProgressController {
  const [state, setState] = useState<LearnerProgressState>({ status: 'loading' })
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    // Keep the last good value visible during background refreshes; show
    // the loading placeholder only when we have no XP value yet.
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    const res = await fetchLearnerProgress()
    if (seq !== requestSeq.current) return
    if (res.kind === 'ok') {
      setState({ status: 'ready', totalXp: res.totalXp })
    } else if (res.kind === 'unauthorized') {
      setState({ status: 'error', message: 'Your session expired. Sign in again to see your XP.' })
    } else {
      setState({ status: 'error', message: res.message })
    }
  }, [])

  // Switching learners resets to loading immediately rather than briefly
  // showing the previous learner's XP.
  const [loadedUserId, setLoadedUserId] = useState(userId)
  if (userId !== loadedUserId) {
    setLoadedUserId(userId)
    requestSeq.current += 1
    setState({ status: 'loading' })
  }

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener(PROGRESS_CHANGED_EVENT, refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      requestSeq.current += 1
      window.removeEventListener(PROGRESS_CHANGED_EVENT, refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, refresh, userId])

  return { state, refresh }
}
