// Isolated Express routes for the Bearish Futures 15-Min Breakout Screener (4th screener).
// Reuses existing Fyers option master & order routing without disturbing the other 3 screeners.
import type { Express, Request, Response } from 'express';
import { getIstNowParts } from '../src/lib/nseUniverse.js';
import {
  HOURLY_SECTOR_INDICES,
  bsmOptionPrice,
  computeRealizedHv,
  computeSectorConfirmation,
  computeVwapWithAngle,
  fmtStrike,
  getFallbackLotSize,
  getNseStrikeStep,
  hourlyDisplayName,
  normalizeNseHourlyBars,
  resolveActiveNseExpiry,
  round2,
  solveImpliedVol,
  type HourlyBar,
  type HourlySectorEntry,
  type HourlySectorSummary,
} from '../src/lib/hourlyScannerEngine.js';
import {
  aggregate5mTo15mBars,
  buildBearishBreakoutOptionPlan,
  buildBearishFuturesUniverse,
  computeEmaSeries,
  type BearishFuturesBacktestTrade,
  type BearishFuturesResultRow,
  type BearishFuturesUniverseId,
} from '../src/lib/bearishFuturesEngine.js';
import { getLiveUnderlyingExpiryMeta, lookupLiveOptionContract } from './fyersMaster.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const SHORT_TTL_MS = 25 * 1000;
const memCache = new Map<string, { expiresAt: number; data: unknown }>();

function getCached<T>(key: string): T | null {
  const entry = memCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.data as T;
}

function setCached(key: string, data: unknown, ttlMs = CACHE_TTL_MS): void {
  if (memCache.size > 600) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
  memCache.set(key, { expiresAt: Date.now() + ttlMs, data });
}

function formatIstParts(unixSec: number): { date: string; hhmm: string } {
  const dt = new Date((unixSec + 19_800) * 1000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, hhmm: `${hh}:${mm}` };
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur]);
    }
  });
  await Promise.all(workers);
  return results;
}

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

async function fetchYahooBars(
  symbol: string,
  interval: '1d' | '1wk' | '1h' | '15m' | '5m',
  range: string,
  useCache = true,
  ttlMs = CACHE_TTL_MS
): Promise<HourlyBar[] | null> {
  const key = `bf_yh:${symbol}:${interval}:${range}`;
  if (useCache) {
    const hit = getCached<HourlyBar[]>(key);
    if (hit) return hit;
  }

  const hosts = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
  let payload: YahooChartPayload | null = null;
  for (let i = 0; i < 2; i++) {
    const host = hosts[(i + (symbol.length % 2)) % 2];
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
    const { date, hhmm } = formatIstParts(ts);
    bars.push({
      ts,
      date,
      hhmm,
      time: interval === '1d' || interval === '1wk' ? date : `${date} ${hhmm}`,
      open: round2(o),
      high: round2(h),
      low: round2(l),
      close: round2(c),
      volume: Math.max(0, Math.round(v ?? 0)),
    });
  }
  if (interval === '1h' && bars.length > 0) bars = normalizeNseHourlyBars(bars);
  if (bars.length > 0) setCached(key, bars, ttlMs);
  return bars.length > 0 ? bars : null;
}

