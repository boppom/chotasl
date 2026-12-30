import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cleanTickerName,
  computeAtmStrike,
  formatOptionCopyText,
} from '../lib/atmStrike';
import { getStockSegment } from '../lib/nseUniverse';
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
  triggerOn: 'ALERT_CANDLE',
  lots: 1,
  exitLegMode: 'split_50_50',
  orderType: 'STOP_LIMIT',
  slippagePct: 0.5,
  maxTradesPerDay: 5,
};

function nowIstHm(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

function signalKeyOf(alert: { sessionDate: string; ticker: string; time: string }): string {
  return `${alert.sessionDate}:${alert.ticker}:${alert.time}`;
}

interface UseAutoTraderOptions {
  liveScan: LiveScanResponse | null;
  orders: BrokerOrderRecord[];
  fyersStatus: FyersStatusResponse | null;
  onOrderSubmitted: (order: BrokerOrderRecord) => void;
  onReleaseOrder: (order: BrokerOrderRecord, reason: string) => Promise<boolean>;
  onEnsureAutoPoll: () => void;
  onNotify?: (title: string, message: string) => void;
}

export function useAutoTrader({
  liveScan,
  orders,
  fyersStatus,
  onOrderSubmitted,
  onReleaseOrder,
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
          triggerOn: parsed.triggerOn === 'ENTRY_TRIGGERED' ? 'ENTRY_TRIGGERED' : 'ALERT_CANDLE',
          lots: Math.max(1, Math.min(50, Math.round(Number(parsed.lots) || 1))),
          exitLegMode:
            parsed.exitLegMode === 'sl_only' || parsed.exitLegMode === 'full_target'
              ? parsed.exitLegMode
              : 'split_50_50',
          orderType:
            parsed.orderType === 'MARKET' ||
            parsed.orderType === 'LIMIT' ||
            parsed.orderType === 'STOP_LIMIT'
              ? parsed.orderType
              : 'STOP_LIMIT',
          slippagePct:
            typeof parsed.slippagePct === 'number' && Number.isFinite(parsed.slippagePct)
              ? Math.max(0, Math.min(3, parsed.slippagePct))
              : 0.5,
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
  const ordersRef = useRef<BrokerOrderRecord[]>(orders);
  ordersRef.current = orders;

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
    setConfig((prev) => {
      const nextTriggerOn = patch.triggerOn ?? prev.triggerOn;
      let nextOrderType = patch.orderType ?? prev.orderType;
      // Default to SL-Limit when switching to Alert Candle mode, or Limit+Slip for Triggered mode
      if (patch.triggerOn && patch.triggerOn !== prev.triggerOn && !patch.orderType) {
        nextOrderType = patch.triggerOn === 'ALERT_CANDLE' ? 'STOP_LIMIT' : 'LIMIT';
      }
      return {
        ...prev,
        ...patch,
        triggerOn: nextTriggerOn,
        orderType: nextOrderType,
        lots: patch.lots !== undefined ? Math.max(1, Math.min(50, Math.round(patch.lots))) : prev.lots,
        slippagePct:
          patch.slippagePct !== undefined
            ? Math.max(0, Math.min(3, Number(patch.slippagePct)))
            : prev.slippagePct,
        maxTradesPerDay:
          patch.maxTradesPerDay !== undefined
            ? Math.max(1, Math.min(20, Math.round(patch.maxTradesPerDay)))
            : prev.maxTradesPerDay,
      };
    });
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

    // Seed currently visible signals matching trigger mode so pressing Play never fires stale morning signals
    if (liveScan?.alerts) {
      for (const a of liveScan.alerts) {
        const matches =
          config.triggerOn === 'ALERT_CANDLE'
            ? a.kind === 'LOWEST_VOL_SIGNAL' || a.kind === 'ORDER_TRAILED'
            : a.kind === 'ENTRY_TRIGGERED';
        if (matches) {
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
      message: `Playing (${config.mode === 'live' ? 'LIVE Fyers' : 'Paper'}) · ${config.triggerOn === 'ALERT_CANDLE' ? 'Alert Candle SL-Limit + Smart Release' : 'Triggered Entries'} · ${config.lots} lot(s).`,
    });
  }, [
    appendLog,
    config.lots,
    config.mode,
    config.triggerOn,
    fyersStatus?.configured,
    liveConfirmed,
    liveScan,
    onEnsureAutoPoll,
    persistHandled,
  ]);

  const togglePlay = useCallback(() => {
    if (isPlaying) pause('Paused manually by user.');
    else play();
  }, [isPlaying, pause, play]);

  // Execute smart auto-release + new F&O option orders whenever a fresh scan arrives while Playing
  useEffect(() => {
    if (!isPlaying || !liveScan) return;
    if (liveScan.fetchedAtIst === lastProcessedFetchedAtRef.current) return;
    if (inFlightRef.current) return;

    lastProcessedFetchedAtRef.current = liveScan.fetchedAtIst;

    const byTicker = new Map(liveScan.snapshots.map((s) => [s.ticker, s]));
    const activeAlertOrders = ordersRef.current.filter(
      (o) =>
        o.sourceKind === 'ALERT_CANDLE' &&
        o.mode === config.mode &&
        (o.status === 'PAPER_PLACED' || o.status === 'FYERS_SUBMITTED')
    );

    // 1) Identify pending alert-candle orders that failed, trailed to a newer candle, or flipped opposite Live A/D
    const toRelease: { order: BrokerOrderRecord; reason: string }[] = [];
    for (const ord of activeAlertOrders) {
      const snap = byTicker.get(ord.ticker);
      const orderBiasSide = ord.optionType === 'PE' ? 'SHORT' : 'LONG';
      if (liveScan.bias !== 'NEUTRAL' && liveScan.bias !== orderBiasSide) {
        toRelease.push({
          order: ord,
          reason: `Live A/D flipped to ${liveScan.bias} — released pending ${ord.optionType ?? ''} limit order.`,
        });
        continue;
      }
      if (!snap) continue;
      if (snap.status === 'TRIGGERED' || snap.status === '1:2 BOOKED') continue;
      if (snap.status !== 'PENDING TRIGGER' || !snap.activeSignal) {
        toRelease.push({
          order: ord,
          reason: `Alert candle failed/invalidated (${snap.status}) — limit order released to recycle capital.`,
        });
        continue;
      }
      if (ord.signalCandleTime && snap.activeSignal.candleTime !== ord.signalCandleTime) {
        toRelease.push({
          order: ord,
          reason: `Alert candle trailed to ${snap.activeSignal.candleTime} IST — released old ${ord.signalCandleTime} order.`,
        });
      }
    }

    // 2) Gather fresh F&O candidate alerts matching triggerOn mode
    const candidates: { alert: TradeAlert; currentSpot: number }[] = [];
    const seenTickers = new Set<string>();
    for (const a of liveScan.alerts ?? []) {
      const isAlertCandle = a.kind === 'LOWEST_VOL_SIGNAL' || a.kind === 'ORDER_TRAILED';
      const matchesMode =
        config.triggerOn === 'ALERT_CANDLE' ? isAlertCandle : a.kind === 'ENTRY_TRIGGERED';
      if (!matchesMode) continue;
      if (a.segment !== 'FNO' || getStockSegment(a.ticker) !== 'FNO') continue;
      const key = signalKeyOf(a);
      if (handledKeysRef.current.has(key)) continue;
      const snap = byTicker.get(a.ticker);
      // Skip stale alert candles that are no longer PENDING TRIGGER when staging ahead of breakout
      if (
        config.triggerOn === 'ALERT_CANDLE' &&
        (!snap || snap.status !== 'PENDING TRIGGER' || !snap.activeSignal || snap.activeSignal.candleTime !== a.time)
      ) {
        continue;
      }
      if (seenTickers.has(a.ticker)) continue;
      seenTickers.add(a.ticker);
      candidates.push({
        alert: a,
        currentSpot: snap?.currentPrice && snap.currentPrice > 0 ? snap.currentPrice : a.triggerPrice ?? 0,
      });
    }

    if (toRelease.length === 0 && candidates.length === 0) return;

    const runBatch = async () => {
      inFlightRef.current = true;
      setExecuting(true);
      try {
        // Step A: Smart auto-release failed/trailed pending orders first so capital/slots are freed immediately
        for (const { order, reason } of toRelease) {
          const ok = await onReleaseOrder(order, reason);
          if (ok) {
            if (order.signalKey) {
              handledKeysRef.current.delete(order.signalKey);
            }
            tradesTodayCountRef.current = Math.max(0, tradesTodayCountRef.current - 1);
            setTradesToday(tradesTodayCountRef.current);
            persistHandled();
            appendLog({
              ticker: order.ticker,
              contractLabel: order.contractLabel || order.fyersSymbol,
              mode: config.mode,
              status: 'RELEASED',
              message: reason,
            });
            onNotify?.(
              `Pending Order Released`,
              `${order.contractLabel || order.fyersSymbol}: ${reason}`
            );
          } else {
            appendLog({
              ticker: order.ticker,
              contractLabel: order.contractLabel || order.fyersSymbol,
              mode: config.mode,
              status: 'ERROR',
              message: `Could not auto-cancel pending order (${order.brokerOrderId || order.id}). Check Fyers terminal.`,
            });
          }
        }

        // Step B: Place new F&O option orders
        for (const { alert, currentSpot } of candidates) {
          const key = signalKeyOf(alert);
          handledKeysRef.current.add(key);
          persistHandled();

          if (tradesTodayCountRef.current >= config.maxTradesPerDay) {
            appendLog({
              ticker: alert.ticker,
              contractLabel: cleanTickerName(alert.ticker),
              mode: config.mode,
              status: 'PAUSED',
              message: `Daily cap reached (${config.maxTradesPerDay}/${config.maxTradesPerDay} active slots). Auto-paused.`,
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

          const triggerSpot = alert.triggerPrice && alert.triggerPrice > 0 ? alert.triggerPrice : 0;
          if (triggerSpot <= 0) {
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
          const strike = computeAtmStrike(alert.ticker, triggerSpot);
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
              ? triggerSpot * 0.995
              : triggerSpot * 1.005;
          const stockSlDist = Math.abs(triggerSpot - rawSl);
          const stockTgtDist =
            alert.targetPrice && alert.targetPrice > 0
              ? Math.abs(alert.targetPrice - triggerSpot)
              : stockSlDist * 2;

          const contractLabel = formatOptionCopyText(alert.ticker, strike, optType);
          const sourceKind =
            config.triggerOn === 'ALERT_CANDLE' ? 'ALERT_CANDLE' : 'LIVE_ENTRY';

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
                contractLabel,
                lots: config.lots,
                side: 'BUY',
                orderType: config.orderType,
                slippagePct: config.orderType === 'LIMIT' ? config.slippagePct : 0,
                mode: config.mode,
                exitLegMode: config.exitLegMode,
                confirmLive: config.mode === 'live' && liveConfirmed,
                autoTrade: true,
                useLiveQuote: true,
                spot: triggerSpot,
                currentSpot,
                stockSlDist,
                stockTgtDist,
                signalKey: key,
                sourceKind,
                signalCandleTime: alert.time,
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
                status: resp.status === 503 ? 'SKIPPED' : 'ERROR',
                message: errText,
              });
              if (config.mode === 'live' && resp.status !== 503) {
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
            const o = json.order;
            const orderTag =
              config.orderType === 'STOP_LIMIT'
                ? ' SL-L'
                : config.orderType === 'LIMIT'
                ? ` LIMIT (+${config.slippagePct}%)`
                : ' MKT';
            const msg = `${config.mode === 'live' ? 'LIVE' : 'PAPER'} ${sourceKind === 'ALERT_CANDLE' ? 'STAGED ' : ''}BUY ${o.lots ?? config.lots}L (${o.qty})${orderTag} @ ₹${o.entryPrice.toFixed(2)} · SL ₹${o.stopLoss.toFixed(2)} · Tgt ₹${o.targetPrice.toFixed(2)}`;
            appendLog({
              ticker: alert.ticker,
              contractLabel: o.contractLabel || contractLabel,
              mode: config.mode,
              status: 'PLACED',
              message: msg,
            });
            onNotify?.(
              `Auto F&O ${sourceKind === 'ALERT_CANDLE' ? 'Limit Staged' : 'Order Placed'}`,
              `${o.contractLabel || contractLabel} · ${msg}`
            );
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
    onReleaseOrder,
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
