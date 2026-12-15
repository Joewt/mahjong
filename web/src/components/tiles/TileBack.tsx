import { memo } from 'react';

export interface TileBackProps {
  className?: string;
  /** Small label for screen readers, e.g. "对家手牌". */
  label?: string;
}

/**
 * Unified hand-drawn tile back used for opponents' concealed hands and
 * undeclared sides of concealed kongs.
 */
export const TileBack = memo(function TileBack({ className, label = '麻将牌背' }: TileBackProps) {
  return (
    <svg
      viewBox="0 0 64 88"
      className={`tile-svg tile-back${className ? ` ${className}` : ''}`}
      role="img"
      aria-label={label}
      focusable="false"
    >
      <rect x="1" y="1" width="62" height="85" rx="9" fill="#0a3b37" />
      <rect x="1" y="0" width="62" height="83" rx="9" fill="#0f625c" stroke="#0a3d39" strokeWidth="1.2" />
      <rect x="4.2" y="3.2" width="55.6" height="76" rx="6.4" fill="#0d5853" stroke="#e6cf9a" strokeWidth="1" opacity="0.95" />
      {/* geometric lattice */}
      <g stroke="#e6cf9a" strokeWidth="0.9" fill="none" opacity="0.55">
        <path d="M11 14 H53 V69 H11 Z" />
        <path d="M32 12 L54 42 L32 72 L10 42 Z" />
        <path d="M32 23 L44 42 L32 61 L20 42 Z" />
        <path d="M17 25 L47 59 M47 25 L17 59" opacity="0.5" />
      </g>
      <g fill="#e6cf9a" opacity="0.8">
        <circle cx="32" cy="42" r="4.2" />
        <circle cx="32" cy="24" r="1.5" />
        <circle cx="32" cy="60" r="1.5" />
        <circle cx="18" cy="42" r="1.5" />
        <circle cx="46" cy="42" r="1.5" />
      </g>
      <circle cx="32" cy="42" r="1.7" fill="#0f625c" />
      <rect x="6" y="6" width="52" height="2" rx="1" fill="#ffffff" opacity="0.12" />
    </svg>
  );
});
