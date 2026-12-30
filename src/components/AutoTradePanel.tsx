import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  Settings2,
  Trash2,
} from 'lucide-react';
import { AutoTradeConfig, AutoTradeLogEntry, FyersStatusResponse } from '../types/strategy';

interface AutoTradePanelProps {
  config: AutoTradeConfig;
  onUpdateConfig: (patch: Partial<AutoTradeConfig>) => void;
  isPlaying: boolean;
  executing: boolean;
  liveConfirmed: boolean;
  onLiveConfirmedChange: (checked: boolean) => void;
  statusError: string | null;
  tradesToday: number;
  logs: AutoTradeLogEntry[];
  onClearLogs: () => void;
  onTogglePlay: () => void;
  fyersStatus: FyersStatusResponse | null;
  isMarketOpen: boolean;
}

export function AutoTradePanel({
  config,
  onUpdateConfig,
  isPlaying,
  executing,
  liveConfirmed,
  onLiveConfirmedChange,
  statusError,
  tradesToday,
  logs,
  onClearLogs,
  onTogglePlay,
  fyersStatus,
  isMarketOpen,
}: AutoTradePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [lotsDraft, setLotsDraft] = useState<string>(String(config.lots));
  const [maxTradesDraft, setMaxTradesDraft] = useState<string>(String(config.maxTradesPerDay));
  const fyersConnected = Boolean(fyersStatus?.configured);
  const isLiveMode = config.mode === 'live';

  const commitLots = (n: number) => {
    const clamped = Math.max(1, Math.min(50, Math.round(n)));
    setLotsDraft(String(clamped));
    onUpdateConfig({ lots: clamped });
  };

  const commitMaxTrades = (n: number) => {
    const clamped = Math.max(1, Math.min(20, Math.round(n)));
    setMaxTradesDraft(String(clamped));
    onUpdateConfig({ maxTradesPerDay: clamped });
  };

  const handlePlayClick = () => {
    // Open settings panel automatically if Live mode needs confirmation before arming
    if (!isPlaying && isLiveMode && (!fyersConnected || !liveConfirmed)) {
      setExpanded(true);
    }
    onTogglePlay();
  };

  return (
    <section
      aria-label="F&O Auto-Trade Controls"
      className={`rounded-2xl border transition-colors ${
        isPlaying
          ? isLiveMode
            ? 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800'
            : 'bg-emerald-50/75 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800'
          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
      }`}
    >
      {/* Compact Primary Play / Pause Strip */}
      <div className="p-3.5 sm:px-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handlePlayClick}
            className={`min-h-[42px] inline-flex items-center gap-2 px-4 rounded-xl text-xs font-bold whitespace-nowrap transition-colors shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              isPlaying
                ? isLiveMode
                  ? 'bg-amber-600 hover:bg-amber-500 text-white'
                  : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                : 'bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white'
            }`}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {isPlaying
                ? isLiveMode
                  ? 'Pause LIVE Auto'
                  : 'Pause Paper Auto'
                : 'Play F&O Auto'}
            </span>
          </button>

          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-slate-900 dark:text-white">
              <span>
                {executing
                  ? 'Executing F&O order…'
                  : isPlaying
                  ? isLiveMode
                    ? 'Active · Live Fyers Options'
                    : 'Active · Paper Options'
                  : 'Paused'}
              </span>
              <span className="font-mono text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {config.triggerOn === 'ALERT_CANDLE' ? 'Alert Candle' : 'Triggered'} · {config.lots}L ·{' '}
                {config.orderType === 'STOP_LIMIT'
                  ? 'SL-Limit'
                  : config.orderType === 'LIMIT'
                  ? `LIMIT +${config.slippagePct}%`
                  : 'MKT'}{' '}
                · {tradesToday}/{config.maxTradesPerDay} slots
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {config.triggerOn === 'ALERT_CANDLE'
                ? 'Stages SL-Limit orders on alert candles & auto-releases failed/trailed ones'
                : 'F&O options only (BUY CE/PE) · Cash intraday stocks excluded'}
              {isLiveMode && !isMarketOpen ? ' · Waiting for market open (09:15–15:30 IST)' : ''}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
        >
          <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Setup{logs.length > 0 ? ` (${logs.length})` : ''}</span>
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Inline Validation / Safety Alert */}
      {statusError && (
        <div className="mx-3.5 sm:mx-4 mb-3 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{statusError}</span>
        </div>
      )}

      {/* Expandable Settings & Activity Log */}
      {expanded && (
        <div className="px-3.5 sm:px-4 pb-4 pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-7 gap-2.5 text-xs">
            {/* Mode */}
            <div className="col-span-2 sm:col-span-1 space-y-1">
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Execution Mode
              </span>
              <div className="grid grid-cols-2 gap-1 p-0.5 min-h-[38px] rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                {(['paper', 'live'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onUpdateConfig({ mode: m })}
                    className={`rounded-md text-[11px] font-semibold transition-colors ${
                      config.mode === m
                        ? m === 'live'
                          ? 'bg-amber-600 text-white'
                          : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {m === 'live' ? 'Live' : 'Paper'}
                  </button>
                ))}
              </div>
            </div>

            {/* Lots */}
            <div className="space-y-1">
              <label
                htmlFor="auto-lots"
                className="block text-[10px] font-medium text-slate-500 dark:text-slate-400"
              >
                Lots / Trade
              </label>
              <div className="flex items-stretch">
                <button
                  type="button"
                  aria-label="Decrease auto lots"
                  onClick={() => commitLots(config.lots - 1)}
                  className="min-w-[30px] min-h-[38px] inline-flex items-center justify-center rounded-l-lg border border-r-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono font-bold text-slate-700 dark:text-slate-200"
                >
                  −
                </button>
                <input
                  id="auto-lots"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={lotsDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const d = e.target.value.replace(/\D+/g, '');
                    setLotsDraft(d);
                    if (d !== '') {
                      const n = Number.parseInt(d, 10);
                      if (Number.isFinite(n) && n >= 1) {
                        onUpdateConfig({ lots: Math.min(50, n) });
                      }
                    }
                  }}
                  onBlur={() => {
                    const n = Number.parseInt(lotsDraft, 10);
                    commitLots(Number.isFinite(n) && n >= 1 ? n : 1);
                  }}
                  className="w-full min-w-0 min-h-[38px] text-center font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  aria-label="Increase auto lots"
                  onClick={() => commitLots(config.lots + 1)}
                  className="min-w-[30px] min-h-[38px] inline-flex items-center justify-center rounded-r-lg border border-l-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono font-bold text-slate-700 dark:text-slate-200"
                >
                  +
                </button>
              </div>
            </div>

            {/* Exit Leg */}
            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Exit Leg Plan
              </span>
              <select
                value={config.exitLegMode}
                onChange={(e) =>
                  onUpdateConfig({
                    exitLegMode: e.target.value as AutoTradeConfig['exitLegMode'],
                  })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
              >
                <option value="split_50_50">50/50 Split</option>
                <option value="sl_only">SL Only</option>
                <option value="full_target">Full 1:2</option>
              </select>
            </label>

            {/* Trigger Mode */}
            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Trigger On
              </span>
              <select
                value={config.triggerOn}
                onChange={(e) =>
                  onUpdateConfig({
                    triggerOn:
                      e.target.value === 'ENTRY_TRIGGERED' ? 'ENTRY_TRIGGERED' : 'ALERT_CANDLE',
                  })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
              >
                <option value="ALERT_CANDLE">Alert Candle</option>
                <option value="ENTRY_TRIGGERED">Triggered Entry</option>
              </select>
            </label>

            {/* Order Type */}
            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Order Type
              </span>
              <select
                value={config.orderType}
                onChange={(e) =>
                  onUpdateConfig({
                    orderType:
                      e.target.value === 'LIMIT'
                        ? 'LIMIT'
                        : e.target.value === 'MARKET'
                        ? 'MARKET'
                        : 'STOP_LIMIT',
                  })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
              >
                <option value="STOP_LIMIT">SL-Limit</option>
                <option value="LIMIT">Limit + Slip</option>
                <option value="MARKET">Market</option>
              </select>
            </label>

            {/* Max Slippage % */}
            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Max Slippage
              </span>
              <select
                value={String(config.slippagePct)}
                disabled={config.orderType !== 'LIMIT'}
                onChange={(e) =>
                  onUpdateConfig({ slippagePct: Number(e.target.value) })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white disabled:opacity-50"
              >
                <option value="0">0% (exact)</option>
                <option value="0.25">+0.25%</option>
                <option value="0.5">+0.5%</option>
                <option value="1">+1.0%</option>
                <option value="1.5">+1.5%</option>
                <option value="2">+2.0%</option>
              </select>
            </label>

            {/* Max Trades / Day */}
            <div className="space-y-1">
              <label
                htmlFor="auto-max-trades"
                className="block text-[10px] font-medium text-slate-500 dark:text-slate-400"
              >
                Max / Day
              </label>
              <div className="flex items-stretch">
                <button
                  type="button"
                  aria-label="Decrease max trades per day"
                  onClick={() => commitMaxTrades(config.maxTradesPerDay - 1)}
                  className="min-w-[30px] min-h-[38px] inline-flex items-center justify-center rounded-l-lg border border-r-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono font-bold text-slate-700 dark:text-slate-200"
                >
                  −
                </button>
                <input
                  id="auto-max-trades"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={maxTradesDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const d = e.target.value.replace(/\D+/g, '');
                    setMaxTradesDraft(d);
                    if (d !== '') {
                      const n = Number.parseInt(d, 10);
                      if (Number.isFinite(n) && n >= 1) {
                        onUpdateConfig({ maxTradesPerDay: Math.min(20, n) });
                      }
                    }
                  }}
                  onBlur={() => {
                    const n = Number.parseInt(maxTradesDraft, 10);
                    commitMaxTrades(Number.isFinite(n) && n >= 1 ? n : 5);
                  }}
                  className="w-full min-w-0 min-h-[38px] text-center font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  aria-label="Increase max trades per day"
                  onClick={() => commitMaxTrades(config.maxTradesPerDay + 1)}
                  className="min-w-[30px] min-h-[38px] inline-flex items-center justify-center rounded-r-lg border border-l-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono font-bold text-slate-700 dark:text-slate-200"
                >
                  +
                </button>
              </div>
            </div>
          </div>

          {isLiveMode && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-900 dark:text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={liveConfirmed}
                onChange={(e) => onLiveConfirmedChange(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-amber-600 shrink-0"
              />
              <span>
                I understand pressing <strong>Play</strong> in Live mode will automatically send real-money <strong>BUY CE / PE</strong> F&amp;O option orders to Fyers (using live Fyers LTP &amp; exact master lot size) for new triggered entries while this tab stays open during market hours.
              </span>
            </label>
          )}

          {/* Recent Auto-Trade Activity Log */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Recent Auto-Trade Log
              </span>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={onClearLogs}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  Clear
                </button>
              )}
            </div>

            {logs.length === 0 ? (
              <p className="text-[11px] text-slate-400 dark:text-slate-500">
                No auto-trade events yet. Press Play to watch for new F&amp;O option entries (existing signals are ignored when you press Play).
              </p>
            ) : (
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60">
                {logs.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-3 py-2 flex flex-wrap items-baseline justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0 flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-slate-400 tabular-nums">{entry.timeIst}</span>
                      <span
                        className={`font-mono font-bold ${
                          entry.status === 'PLACED'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : entry.status === 'RELEASED'
                            ? 'text-indigo-700 dark:text-indigo-400'
                            : entry.status === 'ERROR'
                            ? 'text-red-700 dark:text-red-400'
                            : entry.status === 'PAUSED'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {entry.status}
                      </span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {entry.contractLabel}
                      </span>
                      <span className="text-slate-600 dark:text-slate-400">{entry.message}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
