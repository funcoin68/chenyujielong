import { Navigate, Route, Routes } from 'react-router-dom'
import Landing from './screens/landing/Landing'
import AuthCallback from './screens/AuthCallback'
import Lobby from './screens/Lobby'
import WaitingRoom from './screens/WaitingRoom'
import RoomSettingsScreen from './screens/RoomSettingsScreen'
import Gameplay from './screens/Gameplay'
import Results from './screens/Results'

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
      {/* CYJ-60/CYJ-61: Pinyin Pop 拼音消消乐 — flagless Game Plaza game,
          played in a Modal on the landing page; the route stays as a deep
          link so a direct visit (or refresh) opens the modal. */}
      <Route path="/games/pinyin-pop" element={<Landing />} />
      {/* CYJ-95: Word Factory 组词工厂 — flagless Game Plaza mockup in a
          Landing Modal; the route stays live as a deep link. */}
      <Route path="/games/word-factory" element={<Landing />} />
      {/* CYJ-104: Dictation Pro 听写小达人 — flagless Game Plaza mockup in a
          Landing Modal; the route stays live as a deep link. */}
      <Route path="/games/dictation-pro" element={<Landing />} />
      {/* CYJ-109: Reading Nook 阅读小书屋 — flagless Game Plaza mockup in a
          Landing Modal; the route stays live as a deep link. */}
      <Route path="/games/reading-nook" element={<Landing />} />
      {/* CYJ-77: /profile is not a route anymore — the profile is a modal on
          Landing; this catch-all serves the deep link by rendering Landing,
          which opens the modal and replaces the URL with /. */}
      <Route path="*" element={<Landing />} />
    </Routes>
  )
}

export default function App() {
  return <AppRoutes />
}
