import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, PlusCircle, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { DynamicIslandPill } from './components/DynamicIslandPill';
import { FloatingDock } from './components/FloatingDock';
import { ChildMapMarker, LiveGpsMap } from './components/LiveGpsMap';
import { RedAlertOverlay } from './components/RedAlertOverlay';
import { ToastContainer } from './components/ToastContainer';
import {
  BAND_STYLE_MAP,
  DEFAULT_GATE_RADIUS_METERS,
  DEFAULT_SAFE_RADIUS_METERS,
  createNumericBandId,
  createReturnPin,
} from './data/safestepData';
import {
  ActiveAlertKind,
  BandSession,
  BandStyleId,
  CalibrationState,
  DockTab,
  GpsPoint,
  ToastMessage,
} from './types/safestep';
import {
  bindAudioAutoUnlock,
  clearAlertSuppression,
  closeEmergencyNotification,
  playSoftConfirm,
  sendEmergencyNotification,
  startEmergencyAlarm,
  stopEmergencyAlarm,
  suppressAlertsImmediately,
} from './utils/audioAlerts';
import {
  applyCalibrationToChild,
  computeBearingDegrees,
  formatDistanceArabic,
  haversineMeters,
  isCoarseFix,
  isHighAccuracy,
  offsetMeters,
} from './utils/geo';
import { acquireUltraPreciseFix, GpsKalmanFilter } from './utils/gpsPrecision';
import {
  BandMetaPayload,
  MqttConnectionStatus,
  SafeStepRealtimeSync,
} from './utils/mqttSync';
import { parseRouteMode } from './utils/qrExport';
import { IssueBandView } from './views/IssueBandView';
import { ParentLockedView } from './views/ParentLockedView';
import { QrPrintView } from './views/QrPrintView';
import { ReturnBandView } from './views/ReturnBandView';
import { WristbandUnitView } from './views/WristbandUnitView';

const STORAGE_SESSIONS_KEY = 'safestep_ios_sessions_v2';

function isFakeFallbackPoint(pt: GpsPoint | null | undefined): boolean {
  if (!pt) return false;
  return (
    !Number.isFinite(pt.lat) ||
    !Number.isFinite(pt.lng) ||
    pt.accuracy >= 999 ||
    (Math.abs(pt.lat - 30.0292) < 0.0001 && Math.abs(pt.lng - 31.4085) < 0.0001 && pt.accuracy > 500)
  );
}

function loadSessions(): BandSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BandSession[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((s) => ({
      ...s,
      childPos: isFakeFallbackPoint(s.childPos) ? null : s.childPos,
      parentPos: isFakeFallbackPoint(s.parentPos) ? null : s.parentPos,
      calibration: s.calibration ?? null,
    }));
  } catch {
    return [];
  }
}

