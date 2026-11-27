import React, { useState } from 'react';
import { Eye, EyeOff, Footprints, KeyRound, ShieldCheck } from 'lucide-react';
import { ActiveAlertKind, BandSession, GpsPoint } from '../types/safestep';
import { MqttConnectionStatus } from '../utils/mqttSync';
import {
  bearingToArabicDirection,
  computeBearingDegrees,
  formatDistanceArabic,
} from '../utils/geo';
import { DynamicIslandPill } from '../components/DynamicIslandPill';
import { LiveGpsMap } from '../components/LiveGpsMap';
import { RedAlertOverlay } from '../components/RedAlertOverlay';

interface ParentLockedViewProps {
  bandId: string;
  session: BandSession | null;
  parentPos: GpsPoint | null;
  childPos: GpsPoint | null;
  distanceMeters: number | null;
  activeAlert: ActiveAlertKind | null;
  connectionStatus: MqttConnectionStatus;
  gpsError: string | null;
  soundSilenced: boolean;
  alertMinimized: boolean;
  guidanceActive: boolean;
  onToggleSilence: () => void;
  onReturnToChild: () => void;
  onArrivedAtChild: () => void;
  onExpandAlert: () => void;
  onCalibrateNow: () => void;
  onRefreshGps?: (forceLive?: boolean) => Promise<GpsPoint | null> | void;
  onSetManualLocation?: (lat: number, lng: number) => void;
  onUnlockToLiveGps?: () => void;
  isLocationPinned?: boolean;
  onMoveChildToLocation?: (bandId: string, lat: number, lng: number) => void;
  onMoveChildDirection?: (northMeters: number, eastMeters: number) => void;
  onReturnChildToParent?: () => void;
  onMoveParentDirection?: (northMeters: number, eastMeters: number) => void;
  onStepTowardChild?: () => void;
  onResetParentMovement?: () => void;
  isParentManualMoving?: boolean;
  stepCount?: number;
  walkingSensorEnabled?: boolean;
  motionPermNeeded?: boolean;
  onToggleWalkingSensor?: () => void;
}

