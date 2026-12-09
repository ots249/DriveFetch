const CHIME_PREF_KEY = 'drivefetch_chime_enabled_v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function isChimeEnabled(): boolean {
  try {
    return localStorage.getItem(CHIME_PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setChimeEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(CHIME_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

/**
 * Unlocks the AudioContext synchronously during the user click that starts a download
 * so the completion chime plays smoothly even after a long async ZIP archive build.
 */
export function warmUpAudioContext(): void {
  if (!isChimeEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume();
    }
  } catch {
    // Ignore Web Audio errors on restricted devices
  }
}

/**
 * Plays a gentle, subtle 3-note harmonic chime when a ZIP archive finishes.
 */
export function playZipCompleteChime(): void {
  if (!isChimeEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    // Soft E-major pentatonic / triad notes (E5, G#5, B5, E6)
    const notes = [
      { freq: 659.25, delay: 0, gain: 0.05, duration: 0.38 },
      { freq: 830.61, delay: 0.09, gain: 0.045, duration: 0.42 },
      { freq: 987.77, delay: 0.18, gain: 0.045, duration: 0.52 },
      { freq: 1318.51, delay: 0.27, gain: 0.032, duration: 0.65 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.delay);

      const start = now + note.delay;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(note.gain, start + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, start + note.duration);

      osc.connect(env);
      env.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + note.duration + 0.03);
    }
  } catch {
    // Ignore audio playback errors
  }
}
