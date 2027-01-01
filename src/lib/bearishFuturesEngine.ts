// Pure TypeScript port of the Bearish Futures 15-Min Breakout Screener from scanner.py:
// 1) Daily Low < Prev Day Low
// 2) Daily Close < Prev Day Close
// 3) Daily EMA(4) < Daily EMA(7)
// 4) Weekly EMA(4) < Weekly EMA(7)
// 5) Min Close & Min Volume liquidity filters
// 6) 1st 15m (09:15-09:30) Low Break (Spot) & 1st 15m High Break (ATM PE Option) with 1:3 R:R + 2.5R TSL.

import {
  HOURLY_FUTURES_UNIVERSE,
  SYMBOL_TO_RAW_SECTOR,
  bsmOptionPrice,
  normalizeHourlySymbol,
  round2,
  type HourlyBar,
  type HourlyOptionActiveTsl,
  type HourlyOptionTarget,
  type HourlySectorConfirmation,
  type HourlySectorSummary,
} from './hourlyScannerEngine.js';

export type BearishFuturesUniverseId = 'all_futures' | 'nifty50_fno' | 'bank_fin_fno' | 'custom';

export interface BearishFuturesSpotTarget {
  step: number;
  label: string;
  price: number;
  tslLabel: string;
  tslPrice: number;
  hit: boolean;
}

export interface BearishFuturesSpotPlan {
  entrySpot: number;
  slSpot: number;
  riskPerUnit: number;
  t1Spot: number;
  t2Spot: number;
  t3Spot: number;
  tsl25Spot: number;
  stoppedOut: boolean;
  targets: BearishFuturesSpotTarget[];
  activeTsl: HourlyOptionActiveTsl;
}

export interface BearishFuturesAtmPe {
  contract: string;
  fyersSymbol: string | null;
  strike: number;
  lotSize: number;
  expiryDate: string;
  expiryLabel: string;
  dteDays: number;
  rolledToNextExpiry: boolean;
  priceSource: string;
  impliedVolPct: number;
  entryPremium: number;
  entryRule: string;
  currentPremium: number;
  firstCandleLowSl: number;
  capitalPerLot: number;
  stopLossValuePerLot: number;
  target1Label: string;
  target1Price: number;
  target1ProfitPerLot: number;
  target3Label: string;
  target3Price: number;
  target3ProfitPerLot: number;
  activeTsl: HourlyOptionActiveTsl;
  targets: HourlyOptionTarget[];
}

export interface BearishFuturesResultRow {
  symbol: string;
  displaySymbol: string;
  sector: string;
  sessionDate: string;
  lastPrice: number;
  prevClose: number;
  changePct: number;
  spotMove150Passed: boolean;
  dailyLow: number;
  prevDailyLow: number;
  spotLowBroken: boolean;
  spotLowBrokenAt: string;
  first15mLow: number | null;
  first15mHigh: number | null;
  first15mLowBroken: boolean;
  first15mLowBrokenAt: string | null;
  optFirst15mHigh: number | null;
  optFirst15mLow: number | null;
  optFirst15mHighBroken: boolean;
  optFirst15mHighBrokenAt: string | null;
  entryReady: boolean;
  entryTrigger: 'BOTH_15M' | 'SPOT_15M_LOW' | 'OPT_15M_HIGH' | null;
  entryTriggeredAt: string | null;
  spotCloseBelowPrevLow: boolean;
  spotVwap: number;
  vwapAngleDeg: number;
  volume: number;
  dailyEma4: number;
  dailyEma7: number;
  weeklyEma4: number;
  weeklyEma7: number;
  lastBarTime: string;
  spotPlan: BearishFuturesSpotPlan;
  spotStopLoss: {
    level: number;
    brokenOnLastClose: boolean;
    ruleText: string;
  };
  atmPe: BearishFuturesAtmPe;
  sectorConfirmation: HourlySectorConfirmation;
}

export interface BearishFuturesScanResponse {
  ok: boolean;
  scannedAt: string;
  universeId: BearishFuturesUniverseId;
  universeLabel: string;
  universeCount: number;
  minClose: number;
  minVolume: number;
  marketStatus: 'LIVE' | 'CLOSED';
  lastTradingDate: string;
  lastTradingBarTime: string;
  matchedCount: number;
  alertCount: number;
  durationMs: number;
  sectorSummary: HourlySectorSummary;
  results: BearishFuturesResultRow[];
  error?: string;
}

