import { useEffect, useMemo, useState } from 'react';
import { Calculator, Check, Copy } from 'lucide-react';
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
  getEstimatedLotSize,
  getOptionCapitalMetrics,
} from '../lib/optionPricing';
import { MarketBias, TradeStatus } from '../types/strategy';

export interface ActiveOptionState {
  atmStrike: number;
  optionType: 'CE' | 'PE';
  premium: number;
  delta: number;
  ivPct: number;
  usingCustomPremium: boolean;
  source: 'fyers_live' | 'bs_estimate';
}

interface OptionCapitalCalculatorProps {
  ticker: string;
  spotPrice: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  equityQty: number;
  bias: MarketBias;
  isFno: boolean;
  status: TradeStatus;
  bookedHalf: boolean;
  realizedPnl: number;
  qtyInitial: number;
  qtyRemaining: number;
  onOptionStateChange?: (state: ActiveOptionState) => void;
}

export function OptionCapitalCalculator({
  ticker,
  spotPrice,
  entryPrice,
  stopLoss,
  targetPrice,
  equityQty,
  bias,
  isFno,
  status,
  bookedHalf,
  realizedPnl,
  qtyInitial,
  qtyRemaining,
  onOptionStateChange,
}: OptionCapitalCalculatorProps) {
  const defaultOptionType: 'CE' | 'PE' = bias === 'SHORT' ? 'PE' : 'CE';
  const atmStrike = useMemo(
    () => computeAtmStrike(ticker, entryPrice > 0 ? entryPrice : spotPrice),
    [ticker, entryPrice, spotPrice]
  );

  const [optionType, setOptionType] = useState<'CE' | 'PE'>(defaultOptionType);
  const [lots, setLots] = useState<string>('1');
  const staticLotSize = useMemo(
    () => getEstimatedLotSize(ticker, entryPrice > 0 ? entryPrice : spotPrice),
    [ticker, entryPrice, spotPrice]
  );
  const [ivPct, setIvPct] = useState<number>(30);
  const [customPremium, setCustomPremium] = useState<string>('');
  const [serverQuote, setServerQuote] = useState<{
    premium: number;
    delta: number;
    dteDays: number;
    expiryDate: string;
    ivPct: number;
    lotSize?: number;
    source: 'fyers_live' | 'bs_estimate';
    feed?: 'fyers_quotes' | 'options_chain' | 'bs_estimate';
    bid?: number;
    ask?: number;
    ageSec?: number | null;
    isFresh?: boolean;
    staleReason?: string;
  } | null>(null);
  const lotSize = serverQuote?.lotSize && serverQuote.lotSize > 0 ? serverQuote.lotSize : staticLotSize;
  const [copiedContract, setCopiedContract] = useState(false);

  // Sync side and reset user lot/LTP overrides only when switching stocks or bias flips
  useEffect(() => {
    setOptionType(defaultOptionType);
    setCustomPremium('');
    setLots('1');
    setServerQuote(null);
  }, [ticker, defaultOptionType]);

  // Query backend /api/options/quote for the auto-selected ATM strike and refresh every 3s while visible
  useEffect(() => {
    if (!isFno || spotPrice <= 0 || atmStrike <= 0) return;
    let cancelled = false;
    const params = new URLSearchParams({
      ticker,
      spot: String(spotPrice),
      strike: String(atmStrike),
      type: optionType,
      iv: String(ivPct),
    });

    const loadQuote = () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      fetch(`/api/options/quote?${params.toString()}`, { credentials: 'include' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!cancelled && j?.ok && typeof j.premium === 'number') {
            setServerQuote({
              premium: j.premium,
              delta: j.delta,
              dteDays: j.dteDays,
              expiryDate: j.expiryDate,
              ivPct: j.ivPct,
              lotSize: typeof j.lotSize === 'number' && j.lotSize > 0 ? j.lotSize : undefined,
              source: j.source === 'fyers_live' ? 'fyers_live' : 'bs_estimate',
              feed:
                j.feed === 'fyers_quotes' || j.feed === 'options_chain' || j.feed === 'bs_estimate'
                  ? j.feed
                  : undefined,
              bid: typeof j.bid === 'number' && j.bid > 0 ? j.bid : undefined,
              ask: typeof j.ask === 'number' && j.ask > 0 ? j.ask : undefined,
              ageSec: typeof j.ageSec === 'number' ? j.ageSec : null,
              isFresh: typeof j.isFresh === 'boolean' ? j.isFresh : undefined,
              staleReason: typeof j.staleReason === 'string' ? j.staleReason : undefined,
            });
          }
        })
        .catch(() => {
          // Silent fallback to local Black-Scholes estimator below
        });
    };

    loadQuote();
    const timer = window.setInterval(loadQuote, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isFno, ticker, spotPrice, atmStrike, optionType, ivPct]);

  const localEstimate = useMemo(
    () => estimateBlackScholesOption(spotPrice, atmStrike, optionType, ivPct / 100),
    [spotPrice, atmStrike, optionType, ivPct]
  );

  const activeEstimate = serverQuote ?? localEstimate;
  const parsedCustom = customPremium.trim() === '' ? NaN : Number(customPremium);
  const usingCustomPremium = Number.isFinite(parsedCustom) && parsedCustom > 0;
  const activePremium = usingCustomPremium ? parsedCustom : activeEstimate.premium;

  useEffect(() => {
    if (!isFno || !onOptionStateChange) return;
    onOptionStateChange({
      atmStrike,
      optionType,
      premium: activePremium,
      delta: activeEstimate.delta,
      ivPct,
      usingCustomPremium,
      source: activeEstimate.source,
    });
  }, [
    isFno,
    onOptionStateChange,
    atmStrike,
    optionType,
    activePremium,
    activeEstimate.delta,
    activeEstimate.source,
    ivPct,
    usingCustomPremium,
  ]);

  const equityMetrics = useMemo(
    () => getEquityCapitalMetrics(entryPrice, stopLoss, targetPrice, equityQty),
    [entryPrice, stopLoss, targetPrice, equityQty]
  );

  const parsedLots = Number.parseInt(lots, 10);
  const safeLots =
    Number.isFinite(parsedLots) && parsedLots >= 1 ? Math.min(50, parsedLots) : 1;

  const optionMetrics = useMemo(
    () =>
      getOptionCapitalMetrics({
        premium: activePremium,
        delta: activeEstimate.delta,
        lotSize,
        lots: safeLots,
        stockSlPoints: equityMetrics.slPoints,
        stockTargetPoints: equityMetrics.targetPoints,
      }),
    [activePremium, activeEstimate.delta, lotSize, safeLots, equityMetrics.slPoints, equityMetrics.targetPoints]
  );

  const isLong = bias === 'LONG';
  const eqTarget1Price = isLong
    ? entryPrice + equityMetrics.target1Points
    : Math.max(0.05, entryPrice - equityMetrics.target1Points);
  const eqTarget2Price = isLong
    ? entryPrice + equityMetrics.targetPoints
    : Math.max(0.05, entryPrice - equityMetrics.targetPoints);

  // Actual booked amount (equity) & estimated equivalent booked amount (option)
  const bookedEquityPct =
    equityMetrics.marginCapital > 0 ? (realizedPnl / equityMetrics.marginCapital) * 100 : 0;
  const bookedQtyCount = bookedHalf ? Math.max(0, qtyInitial - qtyRemaining) : 0;
  const isClosedSl = status === 'SL HIT' || status === 'LOCKED (MAX SL)';
  const isClosedExit = status === 'EXITED (TIME)' || status === 'EXITED (EMA10)';

  const optionBookedAmt = useMemo(() => {
    if (bookedHalf) return optionMetrics.estHalfBookAmt;
    if (isClosedSl) return -optionMetrics.estLossAmt;
    if (isClosedExit && equityMetrics.lossAmt > 0) {
      const rMultiple = realizedPnl / equityMetrics.lossAmt;
      return rMultiple * optionMetrics.estLossAmt;
    }
    return 0;
  }, [bookedHalf, isClosedSl, isClosedExit, realizedPnl, equityMetrics.lossAmt, optionMetrics.estHalfBookAmt, optionMetrics.estLossAmt]);

  const optionBookedPct =
    optionMetrics.capitalRequired > 0 ? (optionBookedAmt / optionMetrics.capitalRequired) * 100 : 0;

  const optionLabel = formatOptionCopyText(ticker, atmStrike, optionType);
  const handleCopyContract = async () => {
    await copyToClipboard(optionLabel);
    setCopiedContract(true);
    window.setTimeout(() => setCopiedContract(false), 1400);
  };

  return (
    <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 text-blue-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            {isFno
              ? 'Option Price, Capital, Targets & SL Breakdown'
              : 'Capital, Targets & SL Breakdown (Intraday Equity)'}
          </h2>
        </div>
        {isFno && (
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {usingCustomPremium
              ? 'Using your entered LTP'
              : activeEstimate.source === 'fyers_live'
              ? `Live Option LTP · Exp ${activeEstimate.expiryDate}`
              : `Est. Black-Scholes (${activeEstimate.dteDays}d to exp ${activeEstimate.expiryDate})`}
          </span>
        )}
      </div>

      {/* Equity Intraday P&L Breakdown: Capital, Target 1, Target 2, Booked, SL Hit */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            {isFno
              ? `Equity Intraday Plan (${equityMetrics.qty} qty · 5x MIS Margin ${formatInr(equityMetrics.marginCapital)})`
              : `Stock Intraday Plan (${equityMetrics.qty} qty · 5x MIS Margin ${formatInr(equityMetrics.marginCapital)})`}
          </div>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Full value: {formatInr(equityMetrics.fullCapital)}
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/15 border border-emerald-200/70 dark:border-emerald-900/50 space-y-0.5">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              Target 1 (1:1 R:R)
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              +{formatInr(equityMetrics.target1ProfitAmt)}{' '}
              <span className="text-xs">(+{formatPct(equityMetrics.target1PctOnMargin)})</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              At ₹{eqTarget1Price.toFixed(2)} (+{formatPct(equityMetrics.stockTarget1MovePct)} move)
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 space-y-0.5">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              Target 2 (1:2 R:R · Full)
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              +{formatInr(equityMetrics.profitAmt)}{' '}
              <span className="text-xs">(+{formatPct(equityMetrics.profitPctOnMargin)})</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              At ₹{eqTarget2Price.toFixed(2)} · 50% = +{formatInr(equityMetrics.halfBookProfitAmt)}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/80 dark:border-blue-900/60 space-y-0.5">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              Booked So Far
            </div>
            <div
              className={`text-base font-bold font-mono tabular-nums ${
                realizedPnl > 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : realizedPnl < 0
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {realizedPnl > 0 ? '+' : ''}
              {formatInr(realizedPnl)}{' '}
              <span className="text-xs">
                ({realizedPnl > 0 ? '+' : ''}
                {formatPct(bookedEquityPct)})
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {bookedHalf
                ? `50% (${bookedQtyCount} qty) booked · Rest SL Cost`
                : isClosedSl
                ? 'Stopped out at SL'
                : isClosedExit
                ? `Closed (${status})`
                : `At T2 book 50% (+${formatInr(equityMetrics.halfBookProfitAmt)})`}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-200/80 dark:border-red-900/50 space-y-0.5">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              If SL Hit
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
              -{formatInr(equityMetrics.lossAmt)}{' '}
              <span className="text-xs">(-{formatPct(equityMetrics.lossPctOnMargin)})</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {bookedHalf
                ? 'Remaining SL at Cost (₹0)'
                : `At ₹${stopLoss.toFixed(2)} (-${formatPct(equityMetrics.stockSlMovePct)} move)`}
            </div>
          </div>
        </div>
      </div>

      {/* F&O Option Buying Calculator (Auto ATM Strike — distinct color card) */}
      {isFno && (
        <div className="p-4 sm:p-5 rounded-2xl bg-indigo-50/75 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-800/70 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Option Buying Calculator ·{' '}
              <span className="font-mono font-bold text-blue-800 dark:text-sky-300">
                {cleanTickerName(ticker)} {formatStrikeLabel(atmStrike)} {optionType}
              </span>
              <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                {' '}
                · ATM · Δ {activeEstimate.delta.toFixed(2)}
              </span>
            </div>

            <button
              type="button"
              onClick={handleCopyContract}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-mono font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
            >
              {copiedContract ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedContract ? 'Copied Strike!' : `Copy ${optionLabel}`}
            </button>
          </div>

          {/* Clean Controls (Strike filter removed — locked to ATM) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
            <div className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">Side</span>
              <div className="grid grid-cols-2 gap-1 p-0.5 min-h-[38px] rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700">
                {(['CE', 'PE'] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setOptionType(side)}
                    className={`font-mono font-bold rounded-md transition-colors ${
                      optionType === side
                        ? side === 'CE'
                          ? 'bg-emerald-700 text-white'
                          : 'bg-red-700 text-white'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {side}
                  </button>
                ))}
              </div>
            </div>

            <label className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                Option Price (₹)
              </span>
              <input
                type="number"
                step="0.05"
                min="0.05"
                placeholder={activeEstimate.premium.toFixed(2)}
                value={customPremium}
                onChange={(e) => setCustomPremium(e.target.value)}
                className="w-full min-h-[38px] px-2 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
            </label>

            <div className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                Lot Size (Fixed)
              </span>
              <div
                aria-label={`Fixed lot size ${lotSize}`}
                className="w-full min-h-[38px] px-2.5 flex items-center font-mono tabular-nums bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 select-none"
              >
                {lotSize} qty
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="calc-lots" className="block text-[10px] text-slate-500 dark:text-slate-400">
                Lots
              </label>
              <div className="flex items-stretch">
                <button
                  type="button"
                  aria-label="Decrease lots"
                  onClick={() => setLots(String(Math.max(1, safeLots - 1)))}
                  className="min-w-[32px] min-h-[38px] inline-flex items-center justify-center rounded-l-lg border border-r-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-mono text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  −
                </button>
                <input
                  id="calc-lots"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={lots}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D+/g, '');
                    if (digits === '') {
                      setLots('');
                      return;
                    }
                    const n = Number.parseInt(digits, 10);
                    setLots(String(Math.min(50, n)));
                  }}
                  onBlur={() => {
                    if (!lots || Number.parseInt(lots, 10) < 1) setLots('1');
                    else setLots(String(Math.min(50, Number.parseInt(lots, 10))));
                  }}
                  className="w-full min-w-0 min-h-[38px] px-1.5 text-center font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                />
                <button
                  type="button"
                  aria-label="Increase lots"
                  onClick={() => setLots(String(Math.min(50, safeLots + 1)))}
                  className="min-w-[32px] min-h-[38px] inline-flex items-center justify-center rounded-r-lg border border-l-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-mono text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  +
                </button>
              </div>
            </div>

            <label className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">Est. IV (%)</span>
              <input
                type="number"
                min={8}
                max={120}
                value={ivPct}
                onChange={(e) => setIvPct(Math.max(8, Math.min(120, Number(e.target.value) || 30)))}
                className="w-full min-h-[38px] px-2 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
            </label>
          </div>

          {/* Option Entry & Capital Summary Strip */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/60 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                {usingCustomPremium ? 'Entered Option Entry Price' : 'Est. Option Entry Price'}
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-blue-800 dark:text-sky-300">
                ₹{optionMetrics.premium.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {optionMetrics.lots} lot × {optionMetrics.lotSize} = {optionMetrics.totalOptionQty} qty
              </div>
              {serverQuote && (
                <div
                  className={`text-[10px] font-mono tabular-nums pt-0.5 ${
                    serverQuote.source === 'fyers_live' && serverQuote.isFresh !== false
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {serverQuote.source === 'fyers_live'
                    ? serverQuote.isFresh === false
                      ? serverQuote.staleReason || 'Stale quote'
                      : `Fyers Live${serverQuote.ageSec !== null && serverQuote.ageSec !== undefined ? ` · ${serverQuote.ageSec}s ago` : ''}`
                    : serverQuote.staleReason || 'Est. BS (connect Fyers)'}
                  {serverQuote.bid !== undefined && serverQuote.ask !== undefined
                    ? ` · Bid ₹${serverQuote.bid.toFixed(2)} / Ask ₹${serverQuote.ask.toFixed(2)}`
                    : ''}
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/60 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Option Capital Required
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {formatInr(optionMetrics.capitalRequired)}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                100% upfront premium paid
              </div>
            </div>
          </div>

          {/* Option Targets, Booked & SL Hit Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/15 border border-emerald-200/70 dark:border-emerald-900/50 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Target 1 (1:1 Opt Profit)
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                +{formatInr(optionMetrics.estT1ProfitAmt)}{' '}
                <span className="text-xs">(+{formatPct(optionMetrics.estT1ProfitPct)})</span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Opt T1 ₹{optionMetrics.estOptT1Price.toFixed(2)} (+₹{optionMetrics.estOptT1Pts.toFixed(2)})
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Target 2 (1:2 Opt Profit)
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                +{formatInr(optionMetrics.estProfitAmt)}{' '}
                <span className="text-xs">(+{formatPct(optionMetrics.estProfitPct)})</span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Opt T2 ₹{optionMetrics.estOptTgtPrice.toFixed(2)} · 50% = +{formatInr(optionMetrics.estHalfBookAmt)}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/80 dark:border-blue-900/60 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Opt Booked So Far (Est.)
              </div>
              <div
                className={`text-base font-bold font-mono tabular-nums ${
                  optionBookedAmt > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : optionBookedAmt < 0
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {optionBookedAmt > 0 ? '+' : ''}
                {formatInr(optionBookedAmt)}{' '}
                <span className="text-xs">
                  ({optionBookedAmt > 0 ? '+' : ''}
                  {formatPct(optionBookedPct)})
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {bookedHalf
                  ? '50% booked at T2 · Rest SL Cost'
                  : isClosedSl
                  ? 'Est. loss booked at SL'
                  : isClosedExit
                  ? `Est. closed (${status})`
                  : `At T2 book 50% (+${formatInr(optionMetrics.estHalfBookAmt)})`}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-200/80 dark:border-red-900/50 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                If SL Hit (Option)
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
                -{formatInr(optionMetrics.estLossAmt)}{' '}
                <span className="text-xs">(-{formatPct(optionMetrics.estLossPct)})</span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Opt SL ₹{optionMetrics.estOptSlPrice.toFixed(2)} (-₹{optionMetrics.estOptSlPts.toFixed(2)})
              </div>
            </div>
          </div>

          {!usingCustomPremium && activeEstimate.source !== 'fyers_live' && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Live NSE option chain is blocked without a broker feed, so this premium uses Black-Scholes from live spot (₹{spotPrice.toFixed(2)}). Paste your broker&apos;s exact option LTP in <strong>Option Price (₹)</strong> to update exact capital required, targets, and SL amounts.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
