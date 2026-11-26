import React, { useMemo, useState } from 'react';
import { CheckCircle2, Delete, ShieldAlert, Unlock } from 'lucide-react';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { BandSession } from '../types/safestep';

interface ReturnBandViewProps {
  sessions: BandSession[];
  onVerifyReturn: (bandId: string, pin: string) => { ok: boolean; reason?: string };
}

export const ReturnBandView: React.FC<ReturnBandViewProps> = ({
  sessions,
  onVerifyReturn,
}) => {
  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions]
  );

  const [selectedBandId, setSelectedBandId] = useState<string>(activeSessions[0]?.bandId || '');
  const [pin, setPin] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [completedName, setCompletedName] = useState<string | null>(null);

  const selectedSession =
    activeSessions.find((s) => s.bandId === selectedBandId) || activeSessions[0] || null;

  const handleDigit = (digit: string) => {
    if (pin.length >= 4) return;
    const next = pin + digit;
    setPin(next);
    setErrorMsg('');
    if (next.length === 4 && selectedSession) {
      const res = onVerifyReturn(selectedSession.bandId, next);
      if (res.ok) {
        setCompletedName(selectedSession.childName);
        setPin('');
        setErrorMsg('');
      } else {
        setErrorMsg(res.reason || 'رمز التسليم غير صحيح');
        setPin('');
      }
    }
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setErrorMsg('');
  };

  return (
    <div className="min-h-[100dvh] bg-[#F5F5F7] pt-20 pb-32 px-4 flex items-center justify-center">
      <div className="w-full max-w-md ios-glass rounded-[32px] p-6 sm:p-7 space-y-6">
        <div className="text-center">
          <h1 className="text-xl font-bold text-[#1D1D1F]">تسليم السوار</h1>
        </div>

        {completedName && (
          <div className="rounded-2xl bg-[#34C759]/12 border border-[#34C759]/30 p-4 flex items-center justify-center gap-2 text-sm font-semibold text-[#1D1D1F]">
            <CheckCircle2 className="w-5 h-5 text-[#34C759]" strokeWidth={2} />
            <span>تم فتح القفل وإنهاء جلسة {completedName}</span>
          </div>
        )}

        {activeSessions.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6E6E73]">
            لا توجد أساور نشطة حالياً
          </div>
        ) : (
          <>
            {/* Select Active Band */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {activeSessions.map((sess) => {
                const isSelected = selectedSession?.bandId === sess.bandId;
                const style = BAND_STYLE_MAP[sess.styleId] || BAND_STYLE_MAP.midnight;
                return (
                  <button
                    key={sess.bandId}
                    type="button"
                    onClick={() => {
                      setSelectedBandId(sess.bandId);
                      setPin('');
                      setErrorMsg('');
                      setCompletedName(null);
                    }}
                    className={`pr-1.5 pl-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 flex items-center gap-2 transition-all ${
                      isSelected
                        ? 'bg-[#1D1D1F] text-white shadow-sm'
                        : 'bg-white text-[#1D1D1F] border border-[#E5E5EA]'
                    }`}
                  >
                    <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center overflow-hidden shrink-0">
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

            {selectedSession && (
              <div className="space-y-5">
                <div className="text-center space-y-3">
                  <p className="text-xs font-semibold text-[#6E6E73]">أدخل رمز التسليم المكون من 4 أرقام</p>

                  {/* 4 iOS PIN Dots */}
                  <div className="flex items-center justify-center gap-4" dir="ltr">
                    {[0, 1, 2, 3].map((idx) => {
                      const filled = idx < pin.length;
                      return (
                        <span
                          key={idx}
                          className={`w-4 h-4 rounded-full transition-all duration-150 ${
                            filled
                              ? 'bg-[#007AFF] scale-110'
                              : 'bg-transparent border-2 border-[#C7C7CC]'
                          }`}
                        />
                      );
                    })}
                  </div>

                  {errorMsg && (
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FF3B30]">
                      <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={2} />
                      <span>{errorMsg}</span>
                    </div>
                  )}
                </div>

                {/* Clean Apple-style Numeric Keypad */}
                <div className="grid grid-cols-3 gap-3 max-w-[264px] mx-auto" dir="ltr">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => handleDigit(n)}
                      className="h-14 rounded-2xl bg-white hover:bg-[#F5F5F7] active:scale-95 border border-[#E5E5EA] text-lg font-semibold text-[#1D1D1F] tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.03)] transition-all"
                    >
                      {n}
                    </button>
                  ))}

                  <div />

                  <button
                    type="button"
                    onClick={() => handleDigit('0')}
                    className="h-14 rounded-2xl bg-white hover:bg-[#F5F5F7] active:scale-95 border border-[#E5E5EA] text-lg font-semibold text-[#1D1D1F] tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.03)] transition-all"
                  >
                    0
                  </button>

                  <button
                    type="button"
                    onClick={handleBackspace}
                    aria-label="مسح"
                    className="h-14 rounded-2xl bg-white/70 hover:bg-white active:scale-95 border border-[#E5E5EA] text-[#6E6E73] flex items-center justify-center transition-all"
                  >
                    <Delete className="w-5 h-5" strokeWidth={1.85} />
                  </button>
                </div>

                <div className="pt-2 flex items-center justify-center text-xs text-[#6E6E73] gap-1.5">
                  <Unlock className="w-3.5 h-3.5 text-[#34C759]" strokeWidth={1.85} />
                  <span>رقم السوار: {selectedSession.bandId}</span>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
