import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Upload,
} from 'lucide-react';
import {
  REPLAY_SCENARIOS,
  SESSION_TIMES,
  evaluateStockReplay,
  formatVolCompact,
  getScenarioBias,
  parseOhlcvCsv,
} from '../lib/replayEngine';
import {
  MarketBias,
  ReplayScenario,
  StockFixture,
  StrategyConfig,
  TradeStatus,
} from '../types/strategy';
import { CandlestickChart } from './CandlestickChart';
import { ConfigPanel } from './ConfigPanel';

interface ReplayDeskViewProps {
  config: StrategyConfig;
  onConfigChange: (next: StrategyConfig) => void;
  selectedScenarioId: string;
  onSelectScenario: (id: string) => void;
  candleIndex: number;
  onCandleIndexChange: (idx: number) => void;
}

const STATUS_STYLE_MAP: Record<TradeStatus, string> = {
  WATCHING: 'text-slate-600 dark:text-slate-400',
  'PENDING TRIGGER': 'text-amber-700 dark:text-amber-400 font-semibold',
  TRIGGERED: 'text-blue-700 dark:text-sky-400 font-semibold',
  '1:2 BOOKED': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'SL HIT': 'text-red-700 dark:text-red-400 font-semibold',
  'LOCKED (MAX SL)': 'text-red-800 dark:text-red-400 font-semibold',
  'EXITED (TIME)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  'EXITED (EMA10)': 'text-emerald-700 dark:text-emerald-400 font-semibold',
  EXCLUDED: 'text-slate-400 dark:text-slate-500 line-through',
};

