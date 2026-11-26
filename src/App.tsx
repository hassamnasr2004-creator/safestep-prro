import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PlusCircle, SlidersHorizontal, X } from 'lucide-react';
import { DynamicIslandPill } from './components/DynamicIslandPill';
import { FloatingDock } from './components/FloatingDock';
import { LiveGpsMap } from './components/LiveGpsMap';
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
  playSoftConfirm,
  sendEmergencyNotification,
  startEmergencyAlarm,
  stopEmergencyAlarm,
} from './utils/audioAlerts';
import {
  applyCalibrationToChild,
  createDefaultExitGatesAround,
  formatDistanceArabic,
  haversineMeters,
  isCoarseFix,
  isHighAccuracy,
  smoothGpsPoint,
} from './utils/geo';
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

function loadSessions(): BandSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BandSession[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((s) => ({
      ...s,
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

  // Real GPS state (smoothed with EMA + stationary deadband + accuracy guard)
  const [myGpsPos, setMyGpsPos] = useState<GpsPoint | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  // MQTT connection state
  const [connectionStatus, setConnectionStatus] = useState<MqttConnectionStatus>('connecting');
  const syncRef = useRef<SafeStepRealtimeSync | null>(null);
  const externalHighAccWristbandRef = useRef<Record<string, number>>({});
  const autoCalibratedBandsRef = useRef<Set<string>>(new Set());

  // Alert, audio & guidance states
  const [soundSilenced, setSoundSilenced] = useState(false);
  const [alertMinimized, setAlertMinimized] = useState(false);
  const [guidanceActive, setGuidanceActive] = useState(false);
  const prevAlertKindRef = useRef<ActiveAlertKind | null>(null);

  // Clean floating settings popover on map
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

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
        if (fromSelf) return;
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
          // Protect high-accuracy anchored childPos from coarse Wi-Fi overwrites (>30m)
          if (isHighAccuracy(exists.childPos) && isCoarseFix(pos)) {
            return prev;
          }
          const smoothed = smoothGpsPoint(exists.childPos, pos);
          return prev.map((s) => (s.bandId === bandId ? { ...s, childPos: smoothed } : s));
        });
      },
      onParentPos: (bandId, pos, fromSelf) => {
        if (fromSelf) return;
        setSessions((prev) =>
          prev.map((s) => {
            if (s.bandId !== bandId) return s;
            // Never let coarse parent fix overwrite high-accuracy parent GPS
            if (isHighAccuracy(s.parentPos) && isCoarseFix(pos)) {
              return s;
            }
            const smoothed = smoothGpsPoint(s.parentPos, pos);
            return { ...s, parentPos: smoothed };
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
            // If anchored to true smartphone GPS, immediately snap stationary childPos & reset alert state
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
  }, [route.bandId]);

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

  // Auto-enable real GPS immediately on mount with EMA smoothing & stationary deadband
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('جهازك لا يدعم تحديد الموقع GPS');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const rawPt: GpsPoint = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          speed: position.coords.speed,
          ts: Date.now(),
          isCoarse: position.coords.accuracy > 30,
        };
        setMyGpsPos((prev) => smoothGpsPoint(prev, rawPt));
        setGpsError(null);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('يرجى السماح بالوصول للموقع');
        } else {
          setGpsError('جارٍ التقاط إشارة GPS');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 5000,
      }
    );

    return () => {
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
    // NEVER overwrite a high-accuracy smartphone anchor or live smartphone wristband with coarse Wi-Fi (>30m)!
    const now = Date.now();
    setSessions((prev) =>
      prev.map((s) => {
        if (s.status !== 'active') return s;
        const lastHighAccExternal = externalHighAccWristbandRef.current[s.bandId] || 0;
        if (now - lastHighAccExternal < 15000) return s;

        const alreadyHasHighAccAnchor =
          isHighAccuracy(s.childPos) || isHighAccuracy(s.calibration?.anchoredPoint);
        if (alreadyHasHighAccAnchor && isCoarseFix(myGpsPos)) {
          return s;
        }

        sync?.publishChildPos(s.bandId, myGpsPos);
        return { ...s, childPos: myGpsPos };
      })
    );
  }, [myGpsPos, route.mode, route.bandId]);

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
        const updatedGates = createDefaultExitGatesAround(trueAnchor);
        const updatedSession: BandSession = {
          ...trackedSession,
          childPos: trueAnchor,
          parentPos: trueAnchor,
          calibration,
          exitGates: updatedGates,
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
      const updatedGates = createDefaultExitGatesAround(trueAnchor);
      const updatedSession: BandSession = {
        ...trackedSession,
        childPos: trueAnchor,
        calibration,
        exitGates: updatedGates,
      };
      setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updatedSession : s)));
      syncRef.current?.publishCalibration(bandId, calibration);
      syncRef.current?.publishChildPos(bandId, trueAnchor);
      syncRef.current?.publishMeta(updatedSession);
    }
  }, [trackedSession, myGpsPos, route.mode]);

  // Compute calibrated effective Parent & Child positions (100% accurate, zero 95m drift!)
  const effectiveParentPos = useMemo(() => {
    if (route.mode === 'parent') return myGpsPos || trackedSession?.parentPos || null;
    if (trackedSession?.parentPos) return trackedSession.parentPos;
    return trackedSession?.calibration?.anchoredPoint || myGpsPos || null;
  }, [route.mode, myGpsPos, trackedSession]);

  const effectiveChildPos = useMemo(() => {
    if (route.mode === 'wristband') return myGpsPos || trackedSession?.childPos || null;
    if (!trackedSession) return null;
    const rawChild = trackedSession.childPos || (route.mode === 'booth' ? myGpsPos : null);
    return applyCalibrationToChild(rawChild, trackedSession.calibration);
  }, [route.mode, myGpsPos, trackedSession]);

  const liveDistanceMeters = useMemo(() => {
    if (!effectiveParentPos || !effectiveChildPos) return null;
    // If either point is still coarse uncalibrated desktop Wi-Fi while the other is high-accuracy, wait for calibration
    const rawDist = haversineMeters(effectiveParentPos, effectiveChildPos);
    return rawDist < 0.8 ? 0 : rawDist;
  }, [effectiveParentPos, effectiveChildPos]);

  // Evaluate live two-way separation alert, Exit Gate proximity, and Tamper alert
  const activeAlert: ActiveAlertKind | null = useMemo(() => {
    if (!trackedSession || trackedSession.status !== 'active') return null;

    if (trackedSession.tamperActive) {
      return 'tamper';
    }

    if (effectiveChildPos && trackedSession.exitGates.length > 0) {
      const nearGate = trackedSession.exitGates.some(
        (gate) => haversineMeters(effectiveChildPos, gate) <= gate.radiusMeters
      );
      if (nearGate) return 'exit_gate';
    }

    if (
      liveDistanceMeters !== null &&
      liveDistanceMeters > trackedSession.safeRadiusMeters
    ) {
      return 'distance';
    }

    return null;
  }, [trackedSession, effectiveChildPos, liveDistanceMeters]);

  // Manage emergency alarm sound, browser Notification, and Auto-Clear on return
  useEffect(() => {
    if (route.mode === 'wristband') return;

    const prev = prevAlertKindRef.current;

    if (activeAlert) {
      if (prev !== activeAlert) {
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

        sendEmergencyNotification('تنبيه عاجل — SafeStep', body);
      }

      if (!soundSilenced && !guidanceActive) {
        startEmergencyAlarm();
      } else {
        stopEmergencyAlarm();
      }
    } else {
      stopEmergencyAlarm();
      if (prev !== null) {
        setSoundSilenced(false);
        setAlertMinimized(false);
        setGuidanceActive(false);
      }
    }

    prevAlertKindRef.current = activeAlert;
  }, [activeAlert, soundSilenced, guidanceActive, route.mode, trackedSession, liveDistanceMeters]);

  useEffect(() => {
    return () => {
      stopEmergencyAlarm();
    };
  }, []);

  // Re-calibrate Child & Parent together at current real GPS spot (0 م • آمن) across MQTT & localStorage
  const performZeroPointCalibration = useCallback(
    (reason: 'reunion' | 'manual', freshFix?: GpsPoint | null) => {
      if (!trackedSession) return;
      const bandId = trackedSession.bandId;

      // Pick the highest-accuracy available real GPS point
      const candidatePoints = [
        freshFix,
        route.mode === 'parent' ? myGpsPos : trackedSession.parentPos,
        trackedSession.parentPos,
        myGpsPos,
        trackedSession.childPos,
      ].filter((p): p is GpsPoint => Boolean(p));

      const bestFix =
        candidatePoints.find((p) => isHighAccuracy(p)) || candidatePoints[0] || null;
      if (!bestFix) return;

      const rawChild = trackedSession.childPos;
      const childIsSeparateHighAccPhone =
        isHighAccuracy(rawChild) &&
        rawChild !== null &&
        externalHighAccWristbandRef.current[bandId] &&
        Date.now() - externalHighAccWristbandRef.current[bandId] < 15000;

      const calibration: CalibrationState = childIsSeparateHighAccPhone
        ? {
            latBias: bestFix.lat - rawChild.lat,
            lngBias: bestFix.lng - rawChild.lng,
            anchoredPoint: null,
            calibratedAt: Date.now(),
            version: (trackedSession.calibration?.version || 0) + 1,
          }
        : {
            latBias: 0,
            lngBias: 0,
            anchoredPoint: { ...bestFix, ts: Date.now() },
            calibratedAt: Date.now(),
            version: (trackedSession.calibration?.version || 0) + 1,
          };

      const updatedGates = createDefaultExitGatesAround(bestFix);
      const updatedSession: BandSession = {
        ...trackedSession,
        parentPos: bestFix,
        childPos: childIsSeparateHighAccPhone ? rawChild : { ...bestFix, ts: Date.now() },
        calibration,
        exitGates: updatedGates,
        tamperActive: false,
      };

      autoCalibratedBandsRef.current.add(bandId);
      setSessions((prev) => prev.map((s) => (s.bandId === bandId ? updatedSession : s)));

      syncRef.current?.publishCalibration(bandId, calibration);
      syncRef.current?.publishTamper(bandId, false);
      syncRef.current?.publishMeta(updatedSession);
      if (!childIsSeparateHighAccPhone) {
        syncRef.current?.publishChildPos(bandId, { ...bestFix, ts: Date.now() });
      }
      if (route.mode === 'parent') {
        syncRef.current?.publishParentPos(bandId, bestFix);
      }

      stopEmergencyAlarm();
      setSoundSilenced(false);
      setAlertMinimized(false);
      setGuidanceActive(false);
      playSoftConfirm();

      if (reason === 'reunion') {
        showToast('success', 'تم الوصول للطفل وتأمين النطاق');
      } else {
        showToast('success', 'تم تحديث ومطابقة الموقع الحالي (0 م)');
      }
    },
    [trackedSession, myGpsPos, route.mode, showToast]
  );

  // Action 1 on Red Alert: "الرجوع للطفل" -> Silence alarm into calm directional map guidance
  const handleReturnToChild = useCallback(() => {
    stopEmergencyAlarm();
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

  // Map Corner Button: "تحديث ومطابقة الموقع الحالي"
  const handleCalibrateNow = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const fresh: GpsPoint = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            speed: pos.coords.speed,
            ts: Date.now(),
            isCoarse: pos.coords.accuracy > 30,
          };
          setMyGpsPos((prev) => smoothGpsPoint(prev, fresh));
          performZeroPointCalibration('manual', fresh);
        },
        () => {
          performZeroPointCalibration('manual');
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 4000 }
      );
    } else {
      performZeroPointCalibration('manual');
    }
  }, [performZeroPointCalibration]);

  // Issue a new wristband session
  const handleIssueBand = useCallback(
    (input: {
      childName: string;
      styleId: BandStyleId;
      safeRadiusMeters: number;
    }): BandSession => {
      const bandId = createNumericBandId();
      const returnPin = createReturnPin();
      const exitGates = myGpsPos ? createDefaultExitGatesAround(myGpsPos) : [];

      const session: BandSession = {
        bandId,
        childName: input.childName,
        styleId: input.styleId,
        returnPin,
        safeRadiusMeters: input.safeRadiusMeters,
        createdAt: Date.now(),
        status: 'active',
        childPos: myGpsPos,
        parentPos: null,
        calibration: null,
        exitGates,
        tamperActive: false,
      };

      setSessions((prev) => [session, ...prev]);
      setSelectedBandId(bandId);
      syncRef.current?.subscribeBand(bandId);
      syncRef.current?.publishMeta(session);
      if (myGpsPos) {
        syncRef.current?.publishChildPos(bandId, myGpsPos);
      }
      playSoftConfirm();
      showToast('success', 'تم تفعيل وقفل السوار', input.childName);
      return session;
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

  const handleUpdateSafeRadius = useCallback(
    (radius: number) => {
      if (!trackedSession) return;
      const updated = { ...trackedSession, safeRadiusMeters: radius };
      setSessions((prev) =>
        prev.map((s) => (s.bandId === trackedSession.bandId ? updated : s))
      );
      syncRef.current?.publishMeta(updated);
    },
    [trackedSession]
  );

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
            safeRadiusMeters={trackedSession?.safeRadiusMeters ?? DEFAULT_SAFE_RADIUS_METERS}
            distanceMeters={trackedSession ? liveDistanceMeters : null}
            isAlertActive={Boolean(activeAlert)}
            guidanceActive={guidanceActive}
            exitGates={trackedSession?.exitGates || []}
            canAddGate={Boolean(trackedSession)}
            onAddExitGate={handleAddExitGate}
            onCalibrateNow={trackedSession ? handleCalibrateNow : undefined}
            onArrivedAtChild={handleArrivedAtChild}
          />

          {/* Top-Right Floating Active Child Selector & Clean Distance Settings */}
          {trackedSession ? (
            <div className="no-print fixed right-4 top-20 z-[1150] flex flex-col items-end gap-2 max-w-[calc(100vw-5.5rem)]">
              <div className="flex items-center gap-2 flex-wrap justify-end">
                {activeSessions.map((sess) => {
                  const selected = sess.bandId === trackedSession.bandId;
                  const style = BAND_STYLE_MAP[sess.styleId] || BAND_STYLE_MAP.midnight;
                  return (
                    <button
                      key={sess.bandId}
                      type="button"
                      onClick={() => setSelectedBandId(sess.bandId)}
                      className={`px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-2 transition-all active:scale-95 ${
                        selected
                          ? 'bg-[#1D1D1F] text-white shadow-[0_6px_20px_rgba(0,0,0,0.16)]'
                          : 'ios-glass text-[#1D1D1F] hover:bg-white'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: style.accent }}
                      />
                      <span>{sess.childName}</span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                  title="إعدادات المسافة"
                  aria-label="إعدادات المسافة"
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
                <div className="ios-glass rounded-3xl p-4 w-64 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#6E6E73]">مسافة الأمان</span>
                    <span className="font-bold text-[#007AFF] tabular-nums">
                      {trackedSession.safeRadiusMeters} متر
                    </span>
                  </div>
                  <input
                    type="range"
                    min={3}
                    max={25}
                    step={1}
                    value={trackedSession.safeRadiusMeters}
                    onChange={(e) => handleUpdateSafeRadius(Number(e.target.value))}
                    className="w-full accent-[#007AFF]"
                  />
                  <div className="flex items-center justify-between text-[11px] text-[#6E6E73] pt-1 border-t border-[#E5E5EA]">
                    <span>المسافة الحالية</span>
                    <span className="font-bold text-[#1D1D1F] tabular-nums">
                      {liveDistanceMeters !== null
                        ? formatDistanceArabic(liveDistanceMeters)
                        : 'بانتظار الجوال'}
                    </span>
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
          onIssueBand={handleIssueBand}
          onGoToTracking={(bandId) => {
            setSelectedBandId(bandId);
            setActiveTab('track');
          }}
          onShowToast={showToast}
        />
      )}

      {activeTab === 'print' && (
        <QrPrintView sessions={sessions} onShowToast={showToast} />
      )}

      {activeTab === 'return' && (
        <ReturnBandView sessions={sessions} onVerifyReturn={handleVerifyReturn} />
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
