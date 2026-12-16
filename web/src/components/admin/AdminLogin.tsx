import { useState, type FormEvent } from 'react';
import { AdminApiError, adminLogin, type AdminAccessInfo } from '../../lib/adminApi';

interface AdminLoginProps {
  access: AdminAccessInfo;
  configured: boolean;
  onSuccess: () => void;
}

export function AdminLogin({ access, configured, onSuccess }: AdminLoginProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入管理员账号与密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await adminLogin(username.trim(), password);
      onSuccess();
    } catch (err) {
      if (err instanceof AdminApiError) {
        setError(err.message);
      } else {
        setError('登录失败，请稍后重试');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="adm-login-page">
      <form className="adm-login-card" onSubmit={handleSubmit}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="adm-badge adm-badge--gold">🀄 小艳麻将后台管理</span>
          <span className={`adm-badge ${access.mode === 'cloudflare-access' ? 'adm-badge--ok' : 'adm-badge--warn'}`}>
            {access.mode === 'cloudflare-access'
              ? `Zero Trust: ${access.email || '已认证'}`
              : '本地开发绕过模式'}
          </span>
        </div>

        <div>
          <h1>管理员双重认证登录</h1>
          <p>已完成 Cloudflare Zero Trust 边缘身份校验，请输入管理员账号密码进入控制台。</p>
        </div>

        {!configured && (
          <div className="adm-alert adm-alert--error" role="alert">
            服务端尚未完成 ADMIN_PASSWORD_HASH / ADMIN_SESSION_SECRET 配置，请联系运维写入 Worker Secret。
          </div>
        )}

        {error && (
          <div className="adm-alert adm-alert--error" role="alert">
            {error}
          </div>
        )}

        <div className="adm-form-group">
          <label htmlFor="adm-user">管理员账号</label>
          <input
            id="adm-user"
            className="adm-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
        </div>

        <div className="adm-form-group">
          <label htmlFor="adm-pass">管理员密码</label>
          <input
            id="adm-pass"
            type="password"
            className="adm-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="请输入密码"
            required
          />
        </div>

        <button type="submit" className="adm-btn adm-btn--gold" disabled={busy || !configured} style={{ padding: '10px 14px' }}>
          {busy ? '正在验证…' : '登录后台'}
        </button>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--faint)' }}>
          <a href="/" style={{ color: 'var(--muted)' }}>
            ← 返回游戏大厅
          </a>
          <span>连续失败 5 次将触发 10 分钟锁定</span>
        </div>
      </form>
    </div>
  );
}
