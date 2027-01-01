import { useMemo, useState } from 'react';
import { CheckCircle2, Clock, Send, Trash2, AlertTriangle } from 'lucide-react';
import {
  cleanTickerName,
  formatFyersOptionSymbol,
} from '../lib/atmStrike';
import {
  estimateOptionSignalBreakdown,
  formatInr,
  formatPct,
} from '../lib/optionPricing';
import {
  BrokerOrderRecord,
  LiveScanResponse,
  TradeAlert,
  TradeSnapshot,
} from '../types/strategy';

interface PreparedLimitOrdersPanelProps {
  scan: LiveScanResponse | null;
  orders: BrokerOrderRecord[];
  defaultLots: number;
  onOpenTradeTicket: (alert: TradeAlert, mode?: 'paper' | 'live') => void;
  onInspectStock: (ticker: string) => void;
  onReleaseOrder: (order: BrokerOrderRecord, reason: string) => Promise<void>;
}

function buildAlertFromSnapshot(
  snap: TradeSnapshot,
  scan: LiveScanResponse
): TradeAlert | null {
  const sig = snap.activeSignal;
  if (!sig) return null;
  const side: 'BUY' | 'SELL' = scan.bias === 'SHORT' ? 'SELL' : 'BUY';
  return {
    id: `STAGED-${snap.ticker}-${sig.candleTime}`,
    kind: 'LOWEST_VOL_SIGNAL',
    ticker: snap.ticker,
    segment: snap.segment ?? 'FNO',
    sectorName: snap.sectorName ?? scan.selectedSector,
    fyersSymbol: `NSE:${cleanTickerName(snap.ticker)}-EQ`,
    bias: scan.bias,
    side,
    time: sig.candleTime,
    sessionDate: scan.sessionDate,
    title: `${cleanTickerName(snap.ticker)} Alert Candle (${sig.candleTime})`,
    message: `Prepared SL-Limit order at ₹${sig.triggerPrice.toFixed(2)} trigger · SL ₹${sig.stopLoss.toFixed(2)} · 1:2 Tgt ₹${sig.targetPrice.toFixed(2)}.`,
    candleVolume: sig.candleVolume,
    prevLowestVolume: sig.prevDayLowestVolume,
    triggerPrice: sig.triggerPrice,
    currentSpot: snap.currentPrice > 0 ? Number(snap.currentPrice.toFixed(2)) : undefined,
    stopLoss: sig.stopLoss,
    slPoints: sig.slPoints,
    targetPrice: sig.targetPrice,
    quantity: sig.quantity,
    isLiveActionable: true,
  };
}

