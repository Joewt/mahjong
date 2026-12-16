import { useEffect, useState, type FormEvent } from 'react';
import {
  fetchAdminSettings,
  resetAdminSettings,
  saveAdminSettings,
  type RoomConfigDefaults,
  type RoomTimingOverrides,
  type SystemSettings,
} from '../../lib/adminApi';

interface AdminSettingsProps {
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

const TIMING_FIELDS: Array<{
  key: keyof RoomTimingOverrides;
  label: string;
  unit: 's' | 'ms';
  hint: string;
}> = [
  { key: 'turnTimeoutMs', label: '真人出牌超时（秒）', unit: 's', hint: '建议 30 ~ 120 秒，默认 60s' },
  { key: 'botTurnTimeoutMs', label: '机器人决策上限（秒）', unit: 's', hint: '强制机器人在此时间内出牌，默认 10s' },
  { key: 'responseTimeoutMs', label: '碰 / 杠响应超时（秒）', unit: 's', hint: '默认 15s' },
  { key: 'takeoverAfterMs', label: '掉线托管等待（秒）', unit: 's', hint: '玩家掉线多久后机器人接管，默认 120s' },
  { key: 'cleanupAfterMs', label: '空房自动销毁（秒）', unit: 's', hint: '无真人在线多久销毁房间，默认 1800s (30m)' },
  { key: 'botDelayMinMs', label: '机器人最小思考（毫秒）', unit: 'ms', hint: '默认 600ms' },
  { key: 'botDelayMaxMs', label: '机器人最大思考（毫秒）', unit: 'ms', hint: '默认 1500ms' },
  { key: 'dealDelayMs', label: '开局发牌缓冲（毫秒）', unit: 'ms', hint: '默认 1200ms' },
  { key: 'resultDelayMs', label: '单局结算停顿（毫秒）', unit: 'ms', hint: '默认 1500ms' },
  { key: 'phraseCooldownMs', label: '快捷短语冷却（毫秒）', unit: 'ms', hint: '默认 2000ms' },
];

export function AdminSettings({ onError, onSuccess }: AdminSettingsProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [defaults, setDefaults] = useState<RoomConfigDefaults | null>(null);
  const [settings, setSettings] = useState<SystemSettings>({
    announcement: '',
    announcementEnabled: false,
    turnstileEnabled: true,
    maintenanceMode: false,
    maintenanceMessage: '',
    timing: {},
  });
  const [draftTiming, setDraftTiming] = useState<Record<string, string>>({});

  const syncForm = (next: SystemSettings, defs: RoomConfigDefaults) => {
    setSettings(next);
    setDefaults(defs);
    const map: Record<string, string> = {};
    for (const f of TIMING_FIELDS) {
      const val = next.timing[f.key] ?? defs[f.key];
      map[f.key] = String(f.unit === 's' ? Math.round(val / 1000) : val);
    }
    setDraftTiming(map);
  };

  useEffect(() => {
    setLoading(true);
    fetchAdminSettings()
      .then((res) => syncForm(res.settings, res.defaults))
      .catch((err) => onError(err instanceof Error ? err.message : '加载配置失败'))
      .finally(() => setLoading(false));
  }, [onError]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!defaults) return;
    const timing: RoomTimingOverrides = {};
    for (const f of TIMING_FIELDS) {
      const num = Number(draftTiming[f.key]);
      if (!Number.isFinite(num) || num < 0) {
        onError(`${f.label} 必须是有效非负数字`);
        return;
      }
      const ms = f.unit === 's' ? Math.round(num * 1000) : Math.round(num);
      if (ms !== defaults[f.key]) {
        timing[f.key] = ms;
      }
    }

    setSaving(true);
    try {
      const res = await saveAdminSettings({
        announcement: settings.announcement,
        announcementEnabled: settings.announcementEnabled,
        turnstileEnabled: settings.turnstileEnabled,
        maintenanceMode: settings.maintenanceMode,
        maintenanceMessage: settings.maintenanceMessage,
        timing,
      });
      syncForm(res.settings, res.defaults);
      onSuccess('系统参数、人机验证与公告已保存并即时生效（计时参数对新创建的房间生效）');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const res = await resetAdminSettings();
      syncForm(res.settings, res.defaults);
      onSuccess('已恢复系统默认参数（人机验证重新开启，公告/维护开关关闭）');
    } catch (err) {
      onError(err instanceof Error ? err.message : '重置失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="adm-card">
        <p style={{ margin: 0, color: 'var(--muted)' }}>正在加载参数配置…</p>
      </div>
    );
  }

  return (
    <>
      <div className="adm-topbar">
        <div>
          <h1>参数与运维开关</h1>
          <p>免重新部署即可热更新人机验证、首页公告、维护开关及新开房间的计时规则</p>
        </div>
        <button type="button" className="adm-btn" onClick={handleReset} disabled={saving}>
          恢复全部默认
        </button>
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="adm-card">
          <div className="adm-card__head">
            <h2>全站公告、人机验证与维护开关</h2>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label className="adm-toggle">
              <input
                type="checkbox"
                checked={settings.announcementEnabled}
                onChange={(e) => setSettings((s) => ({ ...s, announcementEnabled: e.target.checked }))}
              />
              <span>在游戏首页顶部展示全站公告横幅</span>
            </label>

            <div className="adm-form-group">
              <label htmlFor="adm-ann">公告内容（最多 300 字）</label>
              <textarea
                id="adm-ann"
                className="adm-textarea"
                value={settings.announcement}
                onChange={(e) => setSettings((s) => ({ ...s, announcement: e.target.value }))}
                maxLength={300}
                placeholder="例如：欢迎使用小艳麻将！当前真人出牌 60 秒、机器人 10 秒内自动出牌。"
              />
            </div>

            <label className="adm-toggle">
              <input
                type="checkbox"
                checked={settings.maintenanceMode}
                onChange={(e) => setSettings((s) => ({ ...s, maintenanceMode: e.target.checked }))}
              />
              <span>开启维护模式（禁止创建新房间，已开局的房间不受影响可继续打完）</span>
            </label>

            <div className="adm-form-group">
              <label htmlFor="adm-maint">维护提示语</label>
              <input
                id="adm-maint"
                className="adm-input"
                value={settings.maintenanceMessage}
                onChange={(e) => setSettings((s) => ({ ...s, maintenanceMessage: e.target.value }))}
                maxLength={200}
              />
            </div>

            <div className="adm-form-group">
              <label className="adm-toggle">
                <input
                  type="checkbox"
                  checked={settings.turnstileEnabled}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, turnstileEnabled: e.target.checked }))
                  }
                  data-testid="admin-turnstile-toggle"
                />
                <span>创建房间时开启 Cloudflare 人机验证（Turnstile）</span>
              </label>
              <span style={{ fontSize: 12, color: 'var(--faint)', lineHeight: 1.65 }}>
                默认开启。关闭后首页不再弹出人机验证，服务端同时跳过 Turnstile
                校验，创建房间直接放行；请仅在验证服务异常时临时关闭。保存后立即生效，已打开的首页刷新后更新。
              </span>
            </div>
          </div>
        </div>

        <div className="adm-card">
          <div className="adm-card__head">
            <h2>对局计时热更新配置（新开房间立即生效）</h2>
          </div>

          <div className="adm-form-grid">
            {TIMING_FIELDS.map((f) => (
              <div key={f.key} className="adm-form-group">
                <label htmlFor={`timing-${f.key}`}>{f.label}</label>
                <input
                  id={`timing-${f.key}`}
                  type="number"
                  min={0}
                  className="adm-input adm-mono"
                  value={draftTiming[f.key] ?? ''}
                  onChange={(e) =>
                    setDraftTiming((prev) => ({ ...prev, [f.key]: e.target.value }))
                  }
                />
                <span style={{ fontSize: 11.5, color: 'var(--faint)' }}>{f.hint}</span>
              </div>
            ))}
          </div>

          <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button type="submit" className="adm-btn adm-btn--gold" disabled={saving}>
              {saving ? '保存中…' : '保存并应用设置'}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
