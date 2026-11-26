import React, { useEffect, useMemo, useState } from 'react';
import { Download, Plus, Printer, QrCode } from 'lucide-react';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { BandSession, BandStyleId } from '../types/safestep';
import {
  buildParentTrackingUrl,
  downloadStickerPng,
  generateQrDataUrl,
} from '../utils/qrExport';

interface QrPrintViewProps {
  sessions: BandSession[];
  onGoToIssue: () => void;
  onShowToast: (type: 'info' | 'success' | 'warning' | 'error', title: string) => void;
}

interface PrintableCard {
  bandId: string;
  childName: string;
  styleId: BandStyleId;
  returnPin: string;
  safeRadiusMeters: number;
  qrUrl: string;
}

export const QrPrintView: React.FC<QrPrintViewProps> = ({
  sessions,
  onGoToIssue,
  onShowToast,
}) => {
  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions]
  );

  const [layoutMode, setLayoutMode] = useState<'all' | 'single'>(() =>
    activeSessions.length > 1 ? 'all' : 'single'
  );
  const [selectedBandId, setSelectedBandId] = useState<string>(
    activeSessions[0]?.bandId || ''
  );
  const [cards, setCards] = useState<PrintableCard[]>([]);

  // Auto-sync layout and selected child whenever added children change
  useEffect(() => {
    if (activeSessions.length === 0) {
      setSelectedBandId('');
      return;
    }
    if (!activeSessions.some((s) => s.bandId === selectedBandId)) {
      setSelectedBandId(activeSessions[0].bandId);
    }
    if (activeSessions.length > 1) {
      setLayoutMode('all');
    }
  }, [activeSessions, selectedBandId]);

  const specs = useMemo(() => {
    if (activeSessions.length === 0) return [];

    if (layoutMode === 'single') {
      const target =
        activeSessions.find((s) => s.bandId === selectedBandId) || activeSessions[0];
      return [
        {
          bandId: target.bandId,
          childName: target.childName,
          styleId: target.styleId,
          returnPin: target.returnPin,
          safeRadiusMeters: target.safeRadiusMeters,
        },
      ];
    }

    return activeSessions.map((s) => ({
      bandId: s.bandId,
      childName: s.childName,
      styleId: s.styleId,
      returnPin: s.returnPin,
      safeRadiusMeters: s.safeRadiusMeters,
    }));
  }, [layoutMode, selectedBandId, activeSessions]);

  useEffect(() => {
    if (specs.length === 0) {
      setCards([]);
      return;
    }
    let cancelled = false;
    Promise.all(
      specs.map(async (item) => {
        const url = buildParentTrackingUrl(item.bandId);
        const qrUrl = await generateQrDataUrl(url, {
          width: 480,
          darkColor: '#1D1D1F',
          lightColor: '#FFFFFF',
        });
        return { ...item, qrUrl };
      })
    )
      .then((res) => {
        if (!cancelled) setCards(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [specs]);

  const handleDownload = async (card: PrintableCard) => {
    await downloadStickerPng({
      bandId: card.bandId,
      childName: card.childName,
      styleId: card.styleId,
      cardType: layoutMode === 'single' ? 'card' : 'sticker',
    });
    onShowToast('success', `تم حفظ كود ${card.childName} بجودة الطباعة`);
  };

  if (activeSessions.length === 0) {
    return (
      <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-32 px-4 flex items-center justify-center">
        <div className="ios-glass rounded-[32px] p-8 max-w-sm w-full text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-[#007AFF]/10 text-[#007AFF] flex items-center justify-center mx-auto">
            <QrCode className="w-7 h-7" strokeWidth={1.85} />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold text-[#1D1D1F]">لا يوجد أطفال للطباعة</h2>
            <p className="text-xs text-[#6E6E73]">
              أضف طفلاً أو أكثر وستظهر أكوادهم هنا تلقائياً
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToIssue}
            className="w-full py-3.5 px-5 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-[0_8px_22px_rgba(0,122,255,0.28)] transition-transform active:scale-95"
          >
            <Plus className="w-4 h-4" strokeWidth={2.2} />
            <span>إصدار سوار</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-32 px-4">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Clean Floating Synced Print Bar */}
        <div className="no-print ios-glass rounded-[28px] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 rounded-full bg-[#E5E5EA]/70">
            <button
              type="button"
              onClick={() => setLayoutMode('all')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all tabular-nums ${
                layoutMode === 'all' ? 'bg-white text-[#1D1D1F] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              كل الأطفال ({activeSessions.length})
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('single')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
                layoutMode === 'single' ? 'bg-white text-[#1D1D1F] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              بطاقة فردية
            </button>
          </div>

          {layoutMode === 'single' && (
            <select
              value={selectedBandId || activeSessions[0].bandId}
              onChange={(e) => setSelectedBandId(e.target.value)}
              className="px-3.5 py-2 rounded-full bg-white border border-[#E5E5EA] text-xs font-semibold text-[#1D1D1F] focus:outline-none focus:border-[#007AFF]"
            >
              {activeSessions.map((s) => (
                <option key={s.bandId} value={s.bandId}>
                  {s.childName} ({s.bandId})
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-2">
            {layoutMode === 'single' && cards[0] && (
              <button
                type="button"
                onClick={() => handleDownload(cards[0])}
                className="px-4 py-2 rounded-full bg-white border border-[#E5E5EA] text-[#1D1D1F] text-xs font-semibold flex items-center gap-1.5 hover:bg-[#F5F5F7] transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[#007AFF]" strokeWidth={2} />
                <span>PNG</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-semibold flex items-center gap-1.5 shadow-[0_6px_16px_rgba(0,122,255,0.28)] transition-transform active:scale-95"
            >
              <Printer className="w-3.5 h-3.5" strokeWidth={2} />
              <span>طباعة</span>
            </button>
          </div>
        </div>

        {/* Printable Clean White Sheet Synced with Added Children */}
        <div className="print-only-sheet bg-white rounded-[32px] border border-[#E5E5EA] p-6 sm:p-8 shadow-[0_8px_30px_rgba(0,0,0,0.05)]">
          {layoutMode === 'single' ? (
            <div className="flex justify-center">
              {cards[0] && (
                <div className="print-card-item w-full max-w-sm border border-[#E5E5EA] rounded-3xl p-6 text-center space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#007AFF]">SafeStep</span>
                    <img
                      src={(BAND_STYLE_MAP[cards[0].styleId] || BAND_STYLE_MAP.midnight).imageUrl}
                      alt={cards[0].childName}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 object-contain mix-blend-multiply"
                    />
                  </div>
                  <img
                    src={cards[0].qrUrl}
                    alt={cards[0].bandId}
                    className="w-56 h-56 mx-auto"
                  />
                  <div className="space-y-1">
                    <p className="text-lg font-bold text-[#1D1D1F]">{cards[0].childName}</p>
                    <p className="text-xs text-[#6E6E73]">
                      {(BAND_STYLE_MAP[cards[0].styleId] || BAND_STYLE_MAP.midnight).name} •{' '}
                      <span className="tabular-nums">{cards[0].bandId}</span>
                    </p>
                    <p className="text-[11px] font-semibold text-[#007AFF] tabular-nums">
                      رمز التسليم: {cards[0].returnPin} • النطاق: {cards[0].safeRadiusMeters} م
                    </p>
                  </div>
                  <p className="text-xs text-[#6E6E73] pt-2 border-t border-[#F5F5F7]">
                    امسح الكود لبدء التتبع المباشر
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div
              className={`grid gap-5 ${
                cards.length === 1
                  ? 'grid-cols-1 max-w-xs mx-auto'
                  : cards.length === 2
                  ? 'grid-cols-1 sm:grid-cols-2'
                  : 'grid-cols-2 sm:grid-cols-3'
              }`}
            >
              {cards.map((card) => {
                const style = BAND_STYLE_MAP[card.styleId] || BAND_STYLE_MAP.midnight;
                return (
                  <div
                    key={card.bandId}
                    className="print-card-item relative border border-dashed border-[#C7C7CC] rounded-2xl p-4 text-center space-y-2.5 bg-white flex flex-col items-center"
                  >
                    <div className="w-full flex items-center justify-between px-1">
                      <span className="text-[10px] font-bold text-[#007AFF]">SafeStep</span>
                      <img
                        src={style.imageUrl}
                        alt={style.name}
                        referrerPolicy="no-referrer"
                        className="w-8 h-8 object-contain mix-blend-multiply"
                      />
                    </div>
                    <img src={card.qrUrl} alt={card.bandId} className="w-36 h-36 mx-auto" />
                    <div className="space-y-0.5 w-full">
                      <p className="text-sm font-bold text-[#1D1D1F] truncate">{card.childName}</p>
                      <p className="text-[11px] text-[#6E6E73] tabular-nums">
                        {card.bandId} • رمز {card.returnPin}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDownload(card)}
                      className="no-print mt-1 px-3 py-1 rounded-full bg-[#F5F5F7] hover:bg-[#E5E5EA] text-[#1D1D1F] text-[10px] font-semibold inline-flex items-center gap-1 transition-colors"
                    >
                      <Download className="w-3 h-3 text-[#007AFF]" strokeWidth={2} />
                      <span>حفظ PNG</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
