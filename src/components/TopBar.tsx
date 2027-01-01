import { Link2, RefreshCw } from 'lucide-react';
import { AppTab, FyersStatusResponse } from '../types/strategy';

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onScanNow: () => void;
  scanning: boolean;
  unreadAlerts: number;
  fyersStatus: FyersStatusResponse | null;
  fyersConnecting: boolean;
  onConnectFyers: () => void;
}

const NAV_ITEMS: { id: AppTab; label: string }[] = [
  { id: 'live', label: 'Live Scanner' },
  { id: 'nifty', label: 'NIFTY 50 Algo' },
  { id: 'hourly', label: '1H Futures' },
  { id: 'bearish', label: 'Bearish Fut' },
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
  fyersStatus,
  fyersConnecting,
  onConnectFyers,
}: TopBarProps) {
  const isCodeGroup = activeTab === 'code' || activeTab === 'cli' || activeTab === 'rules';
  const fyersConnected = Boolean(fyersStatus?.configured);

  return (
    <header className="sticky top-0 z-30 h-[54px] md:h-16 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
      <div className="max-w-[1440px] mx-auto h-full px-3 sm:px-4 md:px-6 flex items-center justify-between gap-2 sm:gap-4 md:gap-6">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('live')}
          className="text-sm sm:text-base md:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          NSE Live Scanner
        </button>

        {/* Zone 2: Clean single-line desktop nav links */}
        <nav
          aria-label="Primary workspace navigation"
          className="hidden md:flex items-center md:gap-3 lg:gap-5"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.id === 'code' ? isCodeGroup : activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-2 text-xs lg:text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded ${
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

        {/* Zone 3: Fyers quick connect + Scan Now */}
        <div className="flex items-center gap-2 shrink-0">
          {fyersConnected ? (
            <button
              type="button"
              onClick={() => onSelectTab('fyers')}
              title={
                fyersStatus?.fyersId
                  ? `Fyers connected (${fyersStatus.fyersId}) · Manage connection`
                  : 'Fyers connected · Manage connection'
              }
              className="min-h-[38px] md:min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 text-xs font-medium text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
              <span>Fyers</span>
              <span className="hidden lg:inline">Live</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={fyersConnecting}
              onClick={onConnectFyers}
              className="min-h-[38px] md:min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 text-xs font-semibold text-blue-700 dark:text-sky-300 bg-blue-50 hover:bg-blue-100 dark:bg-sky-950/50 dark:hover:bg-sky-950/80 border border-blue-200 dark:border-sky-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{fyersConnecting ? 'Connecting…' : 'Fyers'}</span>
              {!fyersConnecting && <span className="hidden sm:inline">Connect</span>}
            </button>
          )}

          <button
            type="button"
            disabled={scanning}
            onClick={onScanNow}
            className="min-h-[38px] md:min-h-[40px] inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 md:px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span className="hidden sm:inline">{scanning ? 'Scanning' : 'Scan Now'}</span>
            <span className="sm:hidden">{scanning ? 'Scan…' : 'Scan'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
