import {
  cleanTickerName,
  computeAtmStrike,
  EXPIRY_ROLLOVER_TRADING_DAYS,
  formatOptionCopyText,
  resolveTargetMonthlyExpiry,
  type MonthlyExpiryInfo,
} from './atmStrike.js';

export { EXPIRY_ROLLOVER_TRADING_DAYS, type MonthlyExpiryInfo };

// Exact NSE F&O contract lot sizes synced from Fyers NSE_FO.csv (2027-01 expiry)
const KNOWN_LOT_SIZES: Record<string, number> = {
  // Nifty IT
  TCS: 250,
  INFY: 500,
  HCLTECH: 400,
  WIPRO: 3000,
  TECHM: 1200,
  LTM: 150,
  PERSISTENT: 125,
  COFORGE: 475,
  MPHASIS: 275,
  TATAELXSI: 175,
  KPITTECH: 975,
  // Nifty Pharma
  SUNPHARMA: 350,
  CIPLA: 425,
  DRREDDY: 625,
  DIVISLAB: 100,
  LUPIN: 425,
  AUROPHARMA: 550,
  BIOCON: 2500,
  TORNTPHARM: 125,
  ALKEM: 125,
  GLENMARK: 375,
  LAURUSLABS: 425,
  // Nifty Auto
  TMPV: 1750,
  MARUTI: 50,
  'M&M': 200,
  'BAJAJ-AUTO': 75,
  EICHERMOT: 100,
  HEROMOTOCO: 150,
  TVSMOTOR: 175,
  ASHOKLEY: 5000,
  BHARATFORG: 500,
  MOTHERSON: 6150,
  SONACOMS: 1225,
  TIINDIA: 200,
  // Nifty Bank
  HDFCBANK: 750,
  ICICIBANK: 700,
  SBIN: 750,
  AXISBANK: 625,
  KOTAKBANK: 2000,
  INDUSINDBK: 700,
  BANKBARODA: 2925,
  PNB: 8000,
  FEDERALBNK: 2500,
  IDFCFIRSTB: 9275,
  RBLBANK: 1275,
  CUB: 2325,
  KARURVYSYA: 1550,
  // Nifty Metal
  TATASTEEL: 2750,
  HINDALCO: 700,
  JSWSTEEL: 675,
  VEDL: 1975,
  COALINDIA: 1350,
  JINDALSTEL: 625,
  NMDC: 6750,
  SAIL: 4700,
  NATIONALUM: 1875,
  HINDZINC: 1225,
  APLAPOLLO: 350,
  // Nifty FMCG
  ITC: 1975,
  HINDUNILVR: 300,
  NESTLEIND: 500,
  BRITANNIA: 125,
  DABUR: 1375,
  GODREJCP: 600,
  MARICO: 1200,
  COLPAL: 275,
  TATACONSUM: 550,
  UNITDSPR: 400,
  VBL: 1275,
  RADICO: 150,
  // Nifty Fin Service
  BAJFINANCE: 750,
  BAJAJFINSV: 300,
  HDFCLIFE: 1100,
  SBILIFE: 375,
  ICICIGI: 350,
  CHOLAFIN: 300,
  SHRIRAMFIN: 825,
  MUTHOOTFIN: 275,
  RECLTD: 1675,
  PFC: 1525,
  CDSL: 475,
  BSE: 200,
  ANGELONE: 2500,
  MANAPPURAM: 3000,
  // Nifty Realty
  DLF: 950,
  GODREJPROP: 325,
  OBEROIRLTY: 350,
  PRESTIGE: 450,
  LODHA: 625,
  PHOENIXLTD: 350,
  // Nifty Energy
  RELIANCE: 500,
  NTPC: 1600,
  POWERGRID: 1900,
  ONGC: 2250,
  BPCL: 1975,
  IOC: 4875,
  GAIL: 3550,
  TATAPOWER: 1450,
  ADANIENT: 309,
  ADANIGREEN: 600,
  SUZLON: 12700,
  JSWENERGY: 1075,
  // Nifty PSU Bank
  CANBK: 6750,
  UNIONBANK: 4425,
  BANKINDIA: 5200,
  INDIANB: 1000,
  MAHABANK: 6500,
};

