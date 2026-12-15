import { memo } from 'react';
import { HONOR_NAMES, tileLabel } from '../../lib/tiles';

const FONT = "'STKaiti','KaiTi','Kaiti SC','Songti SC','Noto Serif CJK SC','SimSun',serif";
const RANK_NAMES = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const NAVY = '#1c2d4f';
const RED = '#b3261e';
const GREEN = '#1c7c54';
const BLUE = '#2457a6';
const DOT_BLUE = '#2457a6';
const DOT_GREEN = '#1f8a5b';
const DOT_RED = '#c7472f';
const DOT_GOLD = '#c58b1e';

interface TiaoStick {
  x: number;
  y: number;
  color?: string;
}

const TIAO_LAYOUTS: Record<number, TiaoStick[]> = {
  2: [
    { x: 32, y: 27 },
    { x: 32, y: 55, color: DOT_RED },
  ],
  3: [
    { x: 20, y: 27 },
    { x: 44, y: 27 },
    { x: 32, y: 55, color: DOT_RED },
  ],
  4: [
    { x: 22, y: 27 },
    { x: 42, y: 27 },
    { x: 22, y: 55, color: DOT_RED },
    { x: 42, y: 55, color: DOT_RED },
  ],
  5: [
    { x: 19, y: 24 },
    { x: 45, y: 24 },
    { x: 32, y: 41, color: DOT_RED },
    { x: 19, y: 58 },
    { x: 45, y: 58 },
  ],
  6: [
    { x: 18, y: 27 },
    { x: 32, y: 27, color: DOT_RED },
    { x: 46, y: 27 },
    { x: 18, y: 56, color: DOT_RED },
    { x: 32, y: 56 },
    { x: 46, y: 56, color: DOT_RED },
  ],
  7: [
    { x: 32, y: 18, color: DOT_RED },
    { x: 17, y: 39 },
    { x: 32, y: 39 },
    { x: 47, y: 39, color: DOT_RED },
    { x: 17, y: 61, color: DOT_RED },
    { x: 32, y: 61 },
    { x: 47, y: 61, color: DOT_RED },
  ],
  8: [
    { x: 16, y: 26 },
    { x: 26.5, y: 26, color: DOT_RED },
    { x: 37.5, y: 26 },
    { x: 48, y: 26, color: DOT_RED },
    { x: 16, y: 55, color: DOT_RED },
    { x: 26.5, y: 55 },
    { x: 37.5, y: 55, color: DOT_RED },
    { x: 48, y: 55 },
  ],
  9: [
    { x: 16, y: 23 },
    { x: 32, y: 23 },
    { x: 48, y: 23 },
    { x: 16, y: 44, color: DOT_RED },
    { x: 32, y: 44, color: DOT_RED },
    { x: 48, y: 44, color: DOT_RED },
    { x: 16, y: 64, color: DOT_RED },
    { x: 32, y: 64, color: DOT_RED },
    { x: 48, y: 64, color: DOT_RED },
  ],
};

interface TongDot {
  x: number;
  y: number;
  color: string;
  r?: number;
}

