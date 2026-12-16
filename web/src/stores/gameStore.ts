import { create } from 'zustand';
import {
  type AudioMode,
  cycleAudioMode as nextAudioMode,
  getAudioMode,
  playSelect,
  unlockAudio,
} from '../lib/sound';

export type SortMode = 'asc' | 'desc';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warn' | 'error';
}

export interface PhraseBubble {
  key: string;
  seat: number;
  text: string;
  emoji: string;
}

export interface GameStore {
  selectedTile: number | null;
  sortMode: SortMode;
  dismissedRound: number | null;
  toast: Toast | null;
  phraseBubble: PhraseBubble | null;
  lobbyConfirmEnd: boolean;
  audioMode: AudioMode;

  selectTile: (tile: number | null) => void;
  toggleSort: () => void;
  dismissRound: (roundNo: number) => void;
  showToast: (text: string, tone?: Toast['tone']) => void;
  clearToast: () => void;
  showPhraseBubble: (bubble: PhraseBubble) => void;
  clearPhraseBubble: (key?: string) => void;
  setLobbyConfirmEnd: (open: boolean) => void;
  cycleAudioMode: () => AudioMode;
  resetForNewRound: () => void;
}

let toastSeq = 0;

export const useGameStore = create<GameStore>((set, get) => ({
  selectedTile: null,
  sortMode: 'asc',
  dismissedRound: null,
  toast: null,
  phraseBubble: null,
  lobbyConfirmEnd: false,
  audioMode: getAudioMode(),

  selectTile: (tile) => set({ selectedTile: tile }),
  toggleSort: () => set((s) => ({ sortMode: s.sortMode === 'asc' ? 'desc' : 'asc', selectedTile: null })),
  dismissRound: (roundNo) => set({ dismissedRound: roundNo, selectedTile: null }),
  showToast: (text, tone = 'info') => {
    toastSeq += 1;
    set({ toast: { id: toastSeq, text, tone } });
  },
  clearToast: () => set({ toast: null }),
  showPhraseBubble: (bubble) => set({ phraseBubble: bubble }),
  clearPhraseBubble: (key) =>
    set((s) => (!key || s.phraseBubble?.key === key ? { phraseBubble: null } : s)),
  setLobbyConfirmEnd: (open) => set({ lobbyConfirmEnd: open }),
  cycleAudioMode: () => {
    unlockAudio();
    const next = nextAudioMode(get().audioMode);
    set({ audioMode: next });
    if (next !== 'mute') {
      playSelect();
    }
    return next;
  },
  resetForNewRound: () => set({ selectedTile: null }),
}));

/** Pure decision helper for the two-tap discard interaction. */
export function nextTapSelection(
  current: number | null,
  clicked: number,
): { selected: number | null; confirm: boolean } {
  if (current === clicked) return { selected: current, confirm: true };
  return { selected: clicked, confirm: false };
}
