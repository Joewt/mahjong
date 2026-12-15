import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { RoundList, type RoundSeat } from '../components/RoundList';
import { fetchHistory } from '../lib/api';
import { formatDateTime, formatSigned, scoreTone } from '../lib/format';
import { getRecentRooms, getToken, type RecentRoom } from '../lib/identity';
import type { HistoryResponse, MatchHistory } from '../lib/protocol';

const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

function sortedPlayers(match: MatchHistory) {
  return [...match.players].sort((a, b) => {
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    return a.seat - b.seat;
  });
}

function matchSeats(match: MatchHistory): RoundSeat[] {
  return match.players.map((p) => ({ seat: p.seat, name: p.name, isBot: p.isBot }));
}

export default function History() {
  const [searchParams, setSearchParams] = useSearchParams();
  const roomParam = (searchParams.get('room') ?? '').trim().toUpperCase();
  const [input, setInput] = useState(roomParam);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState<RecentRoom[]>(() => getRecentRooms());

  const load = useCallback(async (code: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchHistory(code, getToken());
      setData(res);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : '读取历史战绩失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setRecent(getRecentRooms());
    setInput(roomParam);
    if (!roomParam) {
      setData(null);
      setError('');
      setLoading(false);
      return;
    }
    if (!ROOM_CODE_RE.test(roomParam)) {
      setData(null);
      setError('房间码格式不正确：应为 6 位大写字母或数字（不含 0、O、1、I）');
      return;
    }
    void load(roomParam);
  }, [roomParam, load]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = input.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) {
      setError('请输入 6 位房间码（不含 0、O、1、I）');
      return;
    }
    setError('');
    if (code === roomParam) {
      void load(code);
    } else {
      setSearchParams({ room: code });
    }
  };

  const onInput = (v: string) => setInput(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));

  const totalMatches = data?.matches.length ?? 0;
  const summary = useMemo(() => {
    if (!data) return null;
    let rounds = 0;
    let finished = 0;
    for (const m of data.matches) {
      rounds += m.rounds.length;
      if (m.status === 'finished') finished += 1;
    }
    return { rounds, finished };
  }, [data]);

  return (
    <div className="history-screen">
      <header className="home__nav history-nav">
        <Brand />
        <nav className="home__nav-links">
          <Link to="/" className="nav-link">
            返回首页
          </Link>
        </nav>
      </header>

      <main className="history">
        <section className="history__hero">
          <span className="eyebrow">历史战绩</span>
          <h1>
            每一局，都<em>有据可查</em>
          </h1>
          <p>输入房间码即可查看该房间的对局记录与每局明细。带上本机身份（浏览器自动保存）会标出“我”的座位。</p>
          <form className="history-search" onSubmit={submit}>
            <input
              className="input input--code history-search__input"
              value={input}
              onChange={(e) => onInput(e.target.value)}
              placeholder="输入 6 位房间码"
              aria-label="历史战绩房间码"
              data-testid="history-code-input"
              maxLength={6}
              autoCapitalize="characters"
              spellCheck={false}
            />
            <button type="submit" className="btn btn--gold btn--lg" disabled={loading} data-testid="history-search-btn">
              {loading ? '查询中…' : '查询战绩'}
            </button>
          </form>
          {recent.length > 0 && (
            <div className="history__recent">
              <span>最近去过：</span>
              {recent.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  className={`code-chip-btn${r.code === roomParam ? ' is-active' : ''}`}
                  onClick={() => {
                    if (r.code === roomParam) void load(r.code);
                    else {
                      setInput(r.code);
                      setSearchParams({ room: r.code });
                    }
                  }}
                >
                  {r.code}
                </button>
              ))}
            </div>
          )}
        </section>

        {error && (
          <div className="history-error" role="alert" data-testid="history-error">
            <span aria-hidden="true">⚠️</span> {error}
          </div>
        )}

        {loading && (
          <div className="history-loading" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>正在翻找战绩记录…</span>
          </div>
        )}

        {!loading && !error && roomParam && data && (
          <>
            <div className="history__summary">
              <div>
                <span className="eyebrow">房间 {data.room}</span>
                <h2>
                  {totalMatches > 0
                    ? `共 ${totalMatches} 场对局 · ${summary?.finished ?? 0} 场已结算 · ${summary?.rounds ?? 0} 局牌`
                    : '这个房间还没有战绩'}
                </h2>
              </div>
              <Link to={`/r/${data.room}`} className="btn btn--secondary btn--sm">
                进入该房间
              </Link>
            </div>

            {totalMatches === 0 && (
              <div className="history-empty card">
                <span aria-hidden="true">🀄</span>
                <h3>暂无历史记录</h3>
                <p>只有开始并完成过牌局的房间才会产生记录。若牌局仍在进行中，房主结束并结算后会出现在这里。</p>
              </div>
            )}

            <div className="history-list">
              {data.matches.map((m, idx) => {
                const players = sortedPlayers(m);
                const carry = m.carryover ?? [0, 0, 0, 0];
                const hasCarry = carry.some((v) => v !== 0);
                return (
                  <article key={m.id} className="history-match card" data-testid={`history-match-${m.id}`}>
                    <div className="history-match__head">
                      <div className="history-match__title">
                        <span className="history-match__id">对局 #{m.id}</span>
                        <span className={`status-pill status-pill--${m.status}`}>
                          {m.status === 'finished' ? '已结算' : '未结算 · 可能已中断'}
                        </span>
                        <span className="history-match__time">
                          {formatDateTime(m.startedAt)}
                          {m.endedAt ? ` — ${formatDateTime(m.endedAt)}` : ''}
                        </span>
                      </div>
                      <div className="history-match__meta">
                        {m.endedBy ? `房主 ${m.endedBy} 结束` : '对局进行中或服务重启后未结算'}
                      </div>
                    </div>

                    <div className="history-players" role="list" aria-label="最终排名">
                      {players.map((p, rankIdx) => (
                        <div
                          key={p.seat}
                          role="listitem"
                          className={`history-player${p.isMe ? ' is-me' : ''}${rankIdx === 0 ? ' is-first' : ''}`}
                        >
                          <span className="history-player__rank">{rankIdx + 1}</span>
                          <span className={`avatar${p.isBot ? ' avatar--bot' : ''}`} aria-hidden="true">
                            {p.isBot ? '机' : p.name.slice(0, 1)}
                          </span>
                          <span className="history-player__name">
                            {p.name}
                            {p.isMe && <span className="pill pill--you">我</span>}
                            {p.isBot && <span className="pill pill--bot">{p.botLevel === 'hard' ? '高手' : p.botLevel === 'easy' ? '简单' : '普通'}</span>}
                          </span>
                          <strong className={`history-player__score score--${scoreTone(p.finalScore)}`}>
                            {formatSigned(p.finalScore)}
                          </strong>
                          {hasCarry && (carry[p.seat] ?? 0) !== 0 && (
                            <span className="history-player__carry" title="未完成局已发生的杠分">
                              含杠分 {formatSigned(carry[p.seat] ?? 0)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>

                    <details className="history-match__details" open={idx === 0 || data.matches.length === 1}>
                      <summary>
                        <span>各局明细</span>
                        <span className="history-match__round-count">{m.rounds.length} 局</span>
                      </summary>
                      <RoundList rounds={m.rounds} seats={matchSeats(m)} />
                    </details>
                  </article>
                );
              })}
            </div>
          </>
        )}

        {!loading && !error && !roomParam && (
          <div className="history-empty card">
            <span aria-hidden="true">🔎</span>
            <h3>输入房间码开始查询</h3>
            <p>也可以从首页的“最近战绩”直接进入。历史记录长期保留，但清空浏览器数据或更换设备后将无法找回原座位与“我”的标记。</p>
            <Link to="/" className="btn btn--primary">
              去创建或加入房间
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
