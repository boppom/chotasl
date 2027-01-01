import { useState } from 'react';
import type { NiftyCandle, NiftyIndicatorPoint } from '../lib/niftyIndicators';

interface NiftyCandleChartProps {
  title: string;
  subtitle?: string;
  candles: NiftyCandle[];
  indicators?: NiftyIndicatorPoint[]; // Optional overlay for spot chart (ST 12,1 + ST 14,2 + VWAP)
  showOverlays?: boolean;
  height?: number;
  badgeText?: string;
  badgeTone?: 'live' | 'estimated';
}

export function NiftyCandleChart({
  title,
  subtitle,
  candles,
  indicators,
  showOverlays = false,
  height = 240,
  badgeText,
  badgeTone = 'live',
}: NiftyCandleChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const count = Math.min(candles.length, 76);
  const slice = candles.slice(-count);
  const indSlice = indicators ? indicators.slice(-count) : null;

  if (slice.length < 2) {
    return (
      <div className="h-48 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
        Waiting for completed 5-minute candles…
      </div>
    );
  }

  const width = 920;
  const padLeft = 10;
  const padRight = 56;
  const padTop = 14;
  const padBottom = 24;
  const volHeight = 36;
  const priceHeight = height - padTop - padBottom - volHeight - 6;

  const prices: number[] = [];
  let maxVol = 0;
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    prices.push(c.high, c.low);
    if (c.volume > maxVol) maxVol = c.volume;
    if (showOverlays && indSlice?.[i]) {
      const p = indSlice[i];
      if (p.st12_1 !== null) prices.push(p.st12_1);
      if (p.st14_2 !== null) prices.push(p.st14_2);
      if (p.vwap !== null) prices.push(p.vwap);
    }
  }
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const spanP = Math.max(0.5, maxP - minP);

  const plotW = width - padLeft - padRight;
  const stepX = plotW / slice.length;
  const bodyW = Math.max(2.5, Math.min(10, stepX * 0.62));
  const xCenter = (i: number) => padLeft + i * stepX + stepX / 2;
  const yPrice = (v: number) => padTop + ((maxP - v) / spanP) * priceHeight;
  const volBaseY = padTop + priceHeight + 6 + volHeight;

  const buildOverlayPath = (getter: (p: NiftyIndicatorPoint) => number | null) => {
    if (!indSlice) return '';
    let d = '';
    let started = false;
    indSlice.forEach((p, i) => {
      const v = getter(p);
      if (v === null) {
        started = false;
        return;
      }
      d += `${started ? 'L' : 'M'}${xCenter(i).toFixed(1)},${yPrice(v).toFixed(1)} `;
      started = true;
    });
    return d.trim();
  };

  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < slice.length ? hoverIdx : slice.length - 1;
  const activeBar = slice[activeIdx];
  const activeInd = indSlice?.[activeIdx] ?? null;
  const isUpBar = activeBar.close >= activeBar.open;

  return (
    <div className="space-y-2">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex flex-wrap items-center gap-2">
          <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
            {title}
          </h3>
          {badgeText && (
            <span
              className={`text-[10px] font-mono font-semibold ${
                badgeTone === 'live'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {badgeText}
            </span>
          )}
          {subtitle && (
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {subtitle}
            </span>
          )}
        </div>

        {showOverlays && (
          <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-0.5 bg-blue-500 inline-block" /> VWAP
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-0.5 bg-emerald-500 inline-block" /> ST(12,1)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-0.5 bg-amber-500 inline-block" /> ST(14,2)
            </span>
          </div>
        )}
      </div>

      {/* Live OHLC Readout Bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
        <span className="text-slate-500">{activeBar.dateStr} {activeBar.timeHm} IST</span>
        <span>O <strong className="text-slate-900 dark:text-slate-100">{activeBar.open.toFixed(2)}</strong></span>
        <span>H <strong className="text-emerald-700 dark:text-emerald-400">{activeBar.high.toFixed(2)}</strong></span>
        <span>L <strong className="text-red-700 dark:text-red-400">{activeBar.low.toFixed(2)}</strong></span>
        <span>C <strong className={isUpBar ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>{activeBar.close.toFixed(2)}</strong></span>
        {activeBar.volume > 0 && <span>V <strong>{(activeBar.volume / 1000).toFixed(1)}k</strong></span>}
        {showOverlays && activeInd && (
          <>
            {activeInd.vwap !== null && <span className="text-blue-600 dark:text-blue-400">VWAP {activeInd.vwap.toFixed(1)}</span>}
            {activeInd.st12_1 !== null && (
              <span className={activeInd.st12_1Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                ST12 {activeInd.st12_1.toFixed(1)}
              </span>
            )}
            {activeInd.st14_2 !== null && (
              <span className={activeInd.st14_2Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                ST14 {activeInd.st14_2.toFixed(1)}
              </span>
            )}
            {activeInd.rsi4 !== null && activeInd.rsiWma21 !== null && (
              <span>RSI4 {activeInd.rsi4.toFixed(1)} / WMA {activeInd.rsiWma21.toFixed(1)}</span>
            )}
          </>
        )}
      </div>

      {/* Interactive SVG Candlestick Canvas */}
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[520px] block select-none"
          style={{ height: `${height}px` }}
          role="img"
          aria-label={`${title} 5-minute candlestick chart`}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal gridlines + Y-axis labels */}
          {[0, 0.25, 0.5, 0.75, 1].map((r) => {
            const y = padTop + r * priceHeight;
            const p = maxP - r * spanP;
            return (
              <g key={r}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  className="stroke-slate-200/80 dark:stroke-slate-800/80"
                  strokeDasharray={r === 0 || r === 1 ? undefined : '3 3'}
                />
                <text
                  x={width - padRight + 5}
                  y={y + 3}
                  className="fill-slate-400 text-[10px] font-mono tabular-nums"
                >
                  {p >= 1000 ? p.toFixed(0) : p.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Hover vertical guide */}
          {hoverIdx !== null && (
            <line
              x1={xCenter(hoverIdx)}
              x2={xCenter(hoverIdx)}
              y1={padTop}
              y2={volBaseY}
              className="stroke-slate-400/70 dark:stroke-slate-500/70"
              strokeDasharray="3 3"
            />
          )}

          {/* Candlesticks (Wick + Body) */}
          {slice.map((c, i) => {
            const x = xCenter(i);
            const bull = c.close >= c.open;
            const color = bull ? '#10b981' : '#ef4444';
            const yHigh = yPrice(c.high);
            const yLow = yPrice(c.low);
            const yOpen = yPrice(c.open);
            const yClose = yPrice(c.close);
            const bodyTop = Math.min(yOpen, yClose);
            const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
            const volH = maxVol > 0 ? (c.volume / maxVol) * volHeight : 0;

            return (
              <g
                key={`${c.timestamp}-${i}`}
                onMouseEnter={() => setHoverIdx(i)}
                className="cursor-crosshair"
              >
                {/* Invisible wider hit zone for effortless hovering */}
                <rect
                  x={x - stepX / 2}
                  y={padTop}
                  width={stepX}
                  height={height - padTop - padBottom}
                  fill="transparent"
                />
                {/* Wick */}
                <line x1={x} x2={x} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1.1} />
                {/* Body */}
                <rect
                  x={x - bodyW / 2}
                  y={bodyTop}
                  width={bodyW}
                  height={bodyH}
                  fill={color}
                  rx={0.5}
                />
                {/* Volume Bar */}
                {volH > 0 && (
                  <rect
                    x={x - bodyW / 2}
                    y={volBaseY - volH}
                    width={bodyW}
                    height={volH}
                    fill={color}
                    opacity={0.35}
                  />
                )}
              </g>
            );
          })}

          {/* Overlay Indicator Lines (VWAP, ST 12,1, ST 14,2) */}
          {showOverlays && indSlice && (
            <>
              <path
                d={buildOverlayPath((p) => p.vwap)}
                fill="none"
                stroke="#3b82f6"
                strokeWidth="1.4"
                strokeDasharray="3 3"
              />
              <path
                d={buildOverlayPath((p) => p.st14_2)}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.6"
              />
              <path
                d={buildOverlayPath((p) => p.st12_1)}
                fill="none"
                stroke="#059669"
                strokeWidth="1.6"
              />
            </>
          )}

          {/* X-axis timestamps */}
          {[0, Math.floor(slice.length / 2), slice.length - 1].map((idx) => (
            <text
              key={idx}
              x={xCenter(idx)}
              y={height - 6}
              textAnchor={idx === 0 ? 'start' : idx === slice.length - 1 ? 'end' : 'middle'}
              className="fill-slate-400 text-[10px] font-mono tabular-nums"
            >
              {slice[idx].timeHm}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}
