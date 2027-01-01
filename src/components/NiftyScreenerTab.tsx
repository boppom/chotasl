import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import { computeNiftyIndicators, type NiftyCandle } from '../lib/niftyIndicators';
import {
  DEFAULT_NIFTY_CONFIG,
  evaluateActiveNiftyExit,
  evaluateLatestNiftyCandle,
  type NiftyActivePosition,
  type NiftyAlgoConfig,
  type NiftyClosedTrade,
  type NiftyLogEntry,
  type NiftyMarketPayload,
  type NiftyStrikeMode,
} from '../lib/niftyScreenerEngine';
import { buildEstimatedOptionCandles } from '../lib/niftyBacktestEngine';
import { NiftyCandleChart } from './NiftyCandleChart';
import { NiftyBacktestPanel } from './NiftyBacktestPanel';
import { type FyersStatusResponse } from '../types/strategy';

interface NiftyScreenerTabProps {
  fyersStatus: FyersStatusResponse | null;
}

const STORAGE_CONFIG_KEY = 'nifty_dual_st_config_v1';
const STORAGE_TRADES_KEY = 'nifty_dual_st_trades_v1';
const STORAGE_LOGS_KEY = 'nifty_dual_st_logs_v1';

function nowIstHms(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

function nowIstHm(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function formatInr(n: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(n);
}

export function NiftyScreenerTab({ fyersStatus }: NiftyScreenerTabProps) {
  const [config, setConfig] = useState<NiftyAlgoConfig>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<NiftyAlgoConfig>;
        const strikeMode: NiftyStrikeMode =
          parsed.strikeMode === 'ATM' || parsed.strikeMode === 'ITM-1' || parsed.strikeMode === 'ATM+1'
            ? parsed.strikeMode
            : 'ATM+1';
        return { ...DEFAULT_NIFTY_CONFIG, ...parsed, strikeMode };
      }
    } catch {
      // Ignore storage error
    }
    return DEFAULT_NIFTY_CONFIG;
  });

  const [isRunning, setIsRunning] = useState(false);
  const [liveConfirmed, setLiveConfirmed] = useState(false);
  const [data, setData] = useState<NiftyMarketPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activePosition, setActivePosition] = useState<NiftyActivePosition | null>(null);
  const [closedTrades, setClosedTrades] = useState<NiftyClosedTrade[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_TRADES_KEY);
      if (raw) return (JSON.parse(raw) as NiftyClosedTrade[]).slice(0, 40);
    } catch {
      // Ignore storage error
    }
    return [];
  });
  const [logs, setLogs] = useState<NiftyLogEntry[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_LOGS_KEY);
      if (raw) return (JSON.parse(raw) as NiftyLogEntry[]).slice(0, 80);
    } catch {
      // Ignore storage error
    }
    return [];
  });
  const [busyOrder, setBusyOrder] = useState(false);
  const [optionChartSide, setOptionChartSide] = useState<'CE' | 'PE'>('CE');
  const [optChartCandles, setOptChartCandles] = useState<NiftyCandle[]>([]);
  const [optChartSource, setOptChartSource] = useState<'fyers' | 'estimated'>('estimated');
  const [optChartLoading, setOptChartLoading] = useState(false);

  const lastEvaluatedCandleRef = useRef<string>('');
  const activePosRef = useRef<NiftyActivePosition | null>(null);
  activePosRef.current = activePosition;

  const updateConfig = useCallback((patch: Partial<NiftyAlgoConfig>) => {
    if (patch.mode && patch.mode !== config.mode) {
      setIsRunning(false);
      setLiveConfirmed(false);
    }
    setConfig((prev) => ({ ...prev, ...patch }));
  }, [config.mode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TRADES_KEY, JSON.stringify(closedTrades.slice(0, 40)));
    } catch {
      // Ignore
    }
  }, [closedTrades]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LOGS_KEY, JSON.stringify(logs.slice(0, 80)));
    } catch {
      // Ignore
    }
  }, [logs]);

  const appendLog = useCallback((entry: Omit<NiftyLogEntry, 'id' | 'timeIst'>) => {
    setLogs((prev) => [
      {
        id: `NL-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timeIst: nowIstHms(),
        ...entry,
      },
      ...prev,
    ].slice(0, 80));
  }, []);

  const fetchMarketData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        useFuturesProxy: config.useFuturesProxy ? '1' : '0',
        strikeMode: config.strikeMode,
      });
      if (config.selectedExpiry) {
        params.set('expiryTs', config.selectedExpiry);
      }
      const resp = await fetch(`/api/nifty/data?${params.toString()}`, {
        credentials: 'include',
      });
      const json = (await resp.json()) as NiftyMarketPayload & { error?: string };
      if (!resp.ok || !json.ok) {
        setError(json.error || `Failed to load NIFTY data (HTTP ${resp.status}).`);
        return;
      }
      setData(json);
    } catch {
      setError('Network error loading NIFTY 50 data.');
    } finally {
      setLoading(false);
    }
  }, [config.useFuturesProxy, config.selectedExpiry, config.strikeMode]);

  useEffect(() => {
    void fetchMarketData();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchMarketData();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [fetchMarketData]);

  // Live option candlestick chart (real Fyers 5m option candles when connected, else estimated from spot candles)
  const activeOptionLeg = optionChartSide === 'CE' ? data?.recommendedCe : data?.recommendedPe;
  const activeOptionSymbol = activeOptionLeg?.symbol ?? null;
  const activeOptionLtp = activeOptionLeg?.ltp;
  useEffect(() => {
    if (!data?.candles || data.candles.length === 0) {
      setOptChartCandles([]);
      return;
    }

    const fallbackToEstimated = () => {
      setOptChartCandles(
        buildEstimatedOptionCandles(
          data.candles,
          optionChartSide,
          config.strikeMode,
          activeOptionLtp
        )
      );
      setOptChartSource('estimated');
    };

    if (!fyersStatus?.configured || !activeOptionSymbol) {
      fallbackToEstimated();
      return;
    }

    let cancelled = false;
    setOptChartLoading(true);
    const params = new URLSearchParams({ symbol: activeOptionSymbol });
    fetch(`/api/nifty/option-history?${params.toString()}`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { ok?: boolean; candles?: NiftyCandle[] } | null) => {
        if (cancelled) return;
        if (json?.ok && Array.isArray(json.candles) && json.candles.length >= 2) {
          setOptChartCandles(json.candles);
          setOptChartSource('fyers');
        } else {
          fallbackToEstimated();
        }
      })
      .catch(() => {
        if (!cancelled) fallbackToEstimated();
      })
      .finally(() => {
        if (!cancelled) setOptChartLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    data?.candles,
    data?.lastClosedCandleTime,
    optionChartSide,
    config.strikeMode,
    activeOptionSymbol,
    activeOptionLtp,
    fyersStatus?.configured,
  ]);

  // Indicator series strictly computed on closed 5-minute candles
  const indicatorPoints = useMemo(() => {
    if (!data?.candles || data.candles.length === 0) return [];
    return computeNiftyIndicators(data.candles);
  }, [data?.candles]);

  const latestPoint = indicatorPoints.at(-1) ?? null;
  const prevPoint = indicatorPoints.length >= 2 ? indicatorPoints[indicatorPoints.length - 2] : null;

  const tradesToday = useMemo(() => {
    const today = data?.sessionDate;
    if (!today) return closedTrades.length;
    return (
      closedTrades.filter((t) => t.entryTimeIst.startsWith(today)).length +
      (activePosition && activePosition.entryTimeIst.startsWith(today) ? 1 : 0)
    );
  }, [closedTrades, activePosition, data?.sessionDate]);

  const evaluation = useMemo(
    () =>
      evaluateLatestNiftyCandle(
        indicatorPoints,
        config,
        Boolean(activePosition),
        tradesToday
      ),
    [indicatorPoints, config, activePosition, tradesToday]
  );

  const executeEntry = useCallback(
    async (signalType: 'CE' | 'PE', candleTime: string, reason: string) => {
      if (!data || busyOrder || activePosRef.current) return;
      const leg = signalType === 'CE' ? data.recommendedCe : data.recommendedPe;
      const atmFallback = data.atmStrike ?? Math.round((data.spotLtp || 0) / 50) * 50;
      const selectedStrike =
        signalType === 'CE'
          ? (data.recommendedCeStrike ?? atmFallback)
          : (data.recommendedPeStrike ?? atmFallback);
      const symbol =
        leg?.symbol ||
        `NSE:NIFTY_PREVIEW_${selectedStrike}${signalType}`;
      const entryLtp = leg && leg.ltp > 0 ? leg.ltp : 150;
      const lotSize = data.lotSize || 65;
      const qty = Math.max(1, config.lots) * lotSize;

      if (config.mode === 'live' && (!fyersStatus?.configured || !liveConfirmed || !leg?.symbol)) {
        appendLog({
          candleTime,
          action: 'ERROR',
          message: 'Blocked live entry: ensure Fyers is connected, live confirmation is checked, and option chain resolved.',
        });
        setIsRunning(false);
        return;
      }

      setBusyOrder(true);
      try {
        const resp = await fetch('/api/nifty/order', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: config.mode,
            side: 'BUY',
            symbol,
            qty,
            price: entryLtp,
            slPoints: config.slPoints,
            tpPoints: config.targetPoints,
            confirmLive: config.mode === 'live' && liveConfirmed,
          }),
        });
        const json = (await resp.json()) as {
          ok?: boolean;
          brokerOrderId?: string;
          fillPrice?: number;
          message?: string;
          error?: string;
        };
        if (!resp.ok || !json.ok) {
          appendLog({
            candleTime,
            action: 'ERROR',
            message: json.error || `Order failed (HTTP ${resp.status}).`,
          });
          if (config.mode === 'live') setIsRunning(false);
          return;
        }
        const fill = Number(json.fillPrice) > 0 ? Number(json.fillPrice) : entryLtp;
        const pos: NiftyActivePosition = {
          id: `NP-${Date.now().toString(36).toUpperCase()}`,
          mode: config.mode,
          signalType,
          optionSymbol: symbol,
          strike: selectedStrike,
          expiry: data.selectedExpiry || data.expiryData[0]?.date || 'Weekly',
          lots: config.lots,
          lotSize,
          qty,
          entryTimeIst: `${data.sessionDate} ${nowIstHms()} IST`,
          entryCandleTime: candleTime,
          entryLtp: fill,
          currentLtp: fill,
          peakLtp: fill,
          slPrice: Number(Math.max(0.05, fill - config.slPoints).toFixed(2)),
          targetPrice: Number((fill + config.targetPoints).toFixed(2)),
          brokerOrderId: json.brokerOrderId,
        };
        setActivePosition(pos);
        appendLog({
          candleTime,
          action: signalType === 'CE' ? 'BUY_CE' : 'BUY_PE',
          message: `${config.mode.toUpperCase()} BUY ${symbol} (${qty} qty) @ ₹${fill.toFixed(2)} · SL ₹${pos.slPrice.toFixed(2)} · Tgt ₹${pos.targetPrice.toFixed(2)} — ${reason}`,
        });
      } catch {
        appendLog({ candleTime, action: 'ERROR', message: 'Network error placing NIFTY order.' });
      } finally {
        setBusyOrder(false);
      }
    },
    [data, busyOrder, config, fyersStatus?.configured, liveConfirmed, appendLog]
  );

  const executeExit = useCallback(
    async (pos: NiftyActivePosition, exitLtp: number, reason: string) => {
      if (busyOrder) return;
      setBusyOrder(true);
      try {
        if (pos.mode === 'live') {
          const resp = await fetch('/api/nifty/order', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'live',
              side: 'SELL',
              symbol: pos.optionSymbol,
              qty: pos.qty,
              price: exitLtp,
              confirmLive: true,
            }),
          });
          const json = (await resp.json()) as { ok?: boolean; error?: string };
          if (!resp.ok || !json.ok) {
            appendLog({
              candleTime: nowIstHm(),
              action: 'ERROR',
              message: `Live exit failed (${json.error || resp.status}) — verify in Fyers immediately!`,
            });
            return;
          }
        }
        const pnlPoints = Number((exitLtp - pos.entryLtp).toFixed(2));
        const pnlRupees = Number((pnlPoints * pos.qty).toFixed(0));
        const closed: NiftyClosedTrade = {
          id: pos.id,
          mode: pos.mode,
          signalType: pos.signalType,
          optionSymbol: pos.optionSymbol,
          strike: pos.strike,
          qty: pos.qty,
          entryTimeIst: pos.entryTimeIst,
          exitTimeIst: `${data?.sessionDate ?? ''} ${nowIstHms()} IST`.trim(),
          entryLtp: pos.entryLtp,
          exitLtp,
          pnlPoints,
          pnlRupees,
          exitReason: reason,
        };
        setClosedTrades((prev) => [closed, ...prev].slice(0, 40));
        setActivePosition(null);
        appendLog({
          candleTime: nowIstHm(),
          action: 'EXIT',
          message: `EXITED ${pos.optionSymbol} @ ₹${exitLtp.toFixed(2)} (${pnlPoints >= 0 ? '+' : ''}${pnlPoints} pts / ${formatInr(pnlRupees)}) — ${reason}`,
        });
      } catch {
        appendLog({ candleTime: nowIstHm(), action: 'ERROR', message: 'Network error exiting NIFTY position.' });
      } finally {
        setBusyOrder(false);
      }
    },
    [busyOrder, data?.sessionDate, appendLog]
  );

  // Fast 5s LTP polling while an active position is open
  useEffect(() => {
    if (!activePosition || !fyersStatus?.configured) return;
    if (activePosition.optionSymbol.includes('PREVIEW')) return;
    let cancelled = false;
    const poll = () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      const params = new URLSearchParams({
        symbols: `NSE:NIFTY50-INDEX,${activePosition.optionSymbol}`,
      });
      fetch(`/api/nifty/ltp?${params.toString()}`, { credentials: 'include' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { ok?: boolean; ltpMap?: Record<string, number> } | null) => {
          if (cancelled || !j?.ok || !j.ltpMap) return;
          const optLtp = j.ltpMap[activePosition.optionSymbol];
          if (!optLtp || optLtp <= 0) return;
          const exitCheck = evaluateActiveNiftyExit(
            activePosition,
            optLtp,
            latestPoint,
            nowIstHm(),
            config
          );
          if (exitCheck.shouldExit && exitCheck.reason) {
            void executeExit(activePosition, optLtp, exitCheck.reason);
          } else {
            setActivePosition((prev) =>
              prev && prev.id === activePosition.id
                ? {
                    ...prev,
                    currentLtp: optLtp,
                    slPrice: exitCheck.updatedSlPrice,
                    peakLtp: exitCheck.updatedPeakLtp,
                  }
                : prev
            );
          }
        })
        .catch(() => {
          // Retry on next 5s tick
        });
    };
    const timer = window.setInterval(poll, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activePosition, fyersStatus?.configured, latestPoint, config, executeExit]);

  // Evaluate every newly closed 5m candle (log reason & auto-enter when Running)
  useEffect(() => {
    if (!data?.lastClosedCandleTime || indicatorPoints.length < 30) return;
    if (data.lastClosedCandleTime === lastEvaluatedCandleRef.current) return;
    lastEvaluatedCandleRef.current = data.lastClosedCandleTime;

    // If holding a position, check ST(12,1) reversal / square-off on newly closed bar
    if (activePosition) {
      const check = evaluateActiveNiftyExit(
        activePosition,
        activePosition.currentLtp,
        latestPoint,
        nowIstHm(),
        config
      );
      if (check.shouldExit && check.reason) {
        void executeExit(activePosition, activePosition.currentLtp, check.reason);
      } else {
        appendLog({
          candleTime: evaluation.candleTime,
          action: 'INFO',
          message: `Closed 5m candle checked — holding ${activePosition.optionSymbol} (SL ₹${check.updatedSlPrice.toFixed(2)}, Tgt ₹${activePosition.targetPrice.toFixed(2)}).`,
        });
      }
      return;
    }

    if (evaluation.signal === 'BUY_CE' || evaluation.signal === 'BUY_PE') {
      if (isRunning && (config.mode === 'paper' || data.marketOpen)) {
        void executeEntry(
          evaluation.signal === 'BUY_CE' ? 'CE' : 'PE',
          evaluation.candleTime,
          evaluation.reason
        );
      } else {
        appendLog({
          candleTime: evaluation.candleTime,
          action: evaluation.signal,
          message: `${evaluation.reason}${isRunning ? ' (market closed — alert only)' : ' (algo paused — alert only)'}`,
        });
      }
    } else {
      appendLog({
        candleTime: evaluation.candleTime,
        action: 'SKIP',
        message: evaluation.reason,
      });
    }
  }, [
    data?.lastClosedCandleTime,
    data?.marketOpen,
    indicatorPoints.length,
    activePosition,
    latestPoint,
    config,
    evaluation,
    isRunning,
    appendLog,
    executeEntry,
    executeExit,
  ]);

  const handleToggleRun = () => {
    if (isRunning) {
      setIsRunning(false);
      appendLog({ candleTime: nowIstHm(), action: 'INFO', message: 'NIFTY 50 Algo paused by user.' });
      return;
    }
    if (config.mode === 'live') {
      if (!fyersStatus?.configured) {
        setError('Connect Fyers first before running LIVE FYERS AUTO mode.');
        return;
      }
      if (!liveConfirmed) {
        setError('Tick the live real-money confirmation checkbox before starting Live mode.');
        return;
      }
    }
    setError(null);
    setIsRunning(true);
    appendLog({
      candleTime: nowIstHm(),
      action: 'INFO',
      message: `NIFTY 50 Algo started in ${config.mode === 'live' ? 'LIVE FYERS AUTO' : 'ALERT / PAPER'} mode (${config.lots} lot(s), SL ${config.slPoints} / Tgt ${config.targetPoints}).`,
    });
  };

  const livePnlPts = activePosition ? activePosition.currentLtp - activePosition.entryLtp : 0;
  const livePnlInr = activePosition ? livePnlPts * activePosition.qty : 0;
  const st12Dir = latestPoint?.st12_1Dir ?? null;
  const st14Dir = latestPoint?.st14_2Dir ?? null;
  const rsiDiff =
    latestPoint?.rsi4 !== null && latestPoint?.rsiWma21 !== null && latestPoint
      ? latestPoint.rsi4 - latestPoint.rsiWma21
      : null;

  return (
    <div className="space-y-5">
      {/* Header & Mode Strip */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              NIFTY 50 Index Algo
            </h1>
            <span className="font-mono text-[11px] font-semibold text-blue-700 dark:text-sky-400">
              Dual-SuperTrend (12,1 &amp; 14,2) · 5m Closed
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {data
              ? `Source: ${data.source === 'fyers' ? 'Fyers API v3 Live' : 'Yahoo ^NSEI Fallback'} · Vol: ${data.volumeSource === 'futures_proxy' ? `Futures Proxy (${data.futuresSymbol})` : data.volumeSource === 'index' ? 'Index' : 'Unavailable'} · ${data.candles.length} closed 5m bars · Updated ${data.fetchedAtIst}`
              : 'Loading NSE:NIFTY50-INDEX completed 5-minute candles…'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Execution Mode Switcher */}
          <div className="inline-flex p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => updateConfig({ mode: 'paper' })}
              className={`min-h-[36px] px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                config.mode === 'paper'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              ALERT / PAPER
            </button>
            <button
              type="button"
              onClick={() => updateConfig({ mode: 'live' })}
              className={`min-h-[36px] px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                config.mode === 'live'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              LIVE FYERS AUTO
            </button>
          </div>

          <button
            type="button"
            onClick={handleToggleRun}
            className={`min-h-[40px] inline-flex items-center gap-1.5 px-4 text-xs font-bold rounded-xl text-white transition-colors whitespace-nowrap ${
              isRunning
                ? config.mode === 'live'
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-emerald-700 hover:bg-emerald-600'
                : 'bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500'
            }`}
          >
            {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isRunning ? 'Pause Algo' : 'Start Algo'}
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchMarketData()}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Warnings / Errors */}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {data?.warnings?.map((w, idx) => (
        <div
          key={idx}
          className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{w}</span>
        </div>
      ))}

      {config.mode === 'live' && (
        <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
          <input
            type="checkbox"
            checked={liveConfirmed}
            onChange={(e) => setLiveConfirmed(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-amber-600 shrink-0"
          />
          <span>
            I confirm <strong>LIVE FYERS AUTO</strong> will execute real-money <strong>NIFTY {config.strikeMode} CE/PE</strong> orders via my existing Fyers session and static IP proxy when all Dual-SuperTrend conditions close aligned.
          </span>
        </label>
      )}

      {/* Live Indicator Status Strip */}
      <section aria-label="Live NIFTY Indicators" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">NIFTY Spot LTP</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {data ? data.spotLtp.toFixed(2) : '—'}
          </div>
          <div className="text-[10px] font-mono text-slate-400">
            {latestPoint ? `Bar ${latestPoint.candle.timeHm} IST` : '—'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">VWAP (Session)</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {latestPoint?.vwap ? latestPoint.vwap.toFixed(1) : 'N/A'}
          </div>
          <div className={`text-[10px] font-mono font-semibold ${
            latestPoint?.vwap
              ? latestPoint.candle.close > latestPoint.vwap
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
              : 'text-slate-400'
          }`}>
            {latestPoint?.vwap
              ? latestPoint.candle.close > latestPoint.vwap
                ? 'Close > VWAP'
                : 'Close < VWAP'
              : 'Vol = 0 (use Fut proxy)'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">ST (12, 1) Fast</div>
          <div className={`text-base font-bold font-mono tabular-nums inline-flex items-center gap-1 ${
            st12Dir === 1 ? 'text-emerald-700 dark:text-emerald-400' : st12Dir === -1 ? 'text-red-700 dark:text-red-400' : 'text-slate-400'
          }`}>
            {st12Dir === 1 ? <ArrowUpRight className="w-4 h-4" /> : st12Dir === -1 ? <ArrowDownRight className="w-4 h-4" /> : null}
            {latestPoint?.st12_1 ? latestPoint.st12_1.toFixed(1) : '—'}
          </div>
          <div className={`text-[10px] font-mono font-bold ${
            st12Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : st12Dir === -1 ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
          }`}>
            {st12Dir === 1 ? 'BULLISH' : st12Dir === -1 ? 'BEARISH' : 'WARMING'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">ST (14, 2) Slow</div>
          <div className={`text-base font-bold font-mono tabular-nums inline-flex items-center gap-1 ${
            st14Dir === 1 ? 'text-emerald-700 dark:text-emerald-400' : st14Dir === -1 ? 'text-red-700 dark:text-red-400' : 'text-slate-400'
          }`}>
            {st14Dir === 1 ? <ArrowUpRight className="w-4 h-4" /> : st14Dir === -1 ? <ArrowDownRight className="w-4 h-4" /> : null}
            {latestPoint?.st14_2 ? latestPoint.st14_2.toFixed(1) : '—'}
          </div>
          <div className={`text-[10px] font-mono font-bold ${
            st14Dir === 1 ? 'text-emerald-600 dark:text-emerald-400' : st14Dir === -1 ? 'text-red-600 dark:text-red-400' : 'text-slate-400'
          }`}>
            {st14Dir === 1 ? 'BULLISH' : st14Dir === -1 ? 'BEARISH' : 'WARMING'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">RSI(4) vs WMA(21)</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {latestPoint?.rsi4 !== null && latestPoint ? latestPoint.rsi4.toFixed(1) : '—'}
            <span className="text-xs font-normal text-slate-400">
              {' / '}
              {latestPoint?.rsiWma21 !== null && latestPoint ? latestPoint.rsiWma21.toFixed(1) : '—'}
            </span>
          </div>
          <div className={`text-[10px] font-mono font-semibold ${
            rsiDiff !== null ? (rsiDiff > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400') : 'text-slate-400'
          }`}>
            {rsiDiff !== null
              ? `${rsiDiff > 0 ? 'Above WMA' : 'Below WMA'}${prevPoint?.rsi4 !== null && latestPoint?.rsi4 !== null ? (latestPoint!.rsi4! > prevPoint!.rsi4! ? ' ↑' : ' ↓') : ''}`
              : '—'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-0.5">
          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Volume / 20 SMA</div>
          <div className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {latestPoint && latestPoint.candle.volume > 0
              ? `${(latestPoint.candle.volume / 1000).toFixed(0)}k`
              : '0'}
          </div>
          <div className={`text-[10px] font-mono font-semibold ${
            latestPoint?.volSma20 && latestPoint.candle.volume > latestPoint.volSma20
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}>
            {latestPoint?.volSma20
              ? `SMA ${(latestPoint.volSma20 / 1000).toFixed(0)}k ${latestPoint.candle.volume > latestPoint.volSma20 ? '✓' : '×'}`
              : 'No vol feed'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/60 space-y-0.5">
          <div className="text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
            {config.strikeMode} Strike ({data?.lotSize ?? 65} qty)
          </div>
          <div className="text-xs font-bold font-mono tabular-nums text-slate-900 dark:text-white leading-5">
            {data?.recommendedCeStrike && data?.recommendedPeStrike
              ? `CE ${data.recommendedCeStrike} · PE ${data.recommendedPeStrike}`
              : (data?.atmStrike ?? '—')}
          </div>
          <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300 truncate">
            {data?.recommendedCe && data?.recommendedPe
              ? `CE ₹${data.recommendedCe.ltp.toFixed(1)} · PE ₹${data.recommendedPe.ltp.toFixed(1)}`
              : 'Connect Fyers for chain'}
          </div>
        </div>
      </section>

      {/* Active Signal Evaluation Banner */}
      <div className={`px-4 py-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
        evaluation.signal === 'BUY_CE'
          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
          : evaluation.signal === 'BUY_PE'
          ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
      }`}>
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 shrink-0" />
          <span className="font-mono font-bold whitespace-nowrap">[{evaluation.candleTime} IST]</span>
          <span className="truncate">{evaluation.reason}</span>
        </div>
        {!activePosition && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyOrder}
              onClick={() => void executeEntry('CE', evaluation.candleTime, `Manual ${config.strikeMode} CE Entry`)}
              className="min-h-[32px] px-3 text-[11px] font-bold rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white disabled:opacity-50"
            >
              Buy {config.strikeMode} CE
            </button>
            <button
              type="button"
              disabled={busyOrder}
              onClick={() => void executeEntry('PE', evaluation.candleTime, `Manual ${config.strikeMode} PE Entry`)}
              className="min-h-[32px] px-3 text-[11px] font-bold rounded-lg bg-red-700 hover:bg-red-600 text-white disabled:opacity-50"
            >
              Buy {config.strikeMode} PE
            </button>
          </div>
        )}
      </div>

      {/* Parameters + Dual-ST Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Configurable Parameters Panel */}
        <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Strategy &amp; Risk Controls
          </h2>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Expiry</span>
              <select
                value={config.selectedExpiry}
                onChange={(e) => updateConfig({ selectedExpiry: e.target.value })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
              >
                <option value="">Nearest Active Weekly</option>
                {data?.expiryData.map((exp) => (
                  <option key={exp.expiry} value={exp.expiry}>
                    {exp.date}
                  </option>
                ))}
              </select>
            </label>

            <label className="col-span-2 space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Strike Mode</span>
              <select
                value={config.strikeMode}
                onChange={(e) => updateConfig({ strikeMode: e.target.value as NiftyStrikeMode })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
              >
                <option value="ATM+1">ATM+1 (1 Strike OTM · CE +50 / PE -50)</option>
                <option value="ATM">ATM (At The Money)</option>
                <option value="ITM-1">ITM-1 (1 Strike ITM · CE -50 / PE +50)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Lots ({data?.lotSize ?? 65}/lot)</span>
              <input
                type="number"
                min={1}
                max={20}
                value={config.lots}
                onChange={(e) => updateConfig({ lots: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Max Trades/Day ({tradesToday}/{config.maxTradesPerDay})</span>
              <input
                type="number"
                min={1}
                max={10}
                value={config.maxTradesPerDay}
                onChange={(e) => updateConfig({ maxTradesPerDay: Math.max(1, Math.min(10, Number(e.target.value) || 3)) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Hard SL (pts)</span>
              <input
                type="number"
                min={5}
                max={150}
                value={config.slPoints}
                onChange={(e) => updateConfig({ slPoints: Math.max(5, Number(e.target.value) || 20) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Target (pts)</span>
              <input
                type="number"
                min={10}
                max={300}
                value={config.targetPoints}
                onChange={(e) => updateConfig({ targetPoints: Math.max(10, Number(e.target.value) || 40) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Window Start (IST)</span>
              <input
                type="text"
                value={config.windowStartHm}
                onChange={(e) => updateConfig({ windowStartHm: e.target.value })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Window End (IST)</span>
              <input
                type="text"
                value={config.windowEndHm}
                onChange={(e) => updateConfig({ windowEndHm: e.target.value })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.useVwapFilter}
                onChange={(e) => updateConfig({ useVwapFilter: e.target.checked })}
                className="w-4 h-4 accent-blue-600"
              />
              <span>VWAP Filter (Close &gt; / &lt; VWAP)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.useVolumeFilter}
                onChange={(e) => updateConfig({ useVolumeFilter: e.target.checked })}
                className="w-4 h-4 accent-blue-600"
              />
              <span>Volume &gt; 20 SMA Filter</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.trailingSlEnabled}
                onChange={(e) => updateConfig({ trailingSlEnabled: e.target.checked })}
                className="w-4 h-4 accent-blue-600"
              />
              <span>Trailing SL on favorable move</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.useFuturesProxy}
                onChange={(e) => updateConfig({ useFuturesProxy: e.target.checked })}
                className="w-4 h-4 accent-indigo-600"
              />
              <span>Use NIFTY Futures Proxy for VWAP / Volume</span>
            </label>
          </div>
        </section>

        {/* Spot 5m Candlestick Chart */}
        <section className="xl:col-span-2 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <NiftyCandleChart
            title="NIFTY 50 Spot (5m Candles)"
            subtitle="Dual-ST (12,1 & 14,2) + VWAP"
            badgeText={data?.source === 'fyers' ? 'Fyers Live' : 'Yahoo ^NSEI'}
            badgeTone={data?.source === 'fyers' ? 'live' : 'estimated'}
            candles={data?.candles ?? []}
            indicators={indicatorPoints}
            showOverlays
            height={295}
          />
        </section>
      </div>

      {/* Live Option Candlestick Chart (ATM+1 CE / PE) */}
      <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-bold text-slate-900 dark:text-white">
              Live Option Chart ({config.strikeMode})
            </span>
            <span className="font-mono text-slate-500 dark:text-slate-400">
              {activeOptionSymbol ??
                `NIFTY ${optionChartSide === 'CE' ? (data?.recommendedCeStrike ?? '—') : (data?.recommendedPeStrike ?? '—')} ${optionChartSide}`}
            </span>
            {optChartLoading && (
              <span className="text-[11px] font-mono text-slate-400">Loading…</span>
            )}
          </div>

          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono">
            <button
              type="button"
              onClick={() => setOptionChartSide('CE')}
              className={`min-h-[30px] px-3 rounded-md font-bold transition-colors ${
                optionChartSide === 'CE'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              CE {data?.recommendedCeStrike ?? ''}
              {data?.recommendedCe ? ` · ₹${data.recommendedCe.ltp.toFixed(1)}` : ''}
            </button>
            <button
              type="button"
              onClick={() => setOptionChartSide('PE')}
              className={`min-h-[30px] px-3 rounded-md font-bold transition-colors ${
                optionChartSide === 'PE'
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              PE {data?.recommendedPeStrike ?? ''}
              {data?.recommendedPe ? ` · ₹${data.recommendedPe.ltp.toFixed(1)}` : ''}
            </button>
          </div>
        </div>

        <NiftyCandleChart
          title={
            activeOptionSymbol
              ? `${activeOptionSymbol} (5m Candles)`
              : `NIFTY ${optionChartSide === 'CE' ? (data?.recommendedCeStrike ?? '') : (data?.recommendedPeStrike ?? '')} ${optionChartSide} (5m Candles)`
          }
          badgeText={
            optChartSource === 'fyers'
              ? 'Fyers Live Option Candles'
              : 'Est. Option Candles · Connect Fyers for Live'
          }
          badgeTone={optChartSource === 'fyers' ? 'live' : 'estimated'}
          candles={optChartCandles}
          height={235}
        />
      </section>

      {/* Active Position Card */}
      {activePosition && (
        <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border-2 border-blue-500/60 dark:border-blue-500/50 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span className={`font-bold ${activePosition.signalType === 'CE' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                ACTIVE BUY {activePosition.signalType}
              </span>
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                {activePosition.optionSymbol}
              </span>
              <span className="text-slate-500">{activePosition.mode.toUpperCase()} · {activePosition.lots}L ({activePosition.qty} qty)</span>
            </div>
            <button
              type="button"
              disabled={busyOrder}
              onClick={() => void executeExit(activePosition, activePosition.currentLtp, 'Manual Exit Now')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-4 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
            >
              <Square className="w-3.5 h-3.5" />
              Exit Now
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[10px] text-slate-400">Entry Time</div>
              <div className="font-semibold">{activePosition.entryCandleTime} IST</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Entry LTP</div>
              <div className="font-semibold">₹{activePosition.entryLtp.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Current LTP</div>
              <div className="font-semibold">₹{activePosition.currentLtp.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Live P&amp;L</div>
              <div className={`font-bold ${livePnlInr >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {livePnlPts >= 0 ? '+' : ''}{livePnlPts.toFixed(2)} pts ({formatInr(livePnlInr)})
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">SL / Trail SL</div>
              <div className="font-semibold text-red-700 dark:text-red-400">₹{activePosition.slPrice.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Target</div>
              <div className="font-semibold text-emerald-700 dark:text-emerald-400">₹{activePosition.targetPrice.toFixed(2)}</div>
            </div>
          </div>
        </section>
      )}

      {/* Closed Trades Table */}
      <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Signal &amp; Trade History ({closedTrades.length})
          </h2>
          {closedTrades.length > 0 && (
            <button
              type="button"
              onClick={() => setClosedTrades([])}
              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-600"
            >
              <Trash2 className="w-3 h-3" /> Clear
            </button>
          )}
        </div>
        {closedTrades.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">
            No completed NIFTY trades yet. Trades executed in Alert/Paper or Live mode appear here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 uppercase">
                  <th className="py-2 pr-3">Side</th>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Entry</th>
                  <th className="py-2 pr-3">Exit</th>
                  <th className="py-2 pr-3">P&amp;L</th>
                  <th className="py-2">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {closedTrades.map((t) => (
                  <tr key={t.id}>
                    <td className={`py-2 pr-3 font-bold ${t.signalType === 'CE' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                      {t.signalType}
                    </td>
                    <td className="py-2 pr-3">{t.optionSymbol}</td>
                    <td className="py-2 pr-3">₹{t.entryLtp.toFixed(2)}</td>
                    <td className="py-2 pr-3">₹{t.exitLtp.toFixed(2)}</td>
                    <td className={`py-2 pr-3 font-bold ${t.pnlRupees >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                      {t.pnlPoints >= 0 ? '+' : ''}{t.pnlPoints.toFixed(2)} ({formatInr(t.pnlRupees)})
                    </td>
                    <td className="py-2 font-sans text-slate-600 dark:text-slate-400">{t.exitReason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Last 1-Year Month-Wise Backtest (ATM+1) */}
      <NiftyBacktestPanel config={config} />

      {/* Timestamped 5m Candle Evaluation Console Log */}
      <section className="p-4 rounded-2xl bg-slate-950 text-slate-200 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wide">
            5m Candle Evaluation Console ({logs.length})
          </h2>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => setLogs([])}
              className="text-[11px] text-slate-400 hover:text-white"
            >
              Clear Log
            </button>
          )}
        </div>
        <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 font-mono text-[11px]">
          {logs.length === 0 ? (
            <div className="py-4 text-slate-500">Waiting for first completed 5-minute candle evaluation…</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className="py-1.5 flex flex-wrap gap-x-2">
                <span className="text-slate-500 tabular-nums">{entry.timeIst}</span>
                <span className={`font-bold ${
                  entry.action === 'BUY_CE'
                    ? 'text-emerald-400'
                    : entry.action === 'BUY_PE'
                    ? 'text-red-400'
                    : entry.action === 'EXIT'
                    ? 'text-sky-400'
                    : entry.action === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-amber-300'
                }`}>
                  [{entry.action}]
                </span>
                <span className="text-slate-400">bar {entry.candleTime}</span>
                <span className="text-slate-200 font-sans">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
