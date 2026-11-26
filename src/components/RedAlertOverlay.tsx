import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Navigation,
  ShieldAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ActiveAlertKind } from '../types/safestep';
import { formatDistanceArabic } from '../utils/geo';

interface RedAlertOverlayProps {
  alertKind: ActiveAlertKind | null;
  childName: string;
  distanceMeters: number | null;
  soundSilenced: boolean;
  minimizedToMap: boolean;
  onToggleSilence: () => void;
  onReturnToChild: () => void;
  onArrivedAtChild: () => void;
}

export const RedAlertOverlay: React.FC<RedAlertOverlayProps> = ({
  alertKind,
  childName,
  distanceMeters,
  soundSilenced,
  minimizedToMap,
  onToggleSilence,
  onReturnToChild,
  onArrivedAtChild,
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
      className="no-print fixed inset-0 z-[2000] ios-alert-pulse backdrop-blur-2xl text-white flex flex-col items-center justify-between px-6 py-10 sm:py-12 text-center"
    >
      {/* Top Pill */}
      <div className="w-full max-w-md flex items-center justify-center">
        <div className="px-4 py-1.5 rounded-full bg-white/15 border border-white/25 text-xs font-semibold">
          {childName}
        </div>
      </div>

      {/* Center Alert Message */}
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

      {/* Bottom Action Pills: الرجوع للطفل + تم الوصول للطفل + كتم الصوت */}
      <div className="w-full max-w-sm space-y-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onReturnToChild}
            className="flex-1 py-4 px-5 rounded-full bg-white text-[#FF3B30] font-bold text-sm sm:text-base shadow-[0_12px_28px_rgba(0,0,0,0.22)] flex items-center justify-center gap-2 transition-transform active:scale-95"
          >
            <Navigation className="w-4 h-4 fill-current" strokeWidth={2} />
            <span>الرجوع للطفل</span>
          </button>

          <button
            type="button"
            onClick={onToggleSilence}
            title={soundSilenced ? 'تشغيل الصوت' : 'كتم الصوت'}
            aria-label={soundSilenced ? 'تشغيل الصوت' : 'كتم الصوت'}
            className="w-14 h-14 rounded-full bg-white/20 hover:bg-white/25 border border-white/30 text-white flex items-center justify-center shrink-0 transition-transform active:scale-95"
          >
            {soundSilenced ? (
              <Volume2 className="w-5 h-5" strokeWidth={2} />
            ) : (
              <VolumeX className="w-5 h-5" strokeWidth={2} />
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onArrivedAtChild}
          className="w-full py-3.5 px-5 rounded-full bg-[#34C759] hover:bg-[#2EB350] text-white font-bold text-sm sm:text-base shadow-[0_10px_24px_rgba(0,0,0,0.18)] flex items-center justify-center gap-2 transition-transform active:scale-95"
        >
          <CheckCircle2 className="w-5 h-5" strokeWidth={2.2} />
          <span>تم الوصول — الطفل في المنطقة الآمنة</span>
        </button>
      </div>
    </div>
  );
};
