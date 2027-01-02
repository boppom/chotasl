// Isolated Express route module for the NSE Futures 1-Hour Bullish/Bearish Scanner,
// 1H VWAP + Fibonacci Pivot Option Entry/Exit, 60D 1H Backtest, and direct Fyers Order Routing.
// Reuses existing Fyers OAuth token & static IP proxy helpers without altering either existing screener.
import type { Express, Request, Response } from 'express';
import { getIstNowParts } from '../src/lib/nseUniverse.js';
import {
  DEFAULT_HOURLY_ENABLED_RULES,
  HOURLY_SECTOR_INDICES,
  SYMBOL_TO_RAW_SECTOR,
  bsmOptionPrice,
  buildHourlyUniverse,
  computeFibonacciPivots,
  computeOptionEntryPlan,
  computeRealizedHv,
  computeSectorConfirmation,
  computeVwapWithAngle,
  enrichHourlyBars,
  evaluateHourlyRuleSnapshot,
  fmtStrike,
  getFallbackLotSize,
  getHourlyRulesMeta,
  hourlyDisplayName,
  normalizeHourlySymbol,
  normalizeNseHourlyBars,
  resolveActiveNseExpiry,
  round2,
  solveImpliedVol,
  touchesLevel,
  type HourlyBacktestMonthlyRow,
  type HourlyBacktestTrade,
  type HourlyBar,
  type HourlyOptionChart,
  type HourlyOptionTarget,
  type HourlyScanMode,
  type HourlyScanResultRow,
  type HourlySectorEntry,
  type HourlySectorSummary,
  type HourlyStrikeKey,
  type HourlyUniverseId,
} from '../src/lib/hourlyScannerEngine.js';
import { getLiveUnderlyingExpiryMeta, lookupLiveOptionContract } from './fyersMaster.js';
import { isAllowedRequestOrigin } from './oauthHelpers.js';

const FYERS_API_HOST = 'https://api-t1.fyers.in';
const CACHE_TTL_MS = 5 * 60 * 1000;
const SHORT_TTL_MS = 25 * 1000;
const OPTION_SYMBOL_RE = /^NSE:[A-Z0-9&-]{5,40}$/;

