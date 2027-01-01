import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  ClipboardList,
  Clock,
  Code2,
  PlayCircle,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { AlertsView } from './components/AlertsView';
import { BacktestView } from './components/BacktestView';
import { BearishFuturesTab } from './components/BearishFuturesTab';
import { CliPreviewView } from './components/CliPreviewView';
import { CodeStudioView } from './components/CodeStudioView';
import { HourlyScannerTab } from './components/HourlyScannerTab';
import { LiveScannerView } from './components/LiveScannerView';
import { NiftyScreenerTab } from './components/NiftyScreenerTab';
import { OrdersLedgerView } from './components/OrdersLedgerView';
import { ReplayDeskView } from './components/ReplayDeskView';
import { StrategyLogicView } from './components/StrategyLogicView';
import { TopBar } from './components/TopBar';
import { TradeTicketSheet } from './components/TradeTicketSheet';
import { useAutoTrader } from './hooks/useAutoTrader';
import { useFyersOAuth } from './hooks/useFyersOAuth';
import { playAlertChime, showBrowserNotification, speakAlert } from './lib/alertSound';
import { cleanTickerName, computeAtmStrike, formatStrikeLabel } from './lib/atmStrike';
import { getStockSegment, toFyersSymbol } from './lib/nseUniverse';
import {
  REPLAY_SCENARIOS,
  SESSION_TIMES,
  evaluateStockReplay,
  getScenarioBias,
} from './lib/replayEngine';
import {
  AppTab,
  BiasMode,
  BrokerOrderRecord,
  DEFAULT_CONFIG,
  FyersOrderbookItem,
  FyersOrderbookResponse,
  FyersStatusResponse,
  LiveScanResponse,
  MarketBias,
  SavedSessionSnapshot,
  StrategyConfig,
  TradeAlert,
} from './types/strategy';

const STORAGE_CONFIG_KEY = 'nse_screener_config_v1';
const STORAGE_THEME_KEY = 'nse_screener_theme_v1';
const STORAGE_SESSION_ALERTS_KEY = 'nse_session_alerts_v1';
const STORAGE_SESSION_SNAPSHOTS_KEY = 'nse_session_snapshots_v1';
const STORAGE_POLL_CADENCE_KEY = 'nse_poll_cadence_v1';

type PollCadence = '30s' | '60s' | '5m';

function getNextPollDelaySec(cadence: PollCadence, bufferSec = 4): number {
  if (cadence === '30s') return 30;
  if (cadence === '60s') return 60;
  return getSecondsToNext5mCandle(bufferSec);
}

const ALERT_SORT_PRIO: Record<TradeAlert['kind'], number> = {
  ENTRY_TRIGGERED: 0,
  LOWEST_VOL_SIGNAL: 1,
  ORDER_TRAILED: 2,
  TARGET_1_2_BOOKED: 3,
  SL_HIT: 4,
  LOCKED_MAX_SL: 5,
  EXIT_EMA10: 6,
  EXIT_TIME: 7,
};

function mergeSessionAlerts(existing: TradeAlert[], incoming: TradeAlert[]): TradeAlert[] {
  const byId = new Map<string, TradeAlert>();
  for (const a of existing) byId.set(a.id, a);
  for (const a of incoming) byId.set(a.id, a);
  return Array.from(byId.values())
    .sort((a, b) => {
      const tCmp = b.time.localeCompare(a.time);
      if (tCmp !== 0) return tCmp;
      return ALERT_SORT_PRIO[a.kind] - ALERT_SORT_PRIO[b.kind];
    })
    .slice(0, 250);
}

