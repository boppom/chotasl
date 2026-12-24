import { RefreshCw } from 'lucide-react';
import { AppTab } from '../types/strategy';

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onScanNow: () => void;
  scanning: boolean;
  unreadAlerts: number;
}

const NAV_ITEMS: { id: AppTab; label: string }[] = [
  { id: 'live', label: 'Live Scanner' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'backtest', label: 'Backtest' },
  { id: 'fyers', label: 'Orders' },
  { id: 'replay', label: 'Replay' },
  { id: 'code', label: 'Code' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  onScanNow,
  scanning,
  unreadAlerts,
}: TopBarProps) {
  const isCodeGroup = activeTab === 'code' || activeTab === 'cli' || activeTab === 'rules';

  return (
    <header className="sticky top-0 z-30 h-[54px] md:h-16 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
      <div className="max-w-[1440px] mx-auto h-full px-4 md:px-6 flex items-center justify-between gap-4 md:gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('live')}
          className="text-base md:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          NSE Live Scanner
        </button>

        {/* Zone 2: 5 clean single-line desktop nav links */}
        <nav
          aria-label="Primary workspace navigation"
          className="hidden md:flex items-center gap-7"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.id === 'code' ? isCodeGroup : activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded ${
                  active
                    ? 'text-slate-900 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span>{item.label}</span>
                {item.id === 'alerts' && unreadAlerts > 0 && (
                  <span className="ml-1.5 font-mono text-[11px] tabular-nums font-semibold text-blue-700 dark:text-sky-400">
                    ({unreadAlerts})
                  </span>
                )}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 right-0 -bottom-[17px] h-0.5 bg-blue-700 dark:bg-blue-400"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action button */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            disabled={scanning}
            onClick={onScanNow}
            className="min-h-[38px] md:min-h-[40px] inline-flex items-center gap-2 px-3.5 md:px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{scanning ? 'Scanning' : 'Scan Now'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
