import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchWeeklyProgress } from './questClient'
import type { WeeklyQuestDay } from './questClient'

export type LastWeekReportState =
  | { status: 'loading' }
  | { status: 'ready'; days: WeeklyQuestDay[]; todayIndex: number }
  | { status: 'error'; message: string }

export interface LastWeekReportController {
  state: LastWeekReportState
  refresh: () => Promise<void>
}

/**
 * CYJ-126: the signed-in "Last week" report lookup. Mirrors useWeeklyProgress
 * (CYJ-122) but deliberately WITHOUT the PROGRESS_CHANGED_EVENT / focus /
 * visibility subscriptions: a past Mon–Sun window is immutable, so live
 * refresh would be wasted work. Enabled-gated like its sibling — guests keep
 * the mock card and never issue a real-data fetch (AC #5).
 */
export function useLastWeekReport(enabled: boolean): LastWeekReportController {
  const [state, setState] = useState<LastWeekReportState>({ status: 'loading' })
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    const res = await fetchWeeklyProgress(1)
    if (seq !== requestSeq.current) return
    if (res.kind === 'ok') {
      setState({ status: 'ready', days: res.days, todayIndex: res.todayIndex })
    } else if (res.kind === 'unauthorized') {
      setState({ status: 'error', message: 'Your session expired. Sign in again to see last week.' })
    } else {
      setState({ status: 'error', message: res.message })
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    return () => {
      requestSeq.current += 1
    }
  }, [enabled, refresh])

  return { state, refresh }
}
