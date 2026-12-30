import { useMemo, useState } from 'react';
import { Bell, ChevronRight, Send, Volume2, VolumeX } from 'lucide-react';
import { playAlertChime, requestBrowserNotificationPermission, speakAlert } from '../lib/alertSound';
import { cleanTickerName } from '../lib/atmStrike';
import { estimateOptionSignalBreakdown, formatInr, formatPct } from '../lib/optionPricing';
import { formatVolCompact } from '../lib/replayEngine';
import { AlertKind, TradeAlert } from '../types/strategy';

interface AlertsViewProps {
  alerts: TradeAlert[];
  soundEnabled: boolean;
  onToggleSound: () => void;
  onOpenTradeTicket: (alert: TradeAlert, mode?: 'paper' | 'live') => void;
  onInspectStock: (ticker: string) => void;
  sourceLabel: string;
}

type AlertFilter = 'all' | 'entries' | 'lowest_vol' | 'trailed' | 'exits';
type SegmentFilter = 'ALL' | 'FNO' | 'CASH';

const KIND_STYLE: Record<AlertKind, { label: string; cls: string }> = {
  ENTRY_TRIGGERED: { label: 'LIVE ENTRY', cls: 'text-blue-700 dark:text-sky-400' },
  LOWEST_VOL_SIGNAL: { label: 'LOWEST VOL', cls: 'text-amber-700 dark:text-amber-400' },
  ORDER_TRAILED: { label: 'TRAILED', cls: 'text-amber-700 dark:text-amber-300' },
  TARGET_1_2_BOOKED: { label: '1:2 BOOKED', cls: 'text-emerald-700 dark:text-emerald-400' },
  SL_HIT: { label: 'SL HIT', cls: 'text-red-700 dark:text-red-400' },
  LOCKED_MAX_SL: { label: 'LOCKED 2/2', cls: 'text-red-800 dark:text-red-400' },
  EXIT_EMA10: { label: 'EMA EXIT', cls: 'text-emerald-700 dark:text-emerald-400' },
  EXIT_TIME: { label: 'TIME EXIT', cls: 'text-emerald-700 dark:text-emerald-400' },
};

