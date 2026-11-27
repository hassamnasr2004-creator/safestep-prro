import { GpsPoint } from '../types/safestep';
import { offsetMeters } from './geo';

export const AVERAGE_STEP_METERS = 0.72;
const MIN_STEP_INTERVAL_MS = 380; // Human walking max cadence (~2.6 steps/s)
const MAX_RHYTHM_GAP_MS = 1050; // Consecutive real walking strides occur within ~1s
const REQUIRED_CONSECUTIVE_STRIDES = 3; // Require 3 rhythmic strides before committing movement (blocks screen taps & tilts!)
const MAX_ROTATION_DEG_PER_SEC = 95; // Reject phone pickup, tilting, or rotating gestures
const LINEAR_STEP_PEAK_MPS2 = 1.65; // Genuine footstrike peak (linear acceleration)
const LINEAR_STEP_VALLEY_MPS2 = 0.45;
const GRAVITY_STEP_PEAK_MPS2 = 1.85; // Genuine footstrike peak (gravity-subtracted)
const GRAVITY_STEP_VALLEY_MPS2 = 0.45;

export interface StepUpdateEvent {
  stepCount: number;
  headingDeg: number;
  stepLengthMeters: number;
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
 * Rhythm-Locked Pedestrian Dead Reckoning (PDR) Step & Compass Tracker.
 * Eliminates phantom steps from screen taps, hand tremor, or passing the phone around by
 * requiring gyroscope stability + 3 consecutive rhythmic footstrikes (380ms–1050ms cadence)
 * before advancing live coordinates.
 */
export class StepDeadReckoningTracker {
  private active = false;
  private stepCount = 0;
  private headingDeg = 0;
  private hasCompass = false;
  private lastPeakAt = 0;
  private consecutiveCadenceHits = 0;
  private walkingLocked = false;
  private gravityEstimate: number | null = null;
  private smoothedDynamic = 0;
  private peakArmed = true;
  private currentPos: GpsPoint | null = null;
  private onStep: (ev: StepUpdateEvent) => void;

  constructor(onStep: (ev: StepUpdateEvent) => void) {
    this.onStep = onStep;
  }

