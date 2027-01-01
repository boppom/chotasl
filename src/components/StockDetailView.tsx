import { useCallback, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Send,
} from 'lucide-react';
import {
  cleanTickerName,
  computeAtmStrike,
  copyToClipboard,
  formatOptionCopyText,
  formatStrikeLabel,
} from '../lib/atmStrike';
import {
  estimateBlackScholesOption,
  formatInr,
  formatPct,
  getEquityCapitalMetrics,
} from '../lib/optionPricing';
import { formatVolCompact } from '../lib/replayEngine';
import {
  LiveScanResponse,
  MarketBias,
  StrategyConfig,
  TradeAlert,
  TradeSnapshot,
  TradeStatus,
} from '../types/strategy';
import { CandlestickChart } from './CandlestickChart';
import { CopyAtmBar } from './CopyAtmBar';
import { OptionCandlestickChart } from './OptionCandlestickChart';
import { ActiveOptionState, OptionCapitalCalculator } from './OptionCapitalCalculator';

interface StockDetailViewProps {
  snapshot: TradeSnapshot;
  scan: LiveScanResponse;
  biasOverride?: MarketBias;
  config: StrategyConfig;
  allSnapshots: TradeSnapshot[];
  onBack: () => void;
  onSelectStock: (ticker: string) => void;
  onOpenTradeTicket: (alert: TradeAlert, mode?: 'paper' | 'live') => void;
}

const STATUS_STYLE: Record<TradeStatus, string> = {
  WATCHING: 'text-slate-600 dark:text-slate-400',
  'PENDING TRIGGER': 'text-amber-700 dark:text-amber-400 font-semibold',
  TRIGGERED: 'text-blue-700 dark:text-sky-400 font-semibold',
  '1:2 BOOKED': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'SL HIT': 'text-red-700 dark:text-red-400 font-semibold',
  'LOCKED (MAX SL)': 'text-red-800 dark:text-red-400 font-semibold',
  'EXITED (TIME)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'EXITED (EMA10)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  EXCLUDED: 'text-slate-400 dark:text-slate-500',
};

