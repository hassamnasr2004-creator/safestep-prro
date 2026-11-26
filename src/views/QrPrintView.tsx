import React, { useEffect, useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { BAND_STYLE_MAP, createNumericBandId } from '../data/safestepData';
import { BandSession, BandStyleId } from '../types/safestep';
import {
  buildParentTrackingUrl,
  downloadStickerPng,
  generateQrDataUrl,
} from '../utils/qrExport';

interface QrPrintViewProps {
  sessions: BandSession[];
  onShowToast: (type: 'info' | 'success' | 'warning' | 'error', title: string) => void;
}

interface PrintableCard {
  bandId: string;
  childName: string;
  styleId: BandStyleId;
  qrUrl: string;
}

export const QrPrintView: React.FC<QrPrintViewProps> = ({ sessions, onShowToast }) => {
  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions]
  );

  const [layoutMode, setLayoutMode] = useState<'single' | 'a4'>('single');
  const [selectedBandId, setSelectedBandId] = useState<string>(activeSessions[0]?.bandId || '');
  const [batchCount, setBatchCount] = useState<6 | 12>(6);
  const [cards, setCards] = useState<PrintableCard[]>([]);

  const specs = useMemo(() => {
    if (layoutMode === 'single') {
      const target =
        activeSessions.find((s) => s.bandId === selectedBandId) || activeSessions[0] || null;
      if (target) {
        return [
          {
            bandId: target.bandId,
            childName: target.childName,
            styleId: target.styleId,
          },
        ];
      }
      return [
        {
          bandId: createNumericBandId(),
          childName: 'سوار جديد',
          styleId: 'midnight' as BandStyleId,
        },
      ];
    }

    if (activeSessions.length > 0 && activeSessions.length >= batchCount) {
      return activeSessions.slice(0, batchCount).map((s) => ({
        bandId: s.bandId,
        childName: s.childName,
        styleId: s.styleId,
      }));
    }

    const baseList = activeSessions.map((s) => ({
      bandId: s.bandId,
      childName: s.childName,
      styleId: s.styleId,
    }));

    const styles: BandStyleId[] = ['midnight', 'crimson', 'slate', 'pearl'];
    while (baseList.length < batchCount) {
      const idx = baseList.length;
      baseList.push({
        bandId: String(400100 + idx),
        childName: `سوار ${idx + 1}`,
        styleId: styles[idx % styles.length],
      });
    }
    return baseList;
  }, [layoutMode, selectedBandId, activeSessions, batchCount]);

  useEffect(() => {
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
    onShowToast('success', 'تم حفظ الصورة بجودة الطباعة');
  };

  return (
    <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-32 px-4">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Clean Floating Print Bar */}
        <div className="no-print ios-glass rounded-[28px] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-1 rounded-full bg-[#E5E5EA]/70">
            <button
              type="button"
              onClick={() => setLayoutMode('single')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
                layoutMode === 'single' ? 'bg-white text-[#1D1D1F] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              بطاقة فردية
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('a4')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
                layoutMode === 'a4' ? 'bg-white text-[#1D1D1F] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              صفحة A4
            </button>
          </div>

          {layoutMode === 'single' && activeSessions.length > 0 && (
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

          {layoutMode === 'a4' && (
            <div className="inline-flex items-center gap-1.5">
              {([6, 12] as (6 | 12)[]).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setBatchCount(n)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold tabular-nums transition-all ${
                    batchCount === n
                      ? 'bg-[#1D1D1F] text-white'
                      : 'bg-white text-[#6E6E73] border border-[#E5E5EA]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            {cards[0] && (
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

        {/* Printable Clean White Sheet */}
        <div className="print-only-sheet bg-white rounded-[32px] border border-[#E5E5EA] p-6 sm:p-8 shadow-[0_8px_30px_rgba(0,0,0,0.05)]">
          {layoutMode === 'single' ? (
            <div className="flex justify-center">
              {cards[0] && (
                <div className="print-card-item w-full max-w-sm border border-[#E5E5EA] rounded-3xl p-6 text-center space-y-4">
                  <p className="text-xs font-semibold text-[#007AFF]">SafeStep</p>
                  <img
                    src={cards[0].qrUrl}
                    alt={cards[0].bandId}
                    className="w-56 h-56 mx-auto"
                  />
                  <div className="space-y-1">
                    <p className="text-lg font-bold text-[#1D1D1F]">{cards[0].childName}</p>
                    <p className="text-xs text-[#6E6E73]">
                      {BAND_STYLE_MAP[cards[0].styleId].name} •{' '}
                      <span className="tabular-nums">{cards[0].bandId}</span>
                    </p>
                  </div>
                  <p className="text-xs text-[#6E6E73] pt-2 border-t border-[#F5F5F7]">
                    امسح الكود لبدء التتبع المباشر
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-5">
              {cards.map((card) => (
                <div
                  key={card.bandId}
                  className="print-card-item relative border border-dashed border-[#C7C7CC] rounded-2xl p-4 text-center space-y-2 bg-white"
                >
                  <img src={card.qrUrl} alt={card.bandId} className="w-32 h-32 mx-auto" />
                  <p className="text-sm font-bold text-[#1D1D1F] truncate">{card.childName}</p>
                  <p className="text-[11px] text-[#6E6E73] tabular-nums">{card.bandId}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
