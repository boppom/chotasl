import { useEffect, useState } from 'react';
import { AlertTriangle, Send, ShieldCheck, X } from 'lucide-react';
import { cleanTickerName } from '../lib/atmStrike';
import { formatInr, formatPct, getEquityCapitalMetrics } from '../lib/optionPricing';
import { BrokerOrderRecord, FyersStatusResponse, TradeAlert } from '../types/strategy';
import { CopyAtmBar } from './CopyAtmBar';

interface TradeTicketSheetProps {
  alert: TradeAlert | null;
  initialMode?: 'paper' | 'live';
  fyersStatus: FyersStatusResponse | null;
  onClose: () => void;
  onOrderSubmitted: (order: BrokerOrderRecord) => void;
}

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

export function TradeTicketSheet({
  alert,
  initialMode = 'paper',
  fyersStatus,
  onClose,
  onOrderSubmitted,
}: TradeTicketSheetProps) {
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [exitLegMode, setExitLegMode] = useState<'split_50_50' | 'sl_only' | 'full_target'>('split_50_50');
  const [confirmLive, setConfirmLive] = useState(false);
  const [orderType, setOrderType] = useState<'STOP_LIMIT' | 'LIMIT' | 'MARKET'>('STOP_LIMIT');
  const [qty, setQty] = useState<number>(1);
  const [entryPrice, setEntryPrice] = useState<number>(0);
  const [stopLoss, setStopLoss] = useState<number>(0);
  const [targetPrice, setTargetPrice] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!alert) return;
    const baseEntry =
      alert.triggerPrice && alert.triggerPrice > 0 ? roundTick(alert.triggerPrice) : 0;
    const baseSl =
      alert.stopLoss && alert.stopLoss > 0
        ? roundTick(alert.stopLoss)
        : baseEntry > 0
        ? roundTick(alert.side === 'BUY' ? baseEntry * 0.995 : baseEntry * 1.005)
        : 0;
    const slDist = baseEntry > 0 && baseSl > 0 ? Math.abs(baseEntry - baseSl) : 0;
    const baseTarget =
      alert.targetPrice && alert.targetPrice > 0
        ? roundTick(alert.targetPrice)
        : baseEntry > 0 && slDist > 0
        ? roundTick(
            alert.side === 'BUY'
              ? baseEntry + slDist * 2
              : Math.max(0.05, baseEntry - slDist * 2)
          )
        : 0;

    // Open in the exact mode chosen by the user button (defaults to safe Paper mode)
    setMode(initialMode);
    setExitLegMode('split_50_50');
    setConfirmLive(false);
    setOrderType(alert.kind === 'ENTRY_TRIGGERED' ? 'MARKET' : 'STOP_LIMIT');
    setQty(Math.max(1, alert.quantity ?? (slDist > 0 ? Math.floor(1000 / slDist) : 1)));
    setEntryPrice(baseEntry);
    setStopLoss(baseSl);
    setTargetPrice(baseTarget);
    setError(null);
    setSuccessMsg(null);
  }, [alert, initialMode]);

  if (!alert) return null;

  const isFyersConnected = Boolean(fyersStatus?.configured);
  const staticIpActive = Boolean(fyersStatus?.hasStaticProxy);
  const entryTick = roundTick(entryPrice || 0);
  const slTick = roundTick(stopLoss || 0);
  const tgtTick = roundTick(targetPrice || 0);
  const slPoints = roundTick(Math.abs(entryTick - slTick));
  const tpPoints = roundTick(Math.abs(tgtTick - entryTick));
  const totalRisk = slPoints * qty;
  const cleanName = cleanTickerName(alert.ticker);
  const eqMetrics = getEquityCapitalMetrics(entryTick || 1, slTick || 1, tgtTick || 1, qty);

  const bookQty = Math.floor(qty / 2);
  const runnerQty = qty - bookQty;
  const requiresTarget =
    exitLegMode === 'full_target' || (exitLegMode === 'split_50_50' && qty >= 2);

  const slSideOk =
    entryTick > 0 &&
    slTick > 0 &&
    slPoints >= 0.05 &&
    (alert.side === 'BUY' ? slTick < entryTick : slTick > entryTick);
  const tpSideOk =
    !requiresTarget ||
    (tgtTick > 0 &&
      tpPoints >= 0.05 &&
      (alert.side === 'BUY' ? tgtTick > entryTick : tgtTick < entryTick));
  const geometryValid = slSideOk && tpSideOk;

  const liveBlockedReason = !isFyersConnected
    ? 'Click Fyers Connect in the top-right header before placing a live order.'
    : !geometryValid
    ? alert.side === 'BUY'
      ? requiresTarget
        ? 'For BUY live orders, Stop Loss must be below Entry and Target above Entry (min ₹0.05 away).'
        : 'For BUY live orders, Stop Loss must be below Entry (min ₹0.05 away).'
      : requiresTarget
      ? 'For SELL live orders, Stop Loss must be above Entry and Target below Entry (min ₹0.05 away).'
      : 'For SELL live orders, Stop Loss must be above Entry (min ₹0.05 away).'
    : null;

  const handleModeChange = (nextMode: 'paper' | 'live') => {
    setMode(nextMode);
    setConfirmLive(false);
    setError(null);
    setSuccessMsg(null);
  };

  const handleSubmit = async () => {
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      setError('Please enter a valid positive Entry price.');
      return;
    }

    if (mode === 'live') {
      if (liveBlockedReason) {
        setError(liveBlockedReason);
        return;
      }
      if (!confirmLive) {
        setError('Tick the confirmation box before placing a real-money Fyers order.');
        return;
      }
    }

    const safeSl =
      Number.isFinite(stopLoss) && stopLoss > 0
        ? roundTick(stopLoss)
        : roundTick(alert.side === 'BUY' ? entryTick * 0.995 : entryTick * 1.005);
    const safeDist = Math.abs(entryTick - safeSl);
    const safeTarget =
      Number.isFinite(targetPrice) && targetPrice > 0
        ? roundTick(targetPrice)
        : roundTick(
            alert.side === 'BUY'
              ? entryTick + safeDist * 2
              : Math.max(0.05, entryTick - safeDist * 2)
          );

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const resp = await fetch('/api/fyers/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: alert.ticker,
          side: alert.side,
          orderType,
          mode,
          exitLegMode,
          confirmLive: mode === 'live' ? confirmLive : false,
          qty: Math.max(1, Math.round(qty)),
          entryPrice: entryTick,
          stopLoss: safeSl,
          targetPrice: safeTarget,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        order?: BrokerOrderRecord;
      };
      if (json.order) {
        onOrderSubmitted(json.order);
      }
      if (!resp.ok || !json.order || !json.ok) {
        setError(
          json.error ||
            json.order?.brokerMessage ||
            (mode === 'live' ? 'Fyers rejected the live order.' : 'Could not record paper trade.')
        );
        return;
      }
      setStopLoss(safeSl);
      setTargetPrice(safeTarget);
      if (mode === 'live') {
        setConfirmLive(false);
        setSuccessMsg(
          exitLegMode === 'split_50_50' && qty >= 2
            ? `Split orders sent (${json.order.brokerOrderId || 'OK'}): ${bookQty} qty SL+1:2 Target, ${runnerQty} qty SL-only runner.`
            : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && qty === 1)
            ? `Live SL-only order ${json.order.brokerOrderId || ''} sent (trail SL to cost manually in Fyers).`
            : `Live Fyers order ${json.order.brokerOrderId || ''} sent with SL (${slPoints.toFixed(2)} pts) & Target (${tpPoints.toFixed(2)} pts).`
        );
      } else {
        setSuccessMsg(`Paper trade ${json.order.brokerOrderId} logged cleanly.`);
      }
    } catch {
      setError(
        mode === 'live'
          ? 'Network error contacting server order route.'
          : 'Network error logging paper trade.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-slate-950/55 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ticket-title"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-lg max-h-[92vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl md:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="md:hidden pt-3 pb-1 flex justify-center">
          <span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-mono font-bold ${
                  alert.side === 'BUY'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {alert.side}
              </span>
              <h2
                id="ticket-title"
                className="text-base font-bold font-mono text-slate-900 dark:text-white"
              >
                {cleanName}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {alert.title} · {alert.time} IST
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trade ticket"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Paper / Live Fyers Mode Switch */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => handleModeChange('paper')}
                className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors ${
                  mode === 'paper'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Paper Trade (Safe)
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('live')}
                className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
                  mode === 'live'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isFyersConnected
                      ? mode === 'live'
                        ? 'bg-white'
                        : 'bg-emerald-500'
                      : 'bg-slate-400'
                  }`}
                  aria-hidden="true"
                />
                Live Fyers Order
              </button>
            </div>

            {mode === 'live' && (
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    Real-money INTRADAY order via Fyers API v3
                  </div>
                  <p className="text-[11px] leading-snug opacity-90">
                    {exitLegMode === 'split_50_50' && qty >= 2 ? (
                      <>
                        Sends 2 orders: <strong>{bookQty} qty</strong> with SL ({slPoints.toFixed(2)} pts) + 1:2 Target ({tpPoints.toFixed(2)} pts), and <strong>{runnerQty} qty</strong> with SL only so you can trail to cost in Fyers.
                      </>
                    ) : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && qty === 1) ? (
                      <>
                        Attaches <strong>stopLoss ({slPoints.toFixed(2)} pts)</strong> only (no Target leg) so you control partial 50% exit and trail SL to cost manually in Fyers.
                      </>
                    ) : (
                      <>
                        Attaches <strong>stopLoss ({slPoints.toFixed(2)} pts)</strong> and <strong>takeProfit ({tpPoints.toFixed(2)} pts)</strong> (exits 100% at Target).
                      </>
                    )}{' '}
                    Outbound static IP proxy: <strong>{staticIpActive ? 'On' : 'Off'}</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Quick Broker Copy Section */}
          <div className="space-y-1.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Quick copy for broker
            </div>
            <CopyAtmBar ticker={alert.ticker} price={entryPrice} bias={alert.bias} />
          </div>

          {/* Exit Leg Strategy (Preserves original 50% book + 50% runner rule) */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Exit Leg Plan (Target &amp; Runner)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['split_50_50', qty >= 2 ? `50/50 (${bookQty}/${runnerQty})` : '50/50 (SL)'],
                  ['sl_only', 'SL Only'],
                  ['full_target', 'Full 1:2'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setExitLegMode(id);
                    setConfirmLive(false);
                    setError(null);
                  }}
                  className={`min-h-[40px] text-xs font-medium rounded-lg border transition-colors ${
                    exitLegMode === id
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600 text-emerald-800 dark:text-emerald-300'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Order Type */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Entry Order Type
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['STOP_LIMIT', 'MARKET', 'LIMIT'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setOrderType(t)}
                  className={`min-h-[40px] text-xs font-medium rounded-lg border transition-colors ${
                    orderType === t
                      ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-600 text-blue-800 dark:text-sky-300'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t === 'STOP_LIMIT' ? 'SL-Limit' : t === 'MARKET' ? 'Market' : 'Limit'}
                </button>
              ))}
            </div>
          </div>

          {/* Numeric Inputs */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="tkt-qty" className="block text-xs text-slate-500 dark:text-slate-400">
                Quantity
              </label>
              <input
                id="tkt-qty"
                type="number"
                min={1}
                value={qty}
                onChange={(e) => {
                  setQty(Math.max(1, Number(e.target.value) || 1));
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="tkt-entry" className="block text-xs text-slate-500 dark:text-slate-400">
                Entry / Trigger
              </label>
              <input
                id="tkt-entry"
                type="number"
                step="0.05"
                value={entryPrice}
                onChange={(e) => {
                  setEntryPrice(Number(e.target.value) || 0);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="tkt-sl" className="block text-xs text-slate-500 dark:text-slate-400">
                Stop Loss Leg ({slPoints.toFixed(2)} pts)
              </label>
              <input
                id="tkt-sl"
                type="number"
                step="0.05"
                value={stopLoss}
                onChange={(e) => {
                  setStopLoss(Number(e.target.value) || 0);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-red-700 dark:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="tkt-tgt" className="block text-xs text-slate-500 dark:text-slate-400">
                {exitLegMode === 'sl_only'
                  ? '1:2 Target (Reference)'
                  : `Target Leg (${tpPoints.toFixed(2)} pts)`}
              </label>
              <input
                id="tkt-tgt"
                type="number"
                step="0.05"
                value={targetPrice}
                disabled={exitLegMode === 'sl_only'}
                onChange={(e) => {
                  setTargetPrice(Number(e.target.value) || 0);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-emerald-700 dark:text-emerald-400 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
          </div>

          {/* Capital Required & % Risk/Reward Summary */}
          <div className="grid grid-cols-3 gap-2 px-3.5 py-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Capital (5x MIS)</div>
              <div className="font-bold text-slate-900 dark:text-white">
                {formatInr(eqMetrics.marginCapital)}
              </div>
              <div className="text-[10px] text-slate-400">
                Full {formatInr(eqMetrics.fullCapital)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Max Loss (SL)</div>
              <div className="font-bold text-red-700 dark:text-red-400">
                -{formatInr(totalRisk)}
              </div>
              <div className="text-[10px] text-red-700/80 dark:text-red-400/90">
                -{formatPct(eqMetrics.lossPctOnMargin)} cap
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Profit (Target)</div>
              <div className="font-bold text-emerald-700 dark:text-emerald-400">
                +{formatInr(eqMetrics.profitAmt)}
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/90">
                +{formatPct(eqMetrics.profitPctOnMargin)} cap
              </div>
            </div>
          </div>

          {mode === 'live' && liveBlockedReason && (
            <div className="px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg">
              {liveBlockedReason}
            </div>
          )}

          {mode === 'live' && !liveBlockedReason && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 cursor-pointer text-xs text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={confirmLive}
                onChange={(e) => setConfirmLive(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-amber-600 shrink-0"
              />
              <span>
                {exitLegMode === 'split_50_50' && qty >= 2 ? (
                  <>
                    I confirm placing <strong>2 real-money {alert.side} orders</strong> on Fyers: <strong className="font-mono">{bookQty} {cleanName}</strong> (SL ₹{slTick.toFixed(2)} + Target ₹{tgtTick.toFixed(2)}) and <strong className="font-mono">{runnerQty} {cleanName}</strong> (SL ₹{slTick.toFixed(2)} only, runner held).
                  </>
                ) : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && qty === 1) ? (
                  <>
                    I confirm placing a real-money <strong>{alert.side}</strong> order for <strong className="font-mono">{qty} × {cleanName}</strong> with SL ₹{slTick.toFixed(2)} only (no Target leg attached).
                  </>
                ) : (
                  <>
                    I confirm placing a real-money <strong>{alert.side}</strong> order for <strong className="font-mono">{qty} × {cleanName}</strong> with SL ₹{slTick.toFixed(2)} and Target ₹{tgtTick.toFixed(2)} (exits 100%).
                  </>
                )}
              </span>
            </label>
          )}

          {error && (
            <div className="px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-lg">
              {successMsg}
            </div>
          )}

          <button
            type="button"
            disabled={submitting || (mode === 'live' && (Boolean(liveBlockedReason) || !confirmLive))}
            onClick={handleSubmit}
            className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition-colors ${
              mode === 'live'
                ? 'bg-amber-600 hover:bg-amber-500'
                : alert.side === 'BUY'
                ? 'bg-emerald-700 hover:bg-emerald-600'
                : 'bg-red-700 hover:bg-red-600'
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {mode === 'live' ? (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Send className="w-4 h-4" aria-hidden="true" />
            )}
            {submitting
              ? mode === 'live'
                ? 'Sending to Fyers…'
                : 'Logging…'
              : mode === 'live'
              ? exitLegMode === 'split_50_50' && qty >= 2
                ? `Place Split 50/50 Live ${alert.side}`
                : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && qty === 1)
                ? `Place SL-Only Live ${alert.side}`
                : `Place Live ${alert.side} (Full 1:2)`
              : `Log Paper ${alert.side} Trade`}
          </button>
        </div>
      </div>
    </div>
  );
}
