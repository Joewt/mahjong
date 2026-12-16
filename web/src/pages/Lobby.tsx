import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { SoundButton } from '../components/SoundButton';
import { QuickPhrase } from '../components/table/QuickPhrase';
import { BOT_LEVELS, botLevelLabel } from '../lib/phrases';
import type { BotLevel } from '../lib/protocol';
import { useRoomStore } from '../stores/roomStore';

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function Lobby() {
  const navigate = useNavigate();
  const snapshot = useRoomStore((s) => s.snapshot);
  const seat = useRoomStore((s) => s.seat);
  const connection = useRoomStore((s) => s.connection);
  const errorNonce = useRoomStore((s) => s.error?.nonce ?? 0);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);
  const sendStart = useRoomStore((s) => s.sendStart);
  const addBot = useRoomStore((s) => s.addBot);
  const removeBot = useRoomStore((s) => s.removeBot);
  const setBotLevel = useRoomStore((s) => s.setBotLevel);
  const sendPhrase = useRoomStore((s) => s.sendPhrase);

  const [copied, setCopied] = useState<'link' | 'code' | null>(null);
  const [phraseOpen, setPhraseOpen] = useState(false);
  const [startPending, setStartPending] = useState(false);
  const startTimer = useRef<number | null>(null);

  const online = connection === 'connected';
  const isHost = snapshot !== null && seat !== null && snapshot.hostSeat === seat;

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(null), 1800);
    return () => window.clearTimeout(id);
  }, [copied]);

  useEffect(() => {
    setStartPending(false);
  }, [snapshot?.phase, snapshot?.version, errorNonce]);

  useEffect(
    () => () => {
      if (startTimer.current) window.clearTimeout(startTimer.current);
    },
    [],
  );

  const counts = useMemo(() => {
    const seats = snapshot?.seats ?? [];
    return {
      humans: seats.filter((s) => s.kind === 'human').length,
      bots: seats.filter((s) => s.kind === 'bot').length,
      empty: seats.filter((s) => s.kind === 'empty').length,
    };
  }, [snapshot?.seats]);

  if (!snapshot) return null;
  const code = snapshot.code;
  const inviteLink = `${window.location.origin}/r/${code}`;
  const hostName = snapshot.seats[snapshot.hostSeat]?.name ?? '房主';

  const onCopy = async (kind: 'link' | 'code') => {
    const ok = await copyToClipboard(kind === 'link' ? inviteLink : code);
    if (ok) setCopied(kind);
  };

  const onStart = () => {
    if (startPending) return;
    setStartPending(true);
    const sent = sendStart();
    if (!sent) setStartPending(false);
    // Failsafe: if no state transition/error arrives, allow another attempt.
    startTimer.current = window.setTimeout(() => setStartPending(false), 2500);
  };

  const onLeave = () => {
    leaveRoom();
    navigate('/');
  };

  return (
    <div className="room-screen lobby-screen">
      <header className="room-topbar">
        <div className="room-topbar__left">
          <Brand compact to="/" />
          <span className="room-topbar__divider" aria-hidden="true" />
          <div className="room-code-chip">
            <span>房间</span>
            <strong data-testid="room-code">{code}</strong>
          </div>
        </div>
        <div className="room-topbar__right">
          <span className={`conn-chip conn-chip--${online ? 'online' : connection}`}>
            <span className="conn-chip__dot" aria-hidden="true" />
            {online ? '已连接' : connection === 'reconnecting' ? '重连中…' : '连接中…'}
          </span>
          <SoundButton />
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPhraseOpen(true)} data-testid="open-phrases">
            💬 快捷语
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onLeave} data-testid="leave-room">
            离开
          </button>
        </div>
      </header>

      <main className="lobby">
        <div className="lobby__intro">
          <div>
            <span className="eyebrow">好友大厅</span>
            <h1>人齐就开，缺人机器人补</h1>
          </div>
          <p>开局前可随时调整机器人；真人加入会优先坐空位，其次顶替机器人。</p>
        </div>

        <div className="lobby__grid">
          {/* Invitation */}
          <section className="card invite-card">
            <div className="card__head">
              <h2>邀请好友</h2>
              <span className="pill pill--soft">无需注册</span>
            </div>
            <p className="invite-card__lead">把房间码或链接发给好友，打开输入昵称即可入座。</p>
            <div className="code-display" aria-label={`房间码 ${code}`} data-testid="invite-code">
              {code.split('').map((ch, i) => (
                <span key={i} className="code-display__char">
                  {ch}
                </span>
              ))}
            </div>
            <div className="invite-card__buttons">
              <button
                type="button"
                className={`btn ${copied === 'link' ? 'btn--success' : 'btn--gold'} btn--block`}
                onClick={() => onCopy('link')}
                data-testid="copy-link"
              >
                {copied === 'link' ? '✓ 邀请链接已复制' : '🔗 复制邀请链接'}
              </button>
              <button
                type="button"
                className={`btn ${copied === 'code' ? 'btn--success' : 'btn--secondary'} btn--block`}
                onClick={() => onCopy('code')}
                data-testid="copy-code"
              >
                {copied === 'code' ? '✓ 房间码已复制' : '复制房间码'}
              </button>
            </div>
            <div className="invite-link" title={inviteLink} data-testid="invite-link">
              {inviteLink}
            </div>
            <ul className="invite-card__notes">
              <li>真人加入优先坐空位，其次顶替机器人座位</li>
              <li>4 位真人满员后，新链接会提示房间已满</li>
              <li>开局后房间锁门，只有原座位可凭身份重连</li>
            </ul>
          </section>

          {/* Seats */}
          <section className="card seats-card">
            <div className="card__head">
              <h2>座位</h2>
              <span className="seats-card__count">
                {counts.humans} 真人 · {counts.bots} 机器人 · {counts.empty} 空位
              </span>
            </div>
            <div className="seat-grid">
              {snapshot.seats.map((st, i) => {
                const manageable = isHost && online;
                const label = `座位 ${i + 1}`;
                return (
                  <div
                    key={i}
                    className={`seat-card seat-card--${st.kind}${st.isHost ? ' is-host' : ''}${i === seat ? ' is-me' : ''}`}
                    data-testid={`lobby-seat-${i}`}
                    data-kind={st.kind}
                  >
                    <div className="seat-card__top">
                      <span className="seat-card__index">{label}</span>
                      <span className="seat-card__tags">
                        {st.isHost && <span className="pill pill--host">房主</span>}
                        {i === seat && <span className="pill pill--you">你</span>}
                      </span>
                    </div>

                    {st.kind === 'empty' && (
                      <div className="seat-card__empty">
                        <div className="seat-card__empty-icon" aria-hidden="true">
                          ＋
                        </div>
                        <strong>空位</strong>
                        <small>等待好友加入</small>
                        {isHost ? (
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm btn--block"
                            disabled={!manageable}
                            onClick={() => addBot(i, 'normal')}
                            data-testid={`add-bot-${i}`}
                          >
                            ＋ 添加机器人
                          </button>
                        ) : (
                          <span className="seat-card__hint">房主可添加机器人</span>
                        )}
                      </div>
                    )}

                    {st.kind === 'bot' && (
                      <div className="seat-card__person">
                        <div className="avatar avatar--bot" aria-hidden="true">
                          机
                        </div>
                        <div className="seat-card__person-body">
                          <strong className="seat-card__name" title={st.name}>
                            {st.name}
                          </strong>
                          <span className="seat-card__status">机器人 · 随时待命</span>
                          {isHost ? (
                            <div className="seat-card__controls">
                              <select
                                className="select select--sm"
                                aria-label={`${label} 机器人难度`}
                                data-testid={`bot-level-${i}`}
                                value={(st.botLevel as BotLevel) || 'normal'}
                                disabled={!manageable}
                                onChange={(e) => setBotLevel(i, e.target.value as BotLevel)}
                              >
                                {BOT_LEVELS.map((lv) => (
                                  <option key={lv.value} value={lv.value}>
                                    {lv.label}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="btn btn--danger-ghost btn--sm"
                                disabled={!manageable}
                                onClick={() => removeBot(i)}
                                data-testid={`remove-bot-${i}`}
                              >
                                移除
                              </button>
                            </div>
                          ) : (
                            <span className="pill pill--bot">{botLevelLabel(st.botLevel)}</span>
                          )}
                        </div>
                      </div>
                    )}

                    {st.kind === 'human' && (
                      <div className="seat-card__person">
                        <div className="avatar" aria-hidden="true">
                          {(st.name ?? '?').slice(0, 1)}
                        </div>
                        <div className="seat-card__person-body">
                          <strong className="seat-card__name" title={st.name}>
                            {st.name}
                          </strong>
                          <span className={`seat-card__status${st.connected ? ' is-online' : ' is-offline'}`}>
                            <span className="status-dot" aria-hidden="true" />
                            {st.connected ? '在线' : '离线 · 座位保留'}
                          </span>
                          {i === seat && <span className="seat-card__hint">这是你，准备好就等房主开桌</span>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {!isHost && (
              <p className="seats-card__footnote">
                只有房主可以增删机器人、调整难度和开始牌局。
              </p>
            )}
          </section>

          {/* Start / waiting */}
          <section className="card start-card">
            <div className="card__head">
              <h2>{isHost ? '开桌' : '等待开局'}</h2>
              {isHost ? (
                <span className="pill pill--gold">你是房主</span>
              ) : (
                <span className="pill pill--soft">房主 · {hostName}</span>
              )}
            </div>

            {isHost ? (
              <>
                <div className="start-card__summary">
                  <div>
                    <strong>{counts.humans}</strong>
                    <span>真人</span>
                  </div>
                  <div>
                    <strong>{counts.bots}</strong>
                    <span>机器人</span>
                  </div>
                  <div>
                    <strong>{counts.empty}</strong>
                    <span>待补位</span>
                  </div>
                </div>
                <p className="start-card__text">
                  {counts.empty > 0
                    ? `还有 ${counts.empty} 个空位，开始时会自动补齐普通档机器人。`
                    : '四个座位都已就绪，可以开始了。'}
                </p>
                <button
                  type="button"
                  className="btn btn--gold btn--xl btn--block"
                  disabled={!online || startPending}
                  onClick={onStart}
                  data-testid="start-match"
                >
                  {startPending ? (
                    <>
                      <span className="spinner spinner--sm" aria-hidden="true" /> 正在发牌…
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true">🀄</span> 开始牌局
                    </>
                  )}
                </button>
                <p className="start-card__note">开始后房间锁门，新好友无法加入；每局结束自动进入下一局。</p>
              </>
            ) : (
              <div className="waiting-panel" role="status" aria-live="polite">
                <div className="waiting-panel__pulse" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <strong>等待房主开始…</strong>
                <p>房主点击“开始牌局”后会自动发牌。你可以先看看座位，或者发条快捷语打个招呼。</p>
                <div className="waiting-panel__steps">
                  <span className={counts.humans >= 1 ? 'is-done' : ''}>✓ 房间已创建</span>
                  <span className="is-done">✓ 你已入座</span>
                  <span>… 等待房主开桌</span>
                </div>
              </div>
            )}

            <div className="start-card__rules">
              <strong>玩法速览</strong>
              <ul>
                <li>136 张牌 · 只能自摸 · 不能吃</li>
                <li>平胡 1 番；碰碰胡 / 清一色 / 小七对 / 十三幺 2 番；大七对 / 清一色碰碰胡 4 番</li>
                <li>暗杠三家各付 2；补杠各付 1；明杠放杠者付 1</li>
              </ul>
            </div>
          </section>
        </div>
      </main>

      <QuickPhrase
        open={phraseOpen}
        onClose={() => setPhraseOpen(false)}
        onSend={(id) => {
          if (sendPhrase(id)) setPhraseOpen(false);
        }}
        disabled={!online}
      />
    </div>
  );
}
