import { GpsPoint } from '../types/safestep';
import { haversineMeters } from './geo';

export const AVERAGE_STEP_METERS = 0.72;
const GRAVITY_ALPHA = 0.85; // Low-pass gravity filter: g = 0.85 * g + 0.15 * accIncludingGravity
const STEP_PEAK_THRESHOLD_MPS2 = 1.6; // Must cross above 1.6 m/s^2
const STEP_VALLEY_THRESHOLD_MPS2 = 0.85; // Must drop back below 0.85 m/s^2
const MIN_STEP_INTERVAL_MS = 350; // Strict minimum human stride interval
const MAX_STEP_INTERVAL_MS = 1800; // Strict maximum stride interval for rhythmic walking
const METERS_PER_DEGREE_LAT = 111320;

export interface StepUpdateEvent {
  stepCount: number;
  headingDeg: number;
  stepLengthMeters: number;
  distanceFromAnchorMeters: number;
  nextPos: GpsPoint;
}

interface DeviceMotionEventWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

interface DeviceOrientationEventWithCompass extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
}

export function needsMotionPermissionPrompt(): boolean {
  if (typeof window === 'undefined') return false;
  const dm = window.DeviceMotionEvent as unknown as DeviceMotionEventWithPermission | undefined;
  return Boolean(dm && typeof dm.requestPermission === 'function');
}

export async function requestMotionSensorPermission(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const dm = window.DeviceMotionEvent as unknown as DeviceMotionEventWithPermission | undefined;
    if (dm && typeof dm.requestPermission === 'function') {
      const res = await dm.requestPermission();
      if (res !== 'granted') return false;
    }

    const dori = window.DeviceOrientationEvent as unknown as
      | DeviceMotionEventWithPermission
      | undefined;
    if (dori && typeof dori.requestPermission === 'function') {
      await dori.requestPermission().catch(() => 'denied');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Precision Peak-Valley Physical Step Counter & Live Compass Dead-Reckoning Tracker.
 *
 * 1) Isolates linear acceleration with low-pass gravity filter:
 *    g = 0.85 * g + 0.15 * accIncludingGravity
 *    linearMag = hypot(ax - gx, ay - gy, az - gz)
 * 2) Counts +1 real step ONLY on a complete peak (> 1.6 m/s^2) -> valley (< 0.85 m/s^2)
 *    footstep wave with stride interval strictly between 350ms and 1800ms.
 *    Sitting still / holding phone stationary = strictly 0 steps & 0.0 m.
 * 3) Advances live coordinates smoothly by 0.72m per step along the live compass heading:
 *    dLat = (0.72 * cos(headingRad)) / 111320
 *    dLng = (0.72 * sin(headingRad)) / (111320 * cos(anchorLat * PI / 180))
 */
export class StepDeadReckoningTracker {
  private active = false;
  private stepCount = 0;
  private headingDeg = 0;
  private hasCompass = false;

  // Low-pass gravity vector
  private gx: number | null = null;
  private gy: number | null = null;
  private gz: number | null = null;

  // Peak-Valley wave detector state
  private inPeak = false;
  private lastWaveCompletedAt = 0;
  private hasPrimedWave = false;

  // Anchor & live moving position
  private anchorPos: GpsPoint | null = null;
  private currentPos: GpsPoint | null = null;
  private onStep: (ev: StepUpdateEvent) => void;

  constructor(onStep: (ev: StepUpdateEvent) => void) {
    this.onStep = onStep;
  }

  public syncAnchor(pos: GpsPoint | null, resetSteps = false): void {
    if (pos) {
      if (!this.anchorPos || resetSteps) {
        this.anchorPos = { ...pos };
      }
      this.currentPos = { ...pos };
    }
    if (resetSteps) {
      this.stepCount = 0;
      this.inPeak = false;
      this.lastWaveCompletedAt = 0;
      this.hasPrimedWave = false;
      this.gx = null;
      this.gy = null;
      this.gz = null;
    }
  }

  /**
   * Gently fuses a verified outdoor high-accuracy GPS fix (accuracy <= 12m) into the live position
   * without resetting the anchor or step counter.
   */
  public fuseOutdoorPosition(pos: GpsPoint): void {
    if (!this.anchorPos) {
      this.anchorPos = { ...pos };
    }
    this.currentPos = { ...pos, steps: this.stepCount };
  }

  public isRunning(): boolean {
    return this.active;
  }

  public getStepCount(): number {
    return this.stepCount;
  }

  public getHeadingDeg(): number {
    return this.headingDeg;
  }

  public hasCompassHeading(): boolean {
    return this.hasCompass;
  }

  private handleOrientation = (event: DeviceOrientationEvent) => {
    const compassEv = event as DeviceOrientationEventWithCompass;
    if (
      typeof compassEv.webkitCompassHeading === 'number' &&
      Number.isFinite(compassEv.webkitCompassHeading)
    ) {
      this.headingDeg = (compassEv.webkitCompassHeading + 360) % 360;
      this.hasCompass = true;
      return;
    }
    if (typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
      this.headingDeg = (360 - event.alpha + 360) % 360;
      this.hasCompass = true;
    }
  };

