import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Download,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  NSE_HOURLY_SLOTS,
  getHourlyRulesMeta,
  type HourlyBacktestResponse,
  type HourlyIntradayResponse,
  type HourlyJournalItem,
  type HourlyScanMode,
  type HourlyScanResponse,
  type HourlyStrikeKey,
  type HourlyUniverseId,
} from '../lib/hourlyScannerEngine';
import type { FyersStatusResponse } from '../types/strategy';

interface HourlyScannerTabProps {
  fyersStatus: FyersStatusResponse | null;
}

type SubTab = 'scan' | 'entry' | 'backtest' | 'journal';

const JOURNAL_STORAGE_KEY = 'nse_1h_option_journal_v1';

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const escapeCell = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function getCurrentIstSlot(): { currentSlot: string; availableSlots: string[]; isLive: boolean } {
  const nowUtc = Date.now();
  const ist = new Date(nowUtc + 19_800_000);
  const day = ist.getUTCDay();
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const isLive = day >= 1 && day <= 5 && mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
  if (isLive) {
    const idx = Math.min(6, Math.max(0, Math.floor((mins - (9 * 60 + 15)) / 60)));
    return {
      currentSlot: NSE_HOURLY_SLOTS[idx],
      availableSlots: [...NSE_HOURLY_SLOTS.slice(0, idx + 1)].reverse(),
      isLive: true,
    };
  }
  return {
    currentSlot: '15:15',
    availableSlots: [...NSE_HOURLY_SLOTS].reverse(),
    isLive: false,
  };
}