export function AlertsView({
  alerts,
  soundEnabled,
  onToggleSound,
  onOpenTradeTicket,
  onInspectStock,
  sourceLabel,
}: AlertsViewProps) {
  const [filter, setFilter] = useState<AlertFilter>('all');
  const [segFilter, setSegFilter] = useState<SegmentFilter>('ALL');
  const [pushState, setPushState] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const filtered = useMemo(() => {
    return alerts.filter((a) => {
      if (segFilter !== 'ALL' && (a.segment ?? 'FNO') !== segFilter) return false;
      if (filter === 'all') return true;
      if (filter === 'entries') return a.kind === 'ENTRY_TRIGGERED';
      if (filter === 'lowest_vol') return a.kind === 'LOWEST_VOL_SIGNAL';
      if (filter === 'trailed') return a.kind === 'ORDER_TRAILED';
      return (
        a.kind === 'TARGET_1_2_BOOKED' ||
        a.kind === 'SL_HIT' ||
        a.kind === 'LOCKED_MAX_SL' ||
        a.kind === 'EXIT_EMA10' ||
        a.kind === 'EXIT_TIME'
      );
    });
  }, [alerts, filter, segFilter]);

  const handleEnablePush = async () => {
    const res = await requestBrowserNotificationPermission();
    setPushState(res);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Live Signal &amp; Trade Alerts
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tap any alert to open that stock&apos;s chart, copy options/symbol, and place a paper trade · {sourceLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleSound}
            className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              soundEnabled
                ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900 text-blue-800 dark:text-sky-300'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            {soundEnabled ? (
              <Volume2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <VolumeX className="w-4 h-4" aria-hidden="true" />
            )}
            {soundEnabled ? 'F&O Voice On' : 'Voice Off'}
          </button>

          <button
            type="button"
            onClick={() => {
              playAlertChime('entry');
              speakAlert('Live F and O entry. Buy INFY 1560 Call.', { cancelPending: true });
            }}
            className="min-h-[40px] px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            Test Voice
          </button>

          <button
            type="button"
            onClick={handleEnablePush}
            disabled={pushState === 'granted' || pushState === 'unsupported'}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-lg disabled:opacity-60 whitespace-nowrap"
          >
            <Bell className="w-3.5 h-3.5" aria-hidden="true" />
            {pushState === 'granted'
              ? 'Push Active'
              : pushState === 'unsupported'
              ? 'Push N/A'
              : 'Enable Push'}
          </button>
        </div>
      </div>

      {/* Bifurcation + Alert Type Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full md:w-fit">
          {(
            [
              ['ALL', 'All'],
              ['FNO', 'F&O Intraday'],
              ['CASH', 'Stock Intraday'],
            ] as [SegmentFilter, string][]
          ).map(([seg, label]) => (
            <button
              key={seg}
              type="button"
              onClick={() => setSegFilter(seg)}
              className={`flex-1 md:flex-none min-h-[38px] px-3.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                segFilter === seg
                  ? 'bg-slate-900 text-white dark:bg-blue-600 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          {(
            [
              ['all', `All (${alerts.length})`],
              ['entries', 'Live Entries'],
              ['lowest_vol', 'Lowest Vol'],
              ['trailed', 'Trailed'],
              ['exits', 'Exits & SL'],
            ] as [AlertFilter, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                filter === k
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Alert Feed */}
      {filtered.length === 0 ? (
        <div className="p-10 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-2">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            No alerts match these filters yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Alerts trigger automatically whenever a post-09:30 opposite-color candle prints the lowest volume of the day or breaks an active Stop entry.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((alert) => {
            const meta = KIND_STYLE[alert.kind];
            const clean = cleanTickerName(alert.ticker);
            const isFno = (alert.segment ?? 'FNO') === 'FNO';
            const opt =
              isFno && alert.triggerPrice && alert.triggerPrice > 0
                ? estimateOptionSignalBreakdown({
                    ticker: alert.ticker,
                    spotEntry: alert.triggerPrice,
                    spotSl: alert.stopLoss,
                    spotTarget: alert.targetPrice,
                    bias: alert.side === 'SELL' ? 'SHORT' : 'LONG',
                    lots: 1,
                    bookedHalf: alert.kind === 'TARGET_1_2_BOOKED',
                    isSlHit: alert.kind === 'SL_HIT' || alert.kind === 'LOCKED_MAX_SL',
                  })
                : null;
            const optType = alert.side === 'SELL' ? 'PE' : 'CE';
            const hasBookedState =
              alert.kind === 'TARGET_1_2_BOOKED' ||
              alert.kind === 'SL_HIT' ||
              alert.kind === 'LOCKED_MAX_SL';
            return (
              <article
                key={alert.id}
                onClick={() => onInspectStock(alert.ticker)}
                className="cursor-pointer p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-600 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                    <span className={`font-bold ${meta.cls}`}>{meta.label}</span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {isFno ? 'F&O Option' : 'Cash'}
                    </span>
                    {alert.sectorName && (
                      <>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="text-slate-500 dark:text-slate-400 font-sans">
                          {alert.sectorName}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300 tabular-nums">
                      {alert.time} IST
                    </span>
                  </div>

                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white inline-flex flex-wrap items-center gap-1.5">
                    <span className={isFno ? 'font-mono' : ''}>
                      {opt ? opt.contractLabel : clean}
                    </span>
                    <span
                      className={`text-xs font-mono ${
                        isFno
                          ? optType === 'CE'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                          : alert.side === 'BUY'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {isFno ? `BUY ${optType}` : alert.side}
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  </h2>

                  {opt ? (
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed font-mono">
                      Exp {opt.expiryDate} · 1 lot ({opt.lotSize} qty) · Est. Δ {opt.delta.toFixed(2)}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {alert.message}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {opt ? (
                      <>
                        <span>
                          Opt Entry <strong>₹{opt.entryPremium.toFixed(2)}</strong>
                        </span>
                        <span>
                          Capital <strong>{formatInr(opt.capitalRequired)}</strong>
                        </span>
                        {hasBookedState ? (
                          <span>
                            Booked{' '}
                            <strong
                              className={
                                opt.bookedValue >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }
                            >
                              {opt.bookedValue >= 0 ? '+' : ''}
                              {formatInr(opt.bookedValue)} ({formatPct(opt.bookedPct, 1, true)})
                            </strong>
                          </span>
                        ) : (
                          <span>
                            1:2 Tgt{' '}
                            <strong className="text-emerald-700 dark:text-emerald-400">
                              +{formatInr(opt.target2Value)} (@ ₹{opt.target2Premium.toFixed(2)})
                            </strong>
                          </span>
                        )}
                        <span>
                          SL{' '}
                          <strong className="text-red-700 dark:text-red-400">
                            -{formatInr(opt.slValue)} (@ ₹{opt.slPremium.toFixed(2)})
                          </strong>
                        </span>
                      </>
                    ) : (
                      <>
                        {alert.candleVolume !== undefined && alert.prevLowestVolume !== undefined && (
                          <span>
                            Vol{' '}
                            <strong className="text-amber-700 dark:text-amber-400">
                              {formatVolCompact(alert.candleVolume)}
                            </strong>{' '}
                            &lt; {formatVolCompact(alert.prevLowestVolume)}
                          </span>
                        )}
                        {alert.triggerPrice !== undefined && alert.triggerPrice > 0 && (
                          <span>
                            Entry <strong>₹{alert.triggerPrice.toFixed(2)}</strong>
                          </span>
                        )}
                        {alert.stopLoss !== undefined && alert.stopLoss > 0 && (
                          <span>
                            SL{' '}
                            <strong className="text-red-700 dark:text-red-400">
                              ₹{alert.stopLoss.toFixed(2)}
                            </strong>
                          </span>
                        )}
                        {alert.quantity !== undefined && alert.quantity > 0 && (
                          <span>
                            Qty <strong>{alert.quantity}</strong>
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTradeTicket(alert, 'paper');
                    }}
                    className="flex-1 sm:flex-none min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Paper Trade
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTradeTicket(alert, 'live');
                    }}
                    className="flex-1 sm:flex-none min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 rounded-xl transition-colors whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Fyers Live Trade
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
