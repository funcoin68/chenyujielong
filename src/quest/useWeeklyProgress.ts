import { useCallback, useEffect, useRef, useState } from 'react'
import { PROGRESS_CHANGED_EVENT, fetchWeeklyProgress } from './questClient'
import type { WeeklyQuestDay } from './questClient'

export type WeeklyProgressState =
  | { status: 'loading' }
  | { status: 'ready'; days: WeeklyQuestDay[]; todayIndex: number }
  | { status: 'error'; message: string }

export interface WeeklyProgressController {
  state: WeeklyProgressState
  refresh: () => Promise<void>
}

/**
 * CYJ-122: signed-in weekly quest card lookup + live refresh. Mirrors
 * useLearnerProgress (CYJ-89): refreshes on mount, PROGRESS_CHANGED_EVENT
 * (dispatched after every saved round), window focus, and visibilitychange.
 * Disabled entirely for signed-out visitors — guests keep the mock card and
 * never issue a real-data fetch (AC #5).
 */
export function useWeeklyProgress(
  enabled: boolean,
  userId: string | null = null,
): WeeklyProgressController {
  const [state, setState] = useState<WeeklyProgressState>({ status: 'loading' })
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    const res = await fetchWeeklyProgress()
    if (seq !== requestSeq.current) return
    if (res.kind === 'ok') {
      setState({ status: 'ready', days: res.days, todayIndex: res.todayIndex })
    } else if (res.kind === 'unauthorized') {
      setState({ status: 'error', message: 'Your session expired. Sign in again to see your week.' })
    } else {
      setState({ status: 'error', message: res.message })
    }
  }, [])

  // Switching learners resets to loading immediately rather than briefly
  // showing the previous learner's week.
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
