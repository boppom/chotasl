import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { buildCliCommand } from '../lib/pythonTemplates';
import {
  REPLAY_SCENARIOS,
  SESSION_TIMES,
  evaluateStockReplay,
  formatVolCompact,
  getScenarioBias,
} from '../lib/replayEngine';
import { StrategyConfig, TradeStatus } from '../types/strategy';

interface CliPreviewViewProps {
  config: StrategyConfig;
  selectedScenarioId: string;
  onSelectScenario: (id: string) => void;
  candleIndex: number;
}

const RICH_STATUS_CLASS: Record<TradeStatus, string> = {
  WATCHING: 'text-slate-400',
  'PENDING TRIGGER': 'text-amber-300 font-semibold',
  TRIGGERED: 'text-cyan-300 font-semibold',
  '1:2 BOOKED': 'text-emerald-400 font-semibold',
  'SL HIT': 'text-red-400 font-semibold',
  'LOCKED (MAX SL)': 'text-red-500',
  'EXITED (TIME)': 'text-emerald-400 font-semibold',
  'EXITED (EMA10)': 'text-emerald-400 font-semibold',
  EXCLUDED: 'text-red-400/60',
};

export function CliPreviewView({
  config,
  selectedScenarioId,
  onSelectScenario,
  candleIndex,
}: CliPreviewViewProps) {
  const [copied, setCopied] = useState(false);
  const scenario = useMemo(
    () => REPLAY_SCENARIOS.find((s) => s.id === selectedScenarioId) ?? REPLAY_SCENARIOS[0],
    [selectedScenarioId]
  );
  const bias = getScenarioBias(scenario);
  const safeIdx = Math.min(candleIndex, SESSION_TIMES.length - 1);
  const barTime = SESSION_TIMES[safeIdx];
  const command = buildCliCommand(config);

  const snapshots = useMemo(() => {
    return scenario.stocks
      .map((st) => evaluateStockReplay(st, bias, config, safeIdx))
      .sort((a, b) =>
        bias === 'LONG'
          ? b.pctChangeAt0925 - a.pctChangeAt0925
          : a.pctChangeAt0925 - b.pctChangeAt0925
      );
  }, [scenario, bias, config, safeIdx]);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = command;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Rich CLI Dashboard Preview
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Exact terminal layout rendered by <span className="font-mono">render_dashboard()</span> in <span className="font-mono">nse_screener.py</span> using the sample replay session at {barTime} IST.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {REPLAY_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSelectScenario(sc.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                selectedScenarioId === sc.id
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {sc.title}
            </button>
          ))}
        </div>
      </div>

      {/* Terminal Shell */}
      <div className="rounded-lg border border-slate-800 bg-[#0A0F1C] text-slate-200 font-mono text-[12px] overflow-hidden">
        {/* Prompt Row */}
        <div className="flex items-center justify-between gap-4 px-5 py-3 bg-[#111827] border-b border-slate-800">
          <div className="overflow-x-auto whitespace-nowrap text-slate-300">
            <span className="text-emerald-400 mr-2">$</span>
            <span>{command}</span>
          </div>
          <button
            type="button"
            onClick={copyCommand}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-sans font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded transition-colors shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" aria-hidden="true" />
                Copy
              </>
            )}
          </button>
        </div>

        {/* Rich Panel Header */}
        <div className="p-5 space-y-4">
          <div className="rounded-md border border-blue-500/70 px-4 py-3 space-y-1">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span className="font-bold text-white">NSE F&amp;O INTRADAY SCREENER</span>
              <span className="text-cyan-300">Mode: {config.runMode.toUpperCase()}</span>
              <span className="text-cyan-300">Provider: {config.dataProvider}</span>
              <span className="text-slate-200">
                IST: {scenario.date} {barTime}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>
                <span className="text-slate-400">Market Bias: </span>
                <span className={bias === 'LONG' ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}>
                  {bias}
                </span>{' '}
                <span className="text-slate-200">
                  (Adv {scenario.niftyAdvances} / Dec {scenario.niftyDeclines})
                </span>
              </span>
              <span>
                <span className="text-slate-400">Sector: </span>
                <span className={bias === 'LONG' ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}>
                  {scenario.selectedSector} ({scenario.sectors[0].changePct > 0 ? '+' : ''}
                  {scenario.sectors[0].changePct.toFixed(2)}%)
                </span>
              </span>
              <span className="text-amber-300">
                Risk/Trade: INR {config.riskPerTrade.toLocaleString('en-IN')}
              </span>
            </div>
          </div>

          {/* Rich Table */}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left tabular-nums">
              <thead>
                <tr className="border-b-2 border-slate-500 text-cyan-300">
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">Ticker</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">% Chg</th>
                  <th className="py-2 px-2 text-center font-semibold whitespace-nowrap">Sig Time</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Sig Vol / Prev Low</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Trigger</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">SL</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">SL Pts</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">1:2 Target</th>
                  <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Qty</th>
                  <th className="py-2 px-2 text-center font-semibold whitespace-nowrap">Att</th>
                  <th className="py-2 px-2 font-semibold whitespace-nowrap">Exit Plan (A / B)</th>
                  <th className="py-2 pl-2 font-semibold whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {snapshots.map((st) => {
                  const sig = st.activeSignal;
                  const trig = st.entryPrice ?? sig?.triggerPrice ?? null;
                  const sl = st.currentSL ?? sig?.stopLoss ?? null;
                  const tgt = st.target1to2 ?? sig?.targetPrice ?? null;
                  const qty = st.qtyInitial || sig?.quantity || 0;
                  return (
                    <tr key={st.ticker} className="hover:bg-slate-900/70">
                      <td className="py-2 pr-3 font-bold text-white whitespace-nowrap">
                        {st.ticker.replace('.NS', '')}
                      </td>
                      <td
                        className={`py-2 px-2 text-right whitespace-nowrap ${
                          st.pctChange > 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {st.pctChange > 0 ? '+' : ''}
                        {st.pctChange.toFixed(2)}%
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {sig ? sig.candleTime : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {sig
                          ? `${formatVolCompact(sig.candleVolume)} / ${formatVolCompact(sig.prevDayLowestVolume)}`
                          : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {trig !== null ? trig.toFixed(2) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {sl !== null ? sl.toFixed(2) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {sig ? sig.slPoints.toFixed(2) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {tgt !== null ? tgt.toFixed(2) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {qty > 0 ? qty : '-'}
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {st.attemptsUsed}/{config.maxReentries}
                      </td>
                      <td className="py-2 px-2 text-slate-300 whitespace-nowrap">
                        {st.excludedReason
                          ? st.excludedReason
                          : `A: ${st.optionATimeExitNote} | B: ${st.optionBEmaExitNote}`}
                      </td>
                      <td className={`py-2 pl-2 whitespace-nowrap ${RICH_STATUS_CLASS[st.status]}`}>
                        {st.status}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pt-2 text-slate-500 text-[11px]">
            {config.runMode === 'live'
              ? `Next 5-min candle scan scheduled at close + ${config.pollBufferSec}s buffer (Ctrl+C to stop)...`
              : `Backtest snapshot complete for ${scenario.date} (${barTime} IST). Adjust parameters or switch to Replay Desk to scrub candle-by-candle.`}
          </div>
        </div>
      </div>
    </div>
  );
}
