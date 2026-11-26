// Real Web Audio API emergency alarm, auto-unlock on first touch, vibration & browser notifications

let audioCtx: AudioContext | null = null;
let alarmIntervalId: number | null = null;
let unlockedListenerBound = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function bindAudioAutoUnlock(): void {
  if (typeof window === 'undefined' || unlockedListenerBound) return;
  unlockedListenerBound = true;

  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    requestNotificationPermission();
  };

  window.addEventListener('pointerdown', unlock, { passive: true, once: true });
  window.addEventListener('touchstart', unlock, { passive: true, once: true });
  window.addEventListener('keydown', unlock, { passive: true, once: true });
}

function playBeep(
  frequency: number,
  offsetSec: number,
  durationSec: number,
  type: OscillatorType = 'sine',
  gainPeak = 0.2
): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const start = ctx.currentTime + offsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + durationSec + 0.03);
}

export function playSoftConfirm(): void {
  playBeep(587.33, 0, 0.12, 'sine', 0.12);
  playBeep(880.0, 0.11, 0.2, 'sine', 0.12);
}

function triggerSingleAlarmPulse(): void {
  playBeep(960, 0, 0.16, 'triangle', 0.24);
  playBeep(1280, 0.18, 0.16, 'triangle', 0.24);
  playBeep(960, 0.36, 0.22, 'triangle', 0.24);

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([260, 120, 260]);
    } catch {
      // Ignore on unsupported devices
    }
  }
}

export function startEmergencyAlarm(): void {
  if (alarmIntervalId !== null) return;
  triggerSingleAlarmPulse();
  alarmIntervalId = window.setInterval(triggerSingleAlarmPulse, 1450);
}

export function stopEmergencyAlarm(): void {
  if (alarmIntervalId !== null) {
    window.clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(0);
    } catch {
      // Ignore
    }
  }
}

export function requestNotificationPermission(): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

export function sendEmergencyNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: 'safestep-emergency-alert',
      requireInteraction: true,
    });
  } catch {
    // Ignore in restricted iframe contexts
  }
}
