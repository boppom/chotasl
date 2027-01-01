import { useCallback, useEffect, useState } from 'react';
import { BarChart3, RefreshCw } from 'lucide-react';
import type { NiftyBacktestReport } from '../lib/niftyBacktestEngine';
import type { NiftyAlgoConfig } from '../lib/niftyScreenerEngine';

interface NiftyBacktestPanelProps {
  config: NiftyAlgoConfig;
}

function formatInr(n: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(n);
}

export function NiftyBacktestPanel({ config }: NiftyBacktestPanelProps) {
  const [timeframe, setTimeframe] = useState<'1y' | '60d_5m'>('60d_5m');
  const [includeCharges, setIncludeCharges] = useState(true);
  const [report, setReport] = useState<NiftyBacktestReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runBacktest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        timeframe,
        strikeMode: config.strikeMode,
        lots: String(config.lots),
        slPoints: String(config.slPoints),
        targetPoints: String(config.targetPoints),
        trailingSl: config.trailingSlEnabled ? '1' : '0',
        useVolumeFilter: config.useVolumeFilter ? '1' : '0',
        useVwapFilter: config.useVwapFilter ? '1' : '0',
        maxTradesPerDay: String(config.maxTradesPerDay),
        windowStartHm: config.windowStartHm,
        windowEndHm: config.windowEndHm,
        squareOffHm: config.squareOffHm,
        includeCharges: includeCharges ? '1' : '0',
      });
      const resp = await fetch(`/api/nifty/backtest?${params.toString()}`, {
        credentials: 'include',
      });
      const json = (await resp.json()) as NiftyBacktestReport & { error?: string };
      if (!resp.ok || !json.ok) {
        setError(json.error || `Backtest failed (HTTP ${resp.status}).`);
        return;
      }
      setReport(json);
    } catch {
      setError('Network error running 1-year NIFTY backtest.');
    } finally {
      setLoading(false);
    }
  }, [timeframe, includeCharges, config]);

  // Run automatically on first mount so month-wise 1Y results are visible immediately
  useEffect(() => {
    void runBacktest();
  }, [runBacktest]);

  const maxAbsMonthPnl = report
    ? Math.max(1, ...report.monthly.map((m) => Math.abs(m.netPnl)))
    : 1;

  // Compact Equity Curve SVG
  const renderEquityCurve = () => {
    if (!report || report.equityCurve.length < 2) return null;
    const w = 900;
    const h = 140;
    const px = 12;
    const py = 12;
    const vals = report.equityCurve.map((p) => p.cumulativeNetPnl);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0, ...vals);
    const span = Math.max(1, maxV - minV);
    const xAt = (i: number) => px + (i / (report.equityCurve.length - 1)) * (w - px * 2);
    const yAt = (v: number) => py + ((maxV - v) / span) * (h - py * 2);
    const path = report.equityCurve
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.cumulativeNetPnl).toFixed(1)}`)
      .join(' ');
    const zeroY = yAt(0);
    const positive = report.netPnl >= 0;

    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
          <span>Cumulative Net P&amp;L Equity Curve ({report.startDate} → {report.endDate})</span>
          <span className={positive ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-red-600 dark:text-red-400 font-bold'}>
            {positive ? '+' : ''}{formatInr(report.netPnl)}
          </span>
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-32 block" role="img" aria-label="1-Year NIFTY Equity Curve">
          <line x1={px} x2={w - px} y1={zeroY} y2={zeroY} className="stroke-slate-300 dark:stroke-slate-700" strokeDasharray="4 4" />
          <path d={path} fill="none" stroke={positive ? '#10b981' : '#ef4444'} strokeWidth="2.2" />
        </svg>
      </div>
    );
  };

  return (
    <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-0.5">
          <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-blue-600 dark:text-sky-400" />
            <span>Last 1-Year Month-Wise Backtest ({config.strikeMode})</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {report ? `${report.timeframeLabel} · ${report.tradingDays} trading days · ${report.totalCandles} bars · ${config.lots}L (${report.qty} qty)` : 'Running Dual-SuperTrend (12,1 & 14,2) backtest…'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setTimeframe('60d_5m')}
              className={`min-h-[32px] px-2.5 rounded-md font-semibold ${
                timeframe === '60d_5m'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              60D 5-Min (Exact)
            </button>
            <button
              type="button"
              onClick={() => setTimeframe('1y')}
              className={`min-h-[32px] px-2.5 rounded-md font-semibold ${
                timeframe === '1y'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              1 Year (Monthly)
            </button>
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeCharges}
              onChange={(e) => setIncludeCharges(e.target.checked)}
              className="w-3.5 h-3.5 accent-blue-600"
            />
            Charges
          </label>

          <button
            type="button"
            disabled={loading}
            onClick={() => void runBacktest()}
            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Running…' : 'Run Backtest'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {report && (
        <>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
            {report.dataNote}
          </p>

          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs font-mono tabular-nums">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Trades</div>
              <div className="text-base font-bold text-slate-900 dark:text-white">{report.totalTrades}</div>
              <div className="text-[10px] text-slate-500">{report.wins}W / {report.losses}L</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Win Rate</div>
              <div className="text-base font-bold text-slate-900 dark:text-white">{report.winRatePct.toFixed(1)}%</div>
              <div className="text-[10px] text-slate-500">PF {report.profitFactor !== null ? report.profitFactor.toFixed(2) : '—'}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Option Points</div>
              <div className={`text-base font-bold ${report.totalPoints >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {report.totalPoints >= 0 ? '+' : ''}{report.totalPoints.toFixed(1)}
              </div>
              <div className="text-[10px] text-slate-500">{config.strikeMode}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Net P&amp;L</div>
              <div className={`text-base font-bold ${report.netPnl >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {report.netPnl >= 0 ? '+' : ''}{formatInr(report.netPnl)}
              </div>
              <div className="text-[10px] text-slate-500">Gross {formatInr(report.grossPnl)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Max Drawdown</div>
              <div className="text-base font-bold text-red-700 dark:text-red-400">-{formatInr(report.maxDrawdownAmt)}</div>
              <div className="text-[10px] text-slate-500">Charges {formatInr(report.totalCharges)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500 font-sans">Avg Win / Loss</div>
              <div className="text-sm font-bold text-emerald-700 dark:text-emerald-400">+{formatInr(report.avgWinAmt)}</div>
              <div className="text-[10px] text-red-700 dark:text-red-400">-{formatInr(report.avgLossAmt)}</div>
            </div>
          </div>

          {renderEquityCurve()}

          {/* Month-Wise Breakdown Table */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wide">
              Month-Wise Breakdown
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 uppercase">
                    <th className="py-2 pr-3">Month</th>
                    <th className="py-2 pr-3">Trades</th>
                    <th className="py-2 pr-3">W / L</th>
                    <th className="py-2 pr-3">Win %</th>
                    <th className="py-2 pr-3">Points</th>
                    <th className="py-2 pr-3">Net P&amp;L</th>
                    <th className="py-2 w-32">Distribution</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.monthly.map((m) => {
                    const widthPct = Math.min(100, (Math.abs(m.netPnl) / maxAbsMonthPnl) * 100);
                    const pos = m.netPnl >= 0;
                    return (
                      <tr key={m.monthKey}>
                        <td className="py-2 pr-3 font-semibold font-sans text-slate-900 dark:text-white whitespace-nowrap">{m.label}</td>
                        <td className="py-2 pr-3">{m.trades}</td>
                        <td className="py-2 pr-3 text-slate-600 dark:text-slate-400">{m.wins} / {m.losses}</td>
                        <td className="py-2 pr-3">{m.winRatePct.toFixed(1)}%</td>
                        <td className={`py-2 pr-3 font-semibold ${m.pnlPoints >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                          {m.pnlPoints >= 0 ? '+' : ''}{m.pnlPoints.toFixed(1)}
                        </td>
                        <td className={`py-2 pr-3 font-bold whitespace-nowrap ${pos ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                          {pos ? '+' : ''}{formatInr(m.netPnl)}
                        </td>
                        <td className="py-2">
                          <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${pos ? 'bg-emerald-500' : 'bg-red-500'}`}
                              style={{ width: `${widthPct}%` }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Simulated Trades */}
          {report.recentTrades.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wide">
                Recent Backtest Trades (Showing {Math.min(report.recentTrades.length, 60)} of {report.totalTrades})
              </h3>
              <div className="max-h-80 overflow-y-auto overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left text-[11px] font-mono tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-950 sticky top-0">
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 uppercase">
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 pr-3">Time</th>
                      <th className="py-2 pr-3">Strike ({report.strikeMode})</th>
                      <th className="py-2 pr-3">Spot E→X</th>
                      <th className="py-2 pr-3">Opt E→X</th>
                      <th className="py-2 pr-3">Net P&amp;L</th>
                      <th className="py-2 pr-3">Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {report.recentTrades.slice(0, 60).map((t) => (
                      <tr key={t.id} className={t.exitReason === 'Target Hit' ? 'bg-emerald-50/40 dark:bg-emerald-950/15' : undefined}>
                        <td className="py-1.5 px-3 whitespace-nowrap">{t.date}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{t.entryTime}→{t.exitTime}</td>
                        <td className={`py-1.5 pr-3 font-bold whitespace-nowrap ${t.side === 'CE' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                          {t.strike} {t.side}
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{t.entrySpot.toFixed(0)}→{t.exitSpot.toFixed(0)}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">₹{t.entryOptEst.toFixed(1)}→{t.exitOptEst.toFixed(1)}</td>
                        <td className={`py-1.5 pr-3 font-bold whitespace-nowrap ${t.netPnl >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                          {t.netPnl >= 0 ? '+' : ''}{formatInr(t.netPnl)}
                        </td>
                        <td className={`py-1.5 pr-3 font-sans whitespace-nowrap ${t.exitReason === 'Target Hit' ? 'text-emerald-700 dark:text-emerald-400 font-bold' : 'text-slate-600 dark:text-slate-400'}`}>{t.exitReason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
