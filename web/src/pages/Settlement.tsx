import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { RoundList, type RoundSeat } from '../components/RoundList';
import { SoundButton } from '../components/SoundButton';
import { formatDateTime, formatSigned, scoreTone } from '../lib/format';
import { botLevelLabel } from '../lib/phrases';
import { useRoomStore } from '../stores/roomStore';

export default function Settlement() {
  const navigate = useNavigate();
  const snapshot = useRoomStore((s) => s.snapshot);
  const seat = useRoomStore((s) => s.seat);
  const connection = useRoomStore((s) => s.connection);
  const errorNonce = useRoomStore((s) => s.error?.nonce ?? 0);
  const sendAgain = useRoomStore((s) => s.sendAgain);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);

  const [againPending, setAgainPending] = useState(false);
  const version = snapshot?.version ?? 0;
  const phase = snapshot?.phase;

  useEffect(() => {
    setAgainPending(false);
  }, [version, phase, errorNonce]);

  const seats: RoundSeat[] = useMemo(
    () => (snapshot ? snapshot.seats.map((s, i) => ({ seat: i, name: s.name ?? `座位 ${i + 1}`, isBot: s.kind === 'bot' })) : []),
    [snapshot],
  );

  if (!snapshot || !snapshot.settlement) return null;
  const sv = snapshot.settlement;
  const online = connection === 'connected';
  const isHost = snapshot.hostSeat === seat;
  const hostName = snapshot.seats[snapshot.hostSeat]?.name ?? '房主';
  const hasCarryover = sv.carryover.some((v) => v !== 0);
  const totalRounds = sv.rounds.length;

  const onAgain = () => {
    if (againPending || !online) return;
    setAgainPending(true);
    if (!sendAgain()) setAgainPending(false);
  };
  const onLeave = () => {
    leaveRoom();
    navigate('/');
  };

  return (
    <div className="room-screen settlement-screen">
      <header className="room-topbar">
        <div className="room-topbar__left">
          <Brand compact to="/" />
          <span className="room-topbar__divider" aria-hidden="true" />
          <div className="room-code-chip">
            <span>房间</span>
            <strong>{snapshot.code}</strong>
          </div>
        </div>
        <div className="room-topbar__right">
          <span className={`conn-chip conn-chip--${online ? 'online' : connection}`}>
            <span className="conn-chip__dot" aria-hidden="true" />
            {online ? '已连接' : connection === 'reconnecting' ? '重连中…' : '连接中…'}
          </span>
          <SoundButton />
          <Link to={`/history?room=${snapshot.code}`} className="btn btn--ghost btn--sm">
            历史战绩
          </Link>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onLeave} data-testid="leave-settlement">
            离开
          </button>
        </div>
      </header>

      <main className="settlement">
        <section className="settlement__hero">
          <div>
            <span className="eyebrow">对局结算 · 房间 {snapshot.code}</span>
            <h1>
              牌局落幕，<em>看看谁是大赢家</em>
            </h1>
            <p className="settlement__meta">
              共 {totalRounds} 局 · 房主 {sv.endedBy} 结束 · {formatDateTime(sv.endedAt)} · 对局编号 #{sv.matchId}
            </p>
          </div>
          <div className="settlement__hero-mark" aria-hidden="true">
            <span>结</span>
            <span>算</span>
          </div>
        </section>

        <section className="ranking" aria-label="最终排名">
          {sv.ranking.map((entry) => {
            const seatView = snapshot.seats[entry.seat];
            const isMe = entry.seat === seat;
            const isWinner = entry.rank === 1;
            return (
              <div
                key={entry.seat}
                className={`rank-card rank-card--${entry.rank}${isWinner ? ' is-champion' : ''}${isMe ? ' is-me' : ''}`}
                data-testid={`rank-seat-${entry.seat}`}
                data-rank={entry.rank}
              >
                <div className="rank-card__top">
                  <span className="rank-card__medal" aria-label={`第 ${entry.rank} 名`}>
                    {entry.rank === 1 ? '👑' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : '4'}
                  </span>
                  <span className="rank-card__rank">第 {entry.rank} 名</span>
                  {isMe && <span className="pill pill--you">你</span>}
                  {seatView?.isHost && <span className="pill pill--host">房主</span>}
                </div>
                <div className="rank-card__avatar-row">
                  <span className={`avatar avatar--lg${entry.isBot ? ' avatar--bot' : ''}`} aria-hidden="true">
                    {entry.isBot ? '机' : entry.name.slice(0, 1)}
                  </span>
                  <div>
                    <strong className="rank-card__name">{entry.name}</strong>
                    <span className="rank-card__kind">
                      {entry.isBot ? `机器人 · ${botLevelLabel(entry.botLevel)}` : '真人玩家'}
                    </span>
                  </div>
                </div>
                <div className={`rank-card__score score--${scoreTone(entry.score)}`}>
                  {formatSigned(entry.score)}
                  <small>分</small>
                </div>
              </div>
            );
          })}
        </section>

        {hasCarryover && (
          <div className="carryover-note" role="note">
            <span aria-hidden="true">🀄</span>
            <div>
              <strong>已保留未完成局的杠分</strong>
              <span>
                房主结束结算时本局尚未打完，不再结算自摸，但已经发生的杠分计入最终累计：
                {sv.ranking
                  .filter((r) => (sv.carryover[r.seat] ?? 0) !== 0)
                  .map((r) => `${r.name} ${formatSigned(sv.carryover[r.seat] ?? 0)}`)
                  .join('、')}
                。
              </span>
            </div>
          </div>
        )}

        <div className="settlement__grid">
          <section className="card settlement__rounds">
            <div className="card__head">
              <h2>各局明细</h2>
              <span className="seats-card__count">{totalRounds} 局已完成</span>
            </div>
            <RoundList rounds={sv.rounds} seats={seats} />
          </section>

          <aside className="card settlement__next">
            <div className="card__head">
              <h2>下一局</h2>
              <span className="pill pill--soft">保留座位与机器人</span>
            </div>
            {isHost ? (
              <>
                <p className="settlement__next-text">
                  回到大厅后积分清零，保留所有真人与机器人座位；你可以重新调整机器人难度，再开始新的对局记录。
                </p>
                <button
                  type="button"
                  className="btn btn--gold btn--xl btn--block"
                  onClick={onAgain}
                  disabled={!online || againPending}
                  data-testid="play-again"
                >
                  {againPending ? (
                    <>
                      <span className="spinner spinner--sm" aria-hidden="true" /> 正在回到大厅…
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true">🔁</span> 再来一局
                    </>
                  )}
                </button>
                <Link to={`/history?room=${snapshot.code}`} className="btn btn--secondary btn--block settlement__history-btn">
                  查看本房间历史战绩
                </Link>
              </>
            ) : (
              <div className="waiting-panel" role="status" aria-live="polite">
                <div className="waiting-panel__pulse" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <strong>等待房主 {hostName} 点“再来一局”…</strong>
                <p>房主重新开桌后会回到大厅，积分清零，所有真人座位和机器人配置都会保留。</p>
              </div>
            )}
            <ul className="settlement__next-list">
              <li>新对局会生成新的战绩记录，旧记录长期保留</li>
              <li>积分清零后重新开始，可在大厅调整机器人</li>
              <li>中途离开的真人座位仍保留，回来可继续</li>
            </ul>
          </aside>
        </div>
      </main>
    </div>
  );
}
