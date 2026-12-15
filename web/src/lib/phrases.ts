import type { BotLevel, PhraseView } from './protocol';

// Kept in sync with internal/protocol/phrases.go. The server is authoritative;
// this list lets the UI render immediately and is refreshed from /api/phrases.
export const PHRASES: PhraseView[] = [
  { id: 'speed_up', text: '快点啦', emoji: '⚡' },
  { id: 'nice', text: '打得好', emoji: '👍' },
  { id: 'haha', text: '哈哈哈', emoji: '😂' },
  { id: 'sorry', text: '不好意思', emoji: '🙏' },
  { id: 'think', text: '让我想想', emoji: '🤔' },
  { id: 'lucky', text: '好运来', emoji: '🍀' },
];

export function phraseById(id: string): PhraseView | undefined {
  return PHRASES.find((p) => p.id === id);
}

export const BOT_LEVELS: { value: BotLevel; label: string; hint: string }[] = [
  { value: 'easy', label: '简单', hint: '轻松陪练，随机出牌' },
  { value: 'normal', label: '普通', hint: '牌效启发，稳健补位' },
  { value: 'hard', label: '高手', hint: '向听 + 进张，算牌更细' },
];

export function botLevelLabel(level?: string): string {
  switch (level) {
    case 'easy':
      return '简单';
    case 'normal':
      return '普通';
    case 'hard':
      return '高手';
    default:
      return level || '';
  }
}

export function phaseLabel(phase: string): string {
  switch (phase) {
    case 'lobby':
      return '大厅';
    case 'playing':
      return '对局中';
    case 'round_end':
      return '本局结束';
    case 'settled':
      return '已结算';
    default:
      return '';
  }
}
