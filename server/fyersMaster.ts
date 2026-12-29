const FYERS_NSE_FO_MASTER_URL = 'https://public.fyers.in/sym_details/NSE_FO.csv';
const MASTER_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // Refresh every 6 hours
const MASTER_RETRY_BACKOFF_MS = 2 * 60 * 1000; // Avoid hammering on transient failures
const IST_OFFSET_MS = 19_800_000;

export interface FyersOptionContractInfo {
  symbol: string;
  lotSize: number;
  tickSize: number;
  expiryDate: string; // YYYY-MM-DD
  yearMonth: string; // YYYY-MM
  strike: number;
  optionType: 'CE' | 'PE';
}

export interface FyersUnderlyingExpiryMeta {
  underlying: string;
  yearMonth: string;
  expiryDate: string; // YYYY-MM-DD
  lotSize: number;
  tickSize: number;
  strikeStep: number;
  strikes: number[]; // sorted unique CE strikes
  contracts: Map<string, string>; // `${strikeKey}:${CE|PE}` -> exact Fyers symbol
}

interface MasterSnapshot {
  fetchedAt: number;
  underlyings: Set<string>;
  byUnderlyingMonth: Map<string, FyersUnderlyingExpiryMeta>; // `${UNDERLYING}|${YYYY-MM}`
  loaded: boolean;
}

let cachedMaster: MasterSnapshot | null = null;
let lastFailureAt = 0;
let inFlightPromise: Promise<MasterSnapshot | null> | null = null;

function strikeKey(strike: number): string {
  return Number(strike.toFixed(2)).toString();
}

function inferStrikeStep(sortedStrikes: number[]): number {
  if (sortedStrikes.length < 2) return 0;
  const counts = new Map<number, number>();
  for (let i = 1; i < sortedStrikes.length; i++) {
    const diff = Number((sortedStrikes[i] - sortedStrikes[i - 1]).toFixed(2));
    if (diff <= 0) continue;
    counts.set(diff, (counts.get(diff) ?? 0) + 1);
  }
  let bestStep = 0;
  let bestCount = 0;
  for (const [step, count] of counts.entries()) {
    if (count > bestCount || (count === bestCount && step < bestStep)) {
      bestStep = step;
      bestCount = count;
    }
  }
  return bestStep;
}

function parseNseFoMasterCsv(csvText: string): MasterSnapshot {
  const underlyings = new Set<string>();
  const strikeSets = new Map<string, Set<number>>();
  const byUnderlyingMonth = new Map<string, FyersUnderlyingExpiryMeta>();

  const lines = csvText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(',');
    if (cols.length < 18) continue;

    const optTypeRaw = cols[16]?.trim().toUpperCase();
    if (optTypeRaw !== 'CE' && optTypeRaw !== 'PE') continue;

    const symbol = cols[9]?.trim().toUpperCase();
    const underlying = cols[13]?.trim().toUpperCase();
    if (!symbol || !underlying || !symbol.startsWith('NSE:')) continue;

    const lotSize = Math.round(Number(cols[3]));
    const tickSize = Number(cols[4]);
    const expiryTs = Number(cols[8]);
    const strike = Number(cols[15]);
    if (
      !Number.isFinite(lotSize) ||
      lotSize <= 0 ||
      !Number.isFinite(expiryTs) ||
      expiryTs <= 0 ||
      !Number.isFinite(strike) ||
      strike <= 0
    ) {
      continue;
    }

    const istDate = new Date(expiryTs * 1000 + IST_OFFSET_MS);
    const expiryDate = istDate.toISOString().slice(0, 10);
    const yearMonth = expiryDate.slice(0, 7);
    const key = `${underlying}|${yearMonth}`;

    underlyings.add(underlying);

    let meta = byUnderlyingMonth.get(key);
    if (!meta) {
      meta = {
        underlying,
        yearMonth,
        expiryDate,
        lotSize,
        tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.05,
        strikeStep: 0,
        strikes: [],
        contracts: new Map<string, string>(),
      };
      byUnderlyingMonth.set(key, meta);
      strikeSets.set(key, new Set<number>());
    } else if (expiryDate > meta.expiryDate) {
      // Keep the monthly expiry if multiple exist in the same calendar month
      meta.expiryDate = expiryDate;
      meta.lotSize = lotSize;
      meta.tickSize = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : meta.tickSize;
    }

    meta.contracts.set(`${strikeKey(strike)}:${optTypeRaw}`, symbol);
    if (optTypeRaw === 'CE') {
      strikeSets.get(key)?.add(Number(strike.toFixed(2)));
    }
  }

  for (const [key, meta] of byUnderlyingMonth.entries()) {
    const sorted = Array.from(strikeSets.get(key) ?? []).sort((a, b) => a - b);
    meta.strikes = sorted;
    meta.strikeStep = inferStrikeStep(sorted);
  }

  return {
    fetchedAt: Date.now(),
    underlyings,
    byUnderlyingMonth,
    loaded: underlyings.size > 0,
  };
}

