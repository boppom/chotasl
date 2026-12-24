import { StrategyConfig } from '../types/strategy';

interface StrategyLogicViewProps {
  config: StrategyConfig;
}

const SECTORS = [
  { name: 'Nifty IT', yf: '^CNXIT', fyers: 'NSE:NIFTYIT-INDEX' },
  { name: 'Nifty Pharma', yf: '^CNXPHARMA', fyers: 'NSE:NIFTYPHARMA-INDEX' },
  { name: 'Nifty Media', yf: '^CNXMEDIA', fyers: 'NSE:NIFTYMEDIA-INDEX' },
  { name: 'Nifty Auto', yf: '^CNXAUTO', fyers: 'NSE:NIFTYAUTO-INDEX' },
  { name: 'Nifty Bank', yf: '^NSEBANK', fyers: 'NSE:NIFTYBANK-INDEX' },
  { name: 'Nifty Metal', yf: '^CNXMETAL', fyers: 'NSE:NIFTYMETAL-INDEX' },
  { name: 'Nifty FMCG', yf: '^CNXFMCG', fyers: 'NSE:NIFTYFMCG-INDEX' },
  { name: 'Nifty Fin Service', yf: 'NIFTY_FIN_SERVICE.NS', fyers: 'NSE:FINNIFTY-INDEX' },
  { name: 'Nifty Realty', yf: '^CNXREALTY', fyers: 'NSE:NIFTYREALTY-INDEX' },
  { name: 'Nifty Energy', yf: '^CNXENERGY', fyers: 'NSE:NIFTYENERGY-INDEX' },
  { name: 'Nifty PSU Bank', yf: '^CNXPSUBANK', fyers: 'NSE:NIFTYPSUBANK-INDEX' },
];

export function StrategyLogicView({ config }: StrategyLogicViewProps) {
  return (
    <div className="space-y-10 max-w-4xl">
      <div className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          3-Step Strategy Specification
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
          Exact rules implemented identically inside <span className="font-mono text-slate-900 dark:text-slate-200">nse_screener.py</span> and the interactive Replay Desk engine.
        </p>
      </div>

      {/* Step 1 */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
          01. Market Sentiment &amp; Stock Selection (09:25 – 09:30 AM IST)
        </h2>
        <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300 leading-relaxed list-disc pl-5">
          <li>Ignore the first 10 minutes of opening volatility (09:15 – 09:25 AM IST).</li>
          <li>
            Measure Nifty 50 Advances vs Declines at 09:25 AM IST: <strong className="text-red-700 dark:text-red-400">Declines &gt; Advances → SHORT</strong>, <strong className="text-emerald-700 dark:text-emerald-400">Advances &gt; Declines → LONG</strong>.
          </li>
          <li>
            Rank the 11 major NSE sectoral indices and select the single largest negative % change sector (SHORT) or largest positive % change sector (LONG).
          </li>
          <li>
            Restrict strictly to F&amp;O constituents inside that sector. Exclude any stock that has already moved more than <span className="font-mono">±{config.maxMovePct.toFixed(1)}%</span> or hit upper/lower circuit by 09:25–09:30 AM IST.
          </li>
          <li>
            Sort eligible stocks by 09:25 % change so Top Losers lead on SHORT days and Top Gainers lead on LONG days.
          </li>
        </ul>
      </section>

      {/* Step 2 */}
      <section className="space-y-3 pt-6 border-t border-slate-200 dark:border-slate-800">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
          02. Entry Setup (5-Minute Timeframe, After 09:30 AM IST)
        </h2>
        <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
          Skip signal generation on candles 1–3 (<span className="font-mono">09:15–09:20</span>, <span className="font-mono">09:20–09:25</span>, <span className="font-mono">09:25–09:30</span>), while still seeding the running <span className="font-mono">day_lowest_volume</span> baseline starting from the 09:15 AM candle.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
          <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 space-y-2">
            <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">
              SHORT Setup (Bearish Bias)
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li>Wait for a <strong>Green candle</strong> (<span className="font-mono">Close &gt; Open</span>).</li>
              <li>Condition: <span className="font-mono">Volume &lt; prev_day_lowest_volume</span>.</li>
              <li>Pending Sell-Stop placed <span className="font-mono">{config.triggerBufferPct}%</span> below signal Low.</li>
              <li>Stop Loss at signal High.</li>
              <li><strong>Trailing rule:</strong> If price drifts higher without breaking Low and a newer Green bar posts strictly lower volume, cancel and trail the Sell-Stop to the new Low.</li>
            </ul>
          </div>

          <div className="p-4 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 space-y-2">
            <h3 className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
              LONG Setup (Bullish Bias)
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4 leading-relaxed">
              <li>Wait for a <strong>Red candle</strong> (<span className="font-mono">Close &lt; Open</span>).</li>
              <li>Condition: <span className="font-mono">Volume &lt; prev_day_lowest_volume</span>.</li>
              <li>Pending Buy-Stop placed <span className="font-mono">{config.triggerBufferPct}%</span> above signal High.</li>
              <li>Stop Loss at signal Low.</li>
              <li><strong>Trailing rule:</strong> If price drifts lower without breaking High and a newer Red bar posts strictly lower volume, cancel and trail the Buy-Stop to the new High.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Step 3 */}
      <section className="space-y-3 pt-6 border-t border-slate-200 dark:border-slate-800">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
          03. Risk Management, Exits &amp; Re-entries
        </h2>
        <div className="px-4 py-3 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md font-mono text-xs text-slate-800 dark:text-slate-200">
          qty = floor({config.riskPerTrade} / abs(entry_price - stop_loss))
        </div>
        <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300 leading-relaxed list-disc pl-5">
          <li>
            <strong>1:2 Partial Booking:</strong> Close 50% of quantity at 1:2 Risk-to-Reward and move the Stop Loss of the remaining 50% to Cost (entry price).
          </li>
          <li>
            <strong>Option A (Time Exit):</strong> Exit remaining 50% at <span className="font-mono">{config.timeExitHm} IST</span>.
          </li>
          <li>
            <strong>Option B (EMA {config.emaPeriod} Trail):</strong> For Shorts, exit remaining 50% when a candle closes above EMA {config.emaPeriod} and its High is broken. For Longs, exit when a candle closes below EMA {config.emaPeriod} and its Low is broken.
          </li>
          <li>
            <strong>Max Re-entries:</strong> Maximum <span className="font-mono">{config.maxReentries}</span> attempts per stock per day; ticker is locked once stopped out {config.maxReentries} times.
          </li>
        </ul>
      </section>

      {/* Sector Symbol Mapping Table */}
      <section className="space-y-3 pt-6 border-t border-slate-200 dark:border-slate-800">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
          11 NSE Sectoral Index Mapping (yfinance → Fyers API v3)
        </h2>
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
                <th className="py-2 px-3 text-left font-medium">Sector Index</th>
                <th className="py-2 px-3 text-left font-medium">yfinance Symbol</th>
                <th className="py-2 px-3 text-left font-medium">Fyers API v3 Symbol</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 font-mono">
              {SECTORS.map((sec) => (
                <tr key={sec.name}>
                  <td className="py-2 px-3 font-sans text-slate-900 dark:text-slate-100 font-medium">
                    {sec.name}
                  </td>
                  <td className="py-2 px-3 text-slate-600 dark:text-slate-300">{sec.yf}</td>
                  <td className="py-2 px-3 text-blue-700 dark:text-sky-400">{sec.fyers}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
