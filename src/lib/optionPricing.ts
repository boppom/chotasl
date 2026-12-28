import { cleanTickerName } from './atmStrike.js';

// Standard approximate NSE F&O contract lot sizes (used with editable override in UI)
const KNOWN_LOT_SIZES: Record<string, number> = {
  RELIANCE: 500,
  TCS: 175,
  INFY: 400,
  HDFCBANK: 550,
  ICICIBANK: 700,
  SBIN: 750,
  AXISBANK: 625,
  KOTAKBANK: 400,
  INDUSINDBK: 500,
  HCLTECH: 350,
  WIPRO: 3000,
  TECHM: 600,
  LTIM: 150,
  PERSISTENT: 100,
  COFORGE: 375,
  MPHASIS: 275,
  LTTS: 100,
  SUNPHARMA: 350,
  CIPLA: 375,
  DRREDDY: 625,
  DIVISLAB: 100,
  LUPIN: 425,
  AUROPHARMA: 550,
  BIOCON: 2500,
  TORNTPHARM: 250,
  ALKEM: 125,
  GLENMARK: 375,
  ZEEL: 3000,
  SUNTV: 1500,
  PVRINOX: 407,
  TATAMOTORS: 550,
  MARUTI: 50,
  'M&M': 200,
  'BAJAJ-AUTO': 75,
  EICHERMOT: 175,
  HEROMOTOCO: 150,
  TVSMOTOR: 350,
  ASHOKLEY: 5000,
  BHARATFORG: 500,
  MOTHERSON: 6150,
  BANKBARODA: 2925,
  PNB: 8000,
  FEDERALBNK: 5000,
  IDFCFIRSTB: 7500,
  CANBK: 6750,
  UNIONBANK: 4425,
  BANKINDIA: 5200,
  INDIANB: 1000,
  TATASTEEL: 5500,
  HINDALCO: 1400,
  JSWSTEEL: 675,
  VEDL: 1150,
  COALINDIA: 1050,
  JINDALSTEL: 625,
  NMDC: 6750,
  SAIL: 4700,
  NATIONALUM: 3750,
  HINDZINC: 1225,
  ITC: 1600,
  HINDUNILVR: 300,
  NESTLEIND: 200,
  BRITANNIA: 100,
  DABUR: 1250,
  GODREJCP: 500,
  MARICO: 1200,
  COLPAL: 225,
  TATACONSUM: 550,
  UNITDSPR: 400,
  BAJFINANCE: 125,
  BAJAJFINSV: 500,
  HDFCLIFE: 1100,
  SBILIFE: 375,
  ICICIGI: 325,
  CHOLAFIN: 625,
  SHRIRAMFIN: 300,
  MUTHOOTFIN: 275,
  RECLTD: 1000,
  PFC: 1300,
  DLF: 825,
  GODREJPROP: 225,
  OBEROIRLTY: 350,
  PRESTIGE: 450,
  LODHA: 450,
  NTPC: 1500,
  POWERGRID: 1800,
  ONGC: 2250,
  BPCL: 1800,
  IOC: 4875,
  GAIL: 4575,
  TATAPOWER: 1350,
  ADANIENT: 300,
  ADANIGREEN: 600,
  NAZARA: 850,
  NETWORK18: 5000,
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

// Last Thursday of a given (year, monthIndex)
function getLastThursday(year: number, monthIndex: number): Date {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  const day = lastDay.getUTCDay(); // 0=Sun..4=Thu..6=Sat
  const diff = (day - 4 + 7) % 7;
  lastDay.setUTCDate(lastDay.getUTCDate() - diff);
  return lastDay;
}

const IST_OFFSET_MS = 19_800_000; // UTC+05:30 (no DST)
const MONTH_SHORT_NAMES = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
] as const;

export const EXPIRY_ROLLOVER_DAY_IST = 22;

export interface MonthlyExpiryInfo {
  dateStr: string;
  dteDays: number;
  monthShort: string;
  yearShort: string;
  isNextMonthRollover: boolean;
}

export function getNextMonthlyExpiry(now = new Date()): MonthlyExpiryInfo {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();
  const todayIstUtc = Date.UTC(year, month, day);

  let exp = getLastThursday(year, month);
  let targetYear = year;
  let targetMonth = month;
  let isNextMonthRollover = false;

  // From the 22nd of every month (IST) onward—or once current expiry passes—roll to next month
  if (day >= EXPIRY_ROLLOVER_DAY_IST || exp.getTime() <= todayIstUtc) {
    targetYear = month === 11 ? year + 1 : year;
    targetMonth = (month + 1) % 12;
    exp = getLastThursday(targetYear, targetMonth);
    isNextMonthRollover = true;
  }

  const dteDays = Math.max(1, Math.round((exp.getTime() - todayIstUtc) / 86_400_000));
  const dateStr = exp.toISOString().slice(0, 10);
  const monthShort = MONTH_SHORT_NAMES[targetMonth];
  const yearShort = String(targetYear).slice(-2);
  return { dateStr, dteDays, monthShort, yearShort, isNextMonthRollover };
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
