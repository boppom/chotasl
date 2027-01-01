// Pure TypeScript indicator calculations matching TradingView / Fyers math
// Strictly intended for CLOSED 5-minute candles.

export interface NiftyCandle {
  timestamp: number; // unix epoch seconds (candle open time)
  dateStr: string; // YYYY-MM-DD in IST
  timeHm: string; // HH:MM in IST
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SuperTrendResult {
  values: (number | null)[];
  directions: (1 | -1 | null)[]; // 1 = BULLISH (close > ST), -1 = BEARISH (close < ST)
}

export interface NiftyIndicatorPoint {
  candle: NiftyCandle;
  vwap: number | null;
  st12_1: number | null;
  st12_1Dir: 1 | -1 | null;
  st14_2: number | null;
  st14_2Dir: 1 | -1 | null;
  volSma20: number | null;
  rsi4: number | null;
  rsiWma21: number | null;
}

/** True Range array */
function computeTR(candles: NiftyCandle[]): number[] {
  const tr: number[] = new Array(candles.length).fill(0);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      tr[i] = c.high - c.low;
    } else {
      const prevClose = candles[i - 1].close;
      tr[i] = Math.max(
        c.high - c.low,
        Math.abs(c.high - prevClose),
        Math.abs(c.low - prevClose)
      );
    }
  }
  return tr;
}

/** Wilder's RMA (ATR smoothing used by TradingView ta.supertrend & ta.atr) */
export function computeWildersATR(candles: NiftyCandle[], period: number): (number | null)[] {
  const len = candles.length;
  const out: (number | null)[] = new Array(len).fill(null);
  if (period < 1 || len < period) return out;

  const tr = computeTR(candles);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += tr[i];
  }
  let atr = sum / period;
  out[period - 1] = atr;

  for (let i = period; i < len; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

/**
 * TradingView / Fyers exact SuperTrend calculation:
 * - Basic Upper = (H+L)/2 + mult * ATR
 * - Basic Lower = (H+L)/2 - mult * ATR
 * - Final bands carry forward strictly like Pine Script `ta.supertrend`
 * - Direction: 1 = BULLISH (close > ST), -1 = BEARISH (close < ST)
 */
export function computeSuperTrend(
  candles: NiftyCandle[],
  period: number,
  multiplier: number
): SuperTrendResult {
  const len = candles.length;
  const values: (number | null)[] = new Array(len).fill(null);
  const directions: (1 | -1 | null)[] = new Array(len).fill(null);
  if (len === 0) return { values, directions };

  const atrArr = computeWildersATR(candles, period);
  const finalUpper: (number | null)[] = new Array(len).fill(null);
  const finalLower: (number | null)[] = new Array(len).fill(null);

  for (let i = 0; i < len; i++) {
    const atr = atrArr[i];
    if (atr === null) continue;

    const c = candles[i];
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    if (i === 0 || finalUpper[i - 1] === null || finalLower[i - 1] === null) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      const dir: 1 | -1 = c.close >= hl2 ? 1 : -1;
      directions[i] = dir;
      values[i] = dir === 1 ? finalLower[i] : finalUpper[i];
      continue;
    }

    const prevClose = candles[i - 1].close;
    const prevUpper = finalUpper[i - 1]!;
    const prevLower = finalLower[i - 1]!;
    const prevDir = directions[i - 1]!;

    finalUpper[i] =
      basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper;
    finalLower[i] =
      basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower;

    let dir: 1 | -1;
    if (prevDir === -1 && c.close > prevUpper) {
      dir = 1;
    } else if (prevDir === 1 && c.close < prevLower) {
      dir = -1;
    } else {
      dir = prevDir;
    }

    directions[i] = dir;
    values[i] = dir === 1 ? finalLower[i] : finalUpper[i];
  }

  return { values, directions };
}

/**
 * Session-anchored VWAP using typical price hlc3 = (H+L+C)/3.
 * Resets cumulative PV & V on every new IST trading date (09:15 IST session open).
 * When a feed reports 0 volume for the entire session so far (e.g., NIFTY50 spot index),
 * falls back cleanly to equal-weighted session typical price (TWAP) so the VWAP line
 * always reflects intraday fair value on every chart.
 */
export function computeSessionVWAP(candles: NiftyCandle[]): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let activeDate = '';
  let cumPV = 0;
  let cumVol = 0;
  let cumHlc3 = 0;
  let count = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.dateStr !== activeDate) {
      activeDate = c.dateStr;
      cumPV = 0;
      cumVol = 0;
      cumHlc3 = 0;
      count = 0;
    }
    const hlc3 = (c.high + c.low + c.close) / 3;
    if (Number.isFinite(hlc3) && hlc3 > 0) {
      cumHlc3 += hlc3;
      count += 1;
    }
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (vol > 0) {
      cumPV += hlc3 * vol;
      cumVol += vol;
    }
    if (cumVol > 0) {
      out[i] = cumPV / cumVol;
    } else if (count > 0) {
      out[i] = cumHlc3 / count;
    } else {
      out[i] = null;
    }
  }

  return out;
}

/** Simple Moving Average */
export function computeSMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period < 1 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Wilder's RSI (matches TradingView `ta.rsi(close, period)`) */
export function computeWildersRSI(closes: number[], period: number): (number | null)[] {
  const len = closes.length;
  const out: (number | null)[] = new Array(len).fill(null);
  if (period < 1 || len <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < len; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return out;
}

/** Weighted Moving Average over a nullable numeric series (matches TradingView `ta.wma`) */
export function computeWMA(values: (number | null)[], period: number): (number | null)[] {
  const len = values.length;
  const out: (number | null)[] = new Array(len).fill(null);
  if (period < 1 || len < period) return out;
  const weightDenom = (period * (period + 1)) / 2;

  for (let i = period - 1; i < len; i++) {
    let weightedSum = 0;
    let valid = true;
    for (let j = 0; j < period; j++) {
      const v = values[i - period + 1 + j];
      if (v === null || !Number.isFinite(v)) {
        valid = false;
        break;
      }
      weightedSum += v * (j + 1);
    }
    if (valid) {
      out[i] = weightedSum / weightDenom;
    }
  }

  return out;
}

/** Compute the complete aligned NIFTY Dual-SuperTrend indicator series on closed 5m candles */
export function computeNiftyIndicators(candles: NiftyCandle[]): NiftyIndicatorPoint[] {
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => (Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0));

  const vwapArr = computeSessionVWAP(candles);
  const stFast = computeSuperTrend(candles, 12, 1.0);
  const stSlow = computeSuperTrend(candles, 14, 2.0);
  const volSma20Arr = computeSMA(volumes, 20);
  const rsi4Arr = computeWildersRSI(closes, 4);
  const rsiWma21Arr = computeWMA(rsi4Arr, 21);

  return candles.map((candle, i) => ({
    candle,
    vwap: vwapArr[i],
    st12_1: stFast.values[i],
    st12_1Dir: stFast.directions[i],
    st14_2: stSlow.values[i],
    st14_2Dir: stSlow.directions[i],
    volSma20: volSma20Arr[i],
    rsi4: rsi4Arr[i],
    rsiWma21: rsiWma21Arr[i],
  }));
}
