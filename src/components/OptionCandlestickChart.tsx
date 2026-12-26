import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  cleanTickerName,
  copyToClipboard,
  formatOptionCopyText,
  formatStrikeLabel,
} from '../lib/atmStrike';
import { estimateBlackScholesOption, formatPct } from '../lib/optionPricing';
import { TradeSnapshot } from '../types/strategy';

interface OptionCandlestickChartProps {
  snapshot: TradeSnapshot;
  ticker: string;
  atmStrike: number;
  optionType: 'CE' | 'PE';
  ivPct: number;
  delta: number;
  emaPeriod: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  activePremium: number;
  usingCustomPremium: boolean;
  source: 'fyers_live' | 'bs_estimate';
}

interface DerivedOptionCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  ema: number | null;
  isNoiseWindow: boolean;
  isSignalCandle: boolean;
  spotClose: number;
  event?: string;
}

export function OptionCandlestickChart({
  snapshot,
  ticker,
  atmStrike,
  optionType,
  ivPct,
  delta,
  emaPeriod,
  entryPrice,
  stopLoss,
  targetPrice,
  activePremium,
  usingCustomPremium,
  source,
}: OptionCandlestickChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const spotCandles = snapshot.evaluatedCandles;
  const totalSlots = Math.max(spotCandles.length, 40);
  const clean = cleanTickerName(ticker);
  const contractLabel = formatOptionCopyText(ticker, atmStrike, optionType);

  const derived = useMemo(() => {
    if (spotCandles.length === 0 || atmStrike <= 0) {
      return {
        candles: [] as DerivedOptionCandle[],
        optEntry: 0,
        optSl: 0,
        optT1: 0,
        optT2: 0,
        dayHigh: 0,
        dayLow: 0,
        dayChangePct: 0,
      };
    }

    const sigma = ivPct / 100;
    const rawBsAtSpot = (spot: number) =>
      estimateBlackScholesOption(Math.max(0.05, spot), atmStrike, optionType, sigma).premium;

    const latestSpot = spotCandles[spotCandles.length - 1].close;
    const rawLatest = rawBsAtSpot(latestSpot);
    const shouldAnchor = usingCustomPremium || source === 'fyers_live';
    const offset = shouldAnchor && activePremium > 0 ? activePremium - rawLatest : 0;

    const toOpt = (spot: number) =>
      Math.max(0.05, Number((rawBsAtSpot(spot) + offset).toFixed(2)));

    const k = 2 / (Math.max(2, emaPeriod) + 1);
    let emaPrev: number | null = null;
    let dayHigh = -Infinity;
    let dayLow = Infinity;

    const candles: DerivedOptionCandle[] = spotCandles.map((c) => {
      const open = toOpt(c.open);
      const close = toOpt(c.close);
      const optFromHigh = toOpt(c.high);
      const optFromLow = toOpt(c.low);
      // For PE options, spot low maps to option high and vice versa
      const high = Math.max(open, close, optFromHigh, optFromLow);
      const low = Math.min(open, close, optFromHigh, optFromLow);

      emaPrev = emaPrev === null ? close : close * k + emaPrev * (1 - k);
      if (high > dayHigh) dayHigh = high;
      if (low < dayLow) dayLow = low;

      return {
        time: c.time,
        open,
        high,
        low,
        close,
        ema: Number(emaPrev.toFixed(2)),
        isNoiseWindow: c.isNoiseWindow,
        isSignalCandle: c.isSignalCandle,
        spotClose: c.close,
        event: c.event,
      };
    });

    const slPoints = Math.abs(entryPrice - stopLoss);
    const targetPoints = Math.abs(targetPrice - entryPrice);
    const t1Dist = slPoints > 0 ? slPoints : targetPoints * 0.5;
    const isUnderlyingLong = targetPrice >= entryPrice;
    const t1Spot = isUnderlyingLong ? entryPrice + t1Dist : Math.max(0.05, entryPrice - t1Dist);

    const firstOpen = candles[0]?.open ?? 0.05;
    const lastClose = candles[candles.length - 1]?.close ?? firstOpen;
    const dayChangePct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;

    return {
      candles,
      optEntry: toOpt(entryPrice),
      optSl: toOpt(stopLoss),
      optT1: toOpt(t1Spot),
      optT2: toOpt(targetPrice),
      dayHigh: Number.isFinite(dayHigh) ? dayHigh : lastClose,
      dayLow: Number.isFinite(dayLow) ? dayLow : lastClose,
      dayChangePct,
    };
  }, [
    spotCandles,
    atmStrike,
    optionType,
    ivPct,
    emaPeriod,
    entryPrice,
    stopLoss,
    targetPrice,
    activePremium,
    usingCustomPremium,
    source,
  ]);

  const layout = useMemo(() => {
    const W = 980;
    const H = 310;
    const padLeft = 58;
    const padRight = 76;
    const padTop = 24;
    const priceHeight = 250;
    const chartW = W - padLeft - padRight;

    const values: number[] = [];
    derived.candles.forEach((c) => {
      values.push(c.high, c.low);
      if (c.ema !== null) values.push(c.ema);
    });
    if (snapshot.status !== 'EXCLUDED') {
      if (derived.optEntry > 0) values.push(derived.optEntry);
      if (derived.optSl > 0) values.push(derived.optSl);
      if (derived.optT1 > 0) values.push(derived.optT1);
      if (derived.optT2 > 0) values.push(derived.optT2);
    }

    const rawMin = values.length ? Math.min(...values) : 1;
    const rawMax = values.length ? Math.max(...values) : 10;
    const span = Math.max(rawMax - rawMin, rawMax * 0.08, 1);
    const minP = Math.max(0.05, rawMin - span * 0.12);
    const maxP = rawMax + span * 0.12;

    const xOf = (idx: number) => padLeft + ((idx + 0.5) / totalSlots) * chartW;
    const barW = Math.max(3, Math.min(11, (chartW / totalSlots) * 0.62));
    const yPrice = (p: number) => padTop + ((maxP - p) / (maxP - minP)) * priceHeight;

    return { W, H, padLeft, padRight, padTop, priceHeight, chartW, minP, maxP, xOf, barW, yPrice };
  }, [derived, snapshot.status, totalSlots]);

  const emaPath = useMemo(() => {
    const pts: string[] = [];
    derived.candles.forEach((c, idx) => {
      if (c.ema === null) return;
      pts.push(
        `${idx === 0 ? 'M' : 'L'} ${layout.xOf(idx).toFixed(1)} ${layout.yPrice(c.ema).toFixed(1)}`
      );
    });
    return pts.join(' ');
  }, [derived.candles, layout]);

  const priceTicks = useMemo(() => {
    const steps = 5;
    const arr: number[] = [];
    for (let i = 0; i <= steps; i++) {
      arr.push(layout.minP + ((layout.maxP - layout.minP) * i) / steps);
    }
    return arr;
  }, [layout.minP, layout.maxP]);

  const levelLines = useMemo(() => {
    if (snapshot.status === 'EXCLUDED' || derived.optEntry <= 0) return [];
    const items: { label: string; price: number; color: string; dash: string }[] = [
      {
        label: 'Opt Entry',
        price: derived.optEntry,
        color: '#2563EB',
        dash: snapshot.entryPrice ? '' : '4 3',
      },
      {
        label: snapshot.bookedHalf ? 'Opt Cost' : 'Opt SL',
        price: derived.optSl,
        color: snapshot.bookedHalf ? '#64748B' : '#DC2626',
        dash: '4 3',
      },
      {
        label: 'Opt T1',
        price: derived.optT1,
        color: '#0D9488',
        dash: '3 3',
      },
      {
        label: 'Opt T2',
        price: derived.optT2,
        color: '#16A34A',
        dash: '5 3',
      },
    ];
    return items;
  }, [derived, snapshot.status, snapshot.entryPrice, snapshot.bookedHalf]);

  const handleCopy = async () => {
    await copyToClipboard(contractLabel);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  if (derived.candles.length === 0 || atmStrike <= 0) {
    return null;
  }

  const hovered =
    hoverIdx !== null && derived.candles[hoverIdx]
      ? derived.candles[hoverIdx]
      : derived.candles[derived.candles.length - 1];
  const vsEntryPct =
    derived.optEntry > 0 ? ((hovered.close - derived.optEntry) / derived.optEntry) * 100 : 0;
  const dayRangePct =
    derived.dayLow > 0 ? ((derived.dayHigh - derived.dayLow) / derived.dayLow) * 100 : 0;
  const noiseEndX = layout.xOf(Math.min(2, totalSlots - 1)) + layout.barW * 0.7;

  return (
    <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              5-Minute Option Chart · {clean} {formatStrikeLabel(atmStrike)} {optionType} (ATM)
            </h2>
            <span
              className={`text-xs font-mono font-semibold tabular-nums ${
                derived.dayChangePct >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {formatPct(derived.dayChangePct, 2, true)} today
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {usingCustomPremium
              ? `Anchored to your broker LTP (₹${activePremium.toFixed(2)}) · Δ ${delta.toFixed(2)} · Curve derived from real 5m spot candles`
              : source === 'fyers_live'
              ? `Anchored to live Fyers LTP (₹${activePremium.toFixed(2)}) · Δ ${delta.toFixed(2)} · Curve derived from real 5m spot candles`
              : `Derived from real 5m spot candles via Black-Scholes (IV ${ivPct}%, Δ ${delta.toFixed(2)}) · Connect Fyers for exchange option candles`}
          </p>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-[11px] font-mono font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors shrink-0"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {copied ? 'Copied!' : `Copy ${contractLabel}`}
        </button>
      </div>

      {/* Live Readout Bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {hovered.time} IST
          </span>
          <span>O ₹{hovered.open.toFixed(2)}</span>
          <span>H ₹{hovered.high.toFixed(2)}</span>
          <span>L ₹{hovered.low.toFixed(2)}</span>
          <span
            className={
              hovered.close >= hovered.open
                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                : 'text-red-700 dark:text-red-400 font-semibold'
            }
          >
            C ₹{hovered.close.toFixed(2)}
          </span>
          <span
            className={
              vsEntryPct >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }
          >
            vs Entry {formatPct(vsEntryPct, 2, true)}
          </span>
          {hovered.ema !== null && (
            <span className="text-indigo-700 dark:text-indigo-400">
              EMA{emaPeriod} ₹{hovered.ema.toFixed(2)}
            </span>
          )}
          <span className="text-slate-500 dark:text-slate-400">
            Spot ₹{hovered.spotClose.toFixed(2)}
          </span>
        </div>
        {hovered.event && (
          <span className="text-blue-700 dark:text-sky-400 font-sans font-medium">
            {hovered.event}
          </span>
        )}
      </div>

      {/* Option Candlestick SVG */}
      <div className="w-full overflow-x-auto bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 rounded-md">
        <svg
          viewBox={`0 0 ${layout.W} ${layout.H}`}
          className="w-full min-w-[680px] h-auto block select-none"
          role="img"
          aria-label={`Derived 5-minute option candlestick chart for ${contractLabel}`}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Noise Window (09:15 - 09:30) */}
          <rect
            x={layout.padLeft}
            y={layout.padTop}
            width={Math.max(0, noiseEndX - layout.padLeft)}
            height={layout.priceHeight}
            className="fill-slate-100/90 dark:fill-slate-900/70"
          />
          <text
            x={layout.padLeft + 4}
            y={layout.padTop + 12}
            className="fill-slate-500 dark:fill-slate-500 text-[9px] font-sans"
          >
            09:15–09:30 noise
          </text>

          {/* Horizontal Price Gridlines */}
          {priceTicks.map((tick) => {
            const y = layout.yPrice(tick);
            return (
              <g key={tick}>
                <line
                  x1={layout.padLeft}
                  y1={y}
                  x2={layout.W - layout.padRight}
                  y2={y}
                  className="stroke-slate-100 dark:stroke-slate-800/70"
                  strokeWidth={1}
                />
                <text
                  x={layout.padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-500 dark:fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  ₹{tick.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Option Level Lines (Entry, SL, Target 1, Target 2) */}
          {levelLines.map((lv) => {
            const y = layout.yPrice(lv.price);
            if (y < layout.padTop - 4 || y > layout.padTop + layout.priceHeight + 4) return null;
            return (
              <g key={lv.label}>
                <line
                  x1={layout.padLeft}
                  y1={y}
                  x2={layout.W - layout.padRight}
                  y2={y}
                  stroke={lv.color}
                  strokeWidth={1.25}
                  strokeDasharray={lv.dash || undefined}
                  opacity={0.85}
                />
                <text
                  x={layout.W - layout.padRight + 6}
                  y={y + 3.5}
                  fill={lv.color}
                  className="text-[9.5px] font-mono font-medium tabular-nums"
                >
                  {lv.label}
                </text>
              </g>
            );
          })}

          {/* Option EMA Line */}
          {emaPath && (
            <path
              d={emaPath}
              fill="none"
              stroke="#6366F1"
              strokeWidth={1.6}
              opacity={0.9}
            />
          )}

          {/* Option Candlesticks */}
          {derived.candles.map((c, idx) => {
            const x = layout.xOf(idx);
            const isGreen = c.close >= c.open;
            const fillColor = c.isNoiseWindow
              ? isGreen
                ? '#94A3B8'
                : '#64748B'
              : isGreen
              ? '#16A34A'
              : '#DC2626';

            const bodyTop = layout.yPrice(Math.max(c.open, c.close));
            const bodyBottom = layout.yPrice(Math.min(c.open, c.close));
            const bodyH = Math.max(1.5, bodyBottom - bodyTop);
            const wickTop = layout.yPrice(c.high);
            const wickBot = layout.yPrice(c.low);

            return (
              <g
                key={c.time}
                onMouseEnter={() => setHoverIdx(idx)}
                className="cursor-crosshair"
              >
                <rect
                  x={x - layout.barW * 0.8}
                  y={layout.padTop}
                  width={layout.barW * 1.6}
                  height={layout.priceHeight}
                  fill="transparent"
                />

                {c.isSignalCandle && (
                  <rect
                    x={x - layout.barW * 0.72}
                    y={layout.padTop}
                    width={layout.barW * 1.44}
                    height={layout.priceHeight}
                    className="fill-amber-500/10 dark:fill-amber-400/10"
                  />
                )}

                <line
                  x1={x}
                  y1={wickTop}
                  x2={x}
                  y2={wickBot}
                  stroke={fillColor}
                  strokeWidth={1.1}
                />

                <rect
                  x={x - layout.barW / 2}
                  y={bodyTop}
                  width={layout.barW}
                  height={bodyH}
                  fill={fillColor}
                  rx={0.5}
                />

                {c.isSignalCandle && (
                  <circle
                    cx={x}
                    cy={wickBot + 7}
                    r={3.2}
                    fill="#D97706"
                    stroke="#FFFFFF"
                    strokeWidth={1}
                  />
                )}

                {idx % 10 === 0 && (
                  <text
                    x={x}
                    y={layout.padTop + layout.priceHeight + 18}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-500 text-[9.5px] font-mono tabular-nums"
                  >
                    {c.time}
                  </text>
                )}
              </g>
            );
          })}

          {hoverIdx !== null && derived.candles[hoverIdx] && (
            <line
              x1={layout.xOf(hoverIdx)}
              y1={layout.padTop}
              x2={layout.xOf(hoverIdx)}
              y2={layout.padTop + layout.priceHeight}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}
        </svg>
      </div>

      {/* Compact Option Session Range & Legend */}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-indigo-500 inline-block" aria-hidden="true" />
            Opt EMA {emaPeriod}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-600 inline-block" aria-hidden="true" />
            Signal Candle
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-blue-600 inline-block" aria-hidden="true" />
            Entry ₹{derived.optEntry.toFixed(2)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-red-600 inline-block" aria-hidden="true" />
            SL ₹{derived.optSl.toFixed(2)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-teal-600 inline-block" aria-hidden="true" />
            T1 ₹{derived.optT1.toFixed(2)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-emerald-600 inline-block" aria-hidden="true" />
            T2 ₹{derived.optT2.toFixed(2)}
          </span>
        </div>

        <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
          L ₹{derived.dayLow.toFixed(2)} · H ₹{derived.dayHigh.toFixed(2)} · Swing {formatPct(dayRangePct, 1)}
        </div>
      </div>
    </section>
  );
}
