// Isolated Fyers Data, Option Chain & Execution adapter for NIFTY 50 Dual-SuperTrend Screener.
// Reuses existing authenticated Fyers session/token helpers and static IP proxy `fyersFetch` without modifying them.
import type { Express, Request, Response } from 'express';
import { getIstNowParts } from '../src/lib/nseUniverse.js';
import type { NiftyCandle } from '../src/lib/niftyIndicators.js';
import {
  runNiftyBacktest,
  type NiftyBacktestReport,
} from '../src/lib/niftyBacktestEngine.js';
import type {
  NiftyExpiryItem,
  NiftyMarketPayload,
  NiftyOptionChainLeg,
  NiftyOptionStrikeRow,
  NiftyStrikeMode,
  NiftyTimeframe,
} from '../src/lib/niftyScreenerEngine.js';
import { getFyersOptionMaster } from './fyersMaster.js';
import { isAllowedRequestOrigin } from './oauthHelpers.js';

const FYERS_API_HOST = 'https://api-t1.fyers.in';
const NIFTY_SPOT_SYMBOL = 'NSE:NIFTY50-INDEX';
const NIFTY_ORDER_SYMBOL_RE = /^NSE:NIFTY[A-Z0-9-]{4,32}$/;
const DEFAULT_NIFTY_LOT_SIZE = 75;

