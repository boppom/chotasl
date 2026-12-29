import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cleanTickerName,
  computeAtmStrike,
  formatFyersOptionSymbol,
  formatOptionCopyText,
} from '../lib/atmStrike';
import { getStockSegment } from '../lib/nseUniverse';
import { getEstimatedLotSize, getNextMonthlyExpiry } from '../lib/optionPricing';
import {
  AutoTradeConfig,
  AutoTradeLogEntry,
  BrokerOrderRecord,
  FyersStatusResponse,
  LiveScanResponse,
  TradeAlert,
} from '../types/strategy';

const STORAGE_AUTO_CONFIG_KEY = 'nse_auto_trade_config_v1';
const STORAGE_AUTO_LOG_KEY = 'nse_auto_trade_log_v1';
const STORAGE_AUTO_HANDLED_KEY = 'nse_auto_trade_handled_v1';

const DEFAULT_AUTO_CONFIG: AutoTradeConfig = {
  mode: 'paper',
  lots: 1,
  exitLegMode: 'split_50_50',
  orderType: 'MARKET',
  maxTradesPerDay: 5,
};

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

function nowIstHm(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

function signalKeyOf(alert: TradeAlert): string {
  return `${alert.sessionDate}:${alert.ticker}:${alert.time}`;
}

interface UseAutoTraderOptions {
  liveScan: LiveScanResponse | null;
  fyersStatus: FyersStatusResponse | null;
  onOrderSubmitted: (order: BrokerOrderRecord) => void;
  onEnsureAutoPoll: () => void;
  onNotify?: (title: string, message: string) => void;
}

export function useAutoTrader({
  liveScan,
  fyersStatus,
  onOrderSubmitted,
  onEnsureAutoPoll,
  onNotify,
}: UseAutoTraderOptions) {
  const [config, setConfig] = useState<AutoTradeConfig>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AUTO_CONFIG_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<AutoTradeConfig>;
        return {
          mode: parsed.mode === 'live' ? 'live' : 'paper',
          lots: Math.max(1, Math.min(50, Math.round(Number(parsed.lots) || 1))),
          exitLegMode:
            parsed.exitLegMode === 'sl_only' || parsed.exitLegMode === 'full_target'
              ? parsed.exitLegMode
              : 'split_50_50',
          orderType: parsed.orderType === 'LIMIT' ? 'LIMIT' : 'MARKET',
          maxTradesPerDay: Math.max(1, Math.min(20, Math.round(Number(parsed.maxTradesPerDay) || 5))),
        };
      }
    } catch {
      // Ignore storage errors
    }
    return DEFAULT_AUTO_CONFIG;
  });

  // Always boot PAUSED with live confirmation cleared for real-money safety
  const [isPlaying, setIsPlaying] = useState(false);
  const [liveConfirmed, setLiveConfirmed] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AutoTradeLogEntry[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AUTO_LOG_KEY);
      if (saved) return (JSON.parse(saved) as AutoTradeLogEntry[]).slice(0, 40);
    } catch {
      // Ignore storage errors
    }
    return [];
  });

  const handledKeysRef = useRef<Set<string>>(new Set());
  const sessionDateRef = useRef<string>('');
  const tradesTodayCountRef = useRef<number>(0);
  const [tradesToday, setTradesToday] = useState(0);
  const inFlightRef = useRef(false);
  const lastProcessedFetchedAtRef = useRef<string>('');

  // Load handled keys for the active session date
  useEffect(() => {
    if (!liveScan?.sessionDate) return;
    if (sessionDateRef.current === liveScan.sessionDate) return;
    sessionDateRef.current = liveScan.sessionDate;
    try {
      const raw = localStorage.getItem(STORAGE_AUTO_HANDLED_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          date?: string;
          keys?: string[];
          placedCount?: number;
        };
        if (parsed.date === liveScan.sessionDate) {
          handledKeysRef.current = new Set(Array.isArray(parsed.keys) ? parsed.keys : []);
          const count = Number(parsed.placedCount) || 0;
          tradesTodayCountRef.current = count;
          setTradesToday(count);
          return;
        }
      }
    } catch {
      // Ignore storage errors
    }
    handledKeysRef.current = new Set();
    tradesTodayCountRef.current = 0;
    setTradesToday(0);
  }, [liveScan?.sessionDate]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_AUTO_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage errors
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_AUTO_LOG_KEY, JSON.stringify(logs.slice(0, 40)));
    } catch {
      // Ignore storage errors
    }
  }, [logs]);

  const persistHandled = useCallback(() => {
    if (!sessionDateRef.current) return;
    try {
      localStorage.setItem(
        STORAGE_AUTO_HANDLED_KEY,
        JSON.stringify({
          date: sessionDateRef.current,
          keys: Array.from(handledKeysRef.current).slice(-200),
          placedCount: tradesTodayCountRef.current,
        })
      );
    } catch {
      // Ignore storage errors
    }
  }, []);

  const appendLog = useCallback((entry: Omit<AutoTradeLogEntry, 'id' | 'timeIst'>) => {
    const item: AutoTradeLogEntry = {
      id: `AT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timeIst: nowIstHm(),
      ...entry,
    };
    setLogs((prev) => [item, ...prev].slice(0, 40));
  }, []);

  const updateConfig = useCallback((patch: Partial<AutoTradeConfig>) => {
    setStatusError(null);
    if (patch.mode && patch.mode !== config.mode) {
      setIsPlaying(false);
      setLiveConfirmed(false);
    }
    setConfig((prev) => ({
      ...prev,
      ...patch,
      lots: patch.lots !== undefined ? Math.max(1, Math.min(50, Math.round(patch.lots))) : prev.lots,
      maxTradesPerDay:
        patch.maxTradesPerDay !== undefined
          ? Math.max(1, Math.min(20, Math.round(patch.maxTradesPerDay)))
          : prev.maxTradesPerDay,
    }));
  }, [config.mode]);

  const clearLogs = useCallback(() => {
    setLogs([]);
    try {
      localStorage.removeItem(STORAGE_AUTO_LOG_KEY);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const pause = useCallback((reason?: string) => {
    setIsPlaying(false);
    if (reason) {
      setStatusError(reason);
      appendLog({
        ticker: 'SYSTEM',
        contractLabel: 'AUTO F&O',
        mode: config.mode,
        status: 'PAUSED',
        message: reason,
      });
    }
  }, [appendLog, config.mode]);

  const play = useCallback(() => {
    setStatusError(null);
    if (config.mode === 'live') {
      if (!fyersStatus?.configured) {
        setStatusError('Connect Fyers first before starting Live F&O Auto-Trade.');
        return;
      }
      if (!liveConfirmed) {
        setStatusError('Tick the real-money confirmation checkbox before pressing Play in Live mode.');
        return;
      }
    }

    // Seed all currently visible ENTRY_TRIGGERED signals so pressing Play never fires stale morning entries
    if (liveScan?.alerts) {
      for (const a of liveScan.alerts) {
        if (a.kind === 'ENTRY_TRIGGERED') {
          handledKeysRef.current.add(signalKeyOf(a));
        }
      }
      lastProcessedFetchedAtRef.current = liveScan.fetchedAtIst;
      persistHandled();
    }

    onEnsureAutoPoll();
    setIsPlaying(true);
    appendLog({
      ticker: 'SYSTEM',
      contractLabel: 'AUTO F&O',
      mode: config.mode,
      status: 'PLACED',
      message: `Playing (${config.mode === 'live' ? 'LIVE Fyers' : 'Paper'}) · ${config.lots} lot(s) · Watching new F&O option entries only.`,
    });
  }, [appendLog, config.lots, config.mode, fyersStatus?.configured, liveConfirmed, liveScan, onEnsureAutoPoll, persistHandled]);

  const togglePlay = useCallback(() => {
    if (isPlaying) pause('Paused manually by user.');
    else play();
  }, [isPlaying, pause, play]);

  // Execute fresh F&O ENTRY_TRIGGERED alerts whenever a new scan arrives while Playing
  useEffect(() => {
    if (!isPlaying || !liveScan) return;
    if (liveScan.fetchedAtIst === lastProcessedFetchedAtRef.current) return;
    if (inFlightRef.current) return;

    lastProcessedFetchedAtRef.current = liveScan.fetchedAtIst;

    const candidates = (liveScan.alerts ?? []).filter((a) => {
      if (a.kind !== 'ENTRY_TRIGGERED') return false;
      // Strict F&O Options ONLY — Cash/Intraday stocks are never auto-traded
      if (a.segment !== 'FNO' || getStockSegment(a.ticker) !== 'FNO') return false;
      return !handledKeysRef.current.has(signalKeyOf(a));
    });

    if (candidates.length === 0) return;

    const runBatch = async () => {
      inFlightRef.current = true;
      setExecuting(true);
      try {
        for (const alert of candidates) {
          const key = signalKeyOf(alert);
          handledKeysRef.current.add(key);
          persistHandled();

          if (tradesTodayCountRef.current >= config.maxTradesPerDay) {
            appendLog({
              ticker: alert.ticker,
              contractLabel: cleanTickerName(alert.ticker),
              mode: config.mode,
              status: 'PAUSED',
              message: `Daily cap reached (${config.maxTradesPerDay}/${config.maxTradesPerDay} trades). Auto-paused.`,
            });
            setIsPlaying(false);
            break;
          }

          if (config.mode === 'live' && !liveScan.isMarketOpen) {
            appendLog({
              ticker: alert.ticker,
              contractLabel: cleanTickerName(alert.ticker),
              mode: 'live',
              status: 'SKIPPED',
              message: 'Skipped: NSE market is closed (09:15–15:30 IST).',
            });
            continue;
          }

          const spot = alert.triggerPrice && alert.triggerPrice > 0 ? alert.triggerPrice : 0;
          if (spot <= 0) {
            appendLog({
              ticker: alert.ticker,
              contractLabel: cleanTickerName(alert.ticker),
              mode: config.mode,
              status: 'SKIPPED',
              message: 'Skipped: invalid trigger spot price.',
            });
            continue;
          }

          const optType: 'CE' | 'PE' = alert.side === 'SELL' ? 'PE' : 'CE';
          const strike = computeAtmStrike(alert.ticker, spot);
          if (strike <= 0) {
            appendLog({
              ticker: alert.ticker,
              contractLabel: cleanTickerName(alert.ticker),
              mode: config.mode,
              status: 'SKIPPED',
              message: 'Skipped: could not resolve ATM option strike.',
            });
            continue;
          }

          const rawSl =
            alert.stopLoss && alert.stopLoss > 0
              ? alert.stopLoss
              : alert.side === 'BUY'
              ? spot * 0.995
              : spot * 1.005;
          const stockSlDist = Math.abs(spot - rawSl);
          const stockTgtDist =
            alert.targetPrice && alert.targetPrice > 0
              ? Math.abs(alert.targetPrice - spot)
              : stockSlDist * 2;

          // Fetch live Fyers option LTP + exact master lot size/symbol
          let quote: {
            ok?: boolean;
            premium?: number;
            delta?: number;
            expiryDate?: string;
            fyersSymbol?: string;
            lotSize?: number;
            source?: 'fyers_live' | 'bs_estimate';
            error?: string;
          } | null = null;
          try {
            const qParams = new URLSearchParams({
              ticker: alert.ticker,
              spot: String(spot),
              strike: String(strike),
              type: optType,
            });
            const qResp = await fetch(`/api/options/quote?${qParams.toString()}`, {
              credentials: 'include',
            });
            quote = await qResp.json();
            if (!qResp.ok || !quote?.ok) {
              appendLog({
                ticker: alert.ticker,
                contractLabel: formatOptionCopyText(alert.ticker, strike, optType),
                mode: config.mode,
                status: 'SKIPPED',
                message: quote?.error || 'Skipped: option quote rejected by server.',
              });
              continue;
            }
          } catch {
            appendLog({
              ticker: alert.ticker,
              contractLabel: formatOptionCopyText(alert.ticker, strike, optType),
              mode: config.mode,
              status: 'ERROR',
              message: 'Skipped: failed to fetch option quote from server.',
            });
            continue;
          }

          if (config.mode === 'live' && quote.source !== 'fyers_live') {
            appendLog({
              ticker: alert.ticker,
              contractLabel: formatOptionCopyText(alert.ticker, strike, optType),
              mode: 'live',
              status: 'SKIPPED',
              message: 'Skipped live order: real-time Fyers option LTP unavailable (refusing BS estimate).',
            });
            continue;
          }

          const lotSize =
            quote.lotSize && quote.lotSize > 0
              ? quote.lotSize
              : getEstimatedLotSize(alert.ticker, spot);
          const qty = config.lots * lotSize;
          const entryTick = roundTick(Math.max(0.05, Number(quote.premium) || 0.05));
          const absDelta = Math.max(0.15, Math.min(0.95, Math.abs(Number(quote.delta) || 0.5)));
          const slPts = roundTick(
            Math.min(Math.max(0.05, entryTick - 0.05), Math.max(0.05, stockSlDist * absDelta))
          );
          const tgtPts = roundTick(Math.max(0.05, stockTgtDist * absDelta));
          const optSl = roundTick(Math.max(0.05, entryTick - slPts));
          const optTarget = roundTick(entryTick + tgtPts);
          const contractLabel = formatOptionCopyText(alert.ticker, strike, optType);
          const fyersSymbol =
            quote.fyersSymbol || formatFyersOptionSymbol(alert.ticker, strike, optType);
          const expiryDate = quote.expiryDate || getNextMonthlyExpiry().dateStr;

          if (entryTick <= optSl) {
            appendLog({
              ticker: alert.ticker,
              contractLabel,
              mode: config.mode,
              status: 'SKIPPED',
              message: `Skipped: premium too low (₹${entryTick.toFixed(2)}) to attach valid SL.`,
            });
            continue;
          }

          try {
            const resp = await fetch('/api/fyers/order', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ticker: alert.ticker,
                instrument: 'OPTION',
                optionType: optType,
                strike,
                expiryDate,
                contractLabel,
                fyersSymbol,
                lotSize,
                lots: config.lots,
                side: 'BUY',
                orderType: config.orderType,
                mode: config.mode,
                exitLegMode: config.exitLegMode,
                confirmLive: config.mode === 'live' && liveConfirmed,
                autoTrade: true,
                signalKey: key,
                qty,
                entryPrice: entryTick,
                stopLoss: optSl,
                targetPrice: optTarget,
              }),
            });
            const json = (await resp.json()) as {
              ok?: boolean;
              error?: string;
              order?: BrokerOrderRecord;
            };
            if (json.order) onOrderSubmitted(json.order);

            if (!resp.ok || !json.ok || !json.order) {
              const errText =
                json.error || json.order?.brokerMessage || `Order rejected (HTTP ${resp.status}).`;
              appendLog({
                ticker: alert.ticker,
                contractLabel,
                mode: config.mode,
                status: 'ERROR',
                message: errText,
              });
              // Auto-pause live trading immediately on broker failure to prevent cascading errors
              if (config.mode === 'live') {
                setIsPlaying(false);
                setStatusError(`Auto-paused after live rejection: ${errText}`);
                onNotify?.('Auto-Trade Paused', `${contractLabel}: ${errText}`);
                break;
              }
              continue;
            }

            tradesTodayCountRef.current += 1;
            setTradesToday(tradesTodayCountRef.current);
            persistHandled();
            const msg = `${config.mode === 'live' ? 'LIVE' : 'PAPER'} BUY ${config.lots}L (${qty}) @ ₹${entryTick.toFixed(2)} · SL ₹${optSl.toFixed(2)} · Tgt ₹${optTarget.toFixed(2)}`;
            appendLog({
              ticker: alert.ticker,
              contractLabel,
              mode: config.mode,
              status: 'PLACED',
              message: msg,
            });
            onNotify?.(`Auto F&O ${config.mode === 'live' ? 'Live' : 'Paper'} Order`, `${contractLabel} · ${msg}`);
          } catch {
            appendLog({
              ticker: alert.ticker,
              contractLabel,
              mode: config.mode,
              status: 'ERROR',
              message: 'Network error calling /api/fyers/order.',
            });
            if (config.mode === 'live') {
              setIsPlaying(false);
              setStatusError('Auto-paused due to network error during live order placement.');
              break;
            }
          }
        }
      } finally {
        inFlightRef.current = false;
        setExecuting(false);
      }
    };

    void runBatch();
  }, [
    isPlaying,
    liveScan,
    config,
    liveConfirmed,
    appendLog,
    onOrderSubmitted,
    onNotify,
    persistHandled,
  ]);

  return {
    config,
    updateConfig,
    isPlaying,
    executing,
    liveConfirmed,
    setLiveConfirmed,
    statusError,
    tradesToday,
    logs,
    clearLogs,
    togglePlay,
    play,
    pause,
  };
}
