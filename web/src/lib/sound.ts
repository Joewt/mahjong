// Zero-asset Mahjong audio engine: Web Audio API synthesized tile/table SFX
// paired with Web Speech API Chinese voice announcements ("五万", "碰", "自摸").

export type AudioMode = 'all' | 'sfx' | 'mute';

const AUDIO_MODE_KEY = 'mahjong.audioMode';
const MODE_ORDER: readonly AudioMode[] = ['all', 'sfx', 'mute'];

const RANK_SPEECH = ['一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;
const SUIT_SPEECH = ['万', '条', '筒'] as const;
const HONOR_SPEECH = ['东风', '南风', '西风', '北风', '红中', '发财', '白板'] as const;

export interface AudioModeMeta {
  icon: string;
  label: string;
  shortLabel: string;
  toast: string;
}

const MODE_META: Record<AudioMode, AudioModeMeta> = {
  all: {
    icon: '🔊',
    label: '音效+报牌',
    shortLabel: '声音',
    toast: '已开启：音效 + 语音报牌',
  },
  sfx: {
    icon: '🔔',
    label: '仅音效',
    shortLabel: '音效',
    toast: '已切换：仅牌桌音效（关闭语音）',
  },
  mute: {
    icon: '🔇',
    label: '已静音',
    shortLabel: '静音',
    toast: '已静音',
  },
};

export function audioModeMeta(mode: AudioMode): AudioModeMeta {
  return MODE_META[mode];
}

export function getAudioMode(): AudioMode {
  try {
    const raw = window.localStorage.getItem(AUDIO_MODE_KEY);
    if (raw === 'all' || raw === 'sfx' || raw === 'mute') return raw;
  } catch {
    // ignore storage restrictions
  }
  return 'all';
}

export function setAudioMode(mode: AudioMode): void {
  try {
    window.localStorage.setItem(AUDIO_MODE_KEY, mode);
  } catch {
    // ignore
  }
  if (mode !== 'all') {
    stopSpeech();
  }
}

export function cycleAudioMode(current: AudioMode): AudioMode {
  const idx = MODE_ORDER.indexOf(current);
  const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length]!;
  setAudioMode(next);
  return next;
}

export function tileSpeechText(tile: number): string {
  if (!Number.isInteger(tile) || tile < 0 || tile > 33) return '';
  if (tile >= 27) return HONOR_SPEECH[tile - 27] ?? '';
  const rank = RANK_SPEECH[tile % 9] ?? '';
  const suit = SUIT_SPEECH[Math.floor(tile / 9)] ?? '';
  return `${rank}${suit}`;
}

// ---- Web Audio Context & unlock ----

type AudioCtxCtor = typeof AudioContext;

let sharedCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;
let unlockInstalled = false;

function getAudioContextCtor(): AudioCtxCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioCtxCtor;
    webkitAudioContext?: AudioCtxCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function getContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    try {
      sharedCtx = new Ctor();
      noiseBuffer = null;
    } catch {
      return null;
    }
  }
  return sharedCtx;
}

export function unlockAudio(): void {
  const ctx = getContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    try {
      void ctx.resume();
    } catch {
      // ignore
    }
  }
}

export function installAudioUnlock(): void {
  if (typeof window === 'undefined' || unlockInstalled) return;
  unlockInstalled = true;
  const onFirstGesture = () => {
    unlockAudio();
    if (sharedCtx && sharedCtx.state === 'running') {
      window.removeEventListener('pointerdown', onFirstGesture, true);
      window.removeEventListener('keydown', onFirstGesture, true);
    }
  };
  window.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
  window.addEventListener('keydown', onFirstGesture, { capture: true, passive: true });
}

/** Test helper: reset cached AudioContext singleton between unit test suites. */
export function __resetAudioForTests(): void {
  if (sharedCtx && typeof sharedCtx.close === 'function') {
    try {
      void sharedCtx.close();
    } catch {
      // ignore
    }
  }
  sharedCtx = null;
  noiseBuffer = null;
  unlockInstalled = false;
}

function sfxEnabled(): boolean {
  return getAudioMode() !== 'mute';
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  if (typeof ctx.createBuffer !== 'function') return null;
  const len = Math.floor(ctx.sampleRate * 0.2);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buf;
  return buf;
}

