import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  BarChart3,
  CheckCircle2,
  Download,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  TrendingDown,
  X,
} from 'lucide-react';
import type {
  BearishFuturesBacktestResponse,
  BearishFuturesResultRow,
  BearishFuturesScanResponse,
  BearishFuturesUniverseId,
} from '../lib/bearishFuturesEngine';
import type { FyersStatusResponse } from '../types/strategy';

interface BearishFuturesTabProps {
  fyersStatus: FyersStatusResponse | null;
}

type SubTab = 'scan' | 'backtest';

const BEARISH_RULES = [
  { id: 'r1', timeframe: 'Daily', expression: 'Daily Low < Previous Day Low' },
  { id: 'r2', timeframe: 'Daily', expression: 'Daily Close < Previous Day Close' },
  { id: 'r3', timeframe: 'Daily', expression: 'Daily EMA(4) < Daily EMA(7)' },
  { id: 'r4', timeframe: 'Weekly', expression: 'Weekly EMA(4) < Weekly EMA(7)' },
  { id: 'r5', timeframe: 'Liquidity', expression: 'Close ≥ Min Close & Volume ≥ Min Volume' },
  { id: 'r6', timeframe: '15m Entry', expression: 'Spot 1st 15m Low break & ATM PE 1st 15m High break' },
];

