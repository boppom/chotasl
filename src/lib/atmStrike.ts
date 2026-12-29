import type { MarketBias } from '../types/strategy.js';

// Exact NSE F&O strike step intervals synced from Fyers NSE_FO.csv (2027-01 expiry)
const KNOWN_STRIKE_STEPS: Record<string, number> = {
  // Nifty IT
  TCS: 20,
  INFY: 20,
  HCLTECH: 20,
  WIPRO: 2.5,
  TECHM: 10,
  LTM: 100,
  PERSISTENT: 100,
  COFORGE: 20,
  MPHASIS: 50,
  TATAELXSI: 50,
  KPITTECH: 10,
  // Nifty Pharma
  SUNPHARMA: 20,
  CIPLA: 10,
  DRREDDY: 10,
  DIVISLAB: 100,
  LUPIN: 20,
  AUROPHARMA: 20,
  BIOCON: 5,
  TORNTPHARM: 50,
  ALKEM: 50,
  GLENMARK: 20,
  LAURUSLABS: 20,
  // Nifty Auto
  TMPV: 5,
  MARUTI: 100,
  'M&M': 50,
  'BAJAJ-AUTO': 100,
  EICHERMOT: 100,
  HEROMOTOCO: 50,
  TVSMOTOR: 50,
  ASHOKLEY: 2.5,
  BHARATFORG: 20,
  MOTHERSON: 2.5,
  SONACOMS: 10,
  TIINDIA: 50,
  // Nifty Bank
  HDFCBANK: 10,
  ICICIBANK: 10,
  SBIN: 10,
  AXISBANK: 10,
  KOTAKBANK: 5,
  INDUSINDBK: 10,
  BANKBARODA: 2.5,
  PNB: 1,
  FEDERALBNK: 5,
  IDFCFIRSTB: 1,
  RBLBANK: 5,
  CUB: 5,
  KARURVYSYA: 5,
  // Nifty Metal
  TATASTEEL: 2.5,
  HINDALCO: 10,
  JSWSTEEL: 10,
  VEDL: 5,
  COALINDIA: 5,
  JINDALSTEL: 20,
  NMDC: 1,
  SAIL: 2.5,
  NATIONALUM: 5,
  HINDZINC: 10,
  APLAPOLLO: 20,
  // Nifty FMCG
  ITC: 2.5,
  HINDUNILVR: 20,
  NESTLEIND: 10,
  BRITANNIA: 50,
  DABUR: 5,
  GODREJCP: 10,
  MARICO: 10,
  COLPAL: 20,
  TATACONSUM: 10,
  UNITDSPR: 20,
  VBL: 5,
  RADICO: 50,
  // Nifty Fin Service
  BAJFINANCE: 10,
  BAJAJFINSV: 20,
  HDFCLIFE: 5,
  SBILIFE: 20,
  ICICIGI: 20,
  CHOLAFIN: 20,
  SHRIRAMFIN: 20,
  MUTHOOTFIN: 50,
  RECLTD: 5,
  PFC: 5,
  CDSL: 20,
  BSE: 50,
  ANGELONE: 5,
  MANAPPURAM: 5,
  // Nifty Realty
  DLF: 10,
  GODREJPROP: 20,
  OBEROIRLTY: 20,
  PRESTIGE: 20,
  LODHA: 20,
  PHOENIXLTD: 20,
  // Nifty Energy
  RELIANCE: 10,
  NTPC: 2.5,
  POWERGRID: 2.5,
  ONGC: 2.5,
  BPCL: 5,
  IOC: 1,
  GAIL: 2.5,
  TATAPOWER: 5,
  ADANIENT: 50,
  ADANIGREEN: 20,
  SUZLON: 1,
  JSWENERGY: 10,
  // Nifty PSU Bank
  CANBK: 1,
  UNIONBANK: 2.5,
  BANKINDIA: 2.5,
  INDIANB: 10,
  MAHABANK: 1,
};

export function cleanTickerName(ticker: string): string {
  return ticker.replace(/\.NS$/i, '').replace(/\.BO$/i, '').toUpperCase();
}

export function getStrikeStep(ticker: string, price: number): number {
  const clean = cleanTickerName(ticker);
  if (KNOWN_STRIKE_STEPS[clean]) return KNOWN_STRIKE_STEPS[clean];
  if (price <= 0) return 5;
  if (price < 100) return 2.5;
  if (price < 250) return 5;
  if (price < 500) return 10;
  if (price < 1200) return 20;
  if (price < 3000) return 50;
  if (price < 8000) return 100;
  return 200;
}

export function computeAtmStrike(ticker: string, price: number): number {
  const step = getStrikeStep(ticker, price);
  if (price <= 0 || step <= 0) return 0;
  return Number((Math.round(price / step) * step).toFixed(2));
}

export function getStrikeChoices(
  ticker: string,
  price: number,
  bias: MarketBias
): {
  atm: number;
  step: number;
  defaultOptionType: 'CE' | 'PE';
  strikes: number[];
} {
  const step = getStrikeStep(ticker, price);
  const atm = computeAtmStrike(ticker, price);
  const defaultOptionType: 'CE' | 'PE' = bias === 'SHORT' ? 'PE' : 'CE';
  if (atm <= 0 || step <= 0) {
    return { atm: 0, step, defaultOptionType, strikes: [] };
  }
  const strikes = Array.from(
    new Set(
      [-2, -1, 0, 1, 2]
        .map((offset) => Number((atm + offset * step).toFixed(2)))
        .filter((s) => s > 0)
    )
  );
  return { atm, step, defaultOptionType, strikes };
}

