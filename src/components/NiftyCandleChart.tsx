import { useState } from 'react';
import type { NiftyCandle, NiftyIndicatorPoint } from '../lib/niftyIndicators';

interface ArmedOverlayLine {
  side: 'CE' | 'PE';
  triggerPrice: number;
  candleTime: string;
}

interface SlTargetOverlay {
  entryPrice: number;
  slPrice: number;
  targetPrice: number;
  slAmount: number; // positive rupee loss
  targetAmount: number; // positive rupee profit
  isActivePosition?: boolean;
}

interface NiftyCandleChartProps {
  title: string;
  subtitle?: string;
  candles: NiftyCandle[];
  indicators?: NiftyIndicatorPoint[]; // Optional overlay for spot or option chart (ST 12,1 + ST 14,2 + VWAP + RSI/WMA)
  showOverlays?: boolean;
  showRsiPane?: boolean;
  armedSetup?: ArmedOverlayLine | null;
  slTargetOverlay?: SlTargetOverlay | null;
  livePrice?: number | null;
  isLive?: boolean;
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
  showRsiPane = false,
  armedSetup = null,
  slTargetOverlay = null,
  livePrice = null,
  isLive = false,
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
  if (showOverlays && armedSetup && armedSetup.triggerPrice > 0) {
    prices.push(armedSetup.triggerPrice);
  }
  if (slTargetOverlay && slTargetOverlay.entryPrice > 0) {
    prices.push(slTargetOverlay.entryPrice, slTargetOverlay.slPrice, slTargetOverlay.targetPrice);
  }
  if (livePrice && livePrice > 0) {
    prices.push(livePrice);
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

  /** Split SuperTrend into contiguous same-direction segments so Green = Bullish and Red = Bearish strictly */
  const buildStSegments = (
    valGetter: (p: NiftyIndicatorPoint) => number | null,
    dirGetter: (p: NiftyIndicatorPoint) => 1 | -1 | null
  ): Array<{ d: string; dir: 1 | -1 }> => {
    if (!indSlice) return [];
    const segs: Array<{ d: string; dir: 1 | -1 }> = [];
    let currentDir: 1 | -1 | null = null;
    let d = '';
    indSlice.forEach((p, i) => {
      const v = valGetter(p);
      const dir = dirGetter(p);
      if (v === null || dir === null) {
        if (d && currentDir !== null) {
          segs.push({ d: d.trim(), dir: currentDir });
        }
        d = '';
        currentDir = null;
        return;
      }
      if (dir !== currentDir) {
        if (d && currentDir !== null) {
          segs.push({ d: d.trim(), dir: currentDir });
        }
        currentDir = dir;
        d = `M${xCenter(i).toFixed(1)},${yPrice(v).toFixed(1)} `;
      } else {
        d += `L${xCenter(i).toFixed(1)},${yPrice(v).toFixed(1)} `;
      }
    });
    if (d && currentDir !== null) {
      segs.push({ d: d.trim(), dir: currentDir });
    }
    return segs;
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
              className={`inline-flex items-center gap-1.5 text-[10px] font-mono font-semibold ${
                badgeTone === 'live'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {isLive && (
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
              )}
              {badgeText}
            </span>
          )}
          {subtitle && (
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {subtitle}
            </span>
          )}
        </div>

        {(showOverlays || showRsiPane) && (
          <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-slate-500 dark:text-slate-400">
            {showOverlays && (
              <>
                <span className="inline-flex items-center gap-1 font-semibold text-sky-600 dark:text-sky-400">
                  <span className="w-3 h-[2.5px] rounded-full bg-sky-500 inline-block" /> VWAP
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-0.5 bg-emerald-500 inline-block" />
                  <span className="w-2.5 h-0.5 bg-red-500 inline-block" /> ST(12,1) &amp; ST(14,2)
                </span>
              </>
            )}
            {showRsiPane && (
              <>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-0.5 bg-indigo-500 inline-block" /> RSI(4)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-0.5 bg-amber-500 inline-block" /> WMA(21)
                </span>
              </>
            )}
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
        {(showOverlays || showRsiPane) && activeInd && (
          <>
            {showOverlays && activeInd.vwap !== null && (
              <span className="text-blue-600 dark:text-blue-400">VWAP {activeInd.vwap.toFixed(1)}</span>
            )}
            {showOverlays && activeInd.st12_1 !== null && (
              <span className={activeInd.st12_1Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                ST12 {activeInd.st12_1.toFixed(1)}
              </span>
            )}
            {showOverlays && activeInd.st14_2 !== null && (
              <span className={activeInd.st14_2Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                ST14 {activeInd.st14_2.toFixed(1)}
              </span>
            )}
            {activeInd.rsi4 !== null && activeInd.rsiWma21 !== null && (
              <span className="inline-flex items-center gap-1.5">
                <span className="text-indigo-600 dark:text-indigo-400">
                  RSI4 {activeInd.rsi4.toFixed(1)}
                </span>
                <span className="text-amber-600 dark:text-amber-400">
                  WMA21 {activeInd.rsiWma21.toFixed(1)}
                </span>
              </span>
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

          {/* Overlay Indicator Lines (Clear Solid VWAP + True Green/Red Dual SuperTrend) */}
          {showOverlays && indSlice && (
            <>
              <path
                d={buildOverlayPath((p) => p.vwap)}
                fill="none"
                stroke="#0284c7"
                strokeWidth="3.6"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={0.22}
              />
              <path
                d={buildOverlayPath((p) => p.vwap)}
                fill="none"
                stroke="#0ea5e9"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {(() => {
                const lastVwap = [...indSlice].reverse().find((p) => p.vwap !== null)?.vwap ?? null;
                if (lastVwap === null) return null;
                const yV = yPrice(lastVwap);
                return (
                  <g>
                    <rect
                      x={width - padRight + 1}
                      y={yV - 6.5}
                      width={padRight - 2}
                      height={13}
                      rx={3}
                      fill="#0284c7"
                    />
                    <text
                      x={width - padRight + 5}
                      y={yV + 3}
                      className="fill-white text-[9px] font-mono font-bold tabular-nums"
                    >
                      V {lastVwap >= 1000 ? lastVwap.toFixed(0) : lastVwap.toFixed(1)}
                    </text>
                  </g>
                );
              })()}
              {buildStSegments(
                (p) => p.st14_2,
                (p) => p.st14_2Dir
              ).map((seg, idx) => (
                <path
                  key={`st14-${idx}`}
                  d={seg.d}
                  fill="none"
                  stroke={seg.dir === 1 ? '#10b981' : '#ef4444'}
                  strokeWidth="2.4"
                  opacity={0.78}
                />
              ))}
              {buildStSegments(
                (p) => p.st12_1,
                (p) => p.st12_1Dir
              ).map((seg, idx) => (
                <path
                  key={`st12-${idx}`}
                  d={seg.d}
                  fill="none"
                  stroke={seg.dir === 1 ? '#059669' : '#dc2626'}
                  strokeWidth="1.5"
                />
              ))}
              {armedSetup && armedSetup.triggerPrice > 0 && (
                <g>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={yPrice(armedSetup.triggerPrice)}
                    y2={yPrice(armedSetup.triggerPrice)}
                    stroke={armedSetup.side === 'CE' ? '#059669' : '#dc2626'}
                    strokeWidth="1.3"
                    strokeDasharray="5 3"
                  />
                  <text
                    x={padLeft + 4}
                    y={Math.max(padTop + 10, yPrice(armedSetup.triggerPrice) - 4)}
                    className={`text-[10px] font-mono font-bold ${
                      armedSetup.side === 'CE' ? 'fill-emerald-600 dark:fill-emerald-400' : 'fill-red-600 dark:fill-red-400'
                    }`}
                  >
                    {armedSetup.side === 'CE'
                      ? `BUY CE > ₹${armedSetup.triggerPrice.toFixed(2)} (bar ${armedSetup.candleTime})`
                      : `BUY PE < ₹${armedSetup.triggerPrice.toFixed(2)} (bar ${armedSetup.candleTime})`}
                  </text>
                </g>
              )}
            </>
          )}

          {/* Option Entry / SL / Target horizontal lines with price & ₹ amount */}
          {slTargetOverlay && slTargetOverlay.entryPrice > 0 && (() => {
            const fmtAmt = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`;
            const levels = [
              {
                key: 'tgt',
                price: slTargetOverlay.targetPrice,
                color: '#10b981',
                bg: '#059669',
                label: `${slTargetOverlay.isActivePosition ? 'TGT' : 'Plan TGT'} ₹${slTargetOverlay.targetPrice.toFixed(2)} (+${fmtAmt(slTargetOverlay.targetAmount)})`,
                dash: '5 3',
                dy: -4,
              },
              {
                key: 'entry',
                price: slTargetOverlay.entryPrice,
                color: '#3b82f6',
                bg: '#2563eb',
                label: `${slTargetOverlay.isActivePosition ? 'ENTRY' : 'Plan Entry'} ₹${slTargetOverlay.entryPrice.toFixed(2)}`,
                dash: '2 2',
                dy: -4,
              },
              {
                key: 'sl',
                price: slTargetOverlay.slPrice,
                color: '#ef4444',
                bg: '#dc2626',
                label: `${slTargetOverlay.isActivePosition ? 'SL' : 'Plan SL'} ₹${slTargetOverlay.slPrice.toFixed(2)} (−${fmtAmt(slTargetOverlay.slAmount)})`,
                dash: '5 3',
                dy: 11,
              },
            ];
            return (
              <g>
                {levels.map((lv) => {
                  const y = yPrice(lv.price);
                  const clampedTextY = Math.max(padTop + 10, Math.min(padTop + priceHeight - 3, y + lv.dy));
                  return (
                    <g key={lv.key}>
                      <line
                        x1={padLeft}
                        x2={width - padRight}
                        y1={y}
                        y2={y}
                        stroke={lv.color}
                        strokeWidth={lv.key === 'entry' ? '1.1' : '1.4'}
                        strokeDasharray={lv.dash}
                        opacity={0.92}
                      />
                      <text
                        x={padLeft + 4}
                        y={clampedTextY}
                        fill={lv.color}
                        className="text-[10px] font-mono font-bold tabular-nums"
                      >
                        {lv.label}
                      </text>
                      <rect
                        x={width - padRight + 1}
                        y={y - 6.5}
                        width={padRight - 2}
                        height={13}
                        rx={3}
                        fill={lv.bg}
                      />
                      <text
                        x={width - padRight + 5}
                        y={y + 3}
                        className="fill-white text-[9px] font-mono font-bold tabular-nums"
                      >
                        {lv.price >= 1000 ? lv.price.toFixed(0) : lv.price.toFixed(1)}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })()}

          {/* Live LTP horizontal guide line + right-axis tag */}
          {livePrice && livePrice > 0 && (
            <g>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={yPrice(livePrice)}
                y2={yPrice(livePrice)}
                stroke={isLive ? '#10b981' : '#64748b'}
                strokeWidth="1"
                strokeDasharray="2 2"
                opacity={0.85}
              />
              <rect
                x={width - padRight + 1}
                y={yPrice(livePrice) - 7}
                width={padRight - 2}
                height={14}
                rx={3}
                fill={isLive ? '#059669' : '#475569'}
              />
              <text
                x={width - padRight + 5}
                y={yPrice(livePrice) + 3}
                className="fill-white text-[9.5px] font-mono font-bold tabular-nums"
              >
                {livePrice >= 1000 ? livePrice.toFixed(0) : livePrice.toFixed(1)}
              </text>
            </g>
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

        {/* Synchronized RSI(4) vs WMA(21) Sub-Pane */}
        {showRsiPane && indSlice && indSlice.length > 0 && (() => {
          const rsiH = 92;
          const rsiPadTop = 10;
          const rsiPadBot = 14;
          const plotRsiH = rsiH - rsiPadTop - rsiPadBot;
          const yRsi = (v: number) => rsiPadTop + ((100 - Math.max(0, Math.min(100, v))) / 100) * plotRsiH;

          const buildRsiPath = (getter: (p: NiftyIndicatorPoint) => number | null) => {
            let d = '';
            let started = false;
            indSlice.forEach((p, i) => {
              const v = getter(p);
              if (v === null) {
                started = false;
                return;
              }
              d += `${started ? 'L' : 'M'}${xCenter(i).toFixed(1)},${yRsi(v).toFixed(1)} `;
              started = true;
            });
            return d.trim();
          };

          const rsiPath = buildRsiPath((p) => p.rsi4);
          const wmaPath = buildRsiPath((p) => p.rsiWma21);

          return (
            <svg
              viewBox={`0 0 ${width} ${rsiH}`}
              className="w-full min-w-[520px] block select-none border-t border-slate-100 dark:border-slate-800"
              style={{ height: `${rsiH}px` }}
              role="img"
              aria-label={`${title} RSI(4) and WMA(21) oscillator pane`}
              onMouseLeave={() => setHoverIdx(null)}
            >
              {/* 70 / 50 / 30 levels */}
              {[70, 50, 30].map((lvl) => (
                <g key={lvl}>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={yRsi(lvl)}
                    y2={yRsi(lvl)}
                    className={
                      lvl === 50
                        ? 'stroke-slate-300 dark:stroke-slate-700'
                        : 'stroke-slate-200 dark:stroke-slate-800'
                    }
                    strokeDasharray="3 3"
                  />
                  <text
                    x={width - padRight + 5}
                    y={yRsi(lvl) + 3}
                    className="fill-slate-400 text-[9.5px] font-mono tabular-nums"
                  >
                    {lvl}
                  </text>
                </g>
              ))}

              {/* Pane label */}
              <text x={padLeft + 2} y={10} className="fill-slate-400 text-[9.5px] font-mono font-semibold">
                RSI(4) / WMA(21)
              </text>

              {/* Sync hover crosshair */}
              {hoverIdx !== null && (
                <line
                  x1={xCenter(hoverIdx)}
                  x2={xCenter(hoverIdx)}
                  y1={rsiPadTop}
                  y2={rsiH - rsiPadBot}
                  className="stroke-slate-400/70 dark:stroke-slate-500/70"
                  strokeDasharray="3 3"
                />
              )}

              {/* WMA(21 of RSI) line */}
              {wmaPath && (
                <path d={wmaPath} fill="none" stroke="#f59e0b" strokeWidth="1.5" />
              )}

              {/* RSI(4) line */}
              {rsiPath && (
                <path d={rsiPath} fill="none" stroke="#6366f1" strokeWidth="1.7" />
              )}

              {/* Fresh cross dots */}
              {indSlice.map((p, i) => {
                if (i === 0) return null;
                const prev = indSlice[i - 1];
                if (
                  p.rsi4 === null ||
                  p.rsiWma21 === null ||
                  prev.rsi4 === null ||
                  prev.rsiWma21 === null
                ) {
                  return null;
                }
                const bullCross = prev.rsi4 <= prev.rsiWma21 && p.rsi4 > p.rsiWma21;
                const bearCross = prev.rsi4 >= prev.rsiWma21 && p.rsi4 < p.rsiWma21;
                if (!bullCross && !bearCross) return null;
                return (
                  <circle
                    key={`x-${i}`}
                    cx={xCenter(i)}
                    cy={yRsi(p.rsi4)}
                    r={2.8}
                    fill={bullCross ? '#10b981' : '#ef4444'}
                  />
                );
              })}

              {/* Transparent hover zones synced with price pane */}
              {slice.map((c, i) => (
                <rect
                  key={`rh-${c.timestamp}-${i}`}
                  x={xCenter(i) - stepX / 2}
                  y={0}
                  width={stepX}
                  height={rsiH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  className="cursor-crosshair"
                />
              ))}
            </svg>
          );
        })()}
      </div>
    </div>
  );
}