export default function App() {
  const route = useMemo(() => parseRouteMode(), []);
  const [activeTab, setActiveTab] = useState<DockTab>('track');
  const [sessions, setSessions] = useState<BandSession[]>(loadSessions);
  const [selectedBandId, setSelectedBandId] = useState<string>(
    () => route.bandId || loadSessions().find((s) => s.status === 'active')?.bandId || ''
  );
  const [globalSafeRadiusMeters, setGlobalSafeRadiusMeters] = useState<number>(
    () =>
      loadSessions().find((s) => s.status === 'active')?.safeRadiusMeters ??
      DEFAULT_SAFE_RADIUS_METERS
  );

  // Real GPS state (2D Kalman filtered) + optional Parent Directional Movement position
  const [myGpsPos, setMyGpsPos] = useState<GpsPoint | null>(null);
  const [parentNavPos, setParentNavPos] = useState<GpsPoint | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [verifiedGpsBreach, setVerifiedGpsBreach] = useState(false);

  // MQTT & Precision GNSS Kalman filter instances (local + per-band remote streams)
  const [connectionStatus, setConnectionStatus] = useState<MqttConnectionStatus>('connecting');
  const syncRef = useRef<SafeStepRealtimeSync | null>(null);
  const externalHighAccWristbandRef = useRef<Record<string, number>>({});
  const externalParentLastSeenRef = useRef<Record<string, number>>({});
  const manualLocationLockedRef = useRef(false);
  const autoCalibratedBandsRef = useRef<Set<string>>(new Set());
  const myGpsFilterRef = useRef<GpsKalmanFilter>(new GpsKalmanFilter());
  const childFiltersRef = useRef<Record<string, GpsKalmanFilter>>({});
  const parentFiltersRef = useRef<Record<string, GpsKalmanFilter>>({});

  // Alert, audio, per-band safe confirmation latch & guidance states
  const [soundSilenced, setSoundSilenced] = useState(false);
  const [alertMinimized, setAlertMinimized] = useState(false);
  const [guidanceActive, setGuidanceActive] = useState(false);
  const [safeLockByBand, setSafeLockByBand] = useState<Record<string, boolean>>({});
  const [confirmedSafeAtByBand, setConfirmedSafeAtByBand] = useState<Record<string, number>>({});
  const confirmedSafeAtRef = useRef<Record<string, number>>({});
  const safeLockTimersRef = useRef<Record<string, number>>({});
  const prevAlertKindRef = useRef<ActiveAlertKind | null>(null);

  const lockBandSafe = useCallback((bandId: string, confirmedAt: number, durationMs = 45000) => {
    suppressAlertsImmediately(bandId, durationMs);
    confirmedSafeAtRef.current[bandId] = Math.max(
      confirmedSafeAtRef.current[bandId] || 0,
      confirmedAt
    );
    setConfirmedSafeAtByBand((prev) => ({
      ...prev,
      [bandId]: Math.max(prev[bandId] || 0, confirmedAt),
    }));
    setSafeLockByBand((prev) => ({ ...prev, [bandId]: true }));

    const existingTimer = safeLockTimersRef.current[bandId];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    safeLockTimersRef.current[bandId] = window.setTimeout(() => {
      setSafeLockByBand((prev) => ({ ...prev, [bandId]: false }));
      delete safeLockTimersRef.current[bandId];
    }, durationMs);
  }, []);

  // Clean floating settings popover on map
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    };
  }, []);

  const quotaBanner = mapsQuotaExceeded ? (
    <div
      dir="ltr"
      className="no-print bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center fixed top-0 inset-x-0 z-[2100] shadow-sm"
    >
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit{' '}
        <a
          href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-semibold text-amber-950 hover:text-amber-800"
        >
          maps developer site
        </a>{' '}
        for instructions to update your account.
      </span>
    </div>
  ) : null;

  const showToast = useCallback(
    (type: ToastMessage['type'], title: string, description?: string) => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-2), { id, type, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Persist sessions in localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(sessions));
    } catch {
      // Ignore storage quota issues
    }
  }, [sessions]);

  // Auto-unlock audio & notifications on first screen interaction
  useEffect(() => {
    bindAudioAutoUnlock();
  }, []);

  // Initialize MQTT real-time sync engine
  useEffect(() => {
    const upsertFromMeta = (bandId: string, meta: BandMetaPayload) => {
      setSessions((prev) => {
        const exists = prev.find((s) => s.bandId === bandId);
        if (exists) {
          return prev.map((s) =>
            s.bandId === bandId
              ? {
                  ...s,
                  childName: meta.childName,
                  styleId: meta.styleId,
                  returnPin: meta.returnPin,
                  safeRadiusMeters: meta.safeRadiusMeters,
                  status: meta.status,
                  returnedAt: meta.returnedAt,
                  exitGates: meta.exitGates || s.exitGates,
                }
              : s
          );
        }
        return [
          {
            bandId: meta.bandId,
            childName: meta.childName,
            styleId: meta.styleId,
            returnPin: meta.returnPin,
            safeRadiusMeters: meta.safeRadiusMeters,
            createdAt: meta.createdAt,
            status: meta.status,
            returnedAt: meta.returnedAt,
            childPos: null,
            parentPos: null,
            calibration: null,
            exitGates: meta.exitGates || [],
            tamperActive: false,
          },
          ...prev,
        ];
      });
    };

    const sync = new SafeStepRealtimeSync({
      onStatusChange: setConnectionStatus,
      onMeta: upsertFromMeta,
      onChildPos: (bandId, pos, fromSelf) => {
        if (fromSelf || isFakeFallbackPoint(pos)) return;
        if (isHighAccuracy(pos)) {
          externalHighAccWristbandRef.current[bandId] = pos.ts;
        }
        setSessions((prev) => {
          const exists = prev.find((s) => s.bandId === bandId);
          if (!exists) {
            return [
              {
                bandId,
                childName: `سوار ${bandId}`,
                styleId: 'midnight',
                returnPin: '',
                safeRadiusMeters: DEFAULT_SAFE_RADIUS_METERS,
                createdAt: Date.now(),
                status: 'active',
                childPos: pos,
                parentPos: null,
                calibration: null,
                exitGates: [],
                tamperActive: false,
              },
              ...prev,
            ];
          }
          // Protect high-accuracy anchored childPos from coarse Wi-Fi overwrites
          if (isHighAccuracy(exists.childPos) && isCoarseFix(pos)) {
            return prev;
          }
          if (!childFiltersRef.current[bandId]) {
            childFiltersRef.current[bandId] = new GpsKalmanFilter();
            if (exists.childPos) {
              childFiltersRef.current[bandId].seed(exists.childPos);
            }
          }
          const filtered = childFiltersRef.current[bandId].update(pos);
          return prev.map((s) => (s.bandId === bandId ? { ...s, childPos: filtered } : s));
        });
      },
      onParentPos: (bandId, pos, fromSelf) => {
        if (fromSelf || isFakeFallbackPoint(pos)) return;
        externalParentLastSeenRef.current[bandId] = Date.now();
        setSessions((prev) =>
          prev.map((s) => {
            if (s.bandId !== bandId) return s;
            // Never let coarse parent fix overwrite high-accuracy parent GPS
            if (isHighAccuracy(s.parentPos) && isCoarseFix(pos)) {
              return s;
            }
            if (!parentFiltersRef.current[bandId]) {
              parentFiltersRef.current[bandId] = new GpsKalmanFilter();
              if (s.parentPos) {
                parentFiltersRef.current[bandId].seed(s.parentPos);
              }
            }
            const filtered = parentFiltersRef.current[bandId].update(pos);
            return { ...s, parentPos: filtered };
          })
        );
      },
      onTamper: (bandId, tamper) => {
        setSessions((prev) =>
          prev.map((s) =>
            s.bandId === bandId
              ? { ...s, tamperActive: tamper.active, tamperAt: tamper.ts }
              : s
          )
        );
      },
      onCalibration: (bandId, calibration, fromSelf) => {
        if (fromSelf) return;
        autoCalibratedBandsRef.current.add(bandId);
        setSessions((prev) =>
          prev.map((s) => {
            if (s.bandId !== bandId) return s;
            if (s.calibration && s.calibration.calibratedAt >= calibration.calibratedAt) {
              return s;
            }
            const nextChildPos =
              calibration.anchoredPoint && (!s.childPos || isCoarseFix(s.childPos))
                ? calibration.anchoredPoint
                : s.childPos;
            return {
              ...s,
              calibration,
              childPos: nextChildPos,
              tamperActive: false,
            };
          })
        );
        // If the other device confirmed reunion ("تم الوصول / المنطقة الآمنة"), immediately stop all alerts & lock safe state here too
        if (
          calibration.safeConfirmedAt &&
          calibration.safeConfirmedAt > (confirmedSafeAtRef.current[bandId] || 0)
        ) {
          lockBandSafe(bandId, calibration.safeConfirmedAt, 45000);
          setSoundSilenced(true);
          setAlertMinimized(false);
          setGuidanceActive(false);
        }
      },
    });

    syncRef.current = sync;
    if (route.bandId) {
      sync.subscribeBand(route.bandId);
    }

    return () => {
      sync.destroy();
      syncRef.current = null;
    };
  }, [route.bandId, lockBandSafe]);

  // Keep all active bands subscribed on MQTT
  useEffect(() => {
    const sync = syncRef.current;
    if (!sync) return;
    if (route.bandId) {
      sync.subscribeBand(route.bandId);
    }
    sessions.forEach((s) => {
      if (s.status === 'active') {
        sync.subscribeBand(s.bandId);
      }
    });
  }, [sessions, route.bandId]);

  // Auto-enable ultra-high-precision GNSS immediately on mount:
  // 2D accuracy-weighted Kalman filter + multipath spike rejection + maximumAge: 0 hardware GPS
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('جهازك لا يدعم تحديد الموقع GPS');
      return;
    }

    let active = true;

    const handleGpsFix = (position: GeolocationPosition) => {
      if (!active) return;
      const rawPt: GpsPoint = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : 999,
        speed: position.coords.speed,
        ts: Date.now(),
        isCoarse: position.coords.accuracy > 35,
      };

      // If user manually pinned their exact spot on a desktop/laptop with coarse Wi-Fi,
      // don't let coarse Wi-Fi drag it back; allow true hardware GNSS (<=15m) to take over automatically
      if (manualLocationLockedRef.current && rawPt.accuracy > 15) {
        return;
      }
      if (manualLocationLockedRef.current && rawPt.accuracy <= 15) {
        manualLocationLockedRef.current = false;
        const seeded = myGpsFilterRef.current.seed(rawPt);
        setMyGpsPos(seeded);
        setGpsError(null);
        return;
      }

      const filtered = myGpsFilterRef.current.update(rawPt);
      setMyGpsPos(filtered);
      setGpsError(null);
    };

    // Startup multi-sample precision burst (wakes GNSS hardware & fuses sharpest samples)
    acquireUltraPreciseFix({
      maxDurationMs: 3200,
      targetSamples: 4,
      idealAccuracyMeters: 5,
    }).then((bestFix) => {
      if (!active || !bestFix || manualLocationLockedRef.current) return;
      const seeded = myGpsFilterRef.current.seed(bestFix);
      setMyGpsPos(seeded);
      setGpsError(null);
    });

    const watchId = navigator.geolocation.watchPosition(
      handleGpsFix,
      (err) => {
        if (!active) return;
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('يرجى السماح بالوصول للموقع');
        } else {
          setGpsError((prev) => prev || 'جارٍ التقاط إشارة GPS عالية الدقة');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 20000,
      }
    );

    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
  }, []);

  // Broadcast live GPS continuously over MQTT (never letting coarse laptop Wi-Fi overwrite true smartphone GPS!)
  useEffect(() => {
    if (!myGpsPos) return;
    const sync = syncRef.current;

    if (route.mode === 'parent' && route.bandId) {
      sync?.publishParentPos(route.bandId, myGpsPos);
      setSessions((prev) =>
        prev.map((s) => (s.bandId === route.bandId ? { ...s, parentPos: myGpsPos } : s))
      );
      return;
    }

    if (route.mode === 'wristband' && route.bandId) {
      sync?.publishChildPos(route.bandId, myGpsPos);
      setSessions((prev) =>
        prev.map((s) => (s.bandId === route.bandId ? { ...s, childPos: myGpsPos } : s))
      );
      return;
    }

    // Booth / Desktop device:
    // Keep ALL co-located children tightly unified at the exact same current spot (0 م)
    // unless a real external wristband phone (?w=BAND_ID) is actively transmitting or parent is using directional movement!
    if (parentNavPos) return;
    const now = Date.now();
    setSessions((prev) =>
      prev.map((s) => {
        if (s.status !== 'active') return s;
        const lastHighAccExternal = externalHighAccWristbandRef.current[s.bandId] || 0;
        if (now - lastHighAccExternal < 15000) return s;

        sync?.publishChildPos(s.bandId, myGpsPos);
        const cleanCal = s.calibration
          ? {
              ...s.calibration,
              latBias: 0,
              lngBias: 0,
              anchoredPoint: null,
            }
          : null;
        return { ...s, childPos: myGpsPos, calibration: cleanCal };
      })
    );
  }, [myGpsPos, parentNavPos, route.mode, route.bandId]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions]
  );

  const trackedSession = useMemo(() => {
    if (route.bandId) {
      return sessions.find((s) => s.bandId === route.bandId) || null;
    }
    return (
      activeSessions.find((s) => s.bandId === selectedBandId) || activeSessions[0] || null
    );
  }, [route.bandId, sessions, activeSessions, selectedBandId]);

  // AUTOMATIC CO-LOCATION ZERO-POINT CALIBRATION ON INITIAL PAIRING HANDSHAKE
  // Eliminates the 95m Laptop Wi-Fi vs Smartphone GPS offset automatically!
  useEffect(() => {
    if (!trackedSession || trackedSession.status !== 'active') return;
    const bandId = trackedSession.bandId;

    // Case 1: Parent smartphone (?p=BAND_ID) gets a true GPS fix (<=25m) while Booth/Wristband is missing or coarse (>30m)
    if (route.mode === 'parent' && isHighAccuracy(myGpsPos)) {
      const childIsMissingOrCoarse =
        !trackedSession.childPos || isCoarseFix(trackedSession.childPos);
      const anchorNotYetSet = !isHighAccuracy(trackedSession.calibration?.anchoredPoint);

      if (childIsMissingOrCoarse && anchorNotYetSet && !autoCalibratedBandsRef.current.has(bandId)) {
        autoCalibratedBandsRef.current.add(bandId);
        const trueAnchor: GpsPoint = { ...myGpsPos!, ts: Date.now(), isCoarse: false };
        const calibration: CalibrationState = {
          latBias: 0,
          lngBias: 0,
          anchoredPoint: trueAnchor,
          calibratedAt: Date.now(),
          version: (trackedSession.calibration?.version || 0) + 1,
        };
        const updatedSession: BandSession = {
          ...trackedSession,
          childPos: trueAnchor,
          parentPos: trueAnchor,
          calibration,
        };

        setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updatedSession : s)));
        syncRef.current?.publishCalibration(bandId, calibration);
        syncRef.current?.publishChildPos(bandId, trueAnchor);
        syncRef.current?.publishMeta(updatedSession);
        return;
      }

      // Case 2: Two high-accuracy smartphones (?p= and ?w=) first meet side-by-side -> zero out indoor multipath bias
      if (
        !trackedSession.calibration &&
        !autoCalibratedBandsRef.current.has(bandId) &&
        isHighAccuracy(trackedSession.childPos) &&
        trackedSession.childPos
      ) {
        const rawGap = haversineMeters(myGpsPos!, trackedSession.childPos);
        if (rawGap <= 25) {
          autoCalibratedBandsRef.current.add(bandId);
          const calibration: CalibrationState = {
            latBias: myGpsPos!.lat - trackedSession.childPos.lat,
            lngBias: myGpsPos!.lng - trackedSession.childPos.lng,
            anchoredPoint: null,
            calibratedAt: Date.now(),
            version: 1,
          };
          setSessions((prev) =>
            prev.map((s) => (s.bandId === bandId ? { ...s, calibration } : s))
          );
          syncRef.current?.publishCalibration(bandId, calibration);
        }
      }
    }

    // Case 3: Booth/Laptop sees Parent smartphone arrive with true GPS (<=25m) while Booth itself is coarse (>30m)
    if (
      route.mode === 'booth' &&
      isHighAccuracy(trackedSession.parentPos) &&
      trackedSession.parentPos &&
      (!trackedSession.childPos || isCoarseFix(trackedSession.childPos)) &&
      !isHighAccuracy(trackedSession.calibration?.anchoredPoint) &&
      !autoCalibratedBandsRef.current.has(bandId)
    ) {
      autoCalibratedBandsRef.current.add(bandId);
      const trueAnchor: GpsPoint = {
        ...trackedSession.parentPos,
        ts: Date.now(),
        isCoarse: false,
      };
      const calibration: CalibrationState = {
        latBias: 0,
        lngBias: 0,
        anchoredPoint: trueAnchor,
        calibratedAt: Date.now(),
        version: (trackedSession.calibration?.version || 0) + 1,
      };
      const updatedSession: BandSession = {
        ...trackedSession,
        childPos: trueAnchor,
        calibration,
      };
      setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updatedSession : s)));
      syncRef.current?.publishCalibration(bandId, calibration);
      syncRef.current?.publishChildPos(bandId, trueAnchor);
      syncRef.current?.publishMeta(updatedSession);
    }
  }, [trackedSession, myGpsPos, route.mode]);

  // Compute calibrated effective Parent & Child positions (always live & unified, never scattered!)
  const effectiveParentPos = useMemo(() => {
    if (parentNavPos) return parentNavPos;
    if (route.mode === 'parent') return myGpsPos || trackedSession?.parentPos || null;
    if (
      trackedSession?.parentPos &&
      externalParentLastSeenRef.current[trackedSession.bandId]
    ) {
      return trackedSession.parentPos;
    }
    if (myGpsPos) return myGpsPos;
    return trackedSession?.parentPos || trackedSession?.calibration?.anchoredPoint || null;
  }, [parentNavPos, route.mode, myGpsPos, trackedSession]);

  const effectiveChildPos = useMemo(() => {
    if (route.mode === 'wristband') return myGpsPos || trackedSession?.childPos || null;
    if (!trackedSession) return null;

    if (route.mode === 'booth') {
      const hasExternalBand =
        Date.now() - (externalHighAccWristbandRef.current[trackedSession.bandId] || 0) < 15000;
      if (!hasExternalBand && !parentNavPos && myGpsPos) {
        return myGpsPos;
      }
    }

    const rawChild = trackedSession.childPos || (route.mode === 'booth' ? myGpsPos : null);
    return applyCalibrationToChild(rawChild, trackedSession.calibration);
  }, [route.mode, myGpsPos, parentNavPos, trackedSession]);

  const liveDistanceMeters = useMemo(() => {
    if (!effectiveParentPos || !effectiveChildPos) return null;
    const rawDist = haversineMeters(effectiveParentPos, effectiveChildPos);
    return rawDist < 0.8 ? 0 : rawDist;
  }, [effectiveParentPos, effectiveChildPos]);

  // Sustained breach verification for live GPS (prevents 1-frame indoor GPS spikes from popping random Red Alerts!)
  const hasIndependentDevicesForTracked = useMemo(() => {
    if (!trackedSession) return false;
    if (parentNavPos) return true;
    if (route.mode === 'parent') return Boolean(trackedSession.childPos);
    const hasExtParent = Boolean(externalParentLastSeenRef.current[trackedSession.bandId]);
    const hasExtBand =
      Date.now() - (externalHighAccWristbandRef.current[trackedSession.bandId] || 0) < 15000;
    return hasExtParent || hasExtBand;
  }, [trackedSession, parentNavPos, route.mode]);

  useEffect(() => {
    if (!trackedSession || trackedSession.status !== 'active') {
      setVerifiedGpsBreach(false);
      return;
    }

    const bandId = trackedSession.bandId;
    if (safeLockByBand[bandId]) {
      setVerifiedGpsBreach(false);
      return;
    }

    // Directional Parent Movement mode: 100% deterministic & immediate breach evaluation
    if (parentNavPos) {
      const isBreaching =
        liveDistanceMeters !== null && liveDistanceMeters > trackedSession.safeRadiusMeters + 0.3;
      setVerifiedGpsBreach(isBreaching);
      return;
    }

    // Live GPS mode: require independent devices, reliable accuracy (not coarse Wi-Fi >35m),
    // and sustained breach for 2.5 continuous seconds before triggering the Red Alert screen
    const bothAccurate = !isCoarseFix(effectiveParentPos) && !isCoarseFix(effectiveChildPos);
    const isRawBreach =
      hasIndependentDevicesForTracked &&
      bothAccurate &&
      liveDistanceMeters !== null &&
      liveDistanceMeters > trackedSession.safeRadiusMeters + 1.0;

    if (!isRawBreach) {
      setVerifiedGpsBreach(false);
      return;
    }

    const confirmTimer = window.setTimeout(() => {
      setVerifiedGpsBreach(true);
    }, 2500);

    return () => {
      window.clearTimeout(confirmTimer);
    };
  }, [
    trackedSession,
    parentNavPos,
    liveDistanceMeters,
    safeLockByBand,
    hasIndependentDevicesForTracked,
    effectiveParentPos,
    effectiveChildPos,
  ]);

  // Build map markers for ALL active children at their EXACT true location (never scattered when co-located!)
  const allChildrenMapMarkers: ChildMapMarker[] = useMemo(() => {
    if (route.mode !== 'booth') return [];

    return activeSessions.flatMap((sess) => {
      const hasExternalBand =
        Date.now() - (externalHighAccWristbandRef.current[sess.bandId] || 0) < 15000;
      const rawChild =
        !hasExternalBand && !parentNavPos && myGpsPos ? myGpsPos : sess.childPos || myGpsPos;
      if (!rawChild) return [];

      const calibratedChild =
        !hasExternalBand && !parentNavPos && myGpsPos
          ? myGpsPos
          : applyCalibrationToChild(rawChild, sess.calibration) || rawChild;

      const hasExternalParent = Boolean(
        sess.parentPos && externalParentLastSeenRef.current[sess.bandId]
      );
      const refParent =
        parentNavPos ||
        (hasExternalParent ? sess.parentPos : null) ||
        myGpsPos ||
        sess.parentPos ||
        sess.calibration?.anchoredPoint ||
        null;

      const dist =
        refParent && calibratedChild
          ? (() => {
              const d = haversineMeters(refParent, calibratedChild);
              return d < 0.8 ? 0 : d;
            })()
          : null;

      const safeConfirmedAt = Math.max(
        sess.calibration?.safeConfirmedAt || 0,
        confirmedSafeAtByBand[sess.bandId] || 0
      );
      const isBandSafeLocked = Boolean(safeLockByBand[sess.bandId]);
      const hasTamper = sess.tamperActive && (sess.tamperAt || 0) > safeConfirmedAt + 1500;
      const canTriggerDist =
        Boolean(parentNavPos) ||
        ((hasExternalBand || hasExternalParent) &&
          !isCoarseFix(refParent) &&
          !isCoarseFix(calibratedChild));
      const hasDistAlert =
        !isBandSafeLocked &&
        canTriggerDist &&
        dist !== null &&
        dist > sess.safeRadiusMeters + (parentNavPos ? 0.3 : 1.0);

      return [
        {
          bandId: sess.bandId,
          childName: sess.childName,
          styleId: sess.styleId,
          pos: calibratedChild,
          distanceMeters: dist,
          isAlertActive: hasTamper || hasDistAlert,
          isSelected: sess.bandId === trackedSession?.bandId,
        },
      ];
    });
  }, [
    route.mode,
    activeSessions,
    myGpsPos,
    parentNavPos,
    safeLockByBand,
    confirmedSafeAtByBand,
    trackedSession?.bandId,
  ]);

  // Evaluate live two-way separation alert, user-placed Exit Gate proximity, and Tamper alert (100% deterministic!)
  const activeAlert: ActiveAlertKind | null = useMemo(() => {
    if (!trackedSession || trackedSession.status !== 'active') return null;

    const bandId = trackedSession.bandId;
    const safeConfirmedAt = Math.max(
      trackedSession.calibration?.safeConfirmedAt || 0,
      confirmedSafeAtByBand[bandId] || 0
    );
    const isBandSafeLocked = Boolean(safeLockByBand[bandId]);

    // 1. Tamper ONLY fires if a genuinely NEW tamper occurred AFTER safe confirmation
    if (trackedSession.tamperActive && (trackedSession.tamperAt || 0) > safeConfirmedAt + 1500) {
      return 'tamper';
    }

    // 2. Hard 45-second stabilization lock after clicking "تم الوصول للطفل" / "المنطقة الآمنة"
    if (isBandSafeLocked) {
      return null;
    }

    // 3. After confirmation (in live GPS mode), require fresh post-confirm accurate fixes
    if (safeConfirmedAt > 0 && !parentNavPos) {
      const parentFresh = (effectiveParentPos?.ts || 0) > safeConfirmedAt + 5000;
      const childFresh = (effectiveChildPos?.ts || 0) > safeConfirmedAt + 5000;
      const bothAccurate = !isCoarseFix(effectiveParentPos) && !isCoarseFix(effectiveChildPos);
      if (!parentFresh || !childFresh || !bothAccurate) {
        return null;
      }
    }

    // 4. Exit gate alert ONLY fires for gates the user explicitly placed AND when verified separated from parent
    if (
      verifiedGpsBreach &&
      effectiveChildPos &&
      trackedSession.exitGates.length > 0 &&
      liveDistanceMeters !== null &&
      liveDistanceMeters > Math.min(3.5, trackedSession.safeRadiusMeters)
    ) {
      const nearGate = trackedSession.exitGates.some(
        (gate) => haversineMeters(effectiveChildPos, gate) <= gate.radiusMeters
      );
      if (nearGate) return 'exit_gate';
    }

    // 5. Verified Distance Breach (zero random glitches!)
    if (verifiedGpsBreach) {
      return 'distance';
    }

    return null;
  }, [
    trackedSession,
    effectiveParentPos,
    effectiveChildPos,
    liveDistanceMeters,
    safeLockByBand,
    confirmedSafeAtByBand,
    verifiedGpsBreach,
    parentNavPos,
  ]);

  // Manage emergency alarm sound, browser Notification, and Auto-Clear on return
  useEffect(() => {
    if (route.mode === 'wristband') return;

    const bandId = trackedSession?.bandId;
    const prev = prevAlertKindRef.current;

    if (!activeAlert) {
      stopEmergencyAlarm();
      closeEmergencyNotification();
      if (prev !== null) {
        setSoundSilenced(false);
        setAlertMinimized(false);
        setGuidanceActive(false);
      }
      prevAlertKindRef.current = null;
      return;
    }

    // Brand-new active alert (after safe confirmation released or new tamper)
    if (prev === null || prev !== activeAlert) {
      if (bandId) {
        clearAlertSuppression(bandId);
      }
      setAlertMinimized(false);
      setGuidanceActive(false);
      setSoundSilenced(false);

      const childLabel = trackedSession?.childName || 'طفلك';
      const distRounded =
        liveDistanceMeters !== null ? Math.max(1, Math.round(liveDistanceMeters)) : 0;

      const body =
        activeAlert === 'tamper'
          ? 'تحذير أمني: محاولة فك سوار طفلك بدون تصريح'
          : activeAlert === 'exit_gate'
          ? `تحذير فوري: طفلك يقترب من بوابة الخروج — يبعد ${distRounded} متر عنك`
          : `تحذير: طفلك ${childLabel} على بُعد ${distRounded} متر منك`;

      sendEmergencyNotification(
        'تنبيه عاجل — SafeStep',
        body,
        `${bandId || 'band'}-${activeAlert}`,
        bandId
      );
    }

    if (!soundSilenced && !guidanceActive) {
      startEmergencyAlarm(bandId);
    } else {
      stopEmergencyAlarm();
      if (guidanceActive) {
        closeEmergencyNotification();
      }
    }

    prevAlertKindRef.current = activeAlert;
  }, [
    activeAlert,
    soundSilenced,
    guidanceActive,
    route.mode,
    trackedSession?.bandId,
    trackedSession?.childName,
    liveDistanceMeters,
  ]);

  useEffect(() => {
    return () => {
      stopEmergencyAlarm();
      closeEmergencyNotification();
      Object.values(safeLockTimersRef.current).forEach((id) => window.clearTimeout(id));
      safeLockTimersRef.current = {};
    };
  }, []);

  // Re-calibrate Child & Parent together at current real GPS spot (0 م • آمن) across MQTT & localStorage
  const performZeroPointCalibration = useCallback(
    (reason: 'reunion' | 'manual', freshFix?: GpsPoint | null) => {
      const now = Date.now();
      const targetBandId = trackedSession?.bandId || route.bandId || '';

      // 1. IMMEDIATELY and unconditionally kill all audio oscillators, vibration & OS notifications
      if (reason === 'reunion') {
        if (targetBandId) {
          lockBandSafe(targetBandId, now, 45000);
        } else {
          suppressAlertsImmediately(undefined, 45000);
        }
        setSoundSilenced(true);
        setAlertMinimized(false);
        setGuidanceActive(false);
      }

      if (!trackedSession) {
        if (reason === 'reunion') {
          playSoftConfirm();
          showToast('success', 'تم الوصول للطفل وتأمين النطاق', 'تم إيقاف جميع التنبيهات فوراً');
        }
        return;
      }

      const bandId = trackedSession.bandId;

      // 2. Determine the current parent reference position cleanly
      const parentPoint =
        freshFix ||
        (route.mode === 'parent' ? myGpsPos : trackedSession.parentPos) ||
        trackedSession.parentPos ||
        myGpsPos ||
        trackedSession.childPos;

      if (!parentPoint) {
        // Even without GPS yet, persist safeConfirmedAt & clear tamper over MQTT so alerts never repeat
        const fallbackCalibration: CalibrationState = {
          latBias: trackedSession.calibration?.latBias ?? 0,
          lngBias: trackedSession.calibration?.lngBias ?? 0,
          anchoredPoint: trackedSession.calibration?.anchoredPoint ?? null,
          calibratedAt: now,
          safeConfirmedAt: reason === 'reunion' ? now : trackedSession.calibration?.safeConfirmedAt,
          version: (trackedSession.calibration?.version || 0) + 1,
        };
        const updatedFallback: BandSession = {
          ...trackedSession,
          calibration: fallbackCalibration,
          tamperActive: false,
        };
        setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updatedFallback : s)));
        syncRef.current?.publishCalibration(bandId, fallbackCalibration);
        syncRef.current?.publishTamper(bandId, false);
        syncRef.current?.publishMeta(updatedFallback);
        playSoftConfirm();
        showToast('success', 'تم الوصول للطفل وتأمين النطاق', 'تم إيقاف جميع التنبيهات فوراً');
        return;
      }

      const rawChild = trackedSession.childPos || (route.mode === 'booth' ? myGpsPos : null);
      const childIsCoarseOrMissing = !rawChild || isCoarseFix(rawChild);

      // ALWAYS compute exact lat/lng bias between current parentPoint and rawChild so that
      // subsequent GPS packets from either device remain locked at 0m instead of snapping back!
      const latBias = rawChild ? parentPoint.lat - rawChild.lat : 0;
      const lngBias = rawChild ? parentPoint.lng - rawChild.lng : 0;

      const calibration: CalibrationState = {
        latBias,
        lngBias,
        anchoredPoint: childIsCoarseOrMissing ? { ...parentPoint, ts: now } : null,
        calibratedAt: now,
        safeConfirmedAt: reason === 'reunion' ? now : trackedSession.calibration?.safeConfirmedAt,
        version: (trackedSession.calibration?.version || 0) + 1,
      };

      const updatedSession: BandSession = {
        ...trackedSession,
        parentPos: { ...parentPoint, ts: now },
        childPos: rawChild ? { ...rawChild, ts: now } : { ...parentPoint, ts: now },
        calibration,
        tamperActive: false,
      };

      // Reset any directional movement override cleanly on reunion/calibration
      setParentNavPos(null);
      setVerifiedGpsBreach(false);
      autoCalibratedBandsRef.current.add(bandId);

      setSessions((prev) =>
        prev.map((s) => {
          if (s.bandId === bandId) return updatedSession;
          // On Booth manual calibration, keep all other co-located children unified at the exact same spot
          if (
            route.mode === 'booth' &&
            s.status === 'active' &&
            now - (externalHighAccWristbandRef.current[s.bandId] || 0) >= 15000
          ) {
            const unifiedPoint = { ...parentPoint, ts: now };
            syncRef.current?.publishChildPos(s.bandId, unifiedPoint);
            return {
              ...s,
              childPos: unifiedPoint,
              calibration: null,
            };
          }
          return s;
        })
      );

      syncRef.current?.publishCalibration(bandId, calibration);
      syncRef.current?.publishTamper(bandId, false);
      syncRef.current?.publishMeta(updatedSession);
      if (!rawChild) {
        syncRef.current?.publishChildPos(bandId, { ...parentPoint, ts: now });
      }
      if (route.mode === 'parent') {
        syncRef.current?.publishParentPos(bandId, { ...parentPoint, ts: now });
      }

      if (reason !== 'reunion') {
        stopEmergencyAlarm();
        closeEmergencyNotification();
        setSoundSilenced(false);
        setAlertMinimized(false);
        setGuidanceActive(false);
      }

      playSoftConfirm();

      if (reason === 'reunion') {
        showToast('success', 'تم الوصول للطفل وتأمين النطاق', 'تم إيقاف التنبيه ومطابقة الموقع (0 م)');
      } else {
        showToast('success', 'تم تحديث ومطابقة موقع جميع الأجهزة (0 م)');
      }
    },
    [trackedSession, myGpsPos, route.mode, route.bandId, showToast, lockBandSafe]
  );

  // Action 1 on Red Alert: "الرجوع للطفل" -> Silence alarm & close OS notification into calm directional map guidance
  const handleReturnToChild = useCallback(() => {
    stopEmergencyAlarm();
    closeEmergencyNotification();
    setSoundSilenced(true);
    setAlertMinimized(true);
    setGuidanceActive(true);
    if (route.mode === 'booth') {
      setActiveTab('track');
    }
  }, [route.mode]);

  // Action 2 on Red Alert & Guidance Card: "تم الوصول للطفل" -> Clear alert, stop alarm, sync 0m reunion across MQTT
  const handleArrivedAtChild = useCallback(() => {
    performZeroPointCalibration('reunion');
  }, [performZeroPointCalibration]);

  // Parent Directional Movement: Move Parent pin N/S/E/W in meters while keeping children anchored
  const handleMoveParentDirection = useCallback(
    (northMeters: number, eastMeters: number) => {
      const origin = parentNavPos || effectiveParentPos || myGpsPos;
      if (!origin) {
        showToast('info', 'انتظر تحديد الموقع أولاً');
        return;
      }

      const now = Date.now();
      // If starting directional movement from co-located Booth state, snapshot children cleanly at their current real spot
      if (!parentNavPos && route.mode === 'booth') {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.status !== 'active') return s;
            const anchorPos = s.childPos || myGpsPos || origin;
            return { ...s, childPos: anchorPos, calibration: null };
          })
        );
      }

      const shifted = offsetMeters(origin, northMeters, eastMeters);
      const nextParent: GpsPoint = {
        lat: shifted.lat,
        lng: shifted.lng,
        accuracy: 3,
        speed: 1.5,
        ts: now,
        isCoarse: false,
      };
      setParentNavPos(nextParent);

      // If presenter explicitly moves Parent away beyond safeRadiusMeters via directional arrows,
      // release any prior post-reunion lock so the Red Alert triggers deterministically on cue
      if (trackedSession && effectiveChildPos) {
        const nextDist = haversineMeters(nextParent, effectiveChildPos);
        if (nextDist > trackedSession.safeRadiusMeters + 0.3 && safeLockByBand[trackedSession.bandId]) {
          clearAlertSuppression(trackedSession.bandId);
          setSafeLockByBand((prev) => ({ ...prev, [trackedSession.bandId]: false }));
        }
      }

      if (route.mode === 'parent' && route.bandId) {
        syncRef.current?.publishParentPos(route.bandId, nextParent);
      }
    },
    [
      parentNavPos,
      effectiveParentPos,
      effectiveChildPos,
      trackedSession,
      safeLockByBand,
      myGpsPos,
      route.mode,
      route.bandId,
      showToast,
    ]
  );

  // Parent Directional Movement: Step directly along the compass bearing toward the selected child
  const handleStepTowardChild = useCallback(() => {
    const currentParent = parentNavPos || effectiveParentPos || myGpsPos;
    const targetChild = effectiveChildPos;
    if (!currentParent || !targetChild) return;

    const dist = haversineMeters(currentParent, targetChild);
    if (dist <= 1.2) {
      // Reached the child! Snap cleanly to 0m and stop alert immediately
      setParentNavPos({
        lat: targetChild.lat,
        lng: targetChild.lng,
        accuracy: 3,
        speed: 0,
        ts: Date.now(),
        isCoarse: false,
      });
      if (activeAlert) {
        performZeroPointCalibration('reunion', {
          lat: targetChild.lat,
          lng: targetChild.lng,
          accuracy: 3,
          speed: 0,
          ts: Date.now(),
          isCoarse: false,
        });
      }
      return;
    }

    const stepMeters = Math.min(1.6, dist);
    const bearingRad = (computeBearingDegrees(currentParent, targetChild) * Math.PI) / 180;
    const northStep = Math.cos(bearingRad) * stepMeters;
    const eastStep = Math.sin(bearingRad) * stepMeters;
    handleMoveParentDirection(northStep, eastStep);
  }, [
    parentNavPos,
    effectiveParentPos,
    myGpsPos,
    effectiveChildPos,
    activeAlert,
    performZeroPointCalibration,
    handleMoveParentDirection,
  ]);

  const handleResetParentMovement = useCallback(() => {
    setParentNavPos(null);
    setVerifiedGpsBreach(false);
    stopEmergencyAlarm();
    closeEmergencyNotification();
    showToast('success', 'تمت العودة لموقع GPS الحقيقي');
  }, [showToast]);

  // Delete a single child cleanly from map, pills, QR print, alerts & localStorage
  const handleDeleteChild = useCallback(
    (bandId: string) => {
      const target = sessions.find((s) => s.bandId === bandId);
      suppressAlertsImmediately(bandId, 10000);
      delete childFiltersRef.current[bandId];
      delete parentFiltersRef.current[bandId];
      delete externalHighAccWristbandRef.current[bandId];
      delete externalParentLastSeenRef.current[bandId];
      delete confirmedSafeAtRef.current[bandId];
      if (safeLockTimersRef.current[bandId] !== undefined) {
        window.clearTimeout(safeLockTimersRef.current[bandId]);
        delete safeLockTimersRef.current[bandId];
      }

      if (target && target.status === 'active') {
        syncRef.current?.publishTamper(bandId, false);
        syncRef.current?.publishMeta({
          ...target,
          status: 'returned',
          returnedAt: Date.now(),
          tamperActive: false,
        });
      }

      setSessions((prev) => {
        const remaining = prev.filter((s) => s.bandId !== bandId);
        const nextActive = remaining.find((s) => s.status === 'active');
        setSelectedBandId((curr) => (curr === bandId ? nextActive?.bandId || '' : curr));
        if (!nextActive) {
          setParentNavPos(null);
          setVerifiedGpsBreach(false);
          setSettingsOpen(false);
        }
        return remaining;
      });

      if (target) {
        showToast('info', `تم حذف ${target.childName} من الخريطة`);
      }
    },
    [sessions, showToast]
  );

  // Delete all children at once
  const handleDeleteAllChildren = useCallback(() => {
    stopEmergencyAlarm();
    closeEmergencyNotification();
    sessions.forEach((s) => {
      if (s.status === 'active') {
        syncRef.current?.publishTamper(s.bandId, false);
        syncRef.current?.publishMeta({
          ...s,
          status: 'returned',
          returnedAt: Date.now(),
          tamperActive: false,
        });
      }
    });
    childFiltersRef.current = {};
    parentFiltersRef.current = {};
    externalHighAccWristbandRef.current = {};
    externalParentLastSeenRef.current = {};
    confirmedSafeAtRef.current = {};
    Object.values(safeLockTimersRef.current).forEach((id) => window.clearTimeout(id));
    safeLockTimersRef.current = {};

    setSessions([]);
    setSelectedBandId('');
    setParentNavPos(null);
    setVerifiedGpsBreach(false);
    setSettingsOpen(false);
    showToast('info', 'تم حذف جميع الأطفال من الخريطة');
  }, [sessions, showToast]);

  // Ultra-precise live GPS refresh (runs multi-sample GNSS burst & resets Kalman filter to sharpest lock)
  const handleRefreshGps = useCallback(() => {
    manualLocationLockedRef.current = false;
    setParentNavPos(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;

    acquireUltraPreciseFix({
      maxDurationMs: 2800,
      targetSamples: 4,
      idealAccuracyMeters: 5,
    }).then((bestFix) => {
      if (!bestFix) return;
      const seeded = myGpsFilterRef.current.seed(bestFix);
      setMyGpsPos(seeded);
      setGpsError(null);
    });
  }, []);

  // Optional 1-tap exact location pinning on map (useful on desktops/laptops where Wi-Fi geolocation is inaccurate)
  const handleSetManualLocation = useCallback(
    (lat: number, lng: number) => {
      const now = Date.now();
      const pinned: GpsPoint = {
        lat,
        lng,
        accuracy: 3,
        speed: 0,
        ts: now,
        isCoarse: false,
      };
      manualLocationLockedRef.current = true;
      setParentNavPos(null);
      myGpsFilterRef.current.seed(pinned);
      setMyGpsPos(pinned);
      setGpsError(null);

      if (route.mode === 'booth') {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.status !== 'active') return s;
            const hasExternalBand =
              now - (externalHighAccWristbandRef.current[s.bandId] || 0) < 15000;
            const updated: BandSession = {
              ...s,
              childPos: hasExternalBand ? s.childPos : pinned,
              calibration: hasExternalBand ? s.calibration : null,
            };
            syncRef.current?.publishMeta(updated);
            if (!hasExternalBand) {
              syncRef.current?.publishChildPos(s.bandId, pinned);
            }
            return updated;
          })
        );
      } else if (route.mode === 'parent' && route.bandId) {
        syncRef.current?.publishParentPos(route.bandId, pinned);
        setSessions((prev) =>
          prev.map((s) => (s.bandId === route.bandId ? { ...s, parentPos: pinned } : s))
        );
      }

      playSoftConfirm();
      showToast('success', 'تم تثبيت موقعك الحقيقي على الخريطة');
    },
    [route.mode, route.bandId, showToast]
  );

  // Map Corner Button: "تحديث ومطابقة الموقع الحالي" (runs ultra-precise GNSS burst before zero-point lock)
  const handleCalibrateNow = useCallback(() => {
    manualLocationLockedRef.current = false;
    setParentNavPos(null);
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      acquireUltraPreciseFix({
        maxDurationMs: 2800,
        targetSamples: 4,
        idealAccuracyMeters: 5,
      }).then((bestFix) => {
        if (bestFix) {
          const seeded = myGpsFilterRef.current.seed(bestFix);
          setMyGpsPos(seeded);
          setGpsError(null);
          performZeroPointCalibration('manual', seeded);
        } else {
          performZeroPointCalibration('manual');
        }
      });
    } else {
      performZeroPointCalibration('manual');
    }
  }, [performZeroPointCalibration]);

  // Issue one or multiple wristband sessions in a batch with the exact same unified safe distance & real location
  const handleIssueBands = useCallback(
    (
      entries: Array<{ childName: string; styleId: BandStyleId }>,
      safeRadiusMeters: number
    ): BandSession[] => {
      if (entries.length === 0) return [];
      const now = Date.now();
      const anchorSpot = myGpsPos;

      const created: BandSession[] = entries.map((entry, idx) => {
        const bandId = createNumericBandId();
        const returnPin = createReturnPin();
        return {
          bandId,
          childName: entry.childName,
          styleId: entry.styleId,
          returnPin,
          safeRadiusMeters,
          createdAt: now + idx,
          status: 'active',
          childPos: anchorSpot,
          parentPos: null,
          calibration: null,
          exitGates: [],
          tamperActive: false,
        };
      });

      setGlobalSafeRadiusMeters(safeRadiusMeters);
      setParentNavPos(null);
      setSessions((prev) => {
        // Keep all active children synchronized to the same unified safe distance & spot
        const updatedExisting = prev.map((s) =>
          s.status === 'active'
            ? {
                ...s,
                safeRadiusMeters,
                ...(anchorSpot && now - (externalHighAccWristbandRef.current[s.bandId] || 0) >= 15000
                  ? { childPos: anchorSpot, calibration: null }
                  : {}),
              }
            : s
        );
        return [...created, ...updatedExisting];
      });
      setSelectedBandId(created[0].bandId);

      created.forEach((sess) => {
        syncRef.current?.subscribeBand(sess.bandId);
        syncRef.current?.publishMeta(sess);
        if (sess.childPos) {
          syncRef.current?.publishChildPos(sess.bandId, sess.childPos);
        }
      });

      playSoftConfirm();
      if (created.length === 1) {
        showToast('success', 'تم تفعيل وقفل السوار', created[0].childName);
      } else {
        showToast(
          'success',
          `تم تفعيل ${created.length} أساور بنجاح`,
          `مسافة الأمان الموحدة ${safeRadiusMeters} م`
        );
      }
      return created;
    },
    [myGpsPos, showToast]
  );

  // Return & unlock wristband with 4-digit Return Code (wrong PIN fires real tamper alert!)
  const handleVerifyReturn = useCallback(
    (bandId: string, pin: string): { ok: boolean; reason?: string } => {
      const target = sessions.find((s) => s.bandId === bandId && s.status === 'active');
      if (!target) {
        return { ok: false, reason: 'الجلسة غير نشطة' };
      }
      if (pin !== target.returnPin) {
        syncRef.current?.publishTamper(bandId, true);
        setSessions((prev) =>
          prev.map((s) =>
            s.bandId === bandId ? { ...s, tamperActive: true, tamperAt: Date.now() } : s
          )
        );
        return { ok: false, reason: 'رمز غير صحيح — تم إرسال تنبيه أمني لولي الأمر' };
      }

      const updated: BandSession = {
        ...target,
        status: 'returned',
        returnedAt: Date.now(),
        tamperActive: false,
      };

      setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updated : s)));
      syncRef.current?.publishTamper(bandId, false);
      syncRef.current?.publishMeta(updated);
      playSoftConfirm();
      showToast('success', 'تم فتح القفل وتسليم السوار', target.childName);
      return { ok: true };
    },
    [sessions, showToast]
  );

  // Update unified safe distance for ALL active children at once
  const handleUpdateAllSafeRadius = useCallback((radius: number) => {
    setGlobalSafeRadiusMeters(radius);
    setSessions((prev) =>
      prev.map((s) => {
        if (s.status !== 'active') return s;
        const updated = { ...s, safeRadiusMeters: radius };
        syncRef.current?.publishMeta(updated);
        return updated;
      })
    );
  }, []);

  const handleAddExitGate = useCallback(
    (lat: number, lng: number) => {
      if (!trackedSession) {
        showToast('info', 'أصدر سواراً أولاً لتحديد البوابات');
        return;
      }
      const nextNum = trackedSession.exitGates.length + 1;
      const updated: BandSession = {
        ...trackedSession,
        exitGates: [
          ...trackedSession.exitGates,
          {
            id: `gate-${Date.now()}`,
            name: `بوابة ${nextNum}`,
            lat,
            lng,
            radiusMeters: DEFAULT_GATE_RADIUS_METERS,
          },
        ],
      };
      setSessions((prev) =>
        prev.map((s) => (s.bandId === trackedSession.bandId ? updated : s))
      );
      syncRef.current?.publishMeta(updated);
      showToast('success', `تمت إضافة بوابة ${nextNum}`);
    },
    [trackedSession, showToast]
  );

  // LOCKED PARENT PHONE VIEW (?p=BAND_ID)
  if (route.mode === 'parent' && route.bandId) {
    return (
      <>
        {quotaBanner}
        <ParentLockedView
          bandId={route.bandId}
          session={trackedSession}
          parentPos={effectiveParentPos}
          childPos={effectiveChildPos}
          distanceMeters={liveDistanceMeters}
          activeAlert={activeAlert}
          connectionStatus={connectionStatus}
          gpsError={gpsError}
          soundSilenced={soundSilenced}
          alertMinimized={alertMinimized}
          guidanceActive={guidanceActive}
          onToggleSilence={() => setSoundSilenced((prev) => !prev)}
          onReturnToChild={handleReturnToChild}
          onArrivedAtChild={handleArrivedAtChild}
          onExpandAlert={() => {
            setAlertMinimized(false);
            setGuidanceActive(false);
          }}
          onCalibrateNow={handleCalibrateNow}
          onRefreshGps={handleRefreshGps}
          onSetManualLocation={handleSetManualLocation}
          onMoveParentDirection={handleMoveParentDirection}
          onStepTowardChild={handleStepTowardChild}
          onResetParentMovement={handleResetParentMovement}
          isParentManualMoving={Boolean(parentNavPos)}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // WRISTBAND GPS TRANSMITTER VIEW (?w=BAND_ID)
  if (route.mode === 'wristband' && route.bandId) {
    return (
      <>
        <WristbandUnitView
          bandId={route.bandId}
          session={trackedSession}
          livePos={myGpsPos}
          connectionStatus={connectionStatus}
          gpsError={gpsError}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // MAIN BOOTH WORKSPACE
  return (
    <div className="relative min-h-[100dvh] bg-[#F5F5F7] text-[#1D1D1F]">
      {quotaBanner}
      <DynamicIslandPill
        connectionStatus={connectionStatus}
        gpsReady={Boolean(myGpsPos)}
        activeAlert={activeAlert}
        distanceMeters={liveDistanceMeters}
        childName={trackedSession?.childName}
        onClickAlert={() => {
          setAlertMinimized(false);
          setGuidanceActive(false);
        }}
      />

      {activeTab === 'track' && (
        <div className="relative w-full h-[100dvh] overflow-hidden">
          <LiveGpsMap
            parentPos={effectiveParentPos}
            childPos={trackedSession ? effectiveChildPos : null}
            childName={trackedSession?.childName}
            childStyleId={trackedSession?.styleId}
            childrenMarkers={allChildrenMapMarkers}
            onSelectChild={setSelectedBandId}
            safeRadiusMeters={globalSafeRadiusMeters}
            distanceMeters={trackedSession ? liveDistanceMeters : null}
            isAlertActive={Boolean(activeAlert)}
            guidanceActive={guidanceActive}
            exitGates={trackedSession?.exitGates || []}
            canAddGate={Boolean(trackedSession)}
            onAddExitGate={handleAddExitGate}
            onCalibrateNow={trackedSession ? handleCalibrateNow : undefined}
            onRefreshGps={handleRefreshGps}
            onSetManualLocation={handleSetManualLocation}
            onMoveParentDirection={handleMoveParentDirection}
            onStepTowardChild={trackedSession ? handleStepTowardChild : undefined}
            onResetParentMovement={handleResetParentMovement}
            isParentManualMoving={Boolean(parentNavPos)}
            onArrivedAtChild={handleArrivedAtChild}
          />

          {/* Top-Right Floating Active Child Selector (with quick delete ×) & Unified Safe Distance Control */}
          {trackedSession ? (
            <div className="no-print fixed right-4 top-20 z-[1150] flex flex-col items-end gap-2 max-w-[calc(100vw-5.5rem)]">
              <div className="flex items-center gap-2 flex-wrap justify-end">
                {activeSessions.map((sess) => {
                  const selected = sess.bandId === trackedSession.bandId;
                  const style = BAND_STYLE_MAP[sess.styleId] || BAND_STYLE_MAP.midnight;
                  return (
                    <div
                      key={sess.bandId}
                      className={`pr-1.5 pl-1.5 py-1 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-all ${
                        selected
                          ? 'bg-[#1D1D1F] text-white shadow-[0_6px_20px_rgba(0,0,0,0.16)]'
                          : 'ios-glass text-[#1D1D1F] hover:bg-white'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedBandId(sess.bandId)}
                        className="flex items-center gap-2 pl-1 active:scale-95 transition-transform"
                      >
                        <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center overflow-hidden shrink-0">
                          <img
                            src={style.imageUrl}
                            alt={style.name}
                            referrerPolicy="no-referrer"
                            className="w-5 h-5 object-contain mix-blend-multiply"
                          />
                        </span>
                        <span>{sess.childName}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteChild(sess.bandId)}
                        title={`حذف ${sess.childName}`}
                        aria-label={`حذف ${sess.childName}`}
                        className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors ${
                          selected
                            ? 'text-white/70 hover:text-white hover:bg-white/15'
                            : 'text-[#86868B] hover:text-[#FF3B30] hover:bg-[#FF3B30]/10'
                        }`}
                      >
                        <X className="w-3 h-3" strokeWidth={2.4} />
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                  title="إعدادات الأطفال ومسافة الأمان"
                  aria-label="إعدادات الأطفال ومسافة الأمان"
                  className="ios-glass w-10 h-10 rounded-full flex items-center justify-center text-[#1D1D1F] hover:bg-white transition-transform active:scale-95"
                >
                  {settingsOpen ? (
                    <X className="w-4 h-4" strokeWidth={2} />
                  ) : (
                    <SlidersHorizontal className="w-4 h-4" strokeWidth={1.85} />
                  )}
                </button>
              </div>

              {settingsOpen && (
                <div className="ios-glass rounded-3xl p-4 w-72 space-y-3">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-semibold text-[#6E6E73]">
                      مسافة الأمان لجميع الأطفال
                    </span>
                    <span className="font-bold text-[#007AFF] tabular-nums shrink-0">
                      {globalSafeRadiusMeters} متر
                    </span>
                  </div>
                  <input
                    type="range"
                    min={3}
                    max={25}
                    step={1}
                    value={globalSafeRadiusMeters}
                    onChange={(e) => handleUpdateAllSafeRadius(Number(e.target.value))}
                    className="w-full accent-[#007AFF]"
                  />
                  <div className="flex items-center justify-between text-[11px] text-[#6E6E73] pt-1 border-t border-[#E5E5EA]">
                    <span>المسافة الحالية ({trackedSession.childName})</span>
                    <span className="font-bold text-[#1D1D1F] tabular-nums">
                      {liveDistanceMeters !== null
                        ? formatDistanceArabic(liveDistanceMeters)
                        : '0 م'}
                    </span>
                  </div>

                  {/* Manage & Delete Active Children List */}
                  <div className="pt-2 border-t border-[#E5E5EA] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-[#6E6E73]">
                        الأطفال المضافون ({activeSessions.length})
                      </span>
                      {activeSessions.length > 1 && (
                        <button
                          type="button"
                          onClick={handleDeleteAllChildren}
                          className="text-[11px] font-bold text-[#FF3B30] hover:underline flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" strokeWidth={2} />
                          <span>حذف الكل</span>
                        </button>
                      )}
                    </div>
                    <div className="max-h-36 overflow-y-auto space-y-1 pl-0.5">
                      {activeSessions.map((sess) => {
                        const style = BAND_STYLE_MAP[sess.styleId] || BAND_STYLE_MAP.midnight;
                        return (
                          <div
                            key={sess.bandId}
                            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-2xl bg-white/70"
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedBandId(sess.bandId)}
                              className="flex items-center gap-2 min-w-0 flex-1 text-right"
                            >
                              <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center overflow-hidden shrink-0 border border-black/5">
                                <img
                                  src={style.imageUrl}
                                  alt={style.name}
                                  referrerPolicy="no-referrer"
                                  className="w-5 h-5 object-contain mix-blend-multiply"
                                />
                              </span>
                              <span className="text-xs font-semibold text-[#1D1D1F] truncate">
                                {sess.childName}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteChild(sess.bandId)}
                              title={`حذف ${sess.childName}`}
                              aria-label={`حذف ${sess.childName}`}
                              className="w-7 h-7 rounded-full bg-[#FF3B30]/10 hover:bg-[#FF3B30] text-[#FF3B30] hover:text-white flex items-center justify-center shrink-0 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={2} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="no-print fixed bottom-28 left-1/2 -translate-x-1/2 z-[1150] ios-glass rounded-full pl-3 pr-5 py-2.5 flex items-center gap-4 max-w-[calc(100vw-2rem)]">
              <span className="text-xs sm:text-sm font-semibold text-[#1D1D1F] whitespace-nowrap">
                {gpsError || 'لا يوجد سوار نشط حالياً'}
              </span>
              <button
                type="button"
                onClick={() => setActiveTab('issue')}
                className="px-4 py-2 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-transform active:scale-95"
              >
                <PlusCircle className="w-3.5 h-3.5" strokeWidth={2} />
                <span>إصدار سوار</span>
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'issue' && (
        <IssueBandView
          globalSafeRadiusMeters={globalSafeRadiusMeters}
          onChangeGlobalSafeRadius={handleUpdateAllSafeRadius}
          onIssueBands={handleIssueBands}
          onGoToTracking={(bandId) => {
            setSelectedBandId(bandId);
            setActiveTab('track');
          }}
          onGoToPrint={() => setActiveTab('print')}
          onShowToast={showToast}
        />
      )}

      {activeTab === 'print' && (
        <QrPrintView
          sessions={sessions}
          onGoToIssue={() => setActiveTab('issue')}
          onShowToast={showToast}
        />
      )}

      {activeTab === 'return' && (
        <ReturnBandView sessions={sessions} onVerifyReturn={handleVerifyReturn} />
      )}

      {/* Always-Fixed Floating "+" Icon Button across Track / Print / Return tabs */}
      {activeTab !== 'issue' && (
        <button
          type="button"
          onClick={() => setActiveTab('issue')}
          title="إضافة طفل آخر"
          aria-label="إضافة طفل آخر"
          className="no-print fixed bottom-24 right-5 z-[1160] w-14 h-14 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white shadow-[0_12px_30px_rgba(0,122,255,0.42)] flex items-center justify-center transition-transform hover:scale-105 active:scale-95"
        >
          <Plus className="w-7 h-7" strokeWidth={2.4} />
        </button>
      )}

      <FloatingDock
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeCount={activeSessions.length}
      />

      {trackedSession && (
        <RedAlertOverlay
          alertKind={activeAlert}
          childName={trackedSession.childName}
          distanceMeters={liveDistanceMeters}
          soundSilenced={soundSilenced}
          minimizedToMap={alertMinimized}
          onToggleSilence={() => setSoundSilenced((prev) => !prev)}
          onReturnToChild={handleReturnToChild}
          onArrivedAtChild={handleArrivedAtChild}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