export const INTRADAY_MARGIN_FACTOR = 0.2; // Standard 5x MIS intraday equity margin (20%)
export const INDIA_RISK_FREE_RATE = 0.068; // ~6.8% RBI benchmark
export const DEFAULT_OPTION_IV = 0.3; // 30% annual implied volatility baseline

export function getEstimatedLotSize(ticker: string, spotPrice: number): number {
  const clean = cleanTickerName(ticker);
  if (KNOWN_LOT_SIZES[clean]) return KNOWN_LOT_SIZES[clean];
  if (spotPrice <= 0) return 500;
  // Approximate SEBI ~6.5L contract notional fallback
  const raw = 650_000 / spotPrice;
  if (raw >= 2000) return Math.round(raw / 250) * 250;
  if (raw >= 500) return Math.round(raw / 50) * 50;
  return Math.max(25, Math.round(raw / 25) * 25);
}

// Standard normal CDF (Abramowitz & Stegun approximation)
function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * absX);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * erf);
}

export function getNextMonthlyExpiry(now = new Date()): MonthlyExpiryInfo {
  return resolveTargetMonthlyExpiry(now);
}

export interface OptionEstimate {
  premium: number;
  delta: number;
  dteDays: number;
  expiryDate: string;
  ivPct: number;
  source: 'fyers_live' | 'bs_estimate';
}

