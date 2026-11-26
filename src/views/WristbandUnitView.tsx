import React from 'react';
import { Lock, Radio, ShieldCheck } from 'lucide-react';
import { BandSession, GpsPoint } from '../types/safestep';
import { MqttConnectionStatus } from '../utils/mqttSync';
import { DynamicIslandPill } from '../components/DynamicIslandPill';

interface WristbandUnitViewProps {
  bandId: string;
  session: BandSession | null;
  livePos: GpsPoint | null;
  connectionStatus: MqttConnectionStatus;
  gpsError: string | null;
}

export const WristbandUnitView: React.FC<WristbandUnitViewProps> = ({
  bandId,
  session,
  livePos,
  connectionStatus,
  gpsError,
}) => {
  const childName = session?.childName || `سوار ${bandId}`;

  return (
    <div className="min-h-[100dvh] bg-[#F5F5F7] flex flex-col items-center justify-center px-5">
      <DynamicIslandPill
        connectionStatus={connectionStatus}
        gpsReady={Boolean(livePos)}
        activeAlert={null}
        distanceMeters={null}
        childName={childName}
      />

      <div className="w-full max-w-sm ios-glass rounded-[32px] p-7 text-center space-y-6">
        <div className="w-20 h-20 rounded-full bg-[#007AFF]/12 mx-auto flex items-center justify-center">
          <Radio className="w-9 h-9 text-[#007AFF]" strokeWidth={1.75} />
        </div>

        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#007AFF]">وحدة السوار النشطة</p>
          <h1 className="text-2xl font-bold text-[#1D1D1F]">{childName}</h1>
          <p className="text-xs text-[#6E6E73] tabular-nums">{bandId}</p>
        </div>

        <div className="bg-white rounded-2xl border border-[#E5E5EA] p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[#6E6E73]">حالة القفل</span>
            <span className="inline-flex items-center gap-1 font-semibold text-[#34C759]">
              <Lock className="w-3.5 h-3.5" strokeWidth={2} />
              <span>{session?.status === 'returned' ? 'مفتوح' : 'مقفول'}</span>
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#6E6E73]">بث الموقع</span>
            <span className="inline-flex items-center gap-1 font-semibold text-[#1D1D1F] tabular-nums">
              <ShieldCheck className="w-3.5 h-3.5 text-[#007AFF]" strokeWidth={2} />
              <span>
                {gpsError
                  ? gpsError
                  : livePos
                  ? `دقة ${Math.round(livePos.accuracy || 5)} م`
                  : 'جارٍ التحديد'}
              </span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