export function PreparedLimitOrdersPanel({
  scan,
  orders,
  defaultLots,
  onOpenTradeTicket,
  onInspectStock,
  onReleaseOrder,
}: PreparedLimitOrdersPanelProps) {
  const [releasingId, setReleasingId] = useState<string | null>(null);

  const safeLots = Math.max(1, Math.min(50, Math.round(defaultLots || 1)));

  // Active F&O alert candles waiting for breakout (PENDING TRIGGER)
  const pendingSetups = useMemo(() => {
    if (!scan) return [];
    return scan.snapshots.filter(
      (s) =>
        (s.segment ?? 'FNO') === 'FNO' &&
        s.status === 'PENDING TRIGGER' &&
        s.activeSignal !== null
    );
  }, [scan]);

  // Active alert-candle orders currently sitting in the ledger (not cancelled/failed)
  const activeAlertOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.sourceKind === 'ALERT_CANDLE' &&
          (o.status === 'PAPER_PLACED' || o.status === 'FYERS_SUBMITTED')
      ),
    [orders]
  );

  // Detect any active alert-candle order whose candle failed, trailed to a newer candle, or flipped opposite Live A/D
  const staleAlertOrders = useMemo(() => {
    if (!scan) return [];
    const byTicker = new Map(scan.snapshots.map((s) => [s.ticker, s]));
    return activeAlertOrders
      .map((ord) => {
        const snap = byTicker.get(ord.ticker);
        const orderBiasSide = ord.optionType === 'PE' ? 'SHORT' : 'LONG';
        if (scan.bias !== 'NEUTRAL' && scan.bias !== orderBiasSide) {
          return {
            order: ord,
            reason: `Live A/D flipped to ${scan.bias} — cancel pending ${ord.optionType ?? ''} order.`,
          };
        }
        if (!snap) {
          return {
            order: ord,
            reason: 'Stock rotated out of active scan — verify or release order.',
          };
        }
        if (snap.status === 'TRIGGERED' || snap.status === '1:2 BOOKED') {
          return null; // Already triggered — keep active!
        }
        if (snap.status !== 'PENDING TRIGGER' || !snap.activeSignal) {
          return {
            order: ord,
            reason: `Alert candle no longer active (${snap.status}) — release to free capital.`,
          };
        }
        if (
          ord.signalCandleTime &&
          snap.activeSignal.candleTime !== ord.signalCandleTime
        ) {
          return {
            order: ord,
            reason: `Trailed to new alert candle (${snap.activeSignal.candleTime} IST) — release old ${ord.signalCandleTime} order.`,
          };
        }
        return null;
      })
      .filter((x): x is { order: BrokerOrderRecord; reason: string } => x !== null);
  }, [scan, activeAlertOrders]);

  const handleRelease = async (ord: BrokerOrderRecord, reason: string) => {
    setReleasingId(ord.id);
    try {
      await onReleaseOrder(ord, reason);
    } finally {
      setReleasingId(null);
    }
  };

  if (!scan) {
    return null;
  }

  return (
    <section
      aria-label="Prepared Alert-Candle Limit Orders"
      className="rounded-2xl border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/40 dark:bg-indigo-950/20 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-indigo-200/70 dark:border-indigo-900/60 flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs font-bold text-indigo-950 dark:text-indigo-200">
            <Clock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span>Prepared Limit Orders (Alert Candles)</span>
            <span className="font-mono text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
              {pendingSetups.length} ready
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Pre-calculated capital, SL &amp; 1:2 Target before breakout. Failed or replaced alert candles are flagged and released automatically when Auto-Trade is playing.
          </p>
        </div>
      </div>

      {pendingSetups.length === 0 && staleAlertOrders.length === 0 && (
        <div className="px-4 py-4 text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
          <span>
            {scan.isMarketOpen
              ? 'No F&O alert candles waiting for breakout right now. As soon as a post-09:30 lowest-volume opposite-color candle forms, its ready-to-push SL-Limit card appears here.'
              : 'Market is closed — no pending F&O alert candles right now. During 09:30–15:15 IST, every new alert candle stages here with capital, SL & 1:2 target ready to push.'}
          </span>
        </div>
      )}

      {/* Flagged Pending Orders Whose Alert Candle Failed / Replaced */}
      {staleAlertOrders.length > 0 && (
        <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900/60 space-y-2">
          {staleAlertOrders.map(({ order, reason }) => (
            <div
              key={order.id}
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-start gap-2 min-w-0 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <span className="font-mono font-bold">
                    {order.contractLabel || order.fyersSymbol}
                  </span>{' '}
                  <span className="text-[11px]">({order.mode.toUpperCase()}) — {reason}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={releasingId === order.id}
                onClick={() => void handleRelease(order, reason)}
                className="min-h-[34px] inline-flex items-center gap-1 px-3 rounded-lg text-[11px] font-semibold bg-amber-600 hover:bg-amber-500 text-white disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                {releasingId === order.id ? 'Releasing…' : 'Release Order'}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Prepared Cards for Active Alert Candles */}
      {pendingSetups.length > 0 && (
        <div className="p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-2 gap-3">
        {pendingSetups.map((snap) => {
          const sig = snap.activeSignal!;
          const alert = buildAlertFromSnapshot(snap, scan);
          if (!alert) return null;
          const opt = estimateOptionSignalBreakdown({
            ticker: snap.ticker,
            spotEntry: sig.triggerPrice,
            spotSl: sig.stopLoss,
            spotTarget: sig.targetPrice,
            bias: scan.bias === 'SHORT' ? 'SHORT' : 'LONG',
            lots: safeLots,
          });
          if (!opt) return null;
          const optType = scan.bias === 'SHORT' ? 'PE' : 'CE';
          const fyersContract = formatFyersOptionSymbol(
            snap.ticker,
            opt.strike,
            optType
          );
          const matchingOrder = activeAlertOrders.find(
            (o) =>
              o.ticker === snap.ticker &&
              (!o.signalCandleTime || o.signalCandleTime === sig.candleTime)
          );

          const alreadyCrossed =
            snap.currentPrice > 0 &&
            (scan.bias === 'SHORT'
              ? snap.currentPrice <= sig.triggerPrice
              : snap.currentPrice >= sig.triggerPrice);

          return (
            <div
              key={`${snap.ticker}-${sig.candleTime}`}
              className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-900/60 space-y-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => onInspectStock(snap.ticker)}
                    className="text-left text-sm font-bold font-mono text-slate-900 dark:text-white hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
                  >
                    {opt.contractLabel}{' '}
                    <span
                      className={
                        optType === 'CE'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }
                    >
                      BUY {optType}
                    </span>
                  </button>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {fyersContract} · Candle {sig.candleTime} IST · {safeLots}L ({opt.totalQty} qty)
                  </div>
                </div>

                {matchingOrder ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono font-bold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    {matchingOrder.mode === 'live' ? 'LIVE PENDING' : 'PAPER PENDING'}
                  </span>
                ) : alreadyCrossed ? (
                  <span className="text-[11px] font-mono font-semibold text-amber-700 dark:text-amber-400">
                    LIMIT + SLIP READY
                  </span>
                ) : (
                  <span className="text-[11px] font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                    SL-LIMIT READY
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-400">
                    {alreadyCrossed ? 'Entry (Spot Crossed)' : 'Trigger (Est. Opt)'}
                  </div>
                  <div className="font-bold text-slate-900 dark:text-white">
                    ₹{opt.entryPremium.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Trig ₹{sig.triggerPrice.toFixed(2)}
                    {snap.currentPrice > 0 ? ` · LTP ₹${snap.currentPrice.toFixed(2)}` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Capital Required</div>
                  <div className="font-bold text-indigo-700 dark:text-indigo-300">
                    {formatInr(opt.capitalRequired)}
                  </div>
                  <div className="text-[10px] text-slate-500">Exp {opt.expiryDate}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Stop Loss</div>
                  <div className="font-bold text-red-700 dark:text-red-400">
                    ₹{opt.slPremium.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-red-700/80 dark:text-red-400/80">
                    -{formatInr(opt.slValue)} (-{formatPct(opt.slPct)})
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">1:2 Target</div>
                  <div className="font-bold text-emerald-700 dark:text-emerald-400">
                    ₹{opt.target2Premium.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80">
                    +{formatInr(opt.target2Value)} (+{formatPct(opt.target2Pct)})
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {matchingOrder ? (
                  <button
                    type="button"
                    disabled={releasingId === matchingOrder.id}
                    onClick={() =>
                      void handleRelease(
                        matchingOrder,
                        'Released manually from Prepared Orders panel.'
                      )
                    }
                    className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold text-amber-800 dark:text-amber-200 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:hover:bg-amber-900/60 border border-amber-300 dark:border-amber-800 rounded-lg disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    {releasingId === matchingOrder.id ? 'Releasing…' : 'Release Pending Order'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenTradeTicket(alert, 'paper')}
                      className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      Push Paper Limit
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenTradeTicket(alert, 'live')}
                      className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 rounded-lg"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      Push Fyers Limit
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
        </div>
      )}
    </section>
  );
}
