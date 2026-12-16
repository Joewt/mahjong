import { useCallback, useEffect, useState } from 'react';
import { AdminLogin } from '../components/admin/AdminLogin';
import { AdminMatches } from '../components/admin/AdminMatches';
import { AdminOverview } from '../components/admin/AdminOverview';
import { AdminRooms } from '../components/admin/AdminRooms';
import { AdminSecurity } from '../components/admin/AdminSecurity';
import { AdminSettings } from '../components/admin/AdminSettings';
import {
  AdminApiError,
  adminLogout,
  fetchAdminMe,
  fetchAdminOverview,
  type AdminAuthMe,
  type AdminOverviewResponse,
} from '../lib/adminApi';
import '../styles/admin.css';

type AdminTab = 'overview' | 'rooms' | 'matches' | 'settings' | 'security';

const TABS: Array<{ id: AdminTab; label: string; icon: string }> = [
  { id: 'overview', label: '运营总览', icon: '📊' },
  { id: 'rooms', label: '实时房间', icon: '🀄' },
  { id: 'matches', label: '战绩查询', icon: '📜' },
  { id: 'settings', label: '参数与公告', icon: '⚙️' },
  { id: 'security', label: '安全与审计', icon: '🔐' },
];

export default function Admin() {
  const [me, setMe] = useState<AdminAuthMe | null>(null);
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState('');

  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const showError = useCallback((text: string) => {
    setFeedback({ type: 'error', text });
  }, []);

  const showSuccess = useCallback((text: string) => {
    setFeedback({ type: 'ok', text });
  }, []);

  const refreshMe = useCallback(async () => {
    setBootLoading(true);
    setBootError('');
    try {
      const res = await fetchAdminMe();
      setMe(res);
    } catch (err) {
      if (err instanceof AdminApiError) {
        setBootError(err.message);
      } else {
        setBootError('无法连接后台认证服务');
      }
    } finally {
      setBootLoading(false);
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const res = await fetchAdminOverview();
      setOverview(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) {
        await refreshMe();
      } else {
        showError(err instanceof Error ? err.message : '加载总览失败');
      }
    } finally {
      setOverviewLoading(false);
    }
  }, [refreshMe, showError]);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    if (me?.authenticated && tab === 'overview') {
      loadOverview();
    }
  }, [me?.authenticated, tab, loadOverview]);

  const handleLogout = async () => {
    try {
      await adminLogout();
    } catch {
      // ignore
    }
    setOverview(null);
    await refreshMe();
  };

  const gameHomeHref =
    typeof window !== 'undefined' && window.location.hostname === 'mahjong-admin.joe.top'
      ? 'https://mahjong.joe.top/'
      : '/';

  if (bootLoading) {
    return (
      <div className="adm-login-page">
        <div className="adm-login-card" style={{ textAlign: 'center' }}>
          <h1>正在校验 Zero Trust 会话…</h1>
          <p>请稍候</p>
        </div>
      </div>
    );
  }

  if (bootError || !me) {
    return (
      <div className="adm-login-page">
        <div className="adm-login-card">
          <h1>无法进入后台管理</h1>
          <div className="adm-alert adm-alert--error" role="alert">
            {bootError || '未通过 Cloudflare Zero Trust 验证'}
          </div>
          <button type="button" className="adm-btn adm-btn--gold" onClick={refreshMe}>
            重试校验
          </button>
          <a href={gameHomeHref} style={{ fontSize: 13, color: 'var(--muted)' }}>
            ← 返回游戏首页
          </a>
        </div>
      </div>
    );
  }

  if (!me.authenticated) {
    return <AdminLogin access={me.access} configured={me.configured} onSuccess={refreshMe} />;
  }

  return (
    <div className="adm-shell">
      <aside className="adm-sidebar">
        <div className="adm-brand">
          <div className="adm-brand__mark">🀄</div>
          <div>
            <div className="adm-brand__title">小艳麻将管理台</div>
            <div className="adm-brand__sub">Zero Trust + 账号双重护航</div>
          </div>
        </div>

        <nav className="adm-nav" aria-label="后台导航">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`adm-nav__btn ${tab === t.id ? 'adm-nav__btn--active' : ''}`}
              onClick={() => {
                setFeedback(null);
                setTab(t.id);
              }}
            >
              <span aria-hidden="true">{t.icon}</span>
              <span>{t.label}</span>
            </button>
          ))}
        </nav>

        <div className="adm-sidebar__foot">
          <div className="adm-user-pill">
            <strong>{me.username}</strong>
            <span>{me.access.email || me.access.mode}</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <a href={gameHomeHref} className="adm-btn" style={{ flex: 1, textDecoration: 'none' }}>
              回游戏
            </a>
            <button type="button" className="adm-btn adm-btn--danger" onClick={handleLogout}>
              退出
            </button>
          </div>
        </div>
      </aside>

      <main className="adm-main">
        {feedback && (
          <div
            className={`adm-alert ${feedback.type === 'error' ? 'adm-alert--error' : 'adm-alert--ok'}`}
            role="status"
          >
            {feedback.text}
          </div>
        )}

        {tab === 'overview' && (
          <AdminOverview
            data={overview}
            loading={overviewLoading}
            onRefresh={loadOverview}
            onNavigateRooms={() => setTab('rooms')}
            onNavigateSettings={() => setTab('settings')}
          />
        )}
        {tab === 'rooms' && <AdminRooms onError={showError} onSuccess={showSuccess} />}
        {tab === 'matches' && <AdminMatches onError={showError} />}
        {tab === 'settings' && <AdminSettings onError={showError} onSuccess={showSuccess} />}
        {tab === 'security' && (
          <AdminSecurity me={me} onError={showError} onSuccess={showSuccess} onSignedOut={refreshMe} />
        )}
      </main>
    </div>
  );
}
