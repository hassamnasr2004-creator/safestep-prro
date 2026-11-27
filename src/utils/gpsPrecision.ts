import { GpsPoint } from '../types/safestep';
import { COARSE_ACCURACY_THRESHOLD_M, haversineMeters } from './geo';

const MIN_ACCURACY_METERS = 2.5;
const MAX_WALKING_SPEED_MPS = 14; // ~50 km/h gate to reject GPS multipath spikes
const STATIONARY_SPEED_MPS = 0.55;

/**
 * 2D Accuracy-Weighted Kalman Filter with multipath outlier rejection,
 * adaptive process noise, and stationary convergence for maximum browser GNSS precision.
 */
export class GpsKalmanFilter {
  private lat = 0;
  private lng = 0;
  private variance = -1; // m^2; < 0 means uninitialized
  private ts = 0;
  private bestRawAccuracy = Infinity;
  private pendingOutlier: GpsPoint | null = null;
  private pendingIndoorShift: GpsPoint | null = null;

  public reset(): void {
    this.variance = -1;
    this.ts = 0;
    this.bestRawAccuracy = Infinity;
    this.pendingOutlier = null;
    this.pendingIndoorShift = null;
  }

  /**
   * Hard-seeds the filter with a verified ultra-precise fix or manual pin.
   */
  public seed(point: GpsPoint): GpsPoint {
    const acc = Math.max(MIN_ACCURACY_METERS, Number.isFinite(point.accuracy) ? point.accuracy : 999);
    this.lat = point.lat;
    this.lng = point.lng;
    this.variance = acc * acc;
    this.ts = point.ts;
    this.bestRawAccuracy = acc;
    this.pendingOutlier = null;
    this.pendingIndoorShift = null;
    return {
      ...point,
      accuracy: acc,
      isCoarse: acc > COARSE_ACCURACY_THRESHOLD_M,
    };
  }

