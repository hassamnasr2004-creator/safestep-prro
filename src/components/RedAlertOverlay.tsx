import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Navigation,
  ShieldAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ActiveAlertKind, BandStyleId } from '../types/safestep';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { formatDistanceArabic } from '../utils/geo';

interface RedAlertOverlayProps {
  alertKind: ActiveAlertKind | null;
  childName: string;
  childStyleId?: BandStyleId;
  distanceMeters: number | null;
  safeRadiusMeters?: number;
  arabicDirection?: string;
  soundSilenced: boolean;
  minimizedToMap: boolean;
  onToggleSilence: () => void;
  onReturnToChild: () => void;
  onArrivedAtChild: () => void;
}

export const RedAlertOverlay: React.FC<RedAlertOverlayProps> = ({
  alertKind,
  childName,
  childStyleId = 'midnight',
  distanceMeters,
  safeRadiusMeters,
  arabicDirection,
  soundSilenced,
  minimizedToMap,
  onToggleSilence,
  onReturnToChild,
  onArrivedAtChild,
}) => {
  if (!alertKind || minimizedToMap) return null;

  const bandStyle = BAND_STYLE_MAP[childStyleId] || BAND_STYLE_MAP.midnight;
  const exactNumber =
    distanceMeters !== null ? Math.max(0.1, distanceMeters).toFixed(1) : '0.0';
  const exactText =
    distanceMeters !== null ? formatDistanceArabic(distanceMeters) : '0.0 م';

  const headline =
    alertKind === 'tamper'
      ? 'تحذير أمني: محاولة فك سوار طفلك بدون تصريح'
      : alertKind === 'exit_gate'
      ? `تحذير فوري: طفلك ${childName} يقترب من بوابة الخروج — على بُعد ${exactNumber} متر منك`
      : `تحذير: طفلك ${childName} على بُعد ${exactNumber} متر منك`;

  const subtext =
    alertKind === 'tamper'
      ? 'يرجى التحقق من السوار والتوجه للطفل فوراً'
      : safeRadiusMeters !== undefined && distanceMeters !== null
      ? `تجاوز المسافة المسموح بها (${safeRadiusMeters} م)`
      : `خارج النطاق الآمن`;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-live="assertive"
      className="no-print fixed inset-0 z-[2000] ios-alert-pulse backdrop-blur-2xl text-white flex flex-col items-center justify-between px-6 py-8 sm:py-12 text-center overflow-y-auto"
    >
      {/* Top Child Wristband Identity Pill */}
      <div className="w-full max-w-md flex items-center justify-center">
        <div className="pl-4 pr-1.5 py-1.5 rounded-full bg-white/15 border border-white/30 backdrop-blur-md flex items-center gap-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.16)]">
          <span className="w-8 h-8 rounded-full bg-white flex items-center justify-center overflow-hidden shrink-0">
            <img
              src={bandStyle.imageUrl}
              alt={childName}
              referrerPolicy="no-referrer"
              className="w-6 h-6 object-contain mix-blend-multiply"
            />
          </span>
          <div className="text-right">
            <p className="text-xs font-bold leading-tight">{childName}</p>
            <p className="text-[10px] text-white/80 font-medium leading-tight">
              {alertKind === 'tamper' ? 'تنبيه أمان فوري' : 'خارج النطاق الآمن'}
            </p>
          </div>
        </div>
      </div>

      {/* Center Alert Emblem, Live Distance & Direction */}
      <div className="max-w-lg space-y-5 flex flex-col items-center my-4">
        <div className="relative w-28 h-28 flex items-center justify-center">
          <span className="ios-alert-ring absolute inset-0 rounded-full border-2 border-white/55 pointer-events-none" />
          <span
            className="ios-alert-ring absolute inset-0 rounded-full border-2 border-white/35 pointer-events-none"
            style={{ animationDelay: '0.7s' }}
          />
          <div className="relative w-24 h-24 rounded-full bg-white/20 border-2 border-white/40 flex items-center justify-center shadow-[0_16px_44px_rgba(0,0,0,0.25)]">
            {alertKind === 'tamper' ? (
              <ShieldAlert className="w-12 h-12 text-white" strokeWidth={1.9} />
            ) : (
              <AlertTriangle className="w-12 h-12 text-white" strokeWidth={1.9} />
            )}
          </div>
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold leading-snug tracking-tight">
            {headline}
          </h1>
          <p className="text-sm sm:text-base text-white/90 font-medium tabular-nums">
            {subtext}
          </p>
        </div>

        {alertKind !== 'tamper' && distanceMeters !== null && (
          <div className="flex flex-col items-center gap-2.5">
            <div className="px-7 py-3 rounded-full bg-white text-[#FF3B30] font-extrabold text-3xl sm:text-4xl tabular-nums shadow-[0_14px_34px_rgba(0,0,0,0.22)]">
              {exactText}
            </div>
            {arabicDirection && (
              <div className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white/15 border border-white/25 text-xs sm:text-sm font-semibold">
                <Compass className="w-4 h-4 shrink-0" strokeWidth={2} />
                <span>اتجه {arabicDirection} للوصول إلى {childName}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Action Pills: الرجوع للطفل + كتم الصوت + تم الوصول للطفل */}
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
