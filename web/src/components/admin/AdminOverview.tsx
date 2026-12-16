import type { AdminOverviewResponse } from '../../lib/adminApi';
import { formatDateTime } from '../../lib/format';

interface AdminOverviewProps {
  data: AdminOverviewResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigateRooms: () => void;
  onNavigateSettings: () => void;
}

function phaseBadge(phase: string): { label: string; cls: string } {
  switch (phase) {
    case 'playing':
    case 'round_end':
      return { label: '对局中', cls: 'adm-badge adm-badge--ok' };
    case 'lobby':
      return { label: '大厅等待', cls: 'adm-badge adm-badge--gold' };
    case 'settled':
      return { label: '已结算', cls: 'adm-badge' };
    case 'closed':
      return { label: '已关闭', cls: 'adm-badge adm-badge--danger' };
    default:
      return { label: phase || '未知', cls: 'adm-badge' };
  }
}

export function AdminOverview({
  data,
  loading,
  onRefresh,
  onNavigateRooms,
  onNavigateSettings,
}: AdminOverviewProps) {
  if (!data) {
    return (
      <div className="adm-card">
        <p style={{ margin: 0, color: 'var(--muted)' }}>{loading ? '正在加载运营概览…' : '暂无概览数据'}</p>
      </div>
    );
  }

  const { stats, defaults } = data;
  const maxSeriesVal = Math.max(1, ...stats.series7d.flatMap((d) => [d.rooms, d.matches]));

  return (
    <>
      <div className="adm-topbar">
        <div>
          <h1>运营总览</h1>
          <p>实时聚合全站房间索引、对局数据与系统运维状态</p>
        </div>
        <div className="adm-topbar__actions">
          <span className={`adm-badge ${stats.settings.maintenanceMode ? 'adm-badge--danger' : 'adm-badge--ok'}`}>
            {stats.settings.maintenanceMode ? '维护模式（暂停开房）' : '服务正常运行中'}
          </span>
          <button type="button" className="adm-btn" onClick={onRefresh} disabled={loading}>
            {loading ? '刷新中…' : '刷新数据'}
          </button>
        </div>
      </div>

      <div className="adm-kpi-grid">
        <div className="adm-card">
          <div className="adm-kpi__label">当前活跃房间</div>
          <div className="adm-kpi__val">{stats.activeRooms}</div>
          <div className="adm-kpi__sub">
            大厅 {stats.lobbyRooms} · 对局中 {stats.playingRooms} · 已结算 {stats.settledRooms}
          </div>
        </div>

        <div className="adm-card">
          <div className="adm-kpi__label">当前在线玩家 / 机器人</div>
          <div className="adm-kpi__val">
            {stats.onlineHumans} / {stats.activeBots}
          </div>
          <div className="adm-kpi__sub">今日新建房间 {stats.todayRooms}（累计 {stats.totalRooms}）</div>
        </div>

        <div className="adm-card">
          <div className="adm-kpi__label">累计场次 / 小局</div>
          <div className="adm-kpi__val">
            {stats.totalMatches} / {stats.totalRounds}
          </div>
          <div className="adm-kpi__sub">已完赛场次 {stats.finishedMatches} 场</div>
        </div>

        <div className="adm-card">
          <div className="adm-kpi__label">当前出牌超时配置</div>
          <div className="adm-kpi__val">
            {Math.round((stats.settings.timing.turnTimeoutMs ?? defaults.turnTimeoutMs) / 1000)}s /{' '}
            {Math.round((stats.settings.timing.botTurnTimeoutMs ?? defaults.botTurnTimeoutMs) / 1000)}s
          </div>
          <div className="adm-kpi__sub">真人 / 机器人上限（可在设置页热更新）</div>
        </div>
      </div>

      <div className="adm-grid-2">
        <div className="adm-card">
          <div className="adm-card__head">
            <h2>近 7 日开房与对局趋势</h2>
            <span className="adm-badge">金：开房数 · 绿：对局数</span>
          </div>
          <svg viewBox="0 0 420 170" className="adm-chart" role="img" aria-label="近7日开房与对局趋势">
            {stats.series7d.map((pt, idx) => {
              const groupX = 24 + idx * 56;
              const roomH = Math.round((pt.rooms / maxSeriesVal) * 110);
              const matchH = Math.round((pt.matches / maxSeriesVal) * 110);
              return (
                <g key={pt.date}>
                  <rect
                    x={groupX}
                    y={130 - roomH}
                    width="14"
                    height={Math.max(2, roomH)}
                    rx="3"
                    fill="#e8c17a"
                  />
                  <rect
                    x={groupX + 18}
                    y={130 - matchH}
                    width="14"
                    height={Math.max(2, matchH)}
                    rx="3"
                    fill="#66cf9c"
                  />
                  <text x={groupX + 16} y="150" textAnchor="middle" fill="#aec8bc" fontSize="10">
                    {pt.date.slice(5)}
                  </text>
                  {(pt.rooms > 0 || pt.matches > 0) && (
                    <text x={groupX + 16} y="14" textAnchor="middle" fill="#f7f1e1" fontSize="10">
                      {pt.rooms}/{pt.matches}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="adm-card">
          <div className="adm-card__head">
            <h2>公告与运维摘要</h2>
            <button type="button" className="adm-btn adm-btn--sm" onClick={onNavigateSettings}>
              前往配置
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div>
              <span style={{ color: 'var(--muted)' }}>首页全站公告：</span>
              <span className={`adm-badge ${stats.settings.announcementEnabled ? 'adm-badge--gold' : ''}`}>
                {stats.settings.announcementEnabled ? '已启用' : '未启用'}
              </span>
            </div>
            <div>
              <span style={{ color: 'var(--muted)' }}>创建房间人机验证（Turnstile）：</span>
              <span
                className={`adm-badge ${stats.settings.turnstileEnabled !== false ? 'adm-badge--ok' : 'adm-badge--danger'}`}
              >
                {stats.settings.turnstileEnabled !== false ? '已开启' : '已关闭'}
              </span>
            </div>
            {stats.settings.announcement && (
              <div className="adm-alert adm-alert--info">{stats.settings.announcement}</div>
            )}
            <div>
              <span style={{ color: 'var(--muted)' }}>碰杠响应：</span>
              <strong>{Math.round((stats.settings.timing.responseTimeoutMs ?? defaults.responseTimeoutMs) / 1000)}s</strong>
              <span style={{ color: 'var(--muted)', marginLeft: 14 }}>掉线托管：</span>
              <strong>{Math.round((stats.settings.timing.takeoverAfterMs ?? defaults.takeoverAfterMs) / 1000)}s</strong>
              <span style={{ color: 'var(--muted)', marginLeft: 14 }}>空房清理：</span>
              <strong>{Math.round((stats.settings.timing.cleanupAfterMs ?? defaults.cleanupAfterMs) / 60000)}m</strong>
            </div>
            <div style={{ color: 'var(--faint)', fontSize: 12 }}>
              注：房间索引通过 RoomDurableObject 异步上报维护；历史已销毁房间保留在已关闭列表中可查。
            </div>
          </div>
        </div>
      </div>

      <div className="adm-grid-2">
        <div className="adm-card">
          <div className="adm-card__head">
            <h2>最近活跃房间</h2>
            <button type="button" className="adm-btn adm-btn--sm" onClick={onNavigateRooms}>
              查看全部
            </button>
          </div>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>房间码</th>
                  <th>状态</th>
                  <th>房主</th>
                  <th>人数</th>
                  <th>局数</th>
                </tr>
              </thead>
              <tbody>
                {stats.recentRooms.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: 'var(--muted)' }}>
                      当前暂无活跃房间
                    </td>
                  </tr>
                ) : (
                  stats.recentRooms.map((r) => {
                    const b = phaseBadge(r.phase);
                    return (
                      <tr key={r.code}>
                        <td className="adm-mono">{r.code}</td>
                        <td>
                          <span className={b.cls}>{b.label}</span>
                        </td>
                        <td>{r.hostName || '-'}</td>
                        <td>
                          {r.connectedCount}/{r.humanCount} 人 · {r.botCount} 机
                        </td>
                        <td>{r.roundNo || '-'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="adm-card">
          <div className="adm-card__head">
            <h2>最近操作审计</h2>
          </div>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>动作</th>
                  <th>目标</th>
                </tr>
              </thead>
              <tbody>
                {stats.recentAudits.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--muted)' }}>
                      暂无审计记录
                    </td>
                  </tr>
                ) : (
                  stats.recentAudits.map((a) => (
                    <tr key={a.id}>
                      <td>{formatDateTime(a.at)}</td>
                      <td>{a.adminUser}</td>
                      <td className="adm-mono">{a.action}</td>
                      <td className="adm-mono">{a.target}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