  public update(raw: GpsPoint): GpsPoint {
    const rawAcc = Number.isFinite(raw.accuracy) ? raw.accuracy : 999;
    const measAcc = Math.max(MIN_ACCURACY_METERS, rawAcc);
    const nowTs = raw.ts || Date.now();

    // First sample: initialize state
    if (this.variance < 0) {
      return this.seed({ ...raw, accuracy: measAcc, ts: nowTs });
    }

    const dtSec = Math.max(0.1, (nowTs - this.ts) / 1000);
    const currentEstAcc = Math.sqrt(this.variance);

    // 1. Reject degraded coarse Wi-Fi/cell blips when we already hold a fresh GNSS lock (< 35s)
    if (dtSec < 35 && currentEstAcc <= 16 && measAcc > Math.max(45, currentEstAcc * 3.2)) {
      return {
        lat: this.lat,
        lng: this.lng,
        accuracy: currentEstAcc,
        speed: raw.speed,
        ts: nowTs,
        isCoarse: currentEstAcc > COARSE_ACCURACY_THRESHOLD_M,
      };
    }

    // 2. If previous state is stale (> 25s) or incoming accuracy is dramatically sharper (>2x better),
    // snap immediately to the superior fix so old coarse estimates never pollute precision.
    if (dtSec > 25 || measAcc < currentEstAcc * 0.45) {
      return this.seed({ ...raw, accuracy: measAcc, ts: nowTs });
    }

    const distMeters = haversineMeters({ lat: this.lat, lng: this.lng }, raw);
    const impliedSpeed = distMeters / dtSec;

    // 3. Multipath spike / teleport rejection:
    // Reject a sudden single impossible jump (>14 m/s and >18m) unless confirmed by a 2nd consecutive fix.
    if (distMeters > 18 && impliedSpeed > MAX_WALKING_SPEED_MPS && measAcc >= currentEstAcc * 0.65) {
      if (
        this.pendingOutlier &&
        haversineMeters(this.pendingOutlier, raw) < 20 &&
        nowTs - this.pendingOutlier.ts < 8000
      ) {
        // Two consecutive readings agree at the new location -> genuine relocation, snap cleanly!
        return this.seed({ ...raw, accuracy: measAcc, ts: nowTs });
      }
      this.pendingOutlier = { ...raw, accuracy: measAcc, ts: nowTs };
      return {
        lat: this.lat,
        lng: this.lng,
        accuracy: currentEstAcc,
        speed: raw.speed,
        ts: nowTs,
        isCoarse: currentEstAcc > COARSE_ACCURACY_THRESHOLD_M,
      };
    }

    this.pendingOutlier = null;

    // 4. Aggressive Stationary Anchor & Indoor Multipath Zero-Drift Lock
    const isStationary =
      raw.speed === null || raw.speed === undefined || raw.speed < 0.75;
    // Indoor Wi-Fi/multipath (15–60m accuracy) routinely jumps 6–18m while sitting still;
    // hold coordinates 100% rock-steady inside the measurement uncertainty radius!
    const jitterBand = Math.max(3.5, Math.min(20, measAcc * 0.65));

    if (isStationary && distMeters < jitterBand) {
      this.ts = nowTs;
      return {
        lat: this.lat,
        lng: this.lng,
        accuracy: Math.min(currentEstAcc, measAcc),
        speed: 0,
        ts: nowTs,
        isCoarse: Math.min(currentEstAcc, measAcc) > COARSE_ACCURACY_THRESHOLD_M,
      };
    }

    // If stationary/no-speed AND accuracy is indoor (>12m), require 2 consecutive consistent samples
    // before accepting ANY shift so single indoor multipath jumps are 100% ignored
    if (isStationary && measAcc > 12) {
      if (
        this.pendingIndoorShift &&
        haversineMeters(this.pendingIndoorShift, raw) < Math.max(10, measAcc * 0.6) &&
        nowTs - this.pendingIndoorShift.ts < 8000
      ) {
        this.pendingIndoorShift = null;
      } else {
        this.pendingIndoorShift = { ...raw, accuracy: measAcc, ts: nowTs };
        this.ts = nowTs;
        return {
          lat: this.lat,
          lng: this.lng,
          accuracy: currentEstAcc,
          speed: 0,
          ts: nowTs,
          isCoarse: currentEstAcc > COARSE_ACCURACY_THRESHOLD_M,
        };
      }
    } else {
      this.pendingIndoorShift = null;
    }

    // 5. Kalman Predict Step: adaptive process noise (tight when stationary, responsive when truly moving)
    const speedMps =
      raw.speed !== null && raw.speed !== undefined && raw.speed >= STATIONARY_SPEED_MPS
        ? Math.min(raw.speed, 8)
        : measAcc <= 10 && distMeters > 5
        ? 1.8
        : 0.25;
    this.variance += dtSec * speedMps * speedMps;

    // 6. Kalman Update Step: inverse-variance weighting (R = measAcc^2)
    const R = measAcc * measAcc;
    let K = this.variance / (this.variance + R);

    // Extra damping when speed is absent so indoor readings cannot pull the pin
    if (isStationary) {
      K *= measAcc <= 10 ? 0.5 : 0.25;
    }

    this.lat += K * (raw.lat - this.lat);
    this.lng += K * (raw.lng - this.lng);
    this.variance = Math.max(MIN_ACCURACY_METERS * MIN_ACCURACY_METERS, (1 - K) * this.variance);
    this.ts = nowTs;
    this.bestRawAccuracy = Math.min(this.bestRawAccuracy, measAcc);

    const estimatedAcc = Math.max(
      Math.min(measAcc, this.bestRawAccuracy * 0.85),
      Math.sqrt(this.variance)
    );

    return {
      lat: this.lat,
      lng: this.lng,
      accuracy: estimatedAcc,
      speed: raw.speed,
      ts: nowTs,
      isCoarse: estimatedAcc > COARSE_ACCURACY_THRESHOLD_M,
    };
  }
}

