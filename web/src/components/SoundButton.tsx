import { audioModeMeta } from '../lib/sound';
import { useGameStore } from '../stores/gameStore';

export function SoundButton({ className = '' }: { className?: string }) {
  const audioMode = useGameStore((s) => s.audioMode);
  const cycleAudioMode = useGameStore((s) => s.cycleAudioMode);
  const showToast = useGameStore((s) => s.showToast);

  const meta = audioModeMeta(audioMode);

  const onClick = () => {
    const next = cycleAudioMode();
    showToast(audioModeMeta(next).toast, 'info');
  };

  return (
    <button
      type="button"
      className={`btn btn--ghost btn--sm sound-btn${audioMode === 'mute' ? ' is-muted' : ''}${className ? ` ${className}` : ''}`}
      onClick={onClick}
      aria-label={`声音设置：${meta.label}（点击切换）`}
      title={`当前：${meta.label}，点击切换`}
      data-testid="toggle-sound"
      data-audio-mode={audioMode}
    >
      <span className="sound-btn__icon" aria-hidden="true">
        {meta.icon}
      </span>
      <span className="sound-btn__label">{meta.shortLabel}</span>
    </button>
  );
}
