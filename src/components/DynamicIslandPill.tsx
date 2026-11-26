import React from 'react';
import { AlertTriangle, CheckCircle2, Radio, WifiOff } from 'lucide-react';
import { ActiveAlertKind } from '../types/safestep';
import { MqttConnectionStatus } from '../utils/mqttSync';
import { formatDistanceArabic } from '../utils/geo';

interface DynamicIslandPillProps {
  connectionStatus: MqttConnectionStatus;
  gpsReady: boolean;
  activeAlert: ActiveAlertKind | null;
  distanceMeters: number | null;
  childName?: string;
  onClickAlert?: () => void;
}

export const DynamicIslandPill: React.FC<DynamicIslandPillProps> = ({
  connectionStatus,
  gpsReady,
  activeAlert,
  distanceMeters,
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
        className="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[1200] px-5 py-2.5 rounded-full bg-[#FF3B30] text-white shadow-[0_12px_32px_rgba(255,59,48,0.38)] flex items-center gap-2.5 text-xs sm:text-sm font-semibold whitespace-nowrap transition-transform active:scale-95"
      >
        <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={2} />
        <span>{label}</span>
      </button>
    );
  }

  const isConnected = connectionStatus === 'connected';
  const isOffline = connectionStatus === 'offline';

  return (
    <div
      className="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[1200] ios-glass rounded-full px-4 py-2 flex items-center gap-2.5 text-xs font-semibold text-[#1D1D1F] whitespace-nowrap"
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

      <span>
        {isOffline
          ? 'اتصال محلي'
          : isConnected
          ? 'متصل'
          : 'جارٍ الاتصال'}
      </span>

      <span className="text-[#86868B]" aria-hidden="true">
        •
      </span>

      <span className="text-[#34C759]">
        {childName
          ? distanceMeters !== null
            ? `آمن (${formatDistanceArabic(distanceMeters)})`
            : 'آمن'
          : gpsReady
          ? 'آمن'
          : 'تحديد الموقع'}
      </span>
    </div>
  );
};