export const ParentLockedView: React.FC<ParentLockedViewProps> = ({
  bandId,
  session,
  parentPos,
  childPos,
  distanceMeters,
  activeAlert,
  connectionStatus,
  gpsError,
  soundSilenced,
  alertMinimized,
  guidanceActive,
  onToggleSilence,
  onReturnToChild,
  onArrivedAtChild,
  onExpandAlert,
  onCalibrateNow,
  onRefreshGps,
  onSetManualLocation,
  onUnlockToLiveGps,
  isLocationPinned = false,
  onMoveChildToLocation,
  onMoveChildDirection,
  onReturnChildToParent,
  onMoveParentDirection,
  onStepTowardChild,
  onResetParentMovement,
  isParentManualMoving,
  stepCount = 0,
  walkingSensorEnabled = false,
  motionPermNeeded = false,
  onToggleWalkingSensor,
}) => {
  const [showPin, setShowPin] = useState(false);
  const [pinModeOpen, setPinModeOpen] = useState(false);

  const childName = session?.childName || `سوار ${bandId}`;
  const safeRadius = session?.safeRadiusMeters ?? 6;
  const stepLabel =
    stepCount === 0
      ? '0 خطوة'
      : stepCount === 1
      ? 'خطوة واحدة'
      : stepCount === 2
      ? 'خطوتان'
      : stepCount <= 10
      ? `${stepCount} خطوات`
      : `${stepCount} خطوة`;

  return (
    <div className="relative w-full h-[100dvh] overflow-hidden bg-[#F5F5F7]">
      <DynamicIslandPill
        connectionStatus={connectionStatus}
        gpsReady={Boolean(parentPos)}
        activeAlert={activeAlert}
        distanceMeters={distanceMeters}
        childName={childName}
        onClickAlert={onExpandAlert}
      />

      <LiveGpsMap
        parentPos={parentPos}
        childPos={childPos}
        childName={childName}
        childStyleId={session?.styleId}
        safeRadiusMeters={safeRadius}
        distanceMeters={distanceMeters}
        isAlertActive={Boolean(activeAlert)}
        guidanceActive={guidanceActive}
        exitGates={session?.exitGates || []}
        onCalibrateNow={onCalibrateNow}
        onRefreshGps={onRefreshGps}
        onSetManualLocation={onSetManualLocation}
        onUnlockToLiveGps={onUnlockToLiveGps}
        isLocationPinned={isLocationPinned}
        onMoveChildToLocation={onMoveChildToLocation}
        onMoveChildDirection={onMoveChildDirection}
        onReturnChildToParent={onReturnChildToParent}
        onMoveParentDirection={onMoveParentDirection}
        onStepTowardChild={onStepTowardChild}
        onResetParentMovement={onResetParentMovement}
        isParentManualMoving={isParentManualMoving}
        onArrivedAtChild={onArrivedAtChild}
        stepCount={stepCount}
        walkingSensorEnabled={walkingSensorEnabled}
        motionPermNeeded={motionPermNeeded}
        onToggleWalkingSensor={onToggleWalkingSensor}
        hideBottomStatusOnMobile={true}
        onPinModeChange={setPinModeOpen}
        bottomBarOffsetClass="bottom-5"
      />

      {/* Locked Parent Bottom Floating Card */}
      {!pinModeOpen && (
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[1150] w-[calc(100vw-1.5rem)] max-w-md ios-glass rounded-[28px] p-4 sm:p-5 space-y-3.5">
        {session?.status === 'returned' ? (
          <div className="flex items-center justify-center gap-2 py-2 text-sm font-bold text-[#34C759]">
            <ShieldCheck className="w-5 h-5" strokeWidth={2} />
            <span>تم تسليم السوار وإنهاء الجلسة بأمان</span>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-base font-bold text-[#1D1D1F] truncate">{childName}</p>
                <p className="text-xs text-[#6E6E73] mt-0.5 tabular-nums">
                  {gpsError
                    ? gpsError
                    : distanceMeters !== null
                    ? `المسافة الحالية ${formatDistanceArabic(distanceMeters)} • الحد الآمن ${safeRadius} م`
                    : 'جارٍ استقبال موقع السوار'}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {onToggleWalkingSensor && (
                  <button
                    type="button"
                    onClick={onToggleWalkingSensor}
                    className={`px-2.5 py-1.5 rounded-full text-[11px] font-bold tabular-nums flex items-center gap-1 transition-all active:scale-95 ${
                      walkingSensorEnabled
                        ? 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.28)]'
                        : 'bg-black/6 text-[#6E6E73] hover:bg-black/10'
                    }`}
                  >
                    <Footprints className="w-3.5 h-3.5" strokeWidth={2.1} />
                    <span>{walkingSensorEnabled ? stepLabel : 'تفعيل المشي'}</span>
                  </button>
                )}
                <div
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold tabular-nums ${
                    activeAlert
                      ? 'bg-[#FF3B30] text-white'
                      : 'bg-[#34C759]/14 text-[#1E8E3E]'
                  }`}
                >
                  {distanceMeters !== null ? formatDistanceArabic(distanceMeters) : '—'}
                </div>
              </div>
            </div>

            {session?.returnPin && (
              <div className="pt-3 border-t border-[#E5E5EA]/80 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#6E6E73]">
                  <KeyRound className="w-4 h-4 text-[#007AFF]" strokeWidth={1.85} />
                  <span>رمز التسليم</span>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className="font-bold text-sm tracking-[0.22em] text-[#1D1D1F] tabular-nums"
                    dir="ltr"
                  >
                    {showPin ? session.returnPin : '••••'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPin((prev) => !prev)}
                    aria-label={showPin ? 'إخفاء الرمز' : 'إظهار الرمز'}
                    className="w-8 h-8 rounded-full bg-white border border-[#E5E5EA] flex items-center justify-center text-[#6E6E73] hover:text-[#1D1D1F]"
                  >
                    {showPin ? (
                      <EyeOff className="w-3.5 h-3.5" strokeWidth={1.85} />
                    ) : (
                      <Eye className="w-3.5 h-3.5" strokeWidth={1.85} />
                    )}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      )}

      <RedAlertOverlay
        alertKind={activeAlert}
        childName={childName}
        childStyleId={session?.styleId}
        distanceMeters={distanceMeters}
        safeRadiusMeters={safeRadius}
        arabicDirection={
          parentPos && childPos
            ? bearingToArabicDirection(computeBearingDegrees(parentPos, childPos))
            : undefined
        }
        soundSilenced={soundSilenced}
        minimizedToMap={alertMinimized}
        onToggleSilence={onToggleSilence}
        onReturnToChild={onReturnToChild}
        onArrivedAtChild={onArrivedAtChild}
      />
    </div>
  );
};