function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
) {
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

function formatInr(val: number): string {
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function roundTick(val: number): number {
  return Number((Math.round(val * 20) / 20).toFixed(2));
}

export function BearishFuturesTab({ fyersStatus }: BearishFuturesTabProps) {
  const [subTab, setSubTab] = useState<SubTab>('scan');

  // Scanner controls
  const [universe, setUniverse] = useState<BearishFuturesUniverseId>('nifty50_fno');
  const [customRaw, setCustomRaw] = useState<string>(
    'AXISBANK, HDFCBANK, ICICIBANK, INFY, ITC, RELIANCE, SBIN, TCS'
  );
  const [minClose, setMinClose] = useState<number>(100);
  const [minVolume, setMinVolume] = useState<number>(500000);
  const [showRules, setShowRules] = useState(false);

  // Scan state
  const [scanData, setScanData] = useState<BearishFuturesScanResponse | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Selected row detail & Fyers order ticket
  const [selectedRow, setSelectedRow] = useState<BearishFuturesResultRow | null>(null);
  const [orderTypeMode, setOrderTypeMode] = useState<'AUTO' | 'STOP_LIMIT' | 'LIMIT' | 'MARKET'>('AUTO');
  const [orderLots, setOrderLots] = useState<number>(1);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderStatus, setOrderStatus] = useState<{ ok: boolean; text: string } | null>(null);

  // Backtest state
  const [requireMove150, setRequireMove150] = useState<boolean>(false);
  const [btData, setBtData] = useState<BearishFuturesBacktestResponse | null>(null);
  const [btLoading, setBtLoading] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);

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
        const resp = await fetch('/api/bearish-futures/scan', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            universe,
            customSymbols: customList,
            minClose: Math.max(0, Number(minClose) || 0),
            minVolume: Math.max(0, Number(minVolume) || 0),
            forceRefresh,
          }),
        });
        const json = (await resp.json()) as BearishFuturesScanResponse;
        if (!resp.ok || !json.ok) {
          setScanError(json.error || `Bearish scan failed (HTTP ${resp.status}).`);
          return;
        }
        setScanData(json);
        setSelectedRow((prev) => {
          if (!prev) return json.results[0] ?? null;
          return json.results.find((r) => r.symbol === prev.symbol) ?? json.results[0] ?? null;
        });
      } catch {
        setScanError('Could not reach /api/bearish-futures/scan.');
      } finally {
        setScanLoading(false);
      }
    },
    [universe, customList, minClose, minVolume]
  );

  const runBacktest = useCallback(async () => {
    setBtLoading(true);
    setBtError(null);
    try {
      const resp = await fetch('/api/bearish-futures/backtest', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          universe,
          customSymbols: customList,
          minClose: Math.max(0, Number(minClose) || 0),
          minVolume: Math.max(0, Number(minVolume) || 0),
          requireMove150,
        }),
      });
      const json = (await resp.json()) as BearishFuturesBacktestResponse;
      if (!resp.ok || !json.ok) {
        setBtError(json.error || `Backtest failed (HTTP ${resp.status}).`);
        return;
      }
      setBtData(json);
    } catch {
      setBtError('Could not reach /api/bearish-futures/backtest.');
    } finally {
      setBtLoading(false);
    }
  }, [universe, customList, minClose, minVolume, requireMove150]);

  useEffect(() => {
    void runScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bothReadyCount = useMemo(
    () => (scanData?.results ?? []).filter((r) => r.entryTrigger === 'BOTH_15M').length,
    [scanData]
  );

  const handleSelectRow = (row: BearishFuturesResultRow) => {
    setSelectedRow(row);
    setOrderStatus(null);
    setOrderTypeMode('AUTO');
    setOrderLots(1);
  };

  const resolvedOrder = useMemo(() => {
    if (!selectedRow) return null;
    const opt = selectedRow.atmPe;
    const breakoutEntry =
      selectedRow.optFirst15mHigh != null && selectedRow.optFirst15mHigh > 0
        ? roundTick(selectedRow.optFirst15mHigh)
        : roundTick(opt.entryPremium);
    const ltp = opt.currentPremium > 0 ? roundTick(opt.currentPremium) : breakoutEntry;
    const movedAboveEntry = ltp >= breakoutEntry;
    const effectiveOrderType: 'STOP_LIMIT' | 'LIMIT' | 'MARKET' =
      orderTypeMode === 'AUTO'
        ? movedAboveEntry
          ? 'LIMIT'
          : 'STOP_LIMIT'
        : orderTypeMode;
    const stopPrice = effectiveOrderType === 'STOP_LIMIT' ? breakoutEntry : 0;
    const limitPrice =
      effectiveOrderType === 'MARKET'
        ? 0
        : effectiveOrderType === 'STOP_LIMIT'
        ? roundTick(Math.max(breakoutEntry + 0.05, breakoutEntry * 1.005))
        : movedAboveEntry
        ? ltp
        : breakoutEntry;
    const refEntry = effectiveOrderType === 'STOP_LIMIT' ? stopPrice : ltp;
    const slPts = Math.max(0, roundTick(refEntry - opt.firstCandleLowSl));
    const tpPts = Math.max(0, roundTick(opt.target1Price - refEntry));
    const reasonText =
      orderTypeMode !== 'AUTO'
        ? `Manual override: ${effectiveOrderType === 'STOP_LIMIT' ? 'SL-Limit (SL-L)' : effectiveOrderType}`
        : movedAboveEntry
        ? `LTP ${formatInr(ltp)} ≥ 15m High ${formatInr(breakoutEntry)} — price already broke out, so BUY Limit @ LTP`
        : `LTP ${formatInr(ltp)} < 15m High ${formatInr(breakoutEntry)} — waiting for breakout, so SL-Limit (SL-L) at trigger`;
    return {
      breakoutEntry,
      ltp,
      movedAboveEntry,
      effectiveOrderType,
      stopPrice,
      limitPrice,
      slPts,
      tpPts,
      reasonText,
    };
  }, [selectedRow, orderTypeMode]);

  const handlePlaceFyersOrder = async () => {
    if (!selectedRow || !resolvedOrder) return;
    const opt = selectedRow.atmPe;
    if (!fyersStatus?.configured) {
      setOrderStatus({ ok: false, text: 'Connect Fyers in the top bar before placing live orders.' });
      return;
    }
    if (!opt.fyersSymbol) {
      setOrderStatus({
        ok: false,
        text: `Exact Fyers contract symbol not found for ${opt.contract}.`,
      });
      return;
    }

    setOrderBusy(true);
    setOrderStatus(null);
    try {
      const qty = Math.max(1, orderLots) * opt.lotSize;
      const resp = await fetch('/api/hourly-scanner/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fyersSymbol: opt.fyersSymbol,
          qty,
          orderType: resolvedOrder.effectiveOrderType,
          stopPrice: resolvedOrder.stopPrice,
          limitPrice: resolvedOrder.limitPrice,
          stopLossPts: resolvedOrder.slPts,
          takeProfitPts: resolvedOrder.tpPts,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        orderType?: 'STOP_LIMIT' | 'LIMIT' | 'MARKET';
        stopPrice?: number;
        limitPrice?: number;
        brokerOrderId?: string;
        brokerMessage?: string;
        error?: string;
        submittedAtIst?: string;
      };
      if (!resp.ok || !json.ok) {
        setOrderStatus({
          ok: false,
          text: json.brokerMessage || json.error || 'Order rejected by Fyers.',
        });
        return;
      }
      const pushedType = json.orderType ?? resolvedOrder.effectiveOrderType;
      const priceDetail =
        pushedType === 'STOP_LIMIT'
          ? `Trigger ₹${Number(json.stopPrice ?? resolvedOrder.stopPrice).toFixed(2)} / Limit ₹${Number(json.limitPrice ?? resolvedOrder.limitPrice).toFixed(2)}`
          : pushedType === 'LIMIT'
          ? `Limit ₹${Number(json.limitPrice ?? resolvedOrder.limitPrice).toFixed(2)}`
          : 'MARKET';
      const typeLabel = pushedType === 'STOP_LIMIT' ? 'SL-LIMIT (SL-L)' : pushedType === 'LIMIT' ? 'BUY LIMIT' : 'MARKET';
      setOrderStatus({
        ok: true,
        text: `Fyers ${typeLabel} BUY punched (${opt.fyersSymbol}, Qty ${qty} · ${priceDetail})${
          json.brokerOrderId ? ` · ID ${json.brokerOrderId}` : ''
        } · ${json.submittedAtIst ?? ''}`,
      });
    } catch {
      setOrderStatus({ ok: false, text: 'Could not reach /api/hourly-scanner/order.' });
    } finally {
      setOrderBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <TrendingDown className="w-5 h-5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              Bearish Futures 15m Breakout
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Daily &amp; Weekly EMA(4/7) breakdown screener with 1st 15m Low break (Spot), ATM PE 1st 15m High break, 1:3 R:R TSL ladder, 60D backtest, and shared Fyers execution.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowRules((v) => !v)}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              {showRules ? 'Hide Rules' : 'View Rules'}
            </button>
            <button
              type="button"
              disabled={scanLoading}
              onClick={() => void runScan(true)}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-4 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {scanLoading ? 'Scanning…' : 'Run Bearish Futures Scan'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Universe */}
          <div className="space-y-1.5">
            <label
              htmlFor="bearish-universe-select"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              Futures Basket
            </label>
            <select
              id="bearish-universe-select"
              value={universe}
              onChange={(e) => setUniverse(e.target.value as BearishFuturesUniverseId)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="nifty50_fno">Nifty 50 F&amp;O Stocks</option>
              <option value="bank_fin_fno">Banking &amp; Financials F&amp;O</option>
              <option value="all_futures">All NSE Futures Stocks</option>
              <option value="custom">Custom Watchlist</option>
            </select>
          </div>

          {/* Min Close */}
          <div className="space-y-1.5">
            <label
              htmlFor="bearish-min-close"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              Min Close (₹)
            </label>
            <input
              id="bearish-min-close"
              type="number"
              min={0}
              step={10}
              value={minClose}
              onChange={(e) => setMinClose(Math.max(0, Number(e.target.value) || 0))}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
            />
          </div>

          {/* Min Volume */}
          <div className="space-y-1.5">
            <label
              htmlFor="bearish-min-volume"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              Min Volume
            </label>
            <input
              id="bearish-min-volume"
              type="number"
              min={0}
              step={50000}
              value={minVolume}
              onChange={(e) => setMinVolume(Math.max(0, Number(e.target.value) || 0))}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
            />
          </div>

          {/* Shared Fyers Status */}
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
              htmlFor="bearish-custom-symbols"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
            >
              NSE Symbols (comma separated)
            </label>
            <textarea
              id="bearish-custom-symbols"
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
              Active Bearish Futures Breakdown Conditions &amp; 1:3 R:R TSL Ladder
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-slate-200 dark:bg-slate-800">
              {BEARISH_RULES.map((rule) => (
                <div
                  key={rule.id}
                  className="bg-white dark:bg-slate-900 px-3 py-2 text-xs flex items-center justify-between gap-3"
                >
                  <span className="font-mono text-slate-800 dark:text-slate-200">{rule.expression}</span>
                  <span className="text-[10px] font-semibold uppercase text-rose-600 dark:text-rose-400 shrink-0">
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
              { id: 'scan', label: 'Scanner & 15m Signals', Icon: TrendingDown },
              { id: 'backtest', label: 'Backtest (60D 15m)', Icon: BarChart3 },
            ] as { id: SubTab; label: string; Icon: typeof TrendingDown }[]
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

      {/* SUB-TAB 1: SCANNER & 15M SIGNALS */}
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
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Matched Bearish</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-rose-600 dark:text-rose-400">
                {scanData?.matchedCount ?? 0}
                <span className="ml-1.5 text-xs font-normal text-slate-500">/ {scanData?.universeCount ?? 0}</span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Both 15m Ready</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {bothReadyCount}
                <span className="ml-1.5 text-xs font-normal text-slate-500">Spot &amp; PE</span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Basket</div>
              <div className="mt-1 text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                {scanData?.universeLabel ?? universe}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Session Status</div>
              <div className="mt-1 text-sm font-mono font-bold text-slate-900 dark:text-white">
                {scanData ? `${scanData.marketStatus} · ${scanData.lastTradingBarTime || '—'}` : '—'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,2.3fr)_minmax(0,1fr)] gap-5">
            {/* Results Table */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Bearish Futures Candidates ({scanData?.results.length ?? 0})
                </h2>
                {scanData && scanData.results.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadCsv(
                        `nse_bearish_futures_${scanData.lastTradingDate || 'scan'}.csv`,
                        [
                          'Symbol',
                          'Change %',
                          'Sector Conf',
                          'Close',
                          'D EMA4',
                          'D EMA7',
                          'W EMA4',
                          'W EMA7',
                          'Spot 15m Low',
                          'Spot Broken At',
                          'ATM PE',
                          'PE Entry',
                          'PE SL',
                          'PE T1',
                          'PE T3',
                          'PE 15m High At',
                        ],
                        scanData.results.map((r) => [
                          r.displaySymbol,
                          r.changePct,
                          r.sectorConfirmation.confirmed ? 'CONFIRMED' : r.sectorConfirmation.indexName,
                          r.lastPrice,
                          r.dailyEma4,
                          r.dailyEma7,
                          r.weeklyEma4,
                          r.weeklyEma7,
                          r.first15mLow,
                          r.first15mLowBrokenAt,
                          r.atmPe.contract,
                          r.atmPe.entryPremium,
                          r.atmPe.firstCandleLowSl,
                          r.atmPe.target1Price,
                          r.atmPe.target3Price,
                          r.optFirst15mHighBrokenAt,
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
                <div className="p-8 text-center text-xs text-slate-500">
                  Scanning Daily/Weekly EMA(4/7), 15m opening ranges, and ATM PE option chains…
                </div>
              ) : !scanData || scanData.results.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  No futures matched all Bearish breakdown rules with the current filters. Try lowering Min Volume or switching the Futures basket.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5 text-left font-semibold">Symbol</th>
                        <th className="px-3 py-2.5 text-left font-semibold">Sector</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Close</th>
                        <th className="px-3 py-2.5 text-left font-semibold">D / W EMA(4,7)</th>
                        <th className="px-3 py-2.5 text-left font-semibold">Spot 15m Low</th>
                        <th className="px-3 py-2.5 text-left font-semibold">PE 15m High</th>
                        <th className="px-3 py-2.5 text-left font-semibold">ATM PE Plan</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {scanData.results.map((r) => {
                        const isSelected = selectedRow?.symbol === r.symbol;
                        return (
                          <tr
                            key={r.symbol}
                            onClick={() => handleSelectRow(r)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-rose-50/70 dark:bg-rose-950/25'
                                : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                              {r.displaySymbol}
                              <div className="text-[10px] font-normal text-rose-600 dark:text-rose-400 tabular-nums">
                                {r.changePct >= 0 ? '+' : ''}
                                {r.changePct.toFixed(2)}%
                              </div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              {r.sectorConfirmation.confirmed ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  LOSER #{r.sectorConfirmation.rank}
                                </span>
                              ) : (
                                <span className="text-slate-500 dark:text-slate-400">
                                  {r.sectorConfirmation.indexName}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              {formatInr(r.lastPrice)}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[10px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              <div>D: {r.dailyEma4.toFixed(1)} &lt; {r.dailyEma7.toFixed(1)}</div>
                              <div>W: {r.weeklyEma4.toFixed(1)} &lt; {r.weeklyEma7.toFixed(1)}</div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              {r.first15mLowBroken ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-mono text-[10px] font-semibold">
                                  BROKEN {r.first15mLowBrokenAt ?? ''}
                                </span>
                              ) : (
                                <span className="font-mono text-[10px] text-slate-500">
                                  {r.first15mLow != null ? `L ₹${r.first15mLow.toFixed(2)}` : '—'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              {r.optFirst15mHighBroken ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-mono text-[10px] font-semibold">
                                  BROKEN {r.optFirst15mHighBrokenAt ?? ''}
                                </span>
                              ) : (
                                <span className="font-mono text-[10px] text-slate-500">
                                  {r.optFirst15mHigh != null ? `H ₹${r.optFirst15mHigh.toFixed(2)}` : '—'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[10px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {r.atmPe.strike} PE · E ₹{r.atmPe.entryPremium.toFixed(2)}
                              </div>
                              <div>
                                SL ₹{r.atmPe.firstCandleLowSl.toFixed(2)} · T1 ₹{r.atmPe.target1Price.toFixed(2)} · T3 ₹{r.atmPe.target3Price.toFixed(2)}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectRow(r);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950"
                              >
                                Trade Plan
                                <ArrowDownRight className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Side Panel: Top 3 Loser Sectors */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold text-rose-700 dark:text-rose-400">
                  Top 3 Loser Sectors (Confirmation)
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

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                  <ShieldAlert className="w-4 h-4 text-amber-500" aria-hidden="true" />
                  1:3 R:R Trailing SL Ladder
                </div>
                <p>T1 (1:1) hit → move SL to Entry (0R breakeven).</p>
                <p>T2 (1:2) hit → trail SL to T1 (lock 1R).</p>
                <p>T3 (1:3) hit → trail SL to 2.5R.</p>
              </div>
            </div>
          </div>

          {/* Selected Row: Detailed Spot & ATM PE TSL Ladder + Direct Fyers Order Ticket */}
          {selectedRow && (
            <section className="rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white font-mono">
                      {selectedRow.displaySymbol} · {selectedRow.atmPe.contract}
                    </h2>
                    {selectedRow.entryTrigger === 'BOTH_15M' && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                        Both 15m Confirmed
                      </span>
                    )}
                    <span className="text-xs text-slate-500 font-mono">
                      Spot {formatInr(selectedRow.lastPrice)} ({selectedRow.changePct >= 0 ? '+' : ''}{selectedRow.changePct.toFixed(2)}%) · Exp {selectedRow.atmPe.expiryLabel}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedRow.atmPe.entryRule} · {selectedRow.atmPe.priceSource} · Lot Size {selectedRow.atmPe.lotSize}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedRow(null)}
                  aria-label="Close trade plan"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                  <div className="text-[11px] text-slate-500">ATM PE Entry</div>
                  <div className="mt-1 text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatInr(selectedRow.atmPe.entryPremium)}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    LTP {formatInr(selectedRow.atmPe.currentPremium)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                  <div className="text-[11px] text-slate-500">Capital / Lot</div>
                  <div className="mt-1 text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatInr(selectedRow.atmPe.capitalPerLot)}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    {selectedRow.atmPe.lotSize} qty
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                  <div className="text-[11px] text-slate-500">Initial Risk / Lot</div>
                  <div className="mt-1 text-base font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400">
                    −{formatInr(selectedRow.atmPe.stopLossValuePerLot)}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    SL {formatInr(selectedRow.atmPe.firstCandleLowSl)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
                  <div className="text-[11px] text-slate-500">Active TSL</div>
                  <div className="mt-1 text-base font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {formatInr(selectedRow.atmPe.activeTsl.price)}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {selectedRow.atmPe.activeTsl.label}
                  </div>
                </div>
              </div>

              {/* Dual Spot + ATM PE 1:3 TSL Ladders */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Spot Short Ladder (Entry ₹{selectedRow.spotPlan.entrySpot.toFixed(2)} · SL ₹{selectedRow.spotPlan.slSpot.toFixed(2)})
                  </div>
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 border-b border-slate-100 dark:border-slate-800">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Target</th>
                        <th className="px-3 py-2 text-right font-medium">Spot Level</th>
                        <th className="px-3 py-2 text-left font-medium">Trail SL To</th>
                        <th className="px-3 py-2 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                      {selectedRow.spotPlan.targets.map((t) => (
                        <tr key={t.step}>
                          <td className="px-3 py-2 font-sans font-medium text-slate-900 dark:text-slate-100">{t.label}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatInr(t.price)}</td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                            {t.tslLabel} ({formatInr(t.tslPrice)})
                          </td>
                          <td className="px-3 py-2 text-right">
                            {t.hit ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">HIT</span>
                            ) : (
                              <span className="text-slate-400">WAIT</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    ATM PE Ladder (Entry ₹{selectedRow.atmPe.entryPremium.toFixed(2)} · SL ₹{selectedRow.atmPe.firstCandleLowSl.toFixed(2)})
                  </div>
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 border-b border-slate-100 dark:border-slate-800">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Target</th>
                        <th className="px-3 py-2 text-right font-medium">Option Price</th>
                        <th className="px-3 py-2 text-right font-medium">Profit / Lot</th>
                        <th className="px-3 py-2 text-left font-medium">Trail SL To</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                      {selectedRow.atmPe.targets.map((t) => (
                        <tr key={t.step}>
                          <td className="px-3 py-2 font-sans font-medium text-slate-900 dark:text-slate-100">{t.label}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatInr(t.price)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                            +{formatInr(t.profitPerLot)}
                          </td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                            {t.tslLabel} ({formatInr(t.tslPrice)})
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Direct Fyers Order Ticket (reusing /api/hourly-scanner/order with Smart SL-Limit) */}
              {resolvedOrder && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          Punch ATM PE Order on Shared Fyers API
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase font-mono ${
                            resolvedOrder.effectiveOrderType === 'STOP_LIMIT'
                              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                              : resolvedOrder.effectiveOrderType === 'LIMIT'
                              ? 'bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {resolvedOrder.effectiveOrderType === 'STOP_LIMIT'
                            ? 'SL-LIMIT (SL-L)'
                            : resolvedOrder.effectiveOrderType === 'LIMIT'
                            ? 'BUY LIMIT'
                            : 'MARKET'}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-slate-500 mt-0.5">
                        {selectedRow.atmPe.fyersSymbol ?? 'Fyers contract symbol lookup unavailable'}
                        {resolvedOrder.effectiveOrderType === 'STOP_LIMIT'
                          ? ` · Trigger ₹${resolvedOrder.stopPrice.toFixed(2)} · Limit ₹${resolvedOrder.limitPrice.toFixed(2)}`
                          : resolvedOrder.effectiveOrderType === 'LIMIT'
                          ? ` · Limit ₹${resolvedOrder.limitPrice.toFixed(2)}`
                          : ''}
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                        {resolvedOrder.reasonText}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      value={orderTypeMode}
                      onChange={(e) =>
                        setOrderTypeMode(e.target.value as 'AUTO' | 'STOP_LIMIT' | 'LIMIT' | 'MARKET')
                      }
                      className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                    >
                      <option value="AUTO">
                        AUTO ({resolvedOrder.movedAboveEntry ? 'BUY Limit @ LTP' : 'SL-Limit @ 15m High'})
                      </option>
                      <option value="STOP_LIMIT">SL-Limit (Trigger ₹{resolvedOrder.breakoutEntry.toFixed(2)})</option>
                      <option value="LIMIT">BUY Limit (₹{resolvedOrder.ltp.toFixed(2)})</option>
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
                        className="w-16 min-h-[38px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-right"
                      />
                      <span className="font-mono text-slate-500">
                        ({orderLots * selectedRow.atmPe.lotSize} qty)
                      </span>
                    </label>
                    <button
                      type="button"
                      disabled={orderBusy || !fyersStatus?.configured || !selectedRow.atmPe.fyersSymbol}
                      onClick={() => void handlePlaceFyersOrder()}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      {orderBusy
                        ? 'Sending…'
                        : resolvedOrder.effectiveOrderType === 'STOP_LIMIT'
                        ? `SL-LIMIT BUY ${selectedRow.atmPe.contract}`
                        : resolvedOrder.effectiveOrderType === 'LIMIT'
                        ? `BUY LIMIT ${selectedRow.atmPe.contract}`
                        : `MARKET BUY ${selectedRow.atmPe.contract}`}
                    </button>
                  </div>
                </div>
              )}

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
          )}
        </div>
      )}

      {/* SUB-TAB 2: BACKTEST (60D 15M) */}
      {subTab === 'backtest' && (
        <div className="space-y-5">
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={requireMove150}
                onChange={(e) => setRequireMove150(e.target.checked)}
                className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
              />
              Require Spot Move ≤ −1.50% filter
            </label>
            <button
              type="button"
              disabled={btLoading}
              onClick={() => void runBacktest()}
              className="min-h-[40px] inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${btLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {btLoading ? 'Running 60D Backtest…' : 'Run 60D 15m Backtest'}
            </button>
          </section>

          {btError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
              {btError}
            </div>
          )}

          {btData && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Trades</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {btData.totalTrades}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    {btData.wins}W / {btData.losses}L
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Win Rate</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {btData.winRatePct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Total Return</div>
                  <div
                    className={`mt-1 text-lg font-mono font-bold tabular-nums ${
                      btData.totalReturnPct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {btData.totalReturnPct >= 0 ? '+' : ''}
                    {btData.totalReturnPct.toFixed(2)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Profit Factor</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {btData.profitFactor.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Max DD</div>
                  <div className="mt-1 text-lg font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400">
                    −{Math.abs(btData.maxDrawdownPct).toFixed(2)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Net P&amp;L Value</div>
                  <div
                    className={`mt-1 text-lg font-mono font-bold tabular-nums ${
                      btData.netPnlValue >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {btData.netPnlValue >= 0 ? '+' : ''}
                    {formatInr(btData.netPnlValue)}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Backtest Trades ({btData.trades.length})
                    </h2>
                    <p className="text-[11px] text-slate-500">{btData.windowNote}</p>
                  </div>
                  {btData.trades.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv(
                          'nse_bearish_futures_60d_backtest.csv',
                          ['Date', 'Symbol', 'Entry Time', 'Entry', 'SL', 'T1', 'T3', 'Exit Time', 'Exit', 'Lot Size', 'PnL Pts', 'PnL %', 'PnL INR', 'Reason'],
                          btData.trades.map((t) => [
                            t.date,
                            t.symbol,
                            t.entryTime,
                            t.entryPrice,
                            t.stopLossPrice,
                            t.target1Price,
                            t.target3Price,
                            t.exitTime,
                            t.exitPrice,
                            t.lotSize,
                            t.pnlPoints,
                            t.pnlPct,
                            t.pnlValue,
                            t.exitReason,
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

                {btData.trades.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No trades triggered during this 60D window with the selected filters.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                          <th className="px-3 py-2.5 text-left font-semibold">Symbol</th>
                          <th className="px-3 py-2.5 text-left font-semibold">Entry</th>
                          <th className="px-3 py-2.5 text-right font-semibold">SL</th>
                          <th className="px-3 py-2.5 text-right font-semibold">T1 / T3</th>
                          <th className="px-3 py-2.5 text-left font-semibold">Exit</th>
                          <th className="px-3 py-2.5 text-right font-semibold">P&amp;L %</th>
                          <th className="px-3 py-2.5 text-right font-semibold">P&amp;L Value</th>
                          <th className="px-3 py-2.5 text-left font-semibold">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                        {btData.trades.map((t, idx) => (
                          <tr key={`${t.date}-${t.symbol}-${idx}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-slate-300">{t.date}</td>
                            <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white whitespace-nowrap">{t.symbol}</td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {t.entryTime} · ₹{t.entryPrice.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-slate-600 dark:text-slate-300">
                              ₹{t.stopLossPrice.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              ₹{t.target1Price.toFixed(2)} / ₹{t.target3Price.toFixed(2)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {t.exitTime} · ₹{t.exitPrice.toFixed(2)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right tabular-nums font-semibold ${
                                t.pnlPct >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {t.pnlPct >= 0 ? '+' : ''}
                              {t.pnlPct.toFixed(2)}%
                            </td>
                            <td
                              className={`px-3 py-2 text-right tabular-nums font-semibold ${
                                t.pnlValue >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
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
    </div>
  );
}
