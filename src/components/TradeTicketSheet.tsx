import { useEffect, useState } from 'react';
import { Send, X } from 'lucide-react';
import { cleanTickerName } from '../lib/atmStrike';
import { formatInr, formatPct, getEquityCapitalMetrics } from '../lib/optionPricing';
import { BrokerOrderRecord, TradeAlert } from '../types/strategy';
import { CopyAtmBar } from './CopyAtmBar';

interface TradeTicketSheetProps {
  alert: TradeAlert | null;
  onClose: () => void;
  onOrderSubmitted: (order: BrokerOrderRecord) => void;
}

export function TradeTicketSheet({
  alert,
  onClose,
  onOrderSubmitted,
}: TradeTicketSheetProps) {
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
      alert.triggerPrice && alert.triggerPrice > 0 ? Number(alert.triggerPrice.toFixed(2)) : 0;
    const baseSl =
      alert.stopLoss && alert.stopLoss > 0
        ? Number(alert.stopLoss.toFixed(2))
        : baseEntry > 0
        ? Number((alert.side === 'BUY' ? baseEntry * 0.995 : baseEntry * 1.005).toFixed(2))
        : 0;
    const slDist = baseEntry > 0 && baseSl > 0 ? Math.abs(baseEntry - baseSl) : 0;
    const baseTarget =
      alert.targetPrice && alert.targetPrice > 0
        ? Number(alert.targetPrice.toFixed(2))
        : baseEntry > 0 && slDist > 0
        ? Number(
            (alert.side === 'BUY'
              ? baseEntry + slDist * 2
              : Math.max(0.05, baseEntry - slDist * 2)
            ).toFixed(2)
          )
        : 0;

    setOrderType(alert.kind === 'ENTRY_TRIGGERED' ? 'MARKET' : 'STOP_LIMIT');
    setQty(Math.max(1, alert.quantity ?? (slDist > 0 ? Math.floor(1000 / slDist) : 1)));
    setEntryPrice(baseEntry);
    setStopLoss(baseSl);
    setTargetPrice(baseTarget);
    setError(null);
    setSuccessMsg(null);
  }, [alert]);

  if (!alert) return null;

  const slPoints = Math.abs(entryPrice - stopLoss);
  const totalRisk = slPoints * qty;
  const cleanName = cleanTickerName(alert.ticker);
  const eqMetrics = getEquityCapitalMetrics(entryPrice || 1, stopLoss || 1, targetPrice || 1, qty);

  const handleSubmit = async () => {
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      setError('Please enter a valid positive Entry price.');
      return;
    }

    const safeSl =
      Number.isFinite(stopLoss) && stopLoss > 0
        ? stopLoss
        : Number((alert.side === 'BUY' ? entryPrice * 0.995 : entryPrice * 1.005).toFixed(2));
    const safeDist = Math.abs(entryPrice - safeSl);
    const safeTarget =
      Number.isFinite(targetPrice) && targetPrice > 0
        ? targetPrice
        : Number(
            (alert.side === 'BUY'
              ? entryPrice + safeDist * 2
              : Math.max(0.05, entryPrice - safeDist * 2)
            ).toFixed(2)
          );

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const resp = await fetch('/api/fyers/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: alert.ticker,
          side: alert.side,
          orderType,
          mode: 'paper',
          qty: Math.max(1, Math.round(qty)),
          entryPrice,
          stopLoss: safeSl,
          targetPrice: safeTarget,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        order?: BrokerOrderRecord;
      };
      if (!resp.ok || !json.order) {
        setError(json.error || 'Could not record paper trade.');
        return;
      }
      setStopLoss(safeSl);
      setTargetPrice(safeTarget);
      onOrderSubmitted(json.order);
      setSuccessMsg(`Paper trade ${json.order.brokerOrderId} logged cleanly.`);
    } catch {
      setError('Network error logging paper trade.');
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
            aria-label="Close paper trade ticket"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Quick Broker Copy Section */}
          <div className="space-y-1.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Quick copy for broker
            </div>
            <CopyAtmBar ticker={alert.ticker} price={entryPrice} bias={alert.bias} />
          </div>

          {/* Order Type */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Order Type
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
                onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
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
                onChange={(e) => setEntryPrice(Number(e.target.value) || 0)}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="tkt-sl" className="block text-xs text-slate-500 dark:text-slate-400">
                Stop Loss
              </label>
              <input
                id="tkt-sl"
                type="number"
                step="0.05"
                value={stopLoss}
                onChange={(e) => setStopLoss(Number(e.target.value) || 0)}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-red-700 dark:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="tkt-tgt" className="block text-xs text-slate-500 dark:text-slate-400">
                1:2 Target (50% Book)
              </label>
              <input
                id="tkt-tgt"
                type="number"
                step="0.05"
                value={targetPrice}
                onChange={(e) => setTargetPrice(Number(e.target.value) || 0)}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-emerald-700 dark:text-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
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
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Profit (1:2 Tgt)</div>
              <div className="font-bold text-emerald-700 dark:text-emerald-400">
                +{formatInr(eqMetrics.profitAmt)}
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/90">
                +{formatPct(eqMetrics.profitPctOnMargin)} cap
              </div>
            </div>
          </div>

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
            disabled={submitting}
            onClick={handleSubmit}
            className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition-colors ${
              alert.side === 'BUY'
                ? 'bg-emerald-700 hover:bg-emerald-600'
                : 'bg-red-700 hover:bg-red-600'
            } disabled:opacity-60`}
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            {submitting ? 'Logging...' : `Log Paper ${alert.side} Trade`}
          </button>
        </div>
      </div>
    </div>
  );
}