  private advanceBySteps(stepsToAdd: number, now: number): void {
    if (!this.currentPos || stepsToAdd <= 0) return;

    const anchorLat = this.anchorPos?.lat ?? this.currentPos.lat;
    const stepDistance = AVERAGE_STEP_METERS * stepsToAdd;
    const headingRad = (this.headingDeg * Math.PI) / 180;
    const cosAnchorLat = Math.max(0.01, Math.cos((anchorLat * Math.PI) / 180));

    const dLat = (stepDistance * Math.cos(headingRad)) / METERS_PER_DEGREE_LAT;
    const dLng = (stepDistance * Math.sin(headingRad)) / (METERS_PER_DEGREE_LAT * cosAnchorLat);

    this.stepCount += stepsToAdd;

    const nextLat = this.currentPos.lat + dLat;
    const nextLng = this.currentPos.lng + dLng;
    const distFromAnchor = this.anchorPos
      ? haversineMeters(this.anchorPos, { lat: nextLat, lng: nextLng })
      : this.stepCount * AVERAGE_STEP_METERS;

    const nextPos: GpsPoint = {
      lat: nextLat,
      lng: nextLng,
      accuracy: Math.min(this.currentPos.accuracy || 4, 4),
      speed: AVERAGE_STEP_METERS / 0.55,
      ts: now,
      isCoarse: false,
      steps: this.stepCount,
      moved: true,
      distanceMeters: Number(distFromAnchor.toFixed(2)),
    };
    this.currentPos = nextPos;

    this.onStep({
      stepCount: this.stepCount,
      headingDeg: this.headingDeg,
      stepLengthMeters: stepDistance,
      distanceFromAnchorMeters: distFromAnchor,
      nextPos,
    });
  }

  private handleMotion = (event: DeviceMotionEvent) => {
    if (!this.active || !this.currentPos) return;

    const now = Date.now();
    let linearMag = 0;

    const accG = event.accelerationIncludingGravity;
    if (
      accG &&
      typeof accG.x === 'number' &&
      typeof accG.y === 'number' &&
      typeof accG.z === 'number'
    ) {
      if (this.gx === null || this.gy === null || this.gz === null) {
        this.gx = accG.x;
        this.gy = accG.y;
        this.gz = accG.z;
        return;
      }
      this.gx = GRAVITY_ALPHA * this.gx + (1 - GRAVITY_ALPHA) * accG.x;
      this.gy = GRAVITY_ALPHA * this.gy + (1 - GRAVITY_ALPHA) * accG.y;
      this.gz = GRAVITY_ALPHA * this.gz + (1 - GRAVITY_ALPHA) * accG.z;
      linearMag = Math.hypot(accG.x - this.gx, accG.y - this.gy, accG.z - this.gz);
    } else {
      const lin = event.acceleration;
      if (
        !lin ||
        typeof lin.x !== 'number' ||
        typeof lin.y !== 'number' ||
        typeof lin.z !== 'number'
      ) {
        return;
      }
      linearMag = Math.hypot(lin.x, lin.y, lin.z);
    }

    // Peak-Valley state machine:
    // 1. Detect peak crossing above 1.6 m/s^2
    if (!this.inPeak) {
      if (linearMag > STEP_PEAK_THRESHOLD_MPS2) {
        this.inPeak = true;
      }
      return;
    }

    // 2. Complete the footstep wave ONLY when acceleration drops back below 0.85 m/s^2
    if (linearMag < STEP_VALLEY_THRESHOLD_MPS2) {
      this.inPeak = false;

      if (this.lastWaveCompletedAt === 0) {
        // First wave arms cadence verification so an isolated desk bump stays strictly at 0 steps
        this.lastWaveCompletedAt = now;
        this.hasPrimedWave = true;
        return;
      }

      const dt = now - this.lastWaveCompletedAt;

      // Reject high-frequency tremor / double-bounce (< 350ms)
      if (dt < MIN_STEP_INTERVAL_MS) {
        return;
      }

      // If pause > 1800ms, re-arm cadence cleanly without counting a random isolated bump
      if (dt > MAX_STEP_INTERVAL_MS) {
        this.lastWaveCompletedAt = now;
        this.hasPrimedWave = true;
        return;
      }

      // Strict human walking cadence (350ms <= dt <= 1800ms): count real steps!
      this.lastWaveCompletedAt = now;
      if (this.hasPrimedWave) {
        this.hasPrimedWave = false;
        // Commit both the confirmed first stride and this stride (2 real steps)
        this.advanceBySteps(2, now);
      } else {
        this.advanceBySteps(1, now);
      }
    }
  };

  public start(): void {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    this.inPeak = false;
    this.lastWaveCompletedAt = 0;
    this.hasPrimedWave = false;
    this.gx = null;
    this.gy = null;
    this.gz = null;
    window.addEventListener('devicemotion', this.handleMotion, { passive: true });
    window.addEventListener('deviceorientationabsolute', this.handleOrientation as EventListener, {
      passive: true,
    });
    window.addEventListener('deviceorientation', this.handleOrientation, { passive: true });
  }

  public stop(): void {
    if (!this.active || typeof window === 'undefined') return;
    this.active = false;
    this.inPeak = false;
    this.lastWaveCompletedAt = 0;
    this.hasPrimedWave = false;
    window.removeEventListener('devicemotion', this.handleMotion);
    window.removeEventListener(
      'deviceorientationabsolute',
      this.handleOrientation as EventListener
    );
    window.removeEventListener('deviceorientation', this.handleOrientation);
  }
}
