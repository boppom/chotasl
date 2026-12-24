import { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Minus,
} from 'lucide-react';
import { cleanTickerName } from '../lib/atmStrike';
import { BiasMode, MarketBreadth, MarketBias } from '../types/strategy';

interface AdvanceDeclinePanelProps {
  breadth?: MarketBreadth;
  bias: MarketBias;
  biasMode: BiasMode;
  onBiasModeChange: (mode: BiasMode) => void;
  loading?: boolean;
  niftyAdvances: number;
  niftyDeclines: number;
  fetchedAtIst: string;
}

function formatRatio(ratio: number | null, adv: number, dec: number): string {
  if (ratio !== null) return ratio.toFixed(2);
  if (adv > 0 && dec === 0) return '∞';
  return '0.00';
}

function formatSigned(val: number, decimals = 2): string {
  const s = val > 0 ? '+' : '';
  return `${s}${val.toFixed(decimals)}`;
}

interface BreadthBarProps {
  label: string;
  advances: number;
  unchanged: number;
  declines: number;
  ratio: number | null;
  avgChange: number;
  total: number;
  highlight?: boolean;
}

function BreadthBarRow({
  label,
  advances,
  unchanged,
  declines,
  ratio,
  avgChange,
  total,
  highlight = false,
}: BreadthBarProps) {
  const safeTotal = Math.max(total, 1);
  const advPct = (advances / safeTotal) * 100;
  const unchPct = (unchanged / safeTotal) * 100;
  const decPct = (declines / safeTotal) * 100;
  const net = advances - declines;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`font-semibold whitespace-nowrap ${
              highlight
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            {label}
          </span>
          <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
            Ratio {formatRatio(ratio, advances, declines)}
          </span>
          <span
            className={`font-mono tabular-nums text-[11px] ${
              net > 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : net < 0
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            Net {net > 0 ? `+${net}` : net}
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
            {advances} Adv ({Math.round(advPct)}%)
          </span>
          {unchanged > 0 && (
            <span className="text-slate-500 dark:text-slate-400">
              {unchanged} Flat
            </span>
          )}
          <span className="text-red-700 dark:text-red-400 font-semibold">
            {declines} Dec ({Math.round(decPct)}%)
          </span>
          <span
            className={`hidden sm:inline ${
              avgChange >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            Avg {formatSigned(avgChange)}%
          </span>
        </div>
      </div>

      {/* Horizontal split proportion bar */}
      <div
        className="w-full h-3 rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800"
        role="img"
        aria-label={`${label}: ${advances} advancing, ${unchanged} unchanged, ${declines} declining`}
      >
        {advances > 0 && (
          <div
            className="h-full bg-emerald-600 dark:bg-emerald-500 transition-all duration-500"
            style={{ width: `${advPct}%` }}
          />
        )}
        {unchanged > 0 && (
          <div
            className="h-full bg-slate-300 dark:bg-slate-600 transition-all duration-500"
            style={{ width: `${unchPct}%` }}
          />
        )}
        {declines > 0 && (
          <div
            className="h-full bg-red-600 dark:bg-red-500 transition-all duration-500"
            style={{ width: `${decPct}%` }}
          />
        )}
      </div>
    </div>
  );
}

export function AdvanceDeclinePanel({
  breadth,
  bias,
  biasMode,
  onBiasModeChange,
  loading = false,
  niftyAdvances,
  niftyDeclines,
  fetchedAtIst,
}: AdvanceDeclinePanelProps) {
  const [expanded, setExpanded] = useState(false);

  // Safe fallback if older cached payload doesn't yet include `breadth`
  const sampleSize =
    breadth?.sampleSize ?? Math.max(niftyAdvances + niftyDeclines, 0);
  const adv0925 = breadth?.advances0925 ?? niftyAdvances;
  const dec0925 = breadth?.declines0925 ?? niftyDeclines;
  const unch0925 = breadth?.unchanged0925 ?? 0;
  const advLive = breadth?.advancesLive ?? niftyAdvances;
  const decLive = breadth?.declinesLive ?? niftyDeclines;
  const unchLive = breadth?.unchangedLive ?? 0;
  const ratio0925 =
    breadth?.adRatio0925 ?? (dec0925 > 0 ? adv0925 / dec0925 : null);
  const ratioLive =
    breadth?.adRatioLive ?? (decLive > 0 ? advLive / decLive : null);
  const avg0925 = breadth?.avgChange0925 ?? 0;
  const avgLive = breadth?.avgChangeLive ?? 0;

  const isBullishLive =
    breadth?.directionLabel === 'Strong Bullish' ||
    breadth?.directionLabel === 'Mild Bullish' ||
    (!breadth && bias === 'LONG');
  const isBearishLive =
    breadth?.directionLabel === 'Strong Bearish' ||
    breadth?.directionLabel === 'Mild Bearish' ||
    (!breadth && bias === 'SHORT');

  const isReversing =
    breadth?.shiftStatus === 'Reversing to Bearish' ||
    breadth?.shiftStatus === 'Reversing to Bullish';

  const directionText =
    breadth?.directionLabel ??
    (bias === 'LONG' ? 'Bullish Bias' : 'Bearish Bias');

  const directionColor = isBullishLive
    ? 'text-emerald-700 dark:text-emerald-400'
    : isBearishLive
    ? 'text-red-700 dark:text-red-400'
    : 'text-slate-700 dark:text-slate-300';

  const shiftColor = isReversing
    ? 'text-amber-700 dark:text-amber-400'
    : breadth?.shiftStatus === 'Strengthening Bullish'
    ? 'text-emerald-700 dark:text-emerald-400'
    : breadth?.shiftStatus === 'Strengthening Bearish'
    ? 'text-red-700 dark:text-red-400'
    : 'text-slate-600 dark:text-slate-400';

  const guidanceText =
    breadth?.guidance ??
    (bias === 'LONG'
      ? `More Nifty stocks advancing (${adv0925}) than declining (${dec0925}) — favoring LONG setups.`
      : `More Nifty stocks declining (${dec0925}) than advancing (${adv0925}) — favoring SHORT setups.`);

  const DirectionIcon = isBullishLive
    ? ArrowUpRight
    : isBearishLive
    ? ArrowDownRight
    : Minus;

  const hasMovers = Boolean(breadth && breadth.stocks.length > 0);

  return (
    <section
      aria-label="Market Advance Decline Breadth"
      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4"
    >
      {/* Top Row: Direction Verdict & Trend Shift */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800/80">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              Advance / Decline Market Breadth
            </span>
            <span className="font-mono tabular-nums">
              {sampleSize} Nifty 50 stocks tracked
            </span>
          </div>

          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2
              className={`inline-flex items-center gap-1 text-lg sm:text-xl font-bold tracking-tight ${directionColor}`}
            >
              <DirectionIcon className="w-5 h-5 shrink-0" aria-hidden="true" />
              {directionText}
            </h2>
            <span
              className={`text-xs font-mono font-bold ${
                bias === 'SHORT'
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              Active: {bias === 'SHORT' ? 'PE Side (SHORT)' : 'CE Side (LONG)'}
            </span>
            {breadth && (
              <span className={`text-xs font-medium ${shiftColor}`}>
                {breadth.shiftStatus} vs 09:25
              </span>
            )}
          </div>
        </div>

        {/* Live vs 09:25 Toggle + Ratios */}
        <div className="flex flex-wrap items-center gap-4 shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            {(
              [
                ['live', 'Live A/D'],
                ['0925', '09:25 Lock'],
              ] as [BiasMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                disabled={loading}
                onClick={() => onBiasModeChange(mode)}
                className={`min-h-[32px] px-2.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap disabled:opacity-60 ${
                  biasMode === mode
                    ? 'bg-slate-900 text-white dark:bg-blue-600 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="text-left sm:text-right">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Live A/D Ratio
            </div>
            <div
              className={`text-lg font-bold font-mono tabular-nums ${directionColor}`}
            >
              {formatRatio(ratioLive, advLive, decLive)}
            </div>
          </div>
          <div className="text-left sm:text-right border-l border-slate-200 dark:border-slate-800 pl-5">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              09:25 Ratio
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatRatio(ratio0925, adv0925, dec0925)}
            </div>
          </div>
        </div>
      </div>

      {/* Dual Proportion Bars: Live Now vs 09:25 Opening */}
      <div className="space-y-3.5">
        <BreadthBarRow
          label={biasMode === 'live' ? 'Live Now (Active Trade Side)' : 'Live Now'}
          advances={advLive}
          unchanged={unchLive}
          declines={decLive}
          ratio={ratioLive}
          avgChange={avgLive}
          total={sampleSize}
          highlight={biasMode === 'live'}
        />
        <BreadthBarRow
          label={
            biasMode === '0925'
              ? 'At 09:25 IST (Active Trade Side)'
              : 'At 09:25 IST (Opening Reference)'
          }
          advances={adv0925}
          unchanged={unch0925}
          declines={dec0925}
          ratio={ratio0925}
          avgChange={avg0925}
          total={sampleSize}
          highlight={biasMode === '0925'}
        />
      </div>

      {/* Plain-English Direction Guidance + Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
        <p
          className={`text-xs leading-relaxed ${
            isReversing
              ? 'font-medium text-amber-800 dark:text-amber-300'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {guidanceText}
        </p>

        {hasMovers && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold text-blue-700 dark:text-sky-400 hover:bg-blue-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            {expanded ? 'Hide Nifty Movers' : 'View Nifty Movers'}
            {expanded ? (
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {/* Expandable Nifty 50 Advancing vs Declining Breakdown */}
      {expanded && breadth && (
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Top Gainers */}
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  Top Advancing Heavyweights
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  Live / 09:25
                </span>
              </div>
              {breadth.topGainers.length === 0 ? (
                <p className="text-xs text-slate-500">No advancing stocks.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {breadth.topGainers.map((item) => (
                    <div
                      key={item.ticker}
                      className="flex items-center justify-between py-2 text-xs"
                    >
                      <span className="font-mono font-semibold text-slate-900 dark:text-white">
                        {cleanTickerName(item.ticker)}
                      </span>
                      <div className="flex items-center gap-3 font-mono tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          ₹{item.currentPrice.toFixed(1)}
                        </span>
                        <span className="w-14 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatSigned(item.pctChangeLive)}%
                        </span>
                        <span className="w-14 text-right text-[11px] text-slate-400">
                          {formatSigned(item.pctChangeAt0925)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Top Losers */}
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-bold text-red-700 dark:text-red-400">
                  Top Declining Heavyweights
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  Live / 09:25
                </span>
              </div>
              {breadth.topLosers.length === 0 ? (
                <p className="text-xs text-slate-500">No declining stocks.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {breadth.topLosers.map((item) => (
                    <div
                      key={item.ticker}
                      className="flex items-center justify-between py-2 text-xs"
                    >
                      <span className="font-mono font-semibold text-slate-900 dark:text-white">
                        {cleanTickerName(item.ticker)}
                      </span>
                      <div className="flex items-center gap-3 font-mono tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          ₹{item.currentPrice.toFixed(1)}
                        </span>
                        <span className="w-14 text-right font-semibold text-red-700 dark:text-red-400">
                          {formatSigned(item.pctChangeLive)}%
                        </span>
                        <span className="w-14 text-right text-[11px] text-slate-400">
                          {formatSigned(item.pctChangeAt0925)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Compact heatmap strip of all tracked Nifty stocks */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                All {breadth.stocks.length} Tracked Nifty Heavyweights
              </h3>
              <span className="text-[11px] text-slate-400 font-mono">
                Updated {fetchedAtIst}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-7 gap-1.5">
              {breadth.stocks.map((item) => {
                const cls =
                  item.pctChangeLive > 0
                    ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200/80 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300'
                    : item.pctChangeLive < 0
                    ? 'bg-red-50 dark:bg-red-950/35 border-red-200/80 dark:border-red-900/60 text-red-800 dark:text-red-300'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300';
                return (
                  <div
                    key={item.ticker}
                    className={`px-2 py-1.5 rounded-lg border flex flex-col ${cls}`}
                  >
                    <span className="text-[10px] font-mono font-bold truncate">
                      {cleanTickerName(item.ticker)}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums font-medium">
                      {formatSigned(item.pctChangeLive)}%
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