function tongLayout(n: number): TongDot[] {
  switch (n) {
    case 2:
      return [
        { x: 32, y: 27, color: DOT_BLUE, r: 8.6 },
        { x: 32, y: 55, color: DOT_GREEN, r: 8.6 },
      ];
    case 3:
      return [
        { x: 20, y: 24, color: DOT_BLUE, r: 7.6 },
        { x: 32, y: 44, color: DOT_GREEN, r: 7.6 },
        { x: 44, y: 64, color: DOT_RED, r: 7.6 },
      ];
    case 4:
      return [
        { x: 21, y: 27, color: DOT_BLUE, r: 8 },
        { x: 43, y: 27, color: DOT_GREEN, r: 8 },
        { x: 21, y: 57, color: DOT_GREEN, r: 8 },
        { x: 43, y: 57, color: DOT_BLUE, r: 8 },
      ];
    case 5:
      return [
        { x: 19, y: 24, color: DOT_BLUE, r: 7.4 },
        { x: 45, y: 24, color: DOT_GREEN, r: 7.4 },
        { x: 32, y: 41.5, color: DOT_RED, r: 8.2 },
        { x: 19, y: 59, color: DOT_GREEN, r: 7.4 },
        { x: 45, y: 59, color: DOT_BLUE, r: 7.4 },
      ];
    case 6:
      return [
        { x: 16, y: 29, color: DOT_BLUE, r: 7.1 },
        { x: 32, y: 29, color: DOT_BLUE, r: 7.1 },
        { x: 48, y: 29, color: DOT_BLUE, r: 7.1 },
        { x: 16, y: 56, color: DOT_RED, r: 7.1 },
        { x: 32, y: 56, color: DOT_RED, r: 7.1 },
        { x: 48, y: 56, color: DOT_RED, r: 7.1 },
      ];
    case 7:
      return [
        { x: 32, y: 18, color: DOT_RED, r: 6.3 },
        { x: 16, y: 37, color: DOT_BLUE, r: 6.4 },
        { x: 32, y: 37, color: DOT_GREEN, r: 6.4 },
        { x: 48, y: 37, color: DOT_BLUE, r: 6.4 },
        { x: 16, y: 62, color: DOT_GREEN, r: 6.4 },
        { x: 32, y: 62, color: DOT_RED, r: 6.4 },
        { x: 48, y: 62, color: DOT_GOLD, r: 6.4 },
      ];
    case 8:
      return [
        { x: 23, y: 20, color: DOT_BLUE, r: 5.5 },
        { x: 41, y: 20, color: DOT_BLUE, r: 5.5 },
        { x: 23, y: 35.5, color: DOT_GREEN, r: 5.5 },
        { x: 41, y: 35.5, color: DOT_GREEN, r: 5.5 },
        { x: 23, y: 51, color: DOT_BLUE, r: 5.5 },
        { x: 41, y: 51, color: DOT_BLUE, r: 5.5 },
        { x: 23, y: 66.5, color: DOT_RED, r: 5.5 },
        { x: 41, y: 66.5, color: DOT_RED, r: 5.5 },
      ];
    default: // 9
      return [
        { x: 16, y: 22, color: DOT_BLUE, r: 6.2 },
        { x: 32, y: 22, color: DOT_BLUE, r: 6.2 },
        { x: 48, y: 22, color: DOT_BLUE, r: 6.2 },
        { x: 16, y: 43, color: DOT_RED, r: 6.2 },
        { x: 32, y: 43, color: DOT_RED, r: 6.2 },
        { x: 48, y: 43, color: DOT_RED, r: 6.2 },
        { x: 16, y: 64, color: DOT_GREEN, r: 6.2 },
        { x: 32, y: 64, color: DOT_GREEN, r: 6.2 },
        { x: 48, y: 64, color: DOT_GREEN, r: 6.2 },
      ];
  }
}

function Dot({ x, y, r, color }: { x: number; y: number; r: number; color: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle r={r} fill={color} />
      <circle r={r * 0.86} fill="none" stroke="#fff8e7" strokeWidth={Math.max(0.7, r * 0.11)} opacity={0.55} />
      <circle r={r * 0.63} fill="#fffdf4" />
      <circle r={r * 0.34} fill={color} />
      <circle cx={-r * 0.2} cy={-r * 0.22} r={r * 0.13} fill="#ffffff" opacity={0.8} />
    </g>
  );
}

function Stick({ x, y, color = DOT_GREEN, scale = 1 }: TiaoStick & { scale?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <rect x={-2.7} y={-9} width={5.4} height={18} rx={2.7} fill={color} />
      <rect x={-2.7} y={-9} width={5.4} height={3.6} rx={1.8} fill="#f8ecd2" opacity={0.9} />
      <rect x={-2.7} y={5.4} width={5.4} height={3.6} rx={1.8} fill="#f8ecd2" opacity={0.9} />
      <rect x={-0.9} y={-4.2} width={1.8} height={8.4} rx={0.9} fill="#ffffff" opacity={0.3} />
      <circle cx={0} cy={-6.2} r={0.8} fill={color} opacity={0.55} />
      <circle cx={0} cy={6.2} r={0.8} fill={color} opacity={0.55} />
    </g>
  );
}

function BirdOne() {
  return (
    <g>
      {/* tail feathers */}
      <path d="M32 66 C27 72 21 77 16 80 C23 81 29 77 32 72 C35 78 41 82 48 82 C42 76 37 71 32 66 Z" fill={RED} />
      <path d="M32 68 C31 73 30 77 29 81" stroke="#e8a23a" strokeWidth={1.3} fill="none" strokeLinecap="round" opacity={0.8} />
      {/* body */}
      <ellipse cx="32" cy="49" rx="10.5" ry="15" fill={GREEN} />
      <ellipse cx="34.5" cy="49" rx="5.3" ry="10" fill="#56b58a" opacity={0.85} />
      {/* wing */}
      <path d="M24 45 C21 49 22 55 25 59" stroke="#126b46" strokeWidth={2.4} fill="none" strokeLinecap="round" />
      <path d="M25 41 C29 44 36 44 40 40" stroke="#b9e3cd" strokeWidth={1.3} fill="none" strokeLinecap="round" opacity={0.85} />
      {/* head */}
      <circle cx="32" cy="29" r="7.2" fill={GREEN} />
      <path d="M32 14 C29.5 18 30 22 32 25 C34.5 22 35 18 32 14 Z" fill={RED} />
      <path d="M31 16 C30 19 31 21 32 23" stroke="#f5c35b" strokeWidth={0.7} fill="none" />
      {/* beak */}
      <path d="M38.8 28.6 L47 31 L38.8 34.4 Z" fill="#e0a526" />
      <path d="M39 31 L46 31" stroke="#9b6a12" strokeWidth={0.7} />
      {/* eye */}
      <circle cx="34.6" cy="27.6" r="1.7" fill="#fffdf5" />
      <circle cx="35" cy="27.6" r="0.8" fill="#17261f" />
    </g>
  );
}