export interface NiftyRouteDeps {
  getFyersCredentials: () => { clientId: string; secretKey: string; redirectUri: string };
  getActiveFyersToken: (req: Request) => { accessToken: string; source: 'oauth' | 'env' | 'none' };
  fyersFetch: (
    url: string,
    init?: Record<string, unknown>
  ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

const IST_FORMATTER_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const IST_FORMATTER_HM = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatIstDate(epochSec: number): string {
  return IST_FORMATTER_DATE.format(new Date(epochSec * 1000));
}

function formatIstHm(epochSec: number): string {
  return IST_FORMATTER_HM.format(new Date(epochSec * 1000));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

interface TimeframeSpec {
  tf: NiftyTimeframe;
  resolution: '5' | '15';
  barSec: number;
  lastStartHm: string;
  spotRangeDays: number;
  optRangeDays: number;
  yahooRange: '15d' | '60d';
}

function resolveNiftyTimeframe(raw: unknown): TimeframeSpec {
  const s = String(raw ?? '5m').trim().toLowerCase();
  if (s === '15m' || s === '15') {
    return {
      tf: '15m',
      resolution: '15',
      barSec: 900,
      lastStartHm: '15:15',
      spotRangeDays: 30,
      optRangeDays: 14,
      yahooRange: '60d',
    };
  }
  return {
    tf: '5m',
    resolution: '5',
    barSec: 300,
    lastStartHm: '15:25',
    spotRangeDays: 14,
    optRangeDays: 7,
    yahooRange: '15d',
  };
}

/** Return the exact epoch second immediately before the current forming candle */
function getLastCompletedBoundarySec(barSec: number): number {
  const nowSec = Math.floor(Date.now() / 1000);
  const currentBucketStart = Math.floor(nowSec / barSec) * barSec;
  return currentBucketStart - 1;
}

/** Keep only valid completed NSE trading session candles for the requested timeframe */
function filterCompletedNseBars(
  raw: NiftyCandle[],
  completedCutoffSec: number,
  barSec: number,
  lastStartHm: string
): NiftyCandle[] {
  const byTs = new Map<number, NiftyCandle>();
  for (const c of raw) {
    if (!Number.isFinite(c.timestamp) || !Number.isFinite(c.close) || c.close <= 0) continue;
    // Exclude any candle whose bar has not closed yet
    if (c.timestamp + barSec > completedCutoffSec + 1) continue;
    if (c.timeHm < '09:15' || c.timeHm > lastStartHm) continue;
    byTs.set(c.timestamp, c);
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/** Parse Fyers /data/history candle array `[ts, o, h, l, c, v]` */
function parseFyersHistoryCandles(rows: number[][]): NiftyCandle[] {
  return rows
    .filter((r) => Array.isArray(r) && r.length >= 5)
    .map((r) => {
      const ts = Math.floor(Number(r[0]));
      return {
        timestamp: ts,
        dateStr: formatIstDate(ts),
        timeHm: formatIstHm(ts),
        open: round2(Number(r[1])),
        high: round2(Number(r[2])),
        low: round2(Number(r[3])),
        close: round2(Number(r[4])),
        volume: Number.isFinite(Number(r[5])) && Number(r[5]) > 0 ? Number(r[5]) : 0,
      };
    });
}

/** Fallback: Yahoo Finance ^NSEI intraday candles when Fyers is not yet connected */
async function fetchYahooNiftyFallback(
  completedCutoffSec: number,
  tfSpec: TimeframeSpec
): Promise<NiftyCandle[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI?interval=${tfSpec.tf}&range=${tfSpec.yahooRange}`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: (number | null)[];
            high?: (number | null)[];
            low?: (number | null)[];
            close?: (number | null)[];
            volume?: (number | null)[];
          }>;
        };
      }>;
    };
  };
  const r = json.chart?.result?.[0];
  const tsList = r?.timestamp ?? [];
  const q = r?.indicators?.quote?.[0];
  if (!q || tsList.length === 0) return [];
  const raw: NiftyCandle[] = [];
  for (let i = 0; i < tsList.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || c <= 0) continue;
    const ts = Math.floor(tsList[i]);
    raw.push({
      timestamp: ts,
      dateStr: formatIstDate(ts),
      timeHm: formatIstHm(ts),
      open: round2(o),
      high: round2(h),
      low: round2(l),
      close: round2(c),
      volume: Number(q.volume?.[i]) > 0 ? Number(q.volume?.[i]) : 0,
    });
  }
  return filterCompletedNseBars(raw, completedCutoffSec, tfSpec.barSec, tfSpec.lastStartHm);
}

/** Resolve front-month active NIFTY Futures symbol (e.g. NSE:NIFTY27JANFUT) from Fyers option master */
async function resolveFrontMonthNiftyFuturesSymbol(): Promise<{
  symbol: string | null;
  lotSize: number;
}> {
  try {
    const master = await getFyersOptionMaster();
    if (!master) return { symbol: null, lotSize: DEFAULT_NIFTY_LOT_SIZE };
    for (const [k, meta] of master.byUnderlyingMonth.entries()) {
      if (k.startsWith('NIFTY|') && meta.lotSize > 0) {
        return { symbol: null, lotSize: meta.lotSize };
      }
    }
    return { symbol: null, lotSize: DEFAULT_NIFTY_LOT_SIZE };
  } catch {
    return { symbol: null, lotSize: DEFAULT_NIFTY_LOT_SIZE };
  }
}

/** Build candidate current-month NIFTY FUT symbol (Fyers format: NSE:NIFTY<YY><MMM>FUT) */
function getCurrentNiftyFuturesCandidates(): string[] {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const now = new Date();
  const istDate = formatIstDate(Math.floor(now.getTime() / 1000));
  const [yStr, mStr] = istDate.split('-');
  const y = Number(yStr);
  const m = Number(mStr) - 1;
  const nextM = (m + 1) % 12;
  const nextY = m === 11 ? y + 1 : y;
  return [
    `NSE:NIFTY${String(y).slice(-2)}${months[m]}FUT`,
    `NSE:NIFTY${String(nextY).slice(-2)}${months[nextM]}FUT`,
  ];
}

export function registerNiftyRoutes(app: Express, deps: NiftyRouteDeps): void {
  const { getFyersCredentials, getActiveFyersToken, fyersFetch } = deps;

  /**
   * GET /api/nifty/data?timeframe=5m|15m&useFuturesProxy=0|1&expiryTs=...&skipChain=0|1
   * Returns completed 5m or 15m candles, live spot LTP, expiryData, and live ATM option chain.
   */
  app.get('/api/nifty/data', async (req: Request, res: Response) => {
    const tfSpec = resolveNiftyTimeframe(req.query.timeframe);
    const useFuturesProxy = String(req.query.useFuturesProxy ?? '0') === '1';
    const skipChain = String(req.query.skipChain ?? '0') === '1';
    const requestedExpiryTs = String(req.query.expiryTs ?? '').trim();
    const rawStrikeMode = String(req.query.strikeMode ?? 'ATM+1').trim().toUpperCase();
    const strikeMode: NiftyStrikeMode =
      rawStrikeMode === 'ATM' || rawStrikeMode === 'ITM-1' ? rawStrikeMode : 'ATM+1';
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const ist = getIstNowParts();
    const warnings: string[] = [];

    const completedCutoffSec = getLastCompletedBoundarySec(tfSpec.barSec);
    // Lookback window ensures >= 200 completed candles even across holiday weekends
    const rangeFromSec = completedCutoffSec - tfSpec.spotRangeDays * 24 * 60 * 60;

    let candles: NiftyCandle[] = [];
    let spotLtp = 0;
    let source: 'fyers' | 'yahoo_fallback' = 'yahoo_fallback';
    let volumeSource: 'index' | 'futures_proxy' | 'unavailable' = 'unavailable';
    let futuresSymbol: string | null = null;
    let expiryData: NiftyExpiryItem[] = [];
    let selectedExpiry: string | null = null;
    let atmStrike: number | null = null;
    let optionChain: NiftyOptionStrikeRow[] = [];
    let recommendedCe: NiftyOptionChainLeg | null = null;
    let recommendedPe: NiftyOptionChainLeg | null = null;

    const { lotSize } = await resolveFrontMonthNiftyFuturesSymbol();

    if (creds.clientId && tokenInfo.accessToken) {
      const authHeader = {
        Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
        Accept: 'application/json',
      };

      // 1) Fetch completed intraday history for NSE:NIFTY50-INDEX
      try {
        const histUrl = new URL(`${FYERS_API_HOST}/data/history`);
        histUrl.searchParams.set('symbol', NIFTY_SPOT_SYMBOL);
        histUrl.searchParams.set('resolution', tfSpec.resolution);
        histUrl.searchParams.set('date_format', '0');
        histUrl.searchParams.set('range_from', String(rangeFromSec));
        histUrl.searchParams.set('range_to', String(completedCutoffSec));
        histUrl.searchParams.set('cont_flag', '1');

        const hResp = await fyersFetch(histUrl.toString(), {
          method: 'GET',
          headers: authHeader,
          signal: AbortSignal.timeout(10_000),
        });
        if (hResp.ok) {
          const hJson = (await hResp.json()) as { s?: string; candles?: number[][] };
          if (hJson.s === 'ok' && Array.isArray(hJson.candles)) {
            candles = filterCompletedNseBars(
              parseFyersHistoryCandles(hJson.candles),
              completedCutoffSec,
              tfSpec.barSec,
              tfSpec.lastStartHm
            );
            if (candles.length > 0) {
              source = 'fyers';
              const hasVol = candles.some((c) => c.volume > 0);
              volumeSource = hasVol ? 'index' : 'unavailable';
            }
          }
        }
      } catch {
        warnings.push('Fyers history request timed out — trying fallback.');
      }

      // 2) Optional Futures Proxy for VWAP/Volume if spot index returns 0 volume or user toggled Futures proxy
      if (candles.length > 0 && (useFuturesProxy || volumeSource === 'unavailable')) {
        for (const candSym of getCurrentNiftyFuturesCandidates()) {
          try {
            const futUrl = new URL(`${FYERS_API_HOST}/data/history`);
            futUrl.searchParams.set('symbol', candSym);
            futUrl.searchParams.set('resolution', tfSpec.resolution);
            futUrl.searchParams.set('date_format', '0');
            futUrl.searchParams.set('range_from', String(rangeFromSec));
            futUrl.searchParams.set('range_to', String(completedCutoffSec));
            futUrl.searchParams.set('cont_flag', '1');
            const fResp = await fyersFetch(futUrl.toString(), {
              method: 'GET',
              headers: authHeader,
              signal: AbortSignal.timeout(8_000),
            });
            if (!fResp.ok) continue;
            const fJson = (await fResp.json()) as { s?: string; candles?: number[][] };
            if (fJson.s !== 'ok' || !Array.isArray(fJson.candles) || fJson.candles.length === 0) continue;
            const futBars = filterCompletedNseBars(
              parseFyersHistoryCandles(fJson.candles),
              completedCutoffSec,
              tfSpec.barSec,
              tfSpec.lastStartHm
            );
            if (!futBars.some((b) => b.volume > 0)) continue;
            const futVolByTs = new Map(futBars.map((b) => [b.timestamp, b.volume]));
            candles = candles.map((c) => ({
              ...c,
              volume: futVolByTs.get(c.timestamp) ?? c.volume,
            }));
            futuresSymbol = candSym;
            volumeSource = 'futures_proxy';
            break;
          } catch {
            // Try next futures month candidate
          }
        }
        if (useFuturesProxy && volumeSource !== 'futures_proxy') {
          warnings.push('Could not load NIFTY Futures volume proxy — showing index volume.');
        }
      }

      // 3) Live NIFTY Spot LTP via /data/quotes
      try {
        const qUrl = new URL(`${FYERS_API_HOST}/data/quotes`);
        qUrl.searchParams.set('symbols', NIFTY_SPOT_SYMBOL);
        const qResp = await fyersFetch(qUrl.toString(), {
          method: 'GET',
          headers: authHeader,
          signal: AbortSignal.timeout(6_000),
        });
        if (qResp.ok) {
          const qJson = (await qResp.json()) as {
            s?: string;
            d?: Array<{ s?: string; v?: { lp?: number } }>;
          };
          const lp = Number(qJson.d?.[0]?.v?.lp);
          if (qJson.s === 'ok' && Number.isFinite(lp) && lp > 0) {
            spotLtp = round2(lp);
          }
        }
      } catch {
        // Fallback to last completed candle close
      }

      // 4) Live Option Chain with Greeks & expiryData (skipped on lightweight cross-check calls)
      if (!skipChain) {
      try {
        const ocUrl = new URL(`${FYERS_API_HOST}/data/options-chain-v3`);
        ocUrl.searchParams.set('symbol', NIFTY_SPOT_SYMBOL);
        ocUrl.searchParams.set('strikecount', '5');
        ocUrl.searchParams.set('greeks', '1');
        if (requestedExpiryTs) {
          ocUrl.searchParams.set('timestamp', requestedExpiryTs);
        }
        const ocResp = await fyersFetch(ocUrl.toString(), {
          method: 'GET',
          headers: authHeader,
          signal: AbortSignal.timeout(8_000),
        });
        if (ocResp.ok) {
          const ocJson = (await ocResp.json()) as {
            s?: string;
            data?: {
              expiryData?: Array<{ date?: string; expiry?: string | number; timestamp?: string | number }>;
              optionsChain?: Array<{
                symbol?: string;
                strike_price?: number;
                option_type?: string;
                ltp?: number;
                bid?: number;
                ask?: number;
                oi?: number;
                volume?: number;
                greeks?: { delta?: number; iv?: number };
                delta?: number;
                iv?: number;
              }>;
            };
          };
          const rawExpiries = ocJson.data?.expiryData ?? [];
          expiryData = rawExpiries
            .map((e) => ({
              date: String(e.date ?? ''),
              expiry: String(e.expiry ?? e.timestamp ?? ''),
            }))
            .filter((e) => e.date && e.expiry);
          selectedExpiry =
            (requestedExpiryTs && expiryData.some((e) => e.expiry === requestedExpiryTs)
              ? requestedExpiryTs
              : expiryData[0]?.expiry) ?? null;

          const chainRows = ocJson.data?.optionsChain ?? [];
          const strikeMap = new Map<number, NiftyOptionStrikeRow>();
          for (const row of chainRows) {
            const strike = Number(row.strike_price);
            const optType = String(row.option_type ?? '').toUpperCase();
            const sym = String(row.symbol ?? '').trim().toUpperCase();
            if (!Number.isFinite(strike) || strike <= 0 || !sym) continue;
            if (optType !== 'CE' && optType !== 'PE') continue;

            const leg: NiftyOptionChainLeg = {
              symbol: sym,
              ltp: round2(Number(row.ltp) || 0),
              bid: Number(row.bid) > 0 ? round2(Number(row.bid)) : undefined,
              ask: Number(row.ask) > 0 ? round2(Number(row.ask)) : undefined,
              delta: Number.isFinite(Number(row.greeks?.delta ?? row.delta))
                ? round2(Number(row.greeks?.delta ?? row.delta))
                : undefined,
              iv: Number.isFinite(Number(row.greeks?.iv ?? row.iv))
                ? round2(Number(row.greeks?.iv ?? row.iv))
                : undefined,
              oi: Number(row.oi) > 0 ? Number(row.oi) : undefined,
              volume: Number(row.volume) > 0 ? Number(row.volume) : undefined,
            };

            const existing = strikeMap.get(strike) ?? { strike, ce: null, pe: null };
            if (optType === 'CE') existing.ce = leg;
            else existing.pe = leg;
            strikeMap.set(strike, existing);
          }

          optionChain = Array.from(strikeMap.values()).sort((a, b) => a.strike - b.strike);
        }
      } catch {
        warnings.push('Live NIFTY option chain temporarily unavailable.');
      }
      }
    }

    // Fallback to Yahoo Finance ^NSEI candles if Fyers disconnected or history failed
    if (candles.length === 0) {
      try {
        candles = await fetchYahooNiftyFallback(completedCutoffSec, tfSpec);
        source = 'yahoo_fallback';
        volumeSource = candles.some((c) => c.volume > 0) ? 'index' : 'unavailable';
        if (!creds.clientId || !tokenInfo.accessToken) {
          warnings.push(
            `Fyers not connected — showing Yahoo Finance ^NSEI ${tfSpec.tf} candles for indicators & paper testing. Connect Fyers for live option chain & order execution.`
          );
        }
      } catch {
        res.status(502).json({
          ok: false,
          error: `Unable to fetch NIFTY 50 ${tfSpec.tf} candles from Fyers or Yahoo Finance.`,
        });
        return;
      }
    }

    if (spotLtp <= 0 && candles.length > 0) {
      spotLtp = candles[candles.length - 1].close;
    }

    // Trim to most recent 260 completed candles (keeps payload fast while fully stabilizing ST, VWAP, RSI/WMA)
    if (candles.length > 260) {
      candles = candles.slice(-260);
    }

    // Resolve closest ATM strike + selected strikeMode (default ATM+1: CE = ATM+50, PE = ATM-50)
    let recommendedCeStrike: number | null = null;
    let recommendedPeStrike: number | null = null;
    const applyStrikeOffset = (atm: number) => {
      if (strikeMode === 'ATM+1') {
        recommendedCeStrike = atm + 50;
        recommendedPeStrike = atm - 50;
      } else if (strikeMode === 'ITM-1') {
        recommendedCeStrike = atm - 50;
        recommendedPeStrike = atm + 50;
      } else {
        recommendedCeStrike = atm;
        recommendedPeStrike = atm;
      }
    };

    if (optionChain.length > 0 && spotLtp > 0) {
      let best = optionChain[0];
      let bestDist = Math.abs(best.strike - spotLtp);
      for (const row of optionChain) {
        const d = Math.abs(row.strike - spotLtp);
        if (d < bestDist) {
          best = row;
          bestDist = d;
        }
      }
      atmStrike = best.strike;
      applyStrikeOffset(atmStrike);
      const ceRow = optionChain.find((r) => r.strike === recommendedCeStrike) ?? best;
      const peRow = optionChain.find((r) => r.strike === recommendedPeStrike) ?? best;
      recommendedCe = ceRow.ce ?? best.ce;
      recommendedPe = peRow.pe ?? best.pe;
      recommendedCeStrike = ceRow.strike;
      recommendedPeStrike = peRow.strike;
    } else if (spotLtp > 0) {
      // Standard 50-point strike rounding strictly for preview display when Fyers is disconnected
      atmStrike = Math.round(spotLtp / 50) * 50;
      applyStrikeOffset(atmStrike);
    }

    const lastCandle = candles.at(-1) ?? null;
    const payload: NiftyMarketPayload = {
      ok: true,
      timeframe: tfSpec.tf,
      source,
      volumeSource,
      futuresSymbol,
      spotSymbol: NIFTY_SPOT_SYMBOL,
      spotLtp,
      marketOpen: ist.isMarketOpen,
      sessionDate: lastCandle?.dateStr ?? ist.dateStr,
      fetchedAtIst: `${ist.dateStr} ${ist.timeHms} IST`,
      lastClosedCandleTime: lastCandle ? `${lastCandle.dateStr} ${lastCandle.timeHm}` : null,
      lotSize,
      candles,
      expiryData,
      selectedExpiry,
      atmStrike,
      strikeMode,
      recommendedCeStrike,
      recommendedPeStrike,
      optionChain,
      recommendedCe,
      recommendedPe,
      warnings,
    };

    res.json(payload);
  });

  /**
   * GET /api/nifty/ltp?symbols=NSE:NIFTY50-INDEX,NSE:NIFTY...
   * Fast live LTP polling for active option position P&L & SL/Target tracking (no token exposure).
   */
  app.get('/api/nifty/ltp', async (req: Request, res: Response) => {
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({ ok: false, ltpMap: {}, error: 'Fyers not connected.' });
      return;
    }

    const rawSymbols = String(req.query.symbols ?? NIFTY_SPOT_SYMBOL)
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s === NIFTY_SPOT_SYMBOL || NIFTY_ORDER_SYMBOL_RE.test(s))
      .slice(0, 10);

    if (rawSymbols.length === 0) {
      res.status(400).json({ ok: false, ltpMap: {}, error: 'No valid NIFTY symbol provided.' });
      return;
    }

    try {
      const qUrl = new URL(`${FYERS_API_HOST}/data/quotes`);
      qUrl.searchParams.set('symbols', rawSymbols.join(','));
      const qResp = await fyersFetch(qUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (!qResp.ok) {
        res.status(502).json({ ok: false, ltpMap: {}, error: `Fyers quotes HTTP ${qResp.status}` });
        return;
      }
      const qJson = (await qResp.json()) as {
        s?: string;
        d?: Array<{ n?: string; s?: string; v?: { lp?: number } }>;
      };
      const ltpMap: Record<string, number> = {};
      if (qJson.s === 'ok' && Array.isArray(qJson.d)) {
        for (const item of qJson.d) {
          const sym = String(item.n ?? '').trim().toUpperCase();
          const lp = Number(item.v?.lp);
          if (sym && item.s === 'ok' && Number.isFinite(lp) && lp > 0) {
            ltpMap[sym] = round2(lp);
          }
        }
      }
      res.json({ ok: true, ltpMap, fetchedAt: Date.now() });
    } catch {
      res.status(502).json({ ok: false, ltpMap: {}, error: 'Quote request timed out.' });
    }
  });

  /**
   * POST /api/nifty/order
   * Executes NIFTY ATM Option entry (BUY) or exit (SELL) in Paper mode or Live Fyers mode via existing proxy.
   */
  app.post('/api/nifty/order', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode: 'paper' | 'live' = String(body.mode ?? 'paper').toLowerCase() === 'live' ? 'live' : 'paper';
    const side = String(body.side ?? '').trim().toUpperCase();
    const symbol = String(body.symbol ?? '').trim().toUpperCase();
    const qty = Math.round(Number(body.qty));
    const entryLtp = roundTick(Math.max(0.05, Number(body.price) || 0.05));
    const slPoints = Math.max(0, Number(body.slPoints) || 0);
    const tpPoints = Math.max(0, Number(body.tpPoints) || 0);

    if (side !== 'BUY' && side !== 'SELL') {
      res.status(400).json({ ok: false, error: 'Side must be BUY or SELL.' });
      return;
    }
    if (!NIFTY_ORDER_SYMBOL_RE.test(symbol)) {
      res.status(400).json({ ok: false, error: 'Invalid NIFTY option symbol format.' });
      return;
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 15_000) {
      res.status(400).json({ ok: false, error: 'Invalid NIFTY option quantity.' });
      return;
    }

    const rawOrderType = String(body.orderType ?? 'LIMIT').trim().toUpperCase();
    const requestedOrderType: 'LIMIT' | 'STOP_LIMIT' | 'MARKET' =
      rawOrderType === 'MARKET'
        ? 'MARKET'
        : rawOrderType === 'STOP_LIMIT'
          ? 'STOP_LIMIT'
          : 'LIMIT';
    const rawStopPrice = Number(body.stopPrice ?? 0);
    const rawLimitPrice = Number(body.limitPrice ?? body.price ?? 0);

    if (requestedOrderType === 'STOP_LIMIT' && side === 'BUY') {
      if (!Number.isFinite(rawStopPrice) || rawStopPrice <= 0) {
        res.status(400).json({ ok: false, error: 'Valid trigger stopPrice (signal candle high) required for SL-Limit BUY.' });
        return;
      }
    }

    const initialStopTick =
      requestedOrderType === 'STOP_LIMIT' && side === 'BUY' ? roundTick(Math.max(0.05, rawStopPrice)) : 0;
    const initialLimitTick =
      requestedOrderType === 'STOP_LIMIT' && side === 'BUY'
        ? Number.isFinite(rawLimitPrice) && rawLimitPrice >= initialStopTick
          ? roundTick(rawLimitPrice)
          : roundTick(Math.max(initialStopTick + 0.05, initialStopTick * 1.01))
        : entryLtp;

    const istNow = getIstNowParts();
    const submittedAtIst = `${istNow.dateStr} ${istNow.timeHms} IST`;

    if (mode === 'paper') {
      const paperEffectiveType: 'LIMIT' | 'STOP_LIMIT' | 'MARKET' =
        requestedOrderType === 'STOP_LIMIT' && side === 'BUY' && entryLtp >= initialStopTick
          ? 'LIMIT'
          : requestedOrderType;
      const paperStop = paperEffectiveType === 'STOP_LIMIT' ? initialStopTick : 0;
      const paperLimit = paperEffectiveType === 'STOP_LIMIT' ? initialLimitTick : entryLtp;
      const orderId = `NSIM-${Math.floor(100000 + Math.random() * 899999)}`;
      res.json({
        ok: true,
        mode: 'paper',
        orderType: paperEffectiveType,
        brokerOrderId: orderId,
        stopPrice: paperStop || undefined,
        limitPrice: paperLimit,
        fillPrice: paperEffectiveType === 'STOP_LIMIT' ? paperStop : paperLimit,
        slippagePts: 0,
        brokerStatus: 'SIMULATED',
        submittedAtIst,
        message:
          paperEffectiveType === 'STOP_LIMIT'
            ? `Paper SL-Limit ${side} ${qty} ${symbol} · Trigger ₹${paperStop.toFixed(2)} → Limit ₹${paperLimit.toFixed(2)}`
            : requestedOrderType === 'STOP_LIMIT' && paperEffectiveType === 'LIMIT'
              ? `Paper BUY LIMIT ${qty} ${symbol} @ ₹${paperLimit.toFixed(2)} (LTP already crossed signal high ₹${initialStopTick.toFixed(2)})`
              : `Paper ${paperEffectiveType} ${side} ${qty} ${symbol} @ ₹${paperLimit.toFixed(2)} (0 slippage)`,
      });
      return;
    }

    // Live mode safety checks
    if (body.confirmLive !== true) {
      res.status(400).json({ ok: false, error: 'Explicit live confirmation required.' });
      return;
    }
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (tokenInfo.source === 'oauth' && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, error: 'Forbidden origin for live NIFTY order.' });
      return;
    }
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({ ok: false, error: 'Fyers is not connected.' });
      return;
    }

    // Fetch exact live Fyers quote right before pushing order (prevents invalid SL-Limit if LTP already crossed trigger high)
    let liveLp = 0;
    if (requestedOrderType === 'LIMIT' || requestedOrderType === 'STOP_LIMIT') {
      try {
        const qUrl = new URL(`${FYERS_API_HOST}/data/quotes`);
        qUrl.searchParams.set('symbols', symbol);
        const qResp = await fyersFetch(qUrl.toString(), {
          method: 'GET',
          headers: {
            Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(4_000),
        });
        if (qResp.ok) {
          const qJson = (await qResp.json()) as {
            s?: string;
            d?: Array<{ n?: string; s?: string; v?: { lp?: number } }>;
          };
          const lpVal = Number(qJson.d?.[0]?.v?.lp);
          if (qJson.s === 'ok' && Number.isFinite(lpVal) && lpVal > 0) {
            liveLp = roundTick(lpVal);
          }
        }
      } catch {
        // Fall back to validated UI price if quote request times out
      }
    }

    let effectiveOrderType: 'LIMIT' | 'STOP_LIMIT' | 'MARKET' = requestedOrderType;
    let exactStopPrice = 0;
    let exactLimitPrice = entryLtp;
    let autoDowngradedNote = '';

    if (requestedOrderType === 'STOP_LIMIT' && side === 'BUY') {
      const refLtp = liveLp > 0 ? liveLp : entryLtp;
      if (refLtp >= initialStopTick) {
        // Option already crossed the signal candle high -> place direct BUY LIMIT at live quote
        effectiveOrderType = 'LIMIT';
        exactStopPrice = 0;
        exactLimitPrice = refLtp;
        autoDowngradedNote = ` (LTP ₹${refLtp.toFixed(2)} crossed signal high ₹${initialStopTick.toFixed(2)} → BUY LIMIT)`;
      } else {
        effectiveOrderType = 'STOP_LIMIT';
        exactStopPrice = initialStopTick;
        exactLimitPrice = initialLimitTick;
      }
    } else if (requestedOrderType === 'LIMIT') {
      exactLimitPrice = liveLp > 0 ? liveLp : entryLtp;
    } else {
      exactLimitPrice = 0;
    }

    const payload: Record<string, unknown> = {
      symbol,
      qty,
      type: effectiveOrderType === 'MARKET' ? 2 : effectiveOrderType === 'STOP_LIMIT' ? 4 : 1, // 4 = SL-Limit, 1 = LIMIT, 2 = MARKET
      side: side === 'BUY' ? 1 : -1,
      productType: 'INTRADAY',
      limitPrice: effectiveOrderType === 'MARKET' ? 0 : exactLimitPrice,
      stopPrice: effectiveOrderType === 'STOP_LIMIT' ? exactStopPrice : 0,
      validity: 'DAY',
      disclosedQty: 0,
      offlineOrder: false,
    };
    if (side === 'BUY') {
      if (slPoints >= 0.05) payload.stopLoss = roundTick(slPoints);
      if (tpPoints >= 0.05) payload.takeProfit = roundTick(tpPoints);
    }

    try {
      const fResp = await fyersFetch(`${FYERS_API_HOST}/api/v3/orders/sync`, {
        method: 'POST',
        headers: {
          Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
      });
      const data = (await fResp.json()) as { s?: string; id?: string; message?: string; code?: number };
      if (!fResp.ok || data.s !== 'ok') {
        res.status(502).json({
          ok: false,
          mode: 'live',
          orderType: effectiveOrderType,
          stopPrice: exactStopPrice || undefined,
          limitPrice: exactLimitPrice,
          brokerStatus: 'REJECTED',
          submittedAtIst,
          error: data.message || `Fyers rejected NIFTY order (HTTP ${fResp.status})`,
        });
        return;
      }
      res.json({
        ok: true,
        mode: 'live',
        orderType: effectiveOrderType,
        brokerOrderId: data.id || 'OK',
        stopPrice: exactStopPrice || undefined,
        limitPrice: exactLimitPrice,
        fillPrice: effectiveOrderType === 'STOP_LIMIT' ? exactStopPrice : exactLimitPrice,
        slippagePts: 0,
        brokerStatus: 'SUBMITTED',
        submittedAtIst,
        message:
          effectiveOrderType === 'STOP_LIMIT'
            ? `Live Fyers SL-Limit ${side} ${qty} ${symbol} · Trigger ₹${exactStopPrice.toFixed(2)} → Limit ₹${exactLimitPrice.toFixed(2)} (ID: ${data.id || 'OK'}) — ${data.message || 'Accepted'}`
            : `Live Fyers ${effectiveOrderType} ${side} ${qty} ${symbol} @ ₹${exactLimitPrice.toFixed(2)}${autoDowngradedNote} (ID: ${data.id || 'OK'}) — ${data.message || 'Accepted'}`,
      });
    } catch {
      res.status(502).json({
        ok: false,
        mode: 'live',
        orderType: effectiveOrderType,
        stopPrice: exactStopPrice || undefined,
        limitPrice: exactLimitPrice,
        brokerStatus: 'REJECTED',
        submittedAtIst,
        error: 'Network error reaching Fyers order endpoint.',
      });
    }
  });

  /**
   * GET /api/nifty/option-history?symbol=NSE:NIFTY...&timeframe=5m|15m
   * Returns completed 5m or 15m OHLCV candles for a live Fyers NIFTY option contract.
   */
  app.get('/api/nifty/option-history', async (req: Request, res: Response) => {
    const tfSpec = resolveNiftyTimeframe(req.query.timeframe);
    const symbol = String(req.query.symbol ?? '').trim().toUpperCase();
    if (!NIFTY_ORDER_SYMBOL_RE.test(symbol)) {
      res.status(400).json({ ok: false, candles: [], error: 'Invalid NIFTY option symbol.' });
      return;
    }
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({
        ok: false,
        source: 'disconnected',
        candles: [],
        error: 'Connect Fyers for real live option candles.',
      });
      return;
    }

    const completedCutoffSec = getLastCompletedBoundarySec(tfSpec.barSec);
    const rangeFromSec = completedCutoffSec - tfSpec.optRangeDays * 24 * 60 * 60;
    try {
      const histUrl = new URL(`${FYERS_API_HOST}/data/history`);
      histUrl.searchParams.set('symbol', symbol);
      histUrl.searchParams.set('resolution', tfSpec.resolution);
      histUrl.searchParams.set('date_format', '0');
      histUrl.searchParams.set('range_from', String(rangeFromSec));
      histUrl.searchParams.set('range_to', String(completedCutoffSec));
      histUrl.searchParams.set('cont_flag', '1');

      const hResp = await fyersFetch(histUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (!hResp.ok) {
        res.status(502).json({ ok: false, candles: [], error: `Fyers option history HTTP ${hResp.status}` });
        return;
      }
      const hJson = (await hResp.json()) as { s?: string; candles?: number[][] };
      const parsed =
        hJson.s === 'ok' && Array.isArray(hJson.candles)
          ? filterCompletedNseBars(
              parseFyersHistoryCandles(hJson.candles),
              completedCutoffSec,
              tfSpec.barSec,
              tfSpec.lastStartHm
            ).slice(-120)
          : [];
      res.json({ ok: true, timeframe: tfSpec.tf, source: 'fyers', symbol, candles: parsed });
    } catch {
      res.status(502).json({ ok: false, candles: [], error: 'Option history timed out.' });
    }
  });

  // 10-minute cache for historical NIFTY backtest datasets
  const btSeriesCache = new Map<
    string,
    { expiresAt: number; candles: NiftyCandle[]; dataSource: NiftyBacktestReport['dataSource']; timeframeLabel: string; dataNote: string }
  >();

  async function fetchYahooNiftyRange(interval: '60m' | '5m', range: '1y' | '60d'): Promise<NiftyCandle[]> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI?interval=${interval}&range=${range}`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) return [];
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: (number | null)[];
              high?: (number | null)[];
              low?: (number | null)[];
              close?: (number | null)[];
              volume?: (number | null)[];
            }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    const tsList = r?.timestamp ?? [];
    const q = r?.indicators?.quote?.[0];
    if (!q || tsList.length === 0) return [];
    const byTs = new Map<number, NiftyCandle>();
    for (let i = 0; i < tsList.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (o == null || h == null || l == null || c == null || c <= 0) continue;
      const ts = Math.floor(tsList[i]);
      const hm = formatIstHm(ts);
      if (hm < '09:15' || hm > '15:30') continue;
      byTs.set(ts, {
        timestamp: ts,
        dateStr: formatIstDate(ts),
        timeHm: hm,
        open: round2(o),
        high: round2(h),
        low: round2(l),
        close: round2(c),
        volume: Number(q.volume?.[i]) > 0 ? Number(q.volume?.[i]) : 0,
      });
    }
    return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * GET /api/nifty/backtest
   * Runs last 1-year month-wise Dual-SuperTrend backtest using ATM+1 strike (default).
   * Uses 4 chunked Fyers 5m calls (full 1 year!) when connected, or Yahoo ^NSEI 1Y 60m / 60D 5m fallback.
   */
  app.get('/api/nifty/backtest', async (req: Request, res: Response) => {
    const rawTf = String(req.query.timeframe ?? '1y').trim().toLowerCase();
    const rawStrikeMode = String(req.query.strikeMode ?? 'ATM+1').trim().toUpperCase();
    const strikeMode: NiftyStrikeMode =
      rawStrikeMode === 'ATM' || rawStrikeMode === 'ITM-1' ? rawStrikeMode : 'ATM+1';
    const lots = Math.max(1, Math.min(20, Math.round(Number(req.query.lots) || 1)));
    const slPoints = Math.max(5, Math.min(150, Number(req.query.slPoints) || 20));
    const targetPoints = Math.max(10, Math.min(300, Number(req.query.targetPoints) || 40));
    const trailingSlEnabled = String(req.query.trailingSl ?? '1') !== '0';
    const useVolumeFilter = String(req.query.useVolumeFilter ?? '1') !== '0';
    const useVwapFilter = String(req.query.useVwapFilter ?? '1') !== '0';
    const includeCharges = String(req.query.includeCharges ?? '1') !== '0';
    const maxTradesPerDay = Math.max(1, Math.min(10, Math.round(Number(req.query.maxTradesPerDay) || 3)));
    const windowStartHm = String(req.query.windowStartHm ?? '09:20');
    const windowEndHm = String(req.query.windowEndHm ?? '15:00');
    const squareOffHm = String(req.query.squareOffHm ?? '15:15');

    const { lotSize } = await resolveFrontMonthNiftyFuturesSymbol();
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const hasFyers = Boolean(creds.clientId && tokenInfo.accessToken);

    const cacheKey = `${hasFyers ? 'fyers' : 'yahoo'}:${rawTf}`;
    let dataset = btSeriesCache.get(cacheKey);
    if (!dataset || dataset.expiresAt < Date.now()) {
      let candles: NiftyCandle[] = [];
      let dataSource: NiftyBacktestReport['dataSource'] = 'yahoo_60m_1y';
      let timeframeLabel = '1 Year · 60-Min Bars (Yahoo ^NSEI)';
      let dataNote = 'Using 12 months of Yahoo Finance ^NSEI 60-minute candles with modeled ATM+1 weekly option delta/theta. Connect Fyers for real 5-minute 1-year candles.';

      if (hasFyers && rawTf !== '60d_5m') {
        const endSec = getLastCompletedBoundarySec(300);
        const chunkDays = 91;
        const collected: NiftyCandle[] = [];
        for (let i = 3; i >= 0; i--) {
          const toSec = endSec - i * chunkDays * 86400;
          const fromSec = toSec - chunkDays * 86400;
          try {
            const histUrl = new URL(`${FYERS_API_HOST}/data/history`);
            histUrl.searchParams.set('symbol', NIFTY_SPOT_SYMBOL);
            histUrl.searchParams.set('resolution', '5');
            histUrl.searchParams.set('date_format', '0');
            histUrl.searchParams.set('range_from', String(fromSec));
            histUrl.searchParams.set('range_to', String(toSec));
            histUrl.searchParams.set('cont_flag', '1');
            const hResp = await fyersFetch(histUrl.toString(), {
              method: 'GET',
              headers: {
                Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(10_000),
            });
            if (hResp.ok) {
              const hJson = (await hResp.json()) as { s?: string; candles?: number[][] };
              if (hJson.s === 'ok' && Array.isArray(hJson.candles)) {
                collected.push(...filterCompletedNseBars(parseFyersHistoryCandles(hJson.candles), endSec, 300, '15:25'));
              }
            }
          } catch {
            // Continue with remaining chunks
          }
        }
        if (collected.length > 500) {
          const dedup = new Map(collected.map((c) => [c.timestamp, c]));
          candles = Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp);
          dataSource = 'fyers_5m_1y';
          timeframeLabel = '1 Year · Real 5-Min Bars (Fyers)';
          dataNote = 'Powered by 1 full year of real Fyers NSE:NIFTY50-INDEX 5-minute completed candles with modeled ATM+1 weekly option delta/theta and statutory charges.';
        }
      }

      if (candles.length === 0) {
        try {
          if (rawTf === '60d_5m') {
            candles = await fetchYahooNiftyRange('5m', '60d');
            dataSource = 'yahoo_5m_60d';
            timeframeLabel = 'Last 60 Days · 5-Min Bars (Yahoo ^NSEI)';
            dataNote = 'Using last 60 days of Yahoo Finance ^NSEI 5-minute candles with modeled ATM+1 weekly option delta/theta.';
          } else {
            candles = await fetchYahooNiftyRange('60m', '1y');
            dataSource = 'yahoo_60m_1y';
            timeframeLabel = '1 Year · 60-Min Bars (Yahoo ^NSEI)';
            dataNote = 'Using last 12 months of Yahoo Finance ^NSEI 60-minute candles with modeled ATM+1 weekly option delta/theta. Connect Fyers for real 1-year 5-minute bars.';
          }
        } catch {
          res.status(502).json({ ok: false, error: 'Failed to load historical NIFTY candles.' });
          return;
        }
      }

      if (candles.length < 50) {
        res.status(502).json({ ok: false, error: 'Insufficient historical NIFTY candles returned.' });
        return;
      }

      dataset = {
        expiresAt: Date.now() + 10 * 60 * 1000,
        candles,
        dataSource,
        timeframeLabel,
        dataNote,
      };
      btSeriesCache.set(cacheKey, dataset);
    }

    const report = runNiftyBacktest(
      dataset.candles,
      {
        strikeMode,
        lotSize,
        lots,
        slPoints,
        targetPoints,
        trailingSlEnabled,
        useVolumeFilter,
        useVwapFilter,
        maxTradesPerDay,
        windowStartHm,
        windowEndHm,
        squareOffHm,
        includeCharges,
      },
      {
        dataSource: dataset.dataSource,
        timeframeLabel: dataset.timeframeLabel,
        dataNote: dataset.dataNote,
      }
    );

    res.json(report);
  });

  // Live NIFTY 50 Market Breadth (Advance / Decline)
  const NIFTY50_CONSTITUENTS: string[] = [
    'ADANIENT', 'ADANIPORTS', 'APOLLOHOSP', 'ASIANPAINT', 'AXISBANK',
    'BAJAJ-AUTO', 'BAJFINANCE', 'BAJAJFINSV', 'BEL', 'BHARTIARTL',
    'BPCL', 'BRITANNIA', 'CIPLA', 'COALINDIA', 'DRREDDY',
    'EICHERMOT', 'ETERNAL', 'GRASIM', 'HCLTECH', 'HDFCBANK',
    'HDFCLIFE', 'HEROMOTOCO', 'HINDALCO', 'HINDUNILVR', 'ICICIBANK',
    'INDUSINDBK', 'INFY', 'ITC', 'JIOFIN', 'JSWSTEEL',
    'KOTAKBANK', 'LT', 'M&M', 'MARUTI', 'NESTLEIND',
    'NTPC', 'ONGC', 'POWERGRID', 'RELIANCE', 'SBILIFE',
    'SBIN', 'SHRIRAMFIN', 'SUNPHARMA', 'TATACONSUM', 'TATAMOTORS',
    'TATASTEEL', 'TCS', 'TECHM', 'TITAN', 'TRENT',
  ];

  let breadthCache: {
    key: string;
    expiresAt: number;
    payload: {
      ok: true;
      source: 'fyers' | 'yahoo_fallback';
      advances: number;
      declines: number;
      unchanged: number;
      total: number;
      ratio: number;
      advancePct: number;
      bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      ceSupported: boolean;
      peSupported: boolean;
      topGainers: Array<{ symbol: string; ltp: number; prevClose: number; changePct: number }>;
      topLosers: Array<{ symbol: string; ltp: number; prevClose: number; changePct: number }>;
      updatedAtIst: string;
    };
  } | null = null;

  app.get('/api/nifty/breadth', async (req: Request, res: Response) => {
    const creds = getFyersCredentials();
    const tokenInfo = getActiveFyersToken(req);
    const hasFyers = Boolean(creds.clientId && tokenInfo.accessToken);
    const cacheKey = hasFyers ? 'fyers' : 'yahoo';

    if (breadthCache && breadthCache.key === cacheKey && breadthCache.expiresAt > Date.now()) {
      res.json(breadthCache.payload);
      return;
    }

    const stocks: Array<{ symbol: string; ltp: number; prevClose: number; changePct: number }> = [];
    let source: 'fyers' | 'yahoo_fallback' = 'yahoo_fallback';

    if (hasFyers) {
      try {
        const fyersSymbols = NIFTY50_CONSTITUENTS.map((s) => `NSE:${s}-EQ`).join(',');
        const qUrl = new URL(`${FYERS_API_HOST}/data/quotes`);
        qUrl.searchParams.set('symbols', fyersSymbols);
        const qResp = await fyersFetch(qUrl.toString(), {
          method: 'GET',
          headers: {
            Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(8_000),
        });
        if (qResp.ok) {
          const qJson = (await qResp.json()) as {
            s?: string;
            d?: Array<{
              n?: string;
              s?: string;
              v?: { lp?: number; prev_close_price?: number; ch?: number; chp?: number };
            }>;
          };
          if (qJson.s === 'ok' && Array.isArray(qJson.d)) {
            for (const item of qJson.d) {
              if (item.s !== 'ok' || !item.v) continue;
              const rawSym = String(item.n ?? '').replace(/^NSE:/, '').replace(/-EQ$/, '');
              const ltp = Number(item.v.lp);
              const prevClose = Number(item.v.prev_close_price);
              if (!rawSym || !Number.isFinite(ltp) || ltp <= 0) continue;
              const changePct = Number.isFinite(Number(item.v.chp))
                ? Number(item.v.chp)
                : prevClose > 0
                  ? ((ltp - prevClose) / prevClose) * 100
                  : 0;
              stocks.push({
                symbol: rawSym,
                ltp: round2(ltp),
                prevClose: round2(prevClose > 0 ? prevClose : ltp),
                changePct: round2(changePct),
              });
            }
            if (stocks.length >= 25) source = 'fyers';
          }
        }
      } catch {
        // Fallback cleanly to Yahoo Finance quotes below
      }
    }

    if (stocks.length < 25) {
      stocks.length = 0;
      const results = await Promise.allSettled(
        NIFTY50_CONSTITUENTS.map(async (sym) => {
          const ySym = encodeURIComponent(`${sym}.NS`);
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ySym}?interval=1d&range=2d`;
          const resp = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(6_000),
          });
          if (!resp.ok) return null;
          const j = (await resp.json()) as {
            chart?: {
              result?: Array<{
                meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
              }>;
            };
          };
          const meta = j.chart?.result?.[0]?.meta;
          const ltp = Number(meta?.regularMarketPrice);
          const prevClose = Number(meta?.previousClose ?? meta?.chartPreviousClose);
          if (!Number.isFinite(ltp) || ltp <= 0 || !Number.isFinite(prevClose) || prevClose <= 0) {
            return null;
          }
          return {
            symbol: sym,
            ltp: round2(ltp),
            prevClose: round2(prevClose),
            changePct: round2(((ltp - prevClose) / prevClose) * 100),
          };
        })
      );
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) stocks.push(r.value);
      }
      source = 'yahoo_fallback';
    }

    if (stocks.length === 0) {
      res.status(502).json({ ok: false, error: 'Unable to fetch NIFTY 50 Advance/Decline breadth.' });
      return;
    }

    let advances = 0;
    let declines = 0;
    let unchanged = 0;
    for (const s of stocks) {
      if (s.changePct > 0.01) advances += 1;
      else if (s.changePct < -0.01) declines += 1;
      else unchanged += 1;
    }
    const total = stocks.length;
    const ratio = round2(declines > 0 ? advances / declines : advances);
    const advancePct = round2(total > 0 ? (advances / total) * 100 : 50);
    const bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      advances > declines ? 'BULLISH' : declines > advances ? 'BEARISH' : 'NEUTRAL';

    const sortedDesc = [...stocks].sort((a, b) => b.changePct - a.changePct);
    const ist = getIstNowParts();
    const payload = {
      ok: true as const,
      source,
      advances,
      declines,
      unchanged,
      total,
      ratio,
      advancePct,
      bias,
      ceSupported: advances > declines,
      peSupported: declines > advances,
      topGainers: sortedDesc.slice(0, 3),
      topLosers: [...sortedDesc].reverse().slice(0, 3),
      updatedAtIst: `${ist.timeHms} IST`,
    };

    breadthCache = {
      key: cacheKey,
      expiresAt: Date.now() + (ist.isMarketOpen ? 20_000 : 60_000),
      payload,
    };
    res.json(payload);
  });
}