export async function getFyersOptionMaster(): Promise<MasterSnapshot | null> {
  const now = Date.now();
  if (cachedMaster && now - cachedMaster.fetchedAt < MASTER_CACHE_TTL_MS) {
    return cachedMaster;
  }
  if (inFlightPromise) {
    return inFlightPromise;
  }
  if (now - lastFailureAt < MASTER_RETRY_BACKOFF_MS) {
    return cachedMaster;
  }

  inFlightPromise = (async () => {
    try {
      const resp = await fetch(FYERS_NSE_FO_MASTER_URL, {
        headers: { Accept: 'text/csv,text/plain,*/*' },
        signal: AbortSignal.timeout(9_000),
      });
      if (!resp.ok) {
        lastFailureAt = Date.now();
        return cachedMaster;
      }
      const text = await resp.text();
      if (!text || text.length < 10_000) {
        lastFailureAt = Date.now();
        return cachedMaster;
      }
      const parsed = parseNseFoMasterCsv(text);
      if (!parsed.loaded) {
        lastFailureAt = Date.now();
        return cachedMaster;
      }
      cachedMaster = parsed;
      return cachedMaster;
    } catch {
      lastFailureAt = Date.now();
      return cachedMaster;
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

export async function getLiveUnderlyingExpiryMeta(
  cleanUnderlying: string,
  targetYearMonth: string
): Promise<{
  masterLoaded: boolean;
  isActiveFnoUnderlying: boolean;
  meta: FyersUnderlyingExpiryMeta | null;
}> {
  const master = await getFyersOptionMaster();
  if (!master) {
    return { masterLoaded: false, isActiveFnoUnderlying: true, meta: null };
  }
  const clean = cleanUnderlying.toUpperCase();
  const isActive = master.underlyings.has(clean);
  if (!isActive) {
    return { masterLoaded: true, isActiveFnoUnderlying: false, meta: null };
  }
  const direct = master.byUnderlyingMonth.get(`${clean}|${targetYearMonth}`) ?? null;
  return { masterLoaded: true, isActiveFnoUnderlying: true, meta: direct };
}

export function resolveStrikeChoicesFromMeta(
  meta: FyersUnderlyingExpiryMeta,
  spot: number
): { atm: number; strikes: number[] } {
  const list = meta.strikes;
  if (!list.length || spot <= 0) return { atm: 0, strikes: [] };

  let bestIdx = 0;
  let bestDist = Math.abs(list[0] - spot);
  for (let i = 1; i < list.length; i++) {
    const d = Math.abs(list[i] - spot);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const start = Math.max(0, bestIdx - 2);
  const end = Math.min(list.length, bestIdx + 3);
  return {
    atm: list[bestIdx],
    strikes: list.slice(start, end),
  };
}

export function lookupLiveOptionContract(
  meta: FyersUnderlyingExpiryMeta | null,
  strike: number,
  optionType: 'CE' | 'PE'
): FyersOptionContractInfo | null {
  if (!meta) return null;
  const symbol = meta.contracts.get(`${strikeKey(strike)}:${optionType}`);
  if (!symbol) return null;
  return {
    symbol,
    lotSize: meta.lotSize,
    tickSize: meta.tickSize,
    expiryDate: meta.expiryDate,
    yearMonth: meta.yearMonth,
    strike,
    optionType,
  };
}
