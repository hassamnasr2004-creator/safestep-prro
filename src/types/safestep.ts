export type DockTab = 'track' | 'issue' | 'print' | 'return';

export type BandStyleId = 'midnight' | 'crimson' | 'slate' | 'pearl';

export interface BandStyle {
  id: BandStyleId;
  name: string;
  color: string;
  accent: string;
  ring: string;
  imageUrl: string;
}

export interface GpsPoint {
  lat: number;
  lng: number;
  accuracy: number;
  speed?: number | null;
  ts: number;
  isCoarse?: boolean;
  steps?: number;
  moved?: boolean;
  distanceMeters?: number;
}

export interface CalibrationState {
  latBias: number;
  lngBias: number;
  anchoredPoint: GpsPoint | null;
  calibratedAt: number;
  safeConfirmedAt?: number;
  version: number;
}

export interface ExitGatePoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
}

export type ActiveAlertKind = 'distance' | 'exit_gate' | 'tamper';

export interface BandSession {
  bandId: string;
  childName: string;
  styleId: BandStyleId;
  returnPin: string;
  safeRadiusMeters: number;
  createdAt: number;
  status: 'active' | 'returned';
  returnedAt?: number;
  childPos: GpsPoint | null;
  parentPos: GpsPoint | null;
  calibration: CalibrationState | null;
  exitGates: ExitGatePoint[];
  tamperActive: boolean;
  tamperAt?: number;
}

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  description?: string;
}
