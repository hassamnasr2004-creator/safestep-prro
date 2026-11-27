import React from 'react';
import { AlertTriangle, CheckCircle2, Footprints, Radio, WifiOff } from 'lucide-react';
import { ActiveAlertKind } from '../types/safestep';
import { MqttConnectionStatus } from '../utils/mqttSync';
import { formatDistanceArabic } from '../utils/geo';

interface DynamicIslandPillProps {
  connectionStatus: MqttConnectionStatus;
  gpsReady: boolean;
  activeAlert: ActiveAlertKind | null;
  distanceMeters: number | null;
  safeRadiusMeters?: number;
  stepCount?: number;
  childName?: string;
  onClickAlert?: () => void;
}

export const DynamicIslandPill: React.FC<DynamicIslandPillProps> = ({
  connectionStatus,
  gpsReady,
  activeAlert,
  distanceMeters,
  safeRadiusMeters,
  stepCount = 0,
  childName,
  onClickAlert,
}) => {
  if (activeAlert) {
    const label =
      activeAlert === 'tamper'
        ? 'محاولة فك السوار'
        : activeAlert === 'exit_gate'
        ? 'اقتراب من بوابة الخروج'
        : `ابتعاد ${distanceMeters !== null ? formatDistanceArabic(distanceMeters) : ''}`;

    return (
      <button
        type="button"
        onClick={onClickAlert}
        className="no-print fixed top-3.5 left-1/2 -translate-x-1/2 z-[1200] px-5 py-2 rounded-full bg-[#FF3B30] text-white shadow-[0_12px_32px_rgba(255,59,48,0.38)] flex items-center gap-2 text-xs sm:text-sm font-bold whitespace-nowrap transition-transform active:scale-95"
      >
        <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={2.2} />
        <span className="tabular-nums">
          {label} • الخطوات: {stepCount}
        </span>
      </button>
    );
  }

  const isConnected = connectionStatus === 'connected';
  const isOffline = connectionStatus === 'offline';

  // Live Step Count + Exact Distance vs Allowed Limit Telemetry Pill
  if (childName && safeRadiusMeters !== undefined) {
    const distLabel = formatDistanceArabic(distanceMeters ?? 0);
    return (
      <div
        className="no-print fixed top-3.5 left-1/2 -translate-x-1/2 z-[1200] ios-glass rounded-full px-3.5 sm:px-4 py-2 flex items-center gap-2 text-[11px] sm:text-xs font-bold text-[#1D1D1F] whitespace-nowrap max-w-[calc(100vw-1rem)] shadow-[0_8px_26px_rgba(0,0,0,0.09)]"
        role="status"
        aria-live="polite"
      >
        <span className="inline-flex items-center gap-1 text-[#1E8E3E] shrink-0">
          {isOffline ? (
            <WifiOff className="w-3.5 h-3.5 text-[#FF9500]" strokeWidth={2.2} />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#34C759]" strokeWidth={2.2} />
          )}
          <span className="hidden sm:inline">{isOffline ? 'محلي' : 'متصل • آمن'}</span>
        </span>

        <span className="hidden sm:inline text-[#C7C7CC]" aria-hidden="true">
          •
        </span>

        <span className="inline-flex items-center gap-1 text-[#007AFF] tabular-nums shrink-0">
          <Footprints className="w-3.5 h-3.5" strokeWidth={2.2} />
          <span>الخطوات: {stepCount}</span>
        </span>

        <span className="text-[#C7C7CC]" aria-hidden="true">
          •
        </span>

        <span className="tabular-nums text-[#1D1D1F] truncate">
          المسافة: <span className="text-[#1E8E3E]">{distLabel}</span>{' '}
          <span className="text-[#6E6E73] font-semibold">(المسموح {safeRadiusMeters} م)</span>
        </span>
      </div>
    );
  }

  return (
    <div
      className="no-print fixed top-3.5 left-1/2 -translate-x-1/2 z-[1200] ios-glass rounded-full px-4 py-2 flex items-center gap-2.5 text-xs font-semibold text-[#1D1D1F] whitespace-nowrap"
      role="status"
      aria-live="polite"
    >
      {isOffline ? (
        <WifiOff className="w-3.5 h-3.5 text-[#FF9500] shrink-0" strokeWidth={2} />
      ) : gpsReady ? (
        <CheckCircle2 className="w-3.5 h-3.5 text-[#34C759] shrink-0" strokeWidth={2} />
      ) : (
        <Radio className="w-3.5 h-3.5 text-[#007AFF] shrink-0" strokeWidth={2} />
      )}

      <span>{isOffline ? 'اتصال محلي' : isConnected ? 'متصل' : 'جارٍ الاتصال'}</span>

      <span className="text-[#86868B]" aria-hidden="true">
        •
      </span>

      <span className="text-[#34C759]">{gpsReady ? 'آمن' : 'تحديد الموقع'}</span>
    </div>
  );
};
