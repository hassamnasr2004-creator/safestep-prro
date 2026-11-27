import React from 'react';
import { KeyRound, Navigation, PlusCircle, QrCode } from 'lucide-react';
import { DockTab } from '../types/safestep';

interface FloatingDockProps {
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  activeCount: number;
}

const DOCK_ITEMS: {
  id: DockTab;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}[] = [
  { id: 'track', label: 'التتبع الحي', icon: Navigation },
  { id: 'issue', label: 'إصدار سوار', icon: PlusCircle },
  { id: 'print', label: 'طباعة QR', icon: QrCode },
  { id: 'return', label: 'تسليم السوار', icon: KeyRound },
];

export const FloatingDock: React.FC<FloatingDockProps> = ({
  activeTab,
  onSelectTab,
  activeCount,
}) => {
  return (
    <nav
      aria-label="التنقل الرئيسي"
      className="no-print fixed bottom-3 sm:bottom-5 left-1/2 -translate-x-1/2 z-[1200] ios-glass rounded-[26px] sm:rounded-[28px] px-2 sm:px-2.5 py-1.5 sm:py-2 flex items-center gap-1 sm:gap-2.5 max-w-[calc(100vw-1rem)]"
    >
      {DOCK_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectTab(item.id)}
            aria-current={isActive ? 'page' : undefined}
            className="group flex flex-col items-center justify-center gap-0.5 sm:gap-1 px-2 sm:px-3.5 py-1 rounded-2xl transition-transform duration-200 hover:-translate-y-0.5 active:scale-95 shrink-0"
          >
            <span
              className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-2xl flex items-center justify-center transition-all duration-200 ${
                isActive
                  ? 'bg-[#007AFF] text-white shadow-[0_6px_18px_rgba(0,122,255,0.34)]'
                  : 'bg-[#F5F5F7]/90 text-[#1D1D1F] group-hover:bg-white'
              }`}
            >
              <Icon className="w-[18px] h-[18px] sm:w-5 sm:h-5" strokeWidth={1.85} />
              {item.id === 'track' && activeCount > 0 && (
                <span
                  className={`absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums inline-flex items-center justify-center ${
                    isActive
                      ? 'bg-white text-[#007AFF]'
                      : 'bg-[#34C759] text-white'
                  }`}
                >
                  {activeCount}
                </span>
              )}
            </span>
            <span
              className={`text-[10px] sm:text-[11px] font-semibold whitespace-nowrap transition-colors ${
                isActive ? 'text-[#007AFF]' : 'text-[#6E6E73] group-hover:text-[#1D1D1F]'
              }`}
            >
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
};
