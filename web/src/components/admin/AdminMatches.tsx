import { Fragment, useCallback, useEffect, useState } from 'react';
import {
  fetchAdminMatches,
  fetchAdminRoomMatches,
  type MatchIndexItem,
} from '../../lib/adminApi';
import { formatDateTime } from '../../lib/format';
import type { MatchHistory } from '../../lib/protocol';

interface AdminMatchesProps {
  onError: (msg: string) => void;
}

export function AdminMatches({ onError }: AdminMatchesProps) {
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [items, setItems] = useState<MatchIndexItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [detailMatch, setDetailMatch] = useState<MatchHistory | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  const loadMatches = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminMatches({ status, q: debouncedQ, limit: 80, offset: 0 });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载对局列表失败');
    } finally {
      setLoading(false);
    }
  }, [status, debouncedQ, onError]);

  useEffect(() => {
    loadMatches();
  }, [loadMatches]);

  const toggleExpand = async (item: MatchIndexItem) => {
    if (expandedKey === item.matchKey) {
      setExpandedKey(null);
      setDetailMatch(null);
      return;
    }
    setExpandedKey(item.matchKey);
    setDetailLoading(true);
    try {
      const res = await fetchAdminRoomMatches(item.roomCode);
      const found = res.matches.find((m) => m.id === item.localMatchId) ?? null;
      setDetailMatch(found);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载单场详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mahjong-matches-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['roomCode', 'matchId', 'status', 'roundCount', 'startedAt', 'endedAt', 'endedBy', 'players', 'totals'];
    const rows = items.map((m) =>
      [
        m.roomCode,
        m.localMatchId,
        m.status,
        m.roundCount,
        m.startedAt,
        m.endedAt,
        m.endedBy,
        m.players.map((p) => `${p.name}(${p.finalScore})`).join('; '),
        m.totals.join('/'),
      ]
        .map(esc)
        .join(','),
    );
    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mahjong-matches-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="adm-topbar">
        <div>
          <h1>全局战绩查询</h1>
          <p>跨房间检索全部历史场次与每小局番型明细，支持导出 JSON / CSV</p>
        </div>
        <div className="adm-topbar__actions">
          <button type="button" className="adm-btn" onClick={exportJson} disabled={items.length === 0}>
            导出 JSON
          </button>
          <button type="button" className="adm-btn" onClick={exportCsv} disabled={items.length === 0}>
            导出 CSV
          </button>
          <button type="button" className="adm-btn" onClick={loadMatches} disabled={loading}>
            {loading ? '刷新中…' : `刷新（${total}）`}
          </button>
        </div>
      </div>

      <div className="adm-card">
        <div className="adm-toolbar">
          <select className="adm-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">全部场次</option>
            <option value="in_progress">进行中</option>
            <option value="finished">已结算</option>
          </select>

          <input
            className="adm-input"
            placeholder="搜索房间码或玩家昵称…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ minWidth: 230 }}
          />
        </div>

        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th>房间 / 场次</th>
                <th>状态</th>
                <th>小局数</th>
                <th>玩家与最终分</th>
                <th>开赛时间</th>
                <th>结束人</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ color: 'var(--muted)' }}>
                    暂无战绩记录
                  </td>
                </tr>
              ) : (
                items.map((m) => (
                  <Fragment key={m.matchKey}>
                    <tr>
                      <td className="adm-mono">
                        <strong>{m.roomCode}</strong> #{m.localMatchId}
                      </td>
                      <td>
                        <span className={`adm-badge ${m.status === 'finished' ? 'adm-badge--ok' : 'adm-badge--gold'}`}>
                          {m.status === 'finished' ? '已结算' : '进行中'}
                        </span>
                      </td>
                      <td>{m.roundCount} 局</td>
                      <td>
                        {m.players.map((p) => `${p.name}(${p.finalScore > 0 ? `+${p.finalScore}` : p.finalScore})`).join(' · ')}
                      </td>
                      <td>{formatDateTime(m.startedAt)}</td>
                      <td>{m.endedBy || '-'}</td>
                      <td>
                        <button type="button" className="adm-btn adm-btn--sm" onClick={() => toggleExpand(m)}>
                          {expandedKey === m.matchKey ? '收起' : '每局明细'}
                        </button>
                      </td>
                    </tr>
                    {expandedKey === m.matchKey && (
                      <tr key={`${m.matchKey}-detail`}>
                        <td colSpan={7} style={{ background: 'rgba(22, 15, 10, 0.48)' }}>
                          {detailLoading ? (
                            <span style={{ color: 'var(--muted)' }}>正在拉取局数明细…</span>
                          ) : !detailMatch || detailMatch.rounds.length === 0 ? (
                            <span style={{ color: 'var(--muted)' }}>本场暂无已结算小局记录</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 4px' }}>
                              {detailMatch.rounds.map((r) => (
                                <div
                                  key={r.roundNo}
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    gap: 10,
                                    fontSize: 12.5,
                                    color: 'var(--ink)',
                                  }}
                                >
                                  <span className="adm-badge">第 {r.roundNo} 局</span>
                                  <span>
                                    {r.isDraw
                                      ? '荒庄'
                                      : `胡牌：${detailMatch.players[r.winnerSeat]?.name ?? `座位${r.winnerSeat + 1}`} · ${r.handName || r.handType}（${r.fan}番）`}
                                  </span>
                                  <span className="adm-mono" style={{ color: 'var(--muted)' }}>
                                    本局净分：[{r.scoreDeltas.map((v) => (v > 0 ? `+${v}` : v)).join(', ')}]
                                  </span>
                                  <span style={{ color: 'var(--faint)' }}>余牌 {r.wallLeft} 张</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
