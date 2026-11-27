import { GpsPoint } from '../types/safestep';
import { offsetMeters } from './geo';

export const AVERAGE_STEP_METERS = 0.72;
const MIN_STEP_INTERVAL_MS = 320; // Reject high-frequency hand tremor / table vibration
const LINEAR_STEP_PEAK_MPS2 = 0.92; // Smooth hand-held walking peak (linear acceleration)
const LINEAR_STEP_VALLEY_MPS2 = 0.35;
const GRAVITY_STEP_PEAK_MPS2 = 1.02; // Smooth hand-held walking peak around gravity baseline
const GRAVITY_STEP_VALLEY_MPS2 = 0.32;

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
 * Real-time Pedestrian Dead Reckoning (PDR) Step & Compass Tracker.
 * Detects real footsteps via DeviceMotion accelerometer peaks and advances the live position
 * smoothly along the DeviceOrientation compass heading (0.72m per step) so indoor distance
 * tracking works instantaneously without GPS drift while standing still.
 */
export class StepDeadReckoningTracker {
  private active = false;
  private stepCount = 0;
  private headingDeg = 0;
  private hasCompass = false;
  private lastStepAt = 0;
  private gravityEstimate: number | null = null;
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
      this.lastStepAt = 0;
      this.peakArmed = true;
    }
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
    if (typeof compassEv.webkitCompassHeading === 'number' && Number.isFinite(compassEv.webkitCompassHeading)) {
      this.headingDeg = (compassEv.webkitCompassHeading + 360) % 360;
      this.hasCompass = true;
      return;
    }
    if (typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
      this.headingDeg = (360 - event.alpha + 360) % 360;
      this.hasCompass = true;
    }
  };

  private handleMotion = (event: DeviceMotionEvent) => {
    if (!this.active || !this.currentPos) return;

    const now = Date.now();
    let dynamicMag = 0;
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
      dynamicMag = Math.sqrt(lin.x * lin.x + lin.y * lin.y + lin.z * lin.z);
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
      this.gravityEstimate = 0.9 * this.gravityEstimate + 0.1 * totalMag;
      dynamicMag = Math.abs(totalMag - this.gravityEstimate);
    }

    if (!this.peakArmed) {
      if (dynamicMag < valleyThreshold) {
        this.peakArmed = true;
      }
      return;
    }

    if (dynamicMag >= peakThreshold && now - this.lastStepAt >= MIN_STEP_INTERVAL_MS) {
      this.peakArmed = false;
      this.lastStepAt = now;
      this.stepCount += 1;

      const rad = (this.headingDeg * Math.PI) / 180;
      const northM = Math.cos(rad) * AVERAGE_STEP_METERS;
      const eastM = Math.sin(rad) * AVERAGE_STEP_METERS;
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
        stepLengthMeters: AVERAGE_STEP_METERS,
        nextPos,
      });
    }
  };

  public start(): void {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    window.addEventListener('devicemotion', this.handleMotion, { passive: true });
    window.addEventListener('deviceorientationabsolute', this.handleOrientation as EventListener, {
      passive: true,
    });
    window.addEventListener('deviceorientation', this.handleOrientation, { passive: true });
  }

  public stop(): void {
    if (!this.active || typeof window === 'undefined') return;
    this.active = false;
    window.removeEventListener('devicemotion', this.handleMotion);
    window.removeEventListener(
      'deviceorientationabsolute',
      this.handleOrientation as EventListener
    );
    window.removeEventListener('deviceorientation', this.handleOrientation);
  }
}