export interface BearishFuturesBacktestTrade {
  date: string;
  symbol: string;
  entryTime: string;
  entryPrice: number;
  stopLossPrice: number;
  target1Price: number;
  target2Price: number;
  target3Price: number;
  tsl25Price: number;
  exitTime: string;
  exitPrice: number;
  lotSize: number;
  pnlPoints: number;
  pnlPct: number;
  pnlValue: number;
  exitReason: string;
}

export interface BearishFuturesBacktestResponse {
  ok: boolean;
  universeLabel: string;
  windowNote: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalReturnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  netPnlValue: number;
  totalProfitValue: number;
  totalLossValue: number;
  durationMs: number;
  trades: BearishFuturesBacktestTrade[];
  error?: string;
}

export function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const n = values.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function buildBearishFuturesUniverse(
  universeId: BearishFuturesUniverseId,
  customSymbols?: string[]
): { label: string; items: Array<[string, string]> } {
  if (universeId === 'custom' && customSymbols?.length) {
    const seen = new Set<string>();
    const out: Array<[string, string]> = [];
    for (const raw of customSymbols) {
      if (!raw.trim()) continue;
      const sym = normalizeHourlySymbol(raw);
      if (sym.startsWith('^') || seen.has(sym)) continue;
      seen.add(sym);
      out.push([sym, SYMBOL_TO_RAW_SECTOR[sym] ?? 'Futures']);
    }
    return { label: 'Custom Futures Watchlist', items: out };
  }

  if (universeId === 'bank_fin_fno') {
    const bankSectors = new Set([
      'Banking',
      'NBFC',
      'Financials',
      'Insurance',
      'Housing Finance',
      'Power Finance',
      'Cards',
      'Exchange',
      'Depository',
      'Broking',
      'Financial Tech',
    ]);
    const items = HOURLY_FUTURES_UNIVERSE.filter(
      ([sym, sec]) => !sym.startsWith('^') && bankSectors.has(sec)
    );
    return { label: `Banking & Financials F&O (${items.length})`, items: [...items] };
  }

  if (universeId === 'nifty50_fno') {
    const items = HOURLY_FUTURES_UNIVERSE.slice(2, 51).filter(([sym]) => !sym.startsWith('^'));
    return { label: `Nifty 50 Stocks (${items.length})`, items: [...items] };
  }

  const allEquities = HOURLY_FUTURES_UNIVERSE.filter(([sym]) => !sym.startsWith('^'));
  return { label: `All NSE Futures Stocks (${allEquities.length})`, items: [...allEquities] };
}

export function aggregate5mTo15mBars(bars5m: HourlyBar[]): HourlyBar[] {
  const buckets = new Map<string, HourlyBar[]>();
  const sorted = [...bars5m].sort((a, b) => a.hhmm.localeCompare(b.hhmm) || a.ts - b.ts);
  for (const b of sorted) {
    if (b.hhmm < '09:15' || b.hhmm > '15:29') continue;
    const [hh, mm] = b.hhmm.split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;
    const totalMin = hh * 60 + mm;
    const slotMin = Math.min(15 * 60 + 15, 9 * 60 + 15 + Math.floor((totalMin - (9 * 60 + 15)) / 15) * 15);
    const slotHhmm = `${String(Math.floor(slotMin / 60)).padStart(2, '0')}:${String(slotMin % 60).padStart(2, '0')}`;
    const list = buckets.get(slotHhmm) ?? [];
    list.push(b);
    buckets.set(slotHhmm, list);
  }
  return Array.from(buckets.keys())
    .sort()
    .map((slotHhmm) => {
      const grp = buckets.get(slotHhmm)!;
      return {
        ts: grp[0].ts,
        date: grp[0].date,
        hhmm: slotHhmm,
        time: `${grp[0].date} ${slotHhmm}`,
        open: round2(grp[0].open),
        high: round2(Math.max(...grp.map((x) => x.high))),
        low: round2(Math.min(...grp.map((x) => x.low))),
        close: round2(grp[grp.length - 1].close),
        volume: grp.reduce((acc, x) => acc + (x.volume || 0), 0),
      };
    });
}