export function estimateBlackScholesOption(
  spot: number,
  strike: number,
  optionType: 'CE' | 'PE',
  ivAnnual = DEFAULT_OPTION_IV,
  rate = INDIA_RISK_FREE_RATE,
  dteOverride?: number
): OptionEstimate {
  const expiry = getNextMonthlyExpiry();
  const dteDays = Math.max(1, dteOverride ?? expiry.dteDays);
  const T = dteDays / 365;
  const safeSpot = Math.max(0.05, spot);
  const safeStrike = Math.max(0.05, strike);
  const sigma = Math.max(0.05, Math.min(2.0, ivAnnual));

  const sqrtT = Math.sqrt(T);
  const d1 =
    (Math.log(safeSpot / safeStrike) + (rate + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const discK = safeStrike * Math.exp(-rate * T);

  let premium: number;
  let delta: number;
  if (optionType === 'CE') {
    premium = safeSpot * normCdf(d1) - discK * normCdf(d2);
    delta = normCdf(d1);
  } else {
    premium = discK * normCdf(-d2) - safeSpot * normCdf(-d1);
    delta = normCdf(d1) - 1;
  }

  return {
    premium: Math.max(0.05, Number(premium.toFixed(2))),
    delta: Number(delta.toFixed(2)),
    dteDays,
    expiryDate: expiry.dateStr,
    ivPct: Math.round(sigma * 100),
    source: 'bs_estimate',
  };
}

export interface EquityCapitalMetrics {
  entryPrice: number;
  qty: number;
  fullCapital: number;
  marginCapital: number;
  slPoints: number;
  target1Points: number;
  targetPoints: number;
  lossAmt: number;
  target1ProfitAmt: number;
  target1PctOnMargin: number;
  profitAmt: number;
  stockSlMovePct: number;
  stockTarget1MovePct: number;
  stockTargetMovePct: number;
  lossPctOnMargin: number;
  profitPctOnMargin: number;
  lossPctOnFull: number;
  profitPctOnFull: number;
  halfBookProfitAmt: number;
  halfBookPctOnMargin: number;
}

export function getEquityCapitalMetrics(
  entryPrice: number,
  stopLoss: number,
  targetPrice: number,
  qty: number
): EquityCapitalMetrics {
  const safeEntry = Math.max(0.05, entryPrice);
  const safeQty = Math.max(1, Math.round(qty));
  const fullCapital = safeEntry * safeQty;
  const marginCapital = fullCapital * INTRADAY_MARGIN_FACTOR;
  const slPoints = Math.abs(safeEntry - stopLoss);
  const targetPoints = Math.abs(targetPrice - safeEntry);
  const target1Points = slPoints > 0 ? slPoints : targetPoints * 0.5;
  const lossAmt = slPoints * safeQty;
  const target1ProfitAmt = target1Points * safeQty;
  const profitAmt = targetPoints * safeQty;
  const halfBookProfitAmt = profitAmt * 0.5;

  return {
    entryPrice: safeEntry,
    qty: safeQty,
    fullCapital,
    marginCapital,
    slPoints,
    target1Points,
    targetPoints,
    lossAmt,
    target1ProfitAmt,
    target1PctOnMargin: marginCapital > 0 ? (target1ProfitAmt / marginCapital) * 100 : 0,
    profitAmt,
    stockSlMovePct: (slPoints / safeEntry) * 100,
    stockTarget1MovePct: (target1Points / safeEntry) * 100,
    stockTargetMovePct: (targetPoints / safeEntry) * 100,
    lossPctOnMargin: marginCapital > 0 ? (lossAmt / marginCapital) * 100 : 0,
    profitPctOnMargin: marginCapital > 0 ? (profitAmt / marginCapital) * 100 : 0,
    lossPctOnFull: fullCapital > 0 ? (lossAmt / fullCapital) * 100 : 0,
    profitPctOnFull: fullCapital > 0 ? (profitAmt / fullCapital) * 100 : 0,
    halfBookProfitAmt,
    halfBookPctOnMargin: marginCapital > 0 ? (halfBookProfitAmt / marginCapital) * 100 : 0,
  };
}

export interface OptionCapitalMetrics {
  lotSize: number;
  lots: number;
  totalOptionQty: number;
  premium: number;
  delta: number;
  capitalRequired: number;
  estOptSlPts: number;
  estOptT1Pts: number;
  estOptTgtPts: number;
  estOptSlPrice: number;
  estOptT1Price: number;
  estOptTgtPrice: number;
  estLossAmt: number;
  estT1ProfitAmt: number;
  estT1ProfitPct: number;
  estProfitAmt: number;
  estHalfBookAmt: number;
  estHalfBookPct: number;
  estLossPct: number;
  estProfitPct: number;
}

export function getOptionCapitalMetrics(params: {
  premium: number;
  delta: number;
  lotSize: number;
  lots?: number;
  stockSlPoints: number;
  stockTargetPoints: number;
}): OptionCapitalMetrics {
  const safePremium = Math.max(0.05, params.premium);
  const absDelta = Math.max(0.15, Math.min(0.95, Math.abs(params.delta)));
  const lotSize = Math.max(1, Math.round(params.lotSize));
  const lots = Math.max(1, Math.round(params.lots ?? 1));
  const totalOptionQty = lotSize * lots;
  const capitalRequired = safePremium * totalOptionQty;

  const t1StockPts =
    params.stockSlPoints > 0 ? params.stockSlPoints : params.stockTargetPoints * 0.5;
  const estOptSlPts = Math.min(safePremium - 0.05, Math.max(0.05, params.stockSlPoints * absDelta));
  const estOptT1Pts = Math.max(0.05, t1StockPts * absDelta);
  const estOptTgtPts = Math.max(0.05, params.stockTargetPoints * absDelta);
  const estOptSlPrice = Math.max(0.05, safePremium - estOptSlPts);
  const estOptT1Price = safePremium + estOptT1Pts;
  const estOptTgtPrice = safePremium + estOptTgtPts;

  const estLossAmt = estOptSlPts * totalOptionQty;
  const estT1ProfitAmt = estOptT1Pts * totalOptionQty;
  const estProfitAmt = estOptTgtPts * totalOptionQty;
  const estHalfBookAmt = estProfitAmt * 0.5;

  return {
    lotSize,
    lots,
    totalOptionQty,
    premium: safePremium,
    delta: params.delta,
    capitalRequired,
    estOptSlPts,
    estOptT1Pts,
    estOptTgtPts,
    estOptSlPrice,
    estOptT1Price,
    estOptTgtPrice,
    estLossAmt,
    estT1ProfitAmt,
    estT1ProfitPct: capitalRequired > 0 ? (estT1ProfitAmt / capitalRequired) * 100 : 0,
    estProfitAmt,
    estHalfBookAmt,
    estHalfBookPct: capitalRequired > 0 ? (estHalfBookAmt / capitalRequired) * 100 : 0,
    estLossPct: capitalRequired > 0 ? (estLossAmt / capitalRequired) * 100 : 0,
    estProfitPct: capitalRequired > 0 ? (estProfitAmt / capitalRequired) * 100 : 0,
  };
}

export interface OptionSignalBreakdown {
  strike: number;
  optionType: 'CE' | 'PE';
  contractLabel: string;
  lotSize: number;
  lots: number;
  totalQty: number;
  expiryDate: string;
  delta: number;
  entryPremium: number;
  slPremium: number;
  target1Premium: number;
  target2Premium: number;
  capitalRequired: number;
  slValue: number;
  slPct: number;
  target1Value: number;
  target2Value: number;
  target2Pct: number;
  halfBookValue: number;
  bookedValue: number;
  bookedPct: number;
  hasSl: boolean;
}

export function estimateOptionSignalBreakdown(params: {
  ticker: string;
  spotEntry: number;
  spotSl?: number | null;
  spotTarget?: number | null;
  bias: 'LONG' | 'SHORT';
  lots?: number;
  bookedHalf?: boolean;
  isSlHit?: boolean;
  isExited?: boolean;
  realizedSpotPnl?: number;
  equityLossAmt?: number;
  ivAnnual?: number;
}): OptionSignalBreakdown | null {
  if (!Number.isFinite(params.spotEntry) || params.spotEntry <= 0) return null;
  const strike = computeAtmStrike(params.ticker, params.spotEntry);
  if (strike <= 0) return null;
  const optionType: 'CE' | 'PE' = params.bias === 'SHORT' ? 'PE' : 'CE';
  const est = estimateBlackScholesOption(
    params.spotEntry,
    strike,
    optionType,
    params.ivAnnual ?? DEFAULT_OPTION_IV
  );
  const lotSize = getEstimatedLotSize(params.ticker, params.spotEntry);
  const lots = Math.max(1, Math.round(params.lots ?? 1));
  const hasSl = Boolean(params.spotSl && params.spotSl > 0);
  const slDist = hasSl
    ? Math.abs(params.spotEntry - params.spotSl!)
    : params.spotEntry * 0.005;
  const tgtDist =
    params.spotTarget && params.spotTarget > 0
      ? Math.abs(params.spotTarget - params.spotEntry)
      : slDist * 2;
  const metrics = getOptionCapitalMetrics({
    premium: est.premium,
    delta: est.delta,
    lotSize,
    lots,
    stockSlPoints: slDist,
    stockTargetPoints: tgtDist,
  });

  let bookedValue = 0;
  if (params.bookedHalf) {
    bookedValue = metrics.estHalfBookAmt;
  } else if (params.isSlHit) {
    bookedValue = -metrics.estLossAmt;
  } else if (
    params.isExited &&
    params.equityLossAmt &&
    params.equityLossAmt > 0 &&
    params.realizedSpotPnl !== undefined
  ) {
    bookedValue = (params.realizedSpotPnl / params.equityLossAmt) * metrics.estLossAmt;
  }

  return {
    strike,
    optionType,
    contractLabel: formatOptionCopyText(params.ticker, strike, optionType),
    lotSize,
    lots,
    totalQty: metrics.totalOptionQty,
    expiryDate: est.expiryDate,
    delta: est.delta,
    entryPremium: metrics.premium,
    slPremium: metrics.estOptSlPrice,
    target1Premium: metrics.estOptT1Price,
    target2Premium: metrics.estOptTgtPrice,
    capitalRequired: metrics.capitalRequired,
    slValue: metrics.estLossAmt,
    slPct: metrics.estLossPct,
    target1Value: metrics.estT1ProfitAmt,
    target2Value: metrics.estProfitAmt,
    target2Pct: metrics.estProfitPct,
    halfBookValue: metrics.estHalfBookAmt,
    bookedValue,
    bookedPct: metrics.capitalRequired > 0 ? (bookedValue / metrics.capitalRequired) * 100 : 0,
    hasSl,
  };
}

export function formatInr(amount: number, decimals = 0): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}₹${Math.abs(amount).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatPct(pct: number, decimals = 2, showPlus = false): string {
  if (!Number.isFinite(pct)) return '0.00%';
  const sign = pct > 0 && showPlus ? '+' : pct < 0 ? '-' : '';
  return `${sign}${Math.abs(pct).toFixed(decimals)}%`;
}
