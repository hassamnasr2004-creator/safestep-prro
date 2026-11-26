// Real Web Audio API emergency alarm, immediate hard-stop, vibration & browser notifications

let audioCtx: AudioContext | null = null;
let alarmGainNode: GainNode | null = null;
const activeAlarmOscillators = new Set<OscillatorNode>();
let alarmIntervalId: number | null = null;
let alarmEpoch = 0;
let unlockedListenerBound = false;

let activeNotification: Notification | null = null;
let lastNotificationSentAt = 0;
let lastNotificationKey = '';
const NOTIFICATION_COOLDOWN_MS = 45000;
const suppressedBandsUntil = new Map<string, number>();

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

function getOrCreateAlarmGain(ctx: AudioContext): GainNode {
  if (!alarmGainNode) {
    alarmGainNode = ctx.createGain();
    alarmGainNode.gain.setValueAtTime(1, ctx.currentTime);
    alarmGainNode.connect(ctx.destination);
  }
  return alarmGainNode;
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

function playDirectBeep(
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

function playAlarmBeep(
  frequency: number,
  offsetSec: number,
  durationSec: number,
  type: OscillatorType = 'triangle',
  gainPeak = 0.24
): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const masterGain = getOrCreateAlarmGain(ctx);
  const start = ctx.currentTime + offsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

  osc.connect(gain);
  gain.connect(masterGain);

  activeAlarmOscillators.add(osc);
  osc.onended = () => {
    activeAlarmOscillators.delete(osc);
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  };

  osc.start(start);
  osc.stop(start + durationSec + 0.03);
}

export function playSoftConfirm(): void {
  playDirectBeep(587.33, 0, 0.12, 'sine', 0.12);
  playDirectBeep(880.0, 0.11, 0.2, 'sine', 0.12);
}

export function isAlertSuppressed(bandId?: string): boolean {
  const now = Date.now();
  const globalUntil = suppressedBandsUntil.get('__global__') || 0;
  if (now < globalUntil) return true;
  if (bandId) {
    const bandUntil = suppressedBandsUntil.get(bandId) || 0;
    if (now < bandUntil) return true;
  }
  return false;
}

export function clearAlertSuppression(bandId?: string): void {
  suppressedBandsUntil.delete('__global__');
  if (bandId) {
    suppressedBandsUntil.delete(bandId);
  }
}

function triggerSingleAlarmPulse(expectedEpoch: number, bandId?: string): void {
  if (expectedEpoch !== alarmEpoch || isAlertSuppressed(bandId)) {
    stopEmergencyAlarm();
    return;
  }

  playAlarmBeep(960, 0, 0.16, 'triangle', 0.24);
  playAlarmBeep(1280, 0.18, 0.16, 'triangle', 0.24);
  playAlarmBeep(960, 0.36, 0.22, 'triangle', 0.24);

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([260, 120, 260]);
    } catch {
      // Ignore on unsupported devices
    }
  }
}

export function startEmergencyAlarm(bandId?: string): void {
  if (isAlertSuppressed(bandId)) {
    stopEmergencyAlarm();
    return;
  }
  if (alarmIntervalId !== null) return;
  const currentEpoch = alarmEpoch;
  triggerSingleAlarmPulse(currentEpoch, bandId);
  alarmIntervalId = window.setInterval(
    () => triggerSingleAlarmPulse(currentEpoch, bandId),
    1450
  );
}

export function closeEmergencyNotification(): void {
  if (activeNotification) {
    try {
      activeNotification.close();
    } catch {
      // Ignore
    }
    activeNotification = null;
  }
}

export function stopEmergencyAlarm(): void {
  alarmEpoch += 1;

  if (alarmIntervalId !== null) {
    window.clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }

  // Immediately silence master alarm gain & kill every currently playing/scheduled oscillator
  if (alarmGainNode && audioCtx) {
    try {
      const now = audioCtx.currentTime;
      alarmGainNode.gain.cancelScheduledValues(now);
      alarmGainNode.gain.setValueAtTime(0, now);
      alarmGainNode.disconnect();
    } catch {
      // Ignore
    }
    alarmGainNode = null;
  }

  activeAlarmOscillators.forEach((osc) => {
    try {
      osc.onended = null;
      osc.stop();
      osc.disconnect();
    } catch {
      // Ignore already stopped oscillators
    }
  });
  activeAlarmOscillators.clear();

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(0);
    } catch {
      // Ignore
    }
  }
}

/**
 * Hard-stops all audio oscillators, vibration, and OS notifications immediately
 * and blocks any duplicate alert for the given band during the suppression window.
 */
export function suppressAlertsImmediately(
  bandId?: string,
  suppressionMs = NOTIFICATION_COOLDOWN_MS
): void {
  const until = Date.now() + suppressionMs;
  suppressedBandsUntil.set(bandId || '__global__', until);
  lastNotificationSentAt = Date.now();
  stopEmergencyAlarm();
  closeEmergencyNotification();
}

export function resetNotificationCooldown(): void {
  lastNotificationSentAt = 0;
  lastNotificationKey = '';
  closeEmergencyNotification();
}

export function requestNotificationPermission(): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

export function sendEmergencyNotification(
  title: string,
  body: string,
  dedupeKey = 'default',
  bandId?: string
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  if (isAlertSuppressed(bandId)) return;

  const now = Date.now();
  if (
    dedupeKey === lastNotificationKey &&
    now - lastNotificationSentAt < NOTIFICATION_COOLDOWN_MS
  ) {
    return;
  }

  closeEmergencyNotification();
  lastNotificationSentAt = now;
  lastNotificationKey = dedupeKey;

  try {
    const notif = new Notification(title, {
      body,
      tag: 'safestep-emergency-alert',
      requireInteraction: false,
    });
    activeNotification = notif;
    notif.onclose = () => {
      if (activeNotification === notif) {
        activeNotification = null;
      }
    };
  } catch {
    // Ignore in restricted iframe contexts
  }
}