function faceContent(tile: number) {
  const suit = Math.floor(tile / 9);
  if (tile >= 27) {
    const idx = tile - 27;
    const honor = HONOR_NAMES[idx];
    if (idx === 6) {
      // 白板: blue framed panel with the character 白.
      return (
        <g>
          <rect x="13" y="17" width="38" height="48" rx="5" fill="none" stroke={BLUE} strokeWidth="3" />
          <rect x="18" y="22" width="28" height="38" rx="2.5" fill="none" stroke={BLUE} strokeWidth="1.4" opacity="0.85" />
          <text
            x="32"
            y="42"
            textAnchor="middle"
            dominantBaseline="central"
            fontFamily={FONT}
            fontSize="25"
            fontWeight="700"
            fill={BLUE}
          >
            白
          </text>
        </g>
      );
    }
    const color = idx === 4 ? RED : idx === 5 ? GREEN : NAVY;
    return (
      <g>
        <text
          x="32"
          y="43"
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily={FONT}
          fontSize="44"
          fontWeight="700"
          fill={color}
        >
          {honor}
        </text>
        <circle cx="15" cy="61" r="1.4" fill={color} opacity="0.35" />
        <circle cx="49" cy="61" r="1.4" fill={color} opacity="0.35" />
      </g>
    );
  }
  if (suit === 0) {
    return (
      <g>
        <text
          x="32"
          y="26"
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily={FONT}
          fontSize="27"
          fontWeight="700"
          fill={NAVY}
        >
          {RANK_NAMES[tile % 9]}
        </text>
        <text
          x="32"
          y="57"
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily={FONT}
          fontSize="29"
          fontWeight="700"
          fill={RED}
        >
          萬
        </text>
      </g>
    );
  }
  if (suit === 1) {
    const n = (tile % 9) + 1;
    if (n === 1) return <BirdOne />;
    const sticks = TIAO_LAYOUTS[n] ?? [];
    const compact = n === 8 || n === 9;
    return (
      <g>
        {sticks.map((s, i) => (
          <Stick key={i} {...s} scale={n === 8 ? 0.86 : compact ? 0.86 : 1} />
        ))}
      </g>
    );
  }
  // dots (筒)
  const n = (tile % 9) + 1;
  if (n === 1) {
    return (
      <g transform="translate(32 42.5)">
        <circle r="15.5" fill={BLUE} />
        <circle r="13.2" fill="none" stroke="#fff8e7" strokeWidth="1.3" opacity="0.6" />
        <circle r="10.5" fill="#fffdf4" />
        <circle r="7.4" fill={BLUE} />
        <circle r="3.4" fill={DOT_RED} />
        <circle cx="-4.8" cy="-5.2" r="1.7" fill="#ffffff" opacity="0.8" />
      </g>
    );
  }
  return (
    <g>
      {tongLayout(n).map((d, i) => (
        <Dot key={i} {...d} r={d.r ?? 6.5} />
      ))}
    </g>
  );
}

export interface TileFaceProps {
  tile: number;
  className?: string;
}

/**
 * Hand-drawn SVG mahjong tile face for all 34 tile kinds (no image assets).
 * The viewBox is 64x88; CSS controls the rendered size.
 */
export const TileFace = memo(function TileFace({ tile, className }: TileFaceProps) {
  const label = tileLabel(tile);
  const suitClass = tile >= 27 ? 'honor' : ['wan', 'tiao', 'tong'][Math.floor(tile / 9)];
  return (
    <svg
      viewBox="0 0 64 88"
      className={`tile-svg tile-face tile-face--${suitClass}${className ? ` ${className}` : ''}`}
      role="img"
      aria-label={label}
      data-tile={tile}
      data-suit={suitClass}
      focusable="false"
    >
      <title>{label}</title>
      {/* tile body edge */}
      <rect x="1" y="1" width="62" height="85" rx="9" fill="#c8b68c" />
      <rect x="1" y="0" width="62" height="83" rx="9" fill="#f7efdc" stroke="#c4b083" strokeWidth="1.2" />
      {/* face */}
      <rect x="4.2" y="3.2" width="55.6" height="76" rx="6.4" fill="#fffdf6" stroke="#e9dfc7" strokeWidth="0.9" />
      <rect x="6" y="5" width="52" height="2" rx="1" fill="#ffffff" opacity="0.7" />
      {faceContent(tile)}
    </svg>
  );
});