async function fetchGrowwJson<T>(url: string, timeoutMs = 6000): Promise<T | null> {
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

interface GrowwPeLookup {
  contractId: string;
  ltp: number;
  lotSize: number;
  expiryDate: string | null;
  strike: number;
}

async function fetchGrowwPeContract(symbol: string, targetStrike: number, useCache = true): Promise<GrowwPeLookup | null> {
  const base = hourlyDisplayName(symbol);
  const sidKey = `bf_gsid:${base}`;
  let sid = getCached<string>(sidKey);
  if (!sid) {
    const data = await fetchGrowwJson<{
      content?: Array<{ nse_scrip_code?: string; entity_type?: string; title?: string; search_id?: string }>;
    }>(`https://groww.in/v1/api/search/v1/entity?app=false&page=0&q=${encodeURIComponent(base)}&size=8`);
    const content = data?.content ?? [];
    const hit =
      content.find((x) => (x.nse_scrip_code || '').toUpperCase() === base.toUpperCase() && x.search_id) ??
      content.find((x) => x.entity_type === 'OPTION_CHAIN' && x.search_id);
    sid = hit?.search_id ?? null;
    if (sid) setCached(sidKey, sid, 24 * 60 * 60 * 1000);
  }
  if (!sid) return null;

  const ocKey = `bf_goc:${sid}`;
  let oc = useCache ? getCached<{
    expiryDate: string | null;
    lotSize: number;
    peByStrike: Record<string, { contractId: string; ltp: number; lotSize: number; strike: number }>;
  }>(ocKey) : null;

  if (!oc) {
    const ocJson = await fetchGrowwJson<{
      optionChain?: {
        expiryDetailsDto?: { currentExpiry?: string; expiryLotSize?: number };
        optionChains?: Array<{
          putOption?: { strikePrice?: number; growwContractId?: string; ltp?: number; marketLot?: number };
        }>;
      };
    }>(`https://groww.in/v1/api/option_chain_service/v1/option_chain/${encodeURIComponent(sid)}`);
    const chain = ocJson?.optionChain;
    if (!chain?.optionChains?.length) return null;
    const peByStrike: Record<string, { contractId: string; ltp: number; lotSize: number; strike: number }> = {};
    const lotSize = Math.round(Number(chain.expiryDetailsDto?.expiryLotSize ?? 0));
    for (const row of chain.optionChains) {
      const opt = row.putOption;
      if (!opt?.strikePrice || !opt.growwContractId) continue;
      const st = fmtStrike(Number(opt.strikePrice) / 100);
      peByStrike[String(st)] = {
        contractId: String(opt.growwContractId),
        ltp: round2(Number(opt.ltp ?? 0)),
        lotSize: Math.round(Number(opt.marketLot ?? lotSize ?? 0)),
        strike: st,
      };
    }
    oc = { expiryDate: chain.expiryDetailsDto?.currentExpiry ?? null, lotSize, peByStrike };
    setCached(ocKey, oc, SHORT_TTL_MS);
  }

  const exact = oc.peByStrike[String(fmtStrike(targetStrike))];
  if (exact) return { ...exact, expiryDate: oc.expiryDate };
  const entries = Object.values(oc.peByStrike);
  if (!entries.length) return null;
  const closest = entries.reduce((best, cur) =>
    Math.abs(cur.strike - targetStrike) < Math.abs(best.strike - targetStrike) ? cur : best
  );
  return { ...closest, expiryDate: oc.expiryDate };
}

async function fetchGrowwOptBars(contractId: string, intervalMin: 60 | 15 | 5, useCache = true): Promise<HourlyBar[] | null> {
  const key = `bf_gopt:${contractId}:${intervalMin}`;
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
    const { date, hhmm } = formatIstParts(tsSec);
    if (hhmm < '09:15' || hhmm > '15:30') continue;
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
  if (intervalMin === 60) bars = normalizeNseHourlyBars(bars);
  if (bars.length > 0) setCached(key, bars, SHORT_TTL_MS);
  return bars.length > 0 ? bars : null;
}

async function fetchSectorSummary(useCache = true): Promise<HourlySectorSummary> {
  const key = 'bf_sectors';
  if (useCache) {
    const hit = getCached<HourlySectorSummary>(key);
    if (hit) return hit;
  }
  const raw = await mapPool([...HOURLY_SECTOR_INDICES], 5, async ([sym, name]): Promise<HourlySectorEntry | null> => {
    const daily = await fetchYahooBars(sym, '1d', '1mo', useCache);
    if (!daily || daily.length < 2) return null;
    const cur = daily[daily.length - 1].close;
    const prev = daily[daily.length - 2].close;
    return {
      symbol: sym,
      name,
      close: round2(cur),
      changePct: prev > 0 ? round2(((cur - prev) / prev) * 100) : 0,
    };
  });
  const valid = raw.filter((x): x is HourlySectorEntry => x !== null);
  const byDesc = [...valid].sort((a, b) => b.changePct - a.changePct);
  const byAsc = [...valid].sort((a, b) => a.changePct - b.changePct);
  const summary: HourlySectorSummary = {
    topGainers: byDesc.slice(0, 3).map((x, i) => ({ ...x, rank: i + 1 })),
    topLosers: byAsc.slice(0, 3).map((x, i) => ({ ...x, rank: i + 1 })),
    allSectors: byDesc,
  };
  if (valid.length > 0) setCached(key, summary, 2 * 60 * 1000);
  return summary;
}

export function registerBearishFuturesRoutes(app: Express): void {
  // 1) POST /api/bearish-futures/scan
  app.post('/api/bearish-futures/scan', async (req: Request, res: Response) => {
    const startMs = Date.now();
    try {
      const body = (req.body ?? {}) as {
        universe?: string;
        customSymbols?: string[];
        minClose?: number;
        minVolume?: number;
        forceRefresh?: boolean;
      };
      const universeRaw = String(body.universe ?? 'nifty50_fno');
      const universeId: BearishFuturesUniverseId =
        universeRaw === 'all_futures' || universeRaw === 'bank_fin_fno' || universeRaw === 'custom'
          ? universeRaw
          : 'nifty50_fno';
      const minClose = Math.max(1, Number(body.minClose ?? 100) || 100);
      const minVolume = Math.max(0, Math.round(Number(body.minVolume ?? 500_000) || 500_000));
      const useCache = !body.forceRefresh;

      const { label: universeLabel, items: targets } = buildBearishFuturesUniverse(universeId, body.customSymbols);
      const sectorSummary = await fetchSectorSummary(useCache);

      const evaluated = await mapPool(targets, 8, async ([symbol, sector]): Promise<BearishFuturesResultRow | null> => {
        const daily = await fetchYahooBars(symbol, '1d', '6mo', useCache);
        if (!daily || daily.length < 15) return null;

        const dCur = daily[daily.length - 1];
        const dPrev = daily[daily.length - 2];

        // Fast liquidity & price filters (5 & 6)
        if (dCur.close < minClose || dCur.volume < minVolume) return null;
        // Filter 1 & 2: Daily Low < Prev Day Low AND Daily Close < Prev Day Close
        if (!(dCur.low < dPrev.low && dCur.close < dPrev.close)) return null;

        // Filter 3: Daily EMA(4) < Daily EMA(7)
        const dCloses = daily.map((b) => b.close);
        const dEma4 = computeEmaSeries(dCloses, 4)[dCloses.length - 1];
        const dEma7 = computeEmaSeries(dCloses, 7)[dCloses.length - 1];
        if (dEma4 == null || dEma7 == null || dEma4 >= dEma7) return null;

        // Filter 4: Weekly EMA(4) < Weekly EMA(7)
        const weeklyRaw = await fetchYahooBars(symbol, '1wk', '2y', useCache);
        if (!weeklyRaw || weeklyRaw.length < 10) return null;
        const wMap = new Map<string, HourlyBar>();
        for (const wb of weeklyRaw) {
          if (wb.close > 0 && wb.high > 0) wMap.set(wb.date, wb);
        }
        const weekly = Array.from(wMap.values()).sort((a, b) => a.date.localeCompare(b.date));
        if (weekly.length < 10) return null;
        const wCloses = weekly.map((b) => b.close);
        wCloses[wCloses.length - 1] = dCur.close;
        const wEma4 = computeEmaSeries(wCloses, 4)[wCloses.length - 1];
        const wEma7 = computeEmaSeries(wCloses, 7)[wCloses.length - 1];
        if (wEma4 == null || wEma7 == null || wEma4 >= wEma7) return null;

        // All 6 filters passed — evaluate 1st 15m Low/High breakdown + ATM PE plan
        const [bars1hRaw, bars15mRaw, bars5mRaw] = await Promise.all([
          fetchYahooBars(symbol, '1h', '10d', useCache, SHORT_TTL_MS),
          fetchYahooBars(symbol, '15m', '5d', useCache, SHORT_TTL_MS),
          fetchYahooBars(symbol, '5m', '5d', useCache, SHORT_TTL_MS),
        ]);
        const sessDate = bars15mRaw?.[bars15mRaw.length - 1]?.date ?? bars1hRaw?.[bars1hRaw.length - 1]?.date ?? dCur.date;
        const sess1h = (bars1hRaw ?? []).filter((b) => b.date === sessDate);
        const vwap1h = sess1h.length ? computeVwapWithAngle(sess1h) : [];
        const liveSpot = vwap1h[vwap1h.length - 1]?.close ?? dCur.close;
        const spotVwap = vwap1h[vwap1h.length - 1]?.vwap ?? liveSpot;
        const vwapAngleDeg = vwap1h[vwap1h.length - 1]?.vwapAngleDeg ?? 0;

        let sess15m = (bars15mRaw ?? []).filter((b) => b.date === sessDate && b.hhmm >= '09:15' && b.hhmm <= '15:15');
        const sess5m = (bars5mRaw ?? []).filter((b) => b.date === sessDate && b.hhmm >= '09:15' && b.hhmm <= '15:30');
        if (!sess15m.length && sess5m.length) sess15m = aggregate5mTo15mBars(sess5m);

        const first15mBar = sess15m.find((b) => b.hhmm === '09:15') ?? sess15m[0] ?? null;
        const first15mLow = first15mBar ? round2(first15mBar.low) : round2(dCur.low);
        const first15mHigh = first15mBar ? round2(first15mBar.high) : round2(dCur.high);

        const post5m = sess5m.filter((b) => b.hhmm >= '09:30');
        const post15m = sess15m.filter((b) => b.hhmm >= '09:30');
        const postSource = post5m.length ? post5m : post15m;
        const spotHitIdx = postSource.findIndex((b) => b.low < first15mLow);
        const first15mLowBroken = spotHitIdx >= 0;
        const first15mLowBrokenAt = spotHitIdx >= 0 ? postSource[spotHitIdx].hhmm : null;
        const postCrossSpotBars = spotHitIdx >= 0 ? postSource.slice(spotHitIdx + 1) : [];

        // Resolve ATM PE strike + expiry + live Groww / Fyers contract
        const step = getNseStrikeStep(symbol, liveSpot);
        const atmStrike = fmtStrike(Math.round(liveSpot / step) * step);
        const expInfo = resolveActiveNseExpiry(symbol, sessDate);
        const [growwPe, fyersLookup] = await Promise.all([
          fetchGrowwPeContract(symbol, atmStrike, useCache),
          getLiveUnderlyingExpiryMeta(hourlyDisplayName(symbol), expInfo.expiryDate.slice(0, 7)),
        ]);
        if (growwPe?.expiryDate) expInfo.expiryDate = growwPe.expiryDate.slice(0, 10);
        const peStrike = growwPe?.strike ?? atmStrike;
        const fyersPe = lookupLiveOptionContract(fyersLookup.meta, peStrike, 'PE');
        const lotSize = fyersPe?.lotSize || growwPe?.lotSize || getFallbackLotSize(symbol, liveSpot);
        const hv = computeRealizedHv(daily);
        const safeDte = Math.max(0.35, expInfo.dteDays);
        const sigma =
          growwPe && growwPe.ltp > 0
            ? solveImpliedVol(growwPe.ltp, liveSpot, peStrike, 'PE', safeDte / 365, hv)
            : hv;

        // Option 1st 15m High Break Check (Groww real bars if available, else BSM from Spot 15m)
        let optFirst15mHigh: number | null = null;
        let optFirst15mLow: number | null = null;
        let optFirst15mHighBroken = false;
        let optFirst15mHighBrokenAt: string | null = null;
        let optBars1h: HourlyBar[] = [];
        let priceSource = 'BSM Model';
        let curOptPrem = bsmOptionPrice(liveSpot, peStrike, 'PE', sigma, safeDte / 365).price;

        if (growwPe?.contractId) {
          const [g1h, g15, g5] = await Promise.all([
            fetchGrowwOptBars(growwPe.contractId, 60, useCache),
            fetchGrowwOptBars(growwPe.contractId, 15, useCache),
            fetchGrowwOptBars(growwPe.contractId, 5, useCache),
          ]);
          optBars1h = (g1h ?? []).filter((b) => b.date === sessDate);
          const optSess15 = (g15 ?? []).filter((b) => b.date === sessDate);
          const optSess5 = (g5 ?? []).filter((b) => b.date === sessDate);
          const optOpen15 = optSess15.find((b) => b.hhmm === '09:15') ?? optSess15[0] ?? null;
          if (optOpen15) {
            optFirst15mHigh = round2(optOpen15.high);
            optFirst15mLow = round2(optOpen15.low);
            const postOpt = optSess5.filter((b) => b.hhmm >= '09:30').length
              ? optSess5.filter((b) => b.hhmm >= '09:30')
              : optSess15.filter((b) => b.hhmm >= '09:30');
            const hit = postOpt.find((b) => b.high > optFirst15mHigh!);
            if (hit) {
              optFirst15mHighBroken = true;
              optFirst15mHighBrokenAt = hit.hhmm;
            }
            priceSource = 'NSE Live';
          }
          if (growwPe.ltp > 0) curOptPrem = growwPe.ltp;
        }

        if (optFirst15mHigh === null && first15mBar) {
          // BSM fallback for ATM PE 1st 15m candle
          const oH = bsmOptionPrice(first15mBar.low, peStrike, 'PE', sigma, safeDte / 365).price;
          const oL = bsmOptionPrice(first15mBar.high, peStrike, 'PE', sigma, safeDte / 365).price;
          optFirst15mHigh = round2(Math.max(oH, oL));
          optFirst15mLow = round2(Math.min(oH, oL));
          const hitSpot = postSource.find((b) => bsmOptionPrice(b.low, peStrike, 'PE', sigma, safeDte / 365).price > optFirst15mHigh!);
          if (hitSpot) {
            optFirst15mHighBroken = true;
            optFirst15mHighBrokenAt = hitSpot.hhmm;
          }
        }

        const bothBroken = first15mLowBroken && optFirst15mHighBroken;
        const entryTrigger: BearishFuturesResultRow['entryTrigger'] = bothBroken
          ? 'BOTH_15M'
          : first15mLowBroken
          ? 'SPOT_15M_LOW'
          : optFirst15mHighBroken
          ? 'OPT_15M_HIGH'
          : null;
        const entryTriggeredAt = bothBroken
          ? first15mLowBrokenAt && optFirst15mHighBrokenAt
            ? first15mLowBrokenAt > optFirst15mHighBrokenAt
              ? first15mLowBrokenAt
              : optFirst15mHighBrokenAt
            : first15mLowBrokenAt ?? optFirst15mHighBrokenAt
          : first15mLowBrokenAt ?? optFirst15mHighBrokenAt;

        const plan = buildBearishBreakoutOptionPlan({
          strike: peStrike,
          lotSize,
          dteDays: expInfo.dteDays,
          sigma,
          first15mLow,
          first15mHigh,
          first15mLowBroken,
          first15mLowBrokenAt,
          postCrossSpotBars,
          spotClose: liveSpot,
          optFirst15mHigh,
          optBars: optBars1h,
        });

        const prevLow = round2(dPrev.low);
        const breakBar = vwap1h.find((b) => b.low < prevLow);
        const changePct = dPrev.close > 0 ? round2(((liveSpot - dPrev.close) / dPrev.close) * 100) : 0;
        const dailyLow = round2(Math.min(dCur.low, ...(vwap1h.length ? vwap1h.map((b) => b.low) : [dCur.low])));
        const move150Ok = changePct <= -1.5;

        return {
          symbol,
          displaySymbol: hourlyDisplayName(symbol),
          sector,
          sessionDate: sessDate,
          lastPrice: round2(liveSpot),
          prevClose: round2(dPrev.close),
          changePct,
          spotMove150Passed: move150Ok,
          dailyLow,
          prevDailyLow: prevLow,
          spotLowBroken: true,
          spotLowBrokenAt: breakBar?.hhmm ?? vwap1h[vwap1h.length - 1]?.hhmm ?? 'Intraday',
          first15mLow,
          first15mHigh,
          first15mLowBroken,
          first15mLowBrokenAt,
          optFirst15mHigh,
          optFirst15mLow,
          optFirst15mHighBroken,
          optFirst15mHighBrokenAt,
          entryReady: bothBroken,
          entryTrigger,
          entryTriggeredAt,
          spotCloseBelowPrevLow: round2(liveSpot) < prevLow,
          spotVwap: round2(spotVwap),
          vwapAngleDeg: round2(vwapAngleDeg),
          volume: dCur.volume,
          dailyEma4: round2(dEma4),
          dailyEma7: round2(dEma7),
          weeklyEma4: round2(wEma4),
          weeklyEma7: round2(wEma7),
          lastBarTime: vwap1h[vwap1h.length - 1]?.time ?? dCur.date,
          spotPlan: plan.spotPlan,
          spotStopLoss: {
            level: first15mHigh,
            brokenOnLastClose: round2(liveSpot) > first15mHigh,
            ruleText: `Exit immediately if Spot breaks above 1st 15m (09:15–09:30) High ₹${first15mHigh.toFixed(2)}`,
          },
          atmPe: {
            contract: `${peStrike} PE`,
            fyersSymbol: fyersPe?.symbol ?? null,
            strike: peStrike,
            lotSize,
            expiryDate: fyersPe?.expiryDate ?? expInfo.expiryDate,
            expiryLabel: expInfo.expiryLabel,
            dteDays: expInfo.dteDays,
            rolledToNextExpiry: expInfo.rolledToNextExpiry,
            priceSource,
            impliedVolPct: round2(sigma * 100),
            entryPremium: plan.entryPremium,
            entryRule: plan.entryRule,
            currentPremium: round2(curOptPrem),
            firstCandleLowSl: plan.firstCandleLowSl,
            capitalPerLot: plan.capitalPerLot,
            stopLossValuePerLot: plan.stopLossValuePerLot,
            target1Label: plan.target1Label,
            target1Price: plan.target1Price,
            target1ProfitPerLot: plan.target1ProfitPerLot,
            target3Label: plan.target3Label,
            target3Price: plan.target3Price,
            target3ProfitPerLot: plan.target3ProfitPerLot,
            activeTsl: plan.activeTsl,
            targets: plan.targets,
          },
          sectorConfirmation: computeSectorConfirmation(symbol, sector, 'bearish', sectorSummary),
        };
      });

      const results = evaluated.filter((r): r is BearishFuturesResultRow => r !== null);
      results.sort((a, b) => {
        const readyDiff = Number(b.entryReady) - Number(a.entryReady);
        if (readyDiff !== 0) return readyDiff;
        const confDiff = Number(b.sectorConfirmation.confirmed) - Number(a.sectorConfirmation.confirmed);
        if (confDiff !== 0) return confDiff;
        return a.changePct - b.changePct;
      });

      const ist = getIstNowParts();
      const lastTradingDate = results[0]?.sessionDate ?? ist.dateStr;
      res.json({
        ok: true,
        scannedAt: new Date().toISOString(),
        universeId,
        universeLabel,
        universeCount: targets.length,
        minClose,
        minVolume,
        marketStatus: ist.isMarketOpen && lastTradingDate === ist.dateStr ? 'LIVE' : 'CLOSED',
        lastTradingDate,
        lastTradingBarTime: results[0]?.lastBarTime ?? `${lastTradingDate} 15:15`,
        matchedCount: results.length,
        alertCount: results.filter((r) => r.entryReady).length,
        durationMs: Date.now() - startMs,
        sectorSummary,
        results,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Bearish Futures scan failed.' });
    }
  });

  // 2) POST /api/bearish-futures/backtest (60D 15-minute bars)
  app.post('/api/bearish-futures/backtest', async (req: Request, res: Response) => {
    const startMs = Date.now();
    try {
      const body = (req.body ?? {}) as {
        universe?: string;
        customSymbols?: string[];
        minClose?: number;
        minVolume?: number;
        requireMove150?: boolean;
        forceRefresh?: boolean;
      };
      const universeRaw = String(body.universe ?? 'nifty50_fno');
      const universeId: BearishFuturesUniverseId =
        universeRaw === 'all_futures' || universeRaw === 'bank_fin_fno' || universeRaw === 'custom'
          ? universeRaw
          : 'nifty50_fno';
      const minClose = Math.max(1, Number(body.minClose ?? 100) || 100);
      const minVolume = Math.max(0, Math.round(Number(body.minVolume ?? 500_000) || 500_000));
      const requireMove150 = Boolean(body.requireMove150);
      const useCache = !body.forceRefresh;

      const { label: universeLabel, items: rawTargets } = buildBearishFuturesUniverse(universeId, body.customSymbols);
      const targets = rawTargets.slice(0, universeId === 'all_futures' ? 55 : rawTargets.length);

      const perSym = await mapPool(targets, 8, async ([symbol]): Promise<BearishFuturesBacktestTrade[]> => {
        const [daily, weeklyRaw, bars15m] = await Promise.all([
          fetchYahooBars(symbol, '1d', '1y', useCache, 15 * 60 * 1000),
          fetchYahooBars(symbol, '1wk', '2y', useCache, 15 * 60 * 1000),
          fetchYahooBars(symbol, '15m', '60d', useCache, 15 * 60 * 1000),
        ]);
        if (!daily || daily.length < 20 || !weeklyRaw || weeklyRaw.length < 10 || !bars15m || bars15m.length < 60) {
          return [];
        }

        const wMap = new Map<string, HourlyBar>();
        for (const wb of weeklyRaw) if (wb.close > 0 && wb.high > 0) wMap.set(wb.date, wb);
        const weekly = Array.from(wMap.values()).sort((a, b) => a.date.localeCompare(b.date));
        const dailyByDate = new Map(daily.map((b) => [b.date, b]));

        const byDate = new Map<string, HourlyBar[]>();
        const datesOrdered: string[] = [];
        for (const b15 of bars15m) {
          if (b15.hhmm < '09:15' || b15.hhmm > '15:15') continue;
          if (!byDate.has(b15.date)) {
            datesOrdered.push(b15.date);
            byDate.set(b15.date, []);
          }
          byDate.get(b15.date)!.push(b15);
        }

        const trades: BearishFuturesBacktestTrade[] = [];
        let dPtr = 0;
        let wPtr = 0;

        for (const day of datesOrdered) {
          const dayBars = byDate.get(day)!.sort((a, b) => a.hhmm.localeCompare(b.hhmm));
          if (dayBars.length < 4 || dayBars[0].hhmm !== '09:15') continue;
          while (dPtr < daily.length && daily[dPtr].date < day) dPtr++;
          if (dPtr < 12) continue;
          const prevWindow = daily.slice(Math.max(0, dPtr - 40), dPtr);
          const dPrev = prevWindow[prevWindow.length - 1];
          const dayVol = dailyByDate.get(day)?.volume ?? dayBars.reduce((acc, x) => acc + (x.volume || 0), 0);
          if (dayVol < minVolume) continue;

          while (wPtr < weekly.length && weekly[wPtr].date <= day) wPtr++;
          if (wPtr < 8) continue;
          const wWindow = weekly.slice(Math.max(0, wPtr - 40), wPtr);

          const first15mLow = round2(dayBars[0].low);
          const first15mHigh = round2(dayBars[0].high);
          if (first15mHigh <= first15mLow) continue;

          const dPrevCloses = prevWindow.map((b) => b.close);
          const wBaseCloses = wWindow.map((b) => b.close);
          let runningLow = first15mLow;

          for (let i = 1; i < dayBars.length; i++) {
            const bar = dayBars[i];
            runningLow = Math.min(runningLow, bar.low);
            if (bar.hhmm < '09:30' || bar.hhmm >= '15:15') continue;
            if (bar.low >= first15mLow) continue;

            const entryPrice = round2(Math.min(bar.open, first15mLow));
            if (entryPrice < minClose || bar.close < minClose) continue;
            if (requireMove150 && dPrev.close > 0 && ((bar.close - dPrev.close) / dPrev.close) * 100 > -1.5) continue;
            if (!(runningLow < dPrev.low && bar.close < dPrev.close)) continue;

            const dCloses = [...dPrevCloses, bar.close];
            const dEma4 = computeEmaSeries(dCloses, 4)[dCloses.length - 1];
            const dEma7 = computeEmaSeries(dCloses, 7)[dCloses.length - 1];
            if (dEma4 == null || dEma7 == null || dEma4 >= dEma7) continue;

            const wCloses = [...wBaseCloses];
            wCloses[wCloses.length - 1] = bar.close;
            const wEma4 = computeEmaSeries(wCloses, 4)[wCloses.length - 1];
            const wEma7 = computeEmaSeries(wCloses, 7)[wCloses.length - 1];
            if (wEma4 == null || wEma7 == null || wEma4 >= wEma7) continue;

            const slPrice = first15mHigh;
            const risk = round2(slPrice - entryPrice);
            if (risk < 0.05) continue;

            const t1 = round2(entryPrice - 1.0 * risk);
            const t2 = round2(entryPrice - 2.0 * risk);
            const t3 = round2(entryPrice - 3.0 * risk);
            const tsl25 = round2(entryPrice - 2.5 * risk);

            let activeSl = slPrice;
            let stage = 0;
            let exitPrice = dayBars[dayBars.length - 1].close;
            let exitTime = dayBars[dayBars.length - 1].hhmm;
            let exitReason = 'EOD Close (15:15)';

            for (let k = i + 1; k < dayBars.length; k++) {
              const fb = dayBars[k];
              if (fb.high >= activeSl) {
                exitPrice = round2(Math.max(fb.open, activeSl));
                exitTime = fb.hhmm;
                exitReason =
                  stage === 0
                    ? '1st 15m High SL'
                    : stage === 1
                    ? 'Entry BE TSL (T1 Hit)'
                    : stage === 2
                    ? 'T1 (1:1) TSL (T2 Hit)'
                    : '2.5R TSL (T3 Hit)';
                break;
              }
              if (stage < 1 && fb.low <= t1) {
                stage = 1;
                activeSl = entryPrice;
              }
              if (stage < 2 && fb.low <= t2) {
                stage = 2;
                activeSl = t1;
              }
              if (stage < 3 && fb.low <= t3) {
                stage = 3;
                activeSl = tsl25;
              }
            }

            if (exitReason === 'EOD Close (15:15)' && stage > 0) {
              exitReason =
                stage === 3 ? 'EOD Close (T3 → 2.5R TSL)' : stage === 2 ? 'EOD Close (T2 → T1 TSL)' : 'EOD Close (T1 → BE TSL)';
            }

            const pnlPts = round2(entryPrice - exitPrice);
            const pnlPct = round2((pnlPts / entryPrice) * 100);
            const lotSize = getFallbackLotSize(symbol, entryPrice);
            trades.push({
              date: day,
              symbol: hourlyDisplayName(symbol),
              entryTime: bar.hhmm,
              entryPrice,
              stopLossPrice: slPrice,
              target1Price: t1,
              target2Price: t2,
              target3Price: t3,
              tsl25Price: tsl25,
              exitTime,
              exitPrice,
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

      const allTrades = perSym
        .flat()
        .sort((a, b) => b.date.localeCompare(a.date) || b.entryTime.localeCompare(a.entryTime));
      const wins = allTrades.filter((t) => t.pnlPct > 0);
      const losses = allTrades.filter((t) => t.pnlPct <= 0);
      const grossWinPct = wins.reduce((a, t) => a + t.pnlPct, 0);
      const grossLossPct = Math.abs(losses.reduce((a, t) => a + t.pnlPct, 0));
      let eq = 0;
      let peak = 0;
      let maxDd = 0;
      for (const t of [...allTrades].reverse()) {
        eq += t.pnlPct;
        peak = Math.max(peak, eq);
        maxDd = Math.max(maxDd, peak - eq);
      }

      res.json({
        ok: true,
        universeLabel,
        windowNote: 'Last 60D 15-Min · 1st 15m Low Break · 15m High SL · 1:3 R:R & 2.5R TSL',
        totalTrades: allTrades.length,
        wins: wins.length,
        losses: losses.length,
        winRatePct: allTrades.length ? round2((wins.length / allTrades.length) * 100) : 0,
        totalReturnPct: round2(allTrades.reduce((a, t) => a + t.pnlPct, 0)),
        profitFactor: grossLossPct > 0 ? round2(grossWinPct / grossLossPct) : round2(grossWinPct),
        maxDrawdownPct: round2(maxDd),
        netPnlValue: round2(allTrades.reduce((a, t) => a + t.pnlValue, 0)),
        totalProfitValue: round2(allTrades.filter((t) => t.pnlValue > 0).reduce((a, t) => a + t.pnlValue, 0)),
        totalLossValue: round2(Math.abs(allTrades.filter((t) => t.pnlValue < 0).reduce((a, t) => a + t.pnlValue, 0))),
        durationMs: Date.now() - startMs,
        trades: allTrades.slice(0, 120),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Bearish Futures backtest failed.' });
    }
  });
}