function formatInr(val: number): string {
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function HourlyScannerTab({ fyersStatus }: HourlyScannerTabProps) {
  const slotMeta = useMemo(() => getCurrentIstSlot(), []);
  const [subTab, setSubTab] = useState<SubTab>('scan');

  // Scanner controls
  const [scanMode, setScanMode] = useState<HourlyScanMode>('bullish');
  const [selectedSlotUi, setSelectedSlotUi] = useState<string>(slotMeta.currentSlot);
  const [universe, setUniverse] = useState<HourlyUniverseId>('nifty50_fno');
  const [customRaw, setCustomRaw] = useState<string>(
    'AMBUJACEM, APOLLOHOSP, AXISBANK, BANKNIFTY, HDFCBANK, ICICIBANK, MARUTI, NIFTY'
  );
  const [showRules, setShowRules] = useState(false);

  // Scan state
  const [scanData, setScanData] = useState<HourlyScanResponse | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Entry & Exit state
  const [entrySymbol, setEntrySymbol] = useState<string>('COALINDIA');
  const [strikeKey, setStrikeKey] = useState<HourlyStrikeKey>('ce_next');
  const [intradayData, setIntradayData] = useState<HourlyIntradayResponse | null>(null);
  const [intradayLoading, setIntradayLoading] = useState(false);
  const [intradayError, setIntradayError] = useState<string | null>(null);
  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [orderLots, setOrderLots] = useState<number>(1);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderStatus, setOrderStatus] = useState<{ ok: boolean; text: string } | null>(null);

  // Backtest state
  const [reqAngle, setReqAngle] = useState(true);
  const [reqTouch, setReqTouch] = useState(true);
  const [btData, setBtData] = useState<HourlyBacktestResponse | null>(null);
  const [btLoading, setBtLoading] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);

  // Option Journal state (persisted in localStorage)
  const [journal, setJournal] = useState<HourlyJournalItem[]>(() => {
    try {
      const raw = localStorage.getItem(JOURNAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as HourlyJournalItem[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage restrictions
    }
    return [];
  });
  const [jStock, setJStock] = useState('AMBUJACEM');
  const [jOption, setJOption] = useState('400 CE');
  const [jEntry, setJEntry] = useState(14);
  const [jSl, setJSl] = useState(9.5);
  const [jExit, setJExit] = useState(22);
  const [jQty, setJQty] = useState(900);
  const [jNotes, setJNotes] = useState('10:15 1H VWAP + Fib PP entry');

  useEffect(() => {
    try {
      localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(journal));
    } catch {
      // Ignore storage restrictions
    }
  }, [journal]);

  const customList = useMemo(
    () =>
      universe === 'custom'
        ? customRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    [universe, customRaw]
  );

  const runScan = useCallback(
    async (forceRefresh = false) => {
      setScanLoading(true);
      setScanError(null);
      try {
        const candleSlot = selectedSlotUi === slotMeta.currentSlot ? 'latest' : selectedSlotUi;
        const resp = await fetch('/api/hourly-scanner/scan', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: scanMode,
            candleSlot,
            universe,
            customSymbols: customList,
            forceRefresh,
          }),
        });
        const json = (await resp.json()) as HourlyScanResponse;
        if (!resp.ok || !json.ok) {
          setScanError(json.error || `Scan failed (HTTP ${resp.status}).`);
          return;
        }
        setScanData(json);
        if (json.results.length > 0) {
          setEntrySymbol((prev) => (prev === 'COALINDIA' ? json.results[0].displaySymbol : prev));
        }
      } catch {
        setScanError('Could not reach /api/hourly-scanner/scan.');
      } finally {
        setScanLoading(false);
      }
    },
    [scanMode, selectedSlotUi, slotMeta.currentSlot, universe, customList]
  );

  const checkIntraday = useCallback(
    async (symbolOverride?: string, modeOverride?: HourlyScanMode, force = false) => {
      const sym = (symbolOverride ?? entrySymbol).trim().toUpperCase();
      const mode = modeOverride ?? scanMode;
      if (!sym) return;
      setIntradayLoading(true);
      setIntradayError(null);
      setOrderStatus(null);
      try {
        const params = new URLSearchParams({
          symbol: sym,
          mode,
          signalSlot: selectedSlotUi === slotMeta.currentSlot ? '09:15' : selectedSlotUi,
        });
        if (force) params.set('force', '1');
        const resp = await fetch(`/api/hourly-scanner/intraday?${params.toString()}`, {
          credentials: 'include',
        });
        const json = (await resp.json()) as HourlyIntradayResponse;
        if (!resp.ok || !json.ok) {
          setIntradayError(json.error || `Could not load option setup for ${sym}.`);
          return;
        }
        setIntradayData(json);
      } catch {
        setIntradayError('Could not reach /api/hourly-scanner/intraday.');
      } finally {
        setIntradayLoading(false);
      }
    },
    [entrySymbol, scanMode, selectedSlotUi, slotMeta.currentSlot]
  );

  const runBacktest = useCallback(async () => {
    setBtLoading(true);
    setBtError(null);
    try {
      const resp = await fetch('/api/hourly-scanner/backtest', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: scanMode,
          universe,
          customSymbols: customList,
          requireVwapAngle: reqAngle,
          requireVwapTouch: reqTouch,
        }),
      });
      const json = (await resp.json()) as HourlyBacktestResponse;
      if (!resp.ok || !json.ok) {
        setBtError(json.error || `Backtest failed (HTTP ${resp.status}).`);
        return;
      }
      setBtData(json);
    } catch {
      setBtError('Could not reach /api/hourly-scanner/backtest.');
    } finally {
      setBtLoading(false);
    }
  }, [scanMode, universe, customList, reqAngle, reqTouch]);

  useEffect(() => {
    void runScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeOptionChart = intradayData?.optionCharts[strikeKey] ?? null;

  const handlePlaceFyersOrder = async () => {
    if (!activeOptionChart) return;
    if (!fyersStatus?.configured) {
      setOrderStatus({ ok: false, text: 'Connect Fyers in the top bar before placing live orders.' });
      return;
    }
    if (!activeOptionChart.fyersSymbol) {
      setOrderStatus({ ok: false, text: `Exact Fyers contract symbol not found for ${activeOptionChart.contract}.` });
      return;
    }
    setOrderBusy(true);
    setOrderStatus(null);
    try {
      const qty = Math.max(1, orderLots) * activeOptionChart.lotSize;
      const limitPrice = activeOptionChart.currentPremium > 0 ? activeOptionChart.currentPremium : activeOptionChart.vwapEntry;
      const slPts = Math.max(0, limitPrice - activeOptionChart.firstCandleLow);
      const tpPts = Math.max(0, activeOptionChart.target1Premium - limitPrice);
      const resp = await fetch('/api/hourly-scanner/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fyersSymbol: activeOptionChart.fyersSymbol,
          qty,
          orderType,
          limitPrice,
          stopLossPts: slPts,
          takeProfitPts: tpPts,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        brokerOrderId?: string;
        brokerMessage?: string;
        error?: string;
        submittedAtIst?: string;
      };
      if (!resp.ok || !json.ok) {
        setOrderStatus({ ok: false, text: json.brokerMessage || json.error || 'Order rejected by Fyers.' });
        return;
      }
      setOrderStatus({
        ok: true,
        text: `Fyers ${orderType} BUY punched (${activeOptionChart.fyersSymbol}, Qty ${qty})${json.brokerOrderId ? ` · ID ${json.brokerOrderId}` : ''} · ${json.submittedAtIst ?? ''}`,
      });
    } catch {
      setOrderStatus({ ok: false, text: 'Could not reach /api/hourly-scanner/order.' });
    } finally {
      setOrderBusy(false);
    }
  };

  const handleInspectFromTable = (symbol: string) => {
    setEntrySymbol(symbol);
    setStrikeKey(scanMode === 'bullish' ? 'ce_next' : 'pe_next');
    setSubTab('entry');
    void checkIntraday(symbol, scanMode, false);
  };

  const handleQuickFillJournal = () => {
    if (!intradayData || !activeOptionChart) return;
    setJStock(intradayData.displaySymbol);
    setJOption(activeOptionChart.contract);
    setJEntry(activeOptionChart.vwapEntry);
    setJSl(activeOptionChart.firstCandleLow);
    setJExit(activeOptionChart.target1Premium);
    setJQty(activeOptionChart.lotSize);
    setJNotes(`1H VWAP + ${activeOptionChart.supportPivot.label} entry`);
    setSubTab('journal');
  };

  const handleAddJournal = (e: React.FormEvent) => {
    e.preventDefault();
    const pnl = Number(((jExit - jEntry) * jQty).toFixed(2));
    const item: HourlyJournalItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: new Date().toISOString().slice(0, 10),
      stock: jStock.trim().toUpperCase(),
      option: jOption.trim().toUpperCase(),
      entry: Number(jEntry),
      firstCandleLowSl: Number(jSl),
      exit: Number(jExit),
      qty: Math.max(1, Math.round(Number(jQty))),
      pnlInr: pnl,
      notes: jNotes.trim(),
    };
    setJournal((prev) => [item, ...prev]);
  };

  const journalTotals = useMemo(() => {
    const net = journal.reduce((a, r) => a + r.pnlInr, 0);
    const wins = journal.filter((r) => r.pnlInr > 0).length;
    return { net, wins, total: journal.length };
  }, [journal]);

  const rulesMeta = useMemo(() => getHourlyRulesMeta(scanMode), [scanMode]);

  return (
    <div className="space-y-6">
      {/* Header & Controls Card */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              NSE Futures 1-Hour Scanner
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              14-rule Daily + 1H momentum screener with Top 3 Gainer/Loser sector confirmation, Option VWAP + Fib Pivot targets, 60D backtest, and direct Fyers order routing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowRules((v) => !v)}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              {showRules ? 'Hide 14 Rules' : 'View 14 Rules'}
            </button>
            <button
              type="button"
              disabled={scanLoading}
              onClick={() => void runScan(true)}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-4 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {scanLoading ? 'Scanning 1H…' : 'Run 1-Hour Scanner'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Direction */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Scan Direction
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setScanMode('bullish');
                  setStrikeKey('ce_next');
                }}
                className={`min-h-[34px] text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-1 ${
                  scanMode === 'bullish'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />
                Bullish (60+)
              </button>
              <button
                type="button"
                onClick={() => {
                  setScanMode('bearish');
                  setStrikeKey('pe_next');
                }}
                className={`min-h-[34px] text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-1 ${
                  scanMode === 'bearish'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
                Bearish (40−)
              </button>
            </div>
          </div>

          {/* 1H Slot */}
          <div className="space-y-1.5">
            <label
              htmlFor="hourly-slot-select"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              1-Hour Candle Time
            </label>
            <select
              id="hourly-slot-select"
              value={selectedSlotUi}
              onChange={(e) => setSelectedSlotUi(e.target.value)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
            >
              {slotMeta.availableSlots.map((slot) => (
                <option key={slot} value={slot}>
                  {slot === slotMeta.currentSlot
                    ? `${slot} 1H (${slotMeta.isLive ? 'Current Time' : 'Latest Session'})`
                    : `${slot} 1H Candle`}
                </option>
              ))}
            </select>
          </div>

          {/* Universe */}
          <div className="space-y-1.5">
            <label
              htmlFor="hourly-universe-select"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              Futures Basket
            </label>
            <select
              id="hourly-universe-select"
              value={universe}
              onChange={(e) => setUniverse(e.target.value as HourlyUniverseId)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="nifty50_fno">Nifty 50 &amp; Index Futures</option>
              <option value="bank_fin_fno">Banking &amp; Financials F&amp;O</option>
              <option value="all_nse_fno">Full NSE Futures + Indices</option>
              <option value="custom">Custom Watchlist</option>
            </select>
          </div>

          {/* Fyers execution link */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Broker Connection
            </div>
            <div
              className={`min-h-[42px] px-3 rounded-xl border flex items-center gap-2 text-xs font-medium ${
                fyersStatus?.configured
                  ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${fyersStatus?.configured ? 'bg-emerald-500' : 'bg-slate-400'}`}
                aria-hidden="true"
              />
              {fyersStatus?.configured
                ? `Shared Fyers API Live${fyersStatus.fyersId ? ` (${fyersStatus.fyersId})` : ''}`
                : 'Shared Fyers API Disconnected'}
            </div>
          </div>
        </div>

        {universe === 'custom' && (
          <div className="space-y-1.5">
            <label
              htmlFor="hourly-custom-symbols"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              NSE Symbols (comma separated)
            </label>
            <textarea
              id="hourly-custom-symbols"
              rows={2}
              value={customRaw}
              onChange={(e) => setCustomRaw(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>
        )}

        {showRules && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-700 dark:text-slate-300">
              Active 14 Multi-Timeframe Rules ({scanMode.toUpperCase()})
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-slate-200 dark:bg-slate-800">
              {rulesMeta.map((rule) => (
                <div
                  key={rule.id}
                  className="bg-white dark:bg-slate-900 px-3 py-2 text-xs flex items-center justify-between gap-3"
                >
                  <span className="font-mono text-slate-800 dark:text-slate-200">{rule.expression}</span>
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 shrink-0">
                    {rule.timeframe}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Sub-tab switcher */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 w-fit">
          {(
            [
              { id: 'scan', label: 'Matched Stocks & Sectors', Icon: TrendingUp },
              { id: 'entry', label: 'Entry & Exit (VWAP + Fib)', Icon: ArrowUpRight },
              { id: 'backtest', label: 'Backtest (60D 1H)', Icon: BarChart3 },
              { id: 'journal', label: 'Option Trading Journal', Icon: BookOpen },
            ] as { id: SubTab; label: string; Icon: typeof TrendingUp }[]
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`min-h-[36px] px-3 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                subTab === id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* SUB-TAB 1: MATCHED STOCKS & SECTORS */}
      {subTab === 'scan' && (
        <div className="space-y-5">
          {scanError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
              {scanError}
            </div>
          )}

          {scanData?.marketStatus === 'CLOSED' && (
            <div className="rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/40 px-4 py-2.5 text-xs text-sky-900 dark:text-sky-200">
              NSE Market Closed — Showing Last Trading Day: <strong>{scanData.lastTradingDate}</strong> ({scanData.lastTradingBarTime})
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Mode</div>
              <div className={`mt-1 text-lg font-bold ${scanMode === 'bullish' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {(scanData?.mode ?? scanMode).toUpperCase()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Matched Stocks</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                {scanData?.matchedCount ?? 0}
                <span className="ml-1.5 text-xs font-normal text-slate-500">/ {scanData?.scannedCount ?? 0}</span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">1H Candle</div>
              <div className="mt-1 text-sm font-mono font-bold text-slate-900 dark:text-white">
                {scanData?.lastCandleTime ?? '—'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Basket</div>
              <div className="mt-1 text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                {scanData?.universeLabel ?? universe}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)] gap-5">
            {/* Matched stocks table */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Matched Stocks (14 / 14 Rules)
                </h2>
                {scanData && scanData.results.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadCsv(
                        `nse_${scanData.mode}_matched.csv`,
                        ['Symbol', 'Sector Conf', 'Close', 'Entry Support', 'Entry Spot (VWAP)', 'Next CE', 'Next PE', '1st Target', '1H RSI'],
                        scanData.results.map((r) => [
                          r.displaySymbol,
                          r.sectorConfirmation.confirmed ? 'CONFIRMED' : '-',
                          r.lastPrice,
                          r.entryPlan.supportRoleLabel,
                          r.entryPlan.entrySpotValue,
                          `${r.entryPlan.nextAtmCeStrike} CE`,
                          `${r.entryPlan.nextAtmPeStrike} PE`,
                          `${r.entryPlan.firstTarget.label} ${r.entryPlan.firstTarget.price}`,
                          r.hourly.rsi,
                        ])
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Export CSV
                  </button>
                )}
              </div>

              {scanLoading && !scanData ? (
                <div className="p-8 text-center text-xs text-slate-500">Scanning Daily &amp; 1-Hour candles and Sector Indices…</div>
              ) : !scanData || scanData.results.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  No stocks matched all 14 screener rules on this 1-hour candle. Try switching the 1H candle time slot or Futures basket.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5 text-left font-semibold">Symbol</th>
                        <th className="px-3 py-2.5 text-left font-semibold">Sector Conf</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Close</th>
                        <th className="px-3 py-2.5 text-left font-semibold">Entry Support</th>
                        <th className="px-3 py-2.5 text-right font-semibold">VWAP</th>
                        <th className="px-3 py-2.5 text-left font-semibold">Next CE / PE</th>
                        <th className="px-3 py-2.5 text-left font-semibold">1st Target</th>
                        <th className="px-3 py-2.5 text-right font-semibold">1H RSI</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {scanData.results.map((r) => (
                        <tr key={r.symbol} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                            {r.displaySymbol}
                            <div className={`text-[10px] font-normal ${r.changePct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {r.changePct >= 0 ? '+' : ''}
                              {r.changePct.toFixed(2)}%
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {r.sectorConfirmation.confirmed ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                CONFIRMED
                              </span>
                            ) : (
                              <span className="text-slate-400">{r.sectorConfirmation.indexName}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {formatInr(r.lastPrice)}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {r.entryPlan.supportRoleLabel}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {formatInr(r.entryPlan.entrySpotValue)}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {r.entryPlan.nextAtmCeStrike} CE / {r.entryPlan.nextAtmPeStrike} PE
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {r.entryPlan.firstTarget.label} ₹{r.entryPlan.firstTarget.price}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {r.hourly.rsi.toFixed(1)}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleInspectFromTable(r.displaySymbol)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-blue-50 dark:bg-sky-950/60 text-blue-700 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-sky-950"
                            >
                              Option Plan
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Sector Rankings */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                  Top 3 Gainer Sectors
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(scanData?.sectorSummary.topGainers ?? []).map((g) => (
                    <div key={g.name} className="px-4 py-2.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        <span className="font-mono text-slate-400 mr-2">#{g.rank}</span>
                        {g.name}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {g.changePct >= 0 ? '+' : ''}
                        {g.changePct.toFixed(2)}%
                      </span>
                    </div>
                  ))}
                  {!scanData?.sectorSummary.topGainers.length && (
                    <div className="px-4 py-4 text-xs text-slate-400">Waiting for sector data…</div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-rose-700 dark:text-rose-400">
                  Top 3 Loser Sectors
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(scanData?.sectorSummary.topLosers ?? []).map((l) => (
                    <div key={l.name} className="px-4 py-2.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        <span className="font-mono text-slate-400 mr-2">#{l.rank}</span>
                        {l.name}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                        {l.changePct >= 0 ? '+' : ''}
                        {l.changePct.toFixed(2)}%
                      </span>
                    </div>
                  ))}
                  {!scanData?.sectorSummary.topLosers.length && (
                    <div className="px-4 py-4 text-xs text-slate-400">Waiting for sector data…</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: ENTRY & EXIT (1H VWAP + FIB PIVOTS) */}
      {subTab === 'entry' && (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-end gap-3">
              <div className="flex-1 space-y-1.5">
                <label
                  htmlFor="hourly-entry-symbol"
                  className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
                >
                  Stock Symbol
                </label>
                <input
                  id="hourly-entry-symbol"
                  type="text"
                  value={entrySymbol}
                  onChange={(e) => setEntrySymbol(e.target.value.toUpperCase())}
                  placeholder="e.g. COALINDIA, HDFCBANK, NIFTY"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
              <button
                type="button"
                disabled={intradayLoading}
                onClick={() => void checkIntraday(entrySymbol, scanMode, true)}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${intradayLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                {intradayLoading ? 'Loading Option Setup…' : 'Check Option Chart Entry & Exit'}
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['ce_next', 'ATM + 1 Strike (CE)'],
                  ['pe_next', 'ATM - 1 Strike (PE)'],
                  ['ce_atm', 'ATM Strike (CE)'],
                  ['pe_atm', 'ATM Strike (PE)'],
                ] as Array<[HourlyStrikeKey, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStrikeKey(k)}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors ${
                    strikeKey === k
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {intradayError && (
              <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
                {intradayError}
              </div>
            )}
          </section>

          {intradayData && activeOptionChart && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Option VWAP Entry</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatInr(activeOptionChart.vwapEntry)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Fib Below: {activeOptionChart.supportPivot.label} ₹{activeOptionChart.supportPivot.price.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Capital Value (1 Lot)</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatInr(activeOptionChart.capitalPerLot)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                    {activeOptionChart.contract} · Lot {activeOptionChart.lotSize}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Initial 09:15 Low SL</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400">
                    −{formatInr(activeOptionChart.stopLossValuePerLot)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                    09:15 Low ₹{activeOptionChart.firstCandleLow.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Active TSL</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {formatInr(activeOptionChart.activeTsl.price)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 truncate">{activeOptionChart.activeTsl.label}</div>
                </div>
              </div>

              {/* Direct Fyers Order Ticket reusing shared API connection */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Fyers Option Order ({activeOptionChart.contract})
                    </h2>
                    <p className="text-xs text-slate-500 font-mono">
                      {activeOptionChart.fyersSymbol ?? 'Contract lookup unavailable'} · LTP ₹{activeOptionChart.currentPremium.toFixed(2)} · {activeOptionChart.priceSource} · Exp {activeOptionChart.expiryLabel}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleQuickFillJournal}
                    className="text-xs font-semibold text-blue-700 dark:text-sky-400 hover:underline self-start sm:self-auto"
                  >
                    Copy to Journal →
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as 'LIMIT' | 'MARKET')}
                    className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
                  >
                    <option value="LIMIT">LIMIT (Zero Slippage @ LTP)</option>
                    <option value="MARKET">MARKET</option>
                  </select>
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    Lots
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={orderLots}
                      onChange={(e) => setOrderLots(Math.max(1, Number(e.target.value) || 1))}
                      className="w-16 min-h-[38px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-right"
                    />
                    <span className="font-mono text-slate-500">({orderLots * activeOptionChart.lotSize} qty)</span>
                  </label>
                  <button
                    type="button"
                    disabled={orderBusy || !fyersStatus?.configured}
                    onClick={() => void handlePlaceFyersOrder()}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    {orderBusy ? 'Sending…' : `BUY ${activeOptionChart.contract} on Fyers`}
                  </button>
                </div>

                {orderStatus && (
                  <div
                    className={`rounded-lg px-3 py-2 text-xs ${
                      orderStatus.ok
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-900'
                        : 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-900'
                    }`}
                  >
                    {orderStatus.text}
                  </div>
                )}
              </section>

              {/* 3-Target Fibonacci Ladder */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-slate-900 dark:text-white">
                  3-Target Fibonacci Ladder &amp; Trailing Stop Loss (TSL) · {activeOptionChart.pivotsBasis}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5 text-left font-semibold">Target</th>
                        <th className="px-4 py-2.5 text-right font-semibold">Option Price (₹)</th>
                        <th className="px-4 py-2.5 text-right font-semibold">Profit / Lot (₹)</th>
                        <th className="px-4 py-2.5 text-left font-semibold">Trail SL (TSL) Below</th>
                        <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {activeOptionChart.targets.map((t) => (
                        <tr key={t.step}>
                          <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">
                            T{t.step} ({t.label})
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            ₹{t.price.toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                            +{formatInr(t.profitPerLot)}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                            ₹{t.tslPrice.toFixed(2)} ({t.tslLabel})
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold">
                            <span className={t.hit ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                              {t.hit ? 'HIT' : 'Pending'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 1H Option Bars */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    1-Hour Option Bars ({activeOptionChart.contract}) · Session {intradayData.sessionDate}
                  </span>
                  <span className="text-slate-500">
                    Spot SL: {intradayData.spotStopLoss.ruleText} (₹{intradayData.spotStopLoss.level.toFixed(2)})
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-4 py-2 text-left font-semibold">Time</th>
                        <th className="px-4 py-2 text-right font-semibold">Open</th>
                        <th className="px-4 py-2 text-right font-semibold">High</th>
                        <th className="px-4 py-2 text-right font-semibold">Low</th>
                        <th className="px-4 py-2 text-right font-semibold">Close</th>
                        <th className="px-4 py-2 text-right font-semibold">VWAP</th>
                        <th className="px-4 py-2 text-right font-semibold">VWAP Angle</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                      {activeOptionChart.bars.map((b) => (
                        <tr key={b.ts}>
                          <td className="px-4 py-2 text-slate-900 dark:text-white">{b.hhmm}</td>
                          <td className="px-4 py-2 text-right">{b.open.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right">{b.high.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right">{b.low.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right font-semibold">{b.close.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right text-sky-600 dark:text-sky-400">{(b.vwap ?? b.close).toFixed(2)}</td>
                          <td className={`px-4 py-2 text-right ${(b.vwapAngleDeg ?? 0) >= 45 ? 'text-emerald-600 font-semibold' : 'text-slate-500'}`}>
                            {(b.vwapAngleDeg ?? 0).toFixed(1)}°
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 3: BACKTEST (60D 1H) */}
      {subTab === 'backtest' && (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reqAngle}
                  onChange={(e) => setReqAngle(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Require 45° VWAP Angle
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reqTouch}
                  onChange={(e) => setReqTouch(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Require 1H Candle VWAP Touch
              </label>
            </div>
            <button
              type="button"
              disabled={btLoading}
              onClick={() => void runBacktest()}
              className="min-h-[38px] inline-flex items-center justify-center gap-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${btLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {btLoading ? 'Running 60D Backtest…' : 'Run 60-Day Backtest'}
            </button>
          </section>

          {btError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
              {btError}
            </div>
          )}

          {btData && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500">Total Trades</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-slate-900 dark:text-white">{btData.totalTrades}</div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500">Win Rate</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-slate-900 dark:text-white">{btData.winRatePct}%</div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500">Total Spot Return</div>
                  <div className={`mt-1 text-lg font-bold tabular-nums ${btData.totalReturnPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {btData.totalReturnPct >= 0 ? '+' : ''}
                    {btData.totalReturnPct.toFixed(2)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-[11px] text-slate-500">Profit Factor / Max DD</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                    {btData.profitFactor} / −{btData.maxDrawdownPct}%
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    Historical Trades ({btData.trades.length})
                  </div>
                  {btData.trades.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv(
                          `nse_1h_backtest_${btData.mode}.csv`,
                          ['Date', 'Symbol', 'Entry Time', 'Entry', 'Exit Time', 'Exit', 'PnL %', 'PnL ₹', 'Reason'],
                          btData.trades.map((t) => [t.date, t.symbol, t.entryTime, t.entryPrice, t.exitTime, t.exitPrice, t.pnlPct, t.pnlValue, t.exitReason])
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Export Backtest CSV
                    </button>
                  )}
                </div>
                {btData.trades.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No historical trades matched all conditions in the last 60 days.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold">Date</th>
                          <th className="px-3 py-2 text-left font-semibold">Symbol</th>
                          <th className="px-3 py-2 text-right font-semibold">Entry</th>
                          <th className="px-3 py-2 text-right font-semibold">Exit</th>
                          <th className="px-3 py-2 text-right font-semibold">Angle</th>
                          <th className="px-3 py-2 text-right font-semibold">PnL %</th>
                          <th className="px-3 py-2 text-right font-semibold">PnL (₹)</th>
                          <th className="px-3 py-2 text-left font-semibold">Exit Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {btData.trades.map((t, idx) => (
                          <tr key={`${t.date}-${t.symbol}-${idx}`}>
                            <td className="px-3 py-2 whitespace-nowrap">{t.date}</td>
                            <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white">{t.symbol}</td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {t.entryTime} @ ₹{t.entryPrice.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {t.exitTime} @ ₹{t.exitPrice.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 text-right">{t.vwapAngleDeg.toFixed(1)}°</td>
                            <td className={`px-3 py-2 text-right font-semibold ${t.pnlPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {t.pnlPct >= 0 ? '+' : ''}
                              {t.pnlPct.toFixed(2)}%
                            </td>
                            <td className={`px-3 py-2 text-right font-semibold ${t.pnlValue >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {t.pnlValue >= 0 ? '+' : ''}
                              {formatInr(t.pnlValue)}
                            </td>
                            <td className="px-3 py-2 font-sans text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {t.exitReason}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 4: OPTION TRADING JOURNAL */}
      {subTab === 'journal' && (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] text-slate-500">Logged Trades</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-slate-900 dark:text-white">{journalTotals.total}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] text-slate-500">Winning Trades</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-emerald-600">{journalTotals.wins}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] text-slate-500">Net Journal P&amp;L</div>
              <div className={`mt-1 text-lg font-mono font-bold tabular-nums ${journalTotals.net >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                {journalTotals.net >= 0 ? '+' : ''}
                {formatInr(journalTotals.net)}
              </div>
            </div>
          </div>

          <form
            onSubmit={handleAddJournal}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add Option Trade</h2>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-500">Stock</span>
                <input
                  value={jStock}
                  onChange={(e) => setJStock(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">Option Strike</span>
                <input
                  value={jOption}
                  onChange={(e) => setJOption(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">Option Entry (₹)</span>
                <input
                  type="number"
                  step="0.05"
                  min={0}
                  value={jEntry}
                  onChange={(e) => setJEntry(Number(e.target.value))}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">1st Candle Low SL (₹)</span>
                <input
                  type="number"
                  step="0.05"
                  min={0}
                  value={jSl}
                  onChange={(e) => setJSl(Number(e.target.value))}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">Option Exit (₹)</span>
                <input
                  type="number"
                  step="0.05"
                  min={0}
                  value={jExit}
                  onChange={(e) => setJExit(Number(e.target.value))}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">Qty</span>
                <input
                  type="number"
                  min={1}
                  value={jQty}
                  onChange={(e) => setJQty(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </label>
              <label className="space-y-1 col-span-2">
                <span className="text-slate-500">Notes</span>
                <input
                  value={jNotes}
                  onChange={(e) => setJNotes(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
            </div>
            <button
              type="submit"
              className="min-h-[38px] px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold"
            >
              Add Trade
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 dark:text-white">Saved Option Trades</span>
              {journal.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      'nse_1h_option_journal.csv',
                      ['Date', 'Stock', 'Option', 'Entry', '1st Candle Low SL', 'Exit', 'Qty', 'P&L (INR)', 'Notes'],
                      journal.map((r) => [r.date, r.stock, r.option, r.entry, r.firstCandleLowSl, r.exit, r.qty, r.pnlInr, r.notes])
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export CSV
                </button>
              )}
            </div>
            {journal.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No trades logged yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold">Date</th>
                      <th className="px-3 py-2 text-left font-semibold">Stock</th>
                      <th className="px-3 py-2 text-left font-semibold">Option</th>
                      <th className="px-3 py-2 text-right font-semibold">Entry</th>
                      <th className="px-3 py-2 text-right font-semibold">SL</th>
                      <th className="px-3 py-2 text-right font-semibold">Exit</th>
                      <th className="px-3 py-2 text-right font-semibold">Qty</th>
                      <th className="px-3 py-2 text-right font-semibold">P&amp;L (INR)</th>
                      <th className="px-3 py-2 text-left font-semibold">Notes</th>
                      <th className="px-3 py-2 text-right font-semibold"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                    {journal.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 whitespace-nowrap">{item.date}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white">{item.stock}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{item.option}</td>
                        <td className="px-3 py-2 text-right">₹{item.entry.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right">₹{item.firstCandleLowSl.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right">₹{item.exit.toFixed(2)}</td>
                        <td className="px-3 py-2 text-right">{item.qty}</td>
                        <td className={`px-3 py-2 text-right font-semibold ${item.pnlInr >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {item.pnlInr >= 0 ? '+' : ''}
                          {formatInr(item.pnlInr)}
                        </td>
                        <td className="px-3 py-2 font-sans text-slate-600 dark:text-slate-300">{item.notes}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setJournal((prev) => prev.filter((r) => r.id !== item.id))}
                            aria-label="Delete trade"
                            className="p-1 text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
