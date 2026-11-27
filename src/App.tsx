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
  bearingToArabicDirection,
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
import {
  needsMotionPermissionPrompt,
  requestMotionSensorPermission,
  StepDeadReckoningTracker,
} from './utils/stepTracker';
import { IssueBandView } from './views/IssueBandView';
import { ParentLockedView } from './views/ParentLockedView';
import { QrPrintView } from './views/QrPrintView';
import { ReturnBandView } from './views/ReturnBandView';
import { WristbandUnitView } from './views/WristbandUnitView';

const STORAGE_SESSIONS_KEY = 'safestep_ios_sessions_v2';
const STORAGE_PINNED_LOC_KEY = 'safestep_pinned_location_v1';

function isFakeFallbackPoint(pt: GpsPoint | null | undefined): boolean {
  if (!pt) return false;
  return (
    !Number.isFinite(pt.lat) ||
    !Number.isFinite(pt.lng) ||
    pt.accuracy >= 999 ||
    (Math.abs(pt.lat - 30.0292) < 0.0001 && Math.abs(pt.lng - 31.4085) < 0.0001 && pt.accuracy > 500)
  );
}

function loadPinnedLocation(): GpsPoint | null {
  try {
    const raw = localStorage.getItem(STORAGE_PINNED_LOC_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GpsPoint;
    if (!parsed || !Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lng)) return null;
    return {
      lat: parsed.lat,
      lng: parsed.lng,
      accuracy: 2,
      speed: 0,
      ts: Date.now(),
      isCoarse: false,
      steps: 0,
      moved: false,
    };
  } catch {
    return null;
  }
}

