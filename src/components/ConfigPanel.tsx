import { RotateCcw } from 'lucide-react';
import { DEFAULT_CONFIG, DataProviderType, ExitMode, RunMode, StrategyConfig } from '../types/strategy';

interface ConfigPanelProps {
  config: StrategyConfig;
  onChange: (next: StrategyConfig) => void;
  compact?: boolean;
}

export function ConfigPanel({ config, onChange, compact = false }: ConfigPanelProps) {
  const update = <K extends keyof StrategyConfig>(key: K, value: StrategyConfig[K]) => {
    onChange({ ...config, [key]: value });
  };

  const resetDefaults = () => onChange({ ...DEFAULT_CONFIG });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Strategy Parameters
        </h2>
        <button
          type="button"
          onClick={resetDefaults}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          Reset
        </button>
      </div>

      <div className={compact ? 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3' : 'space-y-3.5'}>
        {/* Data Provider */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Data Source
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md">
            {(['yfinance', 'fyers'] as DataProviderType[]).map((provider) => (
              <button
                key={provider}
                type="button"
                onClick={() => update('dataProvider', provider)}
                className={`py-1 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  config.dataProvider === provider
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {provider}
              </button>
            ))}
          </div>
        </div>

        {/* Run Mode */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Run Mode
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md">
            {(['backtest', 'live'] as RunMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => update('runMode', mode)}
                className={`py-1 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  config.runMode === mode
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {mode === 'backtest' ? 'Backtest' : 'Live 5m'}
              </button>
            ))}
          </div>
        </div>

        {/* Backtest Date */}
        {config.runMode === 'backtest' && (
          <div className="space-y-1.5">
            <label
              htmlFor="cfg-date"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Replay Date
            </label>
            <input
              id="cfg-date"
              type="date"
              value={config.backtestDate}
              onChange={(e) => update('backtestDate', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
          </div>
        )}

        {/* Fixed INR Risk */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-risk"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Risk / Trade (INR)
          </label>
          <input
            id="cfg-risk"
            type="number"
            min={100}
            max={500000}
            step={100}
            value={config.riskPerTrade}
            onChange={(e) => update('riskPerTrade', Math.max(100, Number(e.target.value) || 1000))}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>

        {/* Trigger Buffer % */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-buffer"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Trigger Buffer (%)
          </label>
          <input
            id="cfg-buffer"
            type="number"
            min={0}
            max={0.5}
            step={0.01}
            value={config.triggerBufferPct}
            onChange={(e) =>
              update('triggerBufferPct', Math.max(0, Math.min(0.5, Number(e.target.value) || 0)))
            }
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>

        {/* Max ± Move Filter */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-max-move"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Exhaustion Filter (±%)
          </label>
          <input
            id="cfg-max-move"
            type="number"
            min={1}
            max={15}
            step={0.5}
            value={config.maxMovePct}
            onChange={(e) =>
              update('maxMovePct', Math.max(1, Math.min(15, Number(e.target.value) || 5)))
            }
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>

        {/* Max Re-entries */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-reentries"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Max Attempts / Day
          </label>
          <select
            id="cfg-reentries"
            value={config.maxReentries}
            onChange={(e) => update('maxReentries', Number(e.target.value))}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <option value={1}>1 attempt</option>
            <option value={2}>2 attempts (rule)</option>
            <option value={3}>3 attempts</option>
          </select>
        </div>

        {/* Final Exit Option */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-exit"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Runner Exit Mode
          </label>
          <select
            id="cfg-exit"
            value={config.exitMode}
            onChange={(e) => update('exitMode', e.target.value as ExitMode)}
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <option value="both">Both (A: 15:15 & B: EMA)</option>
            <option value="time">Option A (15:15 IST)</option>
            <option value="ema10">Option B (EMA {config.emaPeriod} trail)</option>
          </select>
        </div>

        {/* EMA Period */}
        <div className="space-y-1.5">
          <label
            htmlFor="cfg-ema"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            EMA Period
          </label>
          <input
            id="cfg-ema"
            type="number"
            min={5}
            max={50}
            step={1}
            value={config.emaPeriod}
            onChange={(e) =>
              update('emaPeriod', Math.max(5, Math.min(50, Number(e.target.value) || 10)))
            }
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          />
        </div>
      </div>
    </div>
  );
}
