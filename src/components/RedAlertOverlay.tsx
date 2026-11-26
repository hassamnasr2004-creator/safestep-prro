import React from 'react';
import { AlertTriangle, MapPin, ShieldAlert, Volume2, VolumeX } from 'lucide-react';
import { ActiveAlertKind } from '../types/safestep';
import { formatDistanceArabic } from '../utils/geo';

interface RedAlertOverlayProps {
  alertKind: ActiveAlertKind | null;
  childName: string;
  distanceMeters: number | null;
  soundSilenced: boolean;
  minimizedToMap: boolean;
  onToggleSilence: () => void;
  onMinimizeToMap: () => void;
  onClearTamper?: () => void;
}

export const RedAlertOverlay: React.FC<RedAlertOverlayProps> = ({
  alertKind,
  childName,
  distanceMeters,
  soundSilenced,
  minimizedToMap,
  onToggleSilence,
  onMinimizeToMap,
  onClearTamper,
}) => {
  if (!alertKind || minimizedToMap) return null;

  const formattedMeters =
    distanceMeters !== null ? Math.max(1, Math.round(distanceMeters)) : 0;
  const exactText =
    distanceMeters !== null ? formatDistanceArabic(distanceMeters) : '0 م';

  const headline =
    alertKind === 'tamper'
      ? 'تحذير أمني: محاولة فك سوار طفلك بدون تصريح'
      : alertKind === 'exit_gate'
      ? `تحذير فوري: طفلك يقترب من بوابة الخروج — يبعد ${formattedMeters} متر عنك`
      : `تحذير: طفلك ${childName} على بُعد ${formattedMeters} متر منك`;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-live="assertive"
      className="no-print fixed inset-0 z-[2000] ios-alert-pulse backdrop-blur-2xl text-white flex flex-col items-center justify-between px-6 py-12 text-center"
    >
      <div className="w-full max-w-md flex items-center justify-center">
        <div className="px-4 py-1.5 rounded-full bg-white/15 border border-white/25 text-xs font-semibold">
          {childName}
        </div>
      </div>

      <div className="max-w-lg space-y-6 flex flex-col items-center">
        <div className="w-24 h-24 rounded-full bg-white/15 border border-white/30 flex items-center justify-center shadow-[0_16px_40px_rgba(0,0,0,0.2)]">
          {alertKind === 'tamper' ? (
            <ShieldAlert className="w-12 h-12 text-white" strokeWidth={1.8} />
          ) : (
            <AlertTriangle className="w-12 h-12 text-white" strokeWidth={1.8} />
          )}
        </div>

        <h1 className="text-2xl sm:text-3xl font-bold leading-snug tracking-tight">
          {headline}
        </h1>

        {alertKind !== 'tamper' && distanceMeters !== null && (
          <div className="px-6 py-3 rounded-full bg-white/15 border border-white/25 font-bold text-3xl tabular-nums">
            {exactText}
          </div>
        )}
      </div>

      <div className="w-full max-w-sm flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onToggleSilence}
            className="py-3.5 px-4 rounded-full bg-white text-[#FF3B30] font-bold text-sm shadow-lg flex items-center justify-center gap-2 transition-transform active:scale-95"
          >
            {soundSilenced ? (
              <>
                <Volume2 className="w-4 h-4" strokeWidth={2} />
                <span>تشغيل الصوت</span>
              </>
            ) : (
              <>
                <VolumeX className="w-4 h-4" strokeWidth={2} />
                <span>كتم الصوت</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onMinimizeToMap}
            className="py-3.5 px-4 rounded-full bg-white/20 hover:bg-white/25 border border-white/30 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-transform active:scale-95"
          >
            <MapPin className="w-4 h-4" strokeWidth={2} />
            <span>عرض الخريطة</span>
          </button>
        </div>

        {alertKind === 'tamper' && onClearTamper && (
          <button
            type="button"
            onClick={onClearTamper}
            className="w-full py-3 px-4 rounded-full bg-black/20 hover:bg-black/30 border border-white/20 text-white text-xs font-semibold transition-colors"
          >
            الطفل معي بأمان
          </button>
        )}
      </div>
    </div>
  );
};