/**
 * Inverse-variance weighted fusion of a burst of raw GNSS samples.
 * Automatically discards coarse outliers and weights tighter satellite fixes quadratically (1 / acc^2).
 */
export function fusePrecisionSamples(samples: GpsPoint[]): GpsPoint | null {
  if (samples.length === 0) return null;
  if (samples.length === 1) return samples[0];

  const sorted = [...samples].sort((a, b) => a.accuracy - b.accuracy);
  const bestAcc = Math.max(MIN_ACCURACY_METERS, sorted[0].accuracy);

  // Keep only samples within 2.2x of the sharpest fix's accuracy (or all if all are <= 12m)
  const filteredByAcc = sorted.filter(
    (s) => s.accuracy <= Math.max(12, bestAcc * 2.2)
  );
  const pool = filteredByAcc.length > 0 ? filteredByAcc : [sorted[0]];

  // Spatial outlier rejection relative to the sharpest sample
  const anchor = pool[0];
  const spatialPool = pool.filter(
    (s) => haversineMeters(anchor, s) <= Math.max(15, bestAcc * 2.5)
  );
  const finalPool = spatialPool.length > 0 ? spatialPool : [anchor];

  let sumW = 0;
  let sumLat = 0;
  let sumLng = 0;
  let latestTs = 0;

  for (const pt of finalPool) {
    const acc = Math.max(MIN_ACCURACY_METERS, pt.accuracy);
    const w = 1 / (acc * acc);
    sumW += w;
    sumLat += pt.lat * w;
    sumLng += pt.lng * w;
    if (pt.ts > latestTs) latestTs = pt.ts;
  }

  // Combined standard error from inverse-variance weighting, floored cleanly at realistic GNSS bound
  const combinedAcc = Math.max(
    Math.min(bestAcc, MIN_ACCURACY_METERS),
    Math.min(bestAcc, 1 / Math.sqrt(sumW))
  );

  return {
    lat: sumLat / sumW,
    lng: sumLng / sumW,
    accuracy: combinedAcc,
    speed: anchor.speed ?? 0,
    ts: latestTs || Date.now(),
    isCoarse: combinedAcc > COARSE_ACCURACY_THRESHOLD_M,
  };
}

/**
 * Acquires a multi-sample high-accuracy GNSS burst (maximumAge: 0, enableHighAccuracy: true),
 * stopping early once an ultra-sharp fix (<= 5m) is achieved, then fuses the tightest samples.
 */
export function acquireUltraPreciseFix(options?: {
  maxDurationMs?: number;
  targetSamples?: number;
  idealAccuracyMeters?: number;
}): Promise<GpsPoint | null> {
  const maxDurationMs = options?.maxDurationMs ?? 3000;
  const targetSamples = options?.targetSamples ?? 4;
  const idealAccuracyMeters = options?.idealAccuracyMeters ?? 5;

  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }

    const samples: GpsPoint[] = [];
    let settled = false;
    let watchId: number | null = null;
    let timerId: number | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      resolve(fusePrecisionSamples(samples));
    };

    timerId = window.setTimeout(finish, maxDurationMs);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const pt: GpsPoint = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 999,
          speed: pos.coords.speed,
          ts: Date.now(),
          isCoarse: pos.coords.accuracy > COARSE_ACCURACY_THRESHOLD_M,
        };
        samples.push(pt);

        const highAccCount = samples.filter((s) => s.accuracy <= 15).length;
        if (
          (pt.accuracy <= idealAccuracyMeters && samples.length >= 2) ||
          highAccCount >= targetSamples
        ) {
          finish();
        }
      },
      () => {
        // Let timer resolve with whatever samples were gathered
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: Math.max(maxDurationMs, 10000),
      }
    );
  });
}
