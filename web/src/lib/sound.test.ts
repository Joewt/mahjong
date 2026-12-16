import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetAudioForTests,
  audioModeMeta,
  cycleAudioMode,
  getAudioMode,
  playDiscard,
  playGang,
  playPeng,
  playSelect,
  playWin,
  setAudioMode,
  speak,
  speakTile,
  tileSpeechText,
} from './sound';

function createMockAudioContext() {
  const makeNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const makeParam = () => ({
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });

  const oscSpy = vi.fn(() => ({
    ...makeNode(),
    type: 'sine',
    frequency: makeParam(),
    start: vi.fn(),
    stop: vi.fn(),
  }));

  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate: 44100,
    destination: makeNode(),
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createOscillator: oscSpy,
    createGain: vi.fn(() => ({
      ...makeNode(),
      gain: makeParam(),
    })),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: () => new Float32Array(length),
    })),
    createBufferSource: vi.fn(() => ({
      ...makeNode(),
      buffer: null,
      start: vi.fn(),
      stop: vi.fn(),
    })),
    createBiquadFilter: vi.fn(() => ({
      ...makeNode(),
      type: 'bandpass',
      frequency: makeParam(),
      Q: makeParam(),
    })),
  };

  return { ctx, oscSpy };
}

describe('sound', () => {
  const origAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
  const origSpeech = window.speechSynthesis;
  const origUtterance = window.SpeechSynthesisUtterance;

  beforeEach(() => {
    window.localStorage.clear();
    __resetAudioForTests();
  });

  afterEach(() => {
    __resetAudioForTests();
    (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioContext;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: origSpeech,
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      writable: true,
      value: origUtterance,
    });
    vi.restoreAllMocks();
  });

  it('converts tile indices 0..33 to natural Chinese Mahjong speech text', () => {
    expect(tileSpeechText(0)).toBe('一万');
    expect(tileSpeechText(4)).toBe('五万');
    expect(tileSpeechText(9)).toBe('一条');
    expect(tileSpeechText(17)).toBe('九条');
    expect(tileSpeechText(18)).toBe('一筒');
    expect(tileSpeechText(26)).toBe('九筒');
    expect(tileSpeechText(27)).toBe('东风');
    expect(tileSpeechText(28)).toBe('南风');
    expect(tileSpeechText(29)).toBe('西风');
    expect(tileSpeechText(30)).toBe('北风');
    expect(tileSpeechText(31)).toBe('红中');
    expect(tileSpeechText(32)).toBe('发财');
    expect(tileSpeechText(33)).toBe('白板');
    expect(tileSpeechText(-1)).toBe('');
    expect(tileSpeechText(34)).toBe('');
  });

  it('persists and cycles audioMode through all -> sfx -> mute -> all', () => {
    expect(getAudioMode()).toBe('all');
    expect(audioModeMeta('all').icon).toBe('🔊');

    const m1 = cycleAudioMode('all');
    expect(m1).toBe('sfx');
    expect(getAudioMode()).toBe('sfx');
    expect(audioModeMeta('sfx').icon).toBe('🔔');

    const m2 = cycleAudioMode(m1);
    expect(m2).toBe('mute');
    expect(getAudioMode()).toBe('mute');
    expect(audioModeMeta('mute').icon).toBe('🔇');

    const m3 = cycleAudioMode(m2);
    expect(m3).toBe('all');
    expect(getAudioMode()).toBe('all');
  });

  it('safely no-ops when AudioContext and speechSynthesis are unavailable', () => {
    (window as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    expect(() => {
      playSelect();
      playDiscard();
      playPeng();
      playGang();
      playWin();
      speakTile(31);
      speak('碰');
    }).not.toThrow();
  });

  it('respects audioMode for Web Audio SFX and SpeechSynthesis voice', () => {
    const { ctx, oscSpy } = createMockAudioContext();
    (window as unknown as { AudioContext?: unknown }).AudioContext = function MockAudioContext() {
      return ctx;
    };

    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    const synthMock = {
      speaking: false,
      pending: false,
      speak: speakMock,
      cancel: cancelMock,
      getVoices: () => [{ lang: 'zh-CN', name: 'Tingting' }],
    };
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      writable: true,
      value: synthMock,
    });
    class FakeUtterance {
      text: string;
      lang = '';
      rate = 1;
      pitch = 1;
      volume = 1;
      voice: unknown = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      writable: true,
      value: FakeUtterance,
    });

    // Mode 'all': both Web Audio and speechSynthesis fire without calling cancel when idle
    setAudioMode('all');
    playDiscard();
    speakTile(31);
    expect(oscSpy).toHaveBeenCalled();
    expect(cancelMock).not.toHaveBeenCalled();
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect((speakMock.mock.calls[0]![0] as FakeUtterance).text).toBe('红中');

    // When speech is currently active, cancel precedes the replacement utterance
    synthMock.speaking = true;
    speakTile(4);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(speakMock).toHaveBeenCalledTimes(2);
    synthMock.speaking = false;

    // Mode 'sfx': Web Audio fires, speechSynthesis skipped
    oscSpy.mockClear();
    speakMock.mockClear();
    setAudioMode('sfx');
    playPeng();
    speakTile(4);
    expect(oscSpy).toHaveBeenCalled();
    expect(speakMock).not.toHaveBeenCalled();

    // Mode 'mute': neither fires
    oscSpy.mockClear();
    speakMock.mockClear();
    setAudioMode('mute');
    playWin();
    speak('自摸');
    expect(oscSpy).not.toHaveBeenCalled();
    expect(speakMock).not.toHaveBeenCalled();
  });
});
