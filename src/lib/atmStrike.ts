import type { MarketBias } from '../types/strategy.js';

// Standard NSE F&O strike step intervals (override known liquid tickers first)
const KNOWN_STRIKE_STEPS: Record<string, number> = {
  RELIANCE: 20,
  TCS: 50,
  INFY: 20,
  HDFCBANK: 20,
  ICICIBANK: 20,
  SBIN: 10,
  AXISBANK: 20,
  KOTAKBANK: 20,
  INDUSINDBK: 20,
  HCLTECH: 20,
  WIPRO: 5,
  TECHM: 20,
  LTIM: 100,
  PERSISTENT: 100,
  COFORGE: 100,
  MPHASIS: 50,
  LTTS: 100,
  SUNPHARMA: 20,
  CIPLA: 20,
  DRREDDY: 20,
  DIVISLAB: 100,
  LUPIN: 20,
  AUROPHARMA: 20,
  BIOCON: 5,
  TORNTPHARM: 50,
  ALKEM: 100,
  GLENMARK: 20,
  ZEEL: 2,
  SUNTV: 10,
  PVRINOX: 20,
  NAZARA: 10,
  TATAMOTORS: 10,
  MARUTI: 200,
  'M&M': 50,
  'BAJAJ-AUTO': 100,
  EICHERMOT: 100,
  HEROMOTOCO: 100,
  TVSMOTOR: 50,
  ASHOKLEY: 5,
  BHARATFORG: 20,
  MOTHERSON: 2.5,
  BANKBARODA: 5,
  PNB: 2,
  FEDERALBNK: 2.5,
  IDFCFIRSTB: 1,
  CANBK: 2,
  UNIONBANK: 2,
  BANKINDIA: 2,
  INDIANB: 10,
  TATASTEEL: 2.5,
  HINDALCO: 10,
  JSWSTEEL: 10,
  VEDL: 5,
  COALINDIA: 5,
  JINDALSTEL: 10,
  NMDC: 2.5,
  SAIL: 2.5,
  NATIONALUM: 5,
  HINDZINC: 5,
  ITC: 5,
  HINDUNILVR: 20,
  NESTLEIND: 50,
  BRITANNIA: 100,
  DABUR: 10,
  GODREJCP: 20,
  MARICO: 10,
  COLPAL: 50,
  TATACONSUM: 20,
  UNITDSPR: 20,
  BAJFINANCE: 100,
  BAJAJFINSV: 20,
  HDFCLIFE: 10,
  SBILIFE: 20,
  ICICIGI: 20,
  CHOLAFIN: 20,
  SHRIRAMFIN: 50,
  MUTHOOTFIN: 20,
  RECLTD: 10,
  PFC: 10,
  DLF: 10,
  GODREJPROP: 50,
  OBEROIRLTY: 20,
  PRESTIGE: 20,
  LODHA: 20,
  NTPC: 5,
  POWERGRID: 5,
  ONGC: 2.5,
  BPCL: 5,
  IOC: 2.5,
  GAIL: 2.5,
  TATAPOWER: 5,
  ADANIENT: 50,
  ADANIGREEN: 20,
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
  const strikes = [-2, -1, 0, 1, 2].map((offset) =>
    Number(Math.max(step, atm + offset * step).toFixed(2))
  );
  return { atm, step, defaultOptionType, strikes };
}

export function formatStrikeLabel(strike: number): string {
  return Number.isInteger(strike) ? String(strike) : strike.toFixed(1);
}

const IST_OFFSET_MS = 19_800_000;
const MONTH_SHORT_NAMES = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
] as const;

function getLastThursdayUtc(year: number, monthIndex: number): Date {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  const diff = (lastDay.getUTCDay() - 4 + 7) % 7;
  lastDay.setUTCDate(lastDay.getUTCDate() - diff);
  return lastDay;
}

export function getTargetExpiryMonthShort(now = new Date()): string {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();
  const todayIstUtc = Date.UTC(year, month, day);
  const currentExp = getLastThursdayUtc(year, month);
  // From 22nd of every month (IST) onward, select next month's expiry contract
  const targetMonth =
    day >= 22 || currentExp.getTime() <= todayIstUtc ? (month + 1) % 12 : month;
  return MONTH_SHORT_NAMES[targetMonth];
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
