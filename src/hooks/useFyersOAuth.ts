import { useCallback, useEffect, useRef, useState } from 'react';

export interface FyersAuthMessage {
  type: 'success' | 'error';
  text: string;
}

interface UseFyersOAuthOptions {
  onRefreshStatus: () => Promise<void> | void;
  onConnected?: () => void;
  onDisconnected?: () => void;
}

export function useFyersOAuth({
  onRefreshStatus,
  onConnected,
  onDisconnected,
}: UseFyersOAuthOptions) {
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [authMessage, setAuthMessage] = useState<FyersAuthMessage | null>(null);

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
          text: 'Fyers connected. Live Fyers 5m candles and option chain quotes are now active.',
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

  const connect = useCallback(async () => {
    setAuthMessage(null);
    setConnecting(true);

    // Open popup synchronously inside user click so browsers don't block it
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
        text: 'Browser blocked the login popup. Allow popups for this site and try again.',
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
  }, [stopPopupPoll]);

  const disconnect = useCallback(async () => {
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
          text: 'Disconnected Fyers session. Switched back to yfinance fallback.',
        });
        await onRefreshStatus();
        onDisconnected?.();
      }
    } catch {
      setAuthMessage({
        type: 'error',
        text: 'Could not reach server to disconnect Fyers session.',
      });
    } finally {
      setDisconnecting(false);
    }
  }, [onDisconnected, onRefreshStatus]);

  const clearMessage = useCallback(() => setAuthMessage(null), []);

  return {
    connecting,
    disconnecting,
    authMessage,
    connect,
    disconnect,
    clearMessage,
  };
}