export function StockDetailView({
  snapshot,
  scan,
  biasOverride,
  config,
  allSnapshots,
  onBack,
  onSelectStock,
  onOpenTradeTicket,
}: StockDetailViewProps) {
  const [copiedCashName, setCopiedCashName] = useState(false);
  const [copiedEventKey, setCopiedEventKey] = useState<string | null>(null);
  const [activeOption, setActiveOption] = useState<ActiveOptionState | null>(null);

  const handleOptionStateChange = useCallback((state: ActiveOptionState) => {
    setActiveOption((prev) => {
      if (
        prev &&
        prev.atmStrike === state.atmStrike &&
        prev.optionType === state.optionType &&
        prev.premium === state.premium &&
        prev.delta === state.delta &&
        prev.ivPct === state.ivPct &&
        prev.usingCustomPremium === state.usingCustomPremium &&
        prev.source === state.source
      ) {
        return prev;
      }
      return state;
    });
  }, []);

  const clean = cleanTickerName(snapshot.ticker);
  const isFno = (snapshot.segment ?? 'FNO') === 'FNO';
  const effectiveBias: MarketBias = biasOverride ?? scan.bias;
  const side: 'BUY' | 'SELL' = effectiveBias === 'LONG' ? 'BUY' : 'SELL';
  const optionSide: 'CE' | 'PE' = activeOption?.optionType ?? (effectiveBias === 'SHORT' ? 'PE' : 'CE');
  const sig = snapshot.activeSignal;

  const entry = snapshot.entryPrice ?? sig?.triggerPrice ?? snapshot.currentPrice;
  const rawSl = snapshot.currentSL ?? sig?.stopLoss;
  const sl =
    rawSl && rawSl > 0
      ? rawSl
      : Number((side === 'BUY' ? entry * 0.995 : entry * 1.005).toFixed(2));
  const slDist = Math.abs(entry - sl);
  const rawTarget = snapshot.target1to2 ?? sig?.targetPrice;
  const target =
    rawTarget && rawTarget > 0
      ? rawTarget
      : Number(
          (side === 'BUY' ? entry + slDist * 2 : Math.max(0.05, entry - slDist * 2)).toFixed(2)
        );
  const qty =
    snapshot.qtyInitial ||
    sig?.quantity ||
    (slDist > 0 ? Math.max(1, Math.floor(config.riskPerTrade / slDist)) : 1);
  const eqMetrics = getEquityCapitalMetrics(entry, sl, target, qty);

  const idx = allSnapshots.findIndex((s) => s.ticker === snapshot.ticker);
  const prevStock = idx > 0 ? allSnapshots[idx - 1] : null;
  const nextStock = idx >= 0 && idx < allSnapshots.length - 1 ? allSnapshots[idx + 1] : null;

  const buildTradeAlert = (): TradeAlert => ({
    id: `detail:${scan.sessionDate}:${snapshot.ticker}:${snapshot.status}`,
    kind:
      snapshot.status === 'TRIGGERED' || snapshot.status === '1:2 BOOKED'
        ? 'ENTRY_TRIGGERED'
        : 'LOWEST_VOL_SIGNAL',
    ticker: snapshot.ticker,
    segment: snapshot.segment ?? 'FNO',
    sectorName: snapshot.sectorName,
    fyersSymbol: `NSE:${clean}-EQ`,
    bias: effectiveBias,
    side,
    time: snapshot.entryTime ?? sig?.candleTime ?? '09:30',
    sessionDate: scan.sessionDate,
    title: `${side} ${clean} (${isFno ? 'F&O Intraday' : 'Stock Intraday'})`,
    message: snapshot.lastSignalNote,
    candleVolume: sig?.candleVolume,
    prevLowestVolume: sig?.prevDayLowestVolume,
    triggerPrice: Number(entry.toFixed(2)),
    currentSpot: snapshot.currentPrice > 0 ? Number(snapshot.currentPrice.toFixed(2)) : undefined,
    stopLoss: Number(sl.toFixed(2)),
    slPoints: slDist > 0 ? Number(slDist.toFixed(2)) : undefined,
    targetPrice: Number(target.toFixed(2)),
    quantity: qty,
    isLiveActionable: true,
  });

  const handleCopyCashName = async () => {
    await copyToClipboard(clean);
    setCopiedCashName(true);
    window.setTimeout(() => setCopiedCashName(false), 1400);
  };

  const atmStrike = activeOption?.atmStrike ?? computeAtmStrike(snapshot.ticker, entry);
  const activeIvPct = activeOption?.ivPct ?? 30;
  const brokerStrikeText = formatOptionCopyText(snapshot.ticker, atmStrike, optionSide);

  const candleCloseByTime = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of snapshot.evaluatedCandles) {
      map.set(c.time, c.close);
    }
    return map;
  }, [snapshot.evaluatedCandles]);

  const handleCopyEventStrike = async (key: string) => {
    await copyToClipboard(brokerStrikeText);
    setCopiedEventKey(key);
    window.setTimeout(() => {
      setCopiedEventKey((cur) => (cur === key ? null : cur));
    }, 1400);
  };

  const getEventOptionPrice = (
    evType: string,
    evTime: string,
    evMessage: string
  ): { price: number; isCustom: boolean; isEntryLike: boolean } => {
    const isEntryLike = evType === 'entry' || evType === 'signal' || evType === 'trail';
    if (isEntryLike && activeOption?.usingCustomPremium && activeOption.premium > 0) {
      return { price: activeOption.premium, isCustom: true, isEntryLike };
    }
    const priceMatch = evMessage.match(/@\s*(\d+(?:\.\d+)?)/);
    const parsedSpot = priceMatch ? Number(priceMatch[1]) : NaN;
    const evSpot =
      Number.isFinite(parsedSpot) && parsedSpot > 0
        ? parsedSpot
        : candleCloseByTime.get(evTime) ?? entry;
    const est = estimateBlackScholesOption(evSpot, atmStrike, optionSide, activeIvPct / 100);
    return { price: est.premium, isCustom: false, isEntryLike };
  };

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb & Prev/Next Stock Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to Scanner
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!prevStock}
            onClick={() => prevStock && onSelectStock(prevStock.ticker)}
            className="min-h-[40px] inline-flex items-center gap-1 px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            {prevStock ? cleanTickerName(prevStock.ticker) : 'Prev'}
          </button>
          <button
            type="button"
            disabled={!nextStock}
            onClick={() => nextStock && onSelectStock(nextStock.ticker)}
            className="min-h-[40px] inline-flex items-center gap-1 px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {nextStock ? cleanTickerName(nextStock.ticker) : 'Next'}
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Focused Stock Header */}
      <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-white">
                {isFno ? 'F&O Intraday' : 'Stock Intraday (Cash)'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{snapshot.sectorName || scan.selectedSector}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  effectiveBias === 'LONG'
                    ? 'font-mono font-semibold text-emerald-700 dark:text-emerald-400'
                    : 'font-mono font-semibold text-red-700 dark:text-red-400'
                }
              >
                {effectiveBias} Bias{isFno ? ` · ${optionSide} Side` : ''}
              </span>
              <span aria-hidden="true">·</span>
              <span className={STATUS_STYLE[snapshot.status]}>{snapshot.status}</span>
            </div>

            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="text-2xl sm:text-3xl font-bold font-mono tracking-tight text-slate-900 dark:text-white">
                {clean}
              </h1>
              <span className="text-lg font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                ₹{snapshot.currentPrice.toFixed(2)}
              </span>
              <span
                className={`text-sm font-mono font-semibold tabular-nums ${
                  snapshot.pctChange >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {snapshot.pctChange > 0 ? '+' : ''}
                {snapshot.pctChange.toFixed(2)}%
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400">
              {snapshot.lastSignalNote}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0 w-full lg:w-auto">
            <button
              type="button"
              onClick={() => onOpenTradeTicket(buildTradeAlert(), 'paper')}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              Paper Trade
            </button>
            <button
              type="button"
              onClick={() => onOpenTradeTicket(buildTradeAlert(), 'live')}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 text-xs sm:text-sm font-semibold text-white bg-amber-600 hover:bg-amber-500 rounded-xl transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              Fyers Live Trade ({side})
            </button>
          </div>
        </div>

        {/* Segment-Aware One-Click Broker Copy Bar */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          {isFno ? (
            <div className="space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Copy stock name or pick ATM option strike to paste into your broker
              </div>
              <CopyAtmBar ticker={snapshot.ticker} price={snapshot.currentPrice} bias={effectiveBias} />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Cash Equity stock (no F&amp;O options chain):
              </span>
              <button
                type="button"
                onClick={handleCopyCashName}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-mono font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {copiedCashName ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                )}
                {copiedCashName ? 'Copied!' : `Copy ${clean}`}
              </button>
            </div>
          )}

          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            09:25 Move: {snapshot.pctChangeAt0925 > 0 ? '+' : ''}
            {snapshot.pctChangeAt0925.toFixed(2)}% ·{' '}
            <span title="Max 2 trade entries allowed per stock per day. If stopped out twice, the stock is locked for the day.">
              Attempts {snapshot.attemptsUsed}/{config.maxReentries}
            </span>
          </div>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          <strong>Attempts ({snapshot.attemptsUsed}/{config.maxReentries}):</strong> Max {config.maxReentries} trade entries allowed per stock per day.{' '}
          {snapshot.attemptsUsed === 0
            ? 'No entry triggered yet — both chances available.'
            : snapshot.attemptsUsed === 1
            ? 'First trade used; if stopped out, 1 re-entry chance remains on a fresh lowest-volume signal.'
            : 'Both daily attempts used — stock is locked after a second stop-out to avoid over-trading.'}
        </p>
      </section>

      {/* Option Price, Capital, Targets & SL Breakdown (Top) */}
      <OptionCapitalCalculator
        ticker={snapshot.ticker}
        spotPrice={snapshot.currentPrice}
        entryPrice={entry}
        stopLoss={sl}
        targetPrice={target}
        equityQty={qty}
        bias={effectiveBias}
        isFno={isFno}
        status={snapshot.status}
        bookedHalf={snapshot.bookedHalf}
        realizedPnl={snapshot.realizedPnl}
        qtyInitial={snapshot.qtyInitial}
        qtyRemaining={snapshot.qtyRemaining}
        onOptionStateChange={handleOptionStateChange}
      />

      {/* 4-Card Exact Trade Plan (Directly above Spot Chart) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {snapshot.entryPrice ? 'Entry Price' : `Trigger (${side}-Stop)`}
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-sky-400">
            ₹{entry.toFixed(2)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Cap (5x): {formatInr(eqMetrics.marginCapital)}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {snapshot.bookedHalf ? 'Stop Loss (Cost)' : 'Stop Loss'}
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
            ₹{sl.toFixed(2)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-red-700/80 dark:text-red-400/90">
            -{formatInr(eqMetrics.lossAmt)} (-{formatPct(eqMetrics.lossPctOnMargin)} cap · -{formatPct(eqMetrics.stockSlMovePct)} move)
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            1:2 Target (Book 50%)
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            ₹{target.toFixed(2)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-emerald-700/80 dark:text-emerald-400/90">
            +{formatInr(eqMetrics.profitAmt)} (+{formatPct(eqMetrics.profitPctOnMargin)} cap · +{formatPct(eqMetrics.stockTargetMovePct)} move)
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Suggested Qty
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {qty}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Risk {formatInr(eqMetrics.lossAmt)} (-{formatPct(eqMetrics.lossPctOnMargin)})
          </div>
        </div>
      </div>

      {/* Main Spot Chart + F&O Option Chart + Stock-Specific Timeline & Checklist */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
        <div className="space-y-6 min-w-0">
          <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                5-Minute Spot Price &amp; Volume Chart ({scan.sessionDate})
              </h2>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {snapshot.evaluatedCandles.length} bars loaded
              </span>
            </div>

            <CandlestickChart
              snapshot={snapshot}
              bias={effectiveBias}
              emaPeriod={config.emaPeriod}
              fullLength={Math.max(snapshot.evaluatedCandles.length, 40)}
            />
          </section>

          {isFno && atmStrike > 0 && (
            <OptionCandlestickChart
              snapshot={snapshot}
              ticker={snapshot.ticker}
              atmStrike={atmStrike}
              optionType={optionSide}
              ivPct={activeIvPct}
              delta={activeOption?.delta ?? (optionSide === 'PE' ? -0.5 : 0.5)}
              emaPeriod={config.emaPeriod}
              entryPrice={entry}
              stopLoss={sl}
              targetPrice={target}
              activePremium={activeOption?.premium ?? 0}
              usingCustomPremium={activeOption?.usingCustomPremium ?? false}
              source={activeOption?.source ?? 'bs_estimate'}
            />
          )}
        </div>

        <aside className="space-y-5">
          {/* Strategy Checklist */}
          <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Strategy Checklist
            </h2>
            <div className="space-y-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              <div className="pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">Step 1 · Sector &amp; Filter:</span>{' '}
                {snapshot.excludedReason
                  ? `Excluded (${snapshot.excludedReason})`
                  : `Eligible — moved ${snapshot.pctChangeAt0925 > 0 ? '+' : ''}${snapshot.pctChangeAt0925.toFixed(2)}% by 09:25 (within ±${config.maxMovePct}% cap).`}
              </div>
              <div className="pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">Step 2 · Lowest-Vol Signal:</span>{' '}
                {sig
                  ? `${effectiveBias === 'SHORT' ? 'Green' : 'Red'} bar at ${sig.candleTime} IST printed ${formatVolCompact(sig.candleVolume)} < ${formatVolCompact(sig.prevDayLowestVolume)} prior low.`
                  : 'Waiting for opposite-color candle with strictly lowest volume after 09:30 IST.'}
              </div>
              <div>
                <span className="font-semibold text-slate-900 dark:text-white">Step 3 · Exit Plan:</span>{' '}
                Option A: {snapshot.optionATimeExitNote}. Option B: {snapshot.optionBEmaExitNote}.
              </div>
            </div>
          </div>

          {/* Stock-Specific Event Timeline with Option Entry Price & Copy Strike */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {clean} Event Log ({snapshot.events.length})
                </h2>
                {isFno && atmStrike > 0 && (
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    ATM: {clean} {formatStrikeLabel(atmStrike)} {optionSide}
                  </div>
                )}
              </div>
              {isFno && atmStrike > 0 && (
                <button
                  type="button"
                  onClick={() => handleCopyEventStrike('header')}
                  className="min-h-[32px] inline-flex items-center gap-1 px-2.5 text-[11px] font-mono font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                >
                  {copiedEventKey === 'header' ? (
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copiedEventKey === 'header' ? 'Copied!' : 'Copy Strike'}
                </button>
              )}
            </div>
            <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {snapshot.events.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                  No signal events formed yet for {clean}.
                </div>
              ) : (
                [...snapshot.events].reverse().map((ev, i) => {
                  const rowKey = `${ev.time}-${i}`;
                  const showOptInfo = isFno && atmStrike > 0 && ev.type !== 'info';
                  const optInfo = showOptInfo
                    ? getEventOptionPrice(ev.type, ev.time, ev.message)
                    : null;
                  return (
                    <div key={rowKey} className="px-4 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                        <span
                          className={`font-semibold uppercase ${
                            ev.type === 'entry'
                              ? 'text-blue-700 dark:text-sky-400'
                              : ev.type === 'signal' || ev.type === 'trail'
                              ? 'text-amber-700 dark:text-amber-400'
                              : ev.type === 'sl'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {ev.type}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">{ev.time} IST</span>
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-snug">
                        {ev.message}
                      </p>
                      {showOptInfo && optInfo && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/60">
                          <span className="text-[11px] font-mono tabular-nums text-blue-800 dark:text-sky-300 font-semibold">
                            {optInfo.isEntryLike ? 'Opt Entry' : 'Opt Price'}:{' '}
                            {optInfo.isCustom ? '' : '~'}₹{optInfo.price.toFixed(2)}
                            <span className="font-normal text-slate-500 dark:text-slate-400">
                              {' '}
                              · {formatStrikeLabel(atmStrike)} {optionSide}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyEventStrike(rowKey)}
                            className="min-h-[28px] inline-flex items-center gap-1 px-2 text-[10px] font-mono font-semibold rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:border-blue-300 dark:hover:border-blue-700 transition-colors"
                            aria-label={`Copy ${brokerStrikeText} for broker`}
                          >
                            {copiedEventKey === rowKey ? (
                              <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3 h-3" aria-hidden="true" />
                            )}
                            {copiedEventKey === rowKey ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