export function ReplayDeskView({
  config,
  onConfigChange,
  selectedScenarioId,
  onSelectScenario,
  candleIndex,
  onCandleIndexChange,
}: ReplayDeskViewProps) {
  const [selectedTicker, setSelectedTicker] = useState<string>('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [customStock, setCustomStock] = useState<StockFixture | null>(null);
  const [customBias, setCustomBias] = useState<MarketBias>('SHORT');
  const [csvError, setCsvError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const scenario: ReplayScenario = useMemo(
    () => REPLAY_SCENARIOS.find((s) => s.id === selectedScenarioId) ?? REPLAY_SCENARIOS[0],
    [selectedScenarioId]
  );

  const activeBias: MarketBias = customStock ? customBias : getScenarioBias(scenario);
  const stocks = useMemo(
    () => (customStock ? [customStock] : scenario.stocks),
    [customStock, scenario]
  );

  const maxSessionIdx = useMemo(
    () => Math.max(0, (customStock ? customStock.candles.length : SESSION_TIMES.length) - 1),
    [customStock]
  );

  const safeCandleIdx = Math.min(candleIndex, maxSessionIdx);

  const snapshots = useMemo(() => {
    const list = stocks.map((stock) =>
      evaluateStockReplay(stock, activeBias, config, safeCandleIdx)
    );
    // Prioritize Top Losers (SHORT) or Top Gainers (LONG) inside the selected sector
    return list.sort((a, b) =>
      activeBias === 'LONG'
        ? b.pctChangeAt0925 - a.pctChangeAt0925
        : a.pctChangeAt0925 - b.pctChangeAt0925
    );
  }, [stocks, activeBias, config, safeCandleIdx]);

  const activeSnapshot = useMemo(() => {
    return (
      snapshots.find((s) => s.ticker === selectedTicker) ??
      snapshots.find((s) => s.status !== 'EXCLUDED') ??
      snapshots[0]
    );
  }, [snapshots, selectedTicker]);

  useEffect(() => {
    if (!isPlaying) return;
    if (safeCandleIdx >= maxSessionIdx) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      onCandleIndexChange(safeCandleIdx + 1);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [isPlaying, safeCandleIdx, maxSessionIdx, onCandleIndexChange]);

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const parsed = parseOhlcvCsv(text);
      if (parsed.error) {
        setCsvError(parsed.error);
        return;
      }
      const cleanName = file.name.replace(/\.csv$/i, '').toUpperCase().slice(0, 14);
      const prevClose = parsed.candles[0].open;
      const at0925 = parsed.candles[Math.min(2, parsed.candles.length - 1)].close;
      const pct0925 = prevClose > 0 ? ((at0925 - prevClose) / prevClose) * 100 : 0;
      const fixture: StockFixture = {
        ticker: `${cleanName}.NS`,
        company: `Uploaded CSV (${parsed.candles.length} bars)`,
        prevClose,
        pctChangeAt0925: Math.round(pct0925 * 100) / 100,
        candles: parsed.candles,
      };
      setCustomStock(fixture);
      setSelectedTicker(fixture.ticker);
      setIsPlaying(false);
      onCandleIndexChange(parsed.candles.length - 1);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const currentBarTime = activeSnapshot?.evaluatedCandles[activeSnapshot.evaluatedCandles.length - 1]?.time ?? '09:15';

  const rankedSectors = useMemo(() => {
    return [...scenario.sectors].sort((a, b) =>
      activeBias === 'LONG' ? b.changePct - a.changePct : a.changePct - b.changePct
    );
  }, [scenario.sectors, activeBias]);

  return (
    <div className="space-y-8">
      {/* Header Row & Scenario Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Strategy Replay Desk
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {customStock
              ? `Custom CSV Mode · ${customStock.ticker} · ${customStock.candles.length} bars parsed`
              : `Sample Backtest Fixture (illustrative replay data, not live NSE quotes) · ${scenario.date} · ${scenario.summary}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!customStock &&
            REPLAY_SCENARIOS.map((sc) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => {
                  onSelectScenario(sc.id);
                  setSelectedTicker('');
                  setIsPlaying(false);
                  onCandleIndexChange(SESSION_TIMES.length - 1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  selectedScenarioId === sc.id
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {sc.title}
              </button>
            ))}

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleCsvUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-sky-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-md hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Load 5m CSV
          </button>

          {customStock && (
            <>
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md">
                {(['SHORT', 'LONG'] as MarketBias[]).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setCustomBias(b)}
                    className={`px-2.5 py-1 text-xs font-medium rounded ${
                      customBias === b
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustomStock(null);
                  setCsvError(null);
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                Exit CSV
              </button>
            </>
          )}
        </div>
      </div>

      {csvError && (
        <div className="px-4 py-2.5 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md">
          {csvError}
        </div>
      )}

      {/* Playback Scrubber Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center gap-4 px-4 py-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onCandleIndexChange(3);
            }}
            title="Jump to 09:30 IST (post-noise)"
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors whitespace-nowrap"
          >
            09:30
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onCandleIndexChange(Math.max(0, safeCandleIdx - 1));
            }}
            aria-label="Previous 5-minute candle"
            className="p-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
          >
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (safeCandleIdx >= maxSessionIdx) onCandleIndexChange(0);
              setIsPlaying((p) => !p);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded transition-colors whitespace-nowrap"
          >
            {isPlaying ? (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" /> Pause
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" /> Play
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onCandleIndexChange(Math.min(maxSessionIdx, safeCandleIdx + 1));
            }}
            aria-label="Next 5-minute candle"
            className="p-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
          >
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onCandleIndexChange(maxSessionIdx);
            }}
            aria-label="Jump to end of session"
            title="End of day"
            className="p-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
          >
            <SkipForward className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onCandleIndexChange(0);
            }}
            aria-label="Reset replay to 09:15 IST"
            title="Reset to 09:15"
            className="p-1.5 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 flex items-center gap-3 min-w-0">
          <input
            type="range"
            min={0}
            max={maxSessionIdx}
            value={safeCandleIdx}
            onChange={(e) => {
              setIsPlaying(false);
              onCandleIndexChange(Number(e.target.value));
            }}
            aria-label="Replay bar timeline scrubber"
            className="w-full accent-blue-700 dark:accent-blue-500"
          />
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            {currentBarTime} IST
          </span>
          <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 hidden sm:inline">
            Bar {safeCandleIdx + 1}/{maxSessionIdx + 1}
          </span>
        </div>
      </div>

      {/* Step 1 Summary Strip (4 clean unboxed metric blocks separated by hairlines) */}
      {!customStock && (
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-4 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Market Bias (09:25 IST)
            </div>
            <div
              className={`text-lg font-bold font-mono ${
                activeBias === 'LONG'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {activeBias}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
              Adv {scenario.niftyAdvances} / Dec {scenario.niftyDeclines}
            </div>
          </div>

          <div className="p-4 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Selected Sector
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white truncate">
              {scenario.selectedSector}
            </div>
            <div
              className={`text-xs font-mono tabular-nums ${
                activeBias === 'LONG'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {rankedSectors[0].changePct > 0 ? '+' : ''}
              {rankedSectors[0].changePct.toFixed(2)}% at 09:25
            </div>
          </div>

          <div className="p-4 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Risk Per Trade
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              INR {config.riskPerTrade.toLocaleString('en-IN')}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Max ±{config.maxMovePct.toFixed(1)}% · {config.maxReentries} attempts
            </div>
          </div>

          <div className="p-4 space-y-1">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Eligible F&amp;O Tickers
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {snapshots.filter((s) => s.status !== 'EXCLUDED').length} / {snapshots.length}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {snapshots.filter((s) => s.status === 'EXCLUDED').length} excluded (&gt;±
              {config.maxMovePct.toFixed(1)}%)
            </div>
          </div>
        </div>
      )}

      {/* Screener Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Selected Sector Screener ({currentBarTime} IST)
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Click any row to inspect its 5-minute chart
          </span>
        </div>

        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400">
                <th className="py-2.5 px-3 text-left font-medium">Ticker</th>
                <th className="py-2.5 px-3 text-right font-medium">% Chg</th>
                <th className="py-2.5 px-3 text-center font-medium">Sig Time</th>
                <th className="py-2.5 px-3 text-right font-medium">Sig / Prev Low Vol</th>
                <th className="py-2.5 px-3 text-right font-medium">Trigger</th>
                <th className="py-2.5 px-3 text-right font-medium">SL</th>
                <th className="py-2.5 px-3 text-right font-medium">SL Pts</th>
                <th className="py-2.5 px-3 text-right font-medium">1:2 Tgt</th>
                <th className="py-2.5 px-3 text-right font-medium">Qty</th>
                <th className="py-2.5 px-3 text-center font-medium">Att</th>
                <th className="py-2.5 px-3 text-right font-medium">P&amp;L (INR)</th>
                <th className="py-2.5 px-3 text-left font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {snapshots.map((st) => {
                const isSelected = activeSnapshot?.ticker === st.ticker;
                const sig = st.activeSignal;
                const trig = st.entryPrice ?? sig?.triggerPrice ?? null;
                const sl = st.currentSL ?? sig?.stopLoss ?? null;
                const tgt = st.target1to2 ?? sig?.targetPrice ?? null;
                const qty = st.qtyInitial || sig?.quantity || 0;
                return (
                  <tr
                    key={st.ticker}
                    onClick={() => setSelectedTicker(st.ticker)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-blue-50/70 dark:bg-blue-950/35'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {st.ticker.replace('.NS', '')}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                        st.pctChange > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : st.pctChange < 0
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-500'
                      }`}
                    >
                      {st.pctChange > 0 ? '+' : ''}
                      {st.pctChange.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {sig ? sig.candleTime : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {sig
                        ? `${formatVolCompact(sig.candleVolume)} / ${formatVolCompact(sig.prevDayLowestVolume)}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {trig !== null ? trig.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {sl !== null ? sl.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {sig ? sig.slPoints.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      {tgt !== null ? tgt.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {qty > 0 ? qty : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {st.attemptsUsed}/{config.maxReentries}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                        st.totalPnl > 0
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : st.totalPnl < 0
                          ? 'text-red-700 dark:text-red-400 font-medium'
                          : 'text-slate-500'
                      }`}
                    >
                      {st.totalPnl === 0
                        ? '—'
                        : `${st.totalPnl > 0 ? '+' : ''}${st.totalPnl.toLocaleString('en-IN', {
                            maximumFractionDigits: 0,
                          })}`}
                    </td>
                    <td className={`py-2.5 px-3 whitespace-nowrap ${STATUS_STYLE_MAP[st.status]}`}>
                      {st.status}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Active Chart + Event Log */}
      {activeSnapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_330px] gap-8 items-start">
          <section className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-base font-bold font-mono text-slate-900 dark:text-white">
                  {activeSnapshot.ticker}
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {activeSnapshot.company}
                </span>
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-400">
                Option A: <span className="font-mono text-slate-800 dark:text-slate-200">{activeSnapshot.optionATimeExitNote}</span>
                <span aria-hidden="true" className="mx-2 text-slate-400">·</span>
                Option B: <span className="font-mono text-slate-800 dark:text-slate-200">{activeSnapshot.optionBEmaExitNote}</span>
              </div>
            </div>

            <CandlestickChart
              snapshot={activeSnapshot}
              bias={activeBias}
              emaPeriod={config.emaPeriod}
              fullLength={maxSessionIdx + 1}
            />
          </section>

          {/* Chronological Trade Event Log */}
          <aside className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Execution Timeline
            </h2>
            <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900 max-h-[420px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {activeSnapshot.events.length === 0 ? (
                <div className="p-5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  No signal events triggered by {currentBarTime} IST. Advance the scrubber past 09:30 IST to observe lowest-volume opposite-color candles.
                </div>
              ) : (
                activeSnapshot.events.map((ev, idx) => {
                  const color =
                    ev.type === 'book' || ev.type === 'exit'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : ev.type === 'sl'
                      ? 'text-red-700 dark:text-red-400'
                      : ev.type === 'entry'
                      ? 'text-blue-700 dark:text-sky-400'
                      : ev.type === 'trail' || ev.type === 'signal'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400';
                  return (
                    <div key={`${ev.time}-${idx}`} className="px-3.5 py-2.5 space-y-0.5">
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                        <span className={`font-semibold uppercase ${color}`}>{ev.type}</span>
                        <span className="text-slate-500 dark:text-slate-400">{ev.time} IST</span>
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-snug">
                        {ev.message}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {/* 11-Sector Ranking Bar */}
      {!customStock && (
        <section className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Step 1 — 11 NSE Sectoral Indices Ranked at 09:25 IST ({activeBias === 'SHORT' ? 'Largest Drop First' : 'Largest Gain First'})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-2.5">
            {rankedSectors.map((sec, idx) => {
              const maxAbs = Math.max(...rankedSectors.map((s) => Math.abs(s.changePct)), 1);
              const widthPct = Math.min(100, (Math.abs(sec.changePct) / maxAbs) * 100);
              const isSelected = sec.name === scenario.selectedSector;
              return (
                <div
                  key={sec.name}
                  className={`flex items-center justify-between gap-3 py-1.5 text-xs border-b border-slate-100 dark:border-slate-800/70 ${
                    isSelected ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <span className="w-36 truncate">
                    {idx + 1}. {sec.name}
                  </span>
                  <div className="flex-1 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        sec.changePct >= 0 ? 'bg-emerald-600' : 'bg-red-600'
                      }`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <span
                    className={`w-14 text-right font-mono tabular-nums ${
                      sec.changePct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {sec.changePct > 0 ? '+' : ''}
                    {sec.changePct.toFixed(2)}%
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Compact Inline Parameter Strip */}
      <section className="pt-6 border-t border-slate-200 dark:border-slate-800">
        <ConfigPanel config={config} onChange={onConfigChange} compact />
      </section>
    </div>
  );
}
