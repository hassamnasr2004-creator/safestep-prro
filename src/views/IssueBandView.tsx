import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Lock,
  Navigation,
  Plus,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { BAND_STYLE_MAP, BAND_STYLES } from '../data/safestepData';
import { BandSession, BandStyleId } from '../types/safestep';
import {
  buildParentTrackingUrl,
  buildWristbandUnitUrl,
  generateQrDataUrl,
} from '../utils/qrExport';

interface ChildDraft {
  id: string;
  childName: string;
  styleId: BandStyleId;
}

interface IssueBandViewProps {
  globalSafeRadiusMeters: number;
  onChangeGlobalSafeRadius: (radius: number) => void;
  onIssueBands: (
    entries: Array<{ childName: string; styleId: BandStyleId }>,
    safeRadiusMeters: number
  ) => BandSession[];
  onGoToTracking: (bandId: string) => void;
  onGoToPrint: () => void;
  onShowToast: (type: 'info' | 'success' | 'warning' | 'error', title: string) => void;
}

const STYLE_CYCLE: BandStyleId[] = ['midnight', 'crimson', 'slate', 'pearl'];

function createDraft(index: number): ChildDraft {
  return {
    id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    childName: '',
    styleId: STYLE_CYCLE[index % STYLE_CYCLE.length],
  };
}

