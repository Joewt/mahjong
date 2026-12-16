import { useCallback, useEffect, useState } from 'react';
import {
  adminCloseRoom,
  adminEndRoomMatch,
  adminKickRoomSeat,
  adminSendRoomNotice,
  fetchAdminRoomDetail,
  fetchAdminRooms,
  type AdminRoomInspect,
  type RoomIndexItem,
} from '../../lib/adminApi';
import { formatDateTime } from '../../lib/format';

interface AdminRoomsProps {
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

const SEAT_WINDS = ['东', '南', '西', '北'];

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

export function AdminRooms({ onError, onSuccess }: AdminRoomsProps) {
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [items, setItems] = useState<RoomIndexItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [detail, setDetail] = useState<AdminRoomInspect | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [noticeText, setNoticeText] = useState('');
  const [closeReason, setCloseReason] = useState('房间已被管理员解散');
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { type: 'close'; code: string }
    | { type: 'end_match'; code: string }
    | { type: 'kick'; code: string; seat: number; name: string }
  >(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminRooms({ status, q: debouncedQ, limit: 60, offset: 0 });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载房间列表失败');
    } finally {
      setLoading(false);
    }
  }, [status, debouncedQ, onError]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      loadList();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, loadList]);

  useEffect(() => {
    if (!confirmAction && !detail) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmAction) setConfirmAction(null);
      else if (detail) setDetail(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmAction, detail]);

  const openDetail = async (code: string) => {
    setDetailLoading(true);
    try {
      const res = await fetchAdminRoomDetail(code);
      setDetail(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : '获取房间实时详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSendNotice = async () => {
    if (!detail?.code || !noticeText.trim()) return;
    setActionBusy(true);
    try {
      const res = await adminSendRoomNotice(detail.code, noticeText.trim());
      onSuccess(`已向房间 ${detail.code} 的 ${res.recipients} 位在线玩家推送系统通知`);
      setNoticeText('');
    } catch (err) {
      onError(err instanceof Error ? err.message : '发送通知失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirm = async () => {
    if (!confirmAction) return;
    setActionBusy(true);
    try {
      if (confirmAction.type === 'close') {
        await adminCloseRoom(confirmAction.code, closeReason.trim() || '房间已被管理员解散');
        onSuccess(`已解散房间 ${confirmAction.code}`);
      } else if (confirmAction.type === 'end_match') {
        await adminEndRoomMatch(confirmAction.code);
        onSuccess(`已强制结算房间 ${confirmAction.code}`);
      } else if (confirmAction.type === 'kick') {
        await adminKickRoomSeat(confirmAction.code, confirmAction.seat, '已被管理员移出房间');
        onSuccess(`已将 ${confirmAction.name} 移出房间 ${confirmAction.code}`);
      }
      setConfirmAction(null);
      await loadList();
      if (detail?.code) await openDetail(detail.code);
    } catch (err) {
      onError(err instanceof Error ? err.message : '执行操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <>
      <div className="adm-topbar">
        <div>
          <h1>实时房间管控</h1>
          <p>支持查看房间实时席位、强制解散、强行结算、移出玩家及向房间内推送系统通知</p>
        </div>
        <div className="adm-topbar__actions">
          <label className="adm-toggle" style={{ fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>每 10s 自动刷新</span>
          </label>
          <button type="button" className="adm-btn" onClick={loadList} disabled={loading}>
            {loading ? '刷新中…' : `刷新（共 ${total} 条）`}
          </button>
        </div>
      </div>

      <div className="adm-card">
        <div className="adm-toolbar">
          <select className="adm-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">仅活跃房间</option>
            <option value="lobby">大厅等待</option>
            <option value="playing">对局中</option>
            <option value="settled">已结算</option>
            <option value="closed">已关闭</option>
            <option value="all">全部状态</option>
          </select>

          <input
            className="adm-input"
            placeholder="搜索 6 位房间码或房主昵称…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ minWidth: 230 }}
          />
        </div>

        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th>房间码</th>
                <th>状态</th>
                <th>房主</th>
                <th>在线 / 真人 / 机器人</th>
                <th>当前局</th>
                <th>最近活动</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ color: 'var(--muted)' }}>
                    没有符合条件的房间
                  </td>
                </tr>
              ) : (
                items.map((r) => {
                  const b = phaseBadge(r.phase);
                  return (
                    <tr key={r.code}>
                      <td className="adm-mono" style={{ fontWeight: 700, color: 'var(--gold-strong)' }}>
                        {r.code}
                      </td>
                      <td>
                        <span className={b.cls}>{b.label}</span>
                      </td>
                      <td>{r.hostName || '-'}</td>
                      <td>
                        {r.connectedCount}/{r.humanCount} 人 · {r.botCount} 机
                      </td>
                      <td>{r.roundNo || '-'}</td>
                      <td>{formatDateTime(r.updatedAt)}</td>
                      <td>
                        <button type="button" className="adm-btn adm-btn--sm" onClick={() => openDetail(r.code)}>
                          详情与管理
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="adm-modal-backdrop" role="dialog" aria-modal="true" aria-label={`房间 ${detail.code} 详情`}>
          <div className="adm-modal">
            <div className="adm-modal__head">
              <h3>
                房间 <span className="adm-mono">{detail.code}</span> 实时状态
              </h3>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="adm-btn adm-btn--sm"
                  onClick={() => openDetail(detail.code)}
                  disabled={detailLoading}
                >
                  刷新
                </button>
                <button type="button" className="adm-btn adm-btn--sm" onClick={() => setDetail(null)}>
                  关闭
                </button>
              </div>
            </div>

            {!detail.exists ? (
              <div className="adm-alert adm-alert--info">该房间已关闭或销毁，下方为本地持久化历史摘要（{detail.matches.length} 场）。</div>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <span className={phaseBadge(detail.phase ?? '').cls}>{phaseBadge(detail.phase ?? '').label}</span>
                  <span className="adm-badge">第 {detail.roundNo || 0} 局</span>
                  <span className="adm-badge">余牌 {detail.wallLeft ?? 0} 张</span>
                  <span className="adm-badge">版本号 v{detail.version ?? 0}</span>
                  <span className="adm-badge">公平隐私：仅显示公开桌面，不暴露暗手牌/牌墙</span>
                </div>

                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th>座位</th>
                        <th>身份 / 昵称</th>
                        <th>状态</th>
                        <th>总分</th>
                        <th>手牌数 / 明牌数</th>
                        <th>管理</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.seats ?? []).map((s) => {
                        const player = detail.players?.[s.seat];
                        const score = detail.totals?.[s.seat] ?? 0;
                        return (
                          <tr key={s.seat}>
                            <td>
                              {SEAT_WINDS[s.seat]} {s.isHost ? '👑' : ''}
                            </td>
                            <td>
                              {s.kind === 'empty' ? (
                                <span style={{ color: 'var(--faint)' }}>空位</span>
                              ) : (
                                <>
                                  {s.name} {s.kind === 'bot' && <span className="adm-badge">BOT · {s.botLevel}</span>}
                                </>
                              )}
                            </td>
                            <td>
                              {s.kind === 'human' ? (
                                s.connected ? (
                                  <span className="adm-badge adm-badge--ok">在线</span>
                                ) : s.takeover ? (
                                  <span className="adm-badge adm-badge--warn">托管中</span>
                                ) : (
                                  <span className="adm-badge adm-badge--danger">已掉线</span>
                                )
                              ) : s.kind === 'bot' ? (
                                <span className="adm-badge">自动运行</span>
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="adm-mono">{score > 0 ? `+${score}` : score}</td>
                            <td>
                              {player ? `${player.handCount} 张 / ${player.melds.length} 组` : '-'}
                            </td>
                            <td>
                              {s.kind === 'human' && s.connected && (
                                <button
                                  type="button"
                                  className="adm-btn adm-btn--danger adm-btn--sm"
                                  onClick={() =>
                                    setConfirmAction({
                                      type: 'kick',
                                      code: detail.code,
                                      seat: s.seat,
                                      name: s.name || `座位${s.seat + 1}`,
                                    })
                                  }
                                >
                                  踢出
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="adm-form-group">
                  <label>向该房间发送即时系统通知 Toast</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="adm-input"
                      style={{ flex: 1 }}
                      placeholder="例如：系统将在 5 分钟后重启，请及时完成本局"
                      value={noticeText}
                      onChange={(e) => setNoticeText(e.target.value)}
                      maxLength={120}
                    />
                    <button
                      type="button"
                      className="adm-btn adm-btn--gold"
                      disabled={actionBusy || !noticeText.trim()}
                      onClick={handleSendNotice}
                    >
                      发送
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  {(detail.phase === 'playing' || detail.phase === 'round_end') && (
                    <button
                      type="button"
                      className="adm-btn"
                      onClick={() => setConfirmAction({ type: 'end_match', code: detail.code })}
                    >
                      强制结束并结算本场
                    </button>
                  )}
                  <button
                    type="button"
                    className="adm-btn adm-btn--danger"
                    onClick={() => setConfirmAction({ type: 'close', code: detail.code })}
                  >
                    强制解散房间
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {confirmAction && (
        <div className="adm-modal-backdrop" role="dialog" aria-modal="true" aria-label="确认操作">
          <div className="adm-modal" style={{ maxWidth: 420 }}>
            <div className="adm-modal__head">
              <h3>确认执行敏感操作</h3>
            </div>
            {confirmAction.type === 'close' && (
              <>
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                  确定要强制解散房间 <strong className="adm-mono">{confirmAction.code}</strong> 吗？所有在线连接将立即断开。
                </p>
                <div className="adm-form-group">
                  <label>解散提示语（玩家端可见）</label>
                  <input
                    className="adm-input"
                    value={closeReason}
                    onChange={(e) => setCloseReason(e.target.value)}
                  />
                </div>
              </>
            )}
            {confirmAction.type === 'end_match' && (
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                确定要绕过房主权限，强制结束并结算房间 <strong className="adm-mono">{confirmAction.code}</strong> 当前牌局吗？
              </p>
            )}
            {confirmAction.type === 'kick' && (
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                确定要将玩家 <strong>{confirmAction.name}</strong> 移出房间 <strong className="adm-mono">{confirmAction.code}</strong> 吗？
              </p>
            )}
            <div className="adm-modal__actions">
              <button type="button" className="adm-btn" onClick={() => setConfirmAction(null)} disabled={actionBusy}>
                取消
              </button>
              <button
                type="button"
                className="adm-btn adm-btn--danger"
                onClick={handleConfirm}
                disabled={actionBusy}
              >
                {actionBusy ? '处理中…' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
