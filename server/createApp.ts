import express, { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import {
  FYERS_SESSION_COOKIE_NAME,
  FYERS_STATE_COOKIE_NAME,
  FYERS_TOKEN_COOKIE_NAME,
  consumeFyersOAuthState,
  createFyersOAuthState,
  deleteFyersSessionToken,
  fyersFetch,
  getFyersRedirectUri,
  getFyersSessionEntry,
  getValidatedStaticProxyUrl,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveFyersSessionToken,
  sealFyersTokenCookie,
  sha256Hex,
  unsealFyersTokenCookie,
} from './oauthHelpers.js';
import {
  ALL_ALLOWED_BREADTH_SYMBOLS,
  ALL_ALLOWED_INDEX_SYMBOLS,
  ALL_ALLOWED_STOCK_SYMBOLS,
  NIFTY_50_BREADTH_SYMBOLS,
  SECTOR_DEFINITIONS,
  getIstNowParts,
  getStockSegment,
  toFyersSymbol,
} from '../src/lib/nseUniverse.js';
import {
  type MultiDayIndexSeries,
  type MultiDaySymbolSeries,
  runHistoricalBacktest,
} from '../src/lib/backtestEngine.js';
import {
  cleanTickerName,
  countTradingDaysToExpiry,
  EXPIRY_ROLLOVER_TRADING_DAYS,
  formatFyersOptionSymbol,
  formatOptionCopyText,
  getIstTodayUtcMs,
} from '../src/lib/atmStrike.js';
import { lookupLiveOptionContract, getLiveUnderlyingExpiryMeta, resolveStrikeChoicesFromMeta } from './fyersMaster.js';
import { registerNiftyRoutes } from './niftyMarketData.js';
import { registerHourlyScannerRoutes } from './hourlyScannerRoutes.js';
import { registerBearishFuturesRoutes } from './bearishFuturesRoutes.js';
import { estimateBlackScholesOption, getEstimatedLotSize, getNextMonthlyExpiry } from '../src/lib/optionPricing.js';
import { evaluateStockReplay } from '../src/lib/replayEngine.js';
import {
  type AlertKind,
  type BacktestTimeframe,
  type BiasMode,
  type BreadthShiftStatus,
  type BreadthStockItem,
  type BrokerOrderRecord,
  type Candle,
  DEFAULT_CONFIG,
  type ExitMode,
  type LiveScanResponse,
  type MarketBias,
  type MarketBreadth,
  type MarketDirectionLabel,
  type SectorInfo,
  type StockFixture,
  type StrategyConfig,
  type TradeAlert,
  type TradeSnapshot,
} from '../src/types/strategy.js';


const YAHOO_CHART_HOSTS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];
const FYERS_API_HOST = 'https://api-t1.fyers.in';

interface RawSessionSeries {
  symbol: string;
  sessionDate: string;
  prevClose: number;
  pctChangeAt0925: number;
  latestClose: number;
  latestPctChange: number;
  candles: Candle[];
}

interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const seriesCache = new Map<string, CacheEntry<RawSessionSeries>>();
const scanCache = new Map<string, CacheEntry<LiveScanResponse>>();
const orderLedger: BrokerOrderRecord[] = [];
const sentTelegramAlerts = new Set<string>();
const recentOrderFingerprints = new Map<string, number>();
const executedAutoSignalKeys = new Set<string>();

const SERIES_CACHE_MS = 25_000;
const SCAN_CACHE_MS = 12_000;
const ORDER_DEDUP_MS = 15_000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getFyersCredentials(): {
  clientId: string;
  accessToken: string;
  secretKey: string;
  redirectUri: string;
  hasRedirectUriEnv: boolean;
  staticProxyUrl: string | null;
  staticIpConfigured: string | null;
  hasTelegram: boolean;
} {
  const staticIpRaw = (process.env.FYERS_STATIC_IP || '').trim();
  return {
    clientId: (process.env.FYERS_CLIENT_ID || '').trim(),
    accessToken: (process.env.FYERS_ACCESS_TOKEN || '').trim(),
    secretKey: (process.env.FYERS_SECRET_KEY || '').trim(),
    redirectUri: getFyersRedirectUri(),
    hasRedirectUriEnv: Boolean((process.env.FYERS_REDIRECT_URI || '').trim()),
    staticProxyUrl: getValidatedStaticProxyUrl(),
    staticIpConfigured: staticIpRaw || null,
    hasTelegram: Boolean(
      (process.env.TELEGRAM_BOT_TOKEN || '').trim() &&
        (process.env.TELEGRAM_CHAT_ID || '').trim()
    ),
  };
}

function getActiveFyersToken(req: Request): {
  accessToken: string;
  source: 'oauth' | 'env' | 'none';
  fyersId: string | null;
} {
  const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
  const memSession = getFyersSessionEntry(cookies[FYERS_SESSION_COOKIE_NAME]);
  if (memSession?.accessToken) {
    return {
      accessToken: memSession.accessToken,
      source: 'oauth',
      fyersId: memSession.fyersId || null,
    };
  }
  const sealedSession = unsealFyersTokenCookie(cookies[FYERS_TOKEN_COOKIE_NAME]);
  if (sealedSession?.accessToken) {
    return {
      accessToken: sealedSession.accessToken,
      source: 'oauth',
      fyersId: sealedSession.fyersId || null,
    };
  }
  const envToken = (process.env.FYERS_ACCESS_TOKEN || '').trim();
  if (envToken) {
    return { accessToken: envToken, source: 'env', fyersId: null };
  }
  return { accessToken: '', source: 'none', fyersId: null };
}

function getOAuthCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
    maxAge,
  };
}

function maskId(val: string): string | null {
  if (!val) return null;
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 4)}••••${val.slice(-3)}`;
}

function maskIpAddress(ip: string): string | null {
  const trimmed = ip.trim();
  if (!trimmed) return null;
  const v4 = trimmed.split('.');
  if (v4.length === 4) {
    return `${v4[0]}.•••.•••.${v4[3]}`;
  }
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    return `${parts[0] || ''}::••••:${parts[parts.length - 1] || ''}`;
  }
  return '••••••';
}

function formatIstDateAndHm(unixSec: number): { dateStr: string; hm: string } {
  // IST is fixed UTC+05:30 (19,800s) with no daylight saving time — zero Intl allocation overhead
  const dt = new Date((unixSec + 19800) * 1000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  return { dateStr: `${y}-${m}-${d}`, hm: `${hh}:${mm}` };
}

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeConfigFromQuery(query: Request['query']): StrategyConfig & {
  sectorOverride: string | null;
  requestedProvider: 'yfinance' | 'fyers';
  biasMode: BiasMode;
} {
  const exitRaw = String(query.exitMode ?? DEFAULT_CONFIG.exitMode);
  const exitMode: ExitMode =
    exitRaw === 'time' || exitRaw === 'ema10' ? exitRaw : 'both';
  const sectorRaw = typeof query.sectorOverride === 'string' ? query.sectorOverride.trim() : '';
  const validSector = SECTOR_DEFINITIONS.some((s) => s.name === sectorRaw) ? sectorRaw : null;
  const requestedProvider =
    String(query.provider ?? 'yfinance').toLowerCase() === 'fyers' ? 'fyers' : 'yfinance';
  const biasMode: BiasMode =
    String(query.biasMode ?? 'live').toLowerCase() === '0925' ? '0925' : 'live';

  return {
    ...DEFAULT_CONFIG,
    riskPerTrade: clampNumber(query.risk, DEFAULT_CONFIG.riskPerTrade, 100, 500_000),
    triggerBufferPct: clampNumber(query.buffer, DEFAULT_CONFIG.triggerBufferPct, 0, 0.5),
    maxMovePct: clampNumber(query.maxMove, DEFAULT_CONFIG.maxMovePct, 1, 15),
    maxReentries: Math.round(clampNumber(query.maxReentries, DEFAULT_CONFIG.maxReentries, 1, 3)),
    emaPeriod: Math.round(clampNumber(query.emaPeriod, DEFAULT_CONFIG.emaPeriod, 5, 50)),
    exitMode,
    dataProvider: requestedProvider,
    sectorOverride: validSector,
    requestedProvider,
    biasMode,
  };
}

function isAllowedYahooSymbol(symbol: string): boolean {
  return (
    ALL_ALLOWED_STOCK_SYMBOLS.has(symbol) ||
    ALL_ALLOWED_INDEX_SYMBOLS.has(symbol) ||
    ALL_ALLOWED_BREADTH_SYMBOLS.has(symbol)
  );
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;

  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function fetchYahooSession(
  symbol: string,
  bypassCache = false
): Promise<RawSessionSeries | null> {
  if (!isAllowedYahooSymbol(symbol)) return null;

  const cacheKey = `yf:${symbol}`;
  if (!bypassCache) {
    const hit = seriesCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data;
    }
  }

  const encoded = encodeURIComponent(symbol);

  try {
    let resp: globalThis.Response | null = null;
    for (let attempt = 0; attempt < YAHOO_CHART_HOSTS.length; attempt++) {
      const host = YAHOO_CHART_HOSTS[attempt];
      const url = `${host}/v8/finance/chart/${encoded}?range=5d&interval=5m&includePrePost=false`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      try {
        const candidate = await fetch(url, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0',
            Accept: 'application/json',
          },
        });
        clearTimeout(timer);
        if (candidate.ok) {
          resp = candidate;
          break;
        }
      } catch {
        clearTimeout(timer);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    if (!resp) return null;
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: { chartPreviousClose?: number; previousClose?: number; regularMarketPrice?: number };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };

    const result = json.chart?.result?.[0];
    const timestamps = result?.timestamp;
    const quote = result?.indicators?.quote?.[0];
    if (!result || !timestamps || !quote || timestamps.length === 0) return null;

    // Group bars by IST trading day
    const byDate = new Map<string, Candle[]>();
    const lastCloseByDate = new Map<string, number>();

    for (let i = 0; i < timestamps.length; i++) {
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i] ?? 0;
      if (o == null || h == null || l == null || c == null) continue;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) {
        continue;
      }

      const { dateStr, hm } = formatIstDateAndHm(timestamps[i]);
      if (hm < '09:15' || hm > '15:25') continue;

      const candle: Candle = {
        time: hm,
        open: round2(o),
        high: round2(h),
        low: round2(l),
        close: round2(c),
        volume: Math.max(0, Math.round(v ?? 0)),
      };
      const bucket = byDate.get(dateStr) ?? [];
      bucket.push(candle);
      byDate.set(dateStr, bucket);
      lastCloseByDate.set(dateStr, candle.close);
    }

    const sortedDates = Array.from(byDate.keys()).sort();
    if (sortedDates.length === 0) return null;

    const latestDate = sortedDates[sortedDates.length - 1];
    const sessionCandles = byDate.get(latestDate) ?? [];
    if (sessionCandles.length === 0) return null;

    const priorDate = sortedDates.length >= 2 ? sortedDates[sortedDates.length - 2] : null;
    const prevClose =
      (priorDate ? lastCloseByDate.get(priorDate) : undefined) ??
      result.meta?.previousClose ??
      result.meta?.chartPreviousClose ??
      sessionCandles[0].open;

    if (!prevClose || prevClose <= 0) return null;

    // Deduplicate same HH:MM bars keeping latest
    const dedup = new Map<string, Candle>();
    for (const c of sessionCandles) dedup.set(c.time, c);
    const candles = Array.from(dedup.values()).sort((a, b) => a.time.localeCompare(b.time));

    const snap0925 = candles.filter((c) => c.time <= '09:25');
    const price0925 = (snap0925.length ? snap0925[snap0925.length - 1] : candles[0]).close;
    const latestClose = candles[candles.length - 1].close;

    const series: RawSessionSeries = {
      symbol,
      sessionDate: latestDate,
      prevClose: round2(prevClose),
      pctChangeAt0925: round2(((price0925 - prevClose) / prevClose) * 100),
      latestClose: round2(latestClose),
      latestPctChange: round2(((latestClose - prevClose) / prevClose) * 100),
      candles,
    };

    seriesCache.set(cacheKey, { data: series, expiresAt: Date.now() + SERIES_CACHE_MS });
    return series;
  } catch {
    return null;
  }
}

async function fetchFyersSession(
  symbol: string,
  accessTokenOverride?: string,
  bypassCache = false
): Promise<RawSessionSeries | null> {
  if (!isAllowedYahooSymbol(symbol)) return null;
  const creds = getFyersCredentials();
  const activeToken = accessTokenOverride || creds.accessToken;
  if (!creds.clientId || !activeToken) return null;

  const cacheKey = `fy:${symbol}`;
  if (!bypassCache) {
    const hit = seriesCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.data;
    }
  }

  const fyersSym = toFyersSymbol(symbol);
  const { dateStr } = getIstNowParts();
  const dt = new Date(`${dateStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - 5);
  const rangeFrom = dt.toISOString().slice(0, 10);

  try {
    const authHeader = `${creds.clientId}:${activeToken}`;
    const url = new URL('/data/history', FYERS_API_HOST);
    url.searchParams.set('symbol', fyersSym);
    url.searchParams.set('resolution', '5');
    url.searchParams.set('date_format', '1');
    url.searchParams.set('range_from', rangeFrom);
    url.searchParams.set('range_to', dateStr);
    url.searchParams.set('cont_flag', '1');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const resp = await fyersFetch(url.toString(), {
      signal: controller.signal,
      headers: { Authorization: authHeader, Accept: 'application/json' },
    });
    clearTimeout(timer);

    if (!resp.ok) return null;
    const json = (await resp.json()) as { s?: string; candles?: number[][] };
    const rows = json.candles;
    if (!rows || rows.length === 0) return null;

    const byDate = new Map<string, Candle[]>();
    const lastCloseByDate = new Map<string, number>();

    for (const row of rows) {
      if (row.length < 6) continue;
      const [ts, o, h, l, c, v] = row;
      const { dateStr: d, hm } = formatIstDateAndHm(ts);
      if (hm < '09:15' || hm > '15:25') continue;
      const candle: Candle = {
        time: hm,
        open: round2(o),
        high: round2(h),
        low: round2(l),
        close: round2(c),
        volume: Math.max(0, Math.round(v)),
      };
      const bucket = byDate.get(d) ?? [];
      bucket.push(candle);
      byDate.set(d, bucket);
      lastCloseByDate.set(d, candle.close);
    }

    const sortedDates = Array.from(byDate.keys()).sort();
    if (!sortedDates.length) return null;
    const latestDate = sortedDates[sortedDates.length - 1];
    const candles = (byDate.get(latestDate) ?? []).sort((a, b) => a.time.localeCompare(b.time));
    if (!candles.length) return null;

    const priorDate = sortedDates.length >= 2 ? sortedDates[sortedDates.length - 2] : null;
    const prevClose = (priorDate ? lastCloseByDate.get(priorDate) : undefined) ?? candles[0].open;
    const snap0925 = candles.filter((c) => c.time <= '09:25');
    const price0925 = (snap0925.length ? snap0925[snap0925.length - 1] : candles[0]).close;
    const latestClose = candles[candles.length - 1].close;

    const series: RawSessionSeries = {
      symbol,
      sessionDate: latestDate,
      prevClose: round2(prevClose),
      pctChangeAt0925: round2(((price0925 - prevClose) / prevClose) * 100),
      latestClose: round2(latestClose),
      latestPctChange: round2(((latestClose - prevClose) / prevClose) * 100),
      candles,
    };

    seriesCache.set(cacheKey, { data: series, expiresAt: Date.now() + SERIES_CACHE_MS });
    return series;
  } catch {
    return null;
  }
}