function getSecondsToNext5mCandle(bufferSec = 4): number {
  const now = new Date();
  const minPast = now.getMinutes() % 5;
  const secPast = now.getSeconds();
  const remaining = (5 - minPast) * 60 - secPast + bufferSec;
  return Math.max(10, Math.min(310, remaining));
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('live');
  const [config, setConfig] = useState<StrategyConfig>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_CONFIG_KEY);
      if (saved) return { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
    } catch {
      // Ignore storage restrictions
    }
    return DEFAULT_CONFIG;
  });

  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(REPLAY_SCENARIOS[0].id);
  const [candleIndex, setCandleIndex] = useState<number>(SESSION_TIMES.length - 1);

  const [liveScan, setLiveScan] = useState<LiveScanResponse | null>(null);
  const [scanLoading, setScanLoading] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [sectorOverride, setSectorOverride] = useState<string>('');
  const [biasMode, setBiasMode] = useState<BiasMode>('live');
  const [autoPoll, setAutoPoll] = useState<boolean>(true);
  const [pollCadence, setPollCadence] = useState<PollCadence>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_POLL_CADENCE_KEY);
      if (saved === '30s' || saved === '60s' || saved === '5m') return saved;
    } catch {
      // Ignore storage restrictions
    }
    return '60s';
  });
  const [countdownSec, setCountdownSec] = useState<number>(() => getNextPollDelaySec('60s', 4));
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [toastAlert, setToastAlert] = useState<TradeAlert | null>(null);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [sessionAlerts, setSessionAlerts] = useState<{
    sessionDate: string;
    alerts: TradeAlert[];
  }>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_SESSION_ALERTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { sessionDate?: string; alerts?: TradeAlert[] };
        if (parsed.sessionDate && Array.isArray(parsed.alerts)) {
          return { sessionDate: parsed.sessionDate, alerts: parsed.alerts };
        }
      }
    } catch {
      // Ignore storage restrictions
    }
    return { sessionDate: '', alerts: [] };
  });

  const [sessionSnapshots, setSessionSnapshots] = useState<{
    sessionDate: string;
    items: SavedSessionSnapshot[];
  }>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_SESSION_SNAPSHOTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          sessionDate?: string;
          items?: SavedSessionSnapshot[];
        };
        if (parsed.sessionDate && Array.isArray(parsed.items)) {
          return { sessionDate: parsed.sessionDate, items: parsed.items };
        }
      }
    } catch {
      // Ignore storage restrictions
    }
    return { sessionDate: '', items: [] };
  });

  const [orders, setOrders] = useState<BrokerOrderRecord[]>([]);
  const [fyersOrderbook, setFyersOrderbook] = useState<FyersOrderbookItem[]>([]);
  const [fyersOrderbookLoading, setFyersOrderbookLoading] = useState<boolean>(false);
  const [fyersOrderbookError, setFyersOrderbookError] = useState<string | null>(null);
  const [fyersOrderbookFetchedAt, setFyersOrderbookFetchedAt] = useState<string | null>(null);
  const [fyersStatus, setFyersStatus] = useState<FyersStatusResponse | null>(null);
  const [ticketAlert, setTicketAlert] = useState<TradeAlert | null>(null);
  const [ticketMode, setTicketMode] = useState<'paper' | 'live'>('paper');
  const [selectedDetailTicker, setSelectedDetailTicker] = useState<string | null>(null);

  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const firstScanDoneRef = useRef<boolean>(false);
  const lastLiveBiasRef = useRef<{ sessionDate: string; bias: MarketBias } | null>(null);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const pollCadenceRef = useRef<PollCadence>(pollCadence);
  const selectedDetailTickerRef = useRef<string | null>(selectedDetailTicker);
  const navDepthRef = useRef<number>(0);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    pollCadenceRef.current = pollCadence;
  }, [pollCadence]);

  useEffect(() => {
    selectedDetailTickerRef.current = selectedDetailTicker;
  }, [selectedDetailTicker]);

  // Keep browser/phone Back button stepping to the previous in-app screen instead of exiting
  useEffect(() => {
    try {
      window.history.replaceState(
        { nseNav: true, tab: activeTab, detailTicker: selectedDetailTicker },
        ''
      );
    } catch {
      // Ignore restricted history APIs
    }

    const onPopState = (event: PopStateEvent) => {
      const state = event.state as { nseNav?: boolean; tab?: AppTab; detailTicker?: string | null } | null;
      if (state?.nseNav && state.tab) {
        navDepthRef.current = Math.max(0, navDepthRef.current - 1);
        setActiveTab(state.tab);
        setSelectedDetailTicker(state.detailTicker ?? null);
        if (state.tab === 'alerts') setUnreadCount(0);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Re-baseline silently when switching bias modes so mode toggles do not trigger a false flip alert
    if (biasMode !== 'live') {
      lastLiveBiasRef.current = null;
    }
  }, [biasMode]);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(STORAGE_THEME_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage restrictions
    }
  }, [isDark]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage restrictions
    }
  }, [config]);

  const fetchFyersStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/fyers/status', { credentials: 'include' });
      if (resp.ok) {
        const j = (await resp.json()) as FyersStatusResponse;
        setFyersStatus(j);
      }
    } catch {
      // Non-blocking background check
    }
  }, []);

  const fetchOrders = useCallback(async () => {
    try {
      const ordersRes = await fetch('/api/fyers/orders', { credentials: 'include' });
      if (ordersRes.ok) {
        const j = (await ordersRes.json()) as { orders?: BrokerOrderRecord[] };
        setOrders(j.orders ?? []);
      }
    } catch {
      // Non-blocking background check
    }
  }, []);

  const fetchFyersOrderbook = useCallback(async () => {
    setFyersOrderbookLoading(true);
    setFyersOrderbookError(null);
    try {
      const resp = await fetch('/api/fyers/orderbook', { credentials: 'include' });
      const j = (await resp.json()) as FyersOrderbookResponse;
      if (!resp.ok || !j.ok) {
        setFyersOrderbookError(j.error || `Unable to sync Fyers orderbook (HTTP ${resp.status}).`);
        return;
      }
      setFyersOrderbook(j.orders ?? []);
      setFyersOrderbookFetchedAt(j.fetchedAtIst || null);
    } catch {
      setFyersOrderbookError('Could not reach /api/fyers/orderbook.');
    } finally {
      setFyersOrderbookLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'fyers' && fyersStatus?.configured) {
      void fetchFyersOrderbook();
    }
  }, [activeTab, fyersStatus?.configured, fetchFyersOrderbook]);

  const runLiveScan = useCallback(
    async (force = false) => {
      setScanLoading(true);
      setScanError(null);
      try {
        const params = new URLSearchParams({
          risk: String(config.riskPerTrade),
          buffer: String(config.triggerBufferPct),
          maxMove: String(config.maxMovePct),
          maxReentries: String(config.maxReentries),
          emaPeriod: String(config.emaPeriod),
          exitMode: config.exitMode,
          provider: config.dataProvider,
          biasMode,
        });
        if (sectorOverride) params.set('sectorOverride', sectorOverride);
        if (force) params.set('force', '1');

        const resp = await fetch(`/api/live/scan?${params.toString()}`, {
          credentials: 'include',
        });
        const rawText = await resp.text();
        let json: (LiveScanResponse & { error?: string }) | null = null;
        try {
          json = JSON.parse(rawText) as LiveScanResponse & { error?: string };
        } catch {
          const ct = resp.headers.get('content-type') || 'unknown';
          setScanError(
            `Scanner API returned HTTP ${resp.status} (${ct}) instead of JSON. Check that /api/live/scan is deployed.`
          );
          return;
        }

        if (!resp.ok || !json.ok) {
          setScanError(json.error || `Unable to fetch live NSE intraday candles (HTTP ${resp.status}).`);
          return;
        }

        setLiveScan(json);
        setCountdownSec(getNextPollDelaySec(pollCadenceRef.current, config.pollBufferSec));

        // Preserve morning/earlier active trades (CE or PE) so they stay visible after Live A/D flips
        const activeToKeep = (json.snapshots ?? []).filter(
          (snap) =>
            (snap.status !== 'WATCHING' && snap.status !== 'EXCLUDED') ||
            snap.ticker === selectedDetailTickerRef.current
        );
        if (activeToKeep.length > 0) {
          setSessionSnapshots((prev) => {
            const base = prev.sessionDate === json.sessionDate ? prev.items : [];
            const byKey = new Map<string, SavedSessionSnapshot>();
            for (const item of base) byKey.set(item.key, item);
            for (const snap of activeToKeep) {
              const key = `${json.sessionDate}:${snap.ticker}:${json.bias}`;
              byKey.set(key, {
                key,
                sessionDate: json.sessionDate,
                bias: json.bias,
                sectorName: snap.sectorName ?? json.selectedSector,
                snapshot: snap,
                lastSeenIst: json.fetchedAtIst,
              });
            }
            const merged = Array.from(byKey.values()).slice(-80);
            try {
              localStorage.setItem(
                STORAGE_SESSION_SNAPSHOTS_KEY,
                JSON.stringify({ sessionDate: json.sessionDate, items: merged })
              );
            } catch {
              // Ignore storage restrictions
            }
            return { sessionDate: json.sessionDate, items: merged };
          });
        }

        const incoming = json.alerts ?? [];
        setSessionAlerts((prev) => {
          const base = prev.sessionDate === json.sessionDate ? prev.alerts : [];
          const merged = mergeSessionAlerts(base, incoming);
          try {
            localStorage.setItem(
              STORAGE_SESSION_ALERTS_KEY,
              JSON.stringify({ sessionDate: json.sessionDate, alerts: merged })
            );
          } catch {
            // Ignore storage restrictions
          }
          return { sessionDate: json.sessionDate, alerts: merged };
        });

        const speechParts: string[] = [];
        let chimeToPlay: 'entry' | 'signal' | null = null;

        // Voice alert whenever Active Trade Side (Live A/D) changes during the session
        if (biasMode === 'live') {
          const currentLiveBias: MarketBias = json.bias;
          const prevLiveBias = lastLiveBiasRef.current;
          if (!prevLiveBias || prevLiveBias.sessionDate !== json.sessionDate) {
            lastLiveBiasRef.current = { sessionDate: json.sessionDate, bias: currentLiveBias };
          } else if (prevLiveBias.bias !== currentLiveBias) {
            lastLiveBiasRef.current = { sessionDate: json.sessionDate, bias: currentLiveBias };
            const adv = json.breadth?.advancesLive ?? json.niftyAdvances;
            const dec = json.breadth?.declinesLive ?? json.niftyDeclines;
            const sideWord = currentLiveBias === 'LONG' ? 'LONG Call' : 'SHORT Put';
            const breadthNote = adv > 0 || dec > 0 ? ` Advances ${adv}, Declines ${dec}.` : '';
            speechParts.push(`Active trade side changed to ${sideWord}.${breadthNote}`);
            chimeToPlay = 'signal';
            showBrowserNotification(
              `Active Trade Side: ${currentLiveBias} · ${currentLiveBias === 'LONG' ? 'CE' : 'PE'}`,
              `Live A/D shifted from ${prevLiveBias.bias} to ${currentLiveBias} (${adv}↑ / ${dec}↓).`
            );
          }
        }

        if (!firstScanDoneRef.current) {
          incoming.forEach((a) => seenAlertIdsRef.current.add(a.id));
          firstScanDoneRef.current = true;
          const actionableCount = incoming.filter((a) => a.isLiveActionable).length;
          setUnreadCount(actionableCount);
        } else {
          const fresh = incoming.filter((a) => !seenAlertIdsRef.current.has(a.id));
          if (fresh.length > 0) {
            fresh.forEach((a) => seenAlertIdsRef.current.add(a.id));
            const freshFnoEntries = fresh.filter(
              (a) =>
                a.kind === 'ENTRY_TRIGGERED' &&
                a.segment === 'FNO' &&
                getStockSegment(a.ticker) === 'FNO'
            );
            const top = freshFnoEntries[0] ?? fresh[0];
            setToastAlert(top);
            setUnreadCount((c) => c + fresh.length);
            if (freshFnoEntries.length > 0) {
              chimeToPlay = 'entry';
              freshFnoEntries.slice(0, 2).forEach((entry) => {
                const tickerSpoken = cleanTickerName(entry.ticker).replace(/-/g, ' ');
                const optWord = entry.side === 'SELL' ? 'Put' : 'Call';
                const triggerPrice = entry.triggerPrice ?? 0;
                const strike =
                  triggerPrice > 0 ? computeAtmStrike(entry.ticker, triggerPrice) : 0;
                speechParts.push(
                  strike > 0
                    ? `Live F and O entry. Buy ${tickerSpoken} ${formatStrikeLabel(strike)} ${optWord}.`
                    : `Live F and O entry. Buy ${tickerSpoken} ${optWord}.`
                );
              });
              if (freshFnoEntries.length > 2) {
                const extra = freshFnoEntries.length - 2;
                speechParts.push(`Plus ${extra} more F and O ${extra === 1 ? 'entry' : 'entries'}.`);
              }
              const fnoTop = freshFnoEntries[0];
              showBrowserNotification(fnoTop.title, fnoTop.message);
            }
          }
        }

        if (soundEnabledRef.current && speechParts.length > 0) {
          if (chimeToPlay) playAlertChime(chimeToPlay);
          speakAlert(speechParts.join(' '), { cancelPending: true });
        }
      } catch {
        setScanError('Could not reach scanner backend (/api/live/scan).');
      } finally {
        setScanLoading(false);
      }
    },
    [
      config.riskPerTrade,
      config.triggerBufferPct,
      config.maxMovePct,
      config.maxReentries,
      config.emaPeriod,
      config.exitMode,
      config.dataProvider,
      config.pollBufferSec,
      sectorOverride,
      biasMode,
    ]
  );

  useEffect(() => {
    void fetchFyersStatus();
    void fetchOrders();
    void runLiveScan(false);
  }, [fetchFyersStatus, fetchOrders, runLiveScan]);

  const handleFyersConnected = useCallback(() => {
    if (config.dataProvider !== 'fyers') {
      setConfig((prev) => ({ ...prev, dataProvider: 'fyers' }));
    } else {
      void runLiveScan(true);
    }
  }, [config.dataProvider, runLiveScan]);

  const handleAutoOrderSubmitted = useCallback((order: BrokerOrderRecord) => {
    setOrders((prev) => [order, ...prev]);
  }, []);

  const handleEnsureAutoPoll = useCallback(() => {
    setAutoPoll(true);
  }, []);

  const handleAutoNotify = useCallback((title: string, message: string) => {
    showBrowserNotification(title, message);
  }, []);

  const handleReleaseOrder = useCallback(
    async (order: BrokerOrderRecord, reason: string): Promise<boolean> => {
      try {
        const resp = await fetch('/api/fyers/orders/cancel', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: order.id,
            brokerOrderIds: order.brokerOrderIds,
            mode: order.mode,
            reason,
          }),
        });
        const json = (await resp.json()) as {
          ok?: boolean;
          order?: BrokerOrderRecord;
        };
        if (json.order) {
          setOrders((prev) => prev.map((o) => (o.id === json.order!.id ? json.order! : o)));
        } else if (resp.ok || json.ok) {
          setOrders((prev) =>
            prev.map((o) =>
              o.id === order.id
                ? {
                    ...o,
                    status: 'CANCELLED',
                    cancelledReason: reason,
                    brokerMessage: `RELEASED · ${reason}`,
                  }
                : o
            )
          );
        }
        return Boolean(resp.ok && json.ok);
      } catch {
        return false;
      }
    },
    []
  );

  const autoTrader = useAutoTrader({
    liveScan,
    orders,
    fyersStatus,
    onOrderSubmitted: handleAutoOrderSubmitted,
    onReleaseOrder: handleReleaseOrder,
    onEnsureAutoPoll: handleEnsureAutoPoll,
    onNotify: handleAutoNotify,
  });

  const handleFyersDisconnected = useCallback(() => {
    autoTrader.pause('Fyers disconnected — F&O auto-trade paused.');
    setConfig((prev) => ({ ...prev, dataProvider: 'yfinance' }));
  }, [autoTrader.pause]);

  const fyersOAuth = useFyersOAuth({
    onRefreshStatus: fetchFyersStatus,
    onConnected: handleFyersConnected,
    onDisconnected: handleFyersDisconnected,
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_POLL_CADENCE_KEY, pollCadence);
    } catch {
      // Ignore storage restrictions
    }
    setCountdownSec(getNextPollDelaySec(pollCadence, config.pollBufferSec));
  }, [pollCadence, config.pollBufferSec]);

  useEffect(() => {
    if (!autoPoll) return;
    const interval = window.setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          void runLiveScan(pollCadence === '5m');
          return getNextPollDelaySec(pollCadence, config.pollBufferSec);
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [autoPoll, runLiveScan, pollCadence, config.pollBufferSec]);

  const replayAlerts: TradeAlert[] = useMemo(() => {
    const scenario =
      REPLAY_SCENARIOS.find((s) => s.id === selectedScenarioId) ?? REPLAY_SCENARIOS[0];
    const bias = getScenarioBias(scenario);
    const side: 'BUY' | 'SELL' = bias === 'LONG' ? 'BUY' : 'SELL';
    const items: TradeAlert[] = [];

    for (const st of scenario.stocks) {
      const snap = evaluateStockReplay(
        st,
        bias,
        config,
        Math.min(candleIndex, SESSION_TIMES.length - 1)
      );
      snap.events.forEach((ev, idx) => {
        if (ev.type === 'info') return;
        const kind =
          ev.type === 'entry'
            ? 'ENTRY_TRIGGERED'
            : ev.type === 'signal'
            ? 'LOWEST_VOL_SIGNAL'
            : ev.type === 'trail'
            ? 'ORDER_TRAILED'
            : ev.type === 'book'
            ? 'TARGET_1_2_BOOKED'
            : ev.type === 'sl'
            ? ev.message.includes('locked')
              ? 'LOCKED_MAX_SL'
              : 'SL_HIT'
            : ev.message.includes('EMA')
            ? 'EXIT_EMA10'
            : 'EXIT_TIME';
        const entry = snap.entryPrice ?? snap.activeSignal?.triggerPrice ?? snap.currentPrice;
        const rawSl = snap.currentSL ?? snap.activeSignal?.stopLoss;
        const sl =
          rawSl && rawSl > 0
            ? rawSl
            : Number((side === 'BUY' ? entry * 0.995 : entry * 1.005).toFixed(2));
        const slDist = Math.abs(entry - sl);
        const target =
          snap.target1to2 && snap.target1to2 > 0
            ? snap.target1to2
            : snap.activeSignal?.targetPrice && snap.activeSignal.targetPrice > 0
            ? snap.activeSignal.targetPrice
            : Number(
                (side === 'BUY' ? entry + slDist * 2 : Math.max(0.05, entry - slDist * 2)).toFixed(2)
              );
        items.push({
          id: `replay:${scenario.date}:${snap.ticker}:${ev.time}:${idx}`,
          kind,
          ticker: snap.ticker,
          segment: 'FNO',
          sectorName: scenario.selectedSector,
          fyersSymbol: toFyersSymbol(snap.ticker),
          bias,
          side,
          time: ev.time,
          sessionDate: scenario.date,
          title:
            kind === 'ENTRY_TRIGGERED'
              ? `SAMPLE ENTRY: ${side} ${snap.ticker.replace(/\.NS$/i, '')}`
              : `${snap.ticker.replace(/\.NS$/i, '')} · ${kind.replace(/_/g, ' ')}`,
          message: ev.message,
          candleVolume:
            kind === 'LOWEST_VOL_SIGNAL' || kind === 'ORDER_TRAILED'
              ? snap.activeSignal?.candleVolume
              : undefined,
          prevLowestVolume:
            kind === 'LOWEST_VOL_SIGNAL' || kind === 'ORDER_TRAILED'
              ? snap.activeSignal?.prevDayLowestVolume
              : undefined,
          triggerPrice: Number(entry.toFixed(2)),
          currentSpot: snap.currentPrice > 0 ? Number(snap.currentPrice.toFixed(2)) : undefined,
          stopLoss: Number(sl.toFixed(2)),
          slPoints: slDist > 0 ? Number(slDist.toFixed(2)) : undefined,
          targetPrice: Number(target.toFixed(2)),
          quantity:
            snap.qtyInitial ||
            snap.activeSignal?.quantity ||
            (slDist > 0 ? Math.max(1, Math.floor(config.riskPerTrade / slDist)) : 1),
          isLiveActionable: kind === 'ENTRY_TRIGGERED' || kind === 'LOWEST_VOL_SIGNAL',
        });
      });
    }
    return items.sort((a, b) => b.time.localeCompare(a.time));
  }, [selectedScenarioId, config, candleIndex]);

  const effectiveAlerts = useMemo(() => {
    if (!liveScan) return replayAlerts;
    if (sessionAlerts.sessionDate === liveScan.sessionDate && sessionAlerts.alerts.length > 0) {
      return sessionAlerts.alerts;
    }
    return liveScan.alerts;
  }, [liveScan, replayAlerts, sessionAlerts]);
  const alertSourceLabel = liveScan
    ? `${liveScan.providerUsed} · ${liveScan.sessionDate}`
    : 'Replay Sample Fixture';

  const pushNavState = useCallback((nextTab: AppTab, nextDetail: string | null) => {
    try {
      window.history.pushState(
        { nseNav: true, tab: nextTab, detailTicker: nextDetail },
        ''
      );
      navDepthRef.current += 1;
    } catch {
      // Ignore restricted history APIs
    }
  }, []);

  const handleSelectTab = (tab: AppTab) => {
    const nextDetail = tab === 'live' ? null : selectedDetailTicker;
    if (tab !== activeTab || nextDetail !== selectedDetailTicker) {
      pushNavState(tab, nextDetail);
    }
    setActiveTab(tab);
    if (tab === 'alerts') setUnreadCount(0);
    if (tab === 'live') setSelectedDetailTicker(null);
  };

  const handleSelectDetailTicker = (ticker: string | null) => {
    if (ticker === null) {
      if (selectedDetailTicker !== null) {
        if (navDepthRef.current > 0) {
          window.history.back();
        } else {
          setSelectedDetailTicker(null);
        }
      }
      return;
    }
    if (ticker !== selectedDetailTicker) {
      pushNavState(activeTab, ticker);
    }
    setSelectedDetailTicker(ticker);
  };

  const handleInspectStock = (ticker: string) => {
    if (activeTab !== 'live' || selectedDetailTicker !== ticker) {
      pushNavState('live', ticker);
    }
    setSelectedDetailTicker(ticker);
    setActiveTab('live');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const savedSnapshotsForSession = useMemo(() => {
    if (!liveScan) return [];
    return sessionSnapshots.sessionDate === liveScan.sessionDate ? sessionSnapshots.items : [];
  }, [liveScan, sessionSnapshots]);

  const sessionEntriesCount = useMemo(
    () => effectiveAlerts.filter((a) => a.kind === 'ENTRY_TRIGGERED').length,
    [effectiveAlerts]
  );

  const isCodeGroup = activeTab === 'code' || activeTab === 'cli' || activeTab === 'rules';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <TopBar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onScanNow={() => void runLiveScan(true)}
        scanning={scanLoading}
        unreadAlerts={unreadCount}
        fyersStatus={fyersStatus}
        fyersConnecting={fyersOAuth.connecting}
        onConnectFyers={() => void fyersOAuth.connect()}
      />

      {/* Fyers Auth Status Strip when triggered from TopBar outside Orders tab */}
      {fyersOAuth.authMessage && activeTab !== 'fyers' && (
        <div
          role="status"
          className={`sticky top-[54px] md:top-16 z-20 px-4 py-2 border-b flex items-center justify-between gap-3 text-xs ${
            fyersOAuth.authMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/90 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/90 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
          }`}
        >
          <span>{fyersOAuth.authMessage.text}</span>
          <button
            type="button"
            onClick={fyersOAuth.clearMessage}
            aria-label="Dismiss Fyers connection message"
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* In-App Real-Time Alert Toast */}
      {toastAlert && (
        <div className="sticky top-[54px] md:top-16 z-20 px-4 py-2.5 bg-slate-900 text-white border-b border-slate-700 flex items-center justify-between gap-3 text-xs">
          <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono font-bold text-amber-300">
              {toastAlert.kind === 'ENTRY_TRIGGERED' ? 'LIVE ENTRY' : 'NEW ALERT'}
            </span>
            <span className="font-semibold truncate">{toastAlert.title}</span>
            <span className="text-slate-300 font-mono tabular-nums">
              {toastAlert.time} IST
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                handleInspectStock(toastAlert.ticker);
                setToastAlert(null);
              }}
              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded"
            >
              View
            </button>
            <button
              type="button"
              onClick={() => setToastAlert(null)}
              aria-label="Dismiss alert toast"
              className="p-1 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 md:px-6 py-5 md:py-8 pb-24 md:pb-10">
        {activeTab === 'live' && (
          <LiveScannerView
            config={config}
            scan={liveScan}
            loading={scanLoading}
            error={scanError}
            autoPoll={autoPoll}
            onToggleAutoPoll={() => setAutoPoll((v) => !v)}
            pollCadence={pollCadence}
            onCyclePollCadence={() =>
              setPollCadence((c) => (c === '30s' ? '60s' : c === '60s' ? '5m' : '30s'))
            }
            countdownSec={countdownSec}
            soundEnabled={soundEnabled}
            onToggleSound={() => setSoundEnabled((v) => !v)}
            sectorOverride={sectorOverride}
            onSectorOverrideChange={setSectorOverride}
            biasMode={biasMode}
            onBiasModeChange={(m) => {
              setBiasMode(m);
              setSelectedDetailTicker(null);
            }}
            onManualScan={() => void runLiveScan(true)}
            onOpenTradeTicket={(a, mode = 'paper') => {
              setTicketMode(mode);
              setTicketAlert(a);
            }}
            onOpenAlerts={() => handleSelectTab('alerts')}
            onOpenReplay={() => handleSelectTab('replay')}
            selectedDetailTicker={selectedDetailTicker}
            onSelectDetailTicker={handleSelectDetailTicker}
            onBackFromDetail={() => handleSelectDetailTicker(null)}
            savedSessionSnapshots={savedSnapshotsForSession}
            sessionAlertsCount={effectiveAlerts.length}
            sessionEntriesCount={sessionEntriesCount}
            isDark={isDark}
            onToggleTheme={() => setIsDark((d) => !d)}
            fyersStatus={fyersStatus}
            autoTrader={autoTrader}
            orders={orders}
            onReleaseOrder={handleReleaseOrder}
          />
        )}

        {activeTab === 'nifty' && <NiftyScreenerTab fyersStatus={fyersStatus} />}

        {activeTab === 'hourly' && <HourlyScannerTab fyersStatus={fyersStatus} />}

        {activeTab === 'bearish' && <BearishFuturesTab fyersStatus={fyersStatus} />}

        {activeTab === 'alerts' && (
          <AlertsView
            alerts={effectiveAlerts}
            soundEnabled={soundEnabled}
            onToggleSound={() => setSoundEnabled((v) => !v)}
            onOpenTradeTicket={(a, mode = 'paper') => {
              setTicketMode(mode);
              setTicketAlert(a);
            }}
            onInspectStock={handleInspectStock}
            sourceLabel={alertSourceLabel}
          />
        )}

        {activeTab === 'backtest' && <BacktestView config={config} />}

        {activeTab === 'fyers' && (
          <OrdersLedgerView
            orders={orders}
            onReleaseOrder={handleReleaseOrder}
            onRefresh={() => {
              void fetchOrders();
              void fetchFyersStatus();
              if (fyersStatus?.configured) void fetchFyersOrderbook();
            }}
            fyersOrderbook={fyersOrderbook}
            fyersOrderbookLoading={fyersOrderbookLoading}
            fyersOrderbookError={fyersOrderbookError}
            fyersOrderbookFetchedAt={fyersOrderbookFetchedAt}
            onSyncFyersOrderbook={() => void fetchFyersOrderbook()}
            fyersStatus={fyersStatus}
            fyersConnecting={fyersOAuth.connecting}
            fyersDisconnecting={fyersOAuth.disconnecting}
            fyersAuthMessage={fyersOAuth.authMessage}
            onConnectFyers={() => void fyersOAuth.connect()}
            onDisconnectFyers={() => void fyersOAuth.disconnect()}
          />
        )}

        {activeTab === 'replay' && (
          <ReplayDeskView
            config={config}
            onConfigChange={setConfig}
            selectedScenarioId={selectedScenarioId}
            onSelectScenario={setSelectedScenarioId}
            candleIndex={candleIndex}
            onCandleIndexChange={setCandleIndex}
          />
        )}

        {isCodeGroup && (
          <div className="space-y-6">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-fit">
              {(
                [
                  ['code', 'Python Files'],
                  ['cli', 'CLI Preview'],
                  ['rules', 'Strategy Rules'],
                ] as [AppTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                    activeTab === id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'code' && (
              <CodeStudioView
                config={config}
                onConfigChange={setConfig}
                isDark={isDark}
                onToggleTheme={() => setIsDark((d) => !d)}
              />
            )}
            {activeTab === 'cli' && (
              <CliPreviewView
                config={config}
                selectedScenarioId={selectedScenarioId}
                onSelectScenario={setSelectedScenarioId}
                candleIndex={candleIndex}
              />
            )}
            {activeTab === 'rules' && <StrategyLogicView config={config} />}
          </div>
        )}
      </main>

      <footer className="hidden md:block border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="max-w-[1440px] mx-auto px-6 py-4 flex items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>NSE F&amp;O 5-minute live scanner · lowest-volume alert &amp; paper trade workbench</span>
          <span>Verify live broker strikes, lot sizes, margins, and circuits before placing orders.</span>
        </div>
      </footer>

      {/* Mobile Fixed Thumb-Zone Bottom Tab Bar (< md) */}
      <nav
        aria-label="Mobile bottom navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-[60px] bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 flex items-center overflow-x-auto"
      >
        {(
          [
            { id: 'live', label: 'Live', Icon: Activity },
            { id: 'nifty', label: 'NIFTY', Icon: TrendingUp },
            { id: 'hourly', label: '1H', Icon: Clock },
            { id: 'bearish', label: 'Bear', Icon: TrendingDown },
            { id: 'alerts', label: 'Alerts', Icon: Bell },
            { id: 'backtest', label: 'Test', Icon: BarChart3 },
            { id: 'fyers', label: 'Orders', Icon: ClipboardList },
            { id: 'replay', label: 'Replay', Icon: PlayCircle },
            { id: 'code', label: 'Code', Icon: Code2 },
          ] as { id: AppTab; label: string; Icon: typeof Activity }[]
        ).map(({ id, label, Icon }) => {
          const active = id === 'code' ? isCodeGroup : activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleSelectTab(id)}
              className={`relative shrink-0 min-w-[54px] flex-1 min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active
                  ? 'text-blue-700 dark:text-sky-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-5 h-5" aria-hidden="true" />
              <span className="text-[10px] leading-tight tracking-tight">{label}</span>
              {id === 'alerts' && unreadCount > 0 && (
                <span className="absolute top-1.5 right-3 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[9px] font-mono font-bold flex items-center justify-center">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Trade Execution Bottom Sheet / Modal (Paper or Live Fyers) */}
      <TradeTicketSheet
        alert={ticketAlert}
        initialMode={ticketMode}
        fyersStatus={fyersStatus}
        onClose={() => setTicketAlert(null)}
        onOrderSubmitted={(order) => setOrders((prev) => [order, ...prev])}
      />
    </div>
  );
}
