import { Link } from 'react-router-dom';

export function Brand({ compact = false, to = '/' }: { compact?: boolean; to?: string }) {
  return (
    <Link to={to} className={`brand${compact ? ' brand--compact' : ''}`} aria-label="河南麻将 首页">
      <span className="brand__seal" aria-hidden="true">
        豫
      </span>
      <span className="brand__text">
        <strong>河南麻将</strong>
        {!compact && <small>约上好友 · 自摸定胜负</small>}
      </span>
    </Link>
  );
}