  public syncAnchor(pos: GpsPoint | null, resetSteps = false): void {
    if (pos) {
      this.currentPos = { ...pos };
    }
    if (resetSteps) {
      this.stepCount = 0;
      this.lastPeakAt = 0;
      this.consecutiveCadenceHits = 0;
      this.walkingLocked = false;
      this.smoothedDynamic = 0;
      this.peakArmed = true;
    }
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

  private commitSteps(countToAdvance: number, now: number): void {
    if (!this.currentPos || countToAdvance <= 0) return;

    this.stepCount += countToAdvance;
    const totalDist = AVERAGE_STEP_METERS * countToAdvance;
    const rad = (this.headingDeg * Math.PI) / 180;
    const northM = Math.cos(rad) * totalDist;
    const eastM = Math.sin(rad) * totalDist;
    const shifted = offsetMeters(this.currentPos, northM, eastM);

    const nextPos: GpsPoint = {
      lat: shifted.lat,
      lng: shifted.lng,
      accuracy: Math.min(this.currentPos.accuracy, 4),
      speed: AVERAGE_STEP_METERS / 0.55,
      ts: now,
      isCoarse: false,
      steps: this.stepCount,
      moved: true,
    };
    this.currentPos = nextPos;

    this.onStep({
      stepCount: this.stepCount,
      headingDeg: this.headingDeg,
      stepLengthMeters: totalDist,
      nextPos,
    });
  }

  private handleMotion = (event: DeviceMotionEvent) => {
    if (!this.active || !this.currentPos) return;

    const now = Date.now();

    // 1. Reset walking cadence lock if user paused walking for > 1.2s
    if (this.lastPeakAt > 0 && now - this.lastPeakAt > MAX_RHYTHM_GAP_MS + 150) {
      this.consecutiveCadenceHits = 0;
      this.walkingLocked = false;
    }

    // 2. Reject phone pickup, tilting, or wrist rotation via gyroscope rotationRate
    const rot = event.rotationRate;
    if (rot) {
      const totalRot =
        Math.abs(rot.alpha || 0) + Math.abs(rot.beta || 0) + Math.abs(rot.gamma || 0);
      if (totalRot > MAX_ROTATION_DEG_PER_SEC) {
        return;
      }
    }

    let rawDynamic = 0;
    let peakThreshold = GRAVITY_STEP_PEAK_MPS2;
    let valleyThreshold = GRAVITY_STEP_VALLEY_MPS2;

    const lin = event.acceleration;
    if (
      lin &&
      typeof lin.x === 'number' &&
      typeof lin.y === 'number' &&
      typeof lin.z === 'number' &&
      (Math.abs(lin.x) > 0.01 || Math.abs(lin.y) > 0.01 || Math.abs(lin.z) > 0.01)
    ) {
      rawDynamic = Math.sqrt(lin.x * lin.x + lin.y * lin.y + lin.z * lin.z);
      peakThreshold = LINEAR_STEP_PEAK_MPS2;
      valleyThreshold = LINEAR_STEP_VALLEY_MPS2;
    } else {
      const accG = event.accelerationIncludingGravity;
      if (
        !accG ||
        typeof accG.x !== 'number' ||
        typeof accG.y !== 'number' ||
        typeof accG.z !== 'number'
      ) {
        return;
      }
      const totalMag = Math.sqrt(accG.x * accG.x + accG.y * accG.y + accG.z * accG.z);
      if (this.gravityEstimate === null) {
        this.gravityEstimate = totalMag;
        return;
      }
      this.gravityEstimate = 0.92 * this.gravityEstimate + 0.08 * totalMag;
      rawDynamic = Math.abs(totalMag - this.gravityEstimate);
    }

    // 3. Light low-pass smoothing to kill single-sample tap spikes
    this.smoothedDynamic = 0.55 * this.smoothedDynamic + 0.45 * rawDynamic;

    if (!this.peakArmed) {
      if (this.smoothedDynamic < valleyThreshold) {
        this.peakArmed = true;
      }
      return;
    }

    if (this.smoothedDynamic >= peakThreshold) {
      const dt = this.lastPeakAt > 0 ? now - this.lastPeakAt : Infinity;
      if (dt < MIN_STEP_INTERVAL_MS) {
        return;
      }

      this.peakArmed = false;
      this.lastPeakAt = now;

      if (dt <= MAX_RHYTHM_GAP_MS) {
        this.consecutiveCadenceHits += 1;
      } else {
        this.consecutiveCadenceHits = 1;
        this.walkingLocked = false;
      }

      // 4. Only commit displacement once 3 rhythmic walking strides confirm real walking!
      if (!this.walkingLocked) {
        if (this.consecutiveCadenceHits >= REQUIRED_CONSECUTIVE_STRIDES) {
          this.walkingLocked = true;
          this.commitSteps(REQUIRED_CONSECUTIVE_STRIDES, now);
        }
      } else {
        this.commitSteps(1, now);
      }
    }
  };

  public start(): void {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    this.consecutiveCadenceHits = 0;
    this.walkingLocked = false;
    this.lastPeakAt = 0;
    this.smoothedDynamic = 0;
    this.peakArmed = true;
    window.addEventListener('devicemotion', this.handleMotion, { passive: true });
    window.addEventListener('deviceorientationabsolute', this.handleOrientation as EventListener, {
      passive: true,
    });
    window.addEventListener('deviceorientation', this.handleOrientation, { passive: true });
  }

  public stop(): void {
    if (!this.active || typeof window === 'undefined') return;
    this.active = false;
    this.consecutiveCadenceHits = 0;
    this.walkingLocked = false;
    this.lastPeakAt = 0;
    window.removeEventListener('devicemotion', this.handleMotion);
    window.removeEventListener(
      'deviceorientationabsolute',
      this.handleOrientation as EventListener
    );
    window.removeEventListener('deviceorientation', this.handleOrientation);
  }
}
