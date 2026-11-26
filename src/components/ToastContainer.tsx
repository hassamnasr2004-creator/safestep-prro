import React from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import { ToastMessage } from '../types/safestep';

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="no-print fixed top-16 left-1/2 -translate-x-1/2 z-[1500] flex flex-col gap-2 w-[320px] max-w-[calc(100vw-2rem)]"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const icon = {
          success: <CheckCircle2 className="w-4 h-4 text-[#34C759] shrink-0" strokeWidth={2} />,
          warning: <AlertTriangle className="w-4 h-4 text-[#FF9500] shrink-0" strokeWidth={2} />,
          error: <ShieldAlert className="w-4 h-4 text-[#FF3B30] shrink-0" strokeWidth={2} />,
          info: <Info className="w-4 h-4 text-[#007AFF] shrink-0" strokeWidth={2} />,
        }[toast.type];

        return (
          <div
            key={toast.id}
            className="ios-glass rounded-2xl px-4 py-3 flex items-center gap-3"
          >
            {icon}
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-[#1D1D1F] leading-snug">{toast.title}</p>
              {toast.description && (
                <p className="text-[11px] text-[#6E6E73] mt-0.5 truncate">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              className="text-[#86868B] hover:text-[#1D1D1F] p-1 rounded-full transition-colors shrink-0"
              aria-label="إغلاق"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
