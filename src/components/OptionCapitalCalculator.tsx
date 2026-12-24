import { useEffect, useMemo, useState } from 'react';
import { Calculator, Check, Copy } from 'lucide-react';
import {
  cleanTickerName,
  copyToClipboard,
  formatOptionCopyText,
  formatStrikeLabel,
  getStrikeChoices,
} from '../lib/atmStrike';
import {
  estimateBlackScholesOption,
  formatInr,
  formatPct,
  getEquityCapitalMetrics,
  getEstimatedLotSize,
  getOptionCapitalMetrics,
} from '../lib/optionPricing';
import { MarketBias } from '../types/strategy';

interface OptionCapitalCalculatorProps {
  ticker: string;
  spotPrice: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  equityQty: number;
  bias: MarketBias;
  isFno: boolean;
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
}: OptionCapitalCalculatorProps) {
  const choices = useMemo(
    () => getStrikeChoices(ticker, spotPrice, bias),
    [ticker, spotPrice, bias]
  );

  const [selectedStrike, setSelectedStrike] = useState<number>(choices.atm);
  const [optionType, setOptionType] = useState<'CE' | 'PE'>(choices.defaultOptionType);
  const [lots, setLots] = useState<number>(1);
  const [lotSize, setLotSize] = useState<number>(() => getEstimatedLotSize(ticker, spotPrice));
  const [ivPct, setIvPct] = useState<number>(30);
  const [customPremium, setCustomPremium] = useState<string>('');
  const [serverQuote, setServerQuote] = useState<{
    premium: number;
    delta: number;
    dteDays: number;
    expiryDate: string;
    ivPct: number;
    source: 'fyers_live' | 'bs_estimate';
  } | null>(null);
  const [copiedContract, setCopiedContract] = useState(false);

  // Sync strike/side when switching stocks or when bias flips
  useEffect(() => {
    setSelectedStrike(choices.atm);
    setOptionType(choices.defaultOptionType);
    setLotSize(getEstimatedLotSize(ticker, spotPrice));
    setCustomPremium('');
    setLots(1);
    setServerQuote(null);
  }, [ticker, choices.atm, choices.defaultOptionType, spotPrice]);

  // Query backend /api/options/quote (returns live Fyers premium when configured, or Black-Scholes estimate from live spot)
  useEffect(() => {
    if (!isFno || spotPrice <= 0 || selectedStrike <= 0) return;
    let cancelled = false;
    const params = new URLSearchParams({
      ticker,
      spot: String(spotPrice),
      strike: String(selectedStrike),
      type: optionType,
      iv: String(ivPct),
    });
    fetch(`/api/options/quote?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j?.ok && typeof j.premium === 'number') {
          setServerQuote({
            premium: j.premium,
            delta: j.delta,
            dteDays: j.dteDays,
            expiryDate: j.expiryDate,
            ivPct: j.ivPct,
            source: j.source === 'fyers_live' ? 'fyers_live' : 'bs_estimate',
          });
        }
      })
      .catch(() => {
        // Silent fallback to local Black-Scholes estimator below
      });
    return () => {
      cancelled = true;
    };
  }, [isFno, ticker, spotPrice, selectedStrike, optionType, ivPct]);

  const localEstimate = useMemo(
    () => estimateBlackScholesOption(spotPrice, selectedStrike, optionType, ivPct / 100),
    [spotPrice, selectedStrike, optionType, ivPct]
  );

  const activeEstimate = serverQuote ?? localEstimate;
  const parsedCustom = customPremium.trim() === '' ? NaN : Number(customPremium);
  const usingCustomPremium = Number.isFinite(parsedCustom) && parsedCustom > 0;
  const activePremium = usingCustomPremium ? parsedCustom : activeEstimate.premium;

  const equityMetrics = useMemo(
    () => getEquityCapitalMetrics(entryPrice, stopLoss, targetPrice, equityQty),
    [entryPrice, stopLoss, targetPrice, equityQty]
  );

  const optionMetrics = useMemo(
    () =>
      getOptionCapitalMetrics({
        premium: activePremium,
        delta: activeEstimate.delta,
        lotSize,
        lots,
        stockSlPoints: equityMetrics.slPoints,
        stockTargetPoints: equityMetrics.targetPoints,
      }),
    [activePremium, activeEstimate.delta, lotSize, lots, equityMetrics.slPoints, equityMetrics.targetPoints]
  );

  const optionLabel = formatOptionCopyText(ticker, selectedStrike, optionType);
  const handleCopyContract = async () => {
    await copyToClipboard(optionLabel);
    setCopiedContract(true);
    window.setTimeout(() => setCopiedContract(false), 1400);
  };

  return (
    <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 text-blue-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            {isFno
              ? 'Option Price, Capital Required & % Returns'
              : 'Capital Required & % Returns (Intraday Equity)'}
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

      {/* Equity Intraday Capital & % Row (shown for both Cash and F&O comparison) */}
      <div className="space-y-2">
        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
          {isFno
            ? `Equity Futures/Cash Trade (${equityMetrics.qty} qty · 5x MIS Intraday)`
            : `Stock Intraday Trade (${equityMetrics.qty} qty · 5x MIS Intraday)`}
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-0.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Capital Required (5x Margin)
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatInr(equityMetrics.marginCapital)}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Full value: {formatInr(equityMetrics.fullCapital)}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-0.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Max Loss at SL
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
              -{formatInr(equityMetrics.lossAmt)}{' '}
              <span className="text-xs">
                (-{formatPct(equityMetrics.lossPctOnMargin)})
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              On full: -{formatPct(equityMetrics.lossPctOnFull)} · Move -{formatPct(equityMetrics.stockSlMovePct)}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-0.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Profit at 1:2 Target (Full)
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              +{formatInr(equityMetrics.profitAmt)}{' '}
              <span className="text-xs">
                (+{formatPct(equityMetrics.profitPctOnMargin)})
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              On full: +{formatPct(equityMetrics.profitPctOnFull)} · Move +{formatPct(equityMetrics.stockTargetMovePct)}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 space-y-0.5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              50% Booked at 1:2
            </div>
            <div className="text-base font-bold font-mono tabular-nums text-blue-700 dark:text-sky-400">
              +{formatInr(equityMetrics.halfBookProfitAmt)}{' '}
              <span className="text-xs">
                (+{formatPct(equityMetrics.halfBookPctOnMargin)})
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Rest 50% SL moves to Cost (0%)
            </div>
          </div>
        </div>
      </div>

      {/* F&O Option Buying Price, Lot Capital & % Return Section */}
      {isFno && (
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
              Option Buying Calculator ({cleanTickerName(ticker)} {formatStrikeLabel(selectedStrike)} {optionType} · Δ {activeEstimate.delta.toFixed(2)})
            </div>

            <button
              type="button"
              onClick={handleCopyContract}
              className="min-h-[32px] inline-flex items-center gap-1 px-2.5 text-[11px] font-mono font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
            >
              {copiedContract ? (
                <Check className="w-3 h-3" aria-hidden="true" />
              ) : (
                <Copy className="w-3 h-3" aria-hidden="true" />
              )}
              {copiedContract ? 'Copied!' : `Copy ${optionLabel}`}
            </button>
          </div>

          {/* Interactive Controls: Strike, CE/PE, Broker LTP Override, Lot Size, Lots, IV */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">Strike</span>
              <select
                value={selectedStrike}
                onChange={(e) => setSelectedStrike(Number(e.target.value))}
                className="w-full min-h-[38px] px-2 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              >
                {choices.strikes.map((st) => (
                  <option key={st} value={st}>
                    {formatStrikeLabel(st)}
                    {st === choices.atm ? ' ATM' : ''}
                  </option>
                ))}
              </select>
            </label>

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

            <label className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">Lot Size</span>
              <input
                type="number"
                min={1}
                value={lotSize}
                onChange={(e) => setLotSize(Math.max(1, Number(e.target.value) || 1))}
                className="w-full min-h-[38px] px-2 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[10px] text-slate-500 dark:text-slate-400">Lots</span>
              <input
                type="number"
                min={1}
                max={50}
                value={lots}
                onChange={(e) => setLots(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                className="w-full min-h-[38px] px-2 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
            </label>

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

          {/* Option Output Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/60 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                {usingCustomPremium ? 'Entered Option Price' : 'Est. Option Price'}
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-blue-800 dark:text-sky-300">
                ₹{optionMetrics.premium.toFixed(2)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {optionMetrics.lots} lot × {optionMetrics.lotSize} = {optionMetrics.totalOptionQty} qty
              </div>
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

            <div className="p-3.5 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-200/80 dark:border-red-900/50 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Est. Option Loss at SL
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
                -{formatInr(optionMetrics.estLossAmt)}{' '}
                <span className="text-xs">
                  (-{formatPct(optionMetrics.estLossPct)})
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Opt SL ₹{optionMetrics.estOptSlPrice.toFixed(2)} (-₹{optionMetrics.estOptSlPts.toFixed(2)})
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50 space-y-0.5">
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Est. Option Profit (1:2)
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                +{formatInr(optionMetrics.estProfitAmt)}{' '}
                <span className="text-xs">
                  (+{formatPct(optionMetrics.estProfitPct)})
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Opt Tgt ₹{optionMetrics.estOptTgtPrice.toFixed(2)} (+₹{optionMetrics.estOptTgtPts.toFixed(2)})
              </div>
            </div>
          </div>

          {!usingCustomPremium && activeEstimate.source !== 'fyers_live' && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Live NSE option chain is blocked without a broker feed, so this premium uses Black-Scholes from the live spot price (₹{spotPrice.toFixed(2)}). Paste your broker&apos;s exact option LTP in <strong>Option Price (₹)</strong> to calculate exact capital required and % return.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
