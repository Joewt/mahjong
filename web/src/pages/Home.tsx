import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { SoundButton } from '../components/SoundButton';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { TileFace } from '../components/tiles';
import { createRoom, fetchPublicConfig } from '../lib/api';
import type { PublicConfigResponse } from '../lib/protocol';
import { formatDateTime } from '../lib/format';
import { getLastName, getRecentRooms, getToken, removeRecentRoom, setLastName, setToken, type RecentRoom } from '../lib/identity';
import { useRoomStore } from '../stores/roomStore';

const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const HERO_TILES = [0, 8, 31, 32, 33, 13, 22];

function validateName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return '请先给自己起个昵称';
  if ([...name].length > 12) return '昵称限 1-12 个字符';
  return null;
}

export default function Home() {
  const navigate = useNavigate();
  const [name, setName] = useState(() => getLastName());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'create' | 'join' | null>(null);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState<RecentRoom[]>(() => getRecentRooms());
  const [publicCfg, setPublicCfg] = useState<PublicConfigResponse | null>(null);
  const [turnstileActive, setTurnstileActive] = useState(false);
  const [pendingCreate, setPendingCreate] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const creatingRef = useRef(false);
  const closeRoomStore = useRoomStore((s) => s.closeRoom);

  useEffect(() => {
    let alive = true;
    fetchPublicConfig()
      .then((cfg) => {
        if (alive) setPublicCfg(cfg);
      })
      .catch(() => {
        // Non-fatal: keep home page usable even if config request fails
      });
    return () => {
      alive = false;
    };
  }, []);

  const executeCreate = useCallback(
    async (token: string) => {
      if (creatingRef.current) return;
      const nameErr = validateName(name);
      if (nameErr) {
        setError(nameErr);
        setPendingCreate(false);
        return;
      }
      const siteKey =
        publicCfg?.turnstileEnabled !== false ? (publicCfg?.turnstileSiteKey?.trim() ?? '') : '';
      creatingRef.current = true;
      setPendingCreate(false);
      setError('');
      setBusy('create');
      try {
        const res = await createRoom(name.trim(), getToken(), token || undefined);
        setToken(res.token);
        setLastName(name.trim());
        closeRoomStore();
        navigate(`/r/${res.code}`, { state: { name: name.trim(), created: true } });
      } catch (err) {
        setError(err instanceof Error ? err.message : '创建房间失败，请稍后重试');
        if (siteKey) {
          setTurnstileToken('');
          setTurnstileReset((n) => n + 1);
        }
      } finally {
        creatingRef.current = false;
        setBusy(null);
      }
    },
    [closeRoomStore, name, navigate, publicCfg],
  );

  useEffect(() => {
    if (pendingCreate && turnstileToken && !creatingRef.current) {
      void executeCreate(turnstileToken);
    }
  }, [executeCreate, pendingCreate, turnstileToken]);

  const submitCreate = (e: FormEvent) => {
    e.preventDefault();
    const nameErr = validateName(name);
    if (nameErr) {
      setError(nameErr);
      return;
    }
    const siteKey =
      publicCfg?.turnstileEnabled !== false ? (publicCfg?.turnstileSiteKey?.trim() ?? '') : '';
    if (siteKey && !turnstileToken) {
      setError('');
      setTurnstileActive(true);
      setPendingCreate(true);
      return;
    }
    void executeCreate(turnstileToken);
  };

  const submitJoin = (e: FormEvent) => {
    e.preventDefault();
    const nameErr = validateName(name);
    if (nameErr) {
      setError(nameErr);
      return;
    }
    const normalized = code.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(normalized)) {
      setError('请输入 6 位房间码（不含 0、O、1、I）');
      return;
    }
    setError('');
    setLastName(name.trim());
    closeRoomStore();
    navigate(`/r/${normalized}`, { state: { name: name.trim() } });
  };

  const onCodeChange = (value: string) => {
    setCode(value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6));
  };

  return (
    <div className="home">
      <header className="home__nav">
        <Brand />
        <nav className="home__nav-links">
          <SoundButton />
          <Link to="/history" className="nav-link">
            历史战绩
          </Link>
        </nav>
      </header>

      {(publicCfg?.maintenanceMode || (publicCfg?.announcementEnabled && publicCfg.announcement)) && (
        <div className="home__banners">
          {publicCfg.maintenanceMode && (
            <div className="home__banner home__banner--warn" role="status">
              <strong>维护提示：</strong>
              <span>{publicCfg.maintenanceMessage || '系统维护中，暂不可创建新房间'}</span>
            </div>
          )}
          {publicCfg.announcementEnabled && publicCfg.announcement && (
            <div className="home__banner" role="note">
              <strong>系统公告：</strong>
              <span>{publicCfg.announcement}</span>
            </div>
          )}
        </div>
      )}

      <main className="home__main">
        <section className="hero">
          <div className="hero__eyebrow">
            <span className="dot dot--gold" /> 小艳麻将 · 四人好友局
          </div>
          <h1 className="hero__title">
            三缺一？
            <br />
            发个房间码，
            <br />
            <em>马上开局。</em>
          </h1>
          <p className="hero__lead">
            不用下载、不用注册。把链接丢进好友群，输入昵称就能入座；人不够？三档机器人随时补位。
          </p>
          <ul className="hero__points">
            <li>
              <span aria-hidden="true">🔗</span>
              <div>
                <strong>一键邀请</strong>
                <small>6 位房间码 / 分享链接</small>
              </div>
            </li>
            <li>
              <span aria-hidden="true">🤖</span>
              <div>
                <strong>三档机器人</strong>
                <small>简单 · 普通 · 高手</small>
              </div>
            </li>
            <li>
              <span aria-hidden="true">🀄</span>
              <div>
                <strong>自摸定胜负</strong>
                <small>平胡可胡 · 即时杠分</small>
              </div>
            </li>
          </ul>
          <div className="hero__fan" aria-hidden="true">
            {HERO_TILES.map((tile, i) => (
              <span
                key={tile}
                className="hero__fan-tile"
                style={{ '--shift': `${(i - 3) * 43}px`, '--rot': `${(i - 3) * 7}deg`, zIndex: i } as CSSProperties}
              >
                <TileFace tile={tile} />
              </span>
            ))}
          </div>
        </section>

        <section className="entry-card" aria-label="创建或加入房间">
          <div className="entry-card__top">
            <span className="entry-card__seal">开局</span>
            <div>
              <h2>来一局小艳麻将</h2>
              <p>昵称只在牌桌和战绩里展示</p>
            </div>
          </div>

          <label className="field">
            <span className="field__label">你的昵称</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：郑州小王"
              maxLength={24}
              autoComplete="nickname"
              aria-label="昵称"
            />
            <span className="field__hint">1-12 个字符，重名会自动加后缀区分</span>
          </label>

          {error && (
            <div className="form-error" role="alert" data-testid="home-error">
              {error}
            </div>
          )}

          <form onSubmit={submitCreate} className="entry-block">
            {turnstileActive &&
              publicCfg?.turnstileEnabled !== false &&
              publicCfg?.turnstileSiteKey &&
              !publicCfg.maintenanceMode && (
              <TurnstileWidget
                sitekey={publicCfg.turnstileSiteKey}
                action="create_room"
                resetNonce={turnstileReset}
                onToken={setTurnstileToken}
                onLoadError={() => {
                  setPendingCreate(false);
                  setError('人机验证组件加载失败，请稍后重试');
                }}
              />
            )}
            <button
              type="submit"
              className="btn btn--gold btn--xl btn--block"
              disabled={busy !== null || pendingCreate || Boolean(publicCfg?.maintenanceMode)}
              data-testid="create-room"
            >
              {busy === 'create' ? (
                <>
                  <span className="spinner spinner--sm" aria-hidden="true" /> 正在摆桌…
                </>
              ) : pendingCreate ? (
                <>
                  <span className="spinner spinner--sm" aria-hidden="true" /> 正在安全验证…
                </>
              ) : publicCfg?.maintenanceMode ? (
                <>维护中暂不可开房</>
              ) : (
                <>
                  <span aria-hidden="true">🀄</span> 创建房间
                </>
              )}
            </button>
            <p className="entry-block__hint">
              {publicCfg?.maintenanceMode
                ? publicCfg.maintenanceMessage || '系统维护中，进行中的房间可继续完成'
                : '创建后你将成为房主，可邀请好友、调整机器人并开始牌局。'}
            </p>
          </form>

          <div className="entry-divider">
            <span>已有房间码？</span>
          </div>

          <form onSubmit={submitJoin} className="join-row">
            <label className="field field--code">
              <span className="field__label">房间码</span>
              <input
                className="input input--code"
                value={code}
                onChange={(e) => onCodeChange(e.target.value)}
                placeholder="ABC234"
                maxLength={6}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                aria-label="房间码"
                data-testid="join-code"
              />
            </label>
            <button type="submit" className="btn btn--primary btn--lg join-row__btn" disabled={busy !== null} data-testid="join-room">
              加入房间
            </button>
          </form>
          <p className="entry-block__hint">好友发来的邀请链接会自动填好房间码。</p>

          <div className="entry-card__foot">
            <span>🔒 无账号体系</span>
            <span>身份仅保存在本机浏览器</span>
          </div>
        </section>
      </main>

      <section className="recent" aria-label="最近战绩">
        <div className="recent__head">
          <div>
            <h2>最近战绩</h2>
            <p>最近来过的房间会记在这里，随时回看每一局。</p>
          </div>
          <Link to="/history" className="btn btn--ghost btn--sm">
            按房间码查询 →
          </Link>
        </div>
        {recent.length === 0 ? (
          <div className="recent__empty">
            <span aria-hidden="true">🀄</span>
            <p>还没有战绩。创建或加入一个房间，打完第一局就会出现在这里。</p>
          </div>
        ) : (
          <div className="recent__grid">
            {recent.map((r) => (
              <div key={r.code} className="recent-card">
                <div className="recent-card__main">
                  <span className="recent-card__label">房间码</span>
                  <strong className="recent-card__code">{r.code}</strong>
                  <span className="recent-card__time">{formatDateTime(new Date(r.lastSeenAt).toISOString())}</span>
                </div>
                <div className="recent-card__actions">
                  <button type="button" className="btn btn--primary btn--sm" onClick={() => navigate(`/r/${r.code}`)}>
                    进入房间
                  </button>
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => navigate(`/history?room=${r.code}`)}>
                    看战绩
                  </button>
                  <button
                    type="button"
                    className="icon-btn recent-card__remove"
                    aria-label={`移除 ${r.code}`}
                    title="从最近列表移除"
                    onClick={() => setRecent(removeRecentRoom(r.code))}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <footer className="home__footer">
        <span>小艳麻将 · 邀请好友 + 机器人</span>
        <span>136 张牌 · 自摸胡 · 平胡 1 番起 · 即时杠分</span>
      </footer>
    </div>
  );
}
