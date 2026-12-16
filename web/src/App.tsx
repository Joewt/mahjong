import { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Toast } from './components/Overlays';
import Home from './pages/Home';
import RoomPage from './pages/RoomPage';
import { useGameStore } from './stores/gameStore';

const History = lazy(() => import('./pages/History'));
const Admin = lazy(() => import('./pages/Admin'));

function GlobalToast() {
  const toast = useGameStore((s) => s.toast);
  const clearToast = useGameStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => clearToast(), 2200);
    return () => window.clearTimeout(id);
  }, [toast, clearToast]);

  if (!toast) return null;
  return <Toast text={toast.text} tone={toast.tone} onClose={clearToast} />;
}

export default function App() {
  return (
    <>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/r/:code" element={<RoomPage />} />
        <Route
          path="/history"
          element={
            <Suspense
              fallback={
                <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>
                  正在加载战绩页面…
                </div>
              }
            >
              <History />
            </Suspense>
          }
        />
        <Route
          path="/admin/*"
          element={
            <Suspense
              fallback={
                <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>
                  正在加载管理后台…
                </div>
              }
            >
              <Admin />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <GlobalToast />
    </>
  );
}