function savePinnedLocation(pt: GpsPoint | null): void {
  try {
    if (!pt) {
      localStorage.removeItem(STORAGE_PINNED_LOC_KEY);
    } else {
      localStorage.setItem(
        STORAGE_PINNED_LOC_KEY,
        JSON.stringify({ lat: pt.lat, lng: pt.lng, accuracy: 2, ts: Date.now() })
      );
    }
  } catch {
    // Ignore storage errors
  }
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
  const initialPinned = useMemo(() => loadPinnedLocation(), []);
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

  // Real GPS state (2D Kalman filtered) + Persisted User Pin + Step Dead Reckoning + Directional Movement
  const [myGpsPos, setMyGpsPos] = useState<GpsPoint | null>(initialPinned);
  const [isLocationPinned, setIsLocationPinned] = useState<boolean>(Boolean(initialPinned));
  const [parentNavPos, setParentNavPos] = useState<GpsPoint | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [verifiedGpsBreach, setVerifiedGpsBreach] = useState(false);
  const [stepCount, setStepCount] = useState(0);
  // Default OFF so sitting at a table or tapping the phone NEVER creates phantom walking steps!
  const [walkingSensorEnabled, setWalkingSensorEnabled] = useState(false);
  const [motionPermNeeded, setMotionPermNeeded] = useState<boolean>(() =>
    needsMotionPermissionPrompt()
  );

  // MQTT, Step Tracker & Precision GNSS Kalman filter instances
  const [connectionStatus, setConnectionStatus] = useState<MqttConnectionStatus>('connecting');
  const syncRef = useRef<SafeStepRealtimeSync | null>(null);
  const externalHighAccWristbandRef = useRef<Record<string, number>>({});
  const externalParentLastSeenRef = useRef<Record<string, number>>({});
  const manualLocationLockedRef = useRef(Boolean(initialPinned));
  const autoCalibratedBandsRef = useRef<Set<string>>(new Set());
  const myGpsFilterRef = useRef<GpsKalmanFilter>(new GpsKalmanFilter());
  const childFiltersRef = useRef<Record<string, GpsKalmanFilter>>({});
  const parentFiltersRef = useRef<Record<string, GpsKalmanFilter>>({});
  const stepTrackerRef = useRef<StepDeadReckoningTracker | null>(null);
  const localMovedRef = useRef(false);
  const lastStepAtRef = useRef(0);
  const myGpsPosRef = useRef<GpsPoint | null>(null);
  const parentNavPosRef = useRef<GpsPoint | null>(null);
  const trackedSessionRef = useRef<BandSession | null>(null);
  const safeLockByBandRef = useRef<Record<string, boolean>>({});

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

  // Clean floating settings popover & map pin-sheet coordination
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mapPinModeOpen, setMapPinModeOpen] = useState(false);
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
          // When remote wristband/booth sends live moved coordinates, seed directly & drop stale anchoredPoint
          const filtered =
            pos.moved && (pos.steps || 0) >= 1
              ? { ...childFiltersRef.current[bandId].seed(pos), steps: pos.steps, moved: true }
              : { ...childFiltersRef.current[bandId].update(pos), steps: pos.steps, moved: pos.moved };
          return prev.map((s) => {
            if (s.bandId !== bandId) return s;
            const nextCal = pos.moved
              ? pos.accuracy <= 5
                ? null
                : s.calibration
                ? { ...s.calibration, anchoredPoint: null }
                : null
              : s.calibration;
            return { ...s, childPos: filtered, calibration: nextCal };
          });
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
            const filtered =
              pos.moved && (pos.steps || 0) >= 1
                ? { ...parentFiltersRef.current[bandId].seed(pos), steps: pos.steps, moved: true }
                : { ...parentFiltersRef.current[bandId].update(pos), steps: pos.steps, moved: pos.moved };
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
        // If the other device confirmed reunion ("تم الوصول / المنطقة الآمنة"), immediately stop all alerts & reset steps here too
        if (
          calibration.safeConfirmedAt &&
          calibration.safeConfirmedAt > (confirmedSafeAtRef.current[bandId] || 0)
        ) {
          lockBandSafe(bandId, calibration.safeConfirmedAt, 45000);
          localMovedRef.current = false;
          setStepCount(0);
          setParentNavPos(null);
          if (myGpsPosRef.current) {
            stepTrackerRef.current?.syncAnchor(myGpsPosRef.current, true);
          }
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

  // Keep mutable refs synchronized for step tracker callbacks without restarting hardware sensors
  useEffect(() => {
    myGpsPosRef.current = myGpsPos;
    if (myGpsPos && !localMovedRef.current && !parentNavPosRef.current) {
      stepTrackerRef.current?.syncAnchor(myGpsPos, false);
    }
  }, [myGpsPos]);

  useEffect(() => {
    parentNavPosRef.current = parentNavPos;
  }, [parentNavPos]);

  useEffect(() => {
    safeLockByBandRef.current = safeLockByBand;
  }, [safeLockByBand]);

  // Explicit User Toggle for Rhythm-Locked Walking Sensor (OFF by default -> ZERO phantom steps!)
  const handleToggleWalkingSensor = useCallback(async () => {
    if (walkingSensorEnabled) {
      stepTrackerRef.current?.stop();
      setWalkingSensorEnabled(false);
      localMovedRef.current = false;
      setStepCount(0);
      if (myGpsPosRef.current) {
        stepTrackerRef.current?.syncAnchor(myGpsPosRef.current, true);
      }
      showToast('info', 'تم إيقاف حساس المشي', 'الموقع ثابت 100% بدون أي تشويش');
      return;
    }

    if (needsMotionPermissionPrompt()) {
      const granted = await requestMotionSensorPermission();
      if (!granted) {
        showToast('info', 'يرجى السماح بحساس الحركة من إعدادات المتصفح');
        return;
      }
      setMotionPermNeeded(false);
    }

    const anchor = parentNavPosRef.current || myGpsPosRef.current;
    if (anchor) {
      stepTrackerRef.current?.syncAnchor(anchor, true);
    }
    setStepCount(0);
    localMovedRef.current = false;
    stepTrackerRef.current?.start();
    setWalkingSensorEnabled(true);
    playSoftConfirm();
    showToast('success', 'تم تفعيل حساس المشي الحقيقي', 'يبدأ الحساب بعد 3 خطوات متتالية منتظمة');
  }, [walkingSensorEnabled, showToast]);

  // Real-time Rhythm-Locked Footstep & Compass Dead-Reckoning Tracker (ONLY runs when user enables Walking Mode!)
  useEffect(() => {
    const tracker = new StepDeadReckoningTracker((ev) => {
      const now = Date.now();
      localMovedRef.current = true;
      lastStepAtRef.current = now;
      setStepCount(ev.stepCount);

      const steppedPos: GpsPoint = {
        ...ev.nextPos,
        steps: ev.stepCount,
        moved: true,
        ts: now,
      };

      const activeSess = trackedSessionRef.current;

      // On Booth mode without an external Parent phone, keep children anchored at starting spot
      // and advance Parent position step-by-step so real walking even with 1 phone works live!
      if (route.mode === 'booth') {
        const hasExtParent =
          activeSess && Boolean(externalParentLastSeenRef.current[activeSess.bandId]);
        if (!hasExtParent) {
          if (!parentNavPosRef.current) {
            const origin = myGpsPosRef.current || steppedPos;
            setSessions((prev) =>
              prev.map((s) => {
                if (s.status !== 'active') return s;
                const anchor = s.childPos || origin;
                return { ...s, childPos: anchor, calibration: null };
              })
            );
          }
          setParentNavPos(steppedPos);
        } else {
          myGpsFilterRef.current.seed(steppedPos);
          setMyGpsPos(steppedPos);
        }
      } else {
        // Parent (?p=) or Wristband (?w=) phone: advance live GPS & publish immediately over MQTT
        myGpsFilterRef.current.seed(steppedPos);
        setMyGpsPos(steppedPos);
      }

      // If user genuinely walks away after clicking "تم الوصول", unlock safe latch once distance crosses limit
      if (activeSess && ev.stepCount >= 3 && safeLockByBandRef.current[activeSess.bandId]) {
        const childAnchor = applyCalibrationToChild(
          activeSess.childPos || myGpsPosRef.current,
          activeSess.calibration
        );
        const refOther =
          route.mode === 'wristband'
            ? activeSess.parentPos
            : childAnchor;
        if (refOther) {
          const d = haversineMeters(steppedPos, refOther);
          if (d > activeSess.safeRadiusMeters) {
            clearAlertSuppression(activeSess.bandId);
            setSafeLockByBand((prev) => ({ ...prev, [activeSess.bandId]: false }));
          }
        }
      }
    });

    stepTrackerRef.current = tracker;
    if (myGpsPosRef.current) {
      tracker.syncAnchor(myGpsPosRef.current, false);
    }

    return () => {
      tracker.stop();
      stepTrackerRef.current = null;
      setWalkingSensorEnabled(false);
    };
  }, [route.mode]);

  // Auto-enable single clean high-precision GNSS watcher immediately on mount:
  // No competing dual-watchers and no freezing on coarse initial fixes!
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('جهازك لا يدعم تحديد الموقع GPS');
      return;
    }

    let active = true;

    const handleGpsFix = (position: GeolocationPosition) => {
      if (!active) return;
      const now = Date.now();
      const rawAcc = Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : 999;
      const rawPt: GpsPoint = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: rawAcc,
        speed: position.coords.speed,
        ts: now,
        isCoarse: rawAcc > 35,
      };

      // HARD PIN LOCK: Once the user pins their exact standing spot on the map,
      // NEVER let noisy background GPS or Wi-Fi overwrite their pinned location!
      if (manualLocationLockedRef.current) {
        return;
      }

      const current = myGpsPosRef.current;
      const recentlyStepped = localMovedRef.current && now - lastStepAtRef.current < 4500;
      const hasOutdoorWalkingGps =
        rawAcc <= 12 &&
        typeof rawPt.speed === 'number' &&
        Number.isFinite(rawPt.speed) &&
        rawPt.speed >= 0.9;

      // While actively walking indoors via Step Tracker, do NOT let noisy indoor GPS (>12m) yank position back
      if (recentlyStepped && !hasOutdoorWalkingGps) {
        return;
      }

      // If incoming fix is significantly sharper than our current fix (e.g. cell/Wi-Fi -> real GNSS satellites),
      // seed immediately so the map snaps right to the user's true location without lag!
      const dramaticallySharper =
        !current ||
        (current.accuracy > 25 && rawAcc <= 20) ||
        rawAcc < current.accuracy * 0.55;

      const filtered = dramaticallySharper
        ? myGpsFilterRef.current.seed(rawPt)
        : myGpsFilterRef.current.update(rawPt);

      const nextFix: GpsPoint = {
        ...filtered,
        steps: localMovedRef.current ? stepTrackerRef.current?.getStepCount() || 0 : 0,
        moved: localMovedRef.current || hasOutdoorWalkingGps,
      };
      setMyGpsPos(nextFix);
      setGpsError(null);
    };

    const handleGpsErr = (err: GeolocationPositionError) => {
      if (!active) return;
      if (err.code === err.PERMISSION_DENIED) {
        setGpsError('يرجى السماح بالوصول للموقع من إعدادات المتصفح');
      } else {
        setGpsError((prev) => prev || 'جارٍ التقاط إشارة GPS عالية الدقة...');
      }
    };

    // Immediate one-shot wake-up fix + single continuous hardware GNSS stream
    navigator.geolocation.getCurrentPosition(handleGpsFix, handleGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 12000,
    });

    const watchId = navigator.geolocation.watchPosition(handleGpsFix, handleGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000,
    });

    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
  }, []);

  // Broadcast live GPS continuously over MQTT (NEVER wiping calibration or letting coarse Wi-Fi overwrite true GPS!)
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
    if (parentNavPos) return;
    const now = Date.now();
    setSessions((prev) =>
      prev.map((s) => {
        if (s.status !== 'active') return s;
        const lastHighAccExternal = externalHighAccWristbandRef.current[s.bandId] || 0;
        if (now - lastHighAccExternal < 15000) return s;

        const hasExternalParent = Boolean(externalParentLastSeenRef.current[s.bandId]);
        if (hasExternalParent) {
          // CRITICAL: Never wipe calibration or overwrite high-accuracy anchored childPos with coarse Booth Wi-Fi!
          const childLockedToHighAcc =
            isHighAccuracy(s.childPos) || isHighAccuracy(s.calibration?.anchoredPoint);
          if (childLockedToHighAcc && isCoarseFix(myGpsPos)) {
            return s;
          }
          // Preserve existing calibration so Booth and Parent stay locked at 0 م while sitting together
          if (s.calibration) {
            if (localMovedRef.current) {
              sync?.publishChildPos(s.bandId, myGpsPos);
              return { ...s, childPos: myGpsPos };
            }
            return s;
          }
          sync?.publishChildPos(s.bandId, myGpsPos);
          return { ...s, childPos: myGpsPos };
        }

        // Never overwrite a child that has been explicitly dragged or moved away
        if (s.childPos?.moved) return s;

        // Single-device Booth mode (no external parent/wristband connected): keep all stationary children unified at current spot
        sync?.publishChildPos(s.bandId, myGpsPos);
        return { ...s, childPos: myGpsPos };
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

  useEffect(() => {
    trackedSessionRef.current = trackedSession;
  }, [trackedSession]);

  // AUTOMATIC CO-LOCATION ZERO-POINT CALIBRATION ON INITIAL PAIRING HANDSHAKE
  // Eliminates BOTH 95m Laptop Wi-Fi vs Phone GPS offsets AND 12m indoor multipath offsets automatically!
  useEffect(() => {
    if (!trackedSession || trackedSession.status !== 'active') return;
    if (parentNavPos) return;
    const bandId = trackedSession.bandId;

    // Determine both sides' raw positions
    const parentPt =
      route.mode === 'parent'
        ? myGpsPos || trackedSession.parentPos
        : trackedSession.parentPos;
    const childPt =
      route.mode === 'booth'
        ? trackedSession.childPos || myGpsPos
        : trackedSession.childPos;

    // Never auto-zero if either device has already physically walked away
    const parentHasWalked = Boolean(parentPt?.moved && (parentPt.steps || 0) >= 2);
    const childHasWalked = Boolean(childPt?.moved && (childPt.steps || 0) >= 2);
    if (parentHasWalked || childHasWalked) return;

    // Case 1: Parent smartphone (?p=BAND_ID) gets a true GPS fix while Booth/Wristband is missing or coarse
    if (route.mode === 'parent' && isHighAccuracy(myGpsPos)) {
      const childIsMissingOrCoarse = !childPt || isCoarseFix(childPt);
      const anchorNotYetSet = !isHighAccuracy(trackedSession.calibration?.anchoredPoint);

      if (childIsMissingOrCoarse && anchorNotYetSet && !autoCalibratedBandsRef.current.has(bandId)) {
        autoCalibratedBandsRef.current.add(bandId);
        const trueAnchor: GpsPoint = { ...myGpsPos!, ts: Date.now(), isCoarse: false, steps: 0, moved: false };
        const calibration: CalibrationState = {
          latBias: childPt ? trueAnchor.lat - childPt.lat : 0,
          lngBias: childPt ? trueAnchor.lng - childPt.lng : 0,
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
    }

    // Case 2: Booth/Laptop sees Parent smartphone arrive with true GPS while Booth itself is coarse
    if (
      route.mode === 'booth' &&
      isHighAccuracy(parentPt) &&
      parentPt &&
      (!childPt || isCoarseFix(childPt)) &&
      !isHighAccuracy(trackedSession.calibration?.anchoredPoint) &&
      !autoCalibratedBandsRef.current.has(bandId)
    ) {
      autoCalibratedBandsRef.current.add(bandId);
      const trueAnchor: GpsPoint = { ...parentPt, ts: Date.now(), isCoarse: false, steps: 0, moved: false };
      const calibration: CalibrationState = {
        latBias: childPt ? trueAnchor.lat - childPt.lat : 0,
        lngBias: childPt ? trueAnchor.lng - childPt.lng : 0,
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
      return;
    }

    // Case 3 (BOTH Parent & Booth): Two devices pair indoors at the same location with ANY initial GPS bias (<=250m)
    // Unconditionally zero out the initial indoor offset so BOTH screens lock cleanly to 0 م • آمن!
    if (
      (route.mode === 'parent' || route.mode === 'booth') &&
      parentPt &&
      childPt &&
      !trackedSession.calibration &&
      !autoCalibratedBandsRef.current.has(bandId)
    ) {
      const rawGap = haversineMeters(parentPt, childPt);
      if (rawGap <= 250) {
        autoCalibratedBandsRef.current.add(bandId);
        const calibration: CalibrationState = {
          latBias: parentPt.lat - childPt.lat,
          lngBias: parentPt.lng - childPt.lng,
          anchoredPoint: isCoarseFix(childPt) && isHighAccuracy(parentPt) ? { ...parentPt, ts: Date.now(), isCoarse: false } : null,
          calibratedAt: Date.now(),
          version: 1,
        };
        setSessions((prev) =>
          prev.map((s) => (s.bandId === bandId ? { ...s, calibration } : s))
        );
        syncRef.current?.publishCalibration(bandId, calibration);
      }
    }
  }, [trackedSession, myGpsPos, parentNavPos, route.mode]);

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
      const hasExternalParent = Boolean(externalParentLastSeenRef.current[trackedSession.bandId]);
      const childExplicitlyMoved = Boolean(trackedSession.childPos?.moved);
      // Only return raw Booth spot directly when child has NOT moved and NO external device is paired
      if (!childExplicitlyMoved && !hasExternalBand && !hasExternalParent && !parentNavPos && myGpsPos) {
        return myGpsPos;
      }
    }

    const rawChild = trackedSession.childPos || (route.mode === 'booth' ? myGpsPos : null);
    return applyCalibrationToChild(rawChild, trackedSession.calibration);
  }, [route.mode, myGpsPos, parentNavPos, trackedSession]);

  // Detect whether genuine physical/interactive movement has occurred (Footsteps, Map Drag, Arrows, or walking GNSS)
  const hasGenuineMovement = useMemo(() => {
    if (parentNavPos) return true;
    const parentStepped = Boolean(effectiveParentPos?.moved);
    const childStepped = Boolean(effectiveChildPos?.moved);
    if (parentStepped || childStepped) return true;

    const parentOutdoorWalk = Boolean(
      effectiveParentPos &&
        effectiveParentPos.accuracy <= 10 &&
        typeof effectiveParentPos.speed === 'number' &&
        effectiveParentPos.speed >= 0.85
    );
    const childOutdoorWalk = Boolean(
      effectiveChildPos &&
        effectiveChildPos.accuracy <= 10 &&
        typeof effectiveChildPos.speed === 'number' &&
        effectiveChildPos.speed >= 0.85
    );
    return parentOutdoorWalk || childOutdoorWalk;
  }, [parentNavPos, effectiveParentPos, effectiveChildPos]);

  const liveDistanceMeters = useMemo(() => {
    if (!effectiveParentPos || !effectiveChildPos) return null;
    const rawDist = haversineMeters(effectiveParentPos, effectiveChildPos);
    const explicitMove =
      Boolean(parentNavPos) ||
      Boolean(effectiveParentPos.moved) ||
      Boolean(effectiveChildPos.moved);

    if (explicitMove) {
      return rawDist < 0.6 ? 0 : rawDist;
    }

    // Zero-Noise Indoor Lock: When nobody explicitly moved (no drag, arrows, or enabled walking steps),
    // ignore indoor GPS/Wi-Fi drift (>10m accuracy) and overlapping satellite error circles completely!
    const bothTrueOutdoorGnss =
      effectiveParentPos.accuracy <= 10 && effectiveChildPos.accuracy <= 10;
    if (!bothTrueOutdoorGnss) {
      return 0;
    }

    const uncertaintyFloor = Math.max(3.0, (effectiveParentPos.accuracy + effectiveChildPos.accuracy) * 0.45);
    if (!hasGenuineMovement && rawDist < uncertaintyFloor) {
      return 0;
    }
    return rawDist < 0.6 ? 0 : rawDist;
  }, [effectiveParentPos, effectiveChildPos, parentNavPos, hasGenuineMovement]);

  // If the remote phone genuinely walks away after reunion, unlock safe latch cleanly
  useEffect(() => {
    if (!trackedSession || liveDistanceMeters === null) return;
    const bandId = trackedSession.bandId;
    if (!safeLockByBand[bandId]) return;

    const confirmedAt = Math.max(
      trackedSession.calibration?.safeConfirmedAt || 0,
      confirmedSafeAtByBand[bandId] || 0
    );
    const remoteParentWalked =
      Boolean(effectiveParentPos?.moved) &&
      (effectiveParentPos?.ts || 0) > confirmedAt + 1200;
    const remoteChildWalked =
      Boolean(effectiveChildPos?.moved) &&
      (effectiveChildPos?.ts || 0) > confirmedAt + 1200;

    if (
      (remoteParentWalked || remoteChildWalked) &&
      liveDistanceMeters > trackedSession.safeRadiusMeters
    ) {
      clearAlertSuppression(bandId);
      setSafeLockByBand((prev) => ({ ...prev, [bandId]: false }));
    }
  }, [
    trackedSession,
    liveDistanceMeters,
    safeLockByBand,
    confirmedSafeAtByBand,
    effectiveParentPos,
    effectiveChildPos,
  ]);

  // Zero-Noise Precision Alert Verification:
  // 1) Instant deterministic Red Alert on map drag, 1-tap placement, directional arrows, or enabled 3-stride walking
  // 2) Strict <=10m outdoor GNSS + uncertainty margin + 2.5s confirmation for pure GPS separation
  // 3) GUARANTEED ZERO false alerts while standing/sitting still indoors!
  useEffect(() => {
    if (!trackedSession || trackedSession.status !== 'active') {
      setVerifiedGpsBreach(false);
      return;
    }

    const bandId = trackedSession.bandId;
    if (safeLockByBand[bandId] || liveDistanceMeters === null) {
      setVerifiedGpsBreach(false);
      return;
    }

    const stepOrManualDriven =
      Boolean(parentNavPos) ||
      Boolean(effectiveParentPos?.moved) ||
      Boolean(effectiveChildPos?.moved);

    // Explicit child/parent movement (drag, 1-tap, arrows, or enabled rhythm-locked walking): instant exact trigger!
    if (stepOrManualDriven) {
      setVerifiedGpsBreach(liveDistanceMeters > trackedSession.safeRadiusMeters);
      return;
    }

    // Pure background GPS (indoors NEVER fires; only true <=10m outdoor satellite GNSS beyond uncertainty margin!)
    const bothTrueOutdoorGnss =
      Boolean(effectiveParentPos && effectiveParentPos.accuracy <= 10) &&
      Boolean(effectiveChildPos && effectiveChildPos.accuracy <= 10);

    if (!bothTrueOutdoorGnss || !effectiveParentPos || !effectiveChildPos) {
      setVerifiedGpsBreach(false);
      return;
    }

    const uncertaintyMargin = Math.max(
      2.0,
      (effectiveParentPos.accuracy + effectiveChildPos.accuracy) * 0.4
    );
    const isVerifiedOutdoorBreach =
      liveDistanceMeters > trackedSession.safeRadiusMeters + uncertaintyMargin;

    if (!isVerifiedOutdoorBreach) {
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
    effectiveParentPos,
    effectiveChildPos,
  ]);

  // Build map markers for ALL active children at their EXACT true location (never scattered when co-located!)
  const allChildrenMapMarkers: ChildMapMarker[] = useMemo(() => {
    if (route.mode !== 'booth') return [];

    return activeSessions.flatMap((sess) => {
      const hasExternalBand =
        Date.now() - (externalHighAccWristbandRef.current[sess.bandId] || 0) < 15000;
      const hasExternalParent = Boolean(
        sess.parentPos && externalParentLastSeenRef.current[sess.bandId]
      );
      const childExplicitlyMoved = Boolean(sess.childPos?.moved);
      const useUnifiedBoothSpot =
        !childExplicitlyMoved && !hasExternalBand && !hasExternalParent && !parentNavPos && myGpsPos;
      const rawChild = useUnifiedBoothSpot ? myGpsPos : sess.childPos || myGpsPos;
      if (!rawChild) return [];

      const calibratedChild = useUnifiedBoothSpot
        ? myGpsPos
        : applyCalibrationToChild(rawChild, sess.calibration) || rawChild;

      const refParent =
        parentNavPos ||
        (hasExternalParent ? sess.parentPos : null) ||
        myGpsPos ||
        sess.parentPos ||
        sess.calibration?.anchoredPoint ||
        null;

      const isMovedExplicitly =
        Boolean(parentNavPos) || Boolean(refParent?.moved) || Boolean(calibratedChild?.moved);
      const bothTrueOutdoorGnss =
        Boolean(refParent && refParent.accuracy <= 10) &&
        Boolean(calibratedChild && calibratedChild.accuracy <= 10);

      const dist =
        refParent && calibratedChild
          ? (() => {
              const d = haversineMeters(refParent, calibratedChild);
              if (isMovedExplicitly) return d < 0.6 ? 0 : d;
              if (!bothTrueOutdoorGnss) return 0;
              const floor = Math.max(3.0, (refParent.accuracy + calibratedChild.accuracy) * 0.45);
              return d < floor ? 0 : d;
            })()
          : null;

      const safeConfirmedAt = Math.max(
        sess.calibration?.safeConfirmedAt || 0,
        confirmedSafeAtByBand[sess.bandId] || 0
      );
      const isBandSafeLocked = Boolean(safeLockByBand[sess.bandId]);
      const hasTamper = sess.tamperActive && (sess.tamperAt || 0) > safeConfirmedAt + 1500;
      const gpsMargin =
        refParent && calibratedChild
          ? Math.max(2.0, (refParent.accuracy + calibratedChild.accuracy) * 0.4)
          : 3.0;
      const hasDistAlert =
        !isBandSafeLocked &&
        dist !== null &&
        (isMovedExplicitly
          ? dist > sess.safeRadiusMeters
          : bothTrueOutdoorGnss && dist > sess.safeRadiusMeters + gpsMargin);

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

  // Evaluate live two-way separation alert across tracked child AND any other breaching child (100% deterministic!)
  const primaryTrackedAlert: ActiveAlertKind | null = useMemo(() => {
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

    // 2. Hard stabilization lock after clicking "تم الوصول للطفل" / "المنطقة الآمنة"
    if (isBandSafeLocked) {
      return null;
    }

    // 3. Exit gate alert ONLY fires for gates the user explicitly placed AND when verified separated from parent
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

    // 4. Verified Distance Breach (instant on drag/steps/arrows, 1.2s sustained on real 2-phone GPS)
    if (verifiedGpsBreach) {
      return 'distance';
    }

    return null;
  }, [
    trackedSession,
    effectiveChildPos,
    liveDistanceMeters,
    safeLockByBand,
    confirmedSafeAtByBand,
    verifiedGpsBreach,
  ]);

  // Multi-child safety net: if ANY other active child crosses the safe radius, surface their alert automatically!
  const otherBreachingChild = useMemo(() => {
    if (route.mode !== 'booth' || primaryTrackedAlert) return null;
    const breaching = allChildrenMapMarkers
      .filter((m) => m.isAlertActive && m.bandId !== trackedSession?.bandId)
      .sort((a, b) => (b.distanceMeters || 0) - (a.distanceMeters || 0));
    if (breaching.length === 0) return null;
    const top = breaching[0];
    const sess = activeSessions.find((s) => s.bandId === top.bandId) || null;
    return sess ? { marker: top, session: sess } : null;
  }, [route.mode, primaryTrackedAlert, allChildrenMapMarkers, trackedSession?.bandId, activeSessions]);

  const activeAlert: ActiveAlertKind | null = primaryTrackedAlert
    ? primaryTrackedAlert
    : otherBreachingChild
    ? otherBreachingChild.session.tamperActive
      ? 'tamper'
      : 'distance'
    : null;

  const alertingSession = primaryTrackedAlert
    ? trackedSession
    : otherBreachingChild?.session || trackedSession;

  const alertDistanceMeters = primaryTrackedAlert
    ? liveDistanceMeters
    : otherBreachingChild
    ? otherBreachingChild.marker.distanceMeters
    : liveDistanceMeters;

  const alertDirectionArabic = useMemo(() => {
    const childPoint = primaryTrackedAlert
      ? effectiveChildPos
      : otherBreachingChild?.marker.pos || effectiveChildPos;
    if (!effectiveParentPos || !childPoint) return undefined;
    return bearingToArabicDirection(computeBearingDegrees(effectiveParentPos, childPoint));
  }, [primaryTrackedAlert, effectiveParentPos, effectiveChildPos, otherBreachingChild]);

  // Manage emergency alarm sound, browser Notification, and Auto-Clear on return
  useEffect(() => {
    if (route.mode === 'wristband') return;

    const bandId = alertingSession?.bandId;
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

      const childLabel = alertingSession?.childName || 'طفلك';
      const distRounded =
        alertDistanceMeters !== null ? Math.max(1, Math.round(alertDistanceMeters)) : 0;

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
    alertingSession?.bandId,
    alertingSession?.childName,
    alertDistanceMeters,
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
      const hasExternalBand =
        now - (externalHighAccWristbandRef.current[bandId] || 0) < 15000;
      const childIsCoarseOrMissing = !rawChild || isCoarseFix(rawChild);
      const snapChildDirectlyToParent = route.mode === 'booth' && !hasExternalBand;

      // When no external wristband is attached, snap child cleanly right back to the pinned parent spot (0 bias).
      // When an external wristband IS attached, store exact lat/lng bias so future packets stay at 0m.
      const latBias = snapChildDirectlyToParent ? 0 : rawChild ? parentPoint.lat - rawChild.lat : 0;
      const lngBias = snapChildDirectlyToParent ? 0 : rawChild ? parentPoint.lng - rawChild.lng : 0;

      const cleanParentPoint: GpsPoint = { ...parentPoint, ts: now, steps: 0, moved: false };
      const cleanChildPoint: GpsPoint = snapChildDirectlyToParent
        ? cleanParentPoint
        : rawChild
        ? { ...rawChild, ts: now, steps: 0, moved: false }
        : cleanParentPoint;

      const calibration: CalibrationState = {
        latBias,
        lngBias,
        anchoredPoint:
          snapChildDirectlyToParent || childIsCoarseOrMissing ? cleanParentPoint : null,
        calibratedAt: now,
        safeConfirmedAt: reason === 'reunion' ? now : trackedSession.calibration?.safeConfirmedAt,
        version: (trackedSession.calibration?.version || 0) + 1,
      };

      const updatedSession: BandSession = {
        ...trackedSession,
        parentPos: cleanParentPoint,
        childPos: cleanChildPoint,
        calibration,
        tamperActive: false,
      };

      // Reset directional movement & step counter cleanly on reunion/calibration
      setParentNavPos(null);
      setVerifiedGpsBreach(false);
      localMovedRef.current = false;
      setStepCount(0);
      stepTrackerRef.current?.syncAnchor(cleanParentPoint, true);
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
            syncRef.current?.publishChildPos(s.bandId, cleanParentPoint);
            return {
              ...s,
              childPos: cleanParentPoint,
              calibration: null,
              tamperActive: false,
            };
          }
          return s;
        })
      );

      syncRef.current?.publishCalibration(bandId, calibration);
      syncRef.current?.publishTamper(bandId, false);
      syncRef.current?.publishMeta(updatedSession);
      if (snapChildDirectlyToParent || !rawChild) {
        syncRef.current?.publishChildPos(bandId, cleanParentPoint);
      }
      if (route.mode === 'parent') {
        syncRef.current?.publishParentPos(bandId, cleanParentPoint);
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
    if (alertingSession && alertingSession.bandId !== trackedSession?.bandId) {
      setSelectedBandId(alertingSession.bandId);
    }
    stopEmergencyAlarm();
    closeEmergencyNotification();
    setSoundSilenced(true);
    setAlertMinimized(true);
    setGuidanceActive(true);
    if (route.mode === 'booth') {
      setActiveTab('track');
    }
  }, [route.mode, alertingSession, trackedSession?.bandId]);

  // Action 2 on Red Alert & Guidance Card: "تم الوصول للطفل" -> Clear alert, stop alarm, sync 0m reunion across MQTT
  const handleArrivedAtChild = useCallback(() => {
    if (alertingSession && alertingSession.bandId !== trackedSession?.bandId) {
      setSelectedBandId(alertingSession.bandId);
      lockBandSafe(alertingSession.bandId, Date.now(), 45000);
    }
    performZeroPointCalibration('reunion');
  }, [performZeroPointCalibration, alertingSession, trackedSession?.bandId, lockBandSafe]);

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
        if (nextDist > trackedSession.safeRadiusMeters) {
          if (safeLockByBand[trackedSession.bandId]) {
            clearAlertSuppression(trackedSession.bandId);
            setSafeLockByBand((prev) => ({ ...prev, [trackedSession.bandId]: false }));
          }
          setAlertMinimized(false);
          setGuidanceActive(false);
          setSoundSilenced(false);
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

  // Move a specific Child directly to exact coordinates on the map (via Dragging Pin or Directional Arrows)
  const handleMoveChildToLocation = useCallback(
    (bandId: string, lat: number, lng: number) => {
      const now = Date.now();
      const targetBandId = bandId === 'primary-child' ? trackedSession?.bandId || '' : bandId;
      if (!targetBandId) return;

      const targetSess = sessions.find((s) => s.bandId === targetBandId);
      const prevSteps = targetSess?.childPos?.steps || 0;
      const nextChildPos: GpsPoint = {
        lat,
        lng,
        accuracy: 2,
        speed: 1.4,
        ts: now,
        isCoarse: false,
        steps: Math.max(2, prevSteps + 2),
        moved: true,
      };

      setSelectedBandId(targetBandId);
      setSessions((prev) =>
        prev.map((s) =>
          s.bandId === targetBandId
            ? { ...s, childPos: nextChildPos, calibration: null }
            : s
        )
      );
      syncRef.current?.publishChildPos(targetBandId, nextChildPos);
      syncRef.current?.publishCalibration(targetBandId, {
        latBias: 0,
        lngBias: 0,
        anchoredPoint: null,
        calibratedAt: now,
        version: now,
      });

      // If child moved outside the configured safe radius, release any prior post-reunion lock & show Red Alert IMMEDIATELY!
      const refParent = parentNavPos || effectiveParentPos || myGpsPos;
      if (refParent && targetSess) {
        const nextDist = haversineMeters(refParent, nextChildPos);
        if (nextDist > targetSess.safeRadiusMeters) {
          clearAlertSuppression(targetBandId);
          setSafeLockByBand((prev) => ({ ...prev, [targetBandId]: false }));
          setAlertMinimized(false);
          setGuidanceActive(false);
          setSoundSilenced(false);
        } else {
          setVerifiedGpsBreach(false);
        }
      }
    },
    [trackedSession?.bandId, sessions, parentNavPos, effectiveParentPos, myGpsPos]
  );

  // Move currently selected Child N/S/E/W in meters from its current position
  const handleMoveChildDirection = useCallback(
    (northMeters: number, eastMeters: number) => {
      if (!trackedSession) {
        showToast('info', 'أضف طفلاً أولاً لاختبار المسافة');
        return;
      }
      const origin = effectiveChildPos || effectiveParentPos || myGpsPos;
      if (!origin) {
        showToast('info', 'ثبّت موقعك بالدبوس أولاً');
        return;
      }
      const shifted = offsetMeters(origin, northMeters, eastMeters);
      handleMoveChildToLocation(trackedSession.bandId, shifted.lat, shifted.lng);
    },
    [trackedSession, effectiveChildPos, effectiveParentPos, myGpsPos, handleMoveChildToLocation, showToast]
  );

  // Return selected Child cleanly back to the pinned Parent location (0 م • آمن)
  const handleReturnChildToParent = useCallback(() => {
    performZeroPointCalibration('reunion');
  }, [performZeroPointCalibration]);

  const handleResetParentMovement = useCallback(() => {
    const anchor = myGpsPosRef.current;
    setParentNavPos(null);
    setVerifiedGpsBreach(false);
    localMovedRef.current = false;
    setStepCount(0);
    if (anchor) {
      const cleanAnchor: GpsPoint = { ...anchor, ts: Date.now(), steps: 0, moved: false };
      stepTrackerRef.current?.syncAnchor(cleanAnchor, true);
      setSessions((prev) =>
        prev.map((s) => {
          if (s.status !== 'active') return s;
          const hasExternalBand =
            Date.now() - (externalHighAccWristbandRef.current[s.bandId] || 0) < 15000;
          if (hasExternalBand) return s;
          syncRef.current?.publishChildPos(s.bandId, cleanAnchor);
          return { ...s, childPos: cleanAnchor, calibration: null };
        })
      );
    }
    stopEmergencyAlarm();
    closeEmergencyNotification();
    showToast('success', 'تمت إعادة الجميع لنقطة التثبيت وتصفير المسافة (0 م)');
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

  // Direct user-gesture high-precision GPS acquisition (returns sharpest satellite fix to fly map straight there!)
  const handleRefreshGps = useCallback(
    async (forceLive = false): Promise<GpsPoint | null> => {
      if (manualLocationLockedRef.current && !forceLive) {
        return myGpsPosRef.current;
      }
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        showToast('error', 'جهازك لا يدعم GPS — استخدم البحث أو الدبوس لتثبيت موقعك');
        return null;
      }

      if (forceLive) {
        savePinnedLocation(null);
        manualLocationLockedRef.current = false;
        setIsLocationPinned(false);
      }

      localMovedRef.current = false;
      setStepCount(0);
      setParentNavPos(null);

      const bestFix = await acquireUltraPreciseFix({
        maxDurationMs: 4200,
        targetSamples: 4,
        idealAccuracyMeters: 6,
      });

      if (!bestFix) {
        showToast('info', 'تعذر التقاط إشارة GPS — ابحث عن مكانك أو حرّك الدبوس للتثبيت');
        return null;
      }

      const seeded: GpsPoint = {
        ...myGpsFilterRef.current.seed(bestFix),
        steps: 0,
        moved: false,
      };
      setMyGpsPos(seeded);
      stepTrackerRef.current?.syncAnchor(seeded, true);
      setGpsError(null);

      if (seeded.accuracy <= 18) {
        showToast('success', `تم التقاط موقعك بدقة ${Math.max(2, Math.round(seeded.accuracy))} متر`);
      } else {
        showToast(
          'info',
          `دقة GPS داخل المبنى ${Math.round(seeded.accuracy)} م`,
          'حرّك الدبوس لمكانك بالضبط واضغط تثبيت الموقع هنا'
        );
      }
      return seeded;
    },
    [showToast]
  );

  // Explicitly unlock pinned location and capture live hardware GPS
  const handleUnlockToLiveGps = useCallback(() => {
    void handleRefreshGps(true);
  }, [handleRefreshGps]);

  // Pin & permanently lock exact standing location on the map (persisted in localStorage, immune to Wi-Fi GPS drift!)
  const handleSetManualLocation = useCallback(
    (lat: number, lng: number) => {
      const now = Date.now();
      const pinned: GpsPoint = {
        lat,
        lng,
        accuracy: 2,
        speed: 0,
        ts: now,
        isCoarse: false,
        steps: 0,
        moved: false,
      };
      savePinnedLocation(pinned);
      manualLocationLockedRef.current = true;
      setIsLocationPinned(true);
      localMovedRef.current = false;
      setStepCount(0);
      setParentNavPos(null);
      setVerifiedGpsBreach(false);
      stopEmergencyAlarm();
      closeEmergencyNotification();
      myGpsFilterRef.current.seed(pinned);
      stepTrackerRef.current?.syncAnchor(pinned, true);
      setMyGpsPos(pinned);
      setGpsError(null);

      const pinCalibration: CalibrationState = {
        latBias: 0,
        lngBias: 0,
        anchoredPoint: pinned,
        calibratedAt: now,
        version: now,
      };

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
              tamperActive: false,
            };
            syncRef.current?.publishMeta(updated);
            if (!hasExternalBand) {
              syncRef.current?.publishChildPos(s.bandId, pinned);
              syncRef.current?.publishCalibration(s.bandId, pinCalibration);
            }
            return updated;
          })
        );
      } else if (route.mode === 'parent' && route.bandId) {
        syncRef.current?.publishParentPos(route.bandId, pinned);
        syncRef.current?.publishCalibration(route.bandId, pinCalibration);
        syncRef.current?.publishChildPos(route.bandId, pinned);
        setSessions((prev) =>
          prev.map((s) =>
            s.bandId === route.bandId
              ? { ...s, parentPos: pinned, childPos: pinned, calibration: pinCalibration }
              : s
          )
        );
      }

      playSoftConfirm();
      showToast('success', 'تم تثبيت موقعك بالدبوس بدقة 100%', 'جميع الأطفال متمركزون عند موقعك (0 م)');
    },
    [route.mode, route.bandId, showToast]
  );

  // Map Corner Button: "تحديث ومطابقة الموقع الحالي" (respects pinned location if locked!)
  const handleCalibrateNow = useCallback(() => {
    localMovedRef.current = false;
    setStepCount(0);
    setParentNavPos(null);
    if (manualLocationLockedRef.current && myGpsPosRef.current) {
      const lockedFix: GpsPoint = { ...myGpsPosRef.current, ts: Date.now(), steps: 0, moved: false };
      stepTrackerRef.current?.syncAnchor(lockedFix, true);
      performZeroPointCalibration('manual', lockedFix);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      acquireUltraPreciseFix({
        maxDurationMs: 2800,
        targetSamples: 4,
        idealAccuracyMeters: 5,
      }).then((bestFix) => {
        if (bestFix && !manualLocationLockedRef.current) {
          const seeded: GpsPoint = { ...myGpsFilterRef.current.seed(bestFix), steps: 0, moved: false };
          setMyGpsPos(seeded);
          stepTrackerRef.current?.syncAnchor(seeded, true);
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
      localMovedRef.current = false;
      setStepCount(0);
      if (anchorSpot) {
        stepTrackerRef.current?.syncAnchor({ ...anchorSpot, steps: 0, moved: false }, true);
      }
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
          onUnlockToLiveGps={handleUnlockToLiveGps}
          isLocationPinned={isLocationPinned}
          onMoveChildToLocation={handleMoveChildToLocation}
          onMoveChildDirection={handleMoveChildDirection}
          onReturnChildToParent={handleReturnChildToParent}
          onMoveParentDirection={handleMoveParentDirection}
          onStepTowardChild={handleStepTowardChild}
          onResetParentMovement={handleResetParentMovement}
          isParentManualMoving={Boolean(parentNavPos)}
          stepCount={stepCount}
          walkingSensorEnabled={walkingSensorEnabled}
          motionPermNeeded={motionPermNeeded}
          onToggleWalkingSensor={handleToggleWalkingSensor}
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
        distanceMeters={activeAlert ? alertDistanceMeters : liveDistanceMeters}
        childName={alertingSession?.childName || trackedSession?.childName}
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
            onUnlockToLiveGps={handleUnlockToLiveGps}
            isLocationPinned={isLocationPinned}
            onMoveChildToLocation={handleMoveChildToLocation}
            onMoveChildDirection={trackedSession ? handleMoveChildDirection : undefined}
            onReturnChildToParent={trackedSession ? handleReturnChildToParent : undefined}
            onMoveParentDirection={handleMoveParentDirection}
            onStepTowardChild={trackedSession ? handleStepTowardChild : undefined}
            onResetParentMovement={handleResetParentMovement}
            isParentManualMoving={Boolean(parentNavPos)}
            onArrivedAtChild={handleArrivedAtChild}
            stepCount={stepCount}
            walkingSensorEnabled={walkingSensorEnabled}
            motionPermNeeded={motionPermNeeded}
            onToggleWalkingSensor={handleToggleWalkingSensor}
            hasActiveChild={Boolean(trackedSession)}
            onPinModeChange={setMapPinModeOpen}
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
            !mapPinModeOpen && (
              <div className="no-print fixed bottom-[96px] sm:bottom-[116px] left-1/2 -translate-x-1/2 z-[1150] ios-glass rounded-full pl-2.5 pr-4 py-2 flex items-center justify-between gap-3 w-[calc(100vw-1.5rem)] max-w-sm shadow-[0_10px_28px_rgba(0,0,0,0.08)]">
                <span className="text-xs sm:text-[13px] font-semibold text-[#1D1D1F] truncate">
                  {gpsError || 'لا يوجد سوار نشط حالياً'}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('issue')}
                  className="px-3.5 py-2 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-transform active:scale-95"
                >
                  <PlusCircle className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>إصدار سوار</span>
                </button>
              </div>
            )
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

      {/* Always-Fixed Floating "+" Icon Button across Track / Print / Return tabs (cleanly spaced with zero overlap) */}
      {activeTab !== 'issue' && !(activeTab === 'track' && mapPinModeOpen) && (
        <button
          type="button"
          onClick={() => setActiveTab('issue')}
          title="إضافة طفل آخر"
          aria-label="إضافة طفل آخر"
          className={`no-print fixed right-3 sm:right-6 z-[1160] w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white shadow-[0_12px_30px_rgba(0,122,255,0.42)] flex items-center justify-center transition-all hover:scale-105 active:scale-95 ${
            activeTab === 'track' && !trackedSession
              ? 'bottom-[156px] sm:bottom-6'
              : 'bottom-[96px] sm:bottom-6'
          }`}
        >
          <Plus className="w-6 h-6 sm:w-7 sm:h-7" strokeWidth={2.4} />
        </button>
      )}

      <FloatingDock
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeCount={activeSessions.length}
      />

      {alertingSession && (
        <RedAlertOverlay
          alertKind={activeAlert}
          childName={alertingSession.childName}
          childStyleId={alertingSession.styleId}
          distanceMeters={alertDistanceMeters}
          safeRadiusMeters={alertingSession.safeRadiusMeters}
          arabicDirection={alertDirectionArabic}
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
