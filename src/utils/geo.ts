import { ExitGatePoint, GpsPoint } from '../types/safestep';
import { DEFAULT_GATE_RADIUS_METERS } from '../data/safestepData';

const EARTH_RADIUS_M = 6371000;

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
  if (!Number.isFinite(meters)) return '0 م';
  if (meters < 10) {
    return `${meters.toFixed(1)} م`;
  }
  return `${Math.round(meters)} م`;
}
