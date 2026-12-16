import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { ConnectionBanner, PhraseToast, Toast } from '../components/Overlays';
import { useTableAudio } from '../hooks/useTableAudio';
import { getLastName } from '../lib/identity';
import Lobby from './Lobby';
import Settlement from './Settlement';
import Table from './Table';
import { useRoomStore } from '../stores/roomStore';

const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="gate-screen">
      <header className="gate-screen__nav">
        <Brand />
      </header>
      <main className="gate-screen__main">{children}</main>
      <footer className="gate-screen__foot">小艳麻将 · 邀请好友 + 机器人 · 无需注册</footer>
    </div>
  );
}

function JoinForm({
  code,
  initialName,
  errorText,
  errorCode,
  onSubmit,
}: {
  code: string;
  initialName: string;
  errorText?: string;
  errorCode?: string;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(name);
  };
  const full = errorCode === 'ROOM_FULL';
  return (
    <Shell>
      <div className="gate-card join-card" data-testid="join-card">
        <div className="gate-card__seal" aria-hidden="true">
          入座
        </div>
        <h1>{full ? '房间已满' : '加入牌桌'}</h1>
        <p className="gate-card__lead">
          {full
            ? '这个房间已经有 4 位真人了。等有人离开后再试，或者回首页自己开一桌。'
            : '输入昵称即可入座，无需注册。好友加入会优先坐空位，其次顶替机器人座位。'}
        </p>
        <div className="gate-code">
          <span>房间码</span>
          <strong>{code}</strong>
        </div>
        {errorText && (
          <div className="form-error" role="alert" data-testid="join-error">
            {errorText}
          </div>
        )}
        <form onSubmit={submit} className="join-form">
          <label className="field">
            <span className="field__label">你的昵称</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：郑州小王"
              maxLength={24}
              autoFocus
              aria-label="加入昵称"
              data-testid="join-name"
            />
            <span className="field__hint">1-12 个字符；重名会自动加后缀区分</span>
          </label>
          <button type="submit" className="btn btn--gold btn--xl btn--block" data-testid="join-submit">
            {full ? '重试加入' : '加入房间'}
          </button>
        </form>
        <a href="/" className="gate-card__link">
          ← 返回首页
        </a>
      </div>
    </Shell>
  );
}

function NoticeCard({
  icon,
  title,
  message,
  code,
  children,
}: {
  icon: string;
  title: string;
  message: string;
  code?: string;
  children?: React.ReactNode;
}) {
  return (
    <Shell>
      <div className="gate-card notice-card" data-testid="notice-card">
        <div className="notice-card__icon" aria-hidden="true">
          {icon}
        </div>
        <h1>{title}</h1>
        {code && (
          <div className="gate-code gate-code--small">
            <span>房间码</span>
            <strong>{code}</strong>
          </div>
        )}
        <p className="gate-card__lead" data-testid="notice-message">
          {message}
        </p>
        <div className="notice-card__actions">
          {children}
          <a href="/" className="btn btn--primary btn--block">
            返回首页
          </a>
        </div>
      </div>
    </Shell>
  );
}

function ConnectingCard({
  code,
  reconnecting,
  onRetry,
}: {
  code: string;
  reconnecting: boolean;
  onRetry: () => void;
}) {
  return (
    <Shell>
      <div className="gate-card connecting-card" data-testid="connecting-card">
        <div className="connecting-card__tiles" aria-hidden="true">
          <span>🀄</span>
        </div>
        <h1>{reconnecting ? '连接中断，正在重连…' : '正在进入房间…'}</h1>
        <div className="gate-code">
          <span>房间码</span>
          <strong>{code || '------'}</strong>
        </div>
        <div className="connecting-card__bar" aria-hidden="true">
          <span />
        </div>
        <p className="gate-card__lead">
          {reconnecting
            ? '网络似乎开小差了，客户端会自动按退避间隔重试。你的座位和手牌会保留。'
            : '正在连接牌桌服务并恢复你的座位，请稍候。'}
        </p>
        <div className="notice-card__actions">
          <button type="button" className="btn btn--secondary btn--block" onClick={onRetry}>
            立即重试
          </button>
          <a href="/" className="btn btn--ghost btn--block">
            返回首页
          </a>
        </div>
      </div>
    </Shell>
  );
}

