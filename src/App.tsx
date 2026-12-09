import { Navigate, Route, Routes } from 'react-router-dom'
import Landing from './screens/landing/Landing'
import AuthCallback from './screens/AuthCallback'
import Lobby from './screens/Lobby'
import WaitingRoom from './screens/WaitingRoom'
import RoomSettingsScreen from './screens/RoomSettingsScreen'
import Gameplay from './screens/Gameplay'
import Results from './screens/Results'
import Profile from './screens/Profile'
import PinyinPop from './screens/PinyinPop'

/** Spec §3 routing map. Exported so tests can mount it under MemoryRouter. */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/auth/callback" element={<AuthCallback />} />
      {/* CYJ-55: the Lobby lives at /idioms; /lobby is a client-side redirect
          for stale links/bookmarks (AC #3). */}
      <Route path="/idioms" element={<Lobby />} />
      <Route path="/lobby" element={<Navigate to="/idioms" replace />} />
      <Route path="/room/:roomId" element={<WaitingRoom />} />
      <Route path="/room/:roomId/settings" element={<RoomSettingsScreen />} />
      <Route path="/room/:roomId/play" element={<Gameplay />} />
      <Route path="/room/:roomId/results" element={<Results />} />
      <Route path="/profile" element={<Profile />} />
      {/* CYJ-60: Pinyin Pop 拼音消消乐 — flagless Game Plaza game. */}
      <Route path="/games/pinyin-pop" element={<PinyinPop />} />
      <Route path="*" element={<Landing />} />
    </Routes>
  )
}

export default function App() {
  return <AppRoutes />
}