export function formatStrikeLabel(strike: number): string {
  return Number.isInteger(strike) ? String(strike) : strike.toFixed(1);
}

const IST_OFFSET_MS = 19_800_000;
const DAY_MS = 86_400_000;
const MONTH_SHORT_NAMES = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
] as const;

// Roll over to next month when fewer than 6 trading days remain (0–5, with expiry day = 0)
export const EXPIRY_ROLLOVER_TRADING_DAYS = 6;

// Fixed annual NSE market holidays (MM-DD)
const FIXED_NSE_HOLIDAYS_MM_DD = new Set([
  '01-26', // Republic Day
  '05-01', // Maharashtra Day
  '08-15', // Independence Day
  '10-02', // Gandhi Jayanti
  '12-25', // Christmas
]);

function isNseTradingDayUtc(utcMs: number): boolean {
  const dt = new Date(utcMs);
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return !FIXED_NSE_HOLIDAYS_MM_DD.has(`${mm}-${dd}`);
}

/**
 * NSE monthly F&O expiry (effective Sep 2025): last Tuesday of the month,
 * shifted to the preceding trading day if it falls on a fixed NSE holiday.
 */
export function getMonthlyExpiryUtc(year: number, monthIndex: number): Date {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  const diff = (lastDay.getUTCDay() - 2 + 7) % 7; // 2 = Tuesday
  lastDay.setUTCDate(lastDay.getUTCDate() - diff);
  while (!isNseTradingDayUtc(lastDay.getTime())) {
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  }
  return lastDay;
}

export function getIstTodayUtcMs(now = new Date()): number {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  return Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
}

/**
 * Counts trading sessions (Mon–Fri, excluding fixed NSE holidays) strictly after `fromUtcMs`
 * up to and including `expiryUtcMs`, so expiry day itself returns 0.
 * Returns -1 when `expiryUtcMs` is already in the past.
 */
export function countTradingDaysToExpiry(fromUtcMs: number, expiryUtcMs: number): number {
  if (expiryUtcMs < fromUtcMs) return -1;
  if (expiryUtcMs === fromUtcMs) return 0;

  let tradingDays = 0;
  for (let t = fromUtcMs + DAY_MS; t <= expiryUtcMs; t += DAY_MS) {
    if (isNseTradingDayUtc(t)) tradingDays++;
  }
  return tradingDays;
}

export interface MonthlyExpiryInfo {
  dateStr: string;
  dteDays: number;
  tradingDaysToExpiry: number;
  monthShort: string;
  yearShort: string;
  isNextMonthRollover: boolean;
}

export function resolveTargetMonthlyExpiry(now = new Date()): MonthlyExpiryInfo {
  const todayIstUtc = getIstTodayUtcMs(now);
  const todayDate = new Date(todayIstUtc);
  const year = todayDate.getUTCFullYear();
  const month = todayDate.getUTCMonth();

  let exp = getMonthlyExpiryUtc(year, month);
  let targetYear = year;
  let targetMonth = month;
  let isNextMonthRollover = false;

  const remainingTradingDays = countTradingDaysToExpiry(todayIstUtc, exp.getTime());
  if (remainingTradingDays < EXPIRY_ROLLOVER_TRADING_DAYS) {
    targetYear = month === 11 ? year + 1 : year;
    targetMonth = (month + 1) % 12;
    exp = getMonthlyExpiryUtc(targetYear, targetMonth);
    isNextMonthRollover = true;
  }

  const dteDays = Math.max(1, Math.round((exp.getTime() - todayIstUtc) / DAY_MS));
  const tradingDaysToExpiry = Math.max(0, countTradingDaysToExpiry(todayIstUtc, exp.getTime()));
  return {
    dateStr: exp.toISOString().slice(0, 10),
    dteDays,
    tradingDaysToExpiry,
    monthShort: MONTH_SHORT_NAMES[targetMonth],
    yearShort: String(targetYear).slice(-2),
    isNextMonthRollover,
  };
}

export function getTargetExpiryMonthShort(now = new Date()): string {
  return resolveTargetMonthlyExpiry(now).monthShort;
}

export function formatOptionCopyText(
  ticker: string,
  strike: number,
  optionType: 'CE' | 'PE',
  now = new Date()
): string {
  const expiryMonth = getTargetExpiryMonthShort(now);
  return `${cleanTickerName(ticker)} ${expiryMonth} ${formatStrikeLabel(strike)} ${optionType}`;
}

/**
 * Formats Fyers API v3 monthly NSE stock option symbol:
 * e.g. NSE:INFY27JAN1560PE
 */
export function formatFyersOptionSymbol(
  ticker: string,
  strike: number,
  optionType: 'CE' | 'PE',
  now = new Date(),
  expiryOverride?: { yearShort: string; monthShort: string }
): string {
  const exp = expiryOverride ?? resolveTargetMonthlyExpiry(now);
  const strikeToken = Number.isInteger(strike) ? String(strike) : String(Number(strike.toFixed(2)));
  return `NSE:${cleanTickerName(ticker)}${exp.yearShort}${exp.monthShort}${strikeToken}${optionType}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
