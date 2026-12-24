import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { cleanTickerName } from '../lib/atmStrike';
import { formatInr, formatPct } from '../lib/optionPricing';
import {
  BacktestReport,
  BacktestTimeframe,
  ExitMode,
  StrategyConfig,
} from '../types/strategy';

interface BacktestViewProps {
  config: StrategyConfig;
}

type TradeOutcomeFilter = 'ALL' | 'WIN' | 'LOSS' | 'BE';

export function BacktestView({ config }: BacktestViewProps) {
  const [timeframe, setTimeframe] = useState<BacktestTimeframe>('1y_60m');
  const [exitMode, setExitMode] = useState<ExitMode>(config.exitMode);
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | 'FNO' | 'CASH'>('ALL');
  const [riskPerTrade, setRiskPerTrade] = useState<number>(config.riskPerTrade);
  const [includeCharges, setIncludeCharges] = useState<boolean>(true);
  const [report, setReport] = useState<BacktestReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [tradeFilter, setTradeFilter] = useState<TradeOutcomeFilter>('ALL');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const runBacktest = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          timeframe,
          risk: String(riskPerTrade),
          buffer: String(config.triggerBufferPct),
          maxMove: String(config.maxMovePct),
          maxReentries: String(config.maxReentries),
          emaPeriod: String(config.emaPeriod),
          exitMode,
          segment: segmentFilter,
          charges: includeCharges ? '1' : '0',
        });
        if (force) params.set('force', '1');
        const resp = await fetch(`/api/backtest/run?${params.toString()}`);
        const rawText = await resp.text();
        let json: (BacktestReport & { error?: string }) | null = null;
        try {
          json = JSON.parse(rawText) as BacktestReport & { error?: string };
        } catch {
          const ct = resp.headers.get('content-type') || 'unknown';
          setError(
            `Backtest API returned HTTP ${resp.status} (${ct}) instead of JSON. Check that /api/backtest/run is deployed.`
          );
          return;
        }
        if (!resp.ok || !json.ok) {
          setError(json.error || `Backtest failed to run (HTTP ${resp.status}).`);
          return;
        }
        setReport(json);
        setHoveredIdx(null);
      } catch {
        setError('Could not reach backtest backend (/api/backtest/run).');
      } finally {
        setLoading(false);
      }
    },
    [
      timeframe,
      riskPerTrade,
      config.triggerBufferPct,
      config.maxMovePct,
      config.maxReentries,
      config.emaPeriod,
      exitMode,
      segmentFilter,
      includeCharges,
    ]
  );

  useEffect(() => {
    void runBacktest(false);
  }, [runBacktest]);

  const filteredTrades = useMemo(() => {
    if (!report) return [];
    return report.recentTrades.filter((t) =>
      tradeFilter === 'ALL' ? true : t.outcome === tradeFilter
    );
  }, [report, tradeFilter]);

  const curve = report?.equityCurve ?? [];
  const svgW = 880;
  const svgH = 220;
  const padL = 62;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const innerW = svgW - padL - padR;
  const innerH = svgH - padT - padB;

  const chartStats = useMemo(() => {
    if (curve.length === 0) return null;
    const vals = curve.map((p) => p.cumulativeNetPnl);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0, ...vals);
    const span = Math.max(maxV - minV, 100);
    const xOf = (i: number) =>
      padL + (curve.length > 1 ? (i / (curve.length - 1)) * innerW : innerW / 2);
    const yOf = (v: number) => padT + ((maxV - v) / span) * innerH;
    const zeroY = yOf(0);
    const linePath = curve
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.cumulativeNetPnl).toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L ${xOf(curve.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L ${xOf(0).toFixed(1)} ${zeroY.toFixed(1)} Z`;
    return { minV, maxV, xOf, yOf, zeroY, linePath, areaPath };
  }, [curve, innerW, innerH]);

  const hoveredPoint =
    hoveredIdx !== null && curve[hoveredIdx] ? curve[hoveredIdx] : null;

  const maxMonthlyAbs = useMemo(() => {
    if (!report?.monthly.length) return 1000;
    return Math.max(1000, ...report.monthly.map((m) => Math.abs(m.netPnl)));
  }, [report]);

  const isProfitable = (report?.netPnl ?? 0) > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Strategy Backtest (Win / Loss &amp; Profitability)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Real historical NSE test across all 11 sectors (top 2 sectors daily, F&amp;O + Cash, max 2 attempts/stock/day).
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void runBacktest(true)}
          className="min-h-[40px] inline-flex items-center justify-center gap-2 px-4 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          {loading ? 'Running Backtest...' : 'Re-run Fresh'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
          {(
            [
              ['1y_60m', '1 Year (60m)'],
              ['60d_5m', 'Last 60 Days (5m)'],
            ] as [BacktestTimeframe, string][]
          ).map(([tf, label]) => (
            <button
              key={tf}
              type="button"
              disabled={loading}
              onClick={() => setTimeframe(tf)}
              className={`min-h-[36px] px-3 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                timeframe === tf
                  ? 'bg-slate-900 text-white dark:bg-blue-600 shadow-xs'
                  : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <select
          aria-label="Segment filter"
          value={segmentFilter}
          onChange={(e) => setSegmentFilter(e.target.value as 'ALL' | 'FNO' | 'CASH')}
          className="min-h-[40px] px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
        >
          <option value="ALL">All (F&amp;O + Cash)</option>
          <option value="FNO">Only F&amp;O Stocks</option>
          <option value="CASH">Only Cash Equity</option>
        </select>

        <select
          aria-label="Exit mode"
          value={exitMode}
          onChange={(e) => setExitMode(e.target.value as ExitMode)}
          className="min-h-[40px] px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
        >
          <option value="both">Exit: Both (EMA 10 + 15:15)</option>
          <option value="time">Exit: Time Only (15:15)</option>
          <option value="ema10">Exit: EMA 10 Trail</option>
        </select>

        <select
          aria-label="Risk per trade"
          value={riskPerTrade}
          onChange={(e) => setRiskPerTrade(Number(e.target.value))}
          className="min-h-[40px] px-3 text-xs font-mono font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
        >
          {[500, 1000, 2000, 5000].map((r) => (
            <option key={r} value={r}>
              Risk ₹{r.toLocaleString('en-IN')} / trade
            </option>
          ))}
        </select>

        <label className="min-h-[40px] inline-flex items-center gap-2 px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={includeCharges}
            onChange={(e) => setIncludeCharges(e.target.checked)}
            className="rounded accent-blue-600"
          />
          Deduct Est. Charges
        </label>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {loading && !report && (
        <div className="space-y-4">
          <div className="h-24 rounded-2xl bg-slate-200/70 dark:bg-slate-900 animate-pulse border border-slate-200 dark:border-slate-800" />
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-24 rounded-2xl bg-slate-200/70 dark:bg-slate-900 animate-pulse" />
            ))}
          </div>
          <div className="h-56 rounded-2xl bg-slate-200/70 dark:bg-slate-900 animate-pulse" />
        </div>
      )}

      {report && (
        <>
          <section
            className={`p-5 rounded-2xl border ${
              isProfitable
                ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/70'
                : 'bg-red-50/70 dark:bg-red-950/25 border-red-200 dark:border-red-900/70'
            } space-y-2`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isProfitable ? (
                  <TrendingUp className="w-5 h-5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                ) : (
                  <TrendingDown className="w-5 h-5 text-red-700 dark:text-red-400" aria-hidden="true" />
                )}
                <h2
                  className={`text-lg font-bold ${
                    isProfitable
                      ? 'text-emerald-800 dark:text-emerald-300'
                      : 'text-red-800 dark:text-red-300'
                  }`}
                >
                  {isProfitable
                    ? `Net Profitable: +${formatInr(report.netPnl)} (+${formatPct(report.netReturnOnRefCapPct)})`
                    : `Net Losing: ${formatInr(report.netPnl)} (${formatPct(report.netReturnOnRefCapPct)})`}
                </h2>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {report.startDate} → {report.endDate} · {report.tradingDays} trading days · {report.symbolsScanned} stocks
              </span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {report.timeframeLabel}: Across <strong>{report.totalTrades} trades</strong>, the strategy won{' '}
              <strong>{report.wins} ({report.winRatePct.toFixed(1)}%)</strong> and lost{' '}
              <strong>{report.losses}</strong> (breakeven {report.breakeven}), with a Profit Factor of{' '}
              <strong>{report.profitFactor !== null ? report.profitFactor.toFixed(2) : '∞'}</strong> and
              Gross P&amp;L of <strong>{report.grossPnl >= 0 ? '+' : ''}{formatInr(report.grossPnl)}</strong>{' '}
              (Est. charges: {formatInr(report.totalCharges)}).{' '}
              {report.dataNote}
            </p>
          </section>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Net P&amp;L ({includeCharges ? 'After Chg' : 'Gross'})
              </div>
              <div
                className={`text-lg font-bold font-mono tabular-nums ${
                  report.netPnl >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {report.netPnl >= 0 ? '+' : ''}
                {formatInr(report.netPnl)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {formatPct(report.netReturnOnRefCapPct, 2, true)} on {formatInr(report.referenceCapital)}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Win Rate</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {report.winRatePct.toFixed(1)}%
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {report.wins}W · {report.losses}L · {report.breakeven}BE
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Profit Factor</div>
              <div
                className={`text-lg font-bold font-mono tabular-nums ${
                  (report.profitFactor ?? 0) >= 1.2
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : (report.profitFactor ?? 0) >= 1.0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {report.profitFactor !== null ? report.profitFactor.toFixed(2) : '∞'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Exp {report.expectancyAmt >= 0 ? '+' : ''}
                {formatInr(report.expectancyAmt)} / trade
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Max Drawdown</div>
              <div className="text-lg font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
                -{formatInr(report.maxDrawdownAmt)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                -{report.maxDrawdownPct.toFixed(2)}% of ref cap
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Avg Win / Loss</div>
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white leading-tight">
                <span className="text-emerald-700 dark:text-emerald-400">
                  +{formatInr(report.avgWinAmt)}
                </span>
                {' / '}
                <span className="text-red-700 dark:text-red-400">
                  {formatInr(report.avgLossAmt)}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Avg R: {report.avgR >= 0 ? '+' : ''}{report.avgR.toFixed(2)}R
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Profitable Days</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {report.dayWinRatePct.toFixed(1)}%
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {report.winningDays}G / {report.losingDays}R · Max {report.longestWinStreak}W/{report.longestLossStreak}L
              </div>
            </div>
          </div>

          <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Cumulative Equity Curve ({includeCharges ? 'Net After Est. Charges' : 'Gross P&L'})
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {hoveredPoint
                  ? `${hoveredPoint.date} · Day ${hoveredPoint.dayPnl >= 0 ? '+' : ''}${formatInr(hoveredPoint.dayPnl)} · Cum ${hoveredPoint.cumulativeNetPnl >= 0 ? '+' : ''}${formatInr(hoveredPoint.cumulativeNetPnl)} (${hoveredPoint.tradesCount} trades)`
                  : 'Hover chart to inspect any day'}
              </span>
            </div>

            {chartStats && (
              <div className="overflow-x-auto">
                <svg
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="w-full min-w-[520px] h-56 select-none"
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <line
                    x1={padL}
                    x2={svgW - padR}
                    y1={chartStats.zeroY}
                    y2={chartStats.zeroY}
                    stroke="currentColor"
                    className="text-slate-300 dark:text-slate-700"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={padL - 8}
                    y={padT + 4}
                    textAnchor="end"
                    className="fill-slate-400 text-[10px] font-mono"
                  >
                    {formatInr(chartStats.maxV)}
                  </text>
                  <text
                    x={padL - 8}
                    y={svgH - padB}
                    textAnchor="end"
                    className="fill-slate-400 text-[10px] font-mono"
                  >
                    {formatInr(chartStats.minV)}
                  </text>
                  <path
                    d={chartStats.areaPath}
                    className={
                      isProfitable
                        ? 'fill-emerald-500/15 dark:fill-emerald-400/15'
                        : 'fill-red-500/15 dark:fill-red-400/15'
                    }
                  />
                  <path
                    d={chartStats.linePath}
                    fill="none"
                    strokeWidth={2}
                    className={
                      isProfitable
                        ? 'stroke-emerald-600 dark:stroke-emerald-400'
                        : 'stroke-red-600 dark:stroke-red-400'
                    }
                  />
                  <text x={padL} y={svgH - 6} className="fill-slate-400 text-[10px] font-mono">
                    {report.startDate}
                  </text>
                  <text
                    x={svgW - padR}
                    y={svgH - 6}
                    textAnchor="end"
                    className="fill-slate-400 text-[10px] font-mono"
                  >
                    {report.endDate}
                  </text>
                  {hoveredIdx !== null && hoveredPoint && (
                    <circle
                      cx={chartStats.xOf(hoveredIdx)}
                      cy={chartStats.yOf(hoveredPoint.cumulativeNetPnl)}
                      r={4}
                      className={
                        hoveredPoint.cumulativeNetPnl >= 0
                          ? 'fill-emerald-600 dark:fill-emerald-400'
                          : 'fill-red-600 dark:fill-red-400'
                      }
                    />
                  )}
                  {curve.map((pt, i) => {
                    const step = curve.length > 1 ? innerW / (curve.length - 1) : innerW;
                    return (
                      <rect
                        key={pt.date}
                        x={chartStats.xOf(i) - step / 2}
                        y={padT}
                        width={Math.max(step, 4)}
                        height={innerH}
                        fill="transparent"
                        onMouseEnter={() => setHoveredIdx(i)}
                      />
                    );
                  })}
                </svg>
              </div>
            )}
          </section>

          <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Month-by-Month Results
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 text-left font-medium">Month</th>
                    <th className="py-2 px-3 text-right font-medium">Trades</th>
                    <th className="py-2 px-3 text-right font-medium">W / L / BE</th>
                    <th className="py-2 px-3 text-right font-medium">Win %</th>
                    <th className="py-2 px-3 text-left font-medium w-44">Net Curve</th>
                    <th className="py-2 px-3 text-right font-medium">Charges</th>
                    <th className="py-2 pl-3 text-right font-medium">Net P&amp;L (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono tabular-nums">
                  {report.monthly.map((m) => {
                    const width = Math.min(100, (Math.abs(m.netPnl) / maxMonthlyAbs) * 100);
                    return (
                      <tr key={m.month}>
                        <td className="py-2.5 pr-3 font-sans font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {m.label}
                        </td>
                        <td className="py-2.5 px-3 text-right">{m.trades}</td>
                        <td className="py-2.5 px-3 text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {m.wins} / {m.losses} / {m.breakeven}
                        </td>
                        <td className="py-2.5 px-3 text-right">{m.winRatePct.toFixed(1)}%</td>
                        <td className="py-2.5 px-3">
                          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                m.netPnl >= 0 ? 'bg-emerald-600' : 'bg-red-600'
                              }`}
                              style={{ width: `${width}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-500 dark:text-slate-400">
                          {formatInr(m.charges)}
                        </td>
                        <td
                          className={`py-2.5 pl-3 text-right font-semibold whitespace-nowrap ${
                            m.netPnl >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {m.netPnl >= 0 ? '+' : ''}
                          {formatInr(m.netPnl)} ({formatPct(m.returnPct, 2, true)})
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {[
              { title: 'F&O vs Cash Equity', rows: report.bySegment },
              { title: 'LONG (CE) vs SHORT (PE)', rows: report.bySide },
              { title: 'Performance by Sector', rows: report.bySector },
            ].map((block) => (
              <section
                key={block.title}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{block.title}</h3>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                  {block.rows.map((r) => (
                    <div key={r.label} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">
                          {r.label}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {r.trades} trades · {r.winRatePct.toFixed(1)}% win · PF{' '}
                          {r.profitFactor !== null ? r.profitFactor.toFixed(2) : '∞'}
                        </div>
                      </div>
                      <span
                        className={`font-mono tabular-nums font-bold shrink-0 ${
                          r.netPnl >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {r.netPnl >= 0 ? '+' : ''}
                        {formatInr(r.netPnl)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>

          <section className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Recent Simulated Trades ({filteredTrades.length})
              </h2>
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg">
                {(['ALL', 'WIN', 'LOSS', 'BE'] as TradeOutcomeFilter[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setTradeFilter(k)}
                    className={`min-h-[30px] px-2.5 text-[11px] font-semibold rounded-md transition-colors ${
                      tradeFilter === k
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2 px-2 text-left font-medium">Date</th>
                    <th className="py-2 px-2 text-left font-medium">Stock</th>
                    <th className="py-2 px-2 text-left font-medium">Seg</th>
                    <th className="py-2 px-2 text-left font-medium">Side</th>
                    <th className="py-2 px-2 text-right font-medium">Entry → Exit</th>
                    <th className="py-2 px-2 text-left font-medium">Reason</th>
                    <th className="py-2 px-2 text-right font-medium">Cap (5x)</th>
                    <th className="py-2 px-2 text-right font-medium">P&amp;L (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredTrades.map((t, i) => (
                    <tr key={`${t.date}-${t.ticker}-${t.entryTime}-${i}`}>
                      <td className="py-2 px-2 whitespace-nowrap text-slate-500 dark:text-slate-400">
                        {t.date}
                      </td>
                      <td className="py-2 px-2 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {cleanTickerName(t.ticker)}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap text-slate-500 dark:text-slate-400">
                        {t.segment}
                      </td>
                      <td
                        className={`py-2 px-2 font-semibold whitespace-nowrap ${
                          t.side === 'LONG'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {t.side}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {t.entryPrice.toFixed(1)} → {t.exitPrice.toFixed(1)}
                      </td>
                      <td className="py-2 px-2 font-sans text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {t.exitReason}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {formatInr(t.capitalMargin)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-bold whitespace-nowrap ${
                          t.netPnl > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : t.netPnl < 0
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {t.netPnl > 0 ? '+' : ''}
                        {formatInr(t.netPnl)} ({formatPct(t.returnPct, 2, true)})
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