export default function RoomPage() {
  const params = useParams<{ code: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const code = (params.code ?? '').trim().toUpperCase();
  const locationName = (location.state as { name?: string } | null)?.name?.trim() || '';

  const snapshot = useRoomStore((s) => s.snapshot);
  const seat = useRoomStore((s) => s.seat);
  const connection = useRoomStore((s) => s.connection);
  const joinError = useRoomStore((s) => s.joinError);
  const closedInfo = useRoomStore((s) => s.closedInfo);
  const error = useRoomStore((s) => s.error);
  const phraseEvent = useRoomStore((s) => s.phraseEvent);
  const connect = useRoomStore((s) => s.connect);
  const closeRoom = useRoomStore((s) => s.closeRoom);
  const joinWithName = useRoomStore((s) => s.joinWithName);
  const clearError = useRoomStore((s) => s.clearError);
  const clearPhraseEvent = useRoomStore((s) => s.clearPhraseEvent);

  const [nameDraft, setNameDraft] = useState(() => locationName || getLastName());

  useTableAudio(snapshot, phraseEvent);

  useEffect(() => {
    if (!code) return;
    setNameDraft(locationName || getLastName());
    connect({ code, name: locationName || undefined });
    return () => {
      closeRoom();
    };
    // Only the room code (and first navigation state) drives a new session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  useEffect(() => {
    if (!error) return;
    const id = window.setTimeout(() => clearError(), 3600);
    return () => window.clearTimeout(id);
  }, [error, clearError]);

  const retryWithCurrentName = () => {
    if (!code) return;
    const name = nameDraft.trim() || getLastName() || undefined;
    connect({ code, name });
  };

  if (!code) {
    return (
      <NoticeCard
        icon="🧭"
        title="房间码缺失"
        message="这个链接里没有房间码，请让好友重新分享邀请链接。"
      />
    );
  }

  if (closedInfo) {
    const replaced = closedInfo.code === 'REPLACED';
    return (
      <NoticeCard
        icon={replaced ? '🪟' : '🚪'}
        title={replaced ? '已在其他窗口打开' : '房间已关闭'}
        message={closedInfo.message || (replaced ? '该身份已在另一个窗口连接，本页已断开。' : '房间已解散。')}
        code={code}
      >
        {!replaced && connection === 'closed' && snapshot && (
          <button type="button" className="btn btn--secondary btn--block" onClick={retryWithCurrentName}>
            重新连接
          </button>
        )}
      </NoticeCard>
    );
  }

  if (!snapshot) {
    const joinFormCodes = new Set(['NAME_REQUIRED', 'INVALID_NAME', 'ROOM_FULL']);
    if (joinError) {
      if (joinFormCodes.has(joinError.code)) {
        return (
          <JoinForm
            code={code}
            initialName={nameDraft}
            errorText={joinError.message}
            errorCode={joinError.code}
            onSubmit={(name) => {
              setNameDraft(name);
              joinWithName(name);
            }}
          />
        );
      }
      const locked = joinError.code === 'ROOM_LOCKED';
      const notFound = joinError.code === 'ROOM_NOT_FOUND';
      return (
        <NoticeCard
          icon={notFound ? '🔍' : locked ? '🔒' : '⚠️'}
          title={notFound ? '房间不存在' : locked ? '房间已开局' : '暂时无法加入'}
          message={
            notFound
              ? '没有找到这个房间，可能房间码有误，或者房间长时间无人连接已被清理。'
              : locked
                ? `${joinError.message}。开局后房间锁门，只有原座位的身份 token 能重连；如果你刚才就在这个房间，请确认没有清除浏览器数据或更换浏览器。`
                : joinError.message
          }
          code={code}
        >
          {!notFound && !locked && (
            <button type="button" className="btn btn--secondary btn--block" onClick={() => connect({ code, token: undefined, name: nameDraft || undefined })}>
              重试连接
            </button>
          )}
        </NoticeCard>
      );
    }
    if (connection === 'closed') {
      return (
        <NoticeCard icon="🔌" title="连接已断开" message="与牌桌服务的连接已断开，请返回首页后重试。" code={code} />
      );
    }
    return <ConnectingCard code={code} reconnecting={connection === 'reconnecting'} onRetry={retryWithCurrentName} />;
  }

  const disconnected = connection !== 'connected';
  const phraseSeatName =
    phraseEvent && snapshot.seats[phraseEvent.seat]?.name ? snapshot.seats[phraseEvent.seat].name! : '玩家';

  let content: React.ReactNode;
  if (snapshot.phase === 'lobby') {
    content = <Lobby />;
  } else if (snapshot.phase === 'settled') {
    content = <Settlement />;
  } else {
    content = <Table />;
  }

  return (
    <>
      {content}
      {disconnected && (
        <ConnectionBanner state={connection === 'closed' ? 'closed' : connection === 'connecting' ? 'connecting' : 'reconnecting'} />
      )}
      {phraseEvent && (
        <PhraseToast
          key={`${phraseEvent.version}-${phraseEvent.seat}-${phraseEvent.at}`}
          seatName={phraseSeatName}
          text={phraseEvent.text}
          emoji={phraseEvent.emoji}
          onDone={clearPhraseEvent}
        />
      )}
      {error && <Toast text={error.message} tone="error" onClose={clearError} />}
    </>
  );
}