async function fetchSessionSeries(
  symbol: string,
  provider: 'yfinance' | 'fyers',
  fyersAccessToken?: string,
  bypassCache = false
): Promise<RawSessionSeries | null> {
  if (provider === 'fyers') {
    const fyersData = await fetchFyersSession(symbol, fyersAccessToken, bypassCache);
    if (fyersData) return fyersData;
  }
  return fetchYahooSession(symbol, bypassCache);
}

function buildAlertsFromSnapshot(
  snap: TradeSnapshot,
  bias: MarketBias,
  sessionDate: string
): TradeAlert[] {
  const alerts: TradeAlert[] = [];
  const side: 'BUY' | 'SELL' = bias === 'LONG' ? 'BUY' : 'SELL';
  const fyersSymbol = toFyersSymbol(snap.ticker);
  const cleanTicker = snap.ticker.replace(/\.NS$/i, '');

  for (let i = 0; i < snap.events.length; i++) {
    const ev = snap.events[i];
    if (ev.type === 'info') continue;

    let kind: AlertKind = 'LOWEST_VOL_SIGNAL';
    let title = `${cleanTicker}: Lowest-Volume Signal`;
    let isLiveActionable = false;

    if (ev.type === 'signal') {
      kind = 'LOWEST_VOL_SIGNAL';
      title = `${cleanTicker} · Lowest-Vol ${bias === 'SHORT' ? 'Green' : 'Red'} Candle`;
      isLiveActionable = true;
    } else if (ev.type === 'trail') {
      kind = 'ORDER_TRAILED';
      title = `${cleanTicker} · Pending ${side}-Stop Trailed`;
      isLiveActionable = true;
    } else if (ev.type === 'entry') {
      kind = 'ENTRY_TRIGGERED';
      title = `LIVE TRADE: ${side} ${cleanTicker}`;
      isLiveActionable = true;
    } else if (ev.type === 'book') {
      kind = 'TARGET_1_2_BOOKED';
      title = `${cleanTicker} · 1:2 Target Hit (Book 50%)`;
    } else if (ev.type === 'sl') {
      kind = ev.message.includes('locked') ? 'LOCKED_MAX_SL' : 'SL_HIT';
      title =
        kind === 'LOCKED_MAX_SL'
          ? `${cleanTicker} · Max Stop-Outs Hit (Locked)`
          : `${cleanTicker} · Stop Loss Hit`;
    } else if (ev.type === 'exit') {
      kind = ev.message.includes('EMA') ? 'EXIT_EMA10' : 'EXIT_TIME';
      title =
        kind === 'EXIT_EMA10'
          ? `${cleanTicker} · EMA Trail Exit`
          : `${cleanTicker} · Intraday Time Exit`;
    }

    const sig = snap.activeSignal;
    const isCurrentActiveSig =
      sig !== null &&
      (ev.time === sig.candleTime ||
        (ev.type === 'entry' && ev.time === snap.entryTime) ||
        (ev.type === 'book' && ev.time === snap.bookedTime));

    const numMatch = (re: RegExp) => {
      const m = ev.message.match(re);
      return m ? Number(m[1]) : undefined;
    };

    const parsedEntry = numMatch(/@\s*(\d+(?:\.\d+)?)/);
    const parsedSl = numMatch(/SL\s*(\d+(?:\.\d+)?)/);
    const parsedQty = numMatch(/Qty\s*(\d+)/);

    const resolvedEntry =
      (isCurrentActiveSig ? snap.entryPrice ?? sig?.triggerPrice : parsedEntry) ??
      snap.entryPrice ??
      sig?.triggerPrice ??
      snap.currentPrice;

    const rawSl =
      (isCurrentActiveSig ? snap.currentSL ?? sig?.stopLoss : parsedSl) ??
      snap.currentSL ??
      sig?.stopLoss;

    const resolvedSl =
      rawSl && rawSl > 0
        ? rawSl
        : Number((side === 'BUY' ? resolvedEntry * 0.995 : resolvedEntry * 1.005).toFixed(2));

    const slDist = Math.abs(resolvedEntry - resolvedSl);
    const rawTarget = isCurrentActiveSig
      ? snap.target1to2 ?? sig?.targetPrice
      : undefined;

    const resolvedTarget =
      rawTarget && rawTarget > 0
        ? rawTarget
        : Number(
            (side === 'BUY'
              ? resolvedEntry + slDist * 2
              : Math.max(0.05, resolvedEntry - slDist * 2)
            ).toFixed(2)
          );

    const resolvedQty =
      (isCurrentActiveSig ? snap.qtyInitial || sig?.quantity : parsedQty) ||
      snap.qtyInitial ||
      sig?.quantity ||
      (slDist > 0 ? Math.max(1, Math.floor(1000 / slDist)) : 1);

    alerts.push({
      id: `${sessionDate}:${snap.ticker}:${ev.time}:${kind}:${i}`,
      kind,
      ticker: snap.ticker,
      segment: snap.segment ?? getStockSegment(snap.ticker),
      sectorName: snap.sectorName,
      fyersSymbol,
      bias,
      side,
      time: ev.time,
      sessionDate,
      title,
      message: ev.message,
      candleVolume:
        kind === 'LOWEST_VOL_SIGNAL' || kind === 'ORDER_TRAILED'
          ? isCurrentActiveSig
            ? sig?.candleVolume
            : undefined
          : undefined,
      prevLowestVolume:
        kind === 'LOWEST_VOL_SIGNAL' || kind === 'ORDER_TRAILED'
          ? isCurrentActiveSig
            ? sig?.prevDayLowestVolume
            : undefined
          : undefined,
      triggerPrice: Number(resolvedEntry.toFixed(2)),
      currentSpot: snap.currentPrice > 0 ? Number(snap.currentPrice.toFixed(2)) : undefined,
      stopLoss: Number(resolvedSl.toFixed(2)),
      slPoints: slDist > 0 ? Number(slDist.toFixed(2)) : undefined,
      targetPrice: Number(resolvedTarget.toFixed(2)),
      quantity: resolvedQty,
      isLiveActionable,
    });
  }

  return alerts;
}

async function maybeSendTelegramAlerts(alerts: TradeAlert[]): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) return;

  const urgent = alerts.filter(
    (a) =>
      (a.kind === 'ENTRY_TRIGGERED' || a.kind === 'LOWEST_VOL_SIGNAL') &&
      !sentTelegramAlerts.has(a.id)
  );
  for (const alert of urgent.slice(0, 5)) {
    sentTelegramAlerts.add(alert.id);
    const lines = [
      `${alert.title} (${alert.time} IST)`,
      alert.message,
      alert.triggerPrice ? `Entry: ${alert.triggerPrice} | SL: ${alert.stopLoss} | Tgt: ${alert.targetPrice} | Qty: ${alert.quantity}` : '',
    ].filter(Boolean);

    try {
      await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: lines.join('\n') }),
      });
    } catch {
      // Non-fatal alert webhook failure
    }
  }
}

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

function buildFyersOrderPayload(params: {
  fyersSymbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'STOP_LIMIT' | 'MARKET' | 'LIMIT';
  qty: number;
  entryPrice: number;
  slPoints: number;
  tpPoints: number;
  isOption?: boolean;
}): Record<string, unknown> {
  const sideCode = params.side === 'BUY' ? 1 : -1;
  const typeCode =
    params.orderType === 'MARKET' ? 2 : params.orderType === 'LIMIT' ? 1 : 4; // 4 = Stop Limit (SL-L)

  const entryTick = roundTick(params.entryPrice);
  const limitPrice =
    params.orderType === 'MARKET'
      ? 0
      : roundTick(
          params.orderType === 'STOP_LIMIT'
            ? params.side === 'BUY'
              ? params.isOption
                ? Math.max(entryTick + 0.05, entryTick * 1.005)
                : entryTick * 1.0005
              : Math.max(0.05, params.isOption ? entryTick * 0.995 : entryTick * 0.9995)
            : entryTick
        );

  const payload: Record<string, unknown> = {
    symbol: params.fyersSymbol,
    qty: params.qty,
    type: typeCode,
    side: sideCode,
    productType: 'INTRADAY',
    limitPrice,
    stopPrice: params.orderType === 'STOP_LIMIT' ? entryTick : 0,
    validity: 'DAY',
    disclosedQty: 0,
    offlineOrder: false,
  };

  // Fyers API v3 uses relative point offsets for stopLoss / takeProfit on INTRADAY sync orders
  if (params.slPoints >= 0.05) payload.stopLoss = roundTick(params.slPoints);
  if (params.tpPoints >= 0.05) payload.takeProfit = roundTick(params.tpPoints);

  return payload;
}


