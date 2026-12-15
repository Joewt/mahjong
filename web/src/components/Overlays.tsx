import { useEffect, type ReactNode } from 'react';

export function Toast({
  text,
  tone = 'info',
  onClose,
}: {
  text: string;
  tone?: 'info' | 'success' | 'warn' | 'error';
  onClose?: () => void;
}) {
  return (
    <div className={`toast toast--${tone}`} role="alert" data-testid="toast">
      <span>{text}</span>
      {onClose && (
        <button type="button" className="toast__close" onClick={onClose} aria-label="关闭提示">
          ✕
        </button>
      )}
    </div>
  );
}

export function ConnectionBanner({ state }: { state: 'connecting' | 'reconnecting' | 'closed' }) {
  const text =
    state === 'closed'
      ? '连接已断开'
      : state === 'reconnecting'
        ? '连接中断，正在重连…'
        : '正在连接房间…';
  return (
    <div className={`conn-banner conn-banner--${state}`} role="status" aria-live="polite">
      <span className="spinner spinner--sm" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

export function PhraseToast({
  seatName,
  text,
  emoji,
  onDone,
  durationMs = 2800,
}: {
  seatName: string;
  text: string;
  emoji: string;
  onDone: () => void;
  durationMs?: number;
}) {
  useEffect(() => {
    const id = window.setTimeout(onDone, durationMs);
    return () => window.clearTimeout(id);
  }, [onDone, durationMs]);
  return (
    <div className="phrase-toast" role="status" aria-live="polite" data-testid="phrase-toast">
      <span className="phrase-toast__avatar" aria-hidden="true">
        {seatName.slice(0, 1)}
      </span>
      <div className="phrase-toast__bubble">
        <span className="phrase-toast__name">{seatName}</span>
        <span className="phrase-toast__text">
          <span aria-hidden="true">{emoji}</span> {text}
        </span>
      </div>
    </div>
  );
}

export interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel = '取消',
  tone = 'primary',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="modal__title">{title}</h2>
        <div className="modal__body">{message}</div>
        <div className="modal__actions">
          <button type="button" className="btn btn--secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === 'danger' ? 'btn--danger' : 'btn--primary'}`}
            onClick={onConfirm}
            data-testid="confirm-dialog-confirm"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
