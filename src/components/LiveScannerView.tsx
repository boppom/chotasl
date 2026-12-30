import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BellOff,
  ChevronRight,
  Moon,
  RefreshCw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { cleanTickerName } from '../lib/atmStrike';
import { SECTOR_DEFINITIONS } from '../lib/nseUniverse';
import {
  estimateOptionSignalBreakdown,
  formatInr,
  formatPct,
  getEquityCapitalMetrics,
} from '../lib/optionPricing';
import {
  AutoTradeConfig,
  AutoTradeLogEntry,
  BiasMode,
  BrokerOrderRecord,
  FyersStatusResponse,
  LiveScanResponse,
  MarketBias,
  SavedSessionSnapshot,
  StrategyConfig,
  TradeAlert,
  TradeSnapshot,
  TradeStatus,
} from '../types/strategy';
import { AdvanceDeclinePanel } from './AdvanceDeclinePanel';
import { AutoTradePanel } from './AutoTradePanel';
import { PreparedLimitOrdersPanel } from './PreparedLimitOrdersPanel';
import { StockDetailView } from './StockDetailView';

interface LiveScannerViewProps {
  config: StrategyConfig;
  scan: LiveScanResponse | null;
  loading: boolean;
  error: string | null;
  autoPoll: boolean;
  onToggleAutoPoll: () => void;
  pollCadence: '30s' | '60s' | '5m';
  onCyclePollCadence: () => void;
  countdownSec: number;
  soundEnabled: boolean;
  onToggleSound: () => void;
  sectorOverride: string;
  onSectorOverrideChange: (sector: string) => void;
  biasMode: BiasMode;
  onBiasModeChange: (mode: BiasMode) => void;
  onManualScan: () => void;
  onOpenTradeTicket: (alert: TradeAlert, mode?: 'paper' | 'live') => void;
  onOpenAlerts: () => void;
  onOpenReplay: () => void;
  selectedDetailTicker: string | null;
  onSelectDetailTicker: (ticker: string | null) => void;
  onBackFromDetail: () => void;
  savedSessionSnapshots: SavedSessionSnapshot[];
  sessionAlertsCount: number;
  sessionEntriesCount: number;
  isDark: boolean;
  onToggleTheme: () => void;
  fyersStatus: FyersStatusResponse | null;
  autoTrader: {
    config: AutoTradeConfig;
    updateConfig: (patch: Partial<AutoTradeConfig>) => void;
    isPlaying: boolean;
    executing: boolean;
    liveConfirmed: boolean;
    setLiveConfirmed: (checked: boolean) => void;
    statusError: string | null;
    tradesToday: number;
    logs: AutoTradeLogEntry[];
    clearLogs: () => void;
    togglePlay: () => void;
  };
  orders: BrokerOrderRecord[];
  onReleaseOrder: (order: BrokerOrderRecord, reason: string) => Promise<boolean>;
}

type SegmentFilter = 'ALL' | 'FNO' | 'CASH';
type StatusFilter = 'all' | 'actionable' | 'pending' | 'watching' | 'excluded';

const STATUS_COLORS: Record<TradeStatus, string> = {
  WATCHING: 'text-slate-500 dark:text-slate-400',
  'PENDING TRIGGER': 'text-amber-700 dark:text-amber-400 font-semibold',
  TRIGGERED: 'text-blue-700 dark:text-sky-400 font-semibold',
  '1:2 BOOKED': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'SL HIT': 'text-red-700 dark:text-red-400 font-semibold',
  'LOCKED (MAX SL)': 'text-red-800 dark:text-red-400 font-semibold',
  'EXITED (TIME)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'EXITED (EMA10)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  EXCLUDED: 'text-slate-400 dark:text-slate-500',
};

