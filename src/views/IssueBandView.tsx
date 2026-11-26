import React, { useEffect, useState } from 'react';
import { Check, Copy, Lock, Navigation, QrCode, Smartphone } from 'lucide-react';
import { BAND_STYLES, DEFAULT_SAFE_RADIUS_METERS } from '../data/safestepData';
import { BandSession, BandStyleId } from '../types/safestep';
import {
  buildParentTrackingUrl,
  buildWristbandUnitUrl,
  generateQrDataUrl,
} from '../utils/qrExport';

interface IssueBandViewProps {
  onIssueBand: (input: {
    childName: string;
    styleId: BandStyleId;
    safeRadiusMeters: number;
  }) => BandSession;
  onGoToTracking: (bandId: string) => void;
  onShowToast: (type: 'info' | 'success' | 'warning' | 'error', title: string) => void;
}

export const IssueBandView: React.FC<IssueBandViewProps> = ({
  onIssueBand,
  onGoToTracking,
  onShowToast,
}) => {
  const [childName, setChildName] = useState('');
  const [styleId, setStyleId] = useState<BandStyleId>('midnight');
  const [safeRadiusMeters, setSafeRadiusMeters] = useState<number>(DEFAULT_SAFE_RADIUS_METERS);
  const [issuedSession, setIssuedSession] = useState<BandSession | null>(null);
  const [qrMode, setQrMode] = useState<'parent' | 'wristband'>('parent');
  const [qrImageUrl, setQrImageUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const activeUrl = issuedSession
    ? qrMode === 'parent'
      ? buildParentTrackingUrl(issuedSession.bandId)
      : buildWristbandUnitUrl(issuedSession.bandId)
    : '';

  useEffect(() => {
    if (!activeUrl) {
      setQrImageUrl('');
      return;
    }
    let cancelled = false;
    generateQrDataUrl(activeUrl, { width: 420, darkColor: '#1D1D1F', lightColor: '#FFFFFF' })
      .then((url) => {
        if (!cancelled) setQrImageUrl(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeUrl]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = childName.trim();
    if (trimmed.length < 2) {
      onShowToast('warning', 'أدخل اسم الطفل');
      return;
    }
    const created = onIssueBand({
      childName: trimmed,
      styleId,
      safeRadiusMeters,
    });
    setIssuedSession(created);
    setQrMode('parent');
    setChildName('');
  };

  const handleCopyLink = async () => {
    if (!activeUrl) return;
    try {
      await navigator.clipboard.writeText(activeUrl);
      setCopied(true);
      onShowToast('success', 'تم نسخ الرابط');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onShowToast('warning', 'تعذر النسخ');
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-32 px-4 flex items-center justify-center">
      <div className="w-full max-w-md space-y-5">
        {!issuedSession ? (
          <form
            onSubmit={handleSubmit}
            className="ios-glass rounded-[32px] p-6 sm:p-7 space-y-6"
          >
            <div className="text-center space-y-1">
              <h1 className="text-xl font-bold text-[#1D1D1F]">إصدار سوار</h1>
            </div>

            <div className="space-y-2">
              <label htmlFor="issue-child-name" className="block text-xs font-semibold text-[#6E6E73] px-1">
                اسم الطفل
              </label>
              <input
                id="issue-child-name"
                type="text"
                value={childName}
                onChange={(e) => setChildName(e.target.value)}
                placeholder="مثال: آدم"
                autoComplete="off"
                className="w-full px-4 py-3.5 rounded-2xl bg-white border border-[#E5E5EA] text-sm font-medium text-[#1D1D1F] placeholder:text-[#AEAEB2] focus:outline-none focus:border-[#007AFF] transition-colors"
              />
            </div>

            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-[#6E6E73] px-1">شكل السوار</span>
              <div className="grid grid-cols-2 gap-2.5">
                {BAND_STYLES.map((style) => {
                  const selected = styleId === style.id;
                  return (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() => setStyleId(style.id)}
                      className={`p-3.5 rounded-2xl border text-right flex items-center gap-3 transition-all active:scale-[0.98] ${
                        selected
                          ? 'bg-white border-[#007AFF] shadow-[0_4px_16px_rgba(0,122,255,0.14)]'
                          : 'bg-white/60 border-[#E5E5EA] hover:bg-white'
                      }`}
                    >
                      <span
                        className="w-8 h-8 rounded-full shrink-0 border-2 border-white shadow-sm flex items-center justify-center"
                        style={{ backgroundColor: style.color }}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: style.accent }}
                        />
                      </span>
                      <span className="text-xs font-semibold text-[#1D1D1F] truncate">
                        {style.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold text-[#6E6E73]">مسافة الأمان</span>
                <span className="text-xs font-bold text-[#007AFF] tabular-nums">
                  {safeRadiusMeters} متر
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[4, 6, 10, 15].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSafeRadiusMeters(m)}
                    className={`py-2.5 rounded-xl text-xs font-semibold tabular-nums transition-all ${
                      safeRadiusMeters === m
                        ? 'bg-[#007AFF] text-white shadow-sm'
                        : 'bg-white/70 text-[#1D1D1F] border border-[#E5E5EA] hover:bg-white'
                    }`}
                  >
                    {m} م
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-3.5 px-5 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-sm font-semibold shadow-[0_8px_22px_rgba(0,122,255,0.3)] flex items-center justify-center gap-2 transition-transform active:scale-[0.98]"
            >
              <Lock className="w-4 h-4" strokeWidth={2} />
              <span>قفل وتفعيل السوار</span>
            </button>
          </form>
        ) : (
          <div className="ios-glass rounded-[32px] p-6 sm:p-7 space-y-5 text-center">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#34C759]">
                <Check className="w-4 h-4" strokeWidth={2.2} />
                <span>السوار مقفول ونشط</span>
              </div>
              <h2 className="text-xl font-bold text-[#1D1D1F]">{issuedSession.childName}</h2>
            </div>

            {/* Parent QR vs Wristband Device QR Switcher */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#E5E5EA]/70">
              <button
                type="button"
                onClick={() => setQrMode('parent')}
                className={`py-2 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  qrMode === 'parent'
                    ? 'bg-white text-[#1D1D1F] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                <QrCode className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>جوال ولي الأمر</span>
              </button>
              <button
                type="button"
                onClick={() => setQrMode('wristband')}
                className={`py-2 px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  qrMode === 'wristband'
                    ? 'bg-white text-[#1D1D1F] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" strokeWidth={1.85} />
                <span>وحدة السوار</span>
              </button>
            </div>

            <div className="bg-white rounded-3xl p-5 border border-[#E5E5EA] flex flex-col items-center gap-3">
              {qrImageUrl ? (
                <img
                  src={qrImageUrl}
                  alt={issuedSession.childName}
                  className="w-52 h-52 rounded-xl"
                />
              ) : (
                <div className="w-52 h-52 rounded-xl bg-[#F5F5F7] animate-pulse" />
              )}

              <div className="flex items-center justify-center gap-4 text-xs text-[#6E6E73] pt-1">
                <span>
                  رقم السوار:{' '}
                  <strong className="text-[#1D1D1F] tabular-nums">{issuedSession.bandId}</strong>
                </span>
                <span aria-hidden="true">•</span>
                <span>
                  رمز التسليم:{' '}
                  <strong className="text-[#007AFF] tabular-nums">{issuedSession.returnPin}</strong>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleCopyLink}
                className="py-3 px-4 rounded-full bg-white border border-[#E5E5EA] text-[#1D1D1F] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#F5F5F7] transition-colors"
              >
                {copied ? (
                  <Check className="w-4 h-4 text-[#34C759]" strokeWidth={2} />
                ) : (
                  <Copy className="w-4 h-4 text-[#6E6E73]" strokeWidth={1.85} />
                )}
                <span>نسخ الرابط</span>
              </button>

              <button
                type="button"
                onClick={() => onGoToTracking(issuedSession.bandId)}
                className="py-3 px-4 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-[0_6px_18px_rgba(0,122,255,0.28)] transition-transform active:scale-95"
              >
                <Navigation className="w-4 h-4" strokeWidth={2} />
                <span>التتبع الحي</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIssuedSession(null)}
              className="text-xs font-semibold text-[#6E6E73] hover:text-[#1D1D1F] transition-colors"
            >
              إصدار سوار آخر
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
