import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  adminChangePassword,
  adminLogoutAll,
  fetchAdminAuditLogs,
  type AdminAuthMe,
  type AuditLogItem,
} from '../../lib/adminApi';
import { formatDateTime } from '../../lib/format';

interface AdminSecurityProps {
  me: AdminAuthMe;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
  onSignedOut: () => void;
}

export function AdminSecurity({ me, onError, onSuccess, onSignedOut }: AdminSecurityProps) {
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [passBusy, setPassBusy] = useState(false);

  const [actionFilter, setActionFilter] = useState('');
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminAuditLogs({ action: actionFilter, limit: 80, offset: 0 });
      setLogs(res.items);
      setTotal(res.total);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载审计日志失败');
    } finally {
      setLoading(false);
    }
  }, [actionFilter, onError]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPass.length < 8) {
      onError('新密码长度至少需要 8 个字符');
      return;
    }
    if (newPass !== confirmPass) {
      onError('两次输入的新密码不一致');
      return;
    }
    setPassBusy(true);
    try {
      await adminChangePassword(curPass, newPass);
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      onSuccess('密码修改成功，旧设备会话已自动失效');
      await loadLogs();
    } catch (err) {
      onError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setPassBusy(false);
    }
  };

  const handleLogoutAll = async () => {
    setPassBusy(true);
    try {
      await adminLogoutAll();
      onSuccess('已使所有端会话失效，请重新登录');
      onSignedOut();
    } catch (err) {
      onError(err instanceof Error ? err.message : '全端下线失败');
    } finally {
      setPassBusy(false);
    }
  };

  return (
    <>
      <div className="adm-topbar">
        <div>
          <h1>安全设置与审计日志</h1>
          <p>Cloudflare Zero Trust 边缘身份校验状态、账号改密及管理操作审计</p>
        </div>
        <button type="button" className="adm-btn adm-btn--danger" onClick={handleLogoutAll} disabled={passBusy}>
          使全部端下线
        </button>
      </div>

      <div className="adm-grid-2">
        <div className="adm-card">
          <div className="adm-card__head">
            <h2>当前双重认证状态</h2>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13.5 }}>
            <div>
              <span style={{ color: 'var(--muted)' }}>第一层（CF Zero Trust）：</span>
              <span className={`adm-badge ${me.access.mode === 'cloudflare-access' ? 'adm-badge--ok' : 'adm-badge--warn'}`}>
                {me.access.mode === 'cloudflare-access' ? 'RS256 JWKS 已验签' : '本地开发模式'}
              </span>
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>Zero Trust 邮箱：</span>
              <strong className="adm-mono">{me.access.email || '-'}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>第二层（后台账号）：</span>
              <strong className="adm-mono">{me.username}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>当前会话有效期至：</span>
              <span>{me.expiresAt ? formatDateTime(new Date(me.expiresAt).toISOString()) : '-'}</span>
            </div>
          </div>
        </div>

        <form className="adm-card" onSubmit={handleChangePassword}>
          <div className="adm-card__head">
            <h2>修改管理员密码</h2>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="adm-form-group">
              <label htmlFor="sec-cur">当前密码</label>
              <input
                id="sec-cur"
                type="password"
                className="adm-input"
                value={curPass}
                onChange={(e) => setCurPass(e.target.value)}
                required
              />
            </div>
            <div className="adm-form-group">
              <label htmlFor="sec-new">新密码（8-128 字符）</label>
              <input
                id="sec-new"
                type="password"
                className="adm-input"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                required
              />
            </div>
            <div className="adm-form-group">
              <label htmlFor="sec-cfm">确认新密码</label>
              <input
                id="sec-cfm"
                type="password"
                className="adm-input"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="adm-btn adm-btn--gold" disabled={passBusy}>
              {passBusy ? '提交中…' : '保存新密码'}
            </button>
          </div>
        </form>
      </div>

      <div className="adm-card">
        <div className="adm-card__head">
          <h2>操作审计日志（共 {total} 条）</h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <select className="adm-select" value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
              <option value="">全部动作</option>
              <option value="login_success">登录成功</option>
              <option value="login_failed">登录失败</option>
              <option value="room_force_close">解散房间</option>
              <option value="room_force_end_match">强行结算</option>
              <option value="room_kick_seat">踢出玩家</option>
              <option value="room_notice">房间通知</option>
              <option value="settings_update">修改配置</option>
              <option value="change_password">修改密码</option>
            </select>
            <button type="button" className="adm-btn" onClick={loadLogs} disabled={loading}>
              刷新
            </button>
          </div>
        </div>

        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>后台账号</th>
                <th>Zero Trust 身份</th>
                <th>来源 IP</th>
                <th>动作</th>
                <th>目标</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ color: 'var(--muted)' }}>
                    暂无审计日志
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td>{formatDateTime(l.at)}</td>
                    <td className="adm-mono">{l.adminUser}</td>
                    <td className="adm-mono">{l.accessEmail || '-'}</td>
                    <td className="adm-mono">{l.ip}</td>
                    <td>
                      <span className="adm-badge adm-mono">{l.action}</span>
                    </td>
                    <td className="adm-mono">{l.target}</td>
                    <td className="adm-mono" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {Object.keys(l.detail).length > 0 ? JSON.stringify(l.detail) : '-'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