export function LiveScannerView({
  config,
  scan,
  loading,
  error,
  autoPoll,
  onToggleAutoPoll,
  pollCadence,
  onCyclePollCadence,
  countdownSec,
  soundEnabled,
  onToggleSound,
  sectorOverride,
  onSectorOverrideChange,
  biasMode,
  onBiasModeChange,
  onManualScan,
  onOpenTradeTicket,
  onOpenAlerts,
  onOpenReplay,
  selectedDetailTicker,
  onSelectDetailTicker,
  onBackFromDetail,
  savedSessionSnapshots,
  sessionAlertsCount,
  sessionEntriesCount,
  isDark,
  onToggleTheme,
  fyersStatus,
  autoTrader,
  orders,
  onReleaseOrder,
}: LiveScannerViewProps) {
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const fnoSnapshots = useMemo(
    () => (scan ? scan.snapshots.filter((s) => (s.segment ?? 'FNO') === 'FNO') : []),
    [scan]
  );
  const cashSnapshots = useMemo(
    () => (scan ? scan.snapshots.filter((s) => s.segment === 'CASH') : []),
    [scan]
  );

  const applyStatusFilter = (list: TradeSnapshot[]) =>
    list.filter((s) => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'actionable')
        return s.status === 'TRIGGERED' || s.status === '1:2 BOOKED';
      if (statusFilter === 'pending') return s.status === 'PENDING TRIGGER';
      if (statusFilter === 'watching')
        return s.status === 'WATCHING' || s.status === 'SL HIT';
      return s.status === 'EXCLUDED' || s.status === 'LOCKED (MAX SL)';
    });

  const visibleFno = useMemo(
    () => (segmentFilter === 'CASH' ? [] : applyStatusFilter(fnoSnapshots)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fnoSnapshots, segmentFilter, statusFilter]
  );
  const visibleCash = useMemo(
    () => (segmentFilter === 'FNO' ? [] : applyStatusFilter(cashSnapshots)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cashSnapshots, segmentFilter, statusFilter]
  );

  const combinedVisible = useMemo(
    () => [...visibleFno, ...visibleCash],
    [visibleFno, visibleCash]
  );

  const lastSelectedDetailRef = useRef<{
    ticker: string;
    snapshot: TradeSnapshot;
    bias: MarketBias;
  } | null>(null);

  useEffect(() => {
    if (!selectedDetailTicker) {
      lastSelectedDetailRef.current = null;
    }
  }, [selectedDetailTicker]);

  // Saved morning/earlier trades not currently shown in the active Top-2 / active-side list
  const earlierTrades = useMemo(() => {
    if (!scan) return [];
    const activeKeys = new Set(scan.snapshots.map((s) => `${s.ticker}:${scan.bias}`));
    return savedSessionSnapshots
      .filter((item) => !activeKeys.has(`${item.snapshot.ticker}:${item.bias}`))
      .sort((a, b) => b.lastSeenIst.localeCompare(a.lastSeenIst));
  }, [scan, savedSessionSnapshots]);

  const selectedDetailResolved = useMemo((): {
    snapshot: TradeSnapshot;
    bias: MarketBias;
  } | null => {
    if (!scan || !selectedDetailTicker) return null;
    const liveHit = scan.snapshots.find((s) => s.ticker === selectedDetailTicker);
    if (liveHit) {
      return { snapshot: liveHit, bias: scan.bias };
    }
    const savedHit = savedSessionSnapshots.find(
      (item) => item.snapshot.ticker === selectedDetailTicker
    );
    if (savedHit) {
      return { snapshot: savedHit.snapshot, bias: savedHit.bias };
    }
    // Keep the currently viewed stock mounted if a 30s refresh temporarily rotates it out of Top 2
    if (lastSelectedDetailRef.current?.ticker === selectedDetailTicker) {
      return {
        snapshot: lastSelectedDetailRef.current.snapshot,
        bias: lastSelectedDetailRef.current.bias,
      };
    }
    return null;
  }, [scan, selectedDetailTicker, savedSessionSnapshots]);

  useEffect(() => {
    if (selectedDetailResolved) {
      lastSelectedDetailRef.current = {
        ticker: selectedDetailResolved.snapshot.ticker,
        snapshot: selectedDetailResolved.snapshot,
        bias: selectedDetailResolved.bias,
      };
    }
  }, [selectedDetailResolved]);

  // Focused Single-Stock Detail Page
  if (scan && selectedDetailResolved) {
    return (
      <StockDetailView
        snapshot={selectedDetailResolved.snapshot}
        scan={scan}
        biasOverride={selectedDetailResolved.bias}
        config={config}
        allSnapshots={combinedVisible.length ? combinedVisible : scan.snapshots}
        onBack={onBackFromDetail}
        onSelectStock={(t) => onSelectDetailTicker(t)}
        onOpenTradeTicket={onOpenTradeTicket}
      />
    );
  }

  const fmtCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const renderStockGroup = (
    title: string,
    subtitle: string,
    items: TradeSnapshot[],
    isFnoGroup: boolean
  ) => (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
            {title}
          </h2>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {items.length} {isFnoGroup ? 'contracts' : 'stocks'}
          </span>
        </div>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">{subtitle}</span>
      </div>

      {items.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl">
          No stocks match this status filter.
        </div>
      ) : (
        <>
          {/* Mobile Compact Touch Rows (< md) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            {items.map((st) => {
              const sig = st.activeSignal;
              const entryVal = st.entryPrice ?? sig?.triggerPrice ?? null;
              const slVal = st.currentSL ?? sig?.stopLoss ?? null;
              const tgtVal = st.target1to2 ?? sig?.targetPrice ?? null;
              const qtyVal = st.qtyInitial || sig?.quantity || 0;
              const m =
                entryVal && slVal && tgtVal && qtyVal > 0
                  ? getEquityCapitalMetrics(entryVal, slVal, tgtVal, qtyVal)
                  : null;
              const opt =
                isFnoGroup && scan
                  ? estimateOptionSignalBreakdown({
                      ticker: st.ticker,
                      spotEntry: entryVal ?? st.currentPrice,
                      spotSl: slVal,
                      spotTarget: tgtVal,
                      bias: scan.bias === 'SHORT' ? 'SHORT' : 'LONG',
                      lots: 1,
                      bookedHalf: st.bookedHalf,
                      isSlHit: st.status === 'SL HIT' || st.status === 'LOCKED (MAX SL)',
                      isExited:
                        st.status === 'EXITED (TIME)' || st.status === 'EXITED (EMA10)',
                      realizedSpotPnl: st.realizedPnl,
                      equityLossAmt: m?.lossAmt,
                    })
                  : null;

              if (isFnoGroup && opt) {
                return (
                  <button
                    key={st.ticker}
                    type="button"
                    onClick={() => onSelectDetailTicker(st.ticker)}
                    className="w-full min-h-[72px] px-4 py-3 flex items-center justify-between gap-3 text-left active:bg-slate-50 dark:active:bg-slate-800/60 transition-colors"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold font-mono text-slate-900 dark:text-white truncate">
                          {opt.contractLabel}
                        </span>
                        <span
                          className={`text-[10px] font-mono font-bold ${
                            opt.optionType === 'CE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          BUY {opt.optionType}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono tabular-nums">
                        Cap {formatInr(opt.capitalRequired)} · Entry ₹{opt.entryPremium.toFixed(1)} · SL -{formatInr(opt.slValue)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <div className={`text-[11px] ${STATUS_COLORS[st.status]}`}>
                          {st.status}
                        </div>
                        <div
                          className={`text-[10px] font-mono tabular-nums ${
                            opt.bookedValue > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : opt.bookedValue < 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {opt.bookedValue !== 0
                            ? `Bkd ${opt.bookedValue > 0 ? '+' : ''}${formatInr(opt.bookedValue)}`
                            : `T2 +${formatInr(opt.target2Value)}`}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400" aria-hidden="true" />
                    </div>
                  </button>
                );
              }

              return (
                <button
                  key={st.ticker}
                  type="button"
                  onClick={() => onSelectDetailTicker(st.ticker)}
                  className="w-full min-h-[70px] px-4 py-3 flex items-center justify-between gap-3 text-left active:bg-slate-50 dark:active:bg-slate-800/60 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                        {cleanTickerName(st.ticker)}
                      </span>
                      <span
                        className={`text-xs font-mono tabular-nums ${
                          st.pctChange >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {st.pctChange > 0 ? '+' : ''}
                        {st.pctChange.toFixed(2)}%
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono tabular-nums">
                      {st.sectorName} · ₹{st.currentPrice.toFixed(2)}
                      {m ? ` · Cap ${formatInr(m.marginCapital)}` : sig ? ` · Sig ${sig.candleTime}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <div className={`text-[11px] ${STATUS_COLORS[st.status]}`}>
                        {st.status}
                      </div>
                      <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {m
                          ? `-${formatPct(m.lossPctOnMargin, 1)} / +${formatPct(m.profitPctOnMargin, 1)}`
                          : 'Tap details'}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  </div>
                </button>
              );
            })}
          </div>

          {/* Desktop Clean Scannable Table (md+) */}
          <div className="hidden md:block overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            {isFnoGroup ? (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-indigo-50/70 dark:bg-indigo-950/35 text-slate-700 dark:text-slate-300">
                    <th className="py-2.5 px-4 text-left font-medium">Option Contract</th>
                    <th className="py-2.5 px-3 text-left font-medium">Sector</th>
                    <th className="py-2.5 px-3 text-right font-medium">Opt Entry</th>
                    <th className="py-2.5 px-3 text-right font-medium">Capital (1 Lot)</th>
                    <th className="py-2.5 px-3 text-right font-medium">SL Value</th>
                    <th className="py-2.5 px-3 text-right font-medium">1:2 Tgt Value</th>
                    <th className="py-2.5 px-3 text-right font-medium">Booked Value</th>
                    <th className="py-2.5 px-3 text-right font-medium">Lot Qty</th>
                    <th className="py-2.5 px-3 text-left font-medium">Status</th>
                    <th className="py-2.5 px-4 text-right font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {items.map((st) => {
                    const sig = st.activeSignal;
                    const entryVal = st.entryPrice ?? sig?.triggerPrice ?? null;
                    const slVal = st.currentSL ?? sig?.stopLoss ?? null;
                    const tgtVal = st.target1to2 ?? sig?.targetPrice ?? null;
                    const qtyVal = st.qtyInitial || sig?.quantity || 0;
                    const m =
                      entryVal && slVal && tgtVal && qtyVal > 0
                        ? getEquityCapitalMetrics(entryVal, slVal, tgtVal, qtyVal)
                        : null;
                    const opt = scan
                      ? estimateOptionSignalBreakdown({
                          ticker: st.ticker,
                          spotEntry: entryVal ?? st.currentPrice,
                          spotSl: slVal,
                          spotTarget: tgtVal,
                          bias: scan.bias === 'SHORT' ? 'SHORT' : 'LONG',
                          lots: 1,
                          bookedHalf: st.bookedHalf,
                          isSlHit: st.status === 'SL HIT' || st.status === 'LOCKED (MAX SL)',
                          isExited:
                            st.status === 'EXITED (TIME)' || st.status === 'EXITED (EMA10)',
                          realizedSpotPnl: st.realizedPnl,
                          equityLossAmt: m?.lossAmt,
                        })
                      : null;
                    return (
                      <tr
                        key={st.ticker}
                        onClick={() => onSelectDetailTicker(st.ticker)}
                        className="cursor-pointer transition-colors hover:bg-indigo-50/40 dark:hover:bg-slate-800/60"
                      >
                        <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {opt ? opt.contractLabel : cleanTickerName(st.ticker)}
                          {opt && (
                            <span
                              className={`ml-1.5 text-[10px] font-bold ${
                                opt.optionType === 'CE'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              BUY {opt.optionType}
                            </span>
                          )}
                          {opt && (
                            <div className="text-[10px] font-normal text-slate-400">
                              Exp {opt.expiryDate}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {st.sectorName}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap">
                          {opt ? `₹${opt.entryPremium.toFixed(2)}` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {opt ? formatInr(opt.capitalRequired) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-red-700 dark:text-red-400 whitespace-nowrap">
                          {opt ? (
                            <>
                              -{formatInr(opt.slValue)}
                              <div className="text-[10px] opacity-80">
                                @ ₹{opt.slPremium.toFixed(2)} (-{formatPct(opt.slPct, 1)})
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {opt ? (
                            <>
                              +{formatInr(opt.target2Value)}
                              <div className="text-[10px] opacity-80">
                                @ ₹{opt.target2Premium.toFixed(2)} (+{formatPct(opt.target2Pct, 1)})
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                            opt && opt.bookedValue > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : opt && opt.bookedValue < 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {opt && opt.bookedValue !== 0 ? (
                            <>
                              {opt.bookedValue > 0 ? '+' : ''}
                              {formatInr(opt.bookedValue)}
                              <div className="text-[10px]">
                                ({formatPct(opt.bookedPct, 1, true)})
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {opt ? `${opt.lotSize} (1L)` : '—'}
                        </td>
                        <td className={`py-3 px-3 whitespace-nowrap ${STATUS_COLORS[st.status]}`}>
                          {st.status}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-blue-700 dark:text-sky-400 font-semibold">
                            Open
                            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4 text-left font-medium">Stock</th>
                    <th className="py-2.5 px-3 text-left font-medium">Sector</th>
                    <th className="py-2.5 px-3 text-right font-medium">LTP</th>
                    <th className="py-2.5 px-3 text-right font-medium">% Chg</th>
                    <th className="py-2.5 px-3 text-right font-medium">Cap (5x)</th>
                    <th className="py-2.5 px-3 text-right font-medium">Trigger</th>
                    <th className="py-2.5 px-3 text-right font-medium">SL (Loss %)</th>
                    <th className="py-2.5 px-3 text-right font-medium">1:2 Tgt (%)</th>
                    <th className="py-2.5 px-3 text-right font-medium">P&amp;L (%)</th>
                    <th className="py-2.5 px-3 text-right font-medium">Qty</th>
                    <th className="py-2.5 px-3 text-left font-medium">Status</th>
                    <th className="py-2.5 px-4 text-right font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {items.map((st) => {
                    const sig = st.activeSignal;
                    const entryVal = st.entryPrice ?? sig?.triggerPrice ?? null;
                    const slVal = st.currentSL ?? sig?.stopLoss ?? null;
                    const tgtVal = st.target1to2 ?? sig?.targetPrice ?? null;
                    const qtyVal = st.qtyInitial || sig?.quantity || 0;
                    const m =
                      entryVal && slVal && tgtVal && qtyVal > 0
                        ? getEquityCapitalMetrics(entryVal, slVal, tgtVal, qtyVal)
                        : null;
                    const pnlPct =
                      m && m.marginCapital > 0 ? (st.totalPnl / m.marginCapital) * 100 : null;
                    return (
                      <tr
                        key={st.ticker}
                        onClick={() => onSelectDetailTicker(st.ticker)}
                        className="cursor-pointer transition-colors hover:bg-blue-50/50 dark:hover:bg-slate-800/60"
                      >
                        <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {cleanTickerName(st.ticker)}
                        </td>
                        <td className="py-3 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {st.sectorName}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          ₹{st.currentPrice.toFixed(2)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                            st.pctChange >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {st.pctChange > 0 ? '+' : ''}
                          {st.pctChange.toFixed(2)}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {m ? formatInr(m.marginCapital) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap">
                          {entryVal !== null ? entryVal.toFixed(2) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-red-700 dark:text-red-400 whitespace-nowrap">
                          {slVal !== null ? slVal.toFixed(2) : '—'}
                          {m && (
                            <div className="text-[10px] opacity-80">
                              -{formatPct(m.lossPctOnMargin, 1)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {tgtVal !== null ? tgtVal.toFixed(2) : '—'}
                          {m && (
                            <div className="text-[10px] opacity-80">
                              +{formatPct(m.profitPctOnMargin, 1)}
                            </div>
                          )}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                            st.totalPnl > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : st.totalPnl < 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {st.totalPnl !== 0 ? (
                            <>
                              {st.totalPnl > 0 ? '+' : ''}
                              {formatInr(st.totalPnl)}
                              {pnlPct !== null && (
                                <div className="text-[10px]">
                                  ({formatPct(pnlPct, 2, true)})
                                </div>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {qtyVal || '—'}
                        </td>
                        <td className={`py-3 px-3 whitespace-nowrap ${STATUS_COLORS[st.status]}`}>
                          {st.status}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-blue-700 dark:text-sky-400 font-semibold">
                            Open
                            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Live Intraday Scanner
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {scan
              ? `${scan.marketStatusLabel} · Top 2 sectors scanned · Tap any stock to view its chart & take a trade`
              : 'Connecting to live NSE 5-minute feed...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Sector selection"
            value={sectorOverride}
            onChange={(e) => onSectorOverrideChange(e.target.value)}
            className="min-h-[40px] px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <option value="">Auto: Top 2 Sectors</option>
            {SECTOR_DEFINITIONS.map((s) => (
              <option key={s.name} value={s.name}>
                Only {s.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onToggleAutoPoll}
            className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              autoPoll
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            {autoPoll ? (
              <Bell className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {autoPoll ? `Auto ${fmtCountdown(countdownSec)}` : 'Auto Off'}
          </button>

          <button
            type="button"
            onClick={onCyclePollCadence}
            aria-label={`Scan interval: ${pollCadence === '5m' ? '5 minute candle close' : pollCadence}. Click to change`}
            title="Click to cycle scan speed: 30s, 60s, or 5m candle close"
            className="min-h-[40px] px-2.5 text-xs font-mono font-semibold rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {pollCadence === '5m' ? '5m close' : `${pollCadence} poll`}
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={soundEnabled ? 'Mute voice alerts' : 'Enable voice alerts'}
            title={soundEnabled ? 'Voice alerts on (F&O live entries & Live A/D shifts)' : 'Voice alerts muted'}
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
          >
            {soundEnabled ? (
              <Volume2 className="w-4 h-4 text-blue-700 dark:text-sky-400" aria-hidden="true" />
            ) : (
              <VolumeX className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
          >
            {isDark ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onManualScan}
            disabled={loading}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            {loading ? 'Scanning...' : 'Scan Now'}
          </button>
        </div>
      </div>

      {/* F&O-Only Auto-Trade Play / Pause Control Strip */}
      <AutoTradePanel
        config={autoTrader.config}
        onUpdateConfig={autoTrader.updateConfig}
        isPlaying={autoTrader.isPlaying}
        executing={autoTrader.executing}
        liveConfirmed={autoTrader.liveConfirmed}
        onLiveConfirmedChange={autoTrader.setLiveConfirmed}
        statusError={autoTrader.statusError}
        tradesToday={autoTrader.tradesToday}
        logs={autoTrader.logs}
        onClearLogs={autoTrader.clearLogs}
        onTogglePlay={autoTrader.togglePlay}
        fyersStatus={fyersStatus}
        isMarketOpen={Boolean(scan?.isMarketOpen)}
      />

      {/* Prepared SL-Limit Orders from Active Alert Candles */}
      <PreparedLimitOrdersPanel
        scan={scan}
        orders={orders}
        defaultLots={autoTrader.config.lots}
        onOpenTradeTicket={onOpenTradeTicket}
        onInspectStock={(ticker) => onSelectDetailTicker(ticker)}
        onReleaseOrder={async (ord, reason) => {
          await onReleaseOrder(ord, reason);
        }}
      />

      {/* Error Banner */}
      {error && (
        <div className="p-5 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 rounded-2xl space-y-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-red-700 dark:text-red-400">
              Live Market Feed Unavailable
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{error}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onManualScan}
              className="min-h-[40px] px-4 text-xs font-semibold text-white bg-slate-900 dark:bg-blue-600 rounded-lg"
            >
              Retry Live Scan
            </button>
            <button
              type="button"
              onClick={onOpenReplay}
              className="min-h-[40px] px-4 text-xs font-medium text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 rounded-lg"
            >
              Open Replay Desk
            </button>
          </div>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !scan && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-24 rounded-2xl bg-slate-200/70 dark:bg-slate-900 animate-pulse border border-slate-200 dark:border-slate-800"
            />
          ))}
        </div>
      )}

      {scan && (
        <>
          {/* 4-Card Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Active Trade Side ({biasMode === 'live' ? 'Live A/D' : '09:25 Lock'})
              </div>
              <div
                className={`text-xl font-bold font-mono ${
                  scan.bias === 'LONG'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {scan.bias} · {scan.bias === 'SHORT' ? 'PE' : 'CE'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {scan.breadth
                  ? `Now: ${scan.breadth.advancesLive}↑ / ${scan.breadth.declinesLive}↓`
                  : `Adv ${scan.niftyAdvances} / Dec ${scan.niftyDeclines}`}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Top {(scan.selectedSectors ?? []).length} Selected Sectors
              </div>
              <div className="space-y-0.5">
                {(scan.selectedSectors?.length
                  ? scan.selectedSectors
                  : [{ name: scan.selectedSector, changePct: scan.sectorChangePct }]
                ).map((sec) => (
                  <div key={sec.name} className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-900 dark:text-white truncate">
                      {sec.name}
                    </span>
                    <span
                      className={`font-mono tabular-nums shrink-0 ${
                        sec.changePct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {sec.changePct > 0 ? '+' : ''}
                      {sec.changePct.toFixed(2)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Universe Split
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {fnoSnapshots.length} F&amp;O · {cashSnapshots.length} Cash
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Risk ₹{config.riskPerTrade.toLocaleString('en-IN')} / trade
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenAlerts}
              className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-600 text-left space-y-1 transition-colors"
            >
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Session Alerts
              </div>
              <div className="text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-sky-400">
                {sessionAlertsCount}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                {sessionEntriesCount} live entries
                <ArrowRight className="w-3 h-3" aria-hidden="true" />
              </div>
            </button>
          </div>

          {/* Dedicated Advance / Decline Market Direction Panel */}
          <AdvanceDeclinePanel
            breadth={scan.breadth}
            bias={scan.bias}
            biasMode={biasMode}
            onBiasModeChange={onBiasModeChange}
            loading={loading}
            niftyAdvances={scan.niftyAdvances}
            niftyDeclines={scan.niftyDeclines}
            fetchedAtIst={scan.fetchedAtIst}
          />

          {/* Primary Bifurcation Switch + Status Filter */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full md:w-fit">
              {(
                [
                  ['ALL', `All (${fnoSnapshots.length + cashSnapshots.length})`],
                  ['FNO', `F&O Intraday (${fnoSnapshots.length})`],
                  ['CASH', `Stock Intraday (${cashSnapshots.length})`],
                ] as [SegmentFilter, string][]
              ).map(([seg, label]) => (
                <button
                  key={seg}
                  type="button"
                  onClick={() => setSegmentFilter(seg)}
                  className={`flex-1 md:flex-none min-h-[38px] px-3.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                    segmentFilter === seg
                      ? 'bg-slate-900 text-white dark:bg-blue-600 shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              {(
                [
                  ['all', 'All'],
                  ['actionable', 'Triggered'],
                  ['pending', 'Pending'],
                  ['watching', 'Watching'],
                  ['excluded', 'Excluded'],
                ] as [StatusFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                    statusFilter === key
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Bifurcated Scanner Stock Lists */}
          <div className="space-y-8">
            {segmentFilter !== 'CASH' &&
              renderStockGroup(
                'F&O Intraday Options',
                'Est. 1-lot option entry, capital required, booked value, 1:2 target & SL values · live quote inside detail view',
                visibleFno,
                true
              )}

            {segmentFilter !== 'FNO' &&
              renderStockGroup(
                'Stock Intraday (Cash Equity)',
                'Momentum non-F&O cash stocks from the same top 2 sectors · one-click symbol copy inside detail view',
                visibleCash,
                false
              )}
          </div>

          {/* Preserved Morning / Prior-Side Trades (never disappear on Live A/D flip or sector shift) */}
          {earlierTrades.length > 0 && (
            <section className="space-y-2.5 pt-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Earlier Today (Saved Before Side / Sector Shift)
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {earlierTrades.length} trades
                  </span>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Morning CE / PE setups preserved for review across Live A/D flips
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                {earlierTrades.map((item) => {
                  const st = item.snapshot;
                  const isFno = (st.segment ?? 'FNO') === 'FNO';
                  const sig = st.activeSignal;
                  const entryVal = st.entryPrice ?? sig?.triggerPrice ?? st.currentPrice;
                  const slVal = st.currentSL ?? sig?.stopLoss ?? null;
                  const tgtVal = st.target1to2 ?? sig?.targetPrice ?? null;
                  const qtyVal = st.qtyInitial || sig?.quantity || 0;
                  const m =
                    entryVal && slVal && tgtVal && qtyVal > 0
                      ? getEquityCapitalMetrics(entryVal, slVal, tgtVal, qtyVal)
                      : null;
                  const opt = isFno
                    ? estimateOptionSignalBreakdown({
                        ticker: st.ticker,
                        spotEntry: entryVal,
                        spotSl: slVal,
                        spotTarget: tgtVal,
                        bias: item.bias === 'SHORT' ? 'SHORT' : 'LONG',
                        lots: 1,
                        bookedHalf: st.bookedHalf,
                        isSlHit: st.status === 'SL HIT' || st.status === 'LOCKED (MAX SL)',
                        isExited:
                          st.status === 'EXITED (TIME)' || st.status === 'EXITED (EMA10)',
                        realizedSpotPnl: st.realizedPnl,
                        equityLossAmt: m?.lossAmt,
                      })
                    : null;
                  const sideLabel = isFno
                    ? item.bias === 'SHORT'
                      ? 'BUY PE'
                      : 'BUY CE'
                    : item.bias === 'SHORT'
                    ? 'SHORT'
                    : 'LONG';
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onSelectDetailTicker(st.ticker)}
                      className="w-full px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                            {opt ? opt.contractLabel : cleanTickerName(st.ticker)}
                          </span>
                          <span
                            className={`text-[10px] font-mono font-bold ${
                              item.bias === 'SHORT'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {sideLabel}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {item.sectorName}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {opt
                            ? `Cap ${formatInr(opt.capitalRequired)} · Entry ₹${opt.entryPremium.toFixed(1)} · SL -${formatInr(opt.slValue)} · ${
                                opt.bookedValue !== 0
                                  ? `Bkd ${opt.bookedValue > 0 ? '+' : ''}${formatInr(opt.bookedValue)}`
                                  : `T2 +${formatInr(opt.target2Value)}`
                              }`
                            : `Entry ₹${entryVal.toFixed(2)} · SL ${slVal ? `₹${slVal.toFixed(2)}` : '—'} · Last ${item.lastSeenIst}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-[11px] ${STATUS_COLORS[st.status]}`}>
                          {st.status}
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-400" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* 11 Sectoral Indices Ranking */}
          <section className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              11 NSE Sectoral Indices Ranked {biasMode === 'live' ? '(Live)' : 'at 09:25 IST'} ({scan.bias === 'SHORT' ? 'Most Bearish First · PE' : 'Most Bullish First · CE'})
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-2">
              {scan.sectorRankings.map((sec, idx) => {
                const maxAbs = Math.max(
                  ...scan.sectorRankings.map((s) => Math.abs(s.changePct)),
                  0.5
                );
                const width = Math.min(100, (Math.abs(sec.changePct) / maxAbs) * 100);
                const isSelected = (scan.selectedSectors ?? []).some((s) => s.name === sec.name);
                return (
                  <button
                    key={sec.name}
                    type="button"
                    onClick={() =>
                      onSectorOverrideChange(sec.name === sectorOverride ? '' : sec.name)
                    }
                    className={`flex items-center justify-between gap-3 py-2 text-left text-xs border-b border-slate-100 dark:border-slate-800/70 transition-colors hover:text-blue-700 dark:hover:text-sky-300 ${
                      isSelected
                        ? 'font-semibold text-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span className="w-40 truncate">
                      {idx + 1}. {sec.name}
                      {isSelected && !sectorOverride ? ' (Top 2)' : ''}
                    </span>
                    <div className="flex-1 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          sec.changePct >= 0 ? 'bg-emerald-600' : 'bg-red-600'
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <span
                      className={`w-14 text-right font-mono tabular-nums ${
                        sec.changePct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {sec.changePct > 0 ? '+' : ''}
                      {sec.changePct.toFixed(2)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
