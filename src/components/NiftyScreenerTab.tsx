import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { computeNiftyIndicators, type NiftyCandle, type NiftyIndicatorPoint } from '../lib/niftyIndicators';
import {
  DEFAULT_NIFTY_CONFIG,
  collectNiftySessionAlerts,
  evaluateActiveNiftyExit,
  evaluateLatestNiftyCandle,
  type NiftyActivePosition,
  type NiftyAlgoConfig,
  type NiftyBreadthPayload,
  type NiftyClosedTrade,
  type NiftyFyersOrderFeedItem,
  type NiftyLogEntry,
  type NiftyMarketPayload,
  type NiftyStrikeMode,
  type NiftyTimeframe,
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
const STORAGE_ORDER_FEED_KEY = 'nifty_dual_st_order_feed_v1';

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
  const [timeframe, setTimeframe] = useState<NiftyTimeframe>('5m');
  const [data, setData] = useState<NiftyMarketPayload | null>(null);
  const [crossData, setCrossData] = useState<NiftyMarketPayload | null>(null);
  const [crossLoading, setCrossLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [manualStopInput, setManualStopInput] = useState<string>('');
  const [manualLimitBufPct, setManualLimitBufPct] = useState<number>(1);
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
  const [liveSpotTick, setLiveSpotTick] = useState<number | null>(null);
  const [liveOptTick, setLiveOptTick] = useState<number | null>(null);
  const [lastTickIst, setLastTickIst] = useState<string>('');
  const [alertFilter, setAlertFilter] = useState<'ALL' | 'TRIGGERED' | 'ARMED'>('ALL');
  const [breadth, setBreadth] = useState<NiftyBreadthPayload | null>(null);
  const [breadthLoading, setBreadthLoading] = useState(false);
  const [orderFeed, setOrderFeed] = useState<NiftyFyersOrderFeedItem[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_ORDER_FEED_KEY);
      if (raw) return (JSON.parse(raw) as NiftyFyersOrderFeedItem[]).slice(0, 60);
    } catch {
      // Ignore storage error
    }
    return [];
  });

  const spotFormingRef = useRef<NiftyCandle | null>(null);
  const crossFormingRef = useRef<NiftyCandle | null>(null);
  const optFormingRef = useRef<{ symbol: string; candle: NiftyCandle } | null>(null);
  const lastEvaluatedCandleRef = useRef<string>('');
  const lastAutoTriggeredKeyRef = useRef<string>('');
  const activePosRef = useRef<NiftyActivePosition | null>(null);
  activePosRef.current = activePosition;

  const fetchBreadth = useCallback(async () => {
    setBreadthLoading(true);
    try {
      const resp = await fetch('/api/nifty/breadth', { credentials: 'include' });
      if (!resp.ok) return;
      const json = (await resp.json()) as NiftyBreadthPayload;
      if (json.ok) setBreadth(json);
    } catch {
      // Keep last known breadth snapshot on transient error
    } finally {
      setBreadthLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBreadth();
    const pollMs = data?.marketOpen ? 20_000 : 60_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchBreadth();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [fetchBreadth, data?.marketOpen]);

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

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ORDER_FEED_KEY, JSON.stringify(orderFeed.slice(0, 60)));
    } catch {
      // Ignore
    }
  }, [orderFeed]);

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
    const otherTf: NiftyTimeframe = timeframe === '5m' ? '15m' : '5m';
    setCrossLoading(true);
    try {
      const params = new URLSearchParams({
        timeframe,
        useFuturesProxy: config.useFuturesProxy ? '1' : '0',
        strikeMode: config.strikeMode,
      });
      if (config.selectedExpiry) {
        params.set('expiryTs', config.selectedExpiry);
      }
      const crossParams = new URLSearchParams({
        timeframe: otherTf,
        useFuturesProxy: config.useFuturesProxy ? '1' : '0',
        strikeMode: config.strikeMode,
        skipChain: '1',
      });
      const [primaryResp, crossResp] = await Promise.all([
        fetch(`/api/nifty/data?${params.toString()}`, { credentials: 'include' }),
        fetch(`/api/nifty/data?${crossParams.toString()}`, { credentials: 'include' }).catch(() => null),
      ]);
      const json = (await primaryResp.json()) as NiftyMarketPayload & { error?: string };
      if (!primaryResp.ok || !json.ok) {
        setError(json.error || `Failed to load NIFTY data (HTTP ${primaryResp.status}).`);
        return;
      }
      setData(json);
      if (crossResp && crossResp.ok) {
        const crossJson = (await crossResp.json()) as NiftyMarketPayload;
        if (crossJson.ok) setCrossData(crossJson);
      }
    } catch {
      setError('Network error loading NIFTY 50 data.');
    } finally {
      setLoading(false);
      setCrossLoading(false);
    }
  }, [timeframe, config.useFuturesProxy, config.selectedExpiry, config.strikeMode]);

  useEffect(() => {
    lastEvaluatedCandleRef.current = '';
    spotFormingRef.current = null;
    crossFormingRef.current = null;
    optFormingRef.current = null;
    void fetchMarketData();
    const pollMs = data?.marketOpen ? 10_000 : 30_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchMarketData();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [fetchMarketData, data?.marketOpen]);

  // Live option candlestick chart (real Fyers option candles when connected, else estimated from spot candles)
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
    const params = new URLSearchParams({ symbol: activeOptionSymbol, timeframe });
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
    timeframe,
    optionChartSide,
    config.strikeMode,
    activeOptionSymbol,
    activeOptionLtp,
    fyersStatus?.configured,
  ]);

  // Fast 3-second live LTP polling for real-time Spot + Option charts when Fyers is connected
  useEffect(() => {
    if (!fyersStatus?.configured) {
      setLiveSpotTick(null);
      setLiveOptTick(null);
      return;
    }
    let cancelled = false;
    const optSym = activeOptionSymbol && !activeOptionSymbol.includes('PREVIEW') ? activeOptionSymbol : null;
    const symbols = optSym ? `NSE:NIFTY50-INDEX,${optSym}` : 'NSE:NIFTY50-INDEX';
    const pollTick = () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      fetch(`/api/nifty/ltp?${new URLSearchParams({ symbols }).toString()}`, {
        credentials: 'include',
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { ok?: boolean; ltpMap?: Record<string, number> } | null) => {
          if (cancelled || !j?.ok || !j.ltpMap) return;
          const sp = j.ltpMap['NSE:NIFTY50-INDEX'];
          if (typeof sp === 'number' && sp > 0) setLiveSpotTick(sp);
          if (optSym) {
            const op = j.ltpMap[optSym];
            if (typeof op === 'number' && op > 0) setLiveOptTick(op);
          } else {
            setLiveOptTick(null);
          }
          setLastTickIst(nowIstHms());
        })
        .catch(() => {
          // Retry on next 3s tick
        });
    };
    pollTick();
    const timer = window.setInterval(pollTick, 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [fyersStatus?.configured, activeOptionSymbol]);

  const effectiveSpotLtp = liveSpotTick ?? data?.spotLtp ?? 0;
  const effectiveOptLtp =
    liveOptTick ??
    activeOptionLtp ??
    (optChartCandles.length > 0 ? optChartCandles[optChartCandles.length - 1].close : 0);

  // Append a live forming candle strictly for visual chart display (signals stay strictly on closed bars!)
  const barDurationSec = timeframe === '15m' ? 900 : 300;
  const buildWithFormingBar = (
    closedCandles: NiftyCandle[],
    ltp: number,
    prevRef: NiftyCandle | null,
    bucketSec: number = barDurationSec
  ): { candles: NiftyCandle[]; forming: NiftyCandle | null } => {
    if (closedCandles.length === 0 || !data?.marketOpen || ltp <= 0) {
      return { candles: closedCandles, forming: null };
    }
    const last = closedCandles[closedCandles.length - 1];
    const nowBucket = Math.floor(Date.now() / 1000 / bucketSec) * bucketSec;
    if (nowBucket <= last.timestamp) {
      return { candles: closedCandles, forming: null };
    }
    const open = prevRef && prevRef.timestamp === nowBucket ? prevRef.open : last.close;
    const high =
      prevRef && prevRef.timestamp === nowBucket
        ? Math.max(prevRef.high, ltp)
        : Math.max(open, ltp);
    const low =
      prevRef && prevRef.timestamp === nowBucket
        ? Math.min(prevRef.low, ltp)
        : Math.min(open, ltp);
    const forming: NiftyCandle = {
      timestamp: nowBucket,
      dateStr: new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(nowBucket * 1000)),
      timeHm: new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(nowBucket * 1000)),
      open,
      high,
      low,
      close: ltp,
      volume: 0,
    };
    return { candles: [...closedCandles, forming], forming };
  };

  // Closed-candle indicator series (strictly used for signal triggers!)
  const indicatorPoints = useMemo(() => {
    if (!data?.candles || data.candles.length === 0) return [];
    return computeNiftyIndicators(data.candles);
  }, [data?.candles]);

  // Display candle + indicator series (includes live forming candle for real-time Spot & Option charts)
  const spotDisplayCandles = useMemo(() => {
    const res = buildWithFormingBar(data?.candles ?? [], effectiveSpotLtp, spotFormingRef.current);
    spotFormingRef.current = res.forming;
    return res.candles;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.candles, data?.marketOpen, effectiveSpotLtp, barDurationSec]);

  const spotDisplayIndicators = useMemo(() => {
    if (spotDisplayCandles.length === 0) return [];
    return computeNiftyIndicators(spotDisplayCandles);
  }, [spotDisplayCandles]);

  const optDisplayCandles = useMemo(() => {
    const symKey = activeOptionSymbol || optionChartSide;
    const prev = optFormingRef.current?.symbol === symKey ? optFormingRef.current.candle : null;
    const res = buildWithFormingBar(optChartCandles, effectiveOptLtp, prev);
    optFormingRef.current = res.forming ? { symbol: symKey, candle: res.forming } : null;
    return res.candles;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optChartCandles, data?.marketOpen, effectiveOptLtp, activeOptionSymbol, optionChartSide, barDurationSec]);

  const optDisplayIndicators = useMemo(() => {
    if (optDisplayCandles.length === 0) return [];
    return computeNiftyIndicators(optDisplayCandles);
  }, [optDisplayCandles]);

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
        tradesToday,
        effectiveSpotLtp || undefined
      ),
    [indicatorPoints, config, activePosition, tradesToday, effectiveSpotLtp]
  );

  // Companion timeframe (5m <-> 15m) indicator evaluation for Dual-ST Cross-Check
  const companionTf: NiftyTimeframe = timeframe === '5m' ? '15m' : '5m';
  const crossBarDurationSec = companionTf === '15m' ? 900 : 300;
  const crossIndicatorPoints = useMemo(() => {
    if (!crossData?.candles || crossData.candles.length === 0) return [];
    return computeNiftyIndicators(crossData.candles);
  }, [crossData?.candles]);

  const crossDisplayCandles = useMemo(() => {
    const res = buildWithFormingBar(
      crossData?.candles ?? [],
      effectiveSpotLtp,
      crossFormingRef.current,
      crossBarDurationSec
    );
    crossFormingRef.current = res.forming;
    return res.candles;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossData?.candles, data?.marketOpen, effectiveSpotLtp, crossBarDurationSec]);

  const crossDisplayIndicators = useMemo(() => {
    if (crossDisplayCandles.length === 0) return [];
    return computeNiftyIndicators(crossDisplayCandles);
  }, [crossDisplayCandles]);

  const crossEvaluation = useMemo(
    () =>
      evaluateLatestNiftyCandle(
        crossIndicatorPoints,
        config,
        Boolean(activePosition),
        tradesToday,
        effectiveSpotLtp || undefined
      ),
    [crossIndicatorPoints, config, activePosition, tradesToday, effectiveSpotLtp]
  );

  const chart5m =
    timeframe === '5m'
      ? {
          candles: spotDisplayCandles,
          indicators: spotDisplayIndicators,
          source: data?.source ?? 'yahoo_fallback',
          armedSetup: evaluation.armedSetup,
        }
      : {
          candles: crossDisplayCandles,
          indicators: crossDisplayIndicators,
          source: crossData?.source ?? data?.source ?? 'yahoo_fallback',
          armedSetup: crossEvaluation.armedSetup,
        };
  const chart15m =
    timeframe === '15m'
      ? {
          candles: spotDisplayCandles,
          indicators: spotDisplayIndicators,
          source: data?.source ?? 'yahoo_fallback',
          armedSetup: evaluation.armedSetup,
        }
      : {
          candles: crossDisplayCandles,
          indicators: crossDisplayIndicators,
          source: crossData?.source ?? data?.source ?? 'yahoo_fallback',
          armedSetup: crossEvaluation.armedSetup,
        };

  const summarizeTfSt = useCallback(
    (
      tfLabel: NiftyTimeframe,
      pts: NiftyIndicatorPoint[],
      ev: ReturnType<typeof evaluateLatestNiftyCandle>
    ) => {
      const last = pts.at(-1) ?? null;
      const st12 = last?.st12_1Dir ?? null;
      const st14 = last?.st14_2Dir ?? null;
      const alignment: 'BULLISH' | 'BEARISH' | 'MIXED' =
        st12 === 1 && st14 === 1 ? 'BULLISH' : st12 === -1 && st14 === -1 ? 'BEARISH' : 'MIXED';

      // Find latest Dual-ST alignment flip bar for clear trader context
      let lastFlip: { side: 'CE' | 'PE'; timeHm: string; dateStr: string; price: number } | null = null;
      for (let i = pts.length - 1; i >= 1; i--) {
        const cur = pts[i];
        const prev = pts[i - 1];
        const curBull = cur.st12_1Dir === 1 && cur.st14_2Dir === 1;
        const prevBull = prev.st12_1Dir === 1 && prev.st14_2Dir === 1;
        const curBear = cur.st12_1Dir === -1 && cur.st14_2Dir === -1;
        const prevBear = prev.st12_1Dir === -1 && prev.st14_2Dir === -1;
        if (curBull && !prevBull) {
          lastFlip = { side: 'CE', timeHm: cur.candle.timeHm, dateStr: cur.candle.dateStr, price: cur.candle.close };
          break;
        }
        if (curBear && !prevBear) {
          lastFlip = { side: 'PE', timeHm: cur.candle.timeHm, dateStr: cur.candle.dateStr, price: cur.candle.close };
          break;
        }
      }

      let stBuyBadge = 'ST WAIT';
      let stBuyTone: 'ce' | 'pe' | 'wait' = 'wait';
      if (ev.signal === 'BUY_CE') {
        stBuyBadge = 'ST BUY CE';
        stBuyTone = 'ce';
      } else if (ev.signal === 'BUY_PE') {
        stBuyBadge = 'ST BUY PE';
        stBuyTone = 'pe';
      } else if (ev.armedSetup?.side === 'CE') {
        stBuyBadge = 'ST ARMED CE';
        stBuyTone = 'ce';
      } else if (ev.armedSetup?.side === 'PE') {
        stBuyBadge = 'ST ARMED PE';
        stBuyTone = 'pe';
      } else if (alignment === 'BULLISH') {
        stBuyBadge = 'ST BULLISH (CE)';
        stBuyTone = 'ce';
      } else if (alignment === 'BEARISH') {
        stBuyBadge = 'ST BEARISH (PE)';
        stBuyTone = 'pe';
      }

      return {
        tf: tfLabel,
        close: last?.candle.close ?? null,
        barTime: last ? `${last.candle.dateStr} ${last.candle.timeHm}` : '—',
        barHm: last?.candle.timeHm ?? '—',
        st12,
        st14,
        st12Val: last?.st12_1 ?? null,
        st14Val: last?.st14_2 ?? null,
        alignment,
        lastFlip,
        stBuyBadge,
        stBuyTone,
        armedSide: ev.armedSetup?.side ?? null,
        armedPrice: ev.armedSetup?.triggerPrice ?? null,
        reason: ev.reason,
      };
    },
    []
  );

  const primaryTfSummary = useMemo(
    () => summarizeTfSt(timeframe, indicatorPoints, evaluation),
    [summarizeTfSt, timeframe, indicatorPoints, evaluation]
  );
  const companionTfSummary = useMemo(
    () => summarizeTfSt(companionTf, crossIndicatorPoints, crossEvaluation),
    [summarizeTfSt, companionTf, crossIndicatorPoints, crossEvaluation]
  );
  const tf5Summary = timeframe === '5m' ? primaryTfSummary : companionTfSummary;
  const tf15Summary = timeframe === '15m' ? primaryTfSummary : companionTfSummary;
  const mtfAlignment: 'CE' | 'PE' | 'WAIT' =
    tf5Summary.alignment === 'BULLISH' && tf15Summary.alignment === 'BULLISH'
      ? 'CE'
      : tf5Summary.alignment === 'BEARISH' && tf15Summary.alignment === 'BEARISH'
        ? 'PE'
        : 'WAIT';

  const copyStrikeText = useCallback(async (key: string, text: string) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const el = document.createElement('textarea');
        el.value = text;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setError(`Could not copy "${text}" automatically. Select and copy manually.`);
    }
  }, []);

  const optionChartPricesByTime = useMemo(() => {
    const map: Record<string, number> = {};
    const targetDate = data?.sessionDate;
    for (const c of optChartCandles) {
      if (!targetDate || c.dateStr === targetDate) {
        map[c.timeHm] = c.close;
      }
    }
    return map;
  }, [optChartCandles, data?.sessionDate]);

  const optionSlTargetOverlay = useMemo(() => {
    const qty = Math.max(1, config.lots) * (data?.lotSize || 65);
    if (activePosition && activePosition.signalType === optionChartSide) {
      return {
        entryPrice: activePosition.entryLtp,
        slPrice: activePosition.slPrice,
        targetPrice: activePosition.targetPrice,
        slAmount: Math.max(0, (activePosition.entryLtp - activePosition.slPrice) * activePosition.qty),
        targetAmount: Math.max(0, (activePosition.targetPrice - activePosition.entryLtp) * activePosition.qty),
        isActivePosition: true,
      };
    }
    if (effectiveOptLtp > 0) {
      const slPrice = Math.max(0.05, effectiveOptLtp - config.slPoints);
      const targetPrice = effectiveOptLtp + config.targetPoints;
      return {
        entryPrice: effectiveOptLtp,
        slPrice,
        targetPrice,
        slAmount: Math.max(0, (effectiveOptLtp - slPrice) * qty),
        targetAmount: Math.max(0, config.targetPoints * qty),
        isActivePosition: false,
      };
    }
    return null;
  }, [activePosition, optionChartSide, effectiveOptLtp, config.lots, config.slPoints, config.targetPoints, data?.lotSize]);

  const sessionAlerts = useMemo(() => {
    const ceLeg =
      data?.recommendedCe
        ? optionChartSide === 'CE' && liveOptTick && liveOptTick > 0
          ? { ...data.recommendedCe, ltp: liveOptTick }
          : data.recommendedCe
        : null;
    const peLeg =
      data?.recommendedPe
        ? optionChartSide === 'PE' && liveOptTick && liveOptTick > 0
          ? { ...data.recommendedPe, ltp: liveOptTick }
          : data.recommendedPe
        : null;
    return collectNiftySessionAlerts(indicatorPoints, config, {
      lotSize: data?.lotSize || 65,
      atmStrike: data?.atmStrike ?? null,
      ceStrike: data?.recommendedCeStrike ?? null,
      peStrike: data?.recommendedPeStrike ?? null,
      ceLeg,
      peLeg,
      liveSpotLtp: effectiveSpotLtp || null,
      optionChartSide,
      optionChartPricesByTime,
      optionChartIsLive: optChartSource === 'fyers',
    });
  }, [
    indicatorPoints,
    config,
    data?.lotSize,
    data?.atmStrike,
    data?.recommendedCeStrike,
    data?.recommendedPeStrike,
    data?.recommendedCe,
    data?.recommendedPe,
    optionChartSide,
    liveOptTick,
    effectiveSpotLtp,
    optionChartPricesByTime,
    optChartSource,
  ]);

  const triggeredCount = sessionAlerts.filter((a) => a.status === 'TRIGGERED').length;
  const armedCount = sessionAlerts.filter((a) => a.status === 'ARMED').length;
  const alertFeedQty = Math.max(1, config.lots) * (data?.lotSize || 65);
  const newestActionableAlertId =
    sessionAlerts.find((a) => a.status === 'TRIGGERED' || a.status === 'ARMED')?.id ?? null;

  const roundTick = (n: number) => Number((Math.round(n * 20) / 20).toFixed(2));

  const resolveSignalCandleHigh = useCallback(
    (side: 'CE' | 'PE', candleTime?: string) => {
      if (optionChartSide !== side || optChartCandles.length === 0) {
        return { high: 0, timeHm: '', matchedBar: false, isEstimated: true };
      }
      const hmMatch = String(candleTime ?? '').match(/(\d{2}:\d{2})$/);
      const targetHm = hmMatch ? hmMatch[1] : '';
      let picked: NiftyCandle | null = null;
      let matchedBar = false;
      if (targetHm) {
        for (let i = optChartCandles.length - 1; i >= 0; i--) {
          if (optChartCandles[i].timeHm === targetHm) {
            picked = optChartCandles[i];
            matchedBar = true;
            break;
          }
        }
      }
      if (!picked) {
        picked = optChartCandles[optChartCandles.length - 1];
      }
      return {
        high: picked && picked.high > 0 ? roundTick(picked.high) : 0,
        timeHm: picked?.timeHm ?? '',
        matchedBar,
        isEstimated: optChartSource !== 'fyers',
      };
    },
    [optionChartSide, optChartCandles, optChartSource]
  );

  const executeEntry = useCallback(
    async (
      signalType: 'CE' | 'PE',
      candleTime: string,
      reason: string,
      spotTrigger?: number,
      orderOpts?: { triggerHigh?: number; limitPrice?: number; forceOrderType?: 'LIMIT' | 'STOP_LIMIT' }
    ) => {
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
      const liveMatchTick =
        optionChartSide === signalType && liveOptTick && liveOptTick > 0 ? liveOptTick : 0;
      const entryLtp =
        liveMatchTick > 0
          ? liveMatchTick
          : leg && leg.ltp > 0
            ? leg.ltp
            : 118;
      const lotSize = data.lotSize || 65;
      const qty = Math.max(1, config.lots) * lotSize;
      const entryOrderMode = config.entryOrderMode ?? 'AUTO_SL_LIMIT';
      const autoHighInfo = resolveSignalCandleHigh(signalType, candleTime);
      const explicitHigh =
        orderOpts?.triggerHigh && orderOpts.triggerHigh > 0
          ? roundTick(orderOpts.triggerHigh)
          : autoHighInfo.high;
      const wantSlLimit =
        orderOpts?.forceOrderType === 'STOP_LIMIT'
          ? explicitHigh > 0
          : orderOpts?.forceOrderType === 'LIMIT'
            ? false
            : entryOrderMode === 'AUTO_SL_LIMIT' && explicitHigh > 0 && entryLtp < explicitHigh;
      const submitOrderType: 'STOP_LIMIT' | 'LIMIT' = wantSlLimit ? 'STOP_LIMIT' : 'LIMIT';
      const submitStopPrice = submitOrderType === 'STOP_LIMIT' ? explicitHigh : 0;
      const submitLimitPrice =
        submitOrderType === 'STOP_LIMIT'
          ? orderOpts?.limitPrice && orderOpts.limitPrice >= submitStopPrice
            ? roundTick(orderOpts.limitPrice)
            : roundTick(Math.max(submitStopPrice + 0.05, submitStopPrice * (1 + Math.max(0.1, manualLimitBufPct) / 100)))
          : roundTick(entryLtp);
      const slBasis = submitOrderType === 'STOP_LIMIT' ? submitStopPrice : entryLtp;
      const slEst = Number(Math.max(0.05, slBasis - config.slPoints).toFixed(2));
      const tgtEst = Number((slBasis + config.targetPoints).toFixed(2));
      const submittedAtFallback = `${data.sessionDate} ${nowIstHms()} IST`;

      // Advance / Decline Market Breadth Entry Guard (block trade if breadth mismatches CE/PE direction)
      const breadthFilterOn = config.useBreadthFilter !== false;
      if (breadthFilterOn && breadth) {
        const supported = signalType === 'CE' ? breadth.ceSupported : breadth.peSupported;
        if (!supported) {
          const msg = `Blocked BUY ${signalType}: Advance/Decline mismatch (Adv ${breadth.advances} vs Dec ${breadth.declines}, bias ${breadth.bias}).`;
          const blockedItem: NiftyFyersOrderFeedItem = {
            id: `OF-BD-${Date.now().toString(36)}`,
            brokerOrderId: 'BREADTH_SKIP',
            mode: config.mode,
            orderType: submitOrderType,
            side: 'BUY',
            signalType,
            optionSymbol: symbol,
            strike: selectedStrike,
            qty,
            lots: config.lots,
            stopPrice: submitStopPrice || undefined,
            limitPrice: submitLimitPrice,
            fillPrice: 0,
            slippagePts: 0,
            spotTrigger,
            slPrice: slEst,
            targetPrice: tgtEst,
            capitalRequired: Number((entryLtp * qty).toFixed(2)),
            status: 'REJECTED',
            submittedAtIst: submittedAtFallback,
            candleTime,
            message: msg,
          };
          setOrderFeed((prev) => [blockedItem, ...prev].slice(0, 60));
          appendLog({ candleTime, action: 'SKIP', message: msg });
          setError(msg);
          return;
        }
      }

      if (config.mode === 'live' && (!fyersStatus?.configured || !liveConfirmed || !leg?.symbol)) {
        const msg = 'Blocked live entry: ensure Fyers is connected, live confirmation is checked, and option chain resolved.';
        const entryItem: NiftyFyersOrderFeedItem = {
            id: `OF-${Date.now().toString(36)}`,
            brokerOrderId: 'BLOCKED',
            mode: 'live',
            orderType: submitOrderType,
            side: 'BUY',
            signalType,
            optionSymbol: symbol,
            strike: selectedStrike,
            qty,
            lots: config.lots,
            stopPrice: submitStopPrice || undefined,
            limitPrice: submitLimitPrice,
            fillPrice: 0,
            slippagePts: 0,
            spotTrigger,
            slPrice: slEst,
            targetPrice: tgtEst,
            capitalRequired: Number((entryLtp * qty).toFixed(2)),
            status: 'REJECTED',
            submittedAtIst: submittedAtFallback,
            candleTime,
            message: msg,
        };
        setOrderFeed((prev) => [entryItem, ...prev].slice(0, 60));
        appendLog({ candleTime, action: 'ERROR', message: msg });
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
            orderType: submitOrderType,
            side: 'BUY',
            symbol,
            qty,
            price: entryLtp,
            stopPrice: submitOrderType === 'STOP_LIMIT' ? submitStopPrice : undefined,
            limitPrice: submitLimitPrice,
            slPoints: config.slPoints,
            tpPoints: config.targetPoints,
            confirmLive: config.mode === 'live' && liveConfirmed,
          }),
        });
        const json = (await resp.json()) as {
          ok?: boolean;
          orderType?: 'LIMIT' | 'STOP_LIMIT' | 'MARKET';
          brokerOrderId?: string;
          stopPrice?: number;
          limitPrice?: number;
          fillPrice?: number;
          slippagePts?: number;
          brokerStatus?: 'SUBMITTED' | 'FILLED' | 'REJECTED' | 'SIMULATED';
          submittedAtIst?: string;
          message?: string;
          error?: string;
        };
        const orderStop = Number(json.stopPrice) > 0 ? Number(json.stopPrice) : submitStopPrice;
        const orderLimit = Number(json.limitPrice) > 0 ? Number(json.limitPrice) : submitLimitPrice;
        const tsIst = json.submittedAtIst || submittedAtFallback;

        if (!resp.ok || !json.ok) {
          const errMsg = json.error || `Order failed (HTTP ${resp.status}).`;
          const rejItem: NiftyFyersOrderFeedItem = {
              id: `OF-${Date.now().toString(36)}`,
              brokerOrderId: json.brokerOrderId || 'REJECTED',
              mode: config.mode,
              orderType: json.orderType || submitOrderType,
              side: 'BUY',
              signalType,
              optionSymbol: symbol,
              strike: selectedStrike,
              qty,
              lots: config.lots,
              stopPrice: orderStop || undefined,
              limitPrice: orderLimit,
              fillPrice: 0,
              slippagePts: 0,
              spotTrigger,
              slPrice: slEst,
              targetPrice: tgtEst,
              capitalRequired: Number((orderLimit * qty).toFixed(2)),
              status: 'REJECTED',
              submittedAtIst: tsIst,
              candleTime,
              message: errMsg,
          };
          setOrderFeed((prev) => [rejItem, ...prev].slice(0, 60));
          appendLog({ candleTime, action: 'ERROR', message: errMsg });
          if (config.mode === 'live') setIsRunning(false);
          return;
        }

        const fill = Number(json.fillPrice) > 0 ? Number(json.fillPrice) : orderLimit;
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
          entryTimeIst: tsIst,
          entryCandleTime: candleTime,
          entryLtp: fill,
          currentLtp: fill,
          peakLtp: fill,
          slPrice: Number(Math.max(0.05, fill - config.slPoints).toFixed(2)),
          targetPrice: Number((fill + config.targetPoints).toFixed(2)),
          brokerOrderId: json.brokerOrderId,
        };
        setActivePosition(pos);
        const okItem: NiftyFyersOrderFeedItem = {
            id: `OF-${Date.now().toString(36)}`,
            brokerOrderId: json.brokerOrderId || 'OK',
            mode: config.mode,
            orderType: json.orderType || submitOrderType,
            side: 'BUY',
            signalType,
            optionSymbol: symbol,
            strike: selectedStrike,
            qty,
            lots: config.lots,
            stopPrice: orderStop || undefined,
            limitPrice: orderLimit,
            fillPrice: fill,
            slippagePts: Number(json.slippagePts ?? 0),
            spotTrigger,
            slPrice: pos.slPrice,
            targetPrice: pos.targetPrice,
            capitalRequired: Number((fill * qty).toFixed(2)),
            status: json.brokerStatus || (config.mode === 'live' ? 'SUBMITTED' : 'SIMULATED'),
            submittedAtIst: tsIst,
            candleTime,
            message:
              json.message ||
              ((json.orderType || submitOrderType) === 'STOP_LIMIT'
                ? `${config.mode.toUpperCase()} SL-LIMIT BUY Trig ₹${orderStop.toFixed(2)} → Limit ₹${orderLimit.toFixed(2)}`
                : `${config.mode.toUpperCase()} LIMIT BUY @ ₹${fill.toFixed(2)}`),
        };
        setOrderFeed((prev) => [okItem, ...prev].slice(0, 60));
        appendLog({
          candleTime,
          action: signalType === 'CE' ? 'BUY_CE' : 'BUY_PE',
          message:
            (json.orderType || submitOrderType) === 'STOP_LIMIT'
              ? `${config.mode.toUpperCase()} SL-LIMIT BUY ${symbol} (${qty} qty) · Trigger ₹${orderStop.toFixed(2)} → Limit ₹${orderLimit.toFixed(2)} (ID: ${json.brokerOrderId || 'OK'}) · SL ₹${pos.slPrice.toFixed(2)} · Tgt ₹${pos.targetPrice.toFixed(2)} — ${reason}`
              : `${config.mode.toUpperCase()} LIMIT BUY ${symbol} (${qty} qty) @ ₹${fill.toFixed(2)} (0 slippage · ID: ${json.brokerOrderId || 'OK'}) · SL ₹${pos.slPrice.toFixed(2)} · Tgt ₹${pos.targetPrice.toFixed(2)} — ${reason}`,
        });
      } catch {
        appendLog({ candleTime, action: 'ERROR', message: 'Network error placing NIFTY order.' });
      } finally {
        setBusyOrder(false);
      }
    },
    [data, busyOrder, config, fyersStatus?.configured, liveConfirmed, optionChartSide, liveOptTick, breadth, appendLog, resolveSignalCandleHigh, manualLimitBufPct]
  );

  const executeExit = useCallback(
    async (pos: NiftyActivePosition, exitLtp: number, reason: string) => {
      if (busyOrder) return;
      setBusyOrder(true);
      try {
        let brokerOrderId = `NSIM-X-${Math.floor(10000 + Math.random() * 89999)}`;
        let submittedAtIst = `${data?.sessionDate ?? ''} ${nowIstHms()} IST`.trim();
        let brokerStatus: NiftyFyersOrderFeedItem['status'] = 'SIMULATED';

        if (pos.mode === 'live') {
          const resp = await fetch('/api/nifty/order', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'live',
              orderType: 'MARKET',
              side: 'SELL',
              symbol: pos.optionSymbol,
              qty: pos.qty,
              price: exitLtp,
              confirmLive: true,
            }),
          });
          const json = (await resp.json()) as {
            ok?: boolean;
            brokerOrderId?: string;
            submittedAtIst?: string;
            error?: string;
          };
          if (!resp.ok || !json.ok) {
            appendLog({
              candleTime: nowIstHm(),
              action: 'ERROR',
              message: `Live exit failed (${json.error || resp.status}) — verify in Fyers immediately!`,
            });
            return;
          }
          brokerOrderId = json.brokerOrderId || brokerOrderId;
          submittedAtIst = json.submittedAtIst || submittedAtIst;
          brokerStatus = 'SUBMITTED';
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
          exitTimeIst: submittedAtIst,
          entryLtp: pos.entryLtp,
          exitLtp,
          pnlPoints,
          pnlRupees,
          exitReason: reason,
        };
        setClosedTrades((prev) => [closed, ...prev].slice(0, 40));
        const exitItem: NiftyFyersOrderFeedItem = {
            id: `OF-X-${Date.now().toString(36)}`,
            brokerOrderId,
            mode: pos.mode,
            orderType: pos.mode === 'live' ? 'MARKET' : 'LIMIT',
            side: 'SELL',
            signalType: pos.signalType,
            optionSymbol: pos.optionSymbol,
            strike: pos.strike,
            qty: pos.qty,
            lots: pos.lots,
            limitPrice: exitLtp,
            fillPrice: exitLtp,
            slippagePts: 0,
            slPrice: pos.slPrice,
            targetPrice: pos.targetPrice,
            capitalRequired: Number((exitLtp * pos.qty).toFixed(2)),
            status: brokerStatus,
            submittedAtIst,
            candleTime: nowIstHm(),
            message: `EXIT (${reason}) · P&L ${pnlPoints >= 0 ? '+' : ''}${pnlPoints} pts (${formatInr(pnlRupees)})`,
        };
        setOrderFeed((prev) => [exitItem, ...prev].slice(0, 60));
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

  // Evaluate every newly closed candle (log reason & auto-enter when Running)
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
          message: `Closed ${timeframe} candle checked — holding ${activePosition.optionSymbol} (SL ₹${check.updatedSlPrice.toFixed(2)}, Tgt ₹${activePosition.targetPrice.toFixed(2)}).`,
        });
      }
      return;
    }

    if (evaluation.signal === 'BUY_CE' || evaluation.signal === 'BUY_PE') {
      if (isRunning && (config.mode === 'paper' || data.marketOpen)) {
        const triggerKey = `${evaluation.signal}-${evaluation.armedSetup?.candleTime ?? evaluation.candleTime}`;
        if (lastAutoTriggeredKeyRef.current !== triggerKey) {
          lastAutoTriggeredKeyRef.current = triggerKey;
          void executeEntry(
            evaluation.signal === 'BUY_CE' ? 'CE' : 'PE',
            evaluation.candleTime,
            evaluation.reason,
            evaluation.armedSetup?.triggerPrice
          );
        }
      } else {
        appendLog({
          candleTime: evaluation.candleTime,
          action: evaluation.signal,
          message: `${evaluation.reason}${isRunning ? ' (market closed — alert only)' : ' (algo paused — alert only)'}`,
        });
      }
    } else if (evaluation.signalStatus === 'ARMED_CE' || evaluation.signalStatus === 'ARMED_PE') {
      appendLog({
        candleTime: evaluation.candleTime,
        action: 'INFO',
        message: evaluation.reason,
      });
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

  // Real-time Armed CE/PE breakout trigger on 3s live tick (pushes zero-slippage LIMIT order immediately to Fyers when Running)
  useEffect(() => {
    if (!isRunning || activePosition || !data?.marketOpen || !effectiveSpotLtp) return;
    if (evaluation.signal !== 'BUY_CE' && evaluation.signal !== 'BUY_PE') return;
    const triggerKey = `${evaluation.signal}-${evaluation.armedSetup?.candleTime ?? evaluation.candleTime}`;
    if (lastAutoTriggeredKeyRef.current === triggerKey) return;
    lastAutoTriggeredKeyRef.current = triggerKey;
    void executeEntry(
      evaluation.signal === 'BUY_CE' ? 'CE' : 'PE',
      evaluation.candleTime,
      evaluation.reason,
      evaluation.armedSetup?.triggerPrice
    );
  }, [isRunning, activePosition, data?.marketOpen, effectiveSpotLtp, evaluation, executeEntry]);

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
  const activeCapital = activePosition ? activePosition.entryLtp * activePosition.qty : 0;
  const livePnlPct = activeCapital > 0 ? (livePnlInr / activeCapital) * 100 : 0;
  const activeSlInr = activePosition
    ? (activePosition.slPrice - activePosition.entryLtp) * activePosition.qty
    : 0;
  const activeSlPct = activeCapital > 0 ? (activeSlInr / activeCapital) * 100 : 0;
  const activeTargetInr = activePosition
    ? (activePosition.targetPrice - activePosition.entryLtp) * activePosition.qty
    : 0;
  const activeTargetPct = activeCapital > 0 ? (activeTargetInr / activeCapital) * 100 : 0;
  const st12Dir = latestPoint?.st12_1Dir ?? null;
  const st14Dir = latestPoint?.st14_2Dir ?? null;
  const rsiDiff =
    latestPoint?.rsi4 !== null && latestPoint?.rsiWma21 !== null && latestPoint
      ? latestPoint.rsi4 - latestPoint.rsiWma21
      : null;

  const realizedPnlToday = useMemo(() => {
    const today = data?.sessionDate;
    const list = today
      ? closedTrades.filter((t) => t.entryTimeIst.startsWith(today))
      : closedTrades;
    return list.reduce((sum, t) => sum + t.pnlRupees, 0);
  }, [closedTrades, data?.sessionDate]);

  const maxDailyLoss = Math.max(0, config.maxDailyLossInr ?? 2600);
  const dailyProfitLock = Math.max(0, config.dailyProfitLockInr ?? 5200);
  const dailyLossHit = maxDailyLoss > 0 && realizedPnlToday <= -maxDailyLoss;
  const dailyProfitHit = dailyProfitLock > 0 && realizedPnlToday >= dailyProfitLock;

  // Safety auto-pause if Daily Max Loss or Daily Profit Lock is reached
  useEffect(() => {
    if (!isRunning || activePosition) return;
    if (dailyLossHit) {
      setIsRunning(false);
      appendLog({
        candleTime: nowIstHm(),
        action: 'INFO',
        message: `Auto-paused: Daily Max Loss reached (${formatInr(realizedPnlToday)} ≤ −${formatInr(maxDailyLoss)}).`,
      });
    } else if (dailyProfitHit) {
      setIsRunning(false);
      appendLog({
        candleTime: nowIstHm(),
        action: 'INFO',
        message: `Auto-paused: Daily Profit Lock reached (+${formatInr(realizedPnlToday)} ≥ +${formatInr(dailyProfitLock)}).`,
      });
    }
  }, [isRunning, activePosition, dailyLossHit, dailyProfitHit, realizedPnlToday, maxDailyLoss, dailyProfitLock, appendLog]);

  const breadthFilterOn = config.useBreadthFilter !== false;
  const ceBreadthOk = !breadthFilterOn || !breadth ? true : breadth.ceSupported;
  const peBreadthOk = !breadthFilterOn || !breadth ? true : breadth.peSupported;
  const fyersReady = Boolean(fyersStatus?.configured);
  const chainReady = Boolean(data?.recommendedCe?.symbol && data?.recommendedPe?.symbol);
  const preflightItems = [
    { label: 'Fyers Session', ok: config.mode === 'paper' ? true : fyersReady, detail: fyersReady ? 'Connected' : 'Disconnected' },
    { label: 'Option Chain', ok: config.mode === 'paper' ? true : chainReady, detail: chainReady ? `${config.strikeMode} Live` : 'Preview' },
    { label: 'Live Consent', ok: config.mode === 'paper' ? true : liveConfirmed, detail: config.mode === 'paper' ? 'Paper Mode' : liveConfirmed ? 'Confirmed' : 'Tick Box' },
    { label: 'Daily Guard', ok: !dailyLossHit && !dailyProfitHit, detail: `P&L ${formatInr(realizedPnlToday)}` },
    { label: 'A/D Breadth', ok: breadth ? breadth.bias !== 'NEUTRAL' : true, detail: breadth ? `${breadth.advances}↑ / ${breadth.declines}↓` : 'Loading' },
  ];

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
              Dual-SuperTrend (12,1 &amp; 14,2) · {timeframe} Closed
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {data
              ? `Source: ${data.source === 'fyers' ? 'Fyers API v3 Live' : 'Yahoo ^NSEI Fallback'} · Vol: ${data.volumeSource === 'futures_proxy' ? `Futures Proxy (${data.futuresSymbol})` : data.volumeSource === 'index' ? 'Index' : 'Unavailable'} · ${data.candles.length} closed ${timeframe} bars · Updated ${data.fetchedAtIst}`
              : `Loading NSE:NIFTY50-INDEX completed ${timeframe} candles…`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 5m / 15m Timeframe Switcher */}
          <div className="inline-flex p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            {(['5m', '15m'] as const).map((tfOption) => (
              <button
                key={tfOption}
                type="button"
                onClick={() => setTimeframe(tfOption)}
                className={`min-h-[36px] px-3 text-xs font-mono font-bold rounded-lg transition-colors whitespace-nowrap ${
                  timeframe === tfOption
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tfOption}
              </button>
            ))}
          </div>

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
                ? `Close > VWAP${data?.volumeSource === 'unavailable' ? ' (TWAP)' : ''}`
                : `Close < VWAP${data?.volumeSource === 'unavailable' ? ' (TWAP)' : ''}`
              : 'Warming up'}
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
            {config.strikeMode} Favored ({data?.lotSize ?? 65} qty)
          </div>
          {(() => {
            const side =
              evaluation.signal === 'BUY_CE' || evaluation.armedSetup?.side === 'CE'
                ? 'CE'
                : evaluation.signal === 'BUY_PE' || evaluation.armedSetup?.side === 'PE'
                  ? 'PE'
                  : mtfAlignment === 'CE'
                    ? 'CE'
                    : mtfAlignment === 'PE'
                      ? 'PE'
                      : null;
            if (!side) {
              return (
                <>
                  <div className="text-xs font-bold font-mono text-amber-700 dark:text-amber-300 leading-5">
                    WAIT (Mixed)
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    5m {tf5Summary.alignment} · 15m {tf15Summary.alignment}
                  </div>
                </>
              );
            }
            const strike = side === 'CE' ? data?.recommendedCeStrike : data?.recommendedPeStrike;
            const leg = side === 'CE' ? data?.recommendedCe : data?.recommendedPe;
            return (
              <>
                <div className={`text-xs font-bold font-mono tabular-nums leading-5 ${
                  side === 'CE' ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'
                }`}>
                  {strike ? `${strike} ${side}` : side}
                </div>
                <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300 truncate">
                  {leg ? `LTP ₹${leg.ltp.toFixed(1)}` : 'Connect Fyers for chain'}
                </div>
              </>
            );
          })()}
        </div>
      </section>

      {/* 5m vs 15m Dual-ST Cross-Check & Quick Manual Strike Desk (No Start Algo Required) */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* 5m vs 15m Cross-Check Card */}
        <div className="xl:col-span-5 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                5m vs 15m Dual-ST Cross-Check
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Compare ST(12,1) &amp; ST(14,2) trend and buy signals across both timeframes
              </p>
            </div>
            <span className={`font-mono text-[10px] font-bold px-2.5 py-1 rounded-md whitespace-nowrap ${
              mtfAlignment === 'CE'
                ? 'bg-emerald-600 text-white'
                : mtfAlignment === 'PE'
                  ? 'bg-red-600 text-white'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
            }`}>
              {crossLoading && !crossData
                ? 'CHECKING…'
                : mtfAlignment === 'CE'
                  ? 'ALIGNED BULLISH (CE)'
                  : mtfAlignment === 'PE'
                    ? 'ALIGNED BEARISH (PE)'
                    : 'MISMATCH — WAIT'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {[tf5Summary, tf15Summary].map((row) => {
              const isActiveTf = row.tf === timeframe;
              return (
                <button
                  key={row.tf}
                  type="button"
                  onClick={() => setTimeframe(row.tf)}
                  className={`text-left p-3 rounded-xl border transition-colors space-y-1.5 ${
                    isActiveTf
                      ? 'bg-blue-50/60 dark:bg-blue-950/25 border-blue-300 dark:border-blue-800'
                      : 'bg-slate-50 dark:bg-slate-950/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                      {row.tf} Chart {isActiveTf ? '· Active' : ''}
                    </span>
                    <span className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      row.stBuyTone === 'ce'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : row.stBuyTone === 'pe'
                          ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                          : 'bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}>
                      {row.stBuyBadge}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span>Close: {row.close !== null ? row.close.toFixed(1) : '—'}</span>
                    <span className="text-[10px] text-slate-400">{row.barHm} IST</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px] font-mono">
                    <span className={row.st12 === 1 ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : row.st12 === -1 ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-400'}>
                      ST(12,1): {row.st12 === 1 ? '↑ BULL' : row.st12 === -1 ? '↓ BEAR' : '—'}
                    </span>
                    <span className={row.st14 === 1 ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : row.st14 === -1 ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-400'}>
                      ST(14,2): {row.st14 === 1 ? '↑ BULL' : row.st14 === -1 ? '↓ BEAR' : '—'}
                    </span>
                  </div>
                  <div
                    className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate"
                    title="Candle time and NIFTY spot close when both ST(12,1) and ST(14,2) first aligned together in the same direction."
                  >
                    {row.armedSide && row.armedPrice
                      ? `Armed ${row.armedSide} @ ${row.armedPrice.toFixed(1)}`
                      : row.lastFlip
                        ? `Both ST turned ${row.lastFlip.side === 'CE' ? 'BULL' : 'BEAR'} @ ${row.lastFlip.timeHm} (${row.lastFlip.price.toFixed(1)})`
                        : 'No recent Dual-ST flip'}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
            <strong>Flip time / price:</strong> the candle time &amp; spot close when <em>both</em> ST(12,1) and ST(14,2) turned green (CE) or red (PE) together — older flips show trend age, not a fresh entry.
          </p>
        </div>

        {/* Quick Manual Strike Execution Desk (Single Strike by Trend & Entry Condition) */}
        <div className="xl:col-span-7 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Quick Manual Strike Desk (No Start Algo Needed)
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Shows only the single strike matching trend &amp; entry condition · {config.strikeMode} · {config.lots}L ({Math.max(1, config.lots) * (data?.lotSize || 65)} qty)
              </p>
            </div>
            <span className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded-md ${
              config.mode === 'live'
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}>
              {config.mode === 'live' ? 'LIVE LIMIT ORDER' : 'PAPER ORDER'}
            </span>
          </div>

          {(() => {
            const desk =
              evaluation.signal === 'BUY_CE'
                ? {
                    side: 'CE' as const,
                    badge: 'ST BUY CE',
                    sourceLabel: `${timeframe} Entry Triggered`,
                    detail: `Active ${timeframe} Dual-ST + entry rule triggered a bullish CE signal.`,
                  }
                : evaluation.signal === 'BUY_PE'
                  ? {
                      side: 'PE' as const,
                      badge: 'ST BUY PE',
                      sourceLabel: `${timeframe} Entry Triggered`,
                      detail: `Active ${timeframe} Dual-ST + entry rule triggered a bearish PE signal.`,
                    }
                  : evaluation.armedSetup?.side === 'CE'
                    ? {
                        side: 'CE' as const,
                        badge: 'ST ARMED CE',
                        sourceLabel: `${timeframe} Armed Breakout`,
                        detail: `Armed bullish CE setup — watch spot breakout above ₹${evaluation.armedSetup.triggerPrice.toFixed(1)}.`,
                      }
                    : evaluation.armedSetup?.side === 'PE'
                      ? {
                          side: 'PE' as const,
                          badge: 'ST ARMED PE',
                          sourceLabel: `${timeframe} Armed Breakdown`,
                          detail: `Armed bearish PE setup — watch spot breakdown below ₹${evaluation.armedSetup.triggerPrice.toFixed(1)}.`,
                        }
                      : mtfAlignment === 'CE'
                        ? {
                            side: 'CE' as const,
                            badge: 'TREND CE ONLY',
                            sourceLabel: '5m & 15m Aligned Bullish',
                            detail: 'Both 5m and 15m Dual-ST are bullish — only the CE strike is shown to avoid confusion.',
                          }
                        : mtfAlignment === 'PE'
                          ? {
                              side: 'PE' as const,
                              badge: 'TREND PE ONLY',
                              sourceLabel: '5m & 15m Aligned Bearish',
                              detail: 'Both 5m and 15m Dual-ST are bearish — only the PE strike is shown to avoid confusion.',
                            }
                          : {
                              side: null,
                              badge: 'WAIT — NO SIGNAL',
                              sourceLabel: '5m vs 15m Mismatch',
                              detail: `5m is ${tf5Summary.alignment} while 15m is ${tf15Summary.alignment}. No CE or PE strike is selected until both timeframes align or an entry condition triggers.`,
                            };

            if (!desk.side) {
              return (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/55 dark:bg-amber-950/20 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-amber-800 dark:text-amber-200">
                      {desk.sourceLabel}
                    </span>
                    <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-amber-200/80 text-amber-900 dark:bg-amber-900/70 dark:text-amber-200">
                      {desk.badge}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    {desk.detail}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-mono">
                    <span className={tf5Summary.alignment === 'BULLISH' ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : tf5Summary.alignment === 'BEARISH' ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-600 dark:text-slate-300'}>
                      5m: {tf5Summary.alignment}
                    </span>
                    <span className={tf15Summary.alignment === 'BULLISH' ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : tf15Summary.alignment === 'BEARISH' ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-600 dark:text-slate-300'}>
                      15m: {tf15Summary.alignment}
                    </span>
                    {breadth && (
                      <span className={breadth.bias === 'BULLISH' ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : breadth.bias === 'BEARISH' ? 'text-red-700 dark:text-red-400 font-semibold' : 'text-slate-600 dark:text-slate-300'}>
                        A/D: {breadth.advances}↑ / {breadth.declines}↓ ({breadth.bias})
                      </span>
                    )}
                  </div>
                </div>
              );
            }

            const side = desk.side;
            const isCe = side === 'CE';
            const leg = isCe ? data?.recommendedCe : data?.recommendedPe;
            const strike = isCe
              ? (data?.recommendedCeStrike ?? data?.atmStrike ?? null)
              : (data?.recommendedPeStrike ?? data?.atmStrike ?? null);
            const ticker = leg?.symbol || (strike ? `NIFTY ${strike} ${side}` : `NIFTY ${side}`);
            const shortStrike = strike ? `${strike} ${side}` : side;
            const displayLtp =
              optionChartSide === side && liveOptTick && liveOptTick > 0
                ? liveOptTick
                : leg?.ltp ?? 0;
            const sideQty = Math.max(1, config.lots) * (data?.lotSize || 65);
            const sideBreadthOk = isCe ? ceBreadthOk : peBreadthOk;
            const disabledBuy =
              !data ||
              busyOrder ||
              Boolean(activePosition) ||
              (config.mode === 'live' && (!fyersStatus?.configured || !liveConfirmed || !leg?.symbol));

            return (
              <div
                className={`p-4 rounded-xl border space-y-3 ${
                  isCe
                    ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800/70'
                    : 'bg-red-50/50 dark:bg-red-950/20 border-red-300 dark:border-red-800/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`font-mono text-xs font-bold px-2 py-0.5 rounded ${
                      isCe ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
                    }`}>
                      {side}
                    </span>
                    <span className="font-mono text-base font-bold text-slate-900 dark:text-white truncate">
                      {shortStrike}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {desk.sourceLabel}
                    </span>
                  </div>
                  <span className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded whitespace-nowrap ${
                    isCe ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
                  }`}>
                    {desk.badge}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {desk.detail}
                </p>

                {/* Fyers Ticker + One-Click Copy */}
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <div
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate"
                    title={ticker}
                  >
                    {ticker}
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyStrikeText(`${side}_TICKER`, ticker)}
                    className="min-h-[34px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
                    title={`Copy ${ticker}`}
                  >
                    {copiedKey === `${side}_TICKER` ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="text-emerald-700 dark:text-emerald-400">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Ticker
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyStrikeText(`${side}_STRIKE`, shortStrike)}
                    className="min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
                    title={`Copy ${shortStrike}`}
                  >
                    {copiedKey === `${side}_STRIKE` ? 'Strike copied!' : `Copy ${shortStrike}`}
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  <span>
                    LTP: <strong className="text-slate-900 dark:text-white">{displayLtp > 0 ? `₹${displayLtp.toFixed(2)}` : '—'}</strong>
                    {' · '}Qty {sideQty} · SL −{config.slPoints} / Tgt +{config.targetPoints}
                  </span>
                  <span className={sideBreadthOk ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-red-600 dark:text-red-400 font-semibold'}>
                    {!breadthFilterOn
                      ? 'A/D Filter Off'
                      : sideBreadthOk
                        ? `A/D Supported (${breadth?.advances ?? 0}↑/${breadth?.declines ?? 0}↓)`
                        : `A/D Mismatch (${breadth?.advances ?? 0}↑/${breadth?.declines ?? 0}↓)`}
                  </span>
                </div>

                {(() => {
                  const entryOrderMode = config.entryOrderMode ?? 'AUTO_SL_LIMIT';
                  const autoHighInfo = resolveSignalCandleHigh(side, evaluation.candleTime);
                  const customStopVal = Number(manualStopInput);
                  const effectiveStopHigh =
                    manualStopInput.trim() !== '' && Number.isFinite(customStopVal) && customStopVal > 0
                      ? roundTick(customStopVal)
                      : autoHighInfo.high;
                  const useSlLimit =
                    entryOrderMode === 'AUTO_SL_LIMIT' &&
                    effectiveStopHigh > 0 &&
                    displayLtp > 0 &&
                    displayLtp < effectiveStopHigh;
                  const computedLimit = useSlLimit
                    ? roundTick(Math.max(effectiveStopHigh + 0.05, effectiveStopHigh * (1 + Math.max(0.1, manualLimitBufPct) / 100)))
                    : roundTick(displayLtp);

                  return (
                    <div className="space-y-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/80">
                      {/* Entry Order Mode: Auto SL-Limit vs Direct LIMIT */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[10px] font-mono">
                          <button
                            type="button"
                            onClick={() => updateConfig({ entryOrderMode: 'AUTO_SL_LIMIT' })}
                            className={`px-2 py-1 rounded font-bold transition-colors ${
                              entryOrderMode === 'AUTO_SL_LIMIT'
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            SL-Limit (Signal High)
                          </button>
                          <button
                            type="button"
                            onClick={() => updateConfig({ entryOrderMode: 'LIMIT' })}
                            className={`px-2 py-1 rounded font-bold transition-colors ${
                              entryOrderMode === 'LIMIT'
                                ? 'bg-slate-800 dark:bg-slate-700 text-white'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            Direct LIMIT
                          </button>
                        </div>

                        <span className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded ${
                          useSlLimit
                            ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
                            : 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                        }`}>
                          {useSlLimit
                            ? 'SL-LIMIT (Fyers Type 4)'
                            : entryOrderMode === 'AUTO_SL_LIMIT' && effectiveStopHigh > 0 && displayLtp >= effectiveStopHigh
                              ? 'HIGH CROSSED → BUY LIMIT'
                              : 'BUY LIMIT (Fyers Type 1)'}
                        </span>
                      </div>

                      {entryOrderMode === 'AUTO_SL_LIMIT' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                          <label className="space-y-0.5 sm:col-span-2">
                            <span className="text-[10px] font-medium text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                              <span>
                                Signal Closed Candle High (Trigger ₹)
                                {autoHighInfo.timeHm ? ` · ${autoHighInfo.timeHm} IST${autoHighInfo.isEstimated ? ' Est.' : ''}` : ''}
                              </span>
                              {optionChartSide !== side ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOptionChartSide(side);
                                    setManualStopInput('');
                                  }}
                                  className="text-[10px] font-mono font-bold text-blue-600 dark:text-sky-400 underline"
                                >
                                  Load {side} candle high
                                </button>
                              ) : manualStopInput !== '' ? (
                                <button
                                  type="button"
                                  onClick={() => setManualStopInput('')}
                                  className="text-[10px] font-mono text-slate-500 underline"
                                >
                                  Reset auto
                                </button>
                              ) : null}
                            </span>
                            <input
                              type="number"
                              step="0.05"
                              min="0.05"
                              value={manualStopInput !== '' ? manualStopInput : autoHighInfo.high > 0 ? String(autoHighInfo.high) : ''}
                              placeholder={displayLtp > 0 ? `e.g. ${roundTick(displayLtp + 2)}` : 'Enter signal candle high'}
                              onChange={(e) => setManualStopInput(e.target.value)}
                              className="w-full min-h-[32px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-medium text-slate-600 dark:text-slate-300">
                              Limit Buffer (%)
                            </span>
                            <input
                              type="number"
                              step="0.25"
                              min="0.1"
                              max="5"
                              value={manualLimitBufPct}
                              onChange={(e) => setManualLimitBufPct(Math.max(0.1, Math.min(5, Number(e.target.value) || 1)))}
                              className="w-full min-h-[32px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                            />
                          </label>
                        </div>
                      )}

                      {entryOrderMode === 'AUTO_SL_LIMIT' && (
                        <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300 leading-snug">
                          {effectiveStopHigh <= 0
                            ? `Load ${side} option candle high or type the signal closed candle high to arm SL-Limit.`
                            : useSlLimit
                              ? `Will push SL-Limit: waits for ${side} to cross ₹${effectiveStopHigh.toFixed(2)}, then buys LIMIT up to ₹${computedLimit.toFixed(2)}.`
                              : `Option LTP (₹${displayLtp.toFixed(2)}) already crossed signal high (₹${effectiveStopHigh.toFixed(2)}) — auto-switching to BUY LIMIT @ ₹${displayLtp.toFixed(2)}.`}
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={disabledBuy}
                        onClick={() =>
                          void executeEntry(
                            side,
                            evaluation.candleTime || `${data?.sessionDate ?? ''} ${nowIstHm()}`,
                            `Manual 1-click ${useSlLimit ? `SL-LIMIT (Trig ₹${effectiveStopHigh.toFixed(2)} → Lmt ₹${computedLimit.toFixed(2)})` : `BUY LIMIT @ ₹${displayLtp.toFixed(2)}`} ${side} (${ticker}) · ${desk.sourceLabel} · ${desk.badge}`,
                            evaluation.armedSetup?.side === side ? evaluation.armedSetup.triggerPrice : effectiveSpotLtp || undefined,
                            {
                              triggerHigh: entryOrderMode === 'AUTO_SL_LIMIT' && effectiveStopHigh > 0 ? effectiveStopHigh : undefined,
                              limitPrice: useSlLimit ? computedLimit : undefined,
                              forceOrderType: entryOrderMode === 'LIMIT' ? 'LIMIT' : undefined,
                            }
                          )
                        }
                        className={`w-full min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 text-sm font-bold rounded-xl text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                          isCe ? 'bg-emerald-700 hover:bg-emerald-600' : 'bg-red-700 hover:bg-red-600'
                        }`}
                      >
                        {isCe ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                        {activePosition
                          ? 'Position Active'
                          : busyOrder
                            ? 'Sending…'
                            : useSlLimit
                              ? `SL-LIMIT BUY ${shortStrike} · Trig ₹${effectiveStopHigh.toFixed(1)} → Lmt ₹${computedLimit.toFixed(1)}`
                              : `LIMIT BUY ${shortStrike}${displayLtp > 0 ? ` @ ₹${displayLtp.toFixed(1)}` : ''} (${config.mode === 'live' ? 'LIVE Fyers' : 'PAPER'})`}
                      </button>

                      {config.mode === 'live' && (!fyersStatus?.configured || !liveConfirmed || !leg?.symbol) && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300">
                          {!fyersStatus?.configured
                            ? 'Connect Fyers to place live orders.'
                            : !liveConfirmed
                              ? 'Tick Live confirmation above to unlock 1-click live buy.'
                              : 'Waiting for live option chain ticker.'}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })()}
        </div>
      </section>

      {/* Side-by-Side 5m & 15m NIFTY 50 Spot Charts */}
      <section aria-label="5m and 15m Dual-SuperTrend Spot Charts" className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {([
          { tf: '5m' as const, chart: chart5m, summary: tf5Summary },
          { tf: '15m' as const, chart: chart15m, summary: tf15Summary },
        ]).map(({ tf, chart, summary }) => {
          const isActiveTf = timeframe === tf;
          return (
            <div
              key={tf}
              className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border space-y-2 ${
                isActiveTf
                  ? 'border-blue-400 dark:border-blue-700'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2 text-xs font-mono">
                  <span className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                    summary.stBuyTone === 'ce'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : summary.stBuyTone === 'pe'
                        ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}>
                    {summary.stBuyBadge}
                  </span>
                  {summary.lastFlip && (
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      Flipped {summary.lastFlip.side === 'CE' ? 'BULL' : 'BEAR'} @ {summary.lastFlip.timeHm} ({summary.lastFlip.price.toFixed(1)})
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold transition-colors ${
                    isActiveTf
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {isActiveTf ? `${tf} Active for Signals` : `Use ${tf} for Signals`}
                </button>
              </div>
              <NiftyCandleChart
                title={`NIFTY 50 Spot (${tf} Candles)`}
                subtitle={`VWAP + Dual-ST + RSI(4)/WMA(21)${lastTickIst ? ` · Tick ${lastTickIst}` : ''}`}
                badgeText={chart.source === 'fyers' ? 'Fyers Live' : 'Yahoo ^NSEI'}
                badgeTone={chart.source === 'fyers' ? 'live' : 'estimated'}
                isLive={Boolean(data?.marketOpen)}
                livePrice={effectiveSpotLtp || null}
                candles={chart.candles}
                indicators={chart.indicators}
                armedSetup={
                  chart.armedSetup
                    ? {
                        side: chart.armedSetup.side,
                        triggerPrice: chart.armedSetup.triggerPrice,
                        candleTime: chart.armedSetup.candleTime,
                      }
                    : null
                }
                showOverlays
                showRsiPane
                height={265}
              />
            </div>
          );
        })}
      </section>

      {/* Live NIFTY 50 Advance / Decline Breadth + CE/PE Entry Checklist */}
      <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Live Market Breadth (NIFTY 50 Advance / Decline)
            </h2>
            {breadth && (
              <span className={`font-mono text-[11px] font-bold px-2 py-0.5 rounded-md ${
                breadth.bias === 'BULLISH'
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : breadth.bias === 'BEARISH'
                    ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}>
                {breadth.bias} · A/D {breadth.ratio.toFixed(2)}
              </span>
            )}
            <span className="text-[10px] font-mono text-slate-400">
              {breadth
                ? `${breadth.source === 'fyers' ? 'Fyers Live' : 'Yahoo Quotes'} · ${breadth.total} stocks · ${breadth.updatedAtIst}`
                : 'Loading live constituent breadth…'}
            </span>
          </div>
          <button
            type="button"
            disabled={breadthLoading}
            onClick={() => void fetchBreadth()}
            className="min-h-[30px] inline-flex items-center gap-1 px-2.5 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${breadthLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {breadth && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            {/* Advance / Decline Bar */}
            <div className="lg:col-span-6 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums font-bold">
                <span className="text-emerald-700 dark:text-emerald-400">
                  Advances: {breadth.advances} ({breadth.advancePct.toFixed(0)}%)
                </span>
                <span className="text-slate-400 text-[10px] font-normal">
                  Unch: {breadth.unchanged}
                </span>
                <span className="text-red-700 dark:text-red-400">
                  Declines: {breadth.declines} ({(100 - breadth.advancePct - (breadth.unchanged / Math.max(1, breadth.total)) * 100).toFixed(0)}%)
                </span>
              </div>
              <div className="h-3 rounded-full overflow-hidden flex bg-slate-200 dark:bg-slate-800">
                <div
                  className="bg-emerald-500 transition-all duration-300"
                  style={{ width: `${(breadth.advances / Math.max(1, breadth.total)) * 100}%` }}
                />
                <div
                  className="bg-slate-400/60 transition-all duration-300"
                  style={{ width: `${(breadth.unchanged / Math.max(1, breadth.total)) * 100}%` }}
                />
                <div
                  className="bg-red-500 transition-all duration-300"
                  style={{ width: `${(breadth.declines / Math.max(1, breadth.total)) * 100}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                <span className="truncate">
                  Top+: {breadth.topGainers.map((s) => `${s.symbol} +${s.changePct.toFixed(1)}%`).join(' · ')}
                </span>
                <span className="truncate">
                  Top−: {breadth.topLosers.map((s) => `${s.symbol} ${s.changePct.toFixed(1)}%`).join(' · ')}
                </span>
              </div>
            </div>

            {/* CE / PE Entry Checklist */}
            <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                ceBreadthOk
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
                  : 'bg-red-50/60 dark:bg-red-950/20 border-red-200 dark:border-red-900/60 opacity-85'
              }`}>
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">CE Entry Checklist</div>
                  <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
                    Needs Adv &gt; Dec ({breadth.advances} vs {breadth.declines})
                  </div>
                </div>
                <span className={`font-mono text-[10px] font-bold px-2 py-1 rounded-md whitespace-nowrap ${
                  ceBreadthOk
                    ? 'bg-emerald-600 text-white'
                    : 'bg-red-600 text-white'
                }`}>
                  {!breadthFilterOn ? 'FILTER OFF' : breadth.ceSupported ? '✓ SUPPORTED' : '✗ BLOCKED'}
                </span>
              </div>

              <div className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                peBreadthOk
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
                  : 'bg-red-50/60 dark:bg-red-950/20 border-red-200 dark:border-red-900/60 opacity-85'
              }`}>
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">PE Entry Checklist</div>
                  <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
                    Needs Dec &gt; Adv ({breadth.declines} vs {breadth.advances})
                  </div>
                </div>
                <span className={`font-mono text-[10px] font-bold px-2 py-1 rounded-md whitespace-nowrap ${
                  peBreadthOk
                    ? 'bg-emerald-600 text-white'
                    : 'bg-red-600 text-white'
                }`}>
                  {!breadthFilterOn ? 'FILTER OFF' : breadth.peSupported ? '✓ SUPPORTED' : '✗ BLOCKED'}
                </span>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Parameters + Dual-ST Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Modern Monday-Morning Auto-Algo Cockpit */}
        <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3.5">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                Strategy &amp; Risk Controls
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Set once &amp; hit Start Algo at 09:15 IST
              </p>
            </div>
            <span className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded-md ${
              isRunning
                ? config.mode === 'live'
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            }`}>
              {isRunning ? (config.mode === 'live' ? 'LIVE ON' : 'PAPER ON') : 'PAUSED'}
            </span>
          </div>

          {/* Pre-Flight Readiness Checklist */}
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {preflightItems.map((pf) => (
              <div
                key={pf.label}
                className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${
                  pf.ok
                    ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/50 text-emerald-800 dark:text-emerald-300'
                    : 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-300'
                }`}
              >
                <span className="font-medium truncate">{pf.label}</span>
                <span className="font-mono text-[10px] font-bold inline-flex items-center gap-0.5 shrink-0">
                  {pf.ok && <CheckCircle2 className="w-3 h-3" />}
                  {pf.detail}
                </span>
              </div>
            ))}
          </div>

          {/* Quick Risk Presets */}
          <div className="space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Quick Presets
            </span>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
              {([
                { label: 'Scalp 15/30', sl: 15, tgt: 30, max: 4, loss: 2600, lock: 4500 },
                { label: 'Balanced 20/40', sl: 20, tgt: 40, max: 3, loss: 2600, lock: 5200 },
                { label: 'Trend 25/60', sl: 25, tgt: 60, max: 2, loss: 3250, lock: 7800 },
              ] as const).map((p) => {
                const active = config.slPoints === p.sl && config.targetPoints === p.tgt;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() =>
                      updateConfig({
                        slPoints: p.sl,
                        targetPoints: p.tgt,
                        maxTradesPerDay: p.max,
                        maxDailyLossInr: p.loss,
                        dailyProfitLockInr: p.lock,
                      })
                    }
                    className={`min-h-[30px] px-1.5 rounded-lg border font-semibold transition-colors ${
                      active
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-500'
                        : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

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
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Max Trades ({tradesToday}/{config.maxTradesPerDay})</span>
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
              <span className="text-[10px] font-medium text-red-600 dark:text-red-400">Daily Max Loss (₹)</span>
              <input
                type="number"
                min={0}
                step={500}
                value={maxDailyLoss}
                onChange={(e) => updateConfig({ maxDailyLossInr: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">Profit Lock (₹)</span>
              <input
                type="number"
                min={0}
                step={500}
                value={dailyProfitLock}
                onChange={(e) => updateConfig({ dailyProfitLockInr: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full min-h-[36px] px-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-950 font-mono text-xs"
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

          <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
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
                checked={breadthFilterOn}
                onChange={(e) => updateConfig({ useBreadthFilter: e.target.checked })}
                className="w-4 h-4 accent-emerald-600"
              />
              <span>Advance / Decline Filter (Block CE/PE mismatch)</span>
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

          {/* Concise Monday Auto-Algo Rule Playbook */}
          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
            <div className="font-bold text-slate-800 dark:text-slate-100 text-[10px] uppercase tracking-wide">
              Auto-Execution Rules
            </div>
            <div><strong className="text-emerald-700 dark:text-emerald-400">Entry:</strong> RSI(4)/WMA(21) cross + Both ST aligned → break armed high (CE) / low (PE)</div>
            <div><strong className="text-sky-700 dark:text-sky-400">Order:</strong> Auto <strong>SL-Limit</strong> at signal closed candle high (switches to <strong>BUY LIMIT</strong> if LTP already crossed) with SL &amp; Target</div>
            <div><strong className="text-red-700 dark:text-red-400">Exit:</strong> SL {config.slPoints} pts · Tgt {config.targetPoints} pts · {config.trailingSlEnabled ? 'Trail SL · ' : ''}ST(12,1) flip · {config.squareOffHm} auto sq-off</div>
          </div>
        </section>

        {/* Live Option Candlestick Chart (ATM+1 CE / PE) */}
        <section className="xl:col-span-2 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-slate-900 dark:text-white">
                Live Option Chart ({config.strikeMode})
              </span>
              <span className="font-mono text-slate-500 dark:text-slate-400">
                {activeOptionSymbol ??
                  `NIFTY ${optionChartSide === 'CE' ? (data?.recommendedCeStrike ?? '—') : (data?.recommendedPeStrike ?? '—')} ${optionChartSide}`}
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                VWAP + Dual-ST + RSI(4)/WMA(21)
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
                {optionChartSide === 'CE' && liveOptTick
                  ? ` · ₹${liveOptTick.toFixed(1)}`
                  : data?.recommendedCe
                  ? ` · ₹${data.recommendedCe.ltp.toFixed(1)}`
                  : ''}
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
                {optionChartSide === 'PE' && liveOptTick
                  ? ` · ₹${liveOptTick.toFixed(1)}`
                  : data?.recommendedPe
                  ? ` · ₹${data.recommendedPe.ltp.toFixed(1)}`
                  : ''}
              </button>
            </div>
          </div>

          <NiftyCandleChart
            title={
              activeOptionSymbol
                ? `${activeOptionSymbol} (${timeframe} Candles)`
                : `NIFTY ${optionChartSide === 'CE' ? (data?.recommendedCeStrike ?? '') : (data?.recommendedPeStrike ?? '')} ${optionChartSide} (${timeframe} Candles)`
            }
            subtitle={lastTickIst ? `Tick ${lastTickIst}` : undefined}
            badgeText={
              optChartSource === 'fyers'
                ? 'Fyers Live Option Candles'
                : 'Est. Option Candles · Connect Fyers for Live'
            }
            badgeTone={optChartSource === 'fyers' ? 'live' : 'estimated'}
            isLive={Boolean(data?.marketOpen) && optChartSource === 'fyers'}
            livePrice={effectiveOptLtp || null}
            slTargetOverlay={optionSlTargetOverlay}
            candles={optDisplayCandles}
            indicators={optDisplayIndicators}
            showOverlays
            showRsiPane
            height={295}
          />
        </section>
      </div>

      {/* Trade Trigger Alert Feed */}
      <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-blue-600 dark:text-sky-400" />
              Trade Trigger Alert Feed
              <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                {triggeredCount} triggered · {armedCount} armed
              </span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              All session alerts (newest first) · {config.strikeMode} · {config.lots}L ({alertFeedQty} qty) · SL {config.slPoints} / Tgt {config.targetPoints} pts
            </p>
          </div>
          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-mono">
            {([
              ['ALL', `All (${sessionAlerts.length})`],
              ['TRIGGERED', `Triggered (${triggeredCount})`],
              ['ARMED', `Armed (${armedCount})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setAlertFilter(key)}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                  alertFilter === key
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {sessionAlerts.filter((a) => alertFilter === 'ALL' || a.status === alertFilter).length === 0 ? (
          <p className="text-xs text-slate-400 py-5 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
            No {alertFilter === 'ALL' ? 'armed or triggered CE/PE' : alertFilter.toLowerCase()} alerts in the latest session yet. Alerts appear here automatically as {timeframe} candles close.
          </p>
        ) : (
          <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
            {sessionAlerts
              .filter((a) => alertFilter === 'ALL' || a.status === alertFilter)
              .map((item) => {
              const isCe = item.side === 'CE';
              const isTriggered = item.status === 'TRIGGERED';
              const isArmed = item.status === 'ARMED';
              const isDisarmed = item.status === 'DISARMED';
              const canEnter =
                !activePosition &&
                !isDisarmed &&
                item.id === newestActionableAlertId;

              const borderClass = isTriggered
                ? isCe
                  ? 'border-emerald-400/70 dark:border-emerald-500/50 bg-emerald-50/40 dark:bg-emerald-950/15'
                  : 'border-red-400/70 dark:border-red-500/50 bg-red-50/40 dark:bg-red-950/15'
                : isArmed
                  ? 'border-amber-400/70 dark:border-amber-500/50 bg-amber-50/35 dark:bg-amber-950/15'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 opacity-75';

              const statusColor = isTriggered
                ? isCe
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
                : isArmed
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400';

              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border ${borderClass} space-y-2.5`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono">
                      <span className={`font-bold ${statusColor}`}>
                        {isTriggered
                          ? `TRIGGERED BUY ${item.side}`
                          : isArmed
                            ? `ARMED ${item.side} — BUY ${isCe ? '>' : '<'} ₹${item.spotTrigger.toFixed(2)}`
                            : `DISARMED ${item.side}`}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {item.optionSymbol}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyStrikeText(`ALERT_TICKER_${item.id}`, item.optionSymbol)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                        title={`Copy ${item.optionSymbol}`}
                      >
                        {copiedKey === `ALERT_TICKER_${item.id}` ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                            <span className="text-emerald-700 dark:text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy
                          </>
                        )}
                      </button>
                      {item.strike > 0 && (
                        <button
                          type="button"
                          onClick={() => void copyStrikeText(`ALERT_STRIKE_${item.id}`, `${item.strike} ${item.side}`)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
                          title={`Copy ${item.strike} ${item.side}`}
                        >
                          {copiedKey === `ALERT_STRIKE_${item.id}` ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Strike copied</span>
                          ) : (
                            `${item.strike} ${item.side}`
                          )}
                        </button>
                      )}
                      <span className="text-slate-500 dark:text-slate-400">
                        {item.candleTime} IST
                        {item.isLiveBreakout ? ' · Live Tick' : ''}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Spot {isCe ? '>' : '<'} ₹{item.spotTrigger.toFixed(2)}
                      </span>
                    </div>

                    {canEnter && (() => {
                      const mismatch =
                        breadthFilterOn &&
                        breadth &&
                        (isCe ? !breadth.ceSupported : !breadth.peSupported);
                      return mismatch ? (
                        <span className="font-mono text-[10px] font-bold px-2.5 py-1 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 whitespace-nowrap">
                          Breadth Mismatch ({breadth.advances}↑/{breadth.declines}↓) — Blocked
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyOrder}
                          onClick={() => {
                            const sigHigh = resolveSignalCandleHigh(item.side, item.candleTime).high;
                            void executeEntry(
                              item.side,
                              item.candleTime,
                              item.reason,
                              item.spotTrigger,
                              (config.entryOrderMode ?? 'AUTO_SL_LIMIT') === 'AUTO_SL_LIMIT' && sigHigh > 0
                                ? { triggerHigh: sigHigh }
                                : undefined
                            );
                          }}
                          className={`min-h-[32px] px-3 text-[11px] font-bold rounded-lg text-white whitespace-nowrap disabled:opacity-50 ${
                            isCe ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-red-600 hover:bg-red-500'
                          }`}
                        >
                          Buy {config.strikeMode} {item.side} · {(config.entryOrderMode ?? 'AUTO_SL_LIMIT') === 'AUTO_SL_LIMIT' ? 'SL-LMT/LMT' : 'LIMIT'} ({config.mode === 'live' ? 'Fyers' : 'Paper'})
                        </button>
                      );
                    })()}
                  </div>

                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                    {item.reason}
                  </p>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 text-xs font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Entry Prem {item.isEstimatedPremium ? '(Est.)' : '(Live)'}
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white">
                        ₹{item.entryPremium.toFixed(2)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        R:R {item.riskReward}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Capital Required
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white">
                        {formatInr(item.capitalRequired)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {item.lots}L × {item.lotSize} ({item.qty} qty)
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Stop Loss (₹{item.slPremium.toFixed(2)})
                      </div>
                      <div className="font-bold text-red-700 dark:text-red-400">
                        −{formatInr(item.maxLossAmount)} (−{item.slPct.toFixed(1)}%)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        −{(item.entryPremium - item.slPremium).toFixed(1)} pts
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Target Profit (₹{item.targetPremium.toFixed(2)})
                      </div>
                      <div className="font-bold text-emerald-700 dark:text-emerald-400">
                        +{formatInr(item.profitAmount)} (+{item.targetPct.toFixed(1)}%)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        +{(item.targetPremium - item.entryPremium).toFixed(1)} pts
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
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

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[10px] text-slate-400">Entry Time</div>
              <div className="font-semibold">{activePosition.entryCandleTime} IST</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Entry LTP</div>
              <div className="font-semibold">₹{activePosition.entryLtp.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Capital Req</div>
              <div className="font-semibold">{formatInr(activeCapital)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Current LTP</div>
              <div className="font-semibold">₹{activePosition.currentLtp.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Live P&amp;L</div>
              <div className={`font-bold ${livePnlInr >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                {livePnlPts >= 0 ? '+' : ''}{livePnlPts.toFixed(2)} pts ({formatInr(livePnlInr)} · {livePnlPct >= 0 ? '+' : ''}{livePnlPct.toFixed(1)}%)
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">SL / Trail SL</div>
              <div className="font-semibold text-red-700 dark:text-red-400">
                ₹{activePosition.slPrice.toFixed(2)} ({activeSlInr >= 0 ? '+' : '−'}{formatInr(Math.abs(activeSlInr))} · {activeSlPct >= 0 ? '+' : ''}{activeSlPct.toFixed(1)}%)
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Target</div>
              <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                ₹{activePosition.targetPrice.toFixed(2)} (+{formatInr(Math.max(0, activeTargetInr))} · +{Math.max(0, activeTargetPct).toFixed(1)}%)
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Fyers Order Entry Feed */}
      <section className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              Fyers Order Entry Feed ({orderFeed.length})
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Direct zero-slippage LIMIT orders pushed on Armed CE/PE triggers with broker order ID &amp; execution details
            </p>
          </div>
          {orderFeed.length > 0 && (
            <button
              type="button"
              onClick={() => setOrderFeed([])}
              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-600"
            >
              <Trash2 className="w-3 h-3" /> Clear
            </button>
          )}
        </div>
        {orderFeed.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
            No orders submitted yet. Triggered Armed CE/PE entries push a LIMIT order directly to Fyers (or Paper) and appear here with full order details.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500 uppercase">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Order ID</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Side / Type</th>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3">Limit Price</th>
                  <th className="py-2 pr-3">Capital</th>
                  <th className="py-2 pr-3">SL / Tgt</th>
                  <th className="py-2">Broker Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {orderFeed.slice(0, 20).map((ord) => {
                  const statusClass =
                    ord.status === 'REJECTED'
                      ? 'text-red-700 dark:text-red-400'
                      : ord.status === 'SUBMITTED' || ord.status === 'FILLED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-blue-700 dark:text-sky-400';
                  return (
                    <tr key={ord.id}>
                      <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                        {ord.submittedAtIst.split(' ')[1] || ord.candleTime}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap font-bold text-slate-900 dark:text-white">
                        {ord.brokerOrderId}
                      </td>
                      <td className={`py-2 pr-3 whitespace-nowrap font-bold ${statusClass}`}>
                        {ord.mode === 'live' ? 'FYERS' : 'PAPER'} · {ord.status}
                      </td>
                      <td className={`py-2 pr-3 whitespace-nowrap font-semibold ${ord.side === 'BUY' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                        {ord.side} {ord.signalType} · {ord.orderType}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{ord.optionSymbol}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{ord.qty}</td>
                      <td className="py-2 pr-3 whitespace-nowrap font-semibold">
                        {ord.orderType === 'STOP_LIMIT' && ord.stopPrice
                          ? `Trig ₹${ord.stopPrice.toFixed(2)} → ₹${ord.limitPrice.toFixed(2)}`
                          : `₹${ord.limitPrice.toFixed(2)}`}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{formatInr(ord.capitalRequired)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className="text-red-600 dark:text-red-400">₹{ord.slPrice.toFixed(1)}</span>
                        {' / '}
                        <span className="text-emerald-600 dark:text-emerald-400">₹{ord.targetPrice.toFixed(1)}</span>
                      </td>
                      <td className="py-2 text-[11px] text-slate-500 dark:text-slate-400 max-w-[260px] truncate" title={ord.message}>
                        {ord.message}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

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

      {/* Timestamped Candle Evaluation Console Log */}
      <section className="p-4 rounded-2xl bg-slate-950 text-slate-200 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wide">
            {timeframe} Candle Evaluation Console ({logs.length})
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
            <div className="py-4 text-slate-500">Waiting for first completed {timeframe} candle evaluation…</div>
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