export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cookieParser());
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const ist = getIstNowParts();
    res.json({ ok: true, ist, marketOpen: ist.isMarketOpen });
  });

  app.get('/api/fyers/status', (req: Request, res: Response) => {
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const hasAccessToken = Boolean(tokenInfo.accessToken);
    res.json({
      configured: Boolean(creds.clientId && hasAccessToken),
      hasClientId: Boolean(creds.clientId),
      hasAccessToken,
      hasSecretKey: Boolean(creds.secretKey),
      hasRedirectUriEnv: creds.hasRedirectUriEnv,
      hasStaticProxy: Boolean(creds.staticProxyUrl),
      hasStaticIp: Boolean(creds.staticIpConfigured),
      hasTelegram: creds.hasTelegram,
      connectedViaOAuth: tokenInfo.source === 'oauth',
      tokenSource: tokenInfo.source,
      fyersId: tokenInfo.fyersId,
      clientIdMasked: maskId(creds.clientId),
      redirectUri: creds.redirectUri,
      envVars: [
        'FYERS_CLIENT_ID',
        'FYERS_SECRET_KEY',
        'FYERS_REDIRECT_URI',
        'FYERS_STATIC_PROXY_URL',
        'FYERS_STATIC_IP',
        'FYERS_ACCESS_TOKEN',
      ],
    });
  });

  app.get('/api/fyers/auth/url', (_req: Request, res: Response) => {
    const creds = getFyersCredentials();
    if (!creds.clientId || !creds.secretKey) {
      res.status(400).json({
        ok: false,
        error:
          'Missing FYERS_CLIENT_ID or FYERS_SECRET_KEY on the server. Add both environment variables in Vercel / server Secrets first.',
      });
      return;
    }

    const { state, nonce } = createFyersOAuthState();
    res.cookie(FYERS_STATE_COOKIE_NAME, nonce, getOAuthCookieOptions(10 * 60 * 1000));

    const authUrl = new URL(`${FYERS_API_HOST}/api/v3/generate-authcode`);
    authUrl.searchParams.set('client_id', creds.clientId);
    authUrl.searchParams.set('redirect_uri', creds.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', state);

    res.json({
      ok: true,
      url: authUrl.toString(),
      redirectUri: creds.redirectUri,
    });
  });

  app.get(
    ['/auth/callback', '/auth/callback/', '/api/fyers/callback', '/api/fyers/callback/'],
    async (req: Request, res: Response) => {
      const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
      const stateNonce = cookies[FYERS_STATE_COOKIE_NAME];
      res.clearCookie(FYERS_STATE_COOKIE_NAME, {
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        path: '/',
      });

      const incomingError =
        typeof req.query.error === 'string'
          ? req.query.error
          : typeof req.query.s === 'string' && req.query.s === 'error'
          ? String(req.query.message || 'Authorization denied by Fyers')
          : null;
      if (incomingError) {
        res.status(400).type('html').send(renderOAuthCallbackHtml(false, incomingError));
        return;
      }

      const authCode =
        typeof req.query.auth_code === 'string'
          ? req.query.auth_code.trim()
          : typeof req.query.code === 'string'
          ? req.query.code.trim()
          : '';
      const incomingState = typeof req.query.state === 'string' ? req.query.state.trim() : '';

      if (!authCode || !consumeFyersOAuthState(incomingState, stateNonce)) {
        res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              'Invalid or expired Fyers login state. Please close this window and click Connect with Fyers again.'
            )
          );
        return;
      }

      const creds = getFyersCredentials();
      if (!creds.clientId || !creds.secretKey) {
        res
          .status(500)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              'Server is missing FYERS_CLIENT_ID or FYERS_SECRET_KEY.'
            )
          );
        return;
      }

      try {
        const appIdHash = sha256Hex(`${creds.clientId}:${creds.secretKey}`);
        const tokenResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/validate-authcode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            grant_type: 'authorization_code',
            appIdHash,
            code: authCode,
          }),
          signal: AbortSignal.timeout(12_000),
        });

        const tokenData = (await tokenResp.json()) as {
          s?: string;
          access_token?: string;
          message?: string;
        };

        if (!tokenResp.ok || tokenData.s !== 'ok' || !tokenData.access_token) {
          const msg = tokenData.message || `Token exchange rejected (HTTP ${tokenResp.status}).`;
          res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
          return;
        }

        let fyersId: string | undefined;
        try {
          const profResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/profile`, {
            headers: {
              Authorization: `${creds.clientId}:${tokenData.access_token}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(6_000),
          });
          if (profResp.ok) {
            const profJson = (await profResp.json()) as {
              s?: string;
              data?: { fy_id?: string };
            };
            if (profJson.s === 'ok' && profJson.data?.fy_id) {
              fyersId = profJson.data.fy_id;
            }
          }
        } catch {
          // Non-fatal profile lookup failure
        }

        const sessionId = crypto.randomBytes(24).toString('hex');
        saveFyersSessionToken(sessionId, tokenData.access_token, fyersId);
        const sealedToken = sealFyersTokenCookie(tokenData.access_token, fyersId);

        res.cookie(FYERS_SESSION_COOKIE_NAME, sessionId, getOAuthCookieOptions(24 * 60 * 60 * 1000));
        res.cookie(FYERS_TOKEN_COOKIE_NAME, sealedToken, getOAuthCookieOptions(24 * 60 * 60 * 1000));

        res.status(200).type('html').send(renderOAuthCallbackHtml(true));
      } catch {
        res
          .status(500)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              'Could not reach Fyers token endpoint. Verify static proxy settings if configured.'
            )
          );
      }
    }
  );

  app.post('/api/fyers/auth/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, error: 'Forbidden origin.' });
      return;
    }
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    deleteFyersSessionToken(cookies[FYERS_SESSION_COOKIE_NAME]);
    const clearOpts = {
      httpOnly: true,
      secure: true,
      sameSite: 'none' as const,
      path: '/',
    };
    res.clearCookie(FYERS_SESSION_COOKIE_NAME, clearOpts);
    res.clearCookie(FYERS_TOKEN_COOKIE_NAME, clearOpts);
    res.json({ ok: true });
  });

  app.get('/api/fyers/egress-ip', async (_req: Request, res: Response) => {
    const creds = getFyersCredentials();
    try {
      const resp = await fyersFetch('https://api.ipify.org?format=json', {
        signal: AbortSignal.timeout(8_000),
      });
      if (!resp.ok) {
        res.status(502).json({
          ok: false,
          error: `IP check returned HTTP ${resp.status}. Verify FYERS_STATIC_PROXY_URL credentials.`,
        });
        return;
      }
      const data = (await resp.json()) as { ip?: string };
      const ip = String(data.ip || '').trim();
      const configuredStaticIp = creds.staticIpConfigured;
      res.json({
        ok: true,
        viaProxy: Boolean(creds.staticProxyUrl),
        hasStaticIp: Boolean(configuredStaticIp),
        matches: configuredStaticIp ? ip === configuredStaticIp : null,
        ipMasked: maskIpAddress(ip),
      });
    } catch {
      res.status(502).json({
        ok: false,
        error:
          'Unable to verify outbound IP through proxy. Check FYERS_STATIC_PROXY_URL format and firewall rules.',
      });
    }
  });

  app.get('/api/fyers/orders', (_req: Request, res: Response) => {
    res.json({ orders: orderLedger });
  });

  app.get('/api/fyers/orderbook', async (req: Request, res: Response) => {
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (tokenInfo.source === 'oauth' && req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, orders: [], error: 'Forbidden origin for broker orderbook.' });
      return;
    }
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({
        ok: false,
        orders: [],
        error: 'Fyers is not connected yet. Connect Fyers first to sync your live orderbook.',
      });
      return;
    }

    try {
      const fResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/orders`, {
        method: 'GET',
        headers: {
          Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });

      const raw = (await fResp.json()) as {
        s?: string;
        code?: number;
        message?: string;
        orderBook?: Array<{
          id?: string;
          symbol?: string;
          side?: number;
          type?: number;
          status?: number;
          qty?: number;
          filledQty?: number;
          remainingQuantity?: number;
          tradedPrice?: number;
          limitPrice?: number;
          stopPrice?: number;
          productType?: string;
          orderDateTime?: string;
          message?: string;
          source?: string;
        }>;
      };

      if (!fResp.ok || raw.s !== 'ok') {
        res.status(fResp.status >= 400 ? fResp.status : 502).json({
          ok: false,
          orders: [],
          error: raw.message || `Fyers orderbook request failed (HTTP ${fResp.status}).`,
        });
        return;
      }

      const mapOrderType = (t?: number): 'LIMIT' | 'MARKET' | 'SL-M' | 'SL-L' | 'OTHER' => {
        if (t === 1) return 'LIMIT';
        if (t === 2) return 'MARKET';
        if (t === 3) return 'SL-M';
        if (t === 4) return 'SL-L';
        return 'OTHER';
      };

      const mapStatus = (
        s?: number
      ): 'FILLED' | 'PENDING' | 'REJECTED' | 'CANCELLED' | 'TRANSIT' | 'OTHER' => {
        if (s === 2) return 'FILLED';
        if (s === 6) return 'PENDING';
        if (s === 5) return 'REJECTED';
        if (s === 1) return 'CANCELLED';
        if (s === 4) return 'TRANSIT';
        return 'OTHER';
      };

      const orders = (raw.orderBook ?? []).map((row) => ({
        id: String(row.id ?? ''),
        symbol: String(row.symbol ?? ''),
        side: Number(row.side) === -1 ? ('SELL' as const) : ('BUY' as const),
        orderType: mapOrderType(row.type),
        status: mapStatus(row.status),
        statusCode: Number(row.status) || 0,
        qty: Math.max(0, Math.round(Number(row.qty) || 0)),
        filledQty: Math.max(0, Math.round(Number(row.filledQty) || 0)),
        remainingQty: Math.max(0, Math.round(Number(row.remainingQuantity) || 0)),
        tradedPrice: round2(Number(row.tradedPrice) || 0),
        limitPrice: round2(Number(row.limitPrice) || 0),
        stopPrice: round2(Number(row.stopPrice) || 0),
        productType: String(row.productType ?? ''),
        orderDateTime: String(row.orderDateTime ?? ''),
        message: String(row.message ?? ''),
        source: String(row.source ?? ''),
      }));

      // Sort newest first when orderDateTime is parseable
      orders.sort((a, b) => {
        const ta = Date.parse(a.orderDateTime.replace(/-/g, ' '));
        const tb = Date.parse(b.orderDateTime.replace(/-/g, ' '));
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
        return b.id.localeCompare(a.id);
      });

      const ist = getIstNowParts();
      res.json({
        ok: true,
        orders,
        fetchedAtIst: `${ist.dateStr} ${ist.timeHms} IST`,
      });
    } catch {
      res.status(502).json({
        ok: false,
        orders: [],
        error: 'Could not reach Fyers orderbook API (/api/v3/orders).',
      });
    }
  });

  const backtestDataCache = new Map<
    BacktestTimeframe,
    { expiresAt: number; sectors: MultiDayIndexSeries[]; stocks: MultiDaySymbolSeries[] }
  >();
  const BACKTEST_CACHE_MS = 15 * 60 * 1000;

  async function fetchMultiDayYahoo(
    symbol: string,
    interval: '5m' | '60m',
    range: '60d' | '1y'
  ): Promise<Map<string, Candle[]> | null> {
    if (!isAllowedYahooSymbol(symbol)) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const host = YAHOO_CHART_HOSTS[(attempt + Math.floor(Math.random() * 2)) % 2];
      try {
        const url = new URL(`${host}/v8/finance/chart/${encodeURIComponent(symbol)}`);
        url.searchParams.set('interval', interval);
        url.searchParams.set('range', range);
        url.searchParams.set('includePrePost', 'false');

        const resp = await fetch(url.toString(), {
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!resp.ok) continue;

        const json = (await resp.json()) as {
          chart?: {
            result?: {
              timestamp?: number[];
              indicators?: {
                quote?: {
                  open?: (number | null)[];
                  high?: (number | null)[];
                  low?: (number | null)[];
                  close?: (number | null)[];
                  volume?: (number | null)[];
                }[];
              };
            }[];
          };
        };

        const result = json.chart?.result?.[0];
        const ts = result?.timestamp;
        const q = result?.indicators?.quote?.[0];
        if (!ts || !q || ts.length === 0) return null;

        const days = new Map<string, Candle[]>();
        for (let i = 0; i < ts.length; i++) {
          const o = q.open?.[i];
          const h = q.high?.[i];
          const l = q.low?.[i];
          const c = q.close?.[i];
          const v = q.volume?.[i] ?? 0;
          if (o == null || h == null || l == null || c == null) continue;
          const dt = formatIstDateAndHm(ts[i]);
          if (dt.hm < '09:15' || dt.hm > '15:30') continue;

          const candle: Candle = {
            time: dt.hm,
            open: round2(o),
            high: round2(h),
            low: round2(l),
            close: round2(c),
            volume: Math.max(0, Math.round(v)),
          };
          const list = days.get(dt.dateStr) ?? [];
          list.push(candle);
          days.set(dt.dateStr, list);
        }

        for (const [, list] of days.entries()) {
          list.sort((a, b) => a.time.localeCompare(b.time));
        }
        return days;
      } catch {
        continue;
      }
    }
    return null;
  }

  app.get('/api/backtest/run', async (req: Request, res: Response) => {
    const tfRaw = String(req.query.timeframe ?? '1y_60m').trim().toLowerCase();
    const timeframe: BacktestTimeframe = tfRaw === '60d_5m' ? '60d_5m' : '1y_60m';
    const riskPerTrade = clampNumber(req.query.risk, DEFAULT_CONFIG.riskPerTrade, 100, 100_000);
    const triggerBufferPct = clampNumber(req.query.buffer, DEFAULT_CONFIG.triggerBufferPct, 0, 0.5);
    const maxMovePct = clampNumber(req.query.maxMove, DEFAULT_CONFIG.maxMovePct, 1, 15);
    const maxReentries = Math.round(clampNumber(req.query.maxReentries, DEFAULT_CONFIG.maxReentries, 1, 3));
    const emaPeriod = Math.round(clampNumber(req.query.emaPeriod, DEFAULT_CONFIG.emaPeriod, 5, 50));
    const exitRaw = String(req.query.exitMode ?? 'both');
    const exitMode: ExitMode = exitRaw === 'time' || exitRaw === 'ema10' ? exitRaw : 'both';
    const segRaw = String(req.query.segment ?? 'ALL').toUpperCase();
    const segmentFilter: 'ALL' | 'FNO' | 'CASH' =
      segRaw === 'FNO' || segRaw === 'CASH' ? segRaw : 'ALL';
    const includeCharges = String(req.query.charges ?? '1') !== '0';
    const force = String(req.query.force ?? '') === '1';

    let dataset = !force ? backtestDataCache.get(timeframe) : undefined;
    let cached = false;

    if (dataset && dataset.expiresAt > Date.now()) {
      cached = true;
    } else {
      const interval = timeframe === '60d_5m' ? '5m' : '60m';
      const range = timeframe === '60d_5m' ? '60d' : '1y';

      const secRaw = await mapWithConcurrency(SECTOR_DEFINITIONS, 6, async (def) => {
        const days = await fetchMultiDayYahoo(def.yahooSymbol, interval, range);
        return days ? { name: def.name, yahooSymbol: def.yahooSymbol, days } : null;
      });
      const sectors = secRaw.filter((x): x is MultiDayIndexSeries => x !== null);

      if (sectors.length < 2) {
        res.status(503).json({
          ok: false,
          error: 'Unable to download historical NSE sector data from Yahoo Finance right now. Try again shortly.',
        });
        return;
      }

      const stockMeta: { symbol: string; segment: 'FNO' | 'CASH'; sectorName: string }[] = [];
      const seen = new Set<string>();
      for (const def of SECTOR_DEFINITIONS) {
        for (const sym of def.foStocks.slice(0, 4)) {
          if (!seen.has(sym)) {
            seen.add(sym);
            stockMeta.push({ symbol: sym, segment: 'FNO', sectorName: def.name });
          }
        }
        for (const sym of def.cashStocks.slice(0, 2)) {
          if (!seen.has(sym)) {
            seen.add(sym);
            stockMeta.push({ symbol: sym, segment: 'CASH', sectorName: def.name });
          }
        }
      }

      const stRaw = await mapWithConcurrency(stockMeta, 8, async (meta) => {
        const days = await fetchMultiDayYahoo(meta.symbol, interval, range);
        return days ? { ...meta, days } : null;
      });
      const stocks = stRaw.filter((x): x is MultiDaySymbolSeries => x !== null);

      if (stocks.length === 0) {
        res.status(503).json({
          ok: false,
          error: 'No historical NSE stock candles returned by Yahoo Finance.',
        });
        return;
      }

      dataset = {
        expiresAt: Date.now() + BACKTEST_CACHE_MS,
        sectors,
        stocks,
      };
      backtestDataCache.set(timeframe, dataset);
    }

    const report = runHistoricalBacktest({
      sectorSeries: dataset.sectors,
      stockSeries: dataset.stocks,
      options: {
        timeframe,
        riskPerTrade,
        triggerBufferPct,
        maxMovePct,
        maxReentries,
        emaPeriod,
        exitMode,
        segmentFilter,
        includeCharges,
      },
      cached,
    });

    res.json(report);
  });

  const parseFyersExpiryDate = (
    rawDate?: string
  ): { yearMonth: string; utcMs: number } | null => {
    if (!rawDate) return null;
    const s = rawDate.trim();
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      const [, y, m, d] = isoMatch;
      return { yearMonth: `${y}-${m}`, utcMs: Date.UTC(Number(y), Number(m) - 1, Number(d)) };
    }
    const dmyMatch = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dmyMatch) {
      const [, d, m, y] = dmyMatch;
      return { yearMonth: `${y}-${m}`, utcMs: Date.UTC(Number(y), Number(m) - 1, Number(d)) };
    }
    return null;
  };

  const MAX_LIVE_QUOTE_AGE_SEC = 120;
  const FYERS_SYMBOL_REGEX = /^NSE:[A-Z0-9&-]{2,40}$/;

  interface FyersDirectQuote {
    symbol: string;
    lp: number;
    bid?: number;
    ask?: number;
    spread?: number;
    volume?: number;
    ch?: number;
    chp?: number;
    quoteTimestamp?: number; // unix epoch seconds
    ageSec: number | null;
    isFresh: boolean;
    staleReason?: string;
  }

  const normalizeEpochSec = (raw: unknown): number | undefined => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    // Fyers usually sends unix seconds, guard against milliseconds just in case
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  };

  async function fetchFyersDirectQuotes(
    symbols: string[],
    creds: ReturnType<typeof getFyersCredentials>,
    accessToken?: string
  ): Promise<Map<string, FyersDirectQuote>> {
    const result = new Map<string, FyersDirectQuote>();
    if (!creds.clientId || !accessToken || symbols.length === 0) return result;
    const unique = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase()).filter((s) => FYERS_SYMBOL_REGEX.test(s)))
    ).slice(0, 50);
    if (unique.length === 0) return result;

    try {
      const url = new URL(`${FYERS_API_HOST}/data/quotes`);
      url.searchParams.set('symbols', unique.join(','));
      const fResp = await fyersFetch(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `${creds.clientId}:${accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!fResp.ok) return result;
      const json = (await fResp.json()) as {
        s?: string;
        d?: Array<{
          n?: string;
          s?: string;
          v?: {
            lp?: number;
            bid?: number;
            ask?: number;
            spread?: number;
            volume?: number;
            ch?: number;
            chp?: number;
            lp_time?: number | string;
            tt?: number | string;
          };
        }>;
      };
      if (json.s !== 'ok' || !Array.isArray(json.d)) return result;

      const nowSec = Math.floor(Date.now() / 1000);
      const marketOpen = getIstNowParts().isMarketOpen;

      for (const item of json.d) {
        const sym = String(item.n ?? '').trim().toUpperCase();
        const v = item.v;
        const lp = Number(v?.lp);
        if (!sym || item.s !== 'ok' || !Number.isFinite(lp) || lp <= 0) continue;

        const bidRaw = Number(v?.bid);
        const askRaw = Number(v?.ask);
        const bid = Number.isFinite(bidRaw) && bidRaw > 0 ? round2(bidRaw) : undefined;
        const ask = Number.isFinite(askRaw) && askRaw > 0 ? round2(askRaw) : undefined;
        const spreadRaw = Number(v?.spread);
        const spread =
          Number.isFinite(spreadRaw) && spreadRaw >= 0
            ? round2(spreadRaw)
            : bid !== undefined && ask !== undefined && ask >= bid
            ? round2(ask - bid)
            : undefined;
        const volRaw = Number(v?.volume);
        const chRaw = Number(v?.ch);
        const chpRaw = Number(v?.chp);
        const quoteTimestamp = normalizeEpochSec(v?.lp_time ?? v?.tt);
        const ageSec =
          quoteTimestamp !== undefined ? Math.max(0, nowSec - quoteTimestamp) : null;

        let isFresh = false;
        let staleReason: string | undefined;
        if (!marketOpen) {
          isFresh = false;
          staleReason = 'Market closed (last traded price)';
        } else if (ageSec !== null && ageSec > MAX_LIVE_QUOTE_AGE_SEC) {
          isFresh = false;
          staleReason = `Stale quote (${ageSec}s since last trade)`;
        } else {
          isFresh = true;
        }

        result.set(sym, {
          symbol: sym,
          lp: round2(lp),
          bid,
          ask,
          spread,
          volume: Number.isFinite(volRaw) && volRaw >= 0 ? volRaw : undefined,
          ch: Number.isFinite(chRaw) ? round2(chRaw) : undefined,
          chp: Number.isFinite(chpRaw) ? round2(chpRaw) : undefined,
          quoteTimestamp,
          ageSec,
          isFresh,
          staleReason,
        });
      }
    } catch {
      // Return empty map so callers fall back cleanly
    }
    return result;
  }

  app.get('/api/fyers/quotes', async (req: Request, res: Response) => {
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (tokenInfo.source === 'oauth' && req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, quotes: {}, error: 'Forbidden origin for live quotes.' });
      return;
    }
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({
        ok: false,
        quotes: {},
        error: 'Fyers is not connected yet. Connect Fyers first to stream live quotes.',
      });
      return;
    }

    const rawSymbols = String(req.query.symbols ?? '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (rawSymbols.length === 0) {
      res.status(400).json({ ok: false, quotes: {}, error: 'Provide at least one NSE symbol.' });
      return;
    }
    if (rawSymbols.length > 25) {
      res.status(400).json({ ok: false, quotes: {}, error: 'Maximum 25 symbols per quote request.' });
      return;
    }
    const invalid = rawSymbols.find((s) => !FYERS_SYMBOL_REGEX.test(s));
    if (invalid) {
      res.status(400).json({ ok: false, quotes: {}, error: `Invalid NSE symbol format: ${invalid}` });
      return;
    }

    const map = await fetchFyersDirectQuotes(rawSymbols, creds, tokenInfo.accessToken);
    const quotes: Record<string, FyersDirectQuote> = {};
    for (const [sym, q] of map.entries()) {
      quotes[sym] = q;
    }
    res.json({
      ok: true,
      feed: 'fyers_quotes',
      fetchedAt: Date.now(),
      marketOpen: getIstNowParts().isMarketOpen,
      quotes,
    });
  });

  async function resolveOptionQuoteData(params: {
    ticker: string;
    spot: number;
    strike: number;
    optType: 'CE' | 'PE';
    ivPct: number;
    creds: ReturnType<typeof getFyersCredentials>;
    accessToken?: string;
    masterLookup: Awaited<ReturnType<typeof getLiveUnderlyingExpiryMeta>>;
  }): Promise<{
    ticker: string;
    strike: number;
    optionType: 'CE' | 'PE';
    fyersSymbol: string;
    premium: number;
    delta: number;
    dteDays: number;
    expiryDate: string;
    ivPct: number;
    source: 'fyers_live' | 'bs_estimate';
    feed: 'fyers_quotes' | 'options_chain' | 'bs_estimate';
    bid?: number;
    ask?: number;
    spread?: number;
    quoteTimestamp?: number;
    ageSec: number | null;
    isFresh: boolean;
    staleReason?: string;
    lotSize: number;
    tickSize: number;
    lotSource: 'fyers_master' | 'static_fallback';
    strikeStep?: number;
    strikes?: number[];
    atmStrike?: number;
  }> {
    const { ticker, spot, strike, optType, ivPct, creds, accessToken, masterLookup } = params;
    const targetExpiry = getNextMonthlyExpiry();
    const targetYearMonth = targetExpiry.dateStr.slice(0, 7);
    const todayIstUtc = getIstTodayUtcMs();
    const marketOpen = getIstNowParts().isMarketOpen;
    const masterMeta = masterLookup.meta;
    const masterContract = lookupLiveOptionContract(masterMeta, strike, optType);
    const masterChoices = masterMeta ? resolveStrikeChoicesFromMeta(masterMeta, spot) : null;
    const liveLotSize = masterMeta?.lotSize ?? getEstimatedLotSize(ticker, spot);
    const liveTickSize = masterMeta?.tickSize ?? 0.05;
    const liveLotSource: 'fyers_master' | 'static_fallback' = masterMeta
      ? 'fyers_master'
      : 'static_fallback';
    const candidateSymbol =
      masterContract?.symbol || formatFyersOptionSymbol(ticker, strike, optType);
    const masterExtraFields = {
      lotSize: liveLotSize,
      tickSize: liveTickSize,
      lotSource: liveLotSource,
      strikeStep: masterMeta?.strikeStep || undefined,
      strikes: masterChoices?.strikes.length ? masterChoices.strikes : undefined,
      atmStrike: masterChoices?.atm || undefined,
    };

    if (creds.clientId && accessToken) {
      // 1) Fast direct Fyers /data/quotes lookup on the exact option contract symbol (same feed as WebSocket/terminal)
      const directMap = await fetchFyersDirectQuotes([candidateSymbol], creds, accessToken);
      const directHit = directMap.get(candidateSymbol.toUpperCase());
      if (directHit && directHit.lp > 0) {
        const est = estimateBlackScholesOption(spot, strike, optType, ivPct / 100);
        return {
          ticker,
          strike,
          optionType: optType,
          fyersSymbol: directHit.symbol,
          premium: directHit.lp,
          delta: est.delta,
          dteDays: est.dteDays,
          expiryDate: masterMeta?.expiryDate ?? est.expiryDate,
          ivPct: est.ivPct,
          source: 'fyers_live',
          feed: 'fyers_quotes',
          bid: directHit.bid,
          ask: directHit.ask,
          spread: directHit.spread,
          quoteTimestamp: directHit.quoteTimestamp,
          ageSec: directHit.ageSec,
          isFresh: directHit.isFresh,
          staleReason: directHit.staleReason,
          ...masterExtraFields,
        };
      }

      // 2) Fallback: Fyers options-chain-v3 if the direct quote symbol wasn't returned
      try {
        const fyersSym = toFyersSymbol(ticker);
        const fetchChain = async (expiryTimestamp?: string) => {
          const url = new URL(`${FYERS_API_HOST}/data/options-chain-v3`);
          url.searchParams.set('symbol', fyersSym);
          url.searchParams.set('strikecount', '5');
          if (expiryTimestamp) url.searchParams.set('timestamp', expiryTimestamp);
          const fResp = await fyersFetch(url.toString(), {
            headers: { Authorization: `${creds.clientId}:${accessToken}` },
            signal: AbortSignal.timeout(8000),
          });
          if (!fResp.ok) return null;
          return (await fResp.json()) as {
            data?: {
              expiryData?: { date?: string; expiry?: string | number; timestamp?: string | number }[];
              optionsChain?: {
                symbol?: string;
                strike_price?: number;
                option_type?: string;
                ltp?: number;
                bid?: number;
                ask?: number;
              }[];
            };
          };
        };

        let json = await fetchChain();
        const expiryList = json?.data?.expiryData ?? [];
        const nearestParsed = parseFyersExpiryDate(expiryList[0]?.date);
        const nearestYm = nearestParsed?.yearMonth ?? null;
        const nearestTradingDays =
          nearestParsed !== null
            ? countTradingDaysToExpiry(todayIstUtc, nearestParsed.utcMs)
            : null;
        const shouldRollFromNearest =
          nearestYm !== targetYearMonth ||
          (nearestTradingDays !== null && nearestTradingDays < EXPIRY_ROLLOVER_TRADING_DAYS);

        const matchedExpiry = expiryList.find((item) => {
          const parsed = parseFyersExpiryDate(item.date);
          if (!parsed) return false;
          if (parsed.yearMonth === targetYearMonth) return true;
          if (shouldRollFromNearest && nearestYm && parsed.yearMonth > nearestYm) {
            return countTradingDaysToExpiry(todayIstUtc, parsed.utcMs) >= EXPIRY_ROLLOVER_TRADING_DAYS;
          }
          return false;
        });
        const matchedParsed = parseFyersExpiryDate(matchedExpiry?.date);
        const desiredYm = matchedParsed?.yearMonth ?? targetYearMonth;
        const matchedTsRaw = matchedExpiry?.expiry ?? matchedExpiry?.timestamp;
        const matchedTs = matchedTsRaw != null ? String(matchedTsRaw).trim() : '';

        let activeExpiryYm = nearestYm;
        if (matchedExpiry && shouldRollFromNearest && matchedTs) {
          const nextJson = await fetchChain(matchedTs);
          if (nextJson) {
            json = nextJson;
            activeExpiryYm = desiredYm;
          }
        }
        const chain = json?.data?.optionsChain ?? [];
        const hit =
          activeExpiryYm === desiredYm && !(!matchedExpiry && shouldRollFromNearest)
            ? chain.find(
                (row) =>
                  Math.abs(Number(row.strike_price) - strike) < 0.01 &&
                  String(row.option_type ?? '').toUpperCase() === optType &&
                  Number(row.ltp) > 0
              )
            : undefined;

        if (hit) {
          const est = estimateBlackScholesOption(spot, strike, optType, ivPct / 100);
          const matchedSymbol = String(hit.symbol ?? '').trim().toUpperCase();
          const bidRaw = Number(hit.bid);
          const askRaw = Number(hit.ask);
          const bid = Number.isFinite(bidRaw) && bidRaw > 0 ? round2(bidRaw) : undefined;
          const ask = Number.isFinite(askRaw) && askRaw > 0 ? round2(askRaw) : undefined;
          return {
            ticker,
            strike,
            optionType: optType,
            fyersSymbol: matchedSymbol || candidateSymbol,
            premium: round2(Number(hit.ltp)),
            delta: est.delta,
            dteDays: est.dteDays,
            expiryDate: matchedExpiry?.date ?? masterMeta?.expiryDate ?? est.expiryDate,
            ivPct: est.ivPct,
            source: 'fyers_live',
            feed: 'options_chain',
            bid,
            ask,
            spread:
              bid !== undefined && ask !== undefined && ask >= bid ? round2(ask - bid) : undefined,
            ageSec: 0,
            isFresh: marketOpen,
            staleReason: marketOpen ? undefined : 'Market closed (last traded price)',
            ...masterExtraFields,
          };
        }
      } catch {
        // Fall through to Black-Scholes estimate for the target monthly expiry
      }
    }

    const est = estimateBlackScholesOption(spot, strike, optType, ivPct / 100);
    return {
      ticker,
      strike,
      optionType: optType,
      fyersSymbol: candidateSymbol,
      ...est,
      expiryDate: masterMeta?.expiryDate ?? est.expiryDate,
      feed: 'bs_estimate',
      ageSec: null,
      isFresh: false,
      staleReason:
        creds.clientId && accessToken
          ? 'Live Fyers quote unavailable (estimated)'
          : 'Fyers disconnected (estimated price)',
      ...masterExtraFields,
    };
  }

  app.get('/api/options/quote', async (req: Request, res: Response) => {
    const ticker = String(req.query.ticker ?? '').trim().toUpperCase();
    const spot = Number(req.query.spot);
    const strike = Number(req.query.strike);
    const optType = String(req.query.type ?? 'CE').trim().toUpperCase() === 'PE' ? 'PE' : 'CE';
    const ivPct = clampNumber(req.query.iv, 30, 8, 120);

    if (!ALL_ALLOWED_STOCK_SYMBOLS.has(ticker)) {
      res.status(400).json({ ok: false, error: 'Ticker is not in the permitted NSE stock universe.' });
      return;
    }
    if (getStockSegment(ticker) !== 'FNO') {
      res.status(400).json({ ok: false, error: 'Options are only available for NSE F&O stocks.' });
      return;
    }
    if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) {
      res.status(400).json({ ok: false, error: 'Spot and strike must be positive numbers.' });
      return;
    }

    const cleanUnderlying = cleanTickerName(ticker);
    const targetYearMonth = getNextMonthlyExpiry().dateStr.slice(0, 7);
    const masterLookup = await getLiveUnderlyingExpiryMeta(cleanUnderlying, targetYearMonth);
    if (masterLookup.masterLoaded && !masterLookup.isActiveFnoUnderlying) {
      res.status(400).json({
        ok: false,
        error: `${cleanUnderlying} is not currently active in NSE F&O on Fyers.`,
      });
      return;
    }

    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const quote = await resolveOptionQuoteData({
      ticker,
      spot,
      strike,
      optType,
      ivPct,
      creds,
      accessToken: tokenInfo.accessToken,
      masterLookup,
    });
    res.json({ ok: true, ...quote });
  });

  app.post('/api/fyers/order', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const ticker = String(body.ticker ?? '').trim().toUpperCase();
    const instrumentRaw = String(body.instrument ?? 'EQUITY').trim().toUpperCase();
    const instrument: 'EQUITY' | 'OPTION' = instrumentRaw === 'OPTION' ? 'OPTION' : 'EQUITY';
    const isOption = instrument === 'OPTION';
    const optionTypeRaw = String(body.optionType ?? '').trim().toUpperCase();
    const optionType: 'CE' | 'PE' | undefined =
      optionTypeRaw === 'CE' || optionTypeRaw === 'PE' ? optionTypeRaw : undefined;
    const strike = Number(body.strike);
    const lotSizeRaw = Math.round(Number(body.lotSize));
    const lotsRaw = Math.round(Number(body.lots));
    const expiryDateRaw = String(body.expiryDate ?? '').trim();
    const contractLabelRaw = String(body.contractLabel ?? '').trim();
    const requestedOptionSymbol = String(body.fyersSymbol ?? '').trim().toUpperCase();

    const side = String(body.side ?? '').trim().toUpperCase();
    const orderType = String(body.orderType ?? 'STOP_LIMIT').trim().toUpperCase();
    const requestedMode = String(body.mode ?? 'paper').trim().toLowerCase() === 'live' ? 'live' : 'paper';
    const isAutoTrade = body.autoTrade === true;
    const autoSignalKey =
      typeof body.signalKey === 'string' ? body.signalKey.trim().slice(0, 160) : '';
    const sourceKindRaw = String(body.sourceKind ?? '').trim().toUpperCase();
    const sourceKind: 'ALERT_CANDLE' | 'LIVE_ENTRY' | undefined =
      sourceKindRaw === 'ALERT_CANDLE' || sourceKindRaw === 'LIVE_ENTRY'
        ? sourceKindRaw
        : undefined;
    const signalCandleTime =
      typeof body.signalCandleTime === 'string'
        ? body.signalCandleTime.trim().slice(0, 20)
        : undefined;
    const exitLegRaw = String(body.exitLegMode ?? 'split_50_50').trim().toLowerCase();
    const exitLegMode: 'full_target' | 'split_50_50' | 'sl_only' =
      exitLegRaw === 'full_target' || exitLegRaw === 'sl_only' ? exitLegRaw : 'split_50_50';
    const useLiveQuote = body.useLiveQuote === true && isOption;
    const spotRaw = Number(body.spot);
    const currentSpotRaw = Number(body.currentSpot);
    const stockSlDistRaw = Number(body.stockSlDist);
    const stockTgtDistRaw = Number(body.stockTgtDist);
    const slippagePct = clampNumber(body.slippagePct, 0.5, 0, 3);
    let appliedSlippagePct =
      !useLiveQuote && orderType === 'LIMIT' && Number(body.slippagePct) > 0
        ? slippagePct
        : 0;
    let qty = Math.round(Number(body.qty));
    let entryPrice = Number(body.entryPrice);
    let rawStopLoss = Number(body.stopLoss);
    let rawTargetPrice = Number(body.targetPrice);

    if (!ALL_ALLOWED_STOCK_SYMBOLS.has(ticker)) {
      res.status(400).json({ ok: false, error: 'Ticker is not in the permitted NSE stock universe.' });
      return;
    }
    if (isAutoTrade) {
      if (!isOption || getStockSegment(ticker) !== 'FNO') {
        res.status(400).json({
          ok: false,
          error: 'Auto-trade is restricted to NSE F&O option contracts only (Cash/Intraday stocks are excluded).',
        });
        return;
      }
      if (requestedMode === 'live' && !getIstNowParts().isMarketOpen) {
        res.status(400).json({
          ok: false,
          error: 'Live auto-trade blocked: NSE market is closed (09:15–15:30 IST).',
        });
        return;
      }
      if (autoSignalKey && executedAutoSignalKeys.has(autoSignalKey)) {
        res.status(409).json({
          ok: false,
          error: 'Auto-trade skipped: this F&O signal was already processed.',
        });
        return;
      }
    }
    if (isOption) {
      if (getStockSegment(ticker) !== 'FNO') {
        res.status(400).json({ ok: false, error: 'Options are only available for NSE F&O stocks.' });
        return;
      }
      if (!optionType) {
        res.status(400).json({ ok: false, error: 'Option type must be CE or PE.' });
        return;
      }
      if (!Number.isFinite(strike) || strike <= 0) {
        res.status(400).json({ ok: false, error: 'Option strike must be a positive number.' });
        return;
      }
    }
    if (side !== 'BUY' && side !== 'SELL') {
      res.status(400).json({ ok: false, error: 'Order side must be BUY or SELL.' });
      return;
    }
    if (orderType !== 'STOP_LIMIT' && orderType !== 'MARKET' && orderType !== 'LIMIT') {
      res.status(400).json({ ok: false, error: 'Invalid order type.' });
      return;
    }

    const credsPre = getFyersCredentials();
    const tokenPre = getActiveFyersToken(req);
    if (requestedMode === 'live') {
      if (body.confirmLive !== true) {
        res.status(400).json({
          ok: false,
          error: 'Explicit live order confirmation is required before routing to Fyers.',
        });
        return;
      }
      if (tokenPre.source === 'oauth' && !isAllowedRequestOrigin(req.headers.origin)) {
        res.status(403).json({ ok: false, error: 'Forbidden origin for live broker order.' });
        return;
      }
      if (!credsPre.clientId || !tokenPre.accessToken) {
        res.status(400).json({
          ok: false,
          error:
            'Fyers is not connected yet. Click Fyers Connect in the top-right header first.',
        });
        return;
      }
    }

    const resolvedExpiry = isOption ? getNextMonthlyExpiry() : null;
    const requestedYmMatch = expiryDateRaw.match(/^(\d{4}-\d{2})-\d{2}$/);
    const targetOrderYm = requestedYmMatch?.[1] || resolvedExpiry?.dateStr.slice(0, 7) || '';
    const orderMasterLookup = isOption
      ? await getLiveUnderlyingExpiryMeta(cleanTickerName(ticker), targetOrderYm)
      : null;

    if (isOption && orderMasterLookup?.masterLoaded && !orderMasterLookup.isActiveFnoUnderlying) {
      res.status(400).json({
        ok: false,
        error: `${cleanTickerName(ticker)} is not currently active in NSE F&O on Fyers.`,
      });
      return;
    }

    let resolvedLiveSymbol = requestedOptionSymbol;
    let resolvedLiveExpiry = expiryDateRaw;
    if (useLiveQuote && orderMasterLookup) {
      if (!Number.isFinite(spotRaw) || spotRaw <= 0) {
        res.status(400).json({ ok: false, error: 'Valid spot price is required for live quote order.' });
        return;
      }
      const requestedLots = Math.max(1, Math.min(50, Math.round(Number(body.lots) || 1)));
      const liveQuote = await resolveOptionQuoteData({
        ticker,
        spot: spotRaw,
        strike,
        optType: optionType!,
        ivPct: 30,
        creds: credsPre,
        accessToken: tokenPre.accessToken,
        masterLookup: orderMasterLookup,
      });
      if (requestedMode === 'live' && liveQuote.source !== 'fyers_live') {
        res.status(503).json({
          ok: false,
          error: 'Real-time Fyers option LTP unavailable (refusing Black-Scholes estimate for live order).',
        });
        return;
      }
      if (
        requestedMode === 'live' &&
        liveQuote.ageSec !== null &&
        liveQuote.ageSec > MAX_LIVE_QUOTE_AGE_SEC
      ) {
        res.status(503).json({
          ok: false,
          error: `Stale Fyers option quote (${liveQuote.ageSec}s old) — refusing live order on outdated price.`,
        });
        return;
      }
      const liveLot = liveQuote.lotSize > 0 ? liveQuote.lotSize : getEstimatedLotSize(ticker, spotRaw);
      qty = requestedLots * liveLot;
      const baseLtp = roundTick(Math.max(0.05, Number(liveQuote.premium) || 0.05));
      const absDelta = Math.max(0.15, Math.min(0.95, Math.abs(Number(liveQuote.delta) || 0.5)));
      const slDist =
        Number.isFinite(stockSlDistRaw) && stockSlDistRaw > 0 ? stockSlDistRaw : spotRaw * 0.005;
      const tgtDist =
        Number.isFinite(stockTgtDistRaw) && stockTgtDistRaw > 0 ? stockTgtDistRaw : slDist * 2;
      // For pre-staged alert-candle SL-Limit orders, project trigger premium strictly above live LTP/Ask
      // using the directional remaining spot distance × |delta| (never below current LTP).
      const liveAsk =
        typeof liveQuote.ask === 'number' && liveQuote.ask > 0 ? liveQuote.ask : 0;
      const liveRefPrem = roundTick(Math.max(baseLtp, liveAsk));
      const minTriggerBuf = Math.max(0.1, roundTick(liveRefPrem * 0.002));
      const isAlertSlLimit = sourceKind === 'ALERT_CANDLE' && orderType === 'STOP_LIMIT';
      const hasCurrentSpot = Number.isFinite(currentSpotRaw) && currentSpotRaw > 0;
      const isBearishOpt = optionType === 'PE';
      const spotAlreadyCrossed =
        isAlertSlLimit &&
        hasCurrentSpot &&
        (isBearishOpt ? currentSpotRaw <= spotRaw : currentSpotRaw >= spotRaw);
      if (spotAlreadyCrossed) {
        res.status(400).json({
          ok: false,
          error: `Spot (₹${currentSpotRaw.toFixed(2)}) already crossed the alert candle level (₹${spotRaw.toFixed(2)}). Use LIMIT + Slip instead of BUY SL-Limit (trigger would be below LTP).`,
        });
        return;
      }
      const moveToTriggerSpot =
        isAlertSlLimit && hasCurrentSpot
          ? isBearishOpt
            ? Math.max(0, currentSpotRaw - spotRaw)
            : Math.max(0, spotRaw - currentSpotRaw)
          : 0;
      const projectedTriggerLtp = isAlertSlLimit
        ? roundTick(Math.max(liveRefPrem + minTriggerBuf, baseLtp + moveToTriggerSpot * absDelta))
        : baseLtp;
      const optSlPts = roundTick(
        Math.min(
          Math.max(0.05, projectedTriggerLtp - 0.05),
          Math.max(0.05, slDist * absDelta)
        )
      );
      const optTgtPts = roundTick(Math.max(0.05, tgtDist * absDelta));
      rawStopLoss = roundTick(Math.max(0.05, projectedTriggerLtp - optSlPts));
      if (orderType === 'LIMIT' && side === 'BUY' && slippagePct > 0) {
        entryPrice = roundTick(
          Math.max(baseLtp + 0.05, baseLtp * (1 + slippagePct / 100))
        );
        appliedSlippagePct = slippagePct;
      } else {
        entryPrice = projectedTriggerLtp;
      }
      rawTargetPrice = roundTick(Math.max(entryPrice + 0.05, projectedTriggerLtp + optTgtPts));
      resolvedLiveSymbol = liveQuote.fyersSymbol || resolvedLiveSymbol;
      resolvedLiveExpiry = liveQuote.expiryDate || resolvedLiveExpiry;
      if (entryPrice <= rawStopLoss) {
        res.status(400).json({
          ok: false,
          error: `Option premium too low (₹${entryPrice.toFixed(2)}) to attach valid SL.`,
        });
        return;
      }
    }

    // Server-side guard for manual live BUY SL-Limit option orders: refuse triggers at or below live Fyers LTP/Ask
    if (
      !useLiveQuote &&
      requestedMode === 'live' &&
      isOption &&
      orderType === 'STOP_LIMIT' &&
      side === 'BUY' &&
      resolvedLiveSymbol &&
      credsPre.clientId &&
      tokenPre.accessToken
    ) {
      const qMap = await fetchFyersDirectQuotes([resolvedLiveSymbol], credsPre, tokenPre.accessToken);
      const directQ = qMap.get(resolvedLiveSymbol.toUpperCase());
      if (directQ && directQ.lp > 0) {
        const liveRef = roundTick(
          Math.max(directQ.lp, directQ.ask && directQ.ask > 0 ? directQ.ask : 0)
        );
        const minBuf = Math.max(0.1, roundTick(liveRef * 0.002));
        if (entryPrice <= liveRef) {
          res.status(400).json({
            ok: false,
            error: `BUY SL-Limit trigger (₹${roundTick(entryPrice).toFixed(2)}) is at or below live Fyers LTP/Ask (₹${liveRef.toFixed(2)}). Raise trigger to ≥ ₹${roundTick(liveRef + minBuf).toFixed(2)} or switch to Limit + Slip.`,
          });
          return;
        }
      }
    }

    const maxAllowedQty = isOption ? 250_000 : 50_000;
    if (!Number.isInteger(qty) || qty < 1 || qty > maxAllowedQty) {
      res.status(400).json({ ok: false, error: 'Quantity must be a positive integer within allowed limits.' });
      return;
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      res.status(400).json({ ok: false, error: 'Entry price must be a positive number.' });
      return;
    }

    const orderMasterMeta = orderMasterLookup?.meta ?? null;
    const orderMasterContract = isOption
      ? lookupLiveOptionContract(orderMasterMeta, strike, optionType!)
      : null;

    if (isOption && orderMasterMeta && !orderMasterContract) {
      res.status(400).json({
        ok: false,
        error: `Strike ${strike} ${optionType} for ${cleanTickerName(ticker)} (${orderMasterMeta.expiryDate}) was not found in Fyers NSE_FO master. Refresh LTP and reselect a valid strike.`,
      });
      return;
    }

    if (isOption && orderMasterMeta && qty % orderMasterMeta.lotSize !== 0) {
      res.status(400).json({
        ok: false,
        error: `Invalid lot quantity for ${cleanTickerName(ticker)} (${orderMasterMeta.expiryDate}). Live Fyers lot size is ${orderMasterMeta.lotSize} qty (got ${qty}).`,
      });
      return;
    }

    const effectiveLotSize = isOption
      ? orderMasterMeta?.lotSize ??
        (Number.isInteger(lotSizeRaw) && lotSizeRaw > 0 ? lotSizeRaw : undefined)
      : undefined;
    const effectiveLots =
      isOption && effectiveLotSize
        ? Math.max(1, Math.round(qty / effectiveLotSize))
        : isOption && Number.isInteger(lotsRaw) && lotsRaw > 0
        ? lotsRaw
        : undefined;
    const canSplitHalf = isOption
      ? effectiveLots !== undefined && effectiveLotSize !== undefined
        ? effectiveLots >= 2
        : qty >= 2
      : qty >= 2;
    const requiresTarget =
      exitLegMode === 'full_target' || (exitLegMode === 'split_50_50' && canSplitHalf);
    const entryTick = roundTick(entryPrice);
    let stopLoss = rawStopLoss;
    let targetPrice = rawTargetPrice;
    if (requestedMode === 'paper') {
      if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
        stopLoss = roundTick(side === 'BUY' ? entryTick * 0.995 : entryTick * 1.005);
      } else {
        stopLoss = roundTick(stopLoss);
      }
      if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
        const dist = Math.abs(entryTick - stopLoss);
        targetPrice = roundTick(
          side === 'BUY' ? entryTick + dist * 2 : Math.max(0.05, entryTick - dist * 2)
        );
      } else {
        targetPrice = roundTick(targetPrice);
      }
    } else {
      if (body.confirmLive !== true) {
        res.status(400).json({
          ok: false,
          error: 'Explicit live order confirmation is required before routing to Fyers.',
        });
        return;
      }
      if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
        res.status(400).json({ ok: false, error: 'Entry and Stop Loss must be positive prices.' });
        return;
      }
      stopLoss = roundTick(stopLoss);
      if (requiresTarget) {
        if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
          res.status(400).json({ ok: false, error: 'Target must be a positive price for this exit mode.' });
          return;
        }
        targetPrice = roundTick(targetPrice);
      } else if (Number.isFinite(targetPrice) && targetPrice > 0) {
        targetPrice = roundTick(targetPrice);
      } else {
        const dist = Math.abs(entryTick - stopLoss);
        targetPrice = roundTick(
          side === 'BUY' ? entryTick + dist * 2 : Math.max(0.05, entryTick - dist * 2)
        );
      }

      if (side === 'BUY' && stopLoss >= entryTick) {
        res.status(400).json({
          ok: false,
          error: 'For BUY orders, Stop Loss must be below Entry.',
        });
        return;
      }
      if (side === 'SELL' && stopLoss <= entryTick) {
        res.status(400).json({
          ok: false,
          error: 'For SELL orders, Stop Loss must be above Entry.',
        });
        return;
      }
      if (requiresTarget && side === 'BUY' && targetPrice <= entryTick) {
        res.status(400).json({
          ok: false,
          error: 'For BUY orders, Target must be above Entry.',
        });
        return;
      }
      if (requiresTarget && side === 'SELL' && targetPrice >= entryTick) {
        res.status(400).json({
          ok: false,
          error: 'For SELL orders, Target must be below Entry.',
        });
        return;
      }
    }

    const slPoints = roundTick(Math.abs(entryTick - stopLoss));
    const tpPoints = roundTick(Math.abs(targetPrice - entryTick));

    if (requestedMode === 'live' && slPoints < 0.05) {
      res.status(400).json({
        ok: false,
        error: 'Stop Loss must be at least ₹0.05 away from Entry.',
      });
      return;
    }
    if (requestedMode === 'live' && requiresTarget && tpPoints < 0.05) {
      res.status(400).json({
        ok: false,
        error: 'Target must be at least ₹0.05 away from Entry.',
      });
      return;
    }

    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (requestedMode === 'live') {
      if (tokenInfo.source === 'oauth' && !isAllowedRequestOrigin(req.headers.origin)) {
        res.status(403).json({ ok: false, error: 'Forbidden origin for live broker order.' });
        return;
      }
      if (!creds.clientId || !tokenInfo.accessToken) {
        res.status(400).json({
          ok: false,
          error:
            'Fyers is not connected yet. Click Fyers Connect in the top-right header first.',
        });
        return;
      }
    }

    const fyersOptionPattern = /^NSE:[A-Z0-9&-]+\d{2}[A-Z]{3}\d+(?:\.\d+)?(CE|PE)$/;
    const fyersSymbol = isOption
      ? orderMasterContract?.symbol ||
        (resolvedLiveSymbol && fyersOptionPattern.test(resolvedLiveSymbol)
          ? resolvedLiveSymbol
          : formatFyersOptionSymbol(ticker, strike, optionType!))
      : toFyersSymbol(ticker);
    const expiryDate = isOption
      ? orderMasterMeta?.expiryDate || resolvedLiveExpiry || resolvedExpiry?.dateStr
      : undefined;
    const contractLabel = isOption
      ? contractLabelRaw || formatOptionCopyText(ticker, strike, optionType!)
      : undefined;

    const fingerprint = `${requestedMode}:${instrument}:${exitLegMode}:${fyersSymbol}:${side}:${qty}:${entryTick}`;
    const lastSent = recentOrderFingerprints.get(fingerprint);
    if (lastSent && Date.now() - lastSent < ORDER_DEDUP_MS) {
      res.status(429).json({
        ok: false,
        error: 'Duplicate order blocked (15s safety cooldown active).',
      });
      return;
    }
    recentOrderFingerprints.set(fingerprint, Date.now());

    const bookQty =
      isOption && effectiveLots !== undefined && effectiveLotSize !== undefined
        ? Math.floor(effectiveLots / 2) * effectiveLotSize
        : Math.floor(qty / 2);
    const runnerQty = qty - bookQty;

    const legs: { label: string; payload: Record<string, unknown> }[] = [];
    if (exitLegMode === 'split_50_50' && canSplitHalf && bookQty > 0 && runnerQty > 0) {
      legs.push({
        label: `50% Target (${bookQty} qty)`,
        payload: buildFyersOrderPayload({
          fyersSymbol,
          side,
          orderType,
          qty: bookQty,
          entryPrice: entryTick,
          slPoints,
          tpPoints,
          isOption,
        }),
      });
      legs.push({
        label: `50% Runner (${runnerQty} qty)`,
        payload: buildFyersOrderPayload({
          fyersSymbol,
          side,
          orderType,
          qty: runnerQty,
          entryPrice: entryTick,
          slPoints,
          tpPoints: 0, // No TP leg so runner holds past 1:2 with SL trailed to cost
          isOption,
        }),
      });
    } else if (exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf)) {
      legs.push({
        label: `SL Only (${qty} qty)`,
        payload: buildFyersOrderPayload({
          fyersSymbol,
          side,
          orderType,
          qty,
          entryPrice: entryTick,
          slPoints,
          tpPoints: 0,
          isOption,
        }),
      });
    } else {
      legs.push({
        label: `Full Exit (${qty} qty)`,
        payload: buildFyersOrderPayload({
          fyersSymbol,
          side,
          orderType,
          qty,
          entryPrice: entryTick,
          slPoints,
          tpPoints,
          isOption,
        }),
      });
    }

    const fyersPayload =
      legs.length === 1
        ? legs[0].payload
        : { splitOrders: legs.map((l) => ({ leg: l.label, ...l.payload })) };
    const ist = getIstNowParts();

    const commonOptionFields = isOption
      ? {
          instrument: 'OPTION' as const,
          optionType,
          strike,
          expiryDate,
          contractLabel,
          lotSize: effectiveLotSize,
          lots: effectiveLots,
        }
      : { instrument: 'EQUITY' as const };

    if (requestedMode === 'paper') {
      const modeNote =
        exitLegMode === 'split_50_50' && canSplitHalf && bookQty > 0 && runnerQty > 0
          ? `Split 50/50 (${bookQty} qty SL+Target, ${runnerQty} qty SL-only runner).`
          : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf)
          ? isOption && effectiveLots === 1
            ? '1 lot SL-only leg (cannot split below 1 lot — manual 50%/runner trail).'
            : 'SL-only leg (no TP attached — manual 50% book / runner trail).'
          : 'Full exit leg (SL + 1:2 Target attached).';
      const record: BrokerOrderRecord = {
        id: `ORD-${Date.now().toString(36).toUpperCase()}`,
        createdAtIst: `${ist.dateStr} ${ist.timeHms} IST`,
        mode: 'paper',
        autoTrade: isAutoTrade || undefined,
        ...commonOptionFields,
        ticker,
        fyersSymbol,
        side,
        orderType,
        qty,
        entryPrice: entryTick,
        stopLoss,
        targetPrice,
        slPoints,
        tpPoints: exitLegMode === 'sl_only' ? 0 : tpPoints,
        exitLegMode,
        status: 'PAPER_PLACED',
        sourceKind,
        signalCandleTime: signalCandleTime || undefined,
        signalKey: autoSignalKey || undefined,
        brokerOrderId: `SIM-${Math.floor(100000 + Math.random() * 899999)}`,
        brokerMessage: `${isAutoTrade ? 'AUTO · ' : ''}${sourceKind === 'ALERT_CANDLE' ? 'ALERT CANDLE · ' : ''}${modeNote}${appliedSlippagePct > 0 ? ` · LIMIT +${appliedSlippagePct}% max slip` : ''}`,
        fyersPayload,
      };
      if (isAutoTrade && autoSignalKey) {
        executedAutoSignalKeys.add(autoSignalKey);
        if (executedAutoSignalKeys.size > 500) {
          const oldest = executedAutoSignalKeys.values().next().value;
          if (oldest) executedAutoSignalKeys.delete(oldest);
        }
      }
      orderLedger.unshift(record);
      if (orderLedger.length > 100) orderLedger.length = 100;
      res.json({ ok: true, order: record });
      return;
    }

    try {
      const submittedIds: string[] = [];
      const legNotes: string[] = [];
      let allOk = true;

      for (let i = 0; i < legs.length; i++) {
        const leg = legs[i];
        const fyersResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/orders/sync`, {
          method: 'POST',
          headers: {
            Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(leg.payload),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await fyersResp.json()) as { s?: string; id?: string; message?: string };
        const legOk = fyersResp.ok && data.s === 'ok';
        if (legOk) {
          if (data.id) submittedIds.push(data.id);
          legNotes.push(`${leg.label}: OK${data.id ? ` (${data.id})` : ''}`);
        } else {
          allOk = false;
          const errMsg = data.message || `Rejected (HTTP ${fyersResp.status})`;
          legNotes.push(`${leg.label}: ${errMsg}`);
          break; // Stop immediately if first leg fails so we never send orphan runner orders
        }
      }

      const succeeded = allOk && submittedIds.length === legs.length;
      const baseBrokerMessage =
        submittedIds.length > 0 && !succeeded
          ? `PARTIAL SUBMIT — check Fyers terminal immediately! ${legNotes.join(' | ')}`
          : legNotes.join(' | ');
      const brokerMessage = isAutoTrade ? `AUTO · ${baseBrokerMessage}` : baseBrokerMessage;

      if (isAutoTrade && autoSignalKey && (succeeded || submittedIds.length > 0)) {
        executedAutoSignalKeys.add(autoSignalKey);
        if (executedAutoSignalKeys.size > 500) {
          const oldest = executedAutoSignalKeys.values().next().value;
          if (oldest) executedAutoSignalKeys.delete(oldest);
        }
      }

      const record: BrokerOrderRecord = {
        id: `ORD-${Date.now().toString(36).toUpperCase()}`,
        createdAtIst: `${ist.dateStr} ${ist.timeHms} IST`,
        mode: 'live',
        autoTrade: isAutoTrade || undefined,
        ...commonOptionFields,
        ticker,
        fyersSymbol,
        side,
        orderType,
        qty,
        entryPrice: entryTick,
        stopLoss,
        targetPrice,
        slPoints,
        tpPoints: exitLegMode === 'sl_only' ? 0 : tpPoints,
        exitLegMode,
        brokerOrderIds: submittedIds.length > 0 ? submittedIds : undefined,
        status: succeeded ? 'FYERS_SUBMITTED' : 'FYERS_FAILED',
        sourceKind,
        signalCandleTime: signalCandleTime || undefined,
        signalKey: autoSignalKey || undefined,
        brokerOrderId: submittedIds.length > 0 ? submittedIds.join(' / ') : undefined,
        brokerMessage: `${sourceKind === 'ALERT_CANDLE' ? 'ALERT CANDLE · ' : ''}${brokerMessage}`,
        fyersPayload,
      };
      orderLedger.unshift(record);
      if (orderLedger.length > 100) orderLedger.length = 100;
      res.status(succeeded ? 200 : 502).json({
        ok: succeeded,
        error: succeeded ? undefined : brokerMessage,
        order: record,
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Unable to reach Fyers API v3 endpoint from server.',
      });
    }
  });

  app.post('/api/fyers/orders/cancel', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const localOrderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const rawIds = Array.isArray(body.brokerOrderIds)
      ? body.brokerOrderIds
          .map((x) => String(x ?? '').trim())
          .filter((x) => /^[A-Za-z0-9_-]{3,40}$/.test(x))
      : [];
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 180)
        : 'Alert candle invalidated — limit order released.';

    const matched = localOrderId ? orderLedger.find((o) => o.id === localOrderId) : undefined;
    const requestedMode: 'paper' | 'live' =
      matched?.mode ?? (String(body.mode ?? 'paper').trim().toLowerCase() === 'live' ? 'live' : 'paper');
    const ist = getIstNowParts();
    const releasedAtIst = `${ist.dateStr} ${ist.timeHms} IST`;

    if (matched && matched.status === 'CANCELLED') {
      res.json({ ok: true, alreadyCancelled: true, cancelledIds: [], failedIds: [], order: matched });
      return;
    }

    if (requestedMode === 'paper') {
      if (matched) {
        matched.status = 'CANCELLED';
        matched.cancelledReason = reason;
        matched.releasedAtIst = releasedAtIst;
        matched.brokerMessage = `RELEASED · ${reason}`;
        if (matched.signalKey) {
          executedAutoSignalKeys.delete(matched.signalKey);
        }
      }
      res.json({
        ok: true,
        cancelledIds: matched?.brokerOrderId ? [matched.brokerOrderId] : [],
        failedIds: [],
        order: matched,
      });
      return;
    }

    // Live Fyers cancellation via DELETE /api/v3/orders/sync
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (tokenInfo.source === 'oauth' && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, error: 'Forbidden origin for cancelling broker order.' });
      return;
    }
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({
        ok: false,
        error: 'Fyers is not connected. Reconnect Fyers to cancel open live orders.',
      });
      return;
    }

    const idsToCancel =
      rawIds.length > 0
        ? rawIds
        : matched?.brokerOrderIds?.length
        ? matched.brokerOrderIds
        : matched?.brokerOrderId
        ? matched.brokerOrderId
            .split('/')
            .map((s) => s.trim())
            .filter((s) => /^[A-Za-z0-9_-]{3,40}$/.test(s))
        : [];

    if (idsToCancel.length === 0) {
      res.status(400).json({ ok: false, error: 'No valid Fyers order ID provided to cancel.' });
      return;
    }

    const cancelledIds: string[] = [];
    const failedIds: { id: string; message: string }[] = [];

    for (const fyersId of idsToCancel.slice(0, 6)) {
      try {
        const fResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/orders/sync`, {
          method: 'DELETE',
          headers: {
            Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ id: fyersId }),
          signal: AbortSignal.timeout(10_000),
        });
        const data = (await fResp.json()) as { s?: string; message?: string };
        if (fResp.ok && data.s === 'ok') {
          cancelledIds.push(fyersId);
        } else {
          failedIds.push({
            id: fyersId,
            message: data.message || `Cancel failed (HTTP ${fResp.status})`,
          });
        }
      } catch {
        failedIds.push({ id: fyersId, message: 'Network timeout cancelling Fyers order.' });
      }
    }

    const allOk = cancelledIds.length > 0 && failedIds.length === 0;
    if (matched && cancelledIds.length > 0) {
      matched.status = 'CANCELLED';
      matched.cancelledReason = reason;
      matched.releasedAtIst = releasedAtIst;
      matched.brokerMessage =
        failedIds.length > 0
          ? `PARTIAL RELEASE (${cancelledIds.length}/${idsToCancel.length}) · Check Fyers terminal · ${reason}`
          : `RELEASED · ${reason}`;
      if (matched.signalKey) {
        executedAutoSignalKeys.delete(matched.signalKey);
      }
    }

    res.status(allOk ? 200 : cancelledIds.length > 0 ? 207 : 502).json({
      ok: allOk,
      cancelledIds,
      failedIds,
      order: matched,
      error:
        failedIds.length > 0
          ? failedIds.map((f) => `${f.id}: ${f.message}`).join(' | ')
          : undefined,
    });
  });

  app.get('/api/live/scan', async (req: Request, res: Response) => {
    const cfg = sanitizeConfigFromQuery(req.query);
    const force = String(req.query.force ?? '') === '1';
    const cacheKey = JSON.stringify({
      r: cfg.riskPerTrade,
      b: cfg.triggerBufferPct,
      m: cfg.maxMovePct,
      re: cfg.maxReentries,
      e: cfg.emaPeriod,
      x: cfg.exitMode,
      s: cfg.sectorOverride,
      p: cfg.requestedProvider,
      bm: cfg.biasMode,
    });

    if (!force) {
      const hit = scanCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json({ ...hit.data, cached: true });
        return;
      }
    }

    const warnings: string[] = [];
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const providerUsed: 'yfinance' | 'fyers' =
      cfg.requestedProvider === 'fyers' && creds.clientId && tokenInfo.accessToken
        ? 'fyers'
        : 'yfinance';

    if (cfg.requestedProvider === 'fyers' && providerUsed === 'yfinance') {
      warnings.push(
        'Fyers session not connected; scanning live NSE candles via yfinance fallback.'
      );
    }

    // Step 1a: Fetch all 11 NSE Sectoral Indices
    const sectorResults = await mapWithConcurrency(
      SECTOR_DEFINITIONS,
      8,
      async (def) => ({
        def,
        data: await fetchSessionSeries(def.yahooSymbol, providerUsed, tokenInfo.accessToken, force),
      })
    );

    const validSectors = sectorResults.filter((s) => s.data !== null);
    if (validSectors.length === 0) {
      res.status(503).json({
        ok: false,
        error:
          'Live NSE data feed is temporarily unreachable from this server (Yahoo Finance / Fyers returned no intraday candles). Try Retry or test the strategy inside the Replay Desk.',
      });
      return;
    }

    // Step 1b: Fetch Nifty 50 breadth subset at 09:25 IST & live current close
    const breadthResults = await mapWithConcurrency(
      NIFTY_50_BREADTH_SYMBOLS,
      10,
      async (sym) => fetchSessionSeries(sym, providerUsed, tokenInfo.accessToken, force)
    );
    let advances0925 = 0;
    let declines0925 = 0;
    let unchanged0925 = 0;
    let advancesLive = 0;
    let declinesLive = 0;
    let unchangedLive = 0;
    let sumPct0925 = 0;
    let sumPctLive = 0;
    const breadthStocks: BreadthStockItem[] = [];

    for (const item of breadthResults) {
      if (!item) continue;
      const p0925 = round2(item.pctChangeAt0925);
      const pLive = round2(item.latestPctChange);
      sumPct0925 += p0925;
      sumPctLive += pLive;
      if (p0925 > 0) advances0925 += 1;
      else if (p0925 < 0) declines0925 += 1;
      else unchanged0925 += 1;

      if (pLive > 0) advancesLive += 1;
      else if (pLive < 0) declinesLive += 1;
      else unchangedLive += 1;

      breadthStocks.push({
        ticker: item.symbol,
        pctChangeAt0925: p0925,
        pctChangeLive: pLive,
        currentPrice: round2(item.latestClose),
      });
    }

    const breadthSample = breadthStocks.length;
    const advances = advances0925;
    const declines = declines0925;
    const avgChange0925 = breadthSample > 0 ? round2(sumPct0925 / breadthSample) : 0;
    const avgChangeLive = breadthSample > 0 ? round2(sumPctLive / breadthSample) : 0;
    const adRatio0925 = declines0925 > 0 ? round2(advances0925 / declines0925) : null;
    const adRatioLive = declinesLive > 0 ? round2(advancesLive / declinesLive) : null;

    const bias0925: MarketBias =
      advances0925 > declines0925 ? 'LONG' : declines0925 > advances0925 ? 'SHORT' : 'NEUTRAL';
    const biasLive: MarketBias =
      advancesLive > declinesLive ? 'LONG' : declinesLive > advancesLive ? 'SHORT' : 'NEUTRAL';

    // Default ('live') follows real-time Advance/Decline ratio so bearish A/D produces PE/SHORT trades and bullish A/D produces CE/LONG trades
    const fallbackBias0925: MarketBias = advances0925 > declines0925 ? 'LONG' : 'SHORT';
    const bias: MarketBias =
      cfg.biasMode === 'live'
        ? biasLive !== 'NEUTRAL'
          ? biasLive
          : fallbackBias0925
        : fallbackBias0925;
    const optionBias: 'CE' | 'PE' = bias === 'SHORT' ? 'PE' : 'CE';

    const advShareLive = breadthSample > 0 ? advancesLive / breadthSample : 0.5;
    const decShareLive = breadthSample > 0 ? declinesLive / breadthSample : 0.5;
    const netDiff0925 = advances0925 - declines0925;
    const netDiffLive = advancesLive - declinesLive;

    let directionLabel: MarketDirectionLabel = 'Neutral / Choppy';
    if (advShareLive >= 0.65) directionLabel = 'Strong Bullish';
    else if (advShareLive >= 0.54 && netDiffLive > 0) directionLabel = 'Mild Bullish';
    else if (decShareLive >= 0.65) directionLabel = 'Strong Bearish';
    else if (decShareLive >= 0.54 && netDiffLive < 0) directionLabel = 'Mild Bearish';

    let shiftStatus: BreadthShiftStatus = 'Sideways';
    if (bias0925 === 'LONG' && biasLive === 'SHORT') {
      shiftStatus = 'Reversing to Bearish';
    } else if (bias0925 === 'SHORT' && biasLive === 'LONG') {
      shiftStatus = 'Reversing to Bullish';
    } else if (biasLive === 'LONG' && netDiffLive >= netDiff0925 + 3) {
      shiftStatus = 'Strengthening Bullish';
    } else if (biasLive === 'SHORT' && netDiffLive <= netDiff0925 - 3) {
      shiftStatus = 'Strengthening Bearish';
    } else if (biasLive === bias0925 && biasLive !== 'NEUTRAL') {
      shiftStatus = 'Holding Trend';
    }

    const advPctRounded = breadthSample > 0 ? Math.round(advShareLive * 100) : 0;
    const decPctRounded = breadthSample > 0 ? Math.round(decShareLive * 100) : 0;
    let guidance = `Breadth is evenly split — active side: ${optionBias} / ${bias}. Stay selective for volume breakouts.`;
    if (cfg.biasMode === 'live') {
      if (bias === 'SHORT') {
        guidance = `Live A/D ratio favors sellers (${declinesLive} down vs ${advancesLive} up, ${decPctRounded}% declining) — scanner switched to PE / SHORT setups in the weakest 2 sectors.`;
      } else {
        guidance = `Live A/D ratio favors buyers (${advancesLive} up vs ${declinesLive} down, ${advPctRounded}% advancing) — scanner switched to CE / LONG setups in the strongest 2 sectors.`;
      }
    } else if (shiftStatus === 'Reversing to Bearish') {
      guidance = `09:25 lock is LONG (CE), but live sellers now lead (${declinesLive} down vs ${advancesLive} up). Switch to Live A/D mode for PE / SHORT setups.`;
    } else if (shiftStatus === 'Reversing to Bullish') {
      guidance = `09:25 lock is SHORT (PE), but live buyers now lead (${advancesLive} up vs ${declinesLive} down). Switch to Live A/D mode for CE / LONG setups.`;
    } else if (directionLabel === 'Strong Bullish') {
      guidance = `Buyers control ${advPctRounded}% of tracked Nifty heavyweights — strong tailwind for CE / LONG setups.`;
    } else if (directionLabel === 'Strong Bearish') {
      guidance = `Sellers control ${decPctRounded}% of tracked Nifty heavyweights — strong tailwind for PE / SHORT setups.`;
    }

    breadthStocks.sort((a, b) => b.pctChangeLive - a.pctChangeLive);
    const breadth: MarketBreadth = {
      sampleSize: breadthSample,
      advances0925,
      declines0925,
      unchanged0925,
      advancesLive,
      declinesLive,
      unchangedLive,
      adRatio0925,
      adRatioLive,
      avgChange0925,
      avgChangeLive,
      bias0925,
      biasLive,
      directionLabel,
      shiftStatus,
      guidance,
      topGainers: breadthStocks.filter((s) => s.pctChangeLive > 0).slice(0, 6),
      topLosers: [...breadthStocks].reverse().filter((s) => s.pctChangeLive < 0).slice(0, 6),
      stocks: breadthStocks,
    };

    const sectorRankings: SectorInfo[] = validSectors.map(({ def, data }) => ({
      name: def.name,
      indexSymbol: def.yahooSymbol,
      changePct: cfg.biasMode === 'live' ? data!.latestPctChange : data!.pctChangeAt0925,
      advances: 0,
      declines: 0,
    }));

    sectorRankings.sort((a, b) =>
      bias === 'LONG' ? b.changePct - a.changePct : a.changePct - b.changePct
    );

    const chosenSectorDefs = cfg.sectorOverride
      ? [SECTOR_DEFINITIONS.find((d) => d.name === cfg.sectorOverride)].filter(
          (d): d is (typeof SECTOR_DEFINITIONS)[number] => Boolean(d)
        )
      : sectorRankings
          .slice(0, 2)
          .map((r) => SECTOR_DEFINITIONS.find((d) => d.name === r.name))
          .filter((d): d is (typeof SECTOR_DEFINITIONS)[number] => Boolean(d));

    if (chosenSectorDefs.length === 0) {
      chosenSectorDefs.push(SECTOR_DEFINITIONS[0]);
    }

    const chosenSectorInfo =
      sectorRankings.find((s) => s.name === chosenSectorDefs[0].name) ?? sectorRankings[0];

    const selectedSectors = chosenSectorDefs.map((def) => {
      const info = sectorRankings.find((s) => s.name === def.name);
      return { name: def.name, changePct: info?.changePct ?? 0 };
    });

    // Step 1c: Collect bifurcated F&O Intraday + Stock Intraday (Cash) across Top 2 sectors
    const symbolMeta = new Map<string, { segment: 'FNO' | 'CASH'; sectorName: string }>();
    for (const def of chosenSectorDefs) {
      for (const sym of def.foStocks) {
        if (!symbolMeta.has(sym)) {
          symbolMeta.set(sym, { segment: 'FNO', sectorName: def.name });
        }
      }
      for (const sym of def.cashStocks) {
        if (!symbolMeta.has(sym)) {
          symbolMeta.set(sym, { segment: 'CASH', sectorName: def.name });
        }
      }
    }

    const targetSymbols = Array.from(symbolMeta.keys());
    const stockSeriesRaw = await mapWithConcurrency(
      targetSymbols,
      8,
      async (sym) => fetchSessionSeries(sym, providerUsed, tokenInfo.accessToken, force)
    );
    const validStocks = stockSeriesRaw.filter((s): s is RawSessionSeries => s !== null);

    if (validStocks.length === 0) {
      res.status(503).json({
        ok: false,
        error: `No intraday 5m candles returned for stocks in ${chosenSectorDefs.map((d) => d.name).join(' & ')}.`,
      });
      return;
    }

    const sessionDate = validStocks[0].sessionDate;
    const snapshots: TradeSnapshot[] = validStocks.map((series) => {
      const meta = symbolMeta.get(series.symbol);
      const fixture: StockFixture = {
        ticker: series.symbol,
        company: series.symbol.replace(/\.NS$/i, ''),
        prevClose: series.prevClose,
        pctChangeAt0925: series.pctChangeAt0925,
        candles: series.candles,
      };
      const evaluated = evaluateStockReplay(fixture, bias, cfg, series.candles.length - 1);
      return {
        ...evaluated,
        segment: meta?.segment ?? getStockSegment(series.symbol),
        sectorName: meta?.sectorName ?? chosenSectorDefs[0].name,
      };
    });

    // Prioritize Top Losers (SHORT/PE) or Top Gainers (LONG/CE) inside selected sectors
    snapshots.sort((a, b) => {
      const aPct = cfg.biasMode === 'live' ? a.pctChange : a.pctChangeAt0925;
      const bPct = cfg.biasMode === 'live' ? b.pctChange : b.pctChangeAt0925;
      return bias === 'LONG' ? bPct - aPct : aPct - bPct;
    });

    const alerts: TradeAlert[] = snapshots
      .flatMap((snap) => buildAlertsFromSnapshot(snap, bias, sessionDate))
      .sort((a, b) => {
        const tCmp = b.time.localeCompare(a.time);
        if (tCmp !== 0) return tCmp;
        const prio: Record<AlertKind, number> = {
          ENTRY_TRIGGERED: 0,
          LOWEST_VOL_SIGNAL: 1,
          ORDER_TRAILED: 2,
          TARGET_1_2_BOOKED: 3,
          SL_HIT: 4,
          LOCKED_MAX_SL: 5,
          EXIT_EMA10: 6,
          EXIT_TIME: 7,
        };
        return prio[a.kind] - prio[b.kind];
      });

    void maybeSendTelegramAlerts(alerts);

    const ist = getIstNowParts();
    const isTodaySession = sessionDate === ist.dateStr;
    const marketStatusLabel =
      ist.isMarketOpen && isTodaySession
        ? `LIVE MARKET · ${ist.timeHms} IST`
        : `LATEST SESSION (${sessionDate}) · MARKET CLOSED`;

    const payload: LiveScanResponse = {
      ok: true,
      providerUsed,
      sessionDate,
      fetchedAtIst: `${ist.dateStr} ${ist.timeHms} IST`,
      isMarketOpen: ist.isMarketOpen && isTodaySession,
      marketStatusLabel,
      niftyAdvances: advances,
      niftyDeclines: declines,
      breadthSampleSize: breadthSample,
      breadth,
      bias,
      biasMode: cfg.biasMode,
      optionBias,
      selectedSector: chosenSectorDefs.map((d) => d.name).join(' + '),
      selectedSectors,
      sectorChangePct: chosenSectorInfo.changePct,
      sectorRankings,
      snapshots,
      alerts,
      warnings,
      cached: false,
    };

    scanCache.set(cacheKey, { data: payload, expiresAt: Date.now() + SCAN_CACHE_MS });
    res.json(payload);
  });

  registerNiftyRoutes(app, {
    getFyersCredentials,
    getActiveFyersToken,
    fyersFetch: (url, init) => fyersFetch(url, init as never),
  });

  registerHourlyScannerRoutes(app, {
    getFyersCredentials,
    getActiveFyersToken,
    fyersFetch: (url, init) => fyersFetch(url, init as never),
  });

  registerBearishFuturesRoutes(app);

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ ok: false, error: 'API route not found.' });
  });

  return app;
}
