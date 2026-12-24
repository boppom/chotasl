import { useMemo, useState } from 'react';
import { formatVolCompact } from '../lib/replayEngine';
import { MarketBias, TradeSnapshot } from '../types/strategy';

interface CandlestickChartProps {
  snapshot: TradeSnapshot;
  bias: MarketBias;
  emaPeriod: number;
  fullLength: number;
}

export function CandlestickChart({
  snapshot,
  bias,
  emaPeriod,
  fullLength,
}: CandlestickChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const candles = snapshot.evaluatedCandles;
  const totalSlots = Math.max(fullLength, candles.length, 24);

  const layout = useMemo(() => {
    const W = 980;
    const H = 420;
    const padLeft = 58;
    const padRight = 68;
    const padTop = 24;
    const priceHeight = 250;
    const gap = 28;
    const volTop = padTop + priceHeight + gap;
    const volHeight = 90;
    const chartW = W - padLeft - padRight;

    const values: number[] = [];
    candles.forEach((c) => {
      values.push(c.high, c.low);
      if (c.ema10 !== null) values.push(c.ema10);
    });
    if (snapshot.activeSignal) {
      values.push(
        snapshot.activeSignal.triggerPrice,
        snapshot.activeSignal.stopLoss,
        snapshot.activeSignal.targetPrice
      );
    }
    if (snapshot.entryPrice !== null) values.push(snapshot.entryPrice);
    if (snapshot.currentSL !== null) values.push(snapshot.currentSL);
    if (snapshot.target1to2 !== null) values.push(snapshot.target1to2);

    const rawMin = values.length ? Math.min(...values) : 100;
    const rawMax = values.length ? Math.max(...values) : 110;
    const span = Math.max(rawMax - rawMin, rawMin * 0.004);
    const minP = rawMin - span * 0.1;
    const maxP = rawMax + span * 0.1;

    const maxV = Math.max(...candles.map((c) => c.volume), 1);

    const xOf = (idx: number) => padLeft + ((idx + 0.5) / totalSlots) * chartW;
    const barW = Math.max(3, Math.min(11, (chartW / totalSlots) * 0.62));
    const yPrice = (p: number) => padTop + ((maxP - p) / (maxP - minP)) * priceHeight;
    const yVol = (v: number) => volTop + volHeight - (v / maxV) * volHeight;

    return {
      W,
      H,
      padLeft,
      padRight,
      padTop,
      priceHeight,
      volTop,
      volHeight,
      chartW,
      minP,
      maxP,
      maxV,
      xOf,
      barW,
      yPrice,
      yVol,
    };
  }, [candles, snapshot, totalSlots]);

  const emaPath = useMemo(() => {
    const pts: string[] = [];
    candles.forEach((c, idx) => {
      if (c.ema10 === null) return;
      pts.push(`${idx === 0 ? 'M' : 'L'} ${layout.xOf(idx).toFixed(1)} ${layout.yPrice(c.ema10).toFixed(1)}`);
    });
    return pts.join(' ');
  }, [candles, layout]);

  const dayLowVolPath = useMemo(() => {
    const pts: string[] = [];
    candles.forEach((c, idx) => {
      const x = layout.xOf(idx);
      const y = layout.yVol(c.dayLowestVolume);
      if (idx === 0) {
        pts.push(`M ${x.toFixed(1)} ${y.toFixed(1)}`);
      } else {
        const prevX = layout.xOf(idx - 1);
        pts.push(`H ${x.toFixed(1)} V ${y.toFixed(1)}`);
        void prevX;
      }
    });
    return pts.join(' ');
  }, [candles, layout]);

  const priceTicks = useMemo(() => {
    const steps = 5;
    const arr: number[] = [];
    for (let i = 0; i <= steps; i++) {
      arr.push(layout.minP + ((layout.maxP - layout.minP) * i) / steps);
    }
    return arr;
  }, [layout.minP, layout.maxP]);

  const levelLines = useMemo(() => {
    const items: { label: string; price: number; color: string; dash: string }[] = [];
    const showPending = snapshot.status === 'PENDING TRIGGER' && snapshot.activeSignal;
    const triggerVal = snapshot.entryPrice ?? (showPending ? snapshot.activeSignal!.triggerPrice : null);
    const slVal = snapshot.currentSL ?? (showPending ? snapshot.activeSignal!.stopLoss : null);
    const tgtVal = snapshot.target1to2 ?? (showPending ? snapshot.activeSignal!.targetPrice : null);

    if (triggerVal !== null && snapshot.status !== 'EXCLUDED') {
      items.push({
        label: snapshot.entryPrice ? 'Entry' : bias === 'SHORT' ? 'Sell-Stop' : 'Buy-Stop',
        price: triggerVal,
        color: '#2563EB',
        dash: snapshot.entryPrice ? '' : '4 3',
      });
    }
    if (slVal !== null && snapshot.status !== 'EXCLUDED') {
      items.push({
        label: snapshot.bookedHalf ? 'SL (Cost)' : 'SL',
        price: slVal,
        color: snapshot.bookedHalf ? '#64748B' : '#DC2626',
        dash: '4 3',
      });
    }
    if (tgtVal !== null && snapshot.status !== 'EXCLUDED') {
      items.push({
        label: '1:2 Tgt',
        price: tgtVal,
        color: '#16A34A',
        dash: '5 3',
      });
    }
    return items;
  }, [snapshot, bias]);

  const hovered = hoverIdx !== null && candles[hoverIdx] ? candles[hoverIdx] : candles[candles.length - 1];
  const noiseEndX = layout.xOf(Math.min(2, totalSlots - 1)) + layout.barW * 0.7;

  return (
    <div className="space-y-2.5">
      {/* Live Readout Bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {hovered.time} IST
          </span>
          <span>O {hovered.open.toFixed(2)}</span>
          <span>H {hovered.high.toFixed(2)}</span>
          <span>L {hovered.low.toFixed(2)}</span>
          <span
            className={
              hovered.close >= hovered.open
                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                : 'text-red-700 dark:text-red-400 font-medium'
            }
          >
            C {hovered.close.toFixed(2)}
          </span>
          <span>Vol {formatVolCompact(hovered.volume)}</span>
          <span className="text-amber-700 dark:text-amber-400">
            Day Low Vol {formatVolCompact(hovered.dayLowestVolume)}
          </span>
          {hovered.ema10 !== null && (
            <span className="text-indigo-700 dark:text-indigo-400">
              EMA{emaPeriod} {hovered.ema10.toFixed(2)}
            </span>
          )}
        </div>
        {hovered.event && (
          <span className="text-blue-700 dark:text-sky-400 font-sans font-medium">
            {hovered.event}
          </span>
        )}
      </div>

      {/* Main Chart SVG */}
      <div className="w-full overflow-x-auto bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 rounded-md">
        <svg
          viewBox={`0 0 ${layout.W} ${layout.H}`}
          className="w-full min-w-[680px] h-auto block select-none"
          role="img"
          aria-label={`5-minute candlestick and volume chart for ${snapshot.ticker}`}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Noise Window Shaded Zone (09:15 - 09:30, Candles 1-3) */}
          <rect
            x={layout.padLeft}
            y={layout.padTop}
            width={Math.max(0, noiseEndX - layout.padLeft)}
            height={layout.priceHeight + 28 + layout.volHeight}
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
                  {tick.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Separator between Price and Volume panes */}
          <line
            x1={layout.padLeft}
            y1={layout.volTop - 12}
            x2={layout.W - layout.padRight}
            y2={layout.volTop - 12}
            className="stroke-slate-200 dark:stroke-slate-800"
            strokeWidth={1}
          />
          <text
            x={layout.padLeft - 8}
            y={layout.volTop + 8}
            textAnchor="end"
            className="fill-slate-500 dark:fill-slate-500 text-[9px] font-mono"
          >
            Vol
          </text>
          <text
            x={layout.padLeft - 8}
            y={layout.volTop + layout.volHeight}
            textAnchor="end"
            className="fill-slate-500 dark:fill-slate-500 text-[9px] font-mono"
          >
            0
          </text>

          {/* Active Order / Risk / Target Price Lines */}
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
                  className="text-[10px] font-mono font-medium tabular-nums"
                >
                  {lv.label}
                </text>
              </g>
            );
          })}

          {/* EMA 10 Line */}
          {emaPath && (
            <path
              d={emaPath}
              fill="none"
              stroke="#6366F1"
              strokeWidth={1.6}
              opacity={0.9}
            />
          )}

          {/* Candlesticks & Volume Bars */}
          {candles.map((c, idx) => {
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

            const vTop = layout.yVol(c.volume);
            const vH = Math.max(1, layout.volTop + layout.volHeight - vTop);

            return (
              <g
                key={c.time}
                onMouseEnter={() => setHoverIdx(idx)}
                className="cursor-crosshair"
              >
                {/* Invisible hover hit area */}
                <rect
                  x={x - layout.barW * 0.8}
                  y={layout.padTop}
                  width={layout.barW * 1.6}
                  height={layout.priceHeight + 28 + layout.volHeight}
                  fill="transparent"
                />

                {/* Signal Candle Highlight Column */}
                {c.isSignalCandle && (
                  <rect
                    x={x - layout.barW * 0.72}
                    y={layout.padTop}
                    width={layout.barW * 1.44}
                    height={layout.priceHeight + 28 + layout.volHeight}
                    className="fill-amber-500/10 dark:fill-amber-400/10"
                  />
                )}

                {/* Wick */}
                <line
                  x1={x}
                  y1={wickTop}
                  x2={x}
                  y2={wickBot}
                  stroke={fillColor}
                  strokeWidth={1.1}
                />

                {/* Candle Body */}
                <rect
                  x={x - layout.barW / 2}
                  y={bodyTop}
                  width={layout.barW}
                  height={bodyH}
                  fill={fillColor}
                  rx={0.5}
                />

                {/* Signal diamond marker above/below opposite-color lowest-vol bar */}
                {c.isSignalCandle && (
                  <circle
                    cx={x}
                    cy={bias === 'SHORT' ? wickTop - 7 : wickBot + 7}
                    r={3.2}
                    fill="#D97706"
                    stroke="#FFFFFF"
                    strokeWidth={1}
                  />
                )}

                {/* Volume Bar */}
                <rect
                  x={x - layout.barW / 2}
                  y={vTop}
                  width={layout.barW}
                  height={vH}
                  fill={c.isSignalCandle ? '#D97706' : fillColor}
                  opacity={c.isSignalCandle ? 0.95 : c.isNoiseWindow ? 0.4 : 0.65}
                />

                {/* X-axis IST timestamps every 10 bars (50m) */}
                {idx % 10 === 0 && (
                  <text
                    x={x}
                    y={layout.volTop + layout.volHeight + 16}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-500 text-[9.5px] font-mono tabular-nums"
                  >
                    {c.time}
                  </text>
                )}
              </g>
            );
          })}

          {/* Running day_lowest_volume Step Curve */}
          {dayLowVolPath && (
            <path
              d={dayLowVolPath}
              fill="none"
              stroke="#D97706"
              strokeWidth={1.4}
              strokeDasharray="3 2"
            />
          )}

          {/* Hover Vertical Crosshair */}
          {hoverIdx !== null && candles[hoverIdx] && (
            <line
              x1={layout.xOf(hoverIdx)}
              y1={layout.padTop}
              x2={layout.xOf(hoverIdx)}
              y2={layout.volTop + layout.volHeight}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}
        </svg>
      </div>

      {/* Compact Unboxed Legend */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-indigo-500 inline-block" aria-hidden="true" />
          EMA {emaPeriod}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-amber-600 inline-block" aria-hidden="true" />
          Running Day Lowest Vol
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-600 inline-block" aria-hidden="true" />
          Opposite-Color Signal Candle
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-blue-600 inline-block" aria-hidden="true" />
          Trigger / Entry
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-red-600 inline-block" aria-hidden="true" />
          Stop Loss
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-emerald-600 inline-block" aria-hidden="true" />
          1:2 Target
        </span>
      </div>
    </div>
  );
}
