let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      audioCtx = new Ctor();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export type ChessSoundType = 'move' | 'capture' | 'check' | 'castle' | 'gameover' | 'lowtime';

export function playChessSound(type: ChessSoundType, muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;

  const tone = (
    freq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    wave: OscillatorType = 'triangle',
    delay = 0
  ) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, now + delay);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + delay + duration);

    gain.gain.setValueAtTime(0.0001, now + delay);
    gain.gain.linearRampToValueAtTime(gainPeak, now + delay + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + delay);
    osc.stop(now + delay + duration + 0.01);
  };

  switch (type) {
    case 'move':
      tone(210, 115, 0.065, 0.14, 'triangle');
      break;
    case 'capture':
      tone(310, 95, 0.09, 0.2, 'sawtooth');
      tone(150, 70, 0.07, 0.12, 'triangle', 0.01);
      break;
    case 'castle':
      tone(210, 120, 0.06, 0.12, 'triangle', 0);
      tone(245, 130, 0.06, 0.12, 'triangle', 0.075);
      break;
    case 'check':
      tone(520, 410, 0.14, 0.16, 'sine', 0);
      tone(660, 520, 0.12, 0.1, 'triangle', 0.03);
      break;
    case 'lowtime':
      tone(740, 740, 0.06, 0.08, 'sine');
      break;
    case 'gameover':
      tone(330, 330, 0.14, 0.14, 'triangle', 0);
      tone(440, 440, 0.22, 0.14, 'triangle', 0.11);
      break;
  }
}
