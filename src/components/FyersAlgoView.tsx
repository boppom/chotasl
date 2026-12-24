import { useState } from 'react';
import { Check, Copy, RefreshCw, ShieldCheck } from 'lucide-react';
import { BrokerOrderRecord, FyersStatusResponse } from '../types/strategy';

interface FyersAlgoViewProps {
  fyersStatus: FyersStatusResponse | null;
  orders: BrokerOrderRecord[];
  onRefresh: () => void;
}

export function FyersAlgoView({ fyersStatus, orders, onRefresh }: FyersAlgoViewProps) {
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  const apiSnippet = `POST /api/fyers/order
Content-Type: application/json

{
  "ticker": "INFY.NS",
  "side": "SELL",
  "orderType": "STOP_LIMIT",
  "mode": "live",
  "qty": 120,
  "entryPrice": 1554.00,
  "stopLoss": 1562.30,
  "targetPrice": 1537.40
}`;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Fyers API v3 Algo Execution
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Server-side broker proxy keeps credentials strictly in environment secrets—never in browser storage.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh Status
        </button>
      </div>

      {/* Server Credential Checklist */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Server Connection Status
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {fyersStatus?.configured
                  ? `Connected via server secrets (${fyersStatus.clientIdMasked})`
                  : 'Paper mode active. Add Fyers secrets in environment settings to unlock live routing.'}
              </p>
            </div>
            <ShieldCheck
              className={`w-5 h-5 shrink-0 ${
                fyersStatus?.configured
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
              aria-hidden="true"
            />
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {[
              { name: 'FYERS_CLIENT_ID', set: Boolean(fyersStatus?.hasClientId), note: 'App ID (e.g. XXXXXX-100)' },
              { name: 'FYERS_ACCESS_TOKEN', set: Boolean(fyersStatus?.hasAccessToken), note: 'Daily OAuth session token' },
              { name: 'FYERS_SECRET_KEY', set: Boolean(fyersStatus?.hasSecretKey), note: 'Optional for automated token refresh' },
            ].map((env) => (
              <div key={env.name} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {env.name}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{env.note}</div>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold whitespace-nowrap ${
                    env.set
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {env.set ? 'SET' : 'MISSING'}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-2 space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              OAuth Redirect URI (register inside Fyers API Dashboard)
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px]">
              <span className="truncate">{fyersStatus?.redirectUri || '/api/fyers/callback'}</span>
              <button
                type="button"
                onClick={() => copyText('redir', fyersStatus?.redirectUri || '/api/fyers/callback')}
                className="text-blue-700 dark:text-sky-400 shrink-0"
              >
                {copiedId === 'redir' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        {/* Algo Order Endpoint Spec */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Server Execution Endpoint
            </h2>
            <button
              type="button"
              onClick={() => copyText('api-spec', apiSnippet)}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-sky-400 hover:underline"
            >
              {copiedId === 'api-spec' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copiedId === 'api-spec' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Every trade ticket and external webhook can call this validated proxy route. It enforces F&amp;O symbol checks, 15-second duplicate-order protection, and maps directly to Fyers API v3 <span className="font-mono">/api/v3/orders/sync</span>.
          </p>
          <pre className="p-3.5 rounded-xl bg-slate-950 text-sky-300 text-[11px] font-mono overflow-x-auto leading-relaxed">
            {apiSnippet}
          </pre>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Optional Telegram alerts: set <span className="font-mono">TELEGRAM_BOT_TOKEN</span> and <span className="font-mono">TELEGRAM_CHAT_ID</span> in server environment secrets to forward every new lowest-volume signal and live entry automatically.
          </p>
        </div>
      </section>

      {/* Order & Paper Ledger */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Paper &amp; Fyers Order Book ({orders.length})
          </h2>
        </div>

        {orders.length === 0 ? (
          <div className="p-10 text-center rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No orders logged yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Open any signal from Live Scanner or Alerts and tap Review Trade to simulate or submit a Fyers API v3 order.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {orders.map((ord) => {
              const expanded = expandedOrderId === ord.id;
              return (
                <div
                  key={ord.id}
                  className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                      <span
                        className={`font-bold ${
                          ord.side === 'BUY'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {ord.side}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {ord.fyersSymbol}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                        Qty {ord.qty} · ₹{ord.entryPrice.toFixed(2)}
                      </span>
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
                      {ord.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      {ord.brokerOrderId || ord.id} · SL ₹{ord.stopLoss.toFixed(2)} · Tgt ₹{ord.targetPrice.toFixed(2)} · {ord.createdAtIst}
                    </span>
                    <button
                      type="button"
                      onClick={() => setExpandedOrderId(expanded ? null : ord.id)}
                      className="text-blue-700 dark:text-sky-400 font-medium hover:underline"
                    >
                      {expanded ? 'Hide Payload' : 'View Fyers JSON'}
                    </button>
                  </div>

                  {expanded && (
                    <pre className="p-3 rounded-lg bg-slate-950 text-sky-300 text-[11px] font-mono overflow-x-auto">
                      {JSON.stringify(ord.fyersPayload, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