export function buildBearishBreakoutOptionPlan(params: {
  strike: number;
  lotSize: number;
  dteDays: number;
  sigma: number;
  first15mLow: number | null;
  first15mHigh: number | null;
  first15mLowBroken: boolean;
  first15mLowBrokenAt: string | null;
  postCrossSpotBars: HourlyBar[];
  spotClose: number;
  optFirst15mHigh: number | null;
  optBars: HourlyBar[];
}): {
  entryPremium: number;
  entryRule: string;
  firstCandleLowSl: number;
  riskPerUnit: number;
  capitalPerLot: number;
  stopLossValuePerLot: number;
  targets: HourlyOptionTarget[];
  target1Label: string;
  target1Price: number;
  target1ProfitPerLot: number;
  target3Label: string;
  target3Price: number;
  target3ProfitPerLot: number;
  activeTsl: HourlyOptionActiveTsl;
  spotPlan: BearishFuturesSpotPlan;
} {
  const {
    strike,
    lotSize,
    dteDays,
    sigma,
    first15mLow,
    first15mHigh,
    first15mLowBroken,
    first15mLowBrokenAt,
    postCrossSpotBars,
    spotClose,
    optFirst15mHigh,
    optBars,
  } = params;

  const spotEntry = round2(first15mLow ?? spotClose);
  const spotSl = round2(first15mHigh ?? spotEntry * 1.005);
  const spotRisk = Math.max(0.05, round2(spotSl - spotEntry));

  const spotT1 = round2(spotEntry - 1.0 * spotRisk);
  const spotT2 = round2(spotEntry - 2.0 * spotRisk);
  const spotT3 = round2(spotEntry - 3.0 * spotRisk);
  const spotTsl25 = round2(spotEntry - 2.5 * spotRisk);

  let spotStage = 0;
  let spotActiveSl = spotSl;
  let spotStoppedOut = false;
  let spotT1Hit = false;
  let spotT2Hit = false;
  let spotT3Hit = false;

  if (first15mLowBroken) {
    for (const sb of postCrossSpotBars) {
      if (sb.high >= spotActiveSl) {
        spotStoppedOut = true;
        break;
      }
      if (!spotT1Hit && sb.low <= spotT1) {
        spotT1Hit = true;
        spotStage = 1;
        spotActiveSl = spotEntry;
      }
      if (!spotT2Hit && sb.low <= spotT2) {
        spotT2Hit = true;
        spotStage = 2;
        spotActiveSl = spotT1;
      }
      if (!spotT3Hit && sb.low <= spotT3) {
        spotT3Hit = true;
        spotStage = 3;
        spotActiveSl = spotTsl25;
      }
    }
  }

  const spotTargets: BearishFuturesSpotTarget[] = [
    { step: 1, label: 'T1 (1:1)', price: spotT1, tslLabel: 'Entry (0R)', tslPrice: spotEntry, hit: spotT1Hit },
    { step: 2, label: 'T2 (1:2)', price: spotT2, tslLabel: 'T1 (1:1)', tslPrice: spotT1, hit: spotT2Hit },
    { step: 3, label: 'T3 (1:3)', price: spotT3, tslLabel: '2.5R TSL', tslPrice: spotTsl25, hit: spotT3Hit },
  ];

  const spotActiveTsl: HourlyOptionActiveTsl =
    spotStage === 3
      ? { price: spotTsl25, label: '2.5R TSL (After T3)', stage: 3, reason: `T3 (1:3 ₹${spotT3.toFixed(2)}) hit — Spot SL moved to 2.5R (₹${spotTsl25.toFixed(2)})` }
      : spotStage === 2
      ? { price: spotT1, label: 'Target 1 (After T2)', stage: 2, reason: `T2 (1:2 ₹${spotT2.toFixed(2)}) hit — Spot SL moved to T1 (₹${spotT1.toFixed(2)})` }
      : spotStage === 1
      ? { price: spotEntry, label: 'Entry (Breakeven)', stage: 1, reason: `T1 (1:1 ₹${spotT1.toFixed(2)}) hit — Spot SL moved to Entry (₹${spotEntry.toFixed(2)})` }
      : { price: spotSl, label: '1st 15m High (Initial SL)', stage: 0, reason: `Initial SL at 1st 15m High (₹${spotSl.toFixed(2)}); moves to Entry on T1 (₹${spotT1.toFixed(2)})` };

  const safeDte = Math.max(0.35, dteDays);
  let bsmEntry = bsmOptionPrice(spotEntry, strike, 'PE', sigma, safeDte / 365).price;
  if (first15mLowBrokenAt && optBars.length > 0) {
    const breakHour = `${first15mLowBrokenAt.slice(0, 2)}:15`;
    const bOpt = optBars.find((b) => b.hhmm === breakHour) ?? optBars[optBars.length - 1];
    if (bOpt && bOpt.high >= bOpt.low && bOpt.low > 0) {
      bsmEntry = Math.min(bOpt.high, Math.max(bOpt.low, bsmEntry));
    }
  }
  if (optFirst15mHigh != null && optFirst15mHigh > 0) {
    bsmEntry = Math.max(bsmEntry, optFirst15mHigh);
  }
  const entryPrem = Math.max(0.5, round2(bsmEntry));
  const entryRule =
    optFirst15mHigh != null && optFirst15mHigh > 0
      ? `Spot 15m Low (< ₹${spotEntry.toFixed(2)}) & Opt 15m High (> ₹${optFirst15mHigh.toFixed(2)})`
      : `Spot 1st 15m Low (< ₹${spotEntry.toFixed(2)})`;

  const bsmSl = bsmOptionPrice(spotSl, strike, 'PE', sigma, safeDte / 365).price;
  const optSl = round2(Math.max(0.05, Math.min(entryPrem * 0.95, bsmSl)));
  const optRisk = Math.max(0.5, round2(entryPrem - optSl));

  const optT1 = round2(entryPrem + 1.0 * optRisk);
  const optT2 = round2(entryPrem + 2.0 * optRisk);
  const optT3 = round2(entryPrem + 3.0 * optRisk);
  const optTsl25 = round2(entryPrem + 2.5 * optRisk);

  const targets: HourlyOptionTarget[] = [
    {
      step: 1,
      label: 'T1 (1:1)',
      price: optT1,
      distancePct: round2(((optT1 - entryPrem) / Math.max(0.1, entryPrem)) * 100),
      profitPerLot: round2(Math.max(0, optT1 - entryPrem) * lotSize),
      tslLabel: 'Entry (0R)',
      tslPrice: entryPrem,
      hit: spotT1Hit,
    },
    {
      step: 2,
      label: 'T2 (1:2)',
      price: optT2,
      distancePct: round2(((optT2 - entryPrem) / Math.max(0.1, entryPrem)) * 100),
      profitPerLot: round2(Math.max(0, optT2 - entryPrem) * lotSize),
      tslLabel: 'T1 (1:1)',
      tslPrice: optT1,
      hit: spotT2Hit,
    },
    {
      step: 3,
      label: 'T3 (1:3)',
      price: optT3,
      distancePct: round2(((optT3 - entryPrem) / Math.max(0.1, entryPrem)) * 100),
      profitPerLot: round2(Math.max(0, optT3 - entryPrem) * lotSize),
      tslLabel: '2.5R TSL',
      tslPrice: optTsl25,
      hit: spotT3Hit,
    },
  ];

  const activeTsl: HourlyOptionActiveTsl =
    spotStage === 3
      ? { price: optTsl25, label: '2.5R TSL (After T3)', stage: 3, reason: `T3 (1:3 ₹${optT3.toFixed(2)}) reached — Trail SL to 2.5R (₹${optTsl25.toFixed(2)})` }
      : spotStage === 2
      ? { price: optT1, label: 'T1 1:1 TSL (After T2)', stage: 2, reason: `T2 (1:2 ₹${optT2.toFixed(2)}) met — Trail SL to T1 (₹${optT1.toFixed(2)})` }
      : spotStage === 1
      ? { price: entryPrem, label: 'Entry (Breakeven)', stage: 1, reason: `T1 (1:1 ₹${optT1.toFixed(2)}) hit — Trail SL to Entry (₹${entryPrem.toFixed(2)})` }
      : { price: optSl, label: '1st 15m High SL', stage: 0, reason: `Initial SL mapped to 1st 15m High (Spot ₹${spotSl.toFixed(2)} / Opt ₹${optSl.toFixed(2)}); moves to Entry on T1` };

  const capitalPerLot = round2(entryPrem * lotSize);
  const riskPerUnit = round2(Math.max(0, entryPrem - optSl));
  return {
    entryPremium: entryPrem,
    entryRule,
    firstCandleLowSl: optSl,
    riskPerUnit,
    capitalPerLot,
    stopLossValuePerLot: round2(riskPerUnit * lotSize),
    targets,
    target1Label: targets[0].label,
    target1Price: targets[0].price,
    target1ProfitPerLot: targets[0].profitPerLot,
    target3Label: targets[2].label,
    target3Price: targets[2].price,
    target3ProfitPerLot: targets[2].profitPerLot,
    activeTsl,
    spotPlan: {
      entrySpot: spotEntry,
      slSpot: spotSl,
      riskPerUnit: spotRisk,
      t1Spot: spotT1,
      t2Spot: spotT2,
      t3Spot: spotT3,
      tsl25Spot: spotTsl25,
      stoppedOut: spotStoppedOut,
      targets: spotTargets,
      activeTsl: spotActiveTsl,
    },
  };
}
