import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  LogOut,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { copyToClipboard } from '../lib/atmStrike';
import { FyersStatusResponse } from '../types/strategy';

interface FyersConnectCardProps {
  fyersStatus: FyersStatusResponse | null;
  onRefreshStatus: () => Promise<void> | void;
  onConnected?: () => void;
}

interface EgressIpResult {
  ok: boolean;
  ip?: string;
  viaProxy?: boolean;
  configuredStaticIp?: string | null;
  matches?: boolean | null;
  error?: string;
}

export function FyersConnectCard({
  fyersStatus,
  onRefreshStatus,
  onConnected,
}: FyersConnectCardProps) {
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [authMessage, setAuthMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [checkingIp, setCheckingIp] = useState(false);
  const [ipResult, setIpResult] = useState<EgressIpResult | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPopupPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPoll();
        popupRef.current = null;
        setConnecting(false);
        setAuthMessage({
          type: 'success',
          text: 'Fyers account connected for this session. Live Fyers quotes and order routing are ready.',
        });
        void Promise.resolve(onRefreshStatus()).then(() => {
          onConnected?.();
        });
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPoll();
        popupRef.current = null;
        setConnecting(false);
        setAuthMessage({
          type: 'error',
          text: data.error || 'Fyers login could not be completed. Please try again.',
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPoll();
    };
  }, [onConnected, onRefreshStatus, stopPopupPoll]);

  const handleConnect = async () => {
    setAuthMessage(null);
    setConnecting(true);

    // Open popup synchronously on user gesture so browsers do not block it
    const width = 600;
    const height = 720;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    const popup = window.open(
      'about:blank',
      'fyers_oauth_popup',
      `width=${width},height=${height},left=${left},top=${top},noopener=no`
    );

    if (!popup) {
      setConnecting(false);
      setAuthMessage({
        type: 'error',
        text: 'Browser blocked the login popup. Allow popups for this site and click Connect with Fyers again.',
      });
      return;
    }

    popupRef.current = popup;
    try {
      popup.document.write(
        '<!doctype html><html><head><title>Connecting to Fyers…</title></head><body style="font-family:system-ui,sans-serif;padding:32px;color:#0f172a;"><p>Redirecting to Fyers login…</p></body></html>'
      );
      popup.document.close();
    } catch {
      // Ignore document write restrictions
    }

    try {
      const resp = await fetch('/api/fyers/auth/url', { credentials: 'include' });
      const data = (await resp.json()) as { ok?: boolean; url?: string; error?: string };
      if (!resp.ok || !data.url) {
        popup.close();
        popupRef.current = null;
        setConnecting(false);
        setAuthMessage({
          type: 'error',
          text: data.error || 'Could not start Fyers login. Check server environment variables.',
        });
        return;
      }

      popup.location.href = data.url;
      stopPopupPoll();
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          stopPopupPoll();
          popupRef.current = null;
          setConnecting(false);
        }
      }, 600);
    } catch {
      popup.close();
      popupRef.current = null;
      setConnecting(false);
      setAuthMessage({
        type: 'error',
        text: 'Could not reach server endpoint (/api/fyers/auth/url).',
      });
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setAuthMessage(null);
    try {
      const resp = await fetch('/api/fyers/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
      if (!resp.ok) {
        setAuthMessage({
          type: 'error',
          text: 'Could not disconnect session cleanly.',
        });
      } else {
        setAuthMessage({
          type: 'success',
          text: 'Disconnected Fyers session from this browser.',
        });
        await onRefreshStatus();
      }
    } catch {
      setAuthMessage({
        type: 'error',
        text: 'Could not reach server to disconnect Fyers session.',
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const handleCheckIp = async () => {
    setCheckingIp(true);
    setIpResult(null);
    try {
      const resp = await fetch('/api/fyers/egress-ip', { credentials: 'include' });
      const data = (await resp.json()) as EgressIpResult;
      if (!resp.ok) {
        setIpResult({ ok: false, error: data.error || `HTTP ${resp.status}` });
      } else {
        setIpResult(data);
      }
    } catch {
      setIpResult({ ok: false, error: 'Could not reach /api/fyers/egress-ip.' });
    } finally {
      setCheckingIp(false);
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
      note: 'Fyers App ID from myapi.fyers.in/dashboard (ends in -100)',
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
      set: Boolean(fyersStatus?.hasStaticProxy),
      required: false,
      note: 'Required on Vercel for SEBI static IP live orders',
    },
    {
      name: 'FYERS_STATIC_IP',
      set: Boolean(fyersStatus?.staticIpConfigured),
      required: false,
      note: 'Whitelisted static IPv4 for outbound verification',
    },
    {
      name: 'FYERS_ACCESS_TOKEN',
      set: Boolean(fyersStatus?.hasAccessToken),
      required: false,
      note: 'Auto-managed via Connect button (optional manual override)',
    },
  ];

  return (
    <section
      aria-label="Fyers Broker Connection"
      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-5"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isConnected ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
              }`}
              aria-hidden="true"
            />
            <h2 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
              Fyers API v3 Connection
            </h2>
            <span
              className={`text-xs font-medium ${
                isConnected
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {isConnected
                ? fyersStatus?.connectedViaOAuth
                  ? `Connected via OAuth${fyersStatus.fyersId ? ` · ${fyersStatus.fyersId}` : ''}`
                  : 'Connected via Environment Token'
                : 'Not Connected'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            One-click Fyers login refreshes your daily session token automatically in an encrypted HttpOnly cookie. Tokens expire daily around 06:30 IST.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCheckIp}
            disabled={checkingIp}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
          >
            <Globe className="w-3.5 h-3.5" aria-hidden="true" />
            {checkingIp ? 'Checking IP…' : 'Check Outbound IP'}
          </button>

          {fyersStatus?.connectedViaOAuth && (
            <button
              type="button"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg hover:bg-red-100 dark:hover:bg-red-950/70 disabled:opacity-60 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </button>
          )}

          <button
            type="button"
            onClick={handleConnect}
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

      {ipResult && (
        <div
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border text-xs font-mono tabular-nums ${
            ipResult.ok
              ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
          }`}
        >
          {ipResult.ok ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Outbound IP: <strong className="text-slate-900 dark:text-white">{ipResult.ip}</strong>
                </span>
                <span className="text-slate-500 dark:text-slate-400 font-sans">
                  {ipResult.viaProxy ? 'Routed via static proxy' : 'Direct server IP (dynamic on Vercel)'}
                </span>
              </div>
              {ipResult.configuredStaticIp && (
                <span
                  className={
                    ipResult.matches
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold font-sans'
                      : 'text-amber-700 dark:text-amber-400 font-semibold font-sans'
                  }
                >
                  {ipResult.matches
                    ? `Matches ${ipResult.configuredStaticIp}`
                    : `Mismatch vs ${ipResult.configuredStaticIp}`}
                </span>
              )}
            </>
          ) : (
            <span className="font-sans">{ipResult.error}</span>
          )}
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
                and click <strong>Create App</strong> (select Algo Trading App if you want live order placement). Copy the <strong>App ID</strong> into <code className="font-mono">FYERS_CLIENT_ID</code> and the <strong>Secret ID</strong> into <code className="font-mono">FYERS_SECRET_KEY</code>.
              </p>
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                2. Register the Redirect URI
              </div>
              <p>
                Paste the exact Redirect URI shown above into the Fyers app&apos;s Redirect URI field (for Vercel production, use <code className="font-mono">https://&lt;your-domain&gt;/auth/callback</code>). Store the identical value in <code className="font-mono">FYERS_REDIRECT_URI</code>.
              </p>
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                3. Add a True Static IP for Vercel (SEBI Requirement)
              </div>
              <p>
                Vercel serverless functions use rotating IPs, while Fyers live order placement requires one whitelisted static IP (editable once every 7 days in Fyers Dashboard). Pick a static outbound HTTP proxy such as <strong>QuotaGuard Static</strong>, <strong>Fixie</strong>, or a small cloud VPS running a private HTTPS/HTTP proxy, then set <code className="font-mono">FYERS_STATIC_PROXY_URL</code> (e.g. <code className="font-mono">http://user:pass@proxy-host:port</code>) and <code className="font-mono">FYERS_STATIC_IP</code> (the bare IPv4 address). Whitelist that exact IP in your Fyers API app.
              </p>
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">
                4. Save in Vercel, Redeploy &amp; Connect
              </div>
              <p>
                In <strong>Vercel → Project → Settings → Environment Variables</strong>, add all variables above for Production (and Preview if testing), then trigger a <strong>Redeploy</strong>. Once live, open this <strong>Orders</strong> tab, click <strong>Connect with Fyers</strong>, log in, and press <strong>Check Outbound IP</strong> to confirm traffic exits through your whitelisted IP.
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