function playTone(
  ctx: AudioContext,
  opts: {
    type?: OscillatorType;
    freqStart: number;
    freqEnd?: number;
    startOffset?: number;
    duration: number;
    gain: number;
  },
): void {
  const start = ctx.currentTime + (opts.startOffset ?? 0);
  const stop = start + opts.duration;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = opts.type ?? 'triangle';
  osc.frequency.setValueAtTime(opts.freqStart, start);
  if (opts.freqEnd !== undefined && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), stop);
  }
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(opts.gain, start + Math.min(0.008, opts.duration * 0.25));
  amp.gain.exponentialRampToValueAtTime(0.0001, stop);

  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(start);
  osc.stop(stop + 0.01);
}

function playNoiseBurst(
  ctx: AudioContext,
  opts: {
    filterFreq: number;
    q?: number;
    startOffset?: number;
    duration: number;
    gain: number;
  },
): void {
  const buf = getNoiseBuffer(ctx);
  if (!buf || typeof ctx.createBufferSource !== 'function') return;
  const start = ctx.currentTime + (opts.startOffset ?? 0);
  const stop = start + opts.duration;
  const src = ctx.createBufferSource();
  src.buffer = buf;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(opts.filterFreq, start);
  filter.Q.setValueAtTime(opts.q ?? 1.8, start);

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(opts.gain, start + 0.004);
  amp.gain.exponentialRampToValueAtTime(0.0001, stop);

  src.connect(filter);
  filter.connect(amp);
  amp.connect(ctx.destination);
  src.start(start);
  src.stop(stop + 0.01);
}

function withActiveCtx(fn: (ctx: AudioContext) => void): void {
  if (!sfxEnabled()) return;
  const ctx = getContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    try {
      void ctx.resume();
    } catch {
      // ignore
    }
  }
  try {
    fn(ctx);
  } catch {
    // ignore Web Audio failure
  }
}

// ---- Synthesized Mahjong SFX ----

/** Crisp jade tile tap on selection / sort. */
export function playSelect(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'sine', freqStart: 1280, freqEnd: 880, duration: 0.038, gain: 0.08 });
    playNoiseBurst(ctx, { filterFreq: 3200, q: 2.5, duration: 0.02, gain: 0.04 });
  });
}

/** Soft draw slide sound. */
export function playDraw(): void {
  withActiveCtx((ctx) => {
    playNoiseBurst(ctx, { filterFreq: 1600, q: 1.2, duration: 0.055, gain: 0.07 });
    playTone(ctx, { type: 'sine', freqStart: 420, freqEnd: 560, duration: 0.055, gain: 0.05 });
  });
}

/** Solid Mahjong tile slap onto the felt table. */
export function playDiscard(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'triangle', freqStart: 360, freqEnd: 125, duration: 0.075, gain: 0.19 });
    playTone(ctx, { type: 'sine', freqStart: 1450, freqEnd: 740, duration: 0.032, gain: 0.09 });
    playNoiseBurst(ctx, { filterFreq: 2200, q: 1.6, duration: 0.045, gain: 0.14 });
  });
}

/** Double clack + bright accent for Peng. */
export function playPeng(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'triangle', freqStart: 480, freqEnd: 180, startOffset: 0, duration: 0.065, gain: 0.18 });
    playTone(ctx, { type: 'triangle', freqStart: 620, freqEnd: 240, startOffset: 0.065, duration: 0.075, gain: 0.2 });
    playNoiseBurst(ctx, { filterFreq: 2600, q: 2, startOffset: 0.065, duration: 0.04, gain: 0.12 });
  });
}

/** Authoritative multi-hit resonance for Kong (Ming/An/Bu). */
export function playGang(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'triangle', freqStart: 392, freqEnd: 196, startOffset: 0, duration: 0.08, gain: 0.2 });
    playTone(ctx, { type: 'triangle', freqStart: 523.25, freqEnd: 261.6, startOffset: 0.065, duration: 0.08, gain: 0.2 });
    playTone(ctx, { type: 'sawtooth', freqStart: 783.99, freqEnd: 523.25, startOffset: 0.13, duration: 0.16, gain: 0.1 });
    playNoiseBurst(ctx, { filterFreq: 2400, q: 1.8, startOffset: 0.13, duration: 0.06, gain: 0.14 });
  });
}

