import { useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { cleanTickerName, copyToClipboard } from '../lib/atmStrike';
import { formatInr, formatPct, getEquityCapitalMetrics } from '../lib/optionPricing';
import { FyersAuthMessage } from '../hooks/useFyersOAuth';
import { BrokerOrderRecord, FyersStatusResponse } from '../types/strategy';
import { FyersConnectCard } from './FyersConnectCard';

interface OrdersLedgerViewProps {
  orders: BrokerOrderRecord[];
  onRefresh: () => void;
  fyersStatus: FyersStatusResponse | null;
  fyersConnecting: boolean;
  fyersDisconnecting: boolean;
  fyersAuthMessage: FyersAuthMessage | null;
  onConnectFyers: () => void;
  onDisconnectFyers: () => void;
}

export function OrdersLedgerView({
  orders,
  onRefresh,
  fyersStatus,
  fyersConnecting,
  fyersDisconnecting,
  fyersAuthMessage,
  onConnectFyers,
  onDisconnectFyers,
}: OrdersLedgerViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopySymbol = async (id: string, ticker: string) => {
    await copyToClipboard(cleanTickerName(ticker));
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1400);
  };

  return (
    <div className="space-y-6">
      <FyersConnectCard
        fyersStatus={fyersStatus}
        connecting={fyersConnecting}
        disconnecting={fyersDisconnecting}
        authMessage={fyersAuthMessage}
        onConnect={onConnectFyers}
        onDisconnect={onDisconnectFyers}
      />

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Trade Book (Paper &amp; Live)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track paper and live Fyers entries, stop losses, 1:2 targets, and copy symbols directly to your broker.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {orders.length === 0 ? (
        <div className="p-10 text-center rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            No trades logged yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tap Paper Trade or Fyers Live Trade on any signal from Live Scanner or Alerts to review Entry, SL, 1:2 Target, and Quantity.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((ord) => {
            const isOpt = ord.instrument === 'OPTION';
            const clean = cleanTickerName(ord.ticker);
            const displayLabel = isOpt ? ord.contractLabel || ord.fyersSymbol : clean;
            const m = getEquityCapitalMetrics(ord.entryPrice, ord.stopLoss, ord.targetPrice, ord.qty);
            const capAmt = isOpt ? ord.entryPrice * ord.qty : m.marginCapital;
            const lossPct = capAmt > 0 ? (m.lossAmt / capAmt) * 100 : 0;
            const profitPct = capAmt > 0 ? (m.profitAmt / capAmt) * 100 : 0;
            return (
              <div
                key={ord.id}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                    <span
                      className={`font-bold ${
                        ord.mode === 'live'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {ord.mode === 'live' ? 'LIVE' : 'PAPER'}
                    </span>
                    {ord.autoTrade && (
                      <span className="font-bold text-indigo-700 dark:text-indigo-400">
                        AUTO
                      </span>
                    )}
                    {isOpt && (
                      <span className="font-bold text-blue-700 dark:text-sky-400">
                        OPT
                      </span>
                    )}
                    <span
                      className={`font-bold ${
                        ord.side === 'BUY'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {isOpt && ord.optionType ? `BUY ${ord.optionType}` : ord.side}
                    </span>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      {displayLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopySymbol(ord.id, isOpt ? displayLabel : ord.ticker)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {copiedId === ord.id ? (
                        <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      {copiedId === ord.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      ord.status === 'FYERS_SUBMITTED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : ord.status === 'FYERS_FAILED'
                        ? 'text-red-700 dark:text-red-400'
                        : 'text-blue-700 dark:text-sky-400'
                    }`}
                  >
                    {ord.brokerOrderId || ord.id}
                    {ord.status === 'FYERS_SUBMITTED'
                      ? ' · SUBMITTED'
                      : ord.status === 'FYERS_FAILED'
                      ? ' · REJECTED'
                      : ''}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs font-mono tabular-nums">
                  <div>
                    <div className="text-[10px] text-slate-400">{isOpt ? 'Premium Entry' : 'Entry'}</div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      ₹{ord.entryPrice.toFixed(2)}
                    </div>
                    {isOpt && ord.expiryDate && (
                      <div className="text-[10px] text-slate-400">Exp {ord.expiryDate}</div>
                    )}
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">{isOpt ? 'Capital (Prem)' : 'Capital (5x)'}</div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {formatInr(capAmt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">
                      SL Leg{ord.slPoints ? ` (${ord.slPoints.toFixed(2)} pts)` : ''}
                    </div>
                    <div className="font-semibold text-red-700 dark:text-red-400">
                      ₹{ord.stopLoss.toFixed(2)}
                    </div>
                    <div className="text-[10px] text-red-700/80 dark:text-red-400/80">
                      -{formatInr(m.lossAmt)} (-{formatPct(lossPct)})
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">
                      Target Leg{ord.tpPoints && ord.tpPoints > 0 ? ` (${ord.tpPoints.toFixed(2)} pts)` : ''}
                    </div>
                    <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                      {ord.exitLegMode === 'sl_only' ? 'Manual' : `₹${ord.targetPrice.toFixed(2)}`}
                    </div>
                    <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80">
                      {ord.exitLegMode === 'split_50_50'
                        ? '50/50 Split'
                        : ord.exitLegMode === 'sl_only'
                        ? 'Hold Runner'
                        : `+${formatInr(m.profitAmt)} (+${formatPct(profitPct)})`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Qty</div>
                    <div className="font-semibold text-slate-900 dark:text-white">{ord.qty}</div>
                    {isOpt && ord.lots && ord.lotSize && (
                      <div className="text-[10px] text-slate-400">
                        {ord.lots}L × {ord.lotSize}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Risk / Reward</div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300">
                      -{formatPct(lossPct)} / +{formatPct(profitPct)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono">
                    {ord.orderType === 'STOP_LIMIT' ? 'SL-Limit' : ord.orderType} · {ord.fyersSymbol} · {ord.createdAtIst}
                  </span>
                  {ord.brokerMessage && (
                    <span
                      className={
                        ord.status === 'FYERS_FAILED' ? 'text-red-700 dark:text-red-400' : ''
                      }
                    >
                      {ord.brokerMessage}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
