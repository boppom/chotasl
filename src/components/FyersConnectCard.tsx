import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Link2,
  LogOut,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { copyToClipboard } from '../lib/atmStrike';
import { FyersAuthMessage } from '../hooks/useFyersOAuth';
import { FyersStatusResponse } from '../types/strategy';

interface FyersConnectCardProps {
  fyersStatus: FyersStatusResponse | null;
  connecting: boolean;
  disconnecting: boolean;
  authMessage: FyersAuthMessage | null;
  onConnect: () => void;
  onDisconnect: () => void;
}

interface EgressCheckState {
  status: 'idle' | 'checking' | 'verified' | 'mismatch' | 'proxy_on' | 'direct' | 'error';
  message?: string;
}

export function FyersConnectCard({
  fyersStatus,
  connecting,
  disconnecting,
  authMessage,
  onConnect,
  onDisconnect,
}: FyersConnectCardProps) {
  const [copiedUri, setCopiedUri] = useState(false);
  const [ipCheck, setIpCheck] = useState<EgressCheckState>({ status: 'idle' });
  const [showGuide, setShowGuide] = useState(false);

  const handleVerifyStaticIp = async () => {
    setIpCheck({ status: 'checking' });
    try {
      const resp = await fetch('/api/fyers/egress-ip', { credentials: 'include' });
      const data = (await resp.json()) as {
        ok?: boolean;
        viaProxy?: boolean;
        matches?: boolean | null;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setIpCheck({
          status: 'error',
          message: data.error || 'Could not verify proxy route.',
        });
        return;
      }
      if (!data.viaProxy) {
        setIpCheck({ status: 'direct' });
      } else if (data.matches === true) {
        setIpCheck({ status: 'verified' });
      } else if (data.matches === false) {
        setIpCheck({ status: 'mismatch' });
      } else {
        setIpCheck({ status: 'proxy_on' });
      }
    } catch {
      setIpCheck({ status: 'error', message: 'Network check failed.' });
    }
  };

  const liveRedirectUri =
    fyersStatus?.redirectUri || `${window.location.origin}/auth/callback`;

  const handleCopyRedirectUri = async () => {
    await copyToClipboard(liveRedirectUri);
    setCopiedUri(true);
    window.setTimeout(() => setCopiedUri(false), 1600);
  };

  const isConnected = Boolean(fyersStatus?.configured);
  const staticIpActive = Boolean(fyersStatus?.hasStaticProxy);

  const staticIpLabel =
    ipCheck.status === 'checking'
      ? 'Checking…'
      : ipCheck.status === 'verified'
      ? 'Outbound IP: On (Verified)'
      : ipCheck.status === 'mismatch'
      ? 'Outbound IP: Mismatch'
      : ipCheck.status === 'error'
      ? 'Outbound IP: Error'
      : ipCheck.status === 'proxy_on'
      ? 'Outbound IP: On (Proxy)'
      : ipCheck.status === 'direct'
      ? 'Outbound IP: Off (Direct)'
      : staticIpActive
      ? 'Outbound IP: On'
      : 'Outbound IP: Off';

  const staticIpDotClass =
    ipCheck.status === 'mismatch' || ipCheck.status === 'error'
      ? 'bg-amber-500'
      : ipCheck.status === 'verified' || ipCheck.status === 'proxy_on' || (ipCheck.status === 'idle' && staticIpActive)
      ? 'bg-emerald-500'
      : 'bg-slate-400 dark:bg-slate-600';

  const staticIpTextClass =
    ipCheck.status === 'mismatch' || ipCheck.status === 'error'
      ? 'text-amber-700 dark:text-amber-400'
      : ipCheck.status === 'verified' || ipCheck.status === 'proxy_on' || (ipCheck.status === 'idle' && staticIpActive)
      ? 'text-emerald-700 dark:text-emerald-400'
      : 'text-slate-500 dark:text-slate-400';

  const envItems: {
    name: string;
    set: boolean;
    required: boolean;
    note: string;
  }[] = [
    {
      name: 'FYERS_CLIENT_ID',
      set: Boolean(fyersStatus?.hasClientId),
      required: true,
      note: 'Fyers App ID from myapi.fyers.in/dashboard',
    },
    {
      name: 'FYERS_SECRET_KEY',
      set: Boolean(fyersStatus?.hasSecretKey),
      required: true,
      note: 'Fyers App Secret from same dashboard app',
    },
    {
      name: 'FYERS_REDIRECT_URI',
      set: Boolean(fyersStatus?.hasRedirectUriEnv),
      required: true,
      note: 'Exact callback URL registered in your Fyers app',
    },
    {
      name: 'FYERS_STATIC_PROXY_URL',
      set: staticIpActive,
      required: false,
      note: 'Static proxy route kept private on the server',
    },
    {
      name: 'FYERS_STATIC_IP',
      set: Boolean(fyersStatus?.hasStaticIp),
      required: false,
      note: 'Whitelisted static IP (masked from browser UI)',
    },
    {
      name: 'FYERS_ACCESS_TOKEN',
      set: Boolean(fyersStatus?.hasAccessToken),
      required: false,
      note: 'Auto-managed via Connect button (optional override)',
    },
  ];

  return (
    <section
      aria-label="Fyers Broker Connection"
      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  isConnected ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
                }`}
                aria-hidden="true"
              />
              <h2 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
                Fyers API v3 Connection
              </h2>
            </span>

            <span
              className={`text-xs font-medium ${
                isConnected
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {isConnected
                ? fyersStatus?.connectedViaOAuth
                  ? `Connected${fyersStatus.fyersId ? ` · ${fyersStatus.fyersId}` : ''}`
                  : 'Connected (ENV Token)'
                : 'Not Connected'}
            </span>

            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              |
            </span>

            {/* Quiet on/off static IP signal — never flashes the raw IP address */}
            <button
              type="button"
              onClick={() => void handleVerifyStaticIp()}
              disabled={ipCheck.status === 'checking'}
              title="Quietly verify whether server requests route through your whitelisted static proxy (IP stays hidden)"
              className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline underline-offset-2 disabled:opacity-60"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${staticIpDotClass}`}
                aria-hidden="true"
              />
              <span className={staticIpTextClass}>{staticIpLabel}</span>
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Connect directly from the top-right header bar anytime. Session tokens live in an encrypted HttpOnly cookie and reset daily around 06:30 IST.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {fyersStatus?.connectedViaOAuth && (
            <button
              type="button"
              onClick={onDisconnect}
              disabled={disconnecting}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg hover:bg-red-100 dark:hover:bg-red-950/70 disabled:opacity-60 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </button>
          )}

          <button
            type="button"
            onClick={onConnect}
            disabled={connecting}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-4 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-600 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg disabled:opacity-60 whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
            {connecting
              ? 'Waiting for Fyers…'
              : fyersStatus?.connectedViaOAuth
              ? 'Reconnect Fyers'
              : 'Connect with Fyers'}
          </button>
        </div>
      </div>

      {authMessage && (
        <div
          role="status"
          className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs ${
            authMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
          }`}
        >
          {authMessage.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <XCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{authMessage.text}</span>
        </div>
      )}

      {ipCheck.status === 'error' && ipCheck.message && (
        <div className="p-3 rounded-xl border text-xs bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300">
          {ipCheck.message}
        </div>
      )}

      {/* Callback URL to whitelist in Fyers Dashboard */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800">
        <div className="min-w-0 space-y-0.5">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Redirect URI (paste this exact URL in Fyers API App Settings)
          </div>
          <div className="text-xs font-mono text-slate-900 dark:text-slate-100 truncate">
            {liveRedirectUri}
          </div>
        </div>
        <button
          type="button"
          onClick={handleCopyRedirectUri}
          className="min-h-[36px] shrink-0 inline-flex items-center justify-center gap-1.5 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          {copiedUri ? (
            <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
          ) : (
            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {copiedUri ? 'Copied URI' : 'Copy URI'}
        </button>
      </div>

      {/* Live Server ENV Status Grid */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Server Environment Checklist
          </h3>
          {fyersStatus?.clientIdMasked && (
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              App: {fyersStatus.clientIdMasked}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          {envItems.map((item) => (
            <div key={item.name} className="space-y-0.5 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {item.name}
                </span>
                <span
                  className={`text-[11px] font-mono font-semibold shrink-0 ${
                    item.set
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : item.required
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {item.set ? 'SET' : item.required ? 'MISSING' : 'OPTIONAL'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                {item.note}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Expandable Step-by-Step Guide */}
      <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          className="min-h-[40px] w-full flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-sky-400"
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-sky-400" aria-hidden="true" />
            Step-by-Step Setup: Fyers API, Static IP Proxy &amp; Vercel
          </span>
          {showGuide ? (
            <ChevronUp className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          )}
        </button>

        {showGuide && (
          <div className="mt-3 space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                1. Create your Fyers API v3 App
              </div>
              <p>
                Sign in at{' '}
                <a
                  href="https://myapi.fyers.in/dashboard"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-sky-400 underline underline-offset-2"
                >
                  myapi.fyers.in/dashboard
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>{' '}
                and click <strong>Create App</strong>. Copy your <strong>App ID</strong> into <code className="font-mono">FYERS_CLIENT_ID</code> and <strong>Secret ID</strong> into <code className="font-mono">FYERS_SECRET_KEY</code>.
              </p>
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                2. Register the exact Redirect URI
              </div>
              <p>
                Paste the Redirect URI shown above into the Fyers app settings and store the identical value in <code className="font-mono">FYERS_REDIRECT_URI</code> (no trailing slash).
              </p>
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                3. Route live orders through your Static IP
              </div>
              <p>
                Fyers order APIs require one whitelisted static IP (editable once every 7 days). Keep <code className="font-mono">FYERS_STATIC_PROXY_URL</code> and <code className="font-mono">FYERS_STATIC_IP</code> strictly in server environment variables. Click the quiet <strong>Outbound IP</strong> status indicator above anytime to confirm the proxy route without displaying your IP address.
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