/** Celebratory Chinese pentatonic fanfare for Self-Draw Win. */
export function playWin(): void {
  withActiveCtx((ctx) => {
    const notes = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
    notes.forEach((freq, idx) => {
      playTone(ctx, {
        type: 'triangle',
        freqStart: freq,
        startOffset: idx * 0.075,
        duration: idx === notes.length - 1 ? 0.42 : 0.16,
        gain: idx === notes.length - 1 ? 0.17 : 0.13,
      });
    });
  });
}

/** Gentle descending two-note cue for Exhaustive Draw (荒庄). */
export function playDrawRound(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'sine', freqStart: 392, freqEnd: 349.23, startOffset: 0, duration: 0.18, gain: 0.12 });
    playTone(ctx, { type: 'sine', freqStart: 329.63, freqEnd: 261.63, startOffset: 0.16, duration: 0.28, gain: 0.12 });
  });
}

/** 4-4-4-1 realistic dealing rhythm at round start (~750ms across 4 batches + flip). */
export function playRoundStart(): void {
  withActiveCtx((ctx) => {
    [0, 0.14, 0.28, 0.42, 0.56].forEach((offset, idx) => {
      playTone(ctx, {
        type: 'triangle',
        freqStart: 480 + idx * 65,
        freqEnd: 240,
        startOffset: offset,
        duration: idx === 4 ? 0.065 : 0.048,
        gain: idx === 4 ? 0.14 : 0.105,
      });
      playNoiseBurst(ctx, {
        filterFreq: 2050 + idx * 180,
        startOffset: offset,
        duration: idx === 4 ? 0.04 : 0.028,
        gain: idx === 4 ? 0.09 : 0.065,
      });
    });
  });
}

/** Subtle chime when a decision becomes available for the local player. */
export function playTurnAlert(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'sine', freqStart: 784, startOffset: 0, duration: 0.09, gain: 0.09 });
    playTone(ctx, { type: 'sine', freqStart: 1046.5, startOffset: 0.08, duration: 0.15, gain: 0.1 });
  });
}

/** Subtle urgent countdown tick for the last 5 seconds. */
export function playTick(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'sine', freqStart: 980, freqEnd: 740, duration: 0.045, gain: 0.065 });
  });
}

/** Playful pop chime for quick phrases. */
export function playPhrase(): void {
  withActiveCtx((ctx) => {
    playTone(ctx, { type: 'sine', freqStart: 640, freqEnd: 960, duration: 0.08, gain: 0.09 });
  });
}

// ---- Web Speech API Chinese Voice ----

function getSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.speechSynthesis ?? null;
  } catch {
    return null;
  }
}

export function stopSpeech(): void {
  const synth = getSpeechSynthesis();
  if (!synth) return;
  try {
    synth.cancel();
  } catch {
    // ignore
  }
}

function pickChineseVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  try {
    const voices = synth.getVoices?.() ?? [];
    return (
      voices.find((v) => v.lang.toLowerCase() === 'zh-cn') ??
      voices.find((v) => v.lang.toLowerCase().startsWith('zh')) ??
      null
    );
  } catch {
    return null;
  }
}

export function speak(text: string, options?: { rate?: number; pitch?: number }): void {
  if (getAudioMode() !== 'all') return;
  const clean = text.trim();
  if (!clean) return;
  const synth = getSpeechSynthesis();
  const UtteranceCtor =
    typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : undefined;
  if (!synth || !UtteranceCtor) return;

  try {
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
    const utter = new UtteranceCtor(clean);
    utter.lang = 'zh-CN';
    utter.rate = options?.rate ?? 1.15;
    utter.pitch = options?.pitch ?? 1.05;
    utter.volume = 0.9;
    const voice = pickChineseVoice(synth);
    if (voice) utter.voice = voice;
    synth.speak(utter);
  } catch {
    // ignore speech errors in unsupported environments
  }
}

export function speakTile(tile: number): void {
  const text = tileSpeechText(tile);
  if (text) speak(text, { rate: 1.22 });
}