export const IssueBandView: React.FC<IssueBandViewProps> = ({
  globalSafeRadiusMeters,
  onChangeGlobalSafeRadius,
  onIssueBands,
  onGoToTracking,
  onGoToPrint,
  onShowToast,
}) => {
  const [drafts, setDrafts] = useState<ChildDraft[]>(() => [createDraft(0)]);
  const [issuedBatch, setIssuedBatch] = useState<BandSession[]>([]);
  const [activeIssuedId, setActiveIssuedId] = useState<string>('');
  const [qrMode, setQrMode] = useState<'parent' | 'wristband'>('parent');
  const [qrImageUrl, setQrImageUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);

  const activeIssued =
    issuedBatch.find((s) => s.bandId === activeIssuedId) || issuedBatch[0] || null;

  const activeUrl = activeIssued
    ? qrMode === 'parent'
      ? buildParentTrackingUrl(activeIssued.bandId)
      : buildWristbandUnitUrl(activeIssued.bandId)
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

  const handleAddDraftChild = () => {
    if (issuedBatch.length > 0) {
      setIssuedBatch([]);
      setActiveIssuedId('');
      setDrafts([createDraft(0)]);
      return;
    }
    setDrafts((prev) => [...prev, createDraft(prev.length)]);
    window.setTimeout(() => {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const handleUpdateDraft = (id: string, patch: Partial<ChildDraft>) => {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const handleRemoveDraft = (id: string) => {
    setDrafts((prev) => (prev.length > 1 ? prev.filter((d) => d.id !== id) : prev));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = drafts.map((d) => ({
      childName: d.childName.trim(),
      styleId: d.styleId,
    }));

    const hasInvalid = cleaned.some((c) => c.childName.length < 2);
    if (hasInvalid) {
      onShowToast('warning', 'أدخل اسم كل طفل (حرفين على الأقل)');
      return;
    }

    const createdList = onIssueBands(cleaned, globalSafeRadiusMeters);
    if (createdList.length > 0) {
      setIssuedBatch(createdList);
      setActiveIssuedId(createdList[0].bandId);
      setQrMode('parent');
      setDrafts([createDraft(0)]);
    }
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
    <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-36 px-4 flex justify-center">
      <div className="w-full max-w-lg space-y-4">
        {issuedBatch.length === 0 ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="text-center space-y-1">
              <h1 className="text-xl font-bold text-[#1D1D1F]">إصدار سوار</h1>
              {drafts.length > 1 && (
                <p className="text-xs font-semibold text-[#007AFF] tabular-nums">
                  {drafts.length} أطفال في هذه الدفعة
                </p>
              )}
            </div>

            {/* Draft Children Cards */}
            <div className="space-y-4">
              {drafts.map((draft, idx) => (
                <div
                  key={draft.id}
                  className="ios-glass rounded-[30px] p-5 sm:p-6 space-y-5"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#007AFF]/10 text-[#007AFF] text-xs font-bold tabular-nums">
                      طفل {idx + 1}
                    </span>

                    {drafts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveDraft(draft.id)}
                        title="إزالة الطفل"
                        aria-label="إزالة الطفل"
                        className="w-8 h-8 rounded-full bg-white/80 border border-[#E5E5EA] text-[#6E6E73] hover:text-[#FF3B30] hover:border-[#FF3B30]/30 flex items-center justify-center transition-colors"
                      >
                        <X className="w-4 h-4" strokeWidth={2} />
                      </button>
                    )}
                  </div>

                  {/* Child Name Input */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`issue-child-name-${draft.id}`}
                      className="block text-xs font-semibold text-[#6E6E73] px-1"
                    >
                      اسم الطفل
                    </label>
                    <input
                      id={`issue-child-name-${draft.id}`}
                      type="text"
                      value={draft.childName}
                      onChange={(e) =>
                        handleUpdateDraft(draft.id, { childName: e.target.value })
                      }
                      placeholder={idx === 0 ? 'مثال: آدم' : 'مثال: ليان'}
                      autoComplete="off"
                      className="w-full px-4 py-3.5 rounded-2xl bg-white border border-[#E5E5EA] text-sm font-medium text-[#1D1D1F] placeholder:text-[#AEAEB2] focus:outline-none focus:border-[#007AFF] transition-colors"
                    />
                  </div>

                  {/* Real Isolated-Background Wristband Product Selector */}
                  <div className="space-y-2.5">
                    <span className="block text-xs font-semibold text-[#6E6E73] px-1">
                      شكل السوار
                    </span>
                    <div className="grid grid-cols-2 gap-2.5">
                      {BAND_STYLES.map((style) => {
                        const selected = draft.styleId === style.id;
                        return (
                          <button
                            key={style.id}
                            type="button"
                            onClick={() =>
                              handleUpdateDraft(draft.id, { styleId: style.id })
                            }
                            className={`relative p-3 rounded-2xl border flex flex-col items-center gap-2 transition-all active:scale-[0.98] ${
                              selected
                                ? 'bg-white border-[#007AFF] ring-2 ring-[#007AFF]/15 shadow-[0_8px_22px_rgba(0,122,255,0.14)]'
                                : 'bg-white/85 border-[#E5E5EA] hover:bg-white'
                            }`}
                          >
                            {selected && (
                              <span className="absolute top-2.5 left-2.5 w-5 h-5 rounded-full bg-[#007AFF] text-white flex items-center justify-center shadow-sm">
                                <Check className="w-3 h-3" strokeWidth={2.8} />
                              </span>
                            )}
                            <div className="w-20 h-20 flex items-center justify-center">
                              <img
                                src={style.imageUrl}
                                alt={style.name}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-contain mix-blend-multiply select-none"
                              />
                            </div>
                            <span className="text-xs font-semibold text-[#1D1D1F] truncate max-w-full">
                              {style.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
              <div ref={listEndRef} />
            </div>

            {/* Unified Safe Distance Control for ALL Children */}
            <div className="ios-glass rounded-[30px] p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#007AFF]" strokeWidth={2} />
                  <span className="text-xs font-bold text-[#1D1D1F]">
                    مسافة الأمان لجميع الأطفال
                  </span>
                </div>
                <span className="text-xs font-bold text-[#007AFF] tabular-nums">
                  {globalSafeRadiusMeters} متر
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {[4, 6, 10, 15].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChangeGlobalSafeRadius(m)}
                    className={`py-2.5 rounded-xl text-xs font-semibold tabular-nums transition-all ${
                      globalSafeRadiusMeters === m
                        ? 'bg-[#007AFF] text-white shadow-sm'
                        : 'bg-white/80 text-[#1D1D1F] border border-[#E5E5EA] hover:bg-white'
                    }`}
                  >
                    {m} م
                  </button>
                ))}
              </div>

              <input
                type="range"
                min={3}
                max={25}
                step={1}
                value={globalSafeRadiusMeters}
                onChange={(e) => onChangeGlobalSafeRadius(Number(e.target.value))}
                className="w-full accent-[#007AFF]"
              />
            </div>

            <button
              type="submit"
              className="w-full py-4 px-5 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-sm font-bold shadow-[0_10px_26px_rgba(0,122,255,0.32)] flex items-center justify-center gap-2 transition-transform active:scale-[0.98]"
            >
              <Lock className="w-4 h-4" strokeWidth={2.2} />
              <span>
                {drafts.length > 1
                  ? `قفل وتفعيل ${drafts.length} أساور`
                  : 'قفل وتفعيل السوار'}
              </span>
            </button>
          </form>
        ) : (
          activeIssued && (
            <div className="ios-glass rounded-[32px] p-6 sm:p-7 space-y-5 text-center">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#34C759]">
                  <Check className="w-4 h-4" strokeWidth={2.2} />
                  <span>
                    {issuedBatch.length > 1
                      ? `تم تفعيل ${issuedBatch.length} أساور بنجاح`
                      : 'السوار مقفول ونشط'}
                  </span>
                </div>
                <h2 className="text-xl font-bold text-[#1D1D1F]">{activeIssued.childName}</h2>
              </div>

              {/* Multi-Child Batch Switcher */}
              {issuedBatch.length > 1 && (
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  {issuedBatch.map((sess) => {
                    const selected = sess.bandId === activeIssued.bandId;
                    const style = BAND_STYLE_MAP[sess.styleId] || BAND_STYLE_MAP.midnight;
                    return (
                      <button
                        key={sess.bandId}
                        type="button"
                        onClick={() => setActiveIssuedId(sess.bandId)}
                        className={`pr-1.5 pl-3.5 py-1.5 rounded-full text-xs font-semibold flex items-center gap-2 transition-all ${
                          selected
                            ? 'bg-[#1D1D1F] text-white shadow-sm'
                            : 'bg-white text-[#1D1D1F] border border-[#E5E5EA]'
                        }`}
                      >
                        <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center overflow-hidden">
                          <img
                            src={style.imageUrl}
                            alt={style.name}
                            referrerPolicy="no-referrer"
                            className="w-5 h-5 object-contain mix-blend-multiply"
                          />
                        </span>
                        <span>{sess.childName}</span>
                      </button>
                    );
                  })}
                </div>
              )}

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
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-[#F5F5F7] flex items-center justify-center p-1">
                    <img
                      src={(BAND_STYLE_MAP[activeIssued.styleId] || BAND_STYLE_MAP.midnight).imageUrl}
                      alt={activeIssued.childName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain mix-blend-multiply"
                    />
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-[#1D1D1F]">{activeIssued.childName}</p>
                    <p className="text-[11px] text-[#6E6E73]">
                      {(BAND_STYLE_MAP[activeIssued.styleId] || BAND_STYLE_MAP.midnight).name} • النطاق{' '}
                      <span className="tabular-nums">{activeIssued.safeRadiusMeters} م</span>
                    </p>
                  </div>
                </div>

                {qrImageUrl ? (
                  <img
                    src={qrImageUrl}
                    alt={activeIssued.childName}
                    className="w-52 h-52 rounded-xl"
                  />
                ) : (
                  <div className="w-52 h-52 rounded-xl bg-[#F5F5F7] animate-pulse" />
                )}

                <div className="flex items-center justify-center gap-4 text-xs text-[#6E6E73] pt-1">
                  <span>
                    رقم السوار:{' '}
                    <strong className="text-[#1D1D1F] tabular-nums">{activeIssued.bandId}</strong>
                  </span>
                  <span aria-hidden="true">•</span>
                  <span>
                    رمز التسليم:{' '}
                    <strong className="text-[#007AFF] tabular-nums">{activeIssued.returnPin}</strong>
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
                  onClick={() => onGoToTracking(activeIssued.bandId)}
                  className="py-3 px-4 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-[0_6px_18px_rgba(0,122,255,0.28)] transition-transform active:scale-95"
                >
                  <Navigation className="w-4 h-4" strokeWidth={2} />
                  <span>عرض على الخريطة</span>
                </button>
              </div>

              <button
                type="button"
                onClick={onGoToPrint}
                className="w-full py-3 px-4 rounded-full bg-[#1D1D1F] hover:bg-[#2C2C2E] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-transform active:scale-95"
              >
                <Printer className="w-4 h-4" strokeWidth={1.9} />
                <span>
                  {issuedBatch.length > 1
                    ? `طباعة أكواد جميع الأطفال (${issuedBatch.length})`
                    : 'طباعة QR'}
                </span>
              </button>
            </div>
          )
        )}
      </div>

      {/* Always-Fixed Floating "+" Icon Button to Add Another Child */}
      <button
        type="button"
        onClick={handleAddDraftChild}
        title="إضافة طفل آخر"
        aria-label="إضافة طفل آخر"
        className="no-print fixed bottom-24 right-5 z-[1160] w-14 h-14 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white shadow-[0_12px_30px_rgba(0,122,255,0.42)] flex items-center justify-center transition-transform hover:scale-105 active:scale-95"
      >
        <Plus className="w-7 h-7" strokeWidth={2.4} />
      </button>
    </div>
  );
};
