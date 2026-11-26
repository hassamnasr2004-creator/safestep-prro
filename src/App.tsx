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
  createDefaultExitGatesAround,
  formatDistanceArabic,
  haversineMeters,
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
    return Array.isArray(parsed) ? parsed : [];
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

  // Real GPS state (auto-started on mount)
  const [myGpsPos, setMyGpsPos] = useState<GpsPoint | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);

  // MQTT connection state
  const [connectionStatus, setConnectionStatus] = useState<MqttConnectionStatus>('connecting');
  const syncRef = useRef<SafeStepRealtimeSync | null>(null);
  const externalWristbandUpdateTsRef = useRef<Record<string, number>>({});

  // Alert & audio states
  const [soundSilenced, setSoundSilenced] = useState(false);
  const [alertMinimized, setAlertMinimized] = useState(false);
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
        externalWristbandUpdateTsRef.current[bandId] = pos.ts;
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
                exitGates: [],
                tamperActive: false,
              },
              ...prev,
            ];
          }
          return prev.map((s) => (s.bandId === bandId ? { ...s, childPos: pos } : s));
        });
      },
      onParentPos: (bandId, pos, fromSelf) => {
        if (fromSelf) return;
        setSessions((prev) =>
          prev.map((s) => (s.bandId === bandId ? { ...s, parentPos: pos } : s))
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

  // Auto-enable real GPS immediately on mount (no manual toggle)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('جهازك لا يدعم تحديد الموقع GPS');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const pt: GpsPoint = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          ts: Date.now(),
        };
        setMyGpsPos(pt);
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

  // Broadcast live GPS continuously over MQTT according to device role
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

    // Booth / Primary device: anchor live GPS as child wristband position when no external ?w= unit is broadcasting
    const now = Date.now();
    setSessions((prev) =>
      prev.map((s) => {
        if (s.status !== 'active') return s;
        const lastExternal = externalWristbandUpdateTsRef.current[s.bandId] || 0;
        if (now - lastExternal > 8000) {
          sync?.publishChildPos(s.bandId, myGpsPos);
          return { ...s, childPos: myGpsPos };
        }
        return s;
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

  // Compute bidirectional relative GPS coordinates & exact Haversine distance
  const effectiveParentPos = useMemo(() => {
    if (route.mode === 'parent') return myGpsPos || trackedSession?.parentPos || null;
    return trackedSession?.parentPos || myGpsPos || null;
  }, [route.mode, myGpsPos, trackedSession]);

  const effectiveChildPos = useMemo(() => {
    if (route.mode === 'wristband') return myGpsPos || trackedSession?.childPos || null;
    return trackedSession?.childPos || (route.mode === 'booth' && trackedSession ? myGpsPos : null);
  }, [route.mode, myGpsPos, trackedSession]);

  const liveDistanceMeters = useMemo(() => {
    if (!effectiveParentPos || !effectiveChildPos) return null;
    return haversineMeters(effectiveParentPos, effectiveChildPos);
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

      if (!soundSilenced) {
        startEmergencyAlarm();
      } else {
        stopEmergencyAlarm();
      }
    } else {
      // Auto-clear back to calm safe map when returning inside safe radius
      stopEmergencyAlarm();
      if (prev !== null) {
        setSoundSilenced(false);
        setAlertMinimized(false);
      }
    }

    prevAlertKindRef.current = activeAlert;
  }, [activeAlert, soundSilenced, route.mode, trackedSession, liveDistanceMeters]);

  useEffect(() => {
    return () => {
      stopEmergencyAlarm();
    };
  }, []);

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
        // Unauthorized unlock attempt -> fire real tamper alert to Parent's phone via MQTT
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

  const handleClearTamper = useCallback(() => {
    if (!trackedSession) return;
    syncRef.current?.publishTamper(trackedSession.bandId, false);
    setSessions((prev) =>
      prev.map((s) =>
        s.bandId === trackedSession.bandId ? { ...s, tamperActive: false } : s
      )
    );
  }, [trackedSession]);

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
          onToggleSilence={() => setSoundSilenced((prev) => !prev)}
          onMinimizeAlert={() => setAlertMinimized(true)}
          onExpandAlert={() => setAlertMinimized(false)}
          onClearTamper={handleClearTamper}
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
        onClickAlert={() => setAlertMinimized(false)}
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
            exitGates={trackedSession?.exitGates || []}
            canAddGate={Boolean(trackedSession)}
            onAddExitGate={handleAddExitGate}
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
            /* Clean Empty-State Floating Pill over Live GPS Map */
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
          onMinimizeToMap={() => setAlertMinimized(true)}
          onClearTamper={handleClearTamper}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
