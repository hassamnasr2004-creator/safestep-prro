import { CalibrationState, ExitGatePoint, GpsPoint } from '../types/safestep';
import { DEFAULT_GATE_RADIUS_METERS } from '../data/safestepData';

const EARTH_RADIUS_M = 6371000;
const EMA_ALPHA = 0.35;
const STATIONARY_DEADBAND_M = 2.5;
export const HIGH_ACCURACY_THRESHOLD_M = 25;
export const COARSE_ACCURACY_THRESHOLD_M = 30;

export function isHighAccuracy(pt: GpsPoint | null | undefined): boolean {
  if (!pt) return false;
  return Number.isFinite(pt.accuracy) && pt.accuracy <= HIGH_ACCURACY_THRESHOLD_M;
}

export function isCoarseFix(pt: GpsPoint | null | undefined): boolean {
  if (!pt) return true;
  return !Number.isFinite(pt.accuracy) || pt.accuracy > COARSE_ACCURACY_THRESHOLD_M;
}

export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);

  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return EARTH_RADIUS_M * c;
}

/**
 * Bearing angle in degrees (0 = North, 90 = East, 180 = South, 270 = West)
 * from `from` point toward `to` point.
 */
export function computeBearingDegrees(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);

  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Smooths raw GPS coordinates with accuracy protection, stationary deadband (< 2.5m),
 * and Exponential Moving Average (alpha = 0.35).
 */
export function smoothGpsPoint(prev: GpsPoint | null, raw: GpsPoint): GpsPoint {
  const normalizedRaw: GpsPoint = {
    ...raw,
    accuracy: Number.isFinite(raw.accuracy) ? raw.accuracy : 999,
    isCoarse: raw.accuracy > COARSE_ACCURACY_THRESHOLD_M,
  };

  if (!prev) return normalizedRaw;

  // Never let coarse Wi-Fi/IP (>30m) overwrite a high-accuracy GNSS fix (<=25m)
  if (isHighAccuracy(prev) && isCoarseFix(normalizedRaw)) {
    return { ...prev, ts: normalizedRaw.ts };
  }

  // Immediately snap if upgrading from coarse Wi-Fi to real smartphone GNSS
  if (isCoarseFix(prev) && isHighAccuracy(normalizedRaw)) {
    return normalizedRaw;
  }

  const delta = haversineMeters(prev, normalizedRaw);
  const isStationarySpeed =
    normalizedRaw.speed === null ||
    normalizedRaw.speed === undefined ||
    normalizedRaw.speed < 0.6;

  // Deadband: ignore micro-jitter < 2.5m when standing still
  if (delta < STATIONARY_DEADBAND_M && isStationarySpeed) {
    return {
      ...prev,
      accuracy: Math.min(prev.accuracy, normalizedRaw.accuracy),
      ts: normalizedRaw.ts,
    };
  }

  // Smooth EMA filter (alpha = 0.35)
  const lat = prev.lat + EMA_ALPHA * (normalizedRaw.lat - prev.lat);
  const lng = prev.lng + EMA_ALPHA * (normalizedRaw.lng - prev.lng);

  return {
    lat,
    lng,
    accuracy: normalizedRaw.accuracy,
    speed: normalizedRaw.speed,
    ts: normalizedRaw.ts,
    isCoarse: normalizedRaw.isCoarse,
  };
}

/**
 * Applies calibration offset or desktop-to-smartphone true-GPS anchor
 * to compute the calibrated effective child position.
 */
export function applyCalibrationToChild(
  rawChild: GpsPoint | null,
  calibration: CalibrationState | null
): GpsPoint | null {
  if (!calibration) return rawChild;

  // If anchored to true smartphone GPS and child device is missing or coarse Wi-Fi (>30m),
  // keep child anchored precisely at the true GPS point so laptop Wi-Fi drift never causes false offset!
  if (calibration.anchoredPoint && (!rawChild || isCoarseFix(rawChild))) {
    return calibration.anchoredPoint;
  }

  if (!rawChild) return calibration.anchoredPoint;

  // For two real GPS devices, apply the zero-point indoor baseline offset
  return {
    ...rawChild,
    lat: rawChild.lat + calibration.latBias,
    lng: rawChild.lng + calibration.lngBias,
  };
}

export function offsetMeters(
  origin: { lat: number; lng: number },
  northMeters: number,
  eastMeters: number
): { lat: number; lng: number } {
  const dLat = northMeters / EARTH_RADIUS_M;
  const dLng = eastMeters / (EARTH_RADIUS_M * Math.cos((origin.lat * Math.PI) / 180));
  return {
    lat: origin.lat + (dLat * 180) / Math.PI,
    lng: origin.lng + (dLng * 180) / Math.PI,
  };
}

export function createDefaultExitGatesAround(anchor: GpsPoint): ExitGatePoint[] {
  const north = offsetMeters(anchor, 38, 0);
  const south = offsetMeters(anchor, -38, 0);
  return [
    {
      id: 'gate-1',
      name: 'بوابة 1',
      lat: north.lat,
      lng: north.lng,
      radiusMeters: DEFAULT_GATE_RADIUS_METERS,
    },
    {
      id: 'gate-2',
      name: 'بوابة 2',
      lat: south.lat,
      lng: south.lng,
      radiusMeters: DEFAULT_GATE_RADIUS_METERS,
    },
  ];
}

export function formatDistanceArabic(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0.8) return '0 م';
  if (meters < 10) {
    return `${meters.toFixed(1)} م`;
  }
  return `${Math.round(meters)} م`;
}
