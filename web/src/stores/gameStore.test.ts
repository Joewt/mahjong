import { beforeEach, describe, expect, it } from 'vitest';
import { nextTapSelection, useGameStore } from './gameStore';

const initial = useGameStore.getState();

beforeEach(() => {
  useGameStore.setState({ ...initial, selectedTile: null, sortMode: 'asc', dismissedRound: null, toast: null, phraseBubble: null, lobbyConfirmEnd: false });
});

describe('gameStore', () => {
  it('selects and clears a tile', () => {
    useGameStore.getState().selectTile(12);
    expect(useGameStore.getState().selectedTile).toBe(12);
    useGameStore.getState().selectTile(null);
    expect(useGameStore.getState().selectedTile).toBeNull();
  });

  it('implements the two-tap confirmation rule', () => {
    expect(nextTapSelection(null, 5)).toEqual({ selected: 5, confirm: false });
    expect(nextTapSelection(5, 7)).toEqual({ selected: 7, confirm: false });
    expect(nextTapSelection(5, 5)).toEqual({ selected: 5, confirm: true });
    expect(nextTapSelection(0, 0)).toEqual({ selected: 0, confirm: true });
  });

  it('toggles hand sorting and clears the current selection', () => {
    useGameStore.getState().selectTile(3);
    expect(useGameStore.getState().sortMode).toBe('asc');
    useGameStore.getState().toggleSort();
    expect(useGameStore.getState().sortMode).toBe('desc');
    expect(useGameStore.getState().selectedTile).toBeNull();
    useGameStore.getState().toggleSort();
    expect(useGameStore.getState().sortMode).toBe('asc');
  });

  it('tracks round result dismissal and resets for a new round', () => {
    useGameStore.getState().selectTile(8);
    useGameStore.getState().dismissRound(2);
    expect(useGameStore.getState().dismissedRound).toBe(2);
    expect(useGameStore.getState().selectedTile).toBeNull();
    useGameStore.getState().resetForNewRound();
    expect(useGameStore.getState().selectedTile).toBeNull();
  });

  it('shows toast messages with unique ids and clears them', () => {
    useGameStore.getState().showToast('已复制邀请链接', 'success');
    const first = useGameStore.getState().toast;
    expect(first?.text).toBe('已复制邀请链接');
    expect(first?.tone).toBe('success');
    useGameStore.getState().showToast('出牌失败', 'error');
    const second = useGameStore.getState().toast;
    expect(second?.tone).toBe('error');
    expect(second?.id).not.toBe(first?.id);
    useGameStore.getState().clearToast();
    expect(useGameStore.getState().toast).toBeNull();
  });

  it('only clears a phrase bubble matching its key', () => {
    useGameStore.getState().showPhraseBubble({ key: '1-2-3', seat: 1, text: '快点啦', emoji: '⚡' });
    useGameStore.getState().clearPhraseBubble('other');
    expect(useGameStore.getState().phraseBubble?.text).toBe('快点啦');
    useGameStore.getState().clearPhraseBubble('1-2-3');
    expect(useGameStore.getState().phraseBubble).toBeNull();
  });
});
