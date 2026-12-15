import { useEffect, useState } from 'react';
import type { PhraseView } from '../../lib/protocol';
import { PHRASES } from '../../lib/phrases';

export interface QuickPhraseProps {
  open: boolean;
  onClose: () => void;
  onSend: (id: string) => void;
  disabled?: boolean;
  phrases?: PhraseView[];
}

const CLIENT_COOLDOWN_MS = 1800;

/** Fixed quick-phrase picker. No free text chat exists by design. */
export function QuickPhrase({ open, onClose, onSend, disabled = false, phrases = PHRASES }: QuickPhraseProps) {
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 150);
    return () => window.clearInterval(id);
  }, [open, cooldownUntil]);

  if (!open) return null;
  const cooling = now < cooldownUntil;
  const send = (id: string) => {
    if (disabled || cooling) return;
    setCooldownUntil(Date.now() + CLIENT_COOLDOWN_MS);
    onSend(id);
  };

  return (
    <>
      <div className="phrase-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="phrase-panel" role="dialog" aria-label="快捷短语" data-testid="phrase-panel">
        <div className="phrase-panel__head">
          <div>
            <strong>快捷短语</strong>
            <span>全桌广播 · 2 秒冷却</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭快捷短语">
            ✕
          </button>
        </div>
        <div className="phrase-panel__grid">
          {phrases.map((p) => (
            <button
              key={p.id}
              type="button"
              className="phrase-btn"
              data-phrase={p.id}
              disabled={disabled || cooling}
              onClick={() => send(p.id)}
            >
              <span className="phrase-btn__emoji" aria-hidden="true">
                {p.emoji}
              </span>
              <span>{p.text}</span>
            </button>
          ))}
        </div>
        {cooling && <div className="phrase-panel__cooling">稍等片刻再发下一条…</div>}
      </div>
    </>
  );
}