export interface HourlyScannerRouteDeps {
  getFyersCredentials: () => { clientId: string; secretKey: string; redirectUri: string };
  getActiveFyersToken: (req: Request) => { accessToken: string; source: 'oauth' | 'env' | 'none' };
  fyersFetch: (
    url: string,
    init?: Record<string, unknown>
  ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

const memCache = new Map<string, { expiresAt: number; data: unknown }>();

function getCached<T>(key: string): T | null {
  const entry = memCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.data as T;
}

function setCached(key: string, data: unknown, ttlMs = CACHE_TTL_MS): void {
  if (memCache.size > 800) {
    const oldestKey = memCache.keys().next().value;
    if (oldestKey) memCache.delete(oldestKey);
  }
  memCache.set(key, { expiresAt: Date.now() + ttlMs, data });
}

function formatIstPartsFromUnix(unixSec: number): { date: string; hhmm: string } {
  const dt = new Date((unixSec + 19_800) * 1000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, hhmm: `${hh}:${mm}` };
}

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function fetchYahooBars(
  symbol: string,
  interval: '1d' | '1h' | '15m' | '5m',
  range: string,
  useCache = true,
  ttlMs = CACHE_TTL_MS
): Promise<HourlyBar[] | null> {
  const key = `yh:${symbol}:${interval}:${range}`;
  if (useCache) {
    const hit = getCached<HourlyBar[]>(key);
    if (hit) return hit;
  }

  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  interface YahooChartPayload {
    chart?: {
      result?: Array<{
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
  }

  let payload: YahooChartPayload | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const host = hosts[(attempt + (symbol.length % 2)) % 2];
    const url = `${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!resp.ok) continue;
      payload = (await resp.json()) as YahooChartPayload;
      break;
    } catch {
      continue;
    }
  }

  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  if (!result || !quote || timestamps.length === 0) return null;

  let bars: HourlyBar[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    const v = quote.volume?.[i] ?? 0;
    if (o == null || h == null || l == null || c == null) continue;
    if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
    const ts = Math.floor(timestamps[i]);
    const { date, hhmm } = formatIstPartsFromUnix(ts);
    bars.push({
      ts,
      date,
      hhmm,
      time: interval === '1d' ? date : `${date} ${hhmm}`,
      open: round2(o),
      high: round2(h),
      low: round2(l),
      close: round2(c),
      volume: Math.max(0, Math.round(v ?? 0)),
    });
  }

  if (interval === '1h' && bars.length > 0) {
    bars = normalizeNseHourlyBars(bars);
  }
  if (bars.length > 0) setCached(key, bars, ttlMs);
  return bars.length > 0 ? bars : null;
}

function growwBaseSymbol(symbol: string): string {
  if (symbol === '^NSEI') return 'NIFTY';
  if (symbol === '^NSEBANK') return 'BANKNIFTY';
  return hourlyDisplayName(symbol);
}

async function fetchGrowwJson<T>(url: string, timeoutMs = 6500): Promise<T | null> {
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

function convertGrowwCumulativeVolumes(bars: HourlyBar[]): HourlyBar[] {
  const ordered = [...bars].sort((a, b) => a.ts - b.ts);
  let prevDate = '';
  let prevCum = 0;
  return ordered.map((b) => {
    if (b.date !== prevDate) {
      prevCum = 0;
      prevDate = b.date;
    }
    const cumVol = Math.max(0, Math.round(b.volume || 0));
    const deltaVol = cumVol >= prevCum ? cumVol - prevCum : cumVol;
    prevCum = cumVol;
    return { ...b, volume: deltaVol };
  });
}

async function fetchGrowwCashCandles(
  symbol: string,
  intervalMin: 60 | 5,
  daysBack: number,
  useCache = true
): Promise<HourlyBar[] | null> {
  const base = growwBaseSymbol(symbol);
  const key = `gc:${base}:${intervalMin}:${daysBack}`;
  if (useCache) {
    const hit = getCached<HourlyBar[]>(key);
    if (hit) return hit;
  }
  const endMs = Date.now();
  const startMs = endMs - daysBack * 86_400_000;
  const url = `https://groww.in/v1/api/charting_service/v2/chart/exchange/NSE/segment/CASH/${encodeURIComponent(base)}?endTimeInMillis=${endMs}&intervalInMinutes=${intervalMin}&startTimeInMillis=${startMs}`;
  const data = await fetchGrowwJson<{ candles?: Array<number[]> }>(url);
  if (!data?.candles?.length) return null;

  let bars: HourlyBar[] = [];
  for (const c of data.candles) {
    if (!Array.isArray(c) || c.length < 5) continue;
    const [ts, o, h, l, cl, vol = 0] = c;
    if (o == null || h == null || l == null || cl == null) continue;
    const tsSec = Math.floor(Number(ts));
    const { date, hhmm } = formatIstPartsFromUnix(tsSec);
    bars.push({
      ts: tsSec,
      date,
      hhmm,
      time: `${date} ${hhmm}`,
      open: round2(Number(o)),
      high: round2(Number(h)),
      low: round2(Number(l)),
      close: round2(Number(cl)),
      volume: Math.max(0, Math.round(Number(vol) || 0)),
    });
  }
  bars = convertGrowwCumulativeVolumes(bars);
  if (intervalMin === 60) bars = normalizeNseHourlyBars(bars);
  else bars = bars.filter((b) => b.hhmm >= '09:15' && b.hhmm <= '15:30');
  if (bars.length > 0) setCached(key, bars, SHORT_TTL_MS);
  return bars.length > 0 ? bars : null;
}

interface GrowwOptionChainData {
  expiryDate: string | null;
  lotSize: number;
  strikes: number[];
  contracts: Record<
    string,
    {
      contractId: string;
      strike: number;
      optType: 'CE' | 'PE';
      ltp: number;
      lotSize: number;
    }
  >;
}

async function fetchGrowwOptionChain(symbol: string, useCache = true): Promise<GrowwOptionChainData | null> {
  const base = growwBaseSymbol(symbol);
  let sid: string | null = symbol === '^NSEI' ? 'nifty' : symbol === '^NSEBANK' ? 'nifty-bank' : null;
  if (!sid) {
    const sidKey = `gsid:${base}`;
    sid = getCached<string>(sidKey);
    if (!sid) {
      const searchData = await fetchGrowwJson<{
        content?: Array<{ nse_scrip_code?: string; entity_type?: string; title?: string; search_id?: string }>;
      }>(`https://groww.in/v1/api/search/v1/entity?app=false&page=0&q=${encodeURIComponent(base)}&size=8`);
      const content = searchData?.content ?? [];
      const exact = content.find(
        (x) => (x.nse_scrip_code || '').toUpperCase() === base.toUpperCase() && x.search_id
      );
      const fallback = content.find(
        (x) =>
          x.entity_type === 'OPTION_CHAIN' &&
          (x.title || '').toUpperCase().startsWith(`${base.toUpperCase()} `) &&
          x.search_id
      );
      sid = exact?.search_id ?? fallback?.search_id ?? null;
      if (sid) setCached(sidKey, sid, 24 * 60 * 60 * 1000);
    }
  }
  if (!sid) return null;

  const ocKey = `goc:${sid}`;
  if (useCache) {
    const hit = getCached<GrowwOptionChainData>(ocKey);
    if (hit) return hit;
  }

  const ocJson = await fetchGrowwJson<{
    optionChain?: {
      expiryDetailsDto?: { currentExpiry?: string; expiryLotSize?: number };
      optionChains?: Array<{
        callOption?: { strikePrice?: number; growwContractId?: string; ltp?: number; marketLot?: number };
        putOption?: { strikePrice?: number; growwContractId?: string; ltp?: number; marketLot?: number };
      }>;
    };
  }>(`https://groww.in/v1/api/option_chain_service/v1/option_chain/${encodeURIComponent(sid)}`);

  const oc = ocJson?.optionChain;
  if (!oc?.optionChains?.length) return null;

  const contracts: GrowwOptionChainData['contracts'] = {};
  const strikeSet = new Set<number>();
  let lotSize = Math.round(Number(oc.expiryDetailsDto?.expiryLotSize ?? 0));

  for (const row of oc.optionChains) {
    for (const [opt, optType] of [
      [row.callOption, 'CE'],
      [row.putOption, 'PE'],
    ] as const) {
      if (!opt?.strikePrice || !opt.growwContractId) continue;
      const strike = fmtStrike(Number(opt.strikePrice) / 100);
      strikeSet.add(strike);
      const cLot = Math.round(Number(opt.marketLot ?? lotSize ?? 0));
      if (lotSize <= 0 && cLot > 0) lotSize = cLot;
      contracts[`${strike}|${optType}`] = {
        contractId: String(opt.growwContractId),
        strike,
        optType,
        ltp: round2(Number(opt.ltp ?? 0)),
        lotSize: cLot,
      };
    }
  }

  if (Object.keys(contracts).length === 0) return null;
  const out: GrowwOptionChainData = {
    expiryDate: oc.expiryDetailsDto?.currentExpiry ?? null,
    lotSize,
    strikes: Array.from(strikeSet).sort((a, b) => a - b),
    contracts,
  };
  setCached(ocKey, out, SHORT_TTL_MS);
  return out;
}

async function fetchGrowwOptionCandles(
  contractId: string,
  intervalMin: 60 | 5,
  useCache = true
): Promise<HourlyBar[] | null> {
  const key = `gopt:${contractId}:${intervalMin}`;
  if (useCache) {
    const hit = getCached<HourlyBar[]>(key);
    if (hit) return hit;
  }
  const endMs = Date.now();
  const startMs = endMs - 6 * 86_400_000;
  const url = `https://groww.in/v1/api/stocks_fo_data/v1/charting_service/chart/exchange/NSE/segment/FNO/${encodeURIComponent(contractId)}?endTimeInMillis=${endMs}&intervalInMinutes=${intervalMin}&startTimeInMillis=${startMs}`;
  const data = await fetchGrowwJson<{ candles?: Array<number[]> }>(url);
  if (!data?.candles?.length) return null;

  let bars: HourlyBar[] = [];
  for (const c of data.candles) {
    if (!Array.isArray(c) || c.length < 5) continue;
    const [ts, o, h, l, cl, vol = 0] = c;
    if (o == null || h == null || l == null || cl == null) continue;
    const tsSec = Math.floor(Number(ts));
    const { date, hhmm } = formatIstPartsFromUnix(tsSec);
    bars.push({
      ts: tsSec,
      date,
      hhmm,
      time: `${date} ${hhmm}`,
      open: round2(Number(o)),
      high: round2(Number(h)),
      low: round2(Number(l)),
      close: round2(Number(cl)),
      volume: Math.max(0, Math.round(Number(vol) || 0)),
    });
  }
  bars = convertGrowwCumulativeVolumes(bars);
  if (intervalMin === 60) bars = normalizeNseHourlyBars(bars);
  else bars = bars.filter((b) => b.hhmm >= '09:15' && b.hhmm <= '15:30');
  if (bars.length > 0) setCached(key, bars, SHORT_TTL_MS);
  return bars.length > 0 ? bars : null;
}

async function fetchSectorRankings(candleSlot: string, useCache = true): Promise<HourlySectorSummary> {
  const key = `hsec:${candleSlot}`;
  if (useCache) {
    const hit = getCached<HourlySectorSummary>(key);
    if (hit) return hit;
  }

  const raw = await mapPool([...HOURLY_SECTOR_INDICES], 5, async ([sym, name]): Promise<HourlySectorEntry | null> => {
    const daily = await fetchYahooBars(sym, '1d', '1mo', useCache);
    if (!daily || daily.length < 2) return null;
    let currentClose = daily[daily.length - 1].close;
    let prevClose = daily[daily.length - 2].close;

    if (candleSlot !== 'latest') {
      const hourly = await fetchYahooBars(sym, '1h', '10d', useCache);
      if (hourly && hourly.length > 0) {
        const latestDate = hourly[hourly.length - 1].date;
        const slotBar = hourly.find((b) => b.date === latestDate && b.hhmm === candleSlot);
        const prevDay = [...daily].reverse().find((b) => b.date < latestDate) ?? daily[daily.length - 2];
        if (slotBar && prevDay) {
          currentClose = slotBar.close;
          prevClose = prevDay.close;
        }
      }
    }

    const changePct = prevClose > 0 ? round2(((currentClose - prevClose) / prevClose) * 100) : 0;
    return { symbol: sym, name, close: round2(currentClose), changePct };
  });

  const valid = raw.filter((x): x is HourlySectorEntry => x !== null);
  const byDesc = [...valid].sort((a, b) => b.changePct - a.changePct);
  const byAsc = [...valid].sort((a, b) => a.changePct - b.changePct);
  const summary: HourlySectorSummary = {
    topGainers: byDesc.slice(0, 3).map((item, i) => ({ ...item, rank: i + 1 })),
    topLosers: byAsc.slice(0, 3).map((item, i) => ({ ...item, rank: i + 1 })),
    allSectors: byDesc,
  };
  if (valid.length > 0) setCached(key, summary, 2 * 60 * 1000);
  return summary;
}

function patchMissingDailyBars(dailyBars: HourlyBar[], hourlyBars: HourlyBar[] | null, maxDate: string): HourlyBar[] {
  const byDate = new Map<string, HourlyBar>();
  for (const b of dailyBars) {
    if (b.date <= maxDate) byDate.set(b.date, { ...b });
  }
  if (hourlyBars?.length) {
    const groups = new Map<string, HourlyBar[]>();
    for (const hb of hourlyBars) {
      if (hb.date > maxDate || hb.close <= 0) continue;
      const list = groups.get(hb.date) ?? [];
      list.push(hb);
      groups.set(hb.date, list);
    }
    for (const [dt, rows] of groups.entries()) {
      if (byDate.has(dt)) continue;
      const sorted = rows.sort((a, b) => a.hhmm.localeCompare(b.hhmm));
      byDate.set(dt, {
        ts: sorted[sorted.length - 1].ts,
        date: dt,
        hhmm: '09:15',
        time: dt,
        open: sorted[0].open,
        high: round2(Math.max(...sorted.map((r) => r.high))),
        low: round2(Math.min(...sorted.map((r) => r.low))),
        close: sorted[sorted.length - 1].close,
        volume: sorted.reduce((acc, r) => acc + (r.volume || 0), 0),
      });
    }
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

async function buildOptionContractChart(params: {
  contractKey: HourlyStrikeKey;
  strike: number;
  optType: 'CE' | 'PE';
  strikeLabel: string;
  spotBars: HourlyBar[];
  spotSlLevel: number;
  hv: number;
  lotSize: number;
  prevDaily: HourlyBar;
  symbol: string;
  expiryInfo: ReturnType<typeof resolveActiveNseExpiry>;
  growwChain: GrowwOptionChainData | null;
  fyersMeta: Awaited<ReturnType<typeof getLiveUnderlyingExpiryMeta>>['meta'];
  useCache: boolean;
  currentSpot: number;
  signalSlot: string;
}): Promise<HourlyOptionChart> {
  const {
    contractKey,
    strike,
    optType,
    strikeLabel,
    spotBars,
    spotSlLevel,
    hv,
    lotSize,
    prevDaily,
    symbol,
    expiryInfo,
    growwChain,
    fyersMeta,
    useCache,
    currentSpot,
    signalSlot,
  } = params;

  const sessStr = spotBars[spotBars.length - 1]?.date ?? getIstNowParts().dateStr;
  const baseDte = Math.max(0.35, expiryInfo.dteDays);
  const liveContract = growwChain?.contracts[`${fmtStrike(strike)}|${optType}`] ?? null;
  const fyersContract = lookupLiveOptionContract(fyersMeta, strike, optType);

  let sigmaUsed = hv;
  if (liveContract && liveContract.ltp > 0) {
    sigmaUsed = solveImpliedVol(liveContract.ltp, currentSpot, strike, optType, baseDte / 365, hv);
  }

  let rawOptBars: HourlyBar[] = [];
  let prevOptDaily: { high: number; low: number; close: number } | null = null;
  let priceSource = 'BSM Model';

  if (liveContract?.contractId) {
    const gOptBars = await fetchGrowwOptionCandles(liveContract.contractId, 60, useCache);
    if (gOptBars?.length) {
      const sessOpt = gOptBars.filter((b) => b.date === sessStr);
      const prevOpt = gOptBars.filter((b) => b.date < sessStr);
      if (prevOpt.length) {
        const prevDate = prevOpt[prevOpt.length - 1].date;
        const pRows = prevOpt.filter((b) => b.date === prevDate);
        if (pRows.length) {
          prevOptDaily = {
            high: Math.max(...pRows.map((b) => b.high)),
            low: Math.min(...pRows.map((b) => b.low)),
            close: pRows[pRows.length - 1].close,
          };
        }
      }
      if (sessOpt.length) {
        const cloned = sessOpt.map((b) => ({ ...b }));
        if (liveContract.ltp > 0) {
          const last = cloned[cloned.length - 1];
          last.close = round2(liveContract.ltp);
          last.high = round2(Math.max(last.high, liveContract.ltp));
          last.low = round2(Math.min(last.low, liveContract.ltp));
        }
        rawOptBars = cloned;
        priceSource = 'NSE Live';
      }
    }
  }

  if (rawOptBars.length === 0) {
    rawOptBars = spotBars.map((sb, idx) => {
      const tBar = Math.max(0.08 / 365, (baseDte - idx * 0.08) / 365);
      const oPx = bsmOptionPrice(sb.open, strike, optType, sigmaUsed, tBar).price;
      const cPx = bsmOptionPrice(sb.close, strike, optType, sigmaUsed, tBar).price;
      const hPx = bsmOptionPrice(optType === 'CE' ? sb.high : sb.low, strike, optType, sigmaUsed, tBar).price;
      const lPx = bsmOptionPrice(optType === 'CE' ? sb.low : sb.high, strike, optType, sigmaUsed, tBar).price;
      return {
        ts: sb.ts,
        date: sb.date,
        hhmm: sb.hhmm,
        time: sb.time,
        open: oPx,
        high: round2(Math.max(oPx, cPx, hPx, lPx)),
        low: round2(Math.min(oPx, cPx, hPx, lPx)),
        close: cPx,
        volume: sb.volume || 0,
      };
    });
    if (liveContract && liveContract.ltp > 0 && rawOptBars.length > 0) {
      const last = rawOptBars[rawOptBars.length - 1];
      last.close = round2(liveContract.ltp);
      last.high = round2(Math.max(last.high, liveContract.ltp));
      last.low = round2(Math.min(last.low, liveContract.ltp));
      priceSource = 'NSE Live LTP';
    }
  }

  const slotOrder = ['09:15', '10:15', '11:15', '12:15', '13:15', '14:15', '15:15'];
  const sIdx = slotOrder.indexOf(signalSlot);
  const sigSlotNorm = sIdx >= 0 ? signalSlot : '09:15';
  const nextWaitSlot = sIdx >= 0 && sIdx + 1 < slotOrder.length ? slotOrder[sIdx + 1] : sIdx === -1 ? '10:15' : null;
  const minEntryHhmm = nextWaitSlot ?? '15:31';

  const optVwapBars = computeVwapWithAngle(rawOptBars, 2.0);
  const firstBar = optVwapBars[0];
  const candle1015 = optVwapBars.find((b) => b.hhmm === '10:15') ?? null;
  const nextWaitBar = optVwapBars.find((b) => b.hhmm >= minEntryHhmm) ?? null;
  const refBar = nextWaitBar ?? candle1015 ?? optVwapBars[optVwapBars.length - 1];
  const lastBar = optVwapBars[optVwapBars.length - 1];

  const deltaNow = bsmOptionPrice(currentSpot, strike, optType, sigmaUsed, baseDte / 365).delta;
  const spotSlPrem = bsmOptionPrice(spotSlLevel, strike, optType, sigmaUsed, Math.max(0.15, baseDte - 0.15) / 365).price;
  const vwapEntry = round2(refBar.vwap ?? refBar.close);

  const piv0915 = computeFibonacciPivots(firstBar.high, firstBar.low, firstBar.close);
  let optPivots = piv0915;
  let pivRng = Math.max(0.5, firstBar.high - firstBar.low);
  let pivotsBasis = '09:15 1H Range';

  if (prevOptDaily) {
    const pivPrev = computeFibonacciPivots(prevOptDaily.high, prevOptDaily.low, prevOptDaily.close);
    if (pivPrev.s2 > 0.25 && pivPrev.r3 > vwapEntry * 1.15 && pivPrev.s2 <= vwapEntry && vwapEntry <= pivPrev.r2) {
      optPivots = pivPrev;
      pivRng = Math.max(0.5, prevOptDaily.high - prevOptDaily.low);
      pivotsBasis = 'Previous Day';
    }
  } else {
    const prevT = (baseDte + 1) / 365;
    const pH = bsmOptionPrice(optType === 'CE' ? prevDaily.high : prevDaily.low, strike, optType, sigmaUsed, prevT).price;
    const pL = bsmOptionPrice(optType === 'CE' ? prevDaily.low : prevDaily.high, strike, optType, sigmaUsed, prevT).price;
    const pC = bsmOptionPrice(prevDaily.close, strike, optType, sigmaUsed, prevT).price;
    const pivPrev = computeFibonacciPivots(pH, pL, pC);
    if (pivPrev.s2 > 0.25 && pivPrev.r3 > vwapEntry * 1.15 && pivPrev.s2 <= vwapEntry && vwapEntry <= pivPrev.r2) {
      optPivots = pivPrev;
      pivRng = Math.max(0.5, pH - pL);
      pivotsBasis = 'Previous Day';
    }
  }

  const fibLadder: Array<[string, number]> = (
    [
      ['S3', optPivots.s3],
      ['S2', optPivots.s2],
      ['S1', optPivots.s1],
      ['PP', optPivots.pp],
      ['R1', optPivots.r1],
      ['R2', optPivots.r2],
      ['R3', optPivots.r3],
      ['R4', round2(optPivots.pp + 1.618 * pivRng)],
      ['R5', round2(optPivots.pp + 2.618 * pivRng)],
    ] as Array<[string, number]>
  ).filter(([, px]) => px >= 0.2);

  const belowLevels = fibLadder.filter(([, px]) => px <= vwapEntry * 1.005);
  const [supLbl, supPx] = belowLevels.length
    ? belowLevels.reduce((best, cur) => (cur[1] > best[1] ? cur : best))
    : (['09:15 Low', firstBar.low] as [string, number]);

  const supportPivot = {
    label: supLbl,
    price: round2(supPx),
    distancePct: round2(((vwapEntry - supPx) / Math.max(0.1, vwapEntry)) * 100),
  };

  const aboveLevels: Array<[string, number]> = fibLadder.filter(([, px]) => px > vwapEntry * 1.02);
  while (aboveLevels.length < 3) {
    const lastPx = aboveLevels.length ? aboveLevels[aboveLevels.length - 1][1] : vwapEntry;
    aboveLevels.push([`Ext+${aboveLevels.length + 1}`, round2(lastPx + Math.max(1, 0.382 * pivRng))]);
  }

  const refIdx = optVwapBars.findIndex((b) => b.ts === refBar.ts);
  const postEntryBars = optVwapBars.slice(Math.max(0, refIdx));
  const maxPostHigh = postEntryBars.length ? Math.max(...postEntryBars.map((b) => b.high)) : lastBar.high;

  const threeRaw = aboveLevels.slice(0, 3);
  const effectiveLot = fyersContract?.lotSize || liveContract?.lotSize || lotSize;
  const tslRefs: Array<[string, number]> = [
    [`VWAP / ${supLbl}`, vwapEntry],
    [threeRaw[0][0], threeRaw[0][1]],
    [threeRaw[1][0], threeRaw[1][1]],
  ];

  const targets: HourlyOptionTarget[] = threeRaw.map(([tLbl, tPx], idx) => ({
    step: idx + 1,
    label: tLbl,
    price: round2(tPx),
    distancePct: round2(((tPx - vwapEntry) / Math.max(0.1, vwapEntry)) * 100),
    profitPerLot: round2(Math.max(0, tPx - vwapEntry) * effectiveLot),
    tslLabel: tslRefs[idx][0],
    tslPrice: round2(tslRefs[idx][1]),
    hit: maxPostHigh >= tPx,
  }));

  const activeTsl = targets[2].hit
    ? {
        price: targets[2].tslPrice,
        label: `${targets[2].tslLabel} (Locked T2)`,
        stage: 3,
        reason: `T3 (${targets[2].label} ₹${targets[2].price}) hit — Trail SL to ${targets[2].tslLabel} (₹${targets[2].tslPrice})`,
      }
    : targets[1].hit
    ? {
        price: targets[1].tslPrice,
        label: `${targets[1].tslLabel} (Locked T1)`,
        stage: 2,
        reason: `T2 (${targets[1].label} ₹${targets[1].price}) hit — Trail SL to ${targets[1].tslLabel} (₹${targets[1].tslPrice})`,
      }
    : targets[0].hit
    ? {
        price: targets[0].tslPrice,
        label: 'Option VWAP (Breakeven)',
        stage: 1,
        reason: `T1 (${targets[0].label} ₹${targets[0].price}) hit — Trail SL to Entry VWAP (₹${targets[0].tslPrice})`,
      }
    : {
        price: round2(firstBar.low),
        label: '09:15 Low (Initial SL)',
        stage: 0,
        reason: `Initial SL at 09:15 Low (₹${firstBar.low.toFixed(2)}); trails to VWAP once T1 hits`,
      };

  const hitRecords: Array<{ hhmm: string; src: string }> = [];
  if (nextWaitSlot) {
    for (const b1h of optVwapBars) {
      if (b1h.hhmm < minEntryHhmm) continue;
      const hVwap = touchesLevel(b1h, b1h.vwap ?? b1h.close, 1.5);
      const hPiv = supPx > 0 && touchesLevel(b1h, supPx, 1.5);
      if (hVwap && hPiv) hitRecords.push({ hhmm: b1h.hhmm, src: `Option VWAP & Fib ${supLbl}` });
      else if (hVwap) hitRecords.push({ hhmm: b1h.hhmm, src: 'Option VWAP' });
      else if (hPiv) hitRecords.push({ hhmm: b1h.hhmm, src: `Option Fib ${supLbl}` });
    }
  }

  const postOptBars = optVwapBars.filter((b) => b.hhmm >= minEntryHhmm);
  const cur1hAngle = lastBar.vwapAngleDeg ?? 0;
  const ref1hAngle = refBar.vwapAngleDeg ?? 0;
  const bestPostAngle = Number(
    Math.max(...(postOptBars.length ? postOptBars : [lastBar]).map((b) => b.vwapAngleDeg ?? 0)).toFixed(1)
  );
  const optAngle45Passed = cur1hAngle >= 45 || ref1hAngle >= 45 || bestPostAngle >= 45;
  const curVwap = lastBar.vwap ?? lastBar.close;
  const distFromVwapPct = round2(((lastBar.close - curVwap) / Math.max(0.1, curVwap)) * 100);
  const onVwapNow = Boolean(
    nextWaitSlot &&
      lastBar.hhmm >= minEntryHhmm &&
      (touchesLevel(lastBar, curVwap, 1.5) || Math.abs(distFromVwapPct) <= 1.5 || touchesLevel(lastBar, supPx, 1.5))
  );
  const slIntact = lastBar.close > firstBar.low;
  const touched1015 = Boolean(
    candle1015 &&
      minEntryHhmm <= '10:15' &&
      (touchesLevel(candle1015, candle1015.vwap ?? candle1015.close, 1.5) || touchesLevel(candle1015, supPx, 1.5))
  );
  const touchedCurrent = hitRecords.length > 0 || onVwapNow;
  const capitalPerLot = round2(vwapEntry * effectiveLot);
  const slRiskPerUnit = Math.max(0, vwapEntry - firstBar.low);

  return {
    key: contractKey,
    contract: `${fmtStrike(strike)} ${optType}`,
    fyersSymbol: fyersContract?.symbol ?? null,
    contractId: liveContract?.contractId ?? null,
    optionsAvailable: Boolean(liveContract || fyersContract),
    strike: fmtStrike(strike),
    optionType: optType,
    strikeLabel,
    lotSize: effectiveLot,
    expiryDate: fyersContract?.expiryDate ?? expiryInfo.expiryDate,
    expiryLabel: expiryInfo.expiryLabel,
    expiryMonth: expiryInfo.expiryMonth,
    dteDays: expiryInfo.dteDays,
    rolledToNextExpiry: expiryInfo.rolledToNextExpiry,
    impliedVolPct: round2(sigmaUsed * 100),
    priceSource,
    deltaApprox: deltaNow,
    firstCandleLow: round2(firstBar.low),
    firstCandleHigh: round2(firstBar.high),
    entryPremium: vwapEntry,
    vwapEntry,
    currentPremium: round2(lastBar.close),
    currentVwap: round2(curVwap),
    target1Premium: targets[0].price,
    spotSlPremium: spotSlPrem,
    capitalPerLot,
    stopLossValuePerLot: round2(slRiskPerUnit * effectiveLot),
    targetProfitPerLot: round2(Math.max(0, targets[0].price - vwapEntry) * effectiveLot),
    pivots: optPivots,
    pivotsBasis,
    supportPivot,
    entryZoneLow: round2(Math.min(vwapEntry, supPx)),
    entryZoneHigh: round2(Math.max(vwapEntry, supPx)),
    targets,
    activeTsl,
    signalSlot: sigSlotNorm,
    nextWaitSlot,
    touched1015Vwap: touched1015,
    touchedCurrentVwap: touchedCurrent,
    vwapHitAt: hitRecords[0]?.hhmm ?? null,
    vwapHitTimes: hitRecords.map((r) => r.hhmm).slice(0, 8),
    triggerSource: hitRecords[0]?.src ?? null,
    angle1015Deg: ref1hAngle,
    angleCurrentDeg: cur1hAngle,
    bestPostAngleDeg: bestPostAngle,
    vwapAngle45Passed: optAngle45Passed,
    distanceFromVwapPct: distFromVwapPct,
    onVwapNow,
    priceAboveVwap: lastBar.close >= curVwap,
    slIntact,
    optionBuyReady: optAngle45Passed && touchedCurrent && slIntact,
    bars: optVwapBars,
  };
}

export function registerHourlyScannerRoutes(app: Express, deps: HourlyScannerRouteDeps): void {
  // 1) POST /api/hourly-scanner/scan
  app.post('/api/hourly-scanner/scan', async (req: Request, res: Response) => {
    const startMs = Date.now();
    try {
      const body = (req.body ?? {}) as {
        mode?: string;
        universe?: string;
        customSymbols?: string[];
        candleSlot?: string;
        enabledRules?: Record<string, boolean>;
        forceRefresh?: boolean;
      };
      const mode: HourlyScanMode = String(body.mode ?? 'bullish').toLowerCase() === 'bearish' ? 'bearish' : 'bullish';
      const universeRaw = String(body.universe ?? 'nifty50_fno');
      const universeId: HourlyUniverseId =
        universeRaw === 'all_nse_fno' || universeRaw === 'bank_fin_fno' || universeRaw === 'custom'
          ? universeRaw
          : 'nifty50_fno';
      const candleSlot = String(body.candleSlot ?? 'latest');
      const useCache = !body.forceRefresh;
      const enabledRules = { ...DEFAULT_HOURLY_ENABLED_RULES, ...(body.enabledRules ?? {}) };

      const { label: universeLabel, items: targets } = buildHourlyUniverse(universeId, body.customSymbols);
      const sectorSummary = await fetchSectorRankings(candleSlot, useCache);

      const evaluated = await mapPool(targets, 8, async ([symbol, sector]): Promise<HourlyScanResultRow | null> => {
        const [dailyBars, hourlyBars] = await Promise.all([
          fetchYahooBars(symbol, '1d', '6mo', useCache),
          fetchYahooBars(symbol, '1h', '60d', useCache),
        ]);
        if (!dailyBars || dailyBars.length < 22 || !hourlyBars || hourlyBars.length < 22) return null;

        const latestDate = hourlyBars[hourlyBars.length - 1].date;
        let hIdx = hourlyBars.length - 1;
        if (candleSlot !== 'latest') {
          const slotIdx = hourlyBars.findIndex((b) => b.date === latestDate && b.hhmm === candleSlot);
          if (slotIdx < 21) return null;
          hIdx = slotIdx;
        }

        const slicedHourly = hourlyBars.slice(0, hIdx + 1);
        const targetDate = slicedHourly[slicedHourly.length - 1].date;
        let sDaily = patchMissingDailyBars(dailyBars, hourlyBars, targetDate);
        if (sDaily.length < 22) return null;
        if (sDaily[sDaily.length - 1].date < targetDate) {
          sDaily.push({ ...slicedHourly[slicedHourly.length - 1], date: targetDate });
        }

        const dailyEnriched = enrichHourlyBars(sDaily, 20, 14);
        const hourlyEnriched = enrichHourlyBars(slicedHourly, 20, 14);
        const snap = evaluateHourlyRuleSnapshot(dailyEnriched, hourlyEnriched, mode, enabledRules);
        if (!snap || !snap.allPassed) return null;

        const dLast = dailyEnriched[dailyEnriched.length - 1];
        const dPrev = dailyEnriched[dailyEnriched.length - 2];
        const hLast = hourlyEnriched[hourlyEnriched.length - 1];
        const changePct = dPrev.close > 0 ? round2(((dLast.close - dPrev.close) / dPrev.close) * 100) : 0;
        const pivots = computeFibonacciPivots(dPrev.high, dPrev.low, dPrev.close);
        const sessionHourly = slicedHourly.filter((b) => b.date === targetDate);
        const vwapSession = sessionHourly.length ? computeVwapWithAngle(sessionHourly) : [];
        const curVwap = vwapSession[vwapSession.length - 1]?.vwap ?? hLast.close;
        const entryPlan = computeOptionEntryPlan({
          symbol,
          currentVwap: curVwap,
          spotClose: hLast.close,
          pivots,
          mode,
          prevRange: dPrev.high - dPrev.low,
        });

        return {
          symbol,
          displaySymbol: hourlyDisplayName(symbol),
          sector,
          mode,
          lastPrice: dLast.close,
          prevClose: dPrev.close,
          changePct,
          volume: dLast.volume,
          lastBarTime: hLast.time,
          pivots,
          entryPlan,
          daily: { close: dLast.close, sma: dLast.sma ?? dLast.close, rsi: dLast.rsi ?? 50, refExtreme: snap.dRefExtreme },
          hourly: { close: hLast.close, sma: hLast.sma ?? hLast.close, rsi: hLast.rsi ?? 50, refExtreme: snap.hRefExtreme },
          ruleResults: snap.ruleChecks,
          passedRulesCount: snap.passedCount,
          totalEnabledRules: snap.totalEnabled,
          allPassed: true,
          sectorConfirmation: computeSectorConfirmation(symbol, sector, mode, sectorSummary),
        };
      });

      const results = evaluated.filter((r): r is HourlyScanResultRow => r !== null);
      results.sort((a, b) => {
        const confDiff = Number(b.sectorConfirmation.confirmed) - Number(a.sectorConfirmation.confirmed);
        if (confDiff !== 0) return confDiff;
        const rsiDiff = mode === 'bullish' ? b.hourly.rsi - a.hourly.rsi : a.hourly.rsi - b.hourly.rsi;
        if (rsiDiff !== 0) return rsiDiff;
        return a.displaySymbol.localeCompare(b.displaySymbol);
      });

      const niftyHourly = await fetchYahooBars('^NSEI', '1h', '10d', useCache);
      const ist = getIstNowParts();
      const lastTradingDate = niftyHourly?.[niftyHourly.length - 1]?.date ?? ist.dateStr;
      const lastTradingBarTime = niftyHourly?.[niftyHourly.length - 1]?.time ?? `${lastTradingDate} 15:15`;
      const isLive = ist.isMarketOpen && lastTradingDate === ist.dateStr;

      res.json({
        ok: true,
        scannedAt: new Date().toISOString(),
        mode,
        candleSlot,
        lastCandleTime:
          results[0]?.lastBarTime ?? (candleSlot === 'latest' ? lastTradingBarTime : `${lastTradingDate} ${candleSlot}`),
        marketStatus: isLive ? 'LIVE' : 'CLOSED',
        lastTradingDate,
        lastTradingBarTime,
        universeId,
        universeLabel,
        scannedCount: targets.length,
        matchedCount: results.length,
        durationMs: Date.now() - startMs,
        enabledRules,
        rulesMeta: getHourlyRulesMeta(mode),
        sectorSummary,
        results,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : '1H scan failed.' });
    }
  });

  // 2) GET /api/hourly-scanner/intraday
  app.get('/api/hourly-scanner/intraday', async (req: Request, res: Response) => {
    try {
      const rawSym = String(req.query.symbol ?? 'COALINDIA').trim();
      if (!rawSym) {
        res.status(400).json({ ok: false, error: 'Missing symbol.' });
        return;
      }
      const mode: HourlyScanMode = String(req.query.mode ?? 'bullish').toLowerCase() === 'bearish' ? 'bearish' : 'bullish';
      const signalSlot = String(req.query.signalSlot ?? '09:15');
      const useCache = String(req.query.force ?? '') !== '1';
      const symbol = normalizeHourlySymbol(rawSym);

      const [dailyBars, growwHourly, yhHourly, growwChain] = await Promise.all([
        fetchYahooBars(symbol, '1d', '1mo', useCache),
        fetchGrowwCashCandles(symbol, 60, 12, useCache),
        fetchYahooBars(symbol, '1h', '10d', useCache, SHORT_TTL_MS),
        fetchGrowwOptionChain(symbol, useCache),
      ]);
      const hourlyBars = growwHourly && growwHourly.length >= 3 ? growwHourly : yhHourly;
      if (!dailyBars || dailyBars.length < 2 || !hourlyBars || hourlyBars.length < 3) {
        res.status(404).json({ ok: false, error: `Could not fetch Daily/1H market data for ${rawSym.toUpperCase()}.` });
        return;
      }

      const latestDate = hourlyBars[hourlyBars.length - 1].date;
      const patchedDaily = patchMissingDailyBars(dailyBars, hourlyBars, latestDate);
      const prevDaily = [...patchedDaily].reverse().find((b) => b.date < latestDate) ?? patchedDaily[patchedDaily.length - 2];
      const pivots = computeFibonacciPivots(prevDaily.high, prevDaily.low, prevDaily.close);

      const sessionHourly = hourlyBars.filter((b) => b.date === latestDate);
      const vwapBars = computeVwapWithAngle(sessionHourly.length ? sessionHourly : hourlyBars.slice(-7));
      const firstCandle = vwapBars[0];
      const candle1015 = vwapBars.find((b) => b.hhmm === '10:15') ?? null;
      const slotOrder = ['09:15', '10:15', '11:15', '12:15', '13:15', '14:15', '15:15'];
      const sIdx = slotOrder.indexOf(signalSlot);
      const nextWaitSlot = sIdx >= 0 && sIdx + 1 < slotOrder.length ? slotOrder[sIdx + 1] : sIdx === -1 ? '10:15' : null;
      const minEntryHhmm = nextWaitSlot ?? '15:31';
      const postSignalBars = vwapBars.filter((b) => b.hhmm >= minEntryHhmm);
      const refCandle = postSignalBars[0] ?? candle1015 ?? vwapBars[vwapBars.length - 1];
      const lastBar = vwapBars[vwapBars.length - 1];
      const spotClose = lastBar.close;
      const currentVwap = lastBar.vwap ?? spotClose;

      const pivotItems: Array<[string, number]> = [
        ['S3', pivots.s3],
        ['S2', pivots.s2],
        ['S1', pivots.s1],
        ['PP', pivots.pp],
        ['R1', pivots.r1],
        ['R2', pivots.r2],
        ['R3', pivots.r3],
      ];
      let nearestPivotName = pivotItems[0][0];
      let nearestPivotVal = pivotItems[0][1];
      let bestDist = Math.abs(refCandle.close - nearestPivotVal);
      for (const [n, v] of pivotItems) {
        const d = Math.abs(refCandle.close - v);
        if (d < bestDist) {
          bestDist = d;
          nearestPivotName = n;
          nearestPivotVal = v;
        }
      }
      const pivotDistPct = round2((Math.abs(refCandle.close - nearestPivotVal) / Math.max(0.1, nearestPivotVal)) * 100);
      const isBullish = mode !== 'bearish';
      const spotSlLevel = isBullish ? round2(Math.min(currentVwap, nearestPivotVal)) : round2(Math.max(currentVwap, nearestPivotVal));
      const slBroken = isBullish ? spotClose < spotSlLevel : spotClose > spotSlLevel;

      const expiryInfo = resolveActiveNseExpiry(symbol, latestDate);
      if (growwChain?.expiryDate) {
        expiryInfo.expiryDate = growwChain.expiryDate.slice(0, 10);
      }

      // Resolve Fyers option contract master metadata for direct live order punching
      const fyersUnderlying = hourlyDisplayName(symbol);
      const targetYm = expiryInfo.expiryDate.slice(0, 7);
      const fyersLookup = await getLiveUnderlyingExpiryMeta(fyersUnderlying, targetYm);
      const fyersMeta = fyersLookup.meta;
      const fyersLot = fyersMeta?.lotSize ?? growwChain?.lotSize ?? getFallbackLotSize(symbol, spotClose);

      const entryPlan = computeOptionEntryPlan({
        symbol,
        currentVwap,
        spotClose,
        pivots,
        mode,
        prevRange: prevDaily.high - prevDaily.low,
        strikes: fyersMeta?.strikes?.length ? fyersMeta.strikes : growwChain?.strikes,
        lotSizeOverride: fyersLot,
      });

      const hv = computeRealizedHv(patchedDaily);

      const [ceNext, peNext, ceAtm, peAtm, sectorSummary] = await Promise.all([
        buildOptionContractChart({
          contractKey: 'ce_next',
          strike: entryPlan.nextAtmCeStrike,
          optType: 'CE',
          strikeLabel: 'ATM + 1 Strike (CE)',
          spotBars: vwapBars,
          spotSlLevel,
          hv,
          lotSize: entryPlan.lotSize,
          prevDaily,
          symbol,
          expiryInfo,
          growwChain,
          fyersMeta,
          useCache,
          currentSpot: spotClose,
          signalSlot,
        }),
        buildOptionContractChart({
          contractKey: 'pe_next',
          strike: entryPlan.nextAtmPeStrike,
          optType: 'PE',
          strikeLabel: 'ATM - 1 Strike (PE)',
          spotBars: vwapBars,
          spotSlLevel,
          hv,
          lotSize: entryPlan.lotSize,
          prevDaily,
          symbol,
          expiryInfo,
          growwChain,
          fyersMeta,
          useCache,
          currentSpot: spotClose,
          signalSlot,
        }),
        buildOptionContractChart({
          contractKey: 'ce_atm',
          strike: entryPlan.atmStrike,
          optType: 'CE',
          strikeLabel: 'ATM Strike (CE)',
          spotBars: vwapBars,
          spotSlLevel,
          hv,
          lotSize: entryPlan.lotSize,
          prevDaily,
          symbol,
          expiryInfo,
          growwChain,
          fyersMeta,
          useCache,
          currentSpot: spotClose,
          signalSlot,
        }),
        buildOptionContractChart({
          contractKey: 'pe_atm',
          strike: entryPlan.atmStrike,
          optType: 'PE',
          strikeLabel: 'ATM Strike (PE)',
          spotBars: vwapBars,
          spotSlLevel,
          hv,
          lotSize: entryPlan.lotSize,
          prevDaily,
          symbol,
          expiryInfo,
          growwChain,
          fyersMeta,
          useCache,
          currentSpot: spotClose,
          signalSlot,
        }),
        fetchSectorRankings('latest', useCache),
      ]);

      const spotHits: Array<{ hhmm: string; src: string }> = [];
      for (const b1h of postSignalBars) {
        const hVwap = touchesLevel(b1h, b1h.vwap ?? b1h.close, 0.45);
        const touchedP = pivotItems.find(([, v]) => touchesLevel(b1h, v, 0.35));
        if (hVwap && touchedP) spotHits.push({ hhmm: b1h.hhmm, src: `Spot VWAP & Fib ${touchedP[0]}` });
        else if (hVwap) spotHits.push({ hhmm: b1h.hhmm, src: 'Spot VWAP' });
        else if (touchedP) spotHits.push({ hhmm: b1h.hhmm, src: `Spot Fib ${touchedP[0]}` });
      }

      const rawSector = SYMBOL_TO_RAW_SECTOR[symbol] ?? 'Custom';
      const ist = getIstNowParts();
      const isLive = ist.isMarketOpen && latestDate === ist.dateStr;
      const angle1015 = refCandle.vwapAngleDeg ?? 0;
      const angleCur = lastBar.vwapAngleDeg ?? 0;
      const bestPostAngle = postSignalBars.length
        ? isBullish
          ? Math.max(...postSignalBars.map((b) => b.vwapAngleDeg ?? 0))
          : Math.min(...postSignalBars.map((b) => b.vwapAngleDeg ?? 0))
        : angle1015;

      res.json({
        ok: true,
        symbol,
        displaySymbol: hourlyDisplayName(symbol),
        sector: rawSector,
        optionsAvailable: Boolean(growwChain || fyersMeta),
        mode,
        signalSlot,
        nextWaitSlot,
        sessionDate: latestDate,
        expiry: expiryInfo,
        marketStatus: isLive ? 'LIVE' : 'CLOSED',
        lastTradingDate: latestDate,
        lastTradingBarTime: lastBar.time,
        spotClose,
        prevClose: prevDaily.close,
        spotChangePct: prevDaily.close > 0 ? round2(((spotClose - prevDaily.close) / prevDaily.close) * 100) : 0,
        currentVwap,
        hvPct: round2(hv * 100),
        entryPlan,
        optionCharts: { ce_next: ceNext, pe_next: peNext, ce_atm: ceAtm, pe_atm: peAtm },
        firstCandle: {
          time: firstCandle.hhmm,
          open: firstCandle.open,
          high: firstCandle.high,
          low: firstCandle.low,
          close: firstCandle.close,
        },
        candle1015: {
          found: Boolean(candle1015),
          time: refCandle.hhmm,
          open: refCandle.open,
          high: refCandle.high,
          low: refCandle.low,
          close: refCandle.close,
          vwap: refCandle.vwap ?? refCandle.close,
          touchedVwap: Boolean(
            candle1015 &&
              (touchesLevel(candle1015, candle1015.vwap ?? candle1015.close, 0.45) ||
                pivotItems.some(([, v]) => touchesLevel(candle1015, v, 0.35)))
          ),
          anyPost1015TouchedVwap: spotHits.length > 0,
          vwapHitAt: spotHits[0]?.hhmm ?? null,
          vwapHitTimes: spotHits.map((r) => r.hhmm).slice(0, 8),
          triggerSource: spotHits[0]?.src ?? null,
        },
        vwapAngle: {
          at1015Deg: angle1015,
          currentDeg: angleCur,
          bestPost1015Deg: bestPostAngle,
          requiredDeg: isBullish ? 45 : -45,
          passedAt1015: isBullish ? angle1015 >= 45 : angle1015 <= -45,
        },
        pivots,
        nearestPivot: {
          name: nearestPivotName,
          price: nearestPivotVal,
          distancePct: pivotDistPct,
          isNear: pivotDistPct <= 0.75,
        },
        spotStopLoss: {
          level: spotSlLevel,
          brokenOnLastClose: slBroken,
          ruleText: isBullish
            ? 'Exit if 1-Hour spot candle closes BELOW VWAP or Pivot'
            : 'Exit if 1-Hour spot candle closes ABOVE VWAP or Pivot',
        },
        targets: entryPlan.targets,
        bars: vwapBars,
        sectorSummary,
        sectorConfirmation: computeSectorConfirmation(symbol, rawSector, mode, sectorSummary),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Intraday evaluation failed.' });
    }
  });

  // 3) POST /api/hourly-scanner/backtest
  app.post('/api/hourly-scanner/backtest', async (req: Request, res: Response) => {
    const startMs = Date.now();
    try {
      const body = (req.body ?? {}) as {
        mode?: string;
        universe?: string;
        customSymbols?: string[];
        requireVwapAngle?: boolean;
        requireVwapTouch?: boolean;
        forceRefresh?: boolean;
      };
      const mode: HourlyScanMode = String(body.mode ?? 'bullish').toLowerCase() === 'bearish' ? 'bearish' : 'bullish';
      const universeRaw = String(body.universe ?? 'nifty50_fno');
      const universeId: HourlyUniverseId =
        universeRaw === 'all_nse_fno' || universeRaw === 'bank_fin_fno' || universeRaw === 'custom'
          ? universeRaw
          : 'nifty50_fno';
      const requireVwapAngle = body.requireVwapAngle !== false;
      const requireVwapTouch = body.requireVwapTouch !== false;
      const useCache = !body.forceRefresh;
      const isBullish = mode !== 'bearish';

      const { label: universeLabel, items: rawTargets } = buildHourlyUniverse(universeId, body.customSymbols);
      // Keep full-universe backtest responsive inside serverless timeouts (cap at 55 symbols)
      const targets = rawTargets.slice(0, universeId === 'all_nse_fno' ? 55 : rawTargets.length);

      const perSymbol = await mapPool(targets, 8, async ([symbol]): Promise<HourlyBacktestTrade[]> => {
        const [dailyBars, hourlyBars] = await Promise.all([
          fetchYahooBars(symbol, '1d', '1y', useCache, 15 * 60 * 1000),
          fetchYahooBars(symbol, '1h', '60d', useCache, 15 * 60 * 1000),
        ]);
        if (!dailyBars || dailyBars.length < 30 || !hourlyBars || hourlyBars.length < 40) return [];

        const hourlyEnrichedFull = enrichHourlyBars(hourlyBars, 20, 14);
        const tsToHIdx = new Map<number, number>();
        hourlyBars.forEach((b, idx) => tsToHIdx.set(b.ts, idx));

        const datesOrdered: string[] = [];
        const byDate = new Map<string, HourlyBar[]>();
        for (const b of hourlyBars) {
          if (!byDate.has(b.date)) {
            datesOrdered.push(b.date);
            byDate.set(b.date, []);
          }
          byDate.get(b.date)!.push(b);
        }

        const trades: HourlyBacktestTrade[] = [];
        let dPtr = 0;

        for (const day of datesOrdered) {
          const dayBars = byDate.get(day)!;
          if (dayBars.length < 3) continue;
          while (dPtr < dailyBars.length && dailyBars[dPtr].date < day) dPtr++;
          if (dPtr < 22) continue;

          const prevDailyWindow = dailyBars.slice(Math.max(0, dPtr - 90), dPtr);
          const prevDaily = prevDailyWindow[prevDailyWindow.length - 1];
          const pivots = computeFibonacciPivots(prevDaily.high, prevDaily.low, prevDaily.close);
          const rngEst = Math.max(1, Math.abs(prevDaily.high - prevDaily.low));
          const vwapDayBars = computeVwapWithAngle(dayBars);

          let signalIdx: number | null = null;
          let signalTime = '';
          for (let i = 0; i < vwapDayBars.length; i++) {
            const bar = vwapDayBars[i];
            if (bar.hhmm < '09:15' || bar.hhmm >= '15:15') continue;
            const globalHIdx = tsToHIdx.get(bar.ts) ?? -1;
            if (globalHIdx < 21) continue;
            const hCur = hourlyEnrichedFull[globalHIdx];
            if (hCur.sma == null || hCur.rsi == null) continue;
            if (isBullish) {
              if (hCur.close <= hCur.sma || hCur.rsi <= 60) continue;
              if ([1, 2, 3, 4, 5].some((k) => hCur.close <= hourlyEnrichedFull[globalHIdx - k].high)) continue;
            } else {
              if (hCur.close >= hCur.sma || hCur.rsi >= 40) continue;
              if ([1, 2, 3, 4, 5].some((k) => hCur.close >= hourlyEnrichedFull[globalHIdx - k].low)) continue;
            }

            const hSlice = hourlyEnrichedFull.slice(Math.max(0, globalHIdx - 25), globalHIdx + 1);
            const dSlice = [...prevDailyWindow, { ...bar, date: day }];
            const dEnr = enrichHourlyBars(dSlice, 20, 14);
            const snap = evaluateHourlyRuleSnapshot(dEnr, hSlice, mode, DEFAULT_HOURLY_ENABLED_RULES);
            if (snap?.allPassed) {
              signalIdx = i;
              signalTime = bar.hhmm;
              break;
            }
          }

          if (signalIdx === null) continue;

          for (let j = signalIdx + 1; j < vwapDayBars.length; j++) {
            const ebar = vwapDayBars[j];
            const prevBar = vwapDayBars[j - 1];
            if (ebar.hhmm >= '15:15') break;

            const prevAngle = prevBar.vwapAngleDeg ?? 0;
            if (requireVwapAngle) {
              if (isBullish && prevAngle < 45) continue;
              if (!isBullish && prevAngle > -45) continue;
            }

            const barVwap = ebar.vwap ?? ebar.close;
            let entryPrice: number;
            if (requireVwapTouch) {
              if (!(ebar.low <= barVwap && barVwap <= ebar.high)) continue;
              entryPrice = round2(barVwap);
            } else {
              entryPrice = round2(ebar.open);
            }
            if (entryPrice <= 0) continue;

            const pivotList: Array<[string, number]> = isBullish
              ? [
                  ['S3', pivots.s3],
                  ['S2', pivots.s2],
                  ['S1', pivots.s1],
                  ['PP', pivots.pp],
                  ['R1', pivots.r1],
                  ['R2', pivots.r2],
                  ['R3', pivots.r3],
                ]
              : [
                  ['R3', pivots.r3],
                  ['R2', pivots.r2],
                  ['R1', pivots.r1],
                  ['PP', pivots.pp],
                  ['S1', pivots.s1],
                  ['S2', pivots.s2],
                  ['S3', pivots.s3],
                ];

            let supName: string | null = null;
            let supVal: number | null = null;
            let useSupSl = false;
            let targetPrice: number;
            let slEntryBar: number;

            if (isBullish) {
              const supCands = pivotList.filter(([, v]) => v <= entryPrice * 1.001);
              if (supCands.length) {
                const best = supCands.reduce((a, b) => (b[1] > a[1] ? b : a));
                supName = best[0];
                supVal = best[1];
                useSupSl = (entryPrice - supVal) / entryPrice <= 0.008;
              }
              const nextTgts = [...pivotList, ['R4', round2(pivots.pp + 1.618 * rngEst)] as [string, number]].filter(
                ([, v]) => v >= entryPrice * 1.006
              );
              targetPrice = nextTgts.length ? nextTgts[0][1] : round2(entryPrice * 1.015);
              slEntryBar = useSupSl && supVal != null ? Math.min(barVwap, supVal) : barVwap;
            } else {
              const resCands = pivotList.filter(([, v]) => v >= entryPrice * 0.999);
              if (resCands.length) {
                const best = resCands.reduce((a, b) => (b[1] < a[1] ? b : a));
                supName = best[0];
                supVal = best[1];
                useSupSl = (supVal - entryPrice) / entryPrice <= 0.008;
              }
              const nextTgts = [...pivotList, ['S4', round2(pivots.pp - 1.618 * rngEst)] as [string, number]].filter(
                ([, v]) => v <= entryPrice * 0.994
              );
              targetPrice = nextTgts.length ? nextTgts[0][1] : round2(entryPrice * 0.985);
              slEntryBar = useSupSl && supVal != null ? Math.max(barVwap, supVal) : barVwap;
            }

            let exitPrice = vwapDayBars[vwapDayBars.length - 1].close;
            let exitTime = vwapDayBars[vwapDayBars.length - 1].hhmm;
            let exitReason = 'EOD Close (15:15)';

            if (isBullish && ebar.close < slEntryBar) {
              exitPrice = ebar.close;
              exitTime = ebar.hhmm;
              exitReason = '1H Close < VWAP/Pivot SL';
            } else if (!isBullish && ebar.close > slEntryBar) {
              exitPrice = ebar.close;
              exitTime = ebar.hhmm;
              exitReason = '1H Close > VWAP/Pivot SL';
            } else {
              for (let k = j + 1; k < vwapDayBars.length; k++) {
                const fb = vwapDayBars[k];
                const fv = fb.vwap ?? fb.close;
                if (isBullish) {
                  if (fb.high >= targetPrice) {
                    exitPrice = targetPrice;
                    exitTime = fb.hhmm;
                    exitReason = 'Fib Pivot Target';
                    break;
                  }
                  const floor = useSupSl && supVal != null ? Math.min(fv, supVal) : fv;
                  if (fb.close < floor) {
                    exitPrice = fb.close;
                    exitTime = fb.hhmm;
                    exitReason = '1H Close < VWAP/Pivot SL';
                    break;
                  }
                } else {
                  if (fb.low <= targetPrice) {
                    exitPrice = targetPrice;
                    exitTime = fb.hhmm;
                    exitReason = 'Fib Pivot Target';
                    break;
                  }
                  const ceil = useSupSl && supVal != null ? Math.max(fv, supVal) : fv;
                  if (fb.close > ceil) {
                    exitPrice = fb.close;
                    exitTime = fb.hhmm;
                    exitReason = '1H Close > VWAP/Pivot SL';
                    break;
                  }
                }
              }
            }

            const pnlPts = round2(isBullish ? exitPrice - entryPrice : entryPrice - exitPrice);
            const pnlPct = round2((pnlPts / entryPrice) * 100);
            const lotSize = getFallbackLotSize(symbol, entryPrice);
            trades.push({
              date: day,
              symbol: hourlyDisplayName(symbol),
              mode,
              entryTime: ebar.hhmm,
              entryPrice,
              vwapAtEntry: round2(barVwap),
              vwapAngleDeg: prevAngle,
              pivotRef: `${supName ? `${useSupSl ? 'Dual' : isBullish ? 'Sup' : 'Res'} ${supName} ₹${supVal?.toFixed(1)}` : 'VWAP'} · Sig ${signalTime}`,
              targetPrice: round2(targetPrice),
              exitTime,
              exitPrice: round2(exitPrice),
              lotSize,
              pnlPoints: pnlPts,
              pnlPct,
              pnlValue: round2(pnlPts * lotSize),
              exitReason,
            });
            break;
          }
        }
        return trades;
      });

      const allTrades = perSymbol
        .flat()
        .sort((a, b) => b.date.localeCompare(a.date) || b.entryTime.localeCompare(a.entryTime) || a.symbol.localeCompare(b.symbol));
      const wins = allTrades.filter((t) => t.pnlPct > 0);
      const losses = allTrades.filter((t) => t.pnlPct <= 0);
      const grossWinPct = wins.reduce((a, t) => a + t.pnlPct, 0);
      const grossLossPct = Math.abs(losses.reduce((a, t) => a + t.pnlPct, 0));

      let equity = 0;
      let peak = 0;
      let maxDd = 0;
      let eqVal = 0;
      let peakVal = 0;
      let maxDdVal = 0;
      const monthBuckets = new Map<string, HourlyBacktestTrade[]>();

      for (const t of [...allTrades].reverse()) {
        equity += t.pnlPct;
        peak = Math.max(peak, equity);
        maxDd = Math.max(maxDd, peak - equity);
        eqVal += t.pnlValue;
        peakVal = Math.max(peakVal, eqVal);
        maxDdVal = Math.max(maxDdVal, peakVal - eqVal);
        const ym = t.date.slice(0, 7);
        const list = monthBuckets.get(ym) ?? [];
        list.push(t);
        monthBuckets.set(ym, list);
      }

      const monthlyBreakdown: HourlyBacktestMonthlyRow[] = Array.from(monthBuckets.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, rows]) => {
          const w = rows.filter((r) => r.pnlPct > 0).length;
          return {
            month,
            label: month,
            trades: rows.length,
            wins: w,
            losses: rows.length - w,
            winRatePct: rows.length ? round2((w / rows.length) * 100) : 0,
            returnPct: round2(rows.reduce((a, r) => a + r.pnlPct, 0)),
            netPnlValue: round2(rows.reduce((a, r) => a + r.pnlValue, 0)),
          };
        });

      res.json({
        ok: true,
        mode,
        universeLabel,
        windowNote: `Last 60D 1-Hour · Signal (09:15–14:15) -> VWAP Pullback Entry`,
        requireVwapAngle,
        requireVwapTouch,
        totalTrades: allTrades.length,
        wins: wins.length,
        losses: losses.length,
        winRatePct: allTrades.length ? round2((wins.length / allTrades.length) * 100) : 0,
        totalReturnPct: round2(allTrades.reduce((a, t) => a + t.pnlPct, 0)),
        avgWinPct: wins.length ? round2(grossWinPct / wins.length) : 0,
        avgLossPct: losses.length ? round2(-grossLossPct / losses.length) : 0,
        profitFactor: grossLossPct > 0 ? round2(grossWinPct / grossLossPct) : round2(grossWinPct),
        maxDrawdownPct: round2(maxDd),
        totalProfitValue: round2(allTrades.filter((t) => t.pnlValue > 0).reduce((a, t) => a + t.pnlValue, 0)),
        totalLossValue: round2(Math.abs(allTrades.filter((t) => t.pnlValue < 0).reduce((a, t) => a + t.pnlValue, 0))),
        netPnlValue: round2(allTrades.reduce((a, t) => a + t.pnlValue, 0)),
        maxDrawdownValue: round2(maxDdVal),
        monthlyBreakdown,
        durationMs: Date.now() - startMs,
        trades: allTrades.slice(0, 120),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Backtest failed.' });
    }
  });

  // 4) POST /api/hourly-scanner/order — direct Fyers order routing via existing token + static IP proxy
  app.post('/api/hourly-scanner/order', async (req: Request, res: Response) => {
    if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ ok: false, error: 'Forbidden origin.' });
      return;
    }
    const creds = deps.getFyersCredentials();
    const tokenInfo = deps.getActiveFyersToken(req);
    if (!creds.clientId || !tokenInfo.accessToken) {
      res.status(400).json({ ok: false, error: 'Fyers is not connected. Connect Fyers first to place live orders.' });
      return;
    }

    const body = (req.body ?? {}) as {
      fyersSymbol?: string;
      qty?: number;
      orderType?: 'STOP_LIMIT' | 'LIMIT' | 'MARKET';
      limitPrice?: number;
      stopPrice?: number;
      stopLossPts?: number;
      takeProfitPts?: number;
    };

    const symbol = String(body.fyersSymbol ?? '').trim().toUpperCase();
    const qty = Math.round(Number(body.qty ?? 0));
    const orderTypeRaw = String(body.orderType ?? 'LIMIT').trim().toUpperCase();
    const orderType: 'STOP_LIMIT' | 'LIMIT' | 'MARKET' =
      orderTypeRaw === 'MARKET' ? 'MARKET' : orderTypeRaw === 'STOP_LIMIT' ? 'STOP_LIMIT' : 'LIMIT';
    const rawLimit = Number(body.limitPrice ?? 0);
    const rawStop = Number(body.stopPrice ?? 0);

    if (!OPTION_SYMBOL_RE.test(symbol)) {
      res.status(400).json({ ok: false, error: `Invalid Fyers option symbol: ${symbol || 'empty'}` });
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      res.status(400).json({ ok: false, error: 'Quantity must be a positive multiple of lot size.' });
      return;
    }
    if (orderType === 'LIMIT' && (!Number.isFinite(rawLimit) || rawLimit <= 0)) {
      res.status(400).json({ ok: false, error: 'Valid limit price required for LIMIT order.' });
      return;
    }
    if (orderType === 'STOP_LIMIT' && (!Number.isFinite(rawStop) || rawStop <= 0)) {
      res.status(400).json({ ok: false, error: 'Valid trigger stopPrice required for SL-Limit (STOP_LIMIT) order.' });
      return;
    }

    const stopTick = orderType === 'STOP_LIMIT' ? roundTick(rawStop) : 0;
    const limitTick =
      orderType === 'MARKET'
        ? 0
        : orderType === 'STOP_LIMIT'
        ? Number.isFinite(rawLimit) && rawLimit >= stopTick
          ? roundTick(rawLimit)
          : roundTick(Math.max(stopTick + 0.05, stopTick * 1.005))
        : roundTick(rawLimit);

    const payload: Record<string, unknown> = {
      symbol,
      qty,
      type: orderType === 'MARKET' ? 2 : orderType === 'STOP_LIMIT' ? 4 : 1,
      side: 1,
      productType: 'INTRADAY',
      limitPrice: limitTick,
      stopPrice: stopTick,
      validity: 'DAY',
      disclosedQty: 0,
      offlineOrder: false,
    };
    const slPts = Number(body.stopLossPts ?? 0);
    const tpPts = Number(body.takeProfitPts ?? 0);
    if (Number.isFinite(slPts) && slPts >= 0.05) payload.stopLoss = roundTick(slPts);
    if (Number.isFinite(tpPts) && tpPts >= 0.05) payload.takeProfit = roundTick(tpPts);

    try {
      const resp = await deps.fyersFetch(`${FYERS_API_HOST}/api/v3/orders/sync`, {
        method: 'POST',
        headers: {
          Authorization: `${creds.clientId}:${tokenInfo.accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await resp.json()) as { s?: string; id?: string; message?: string; code?: number };
      const ist = getIstNowParts();
      if (!resp.ok || json.s !== 'ok') {
        res.status(resp.status >= 400 ? resp.status : 502).json({
          ok: false,
          brokerMessage: json.message || `Fyers rejected order (HTTP ${resp.status}).`,
          submittedAtIst: `${ist.timeHms} IST`,
        });
        return;
      }
      res.json({
        ok: true,
        brokerOrderId: json.id ?? null,
        brokerMessage: json.message || 'Order submitted to Fyers.',
        symbol,
        qty,
        orderType,
        stopPrice: payload.stopPrice,
        limitPrice: payload.limitPrice,
        submittedAtIst: `${ist.timeHms} IST`,
      });
    } catch {
      res.status(502).json({ ok: false, error: 'Could not reach Fyers order endpoint (/api/v3/orders/sync).' });
    }
  });
}
