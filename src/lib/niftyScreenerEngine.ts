// Signal engine & state manager for NIFTY 50 Dual-SuperTrend Screener
import { type NiftyIndicatorPoint } from './niftyIndicators.js';

export interface NiftyExpiryItem {
  date: string; // Display date from Fyers expiryData
  expiry: string; // Timestamp string passed back to options-chain-v3
  label?: string;
}

export interface NiftyOptionChainLeg {
  symbol: string;
  ltp: number;
  bid?: number;
  ask?: number;
  delta?: number;
  iv?: number;
  oi?: number;
  volume?: number;
}

export interface NiftyOptionStrikeRow {
  strike: number;
  ce: NiftyOptionChainLeg | null;
  pe: NiftyOptionChainLeg | null;
}

export type NiftyStrikeMode = 'ATM' | 'ATM+1' | 'ITM-1';

export interface NiftyMarketPayload {
  ok: boolean;
  source: 'fyers' | 'yahoo_fallback';
  volumeSource: 'index' | 'futures_proxy' | 'unavailable';
  futuresSymbol?: string | null;
  spotSymbol: string;
  spotLtp: number;
  marketOpen: boolean;
  sessionDate: string;
  fetchedAtIst: string;
  lastClosedCandleTime: string | null;
  lotSize: number;
  candles: NiftyIndicatorPoint['candle'][];
  expiryData: NiftyExpiryItem[];
  selectedExpiry: string | null;
  atmStrike: number | null;
  strikeMode?: NiftyStrikeMode;
  recommendedCeStrike?: number | null;
  recommendedPeStrike?: number | null;
  optionChain: NiftyOptionStrikeRow[];
  recommendedCe: NiftyOptionChainLeg | null;
  recommendedPe: NiftyOptionChainLeg | null;
  warnings: string[];
}

export interface NiftyAlgoConfig {
  mode: 'paper' | 'live';
  strikeMode: NiftyStrikeMode;
  selectedExpiry: string; // expiry timestamp string or '' for nearest active weekly
  lots: number;
  slPoints: number;
  targetPoints: number;
  trailingSlEnabled: boolean;
  useVolumeFilter: boolean;
  useVwapFilter: boolean;
  useFuturesProxy: boolean;
  maxTradesPerDay: number;
  windowStartHm: string; // default '09:20'
  windowEndHm: string; // default '15:00'
  squareOffHm: string; // default '15:15'
}

export const DEFAULT_NIFTY_CONFIG: NiftyAlgoConfig = {
  mode: 'paper',
  strikeMode: 'ATM+1',
  selectedExpiry: '',
  lots: 1,
  slPoints: 20,
  targetPoints: 40,
  trailingSlEnabled: true,
  useVolumeFilter: true,
  useVwapFilter: true,
  useFuturesProxy: false,
  maxTradesPerDay: 3,
  windowStartHm: '09:20',
  windowEndHm: '15:00',
  squareOffHm: '15:15',
};

export interface NiftyActivePosition {
  id: string;
  mode: 'paper' | 'live';
  signalType: 'CE' | 'PE';
  optionSymbol: string;
  strike: number;
  expiry: string;
  lots: number;
  lotSize: number;
  qty: number;
  entryTimeIst: string;
  entryCandleTime: string;
  entryLtp: number;
  currentLtp: number;
  peakLtp: number;
  slPrice: number;
  targetPrice: number;
  brokerOrderId?: string;
}

export interface NiftyClosedTrade {
  id: string;
  mode: 'paper' | 'live';
  signalType: 'CE' | 'PE';
  optionSymbol: string;
  strike: number;
  qty: number;
  entryTimeIst: string;
  exitTimeIst: string;
  entryLtp: number;
  exitLtp: number;
  pnlPoints: number;
  pnlRupees: number;
  exitReason: string;
}

export interface NiftyLogEntry {
  id: string;
  timeIst: string;
  candleTime: string;
  action: 'BUY_CE' | 'BUY_PE' | 'EXIT' | 'SKIP' | 'ERROR' | 'INFO';
  message: string;
}

export interface NiftySignalEvaluation {
  signal: 'BUY_CE' | 'BUY_PE' | 'NONE';
  candleTime: string;
  checks: {
    vwapOk: boolean;
    st12_1Dir: 1 | -1 | null;
    st14_2Dir: 1 | -1 | null;
    rsiBullOk: boolean;
    rsiBearOk: boolean;
    rsiMomentumUp: boolean;
    rsiMomentumDown: boolean;
    freshCrossUp: boolean;
    freshCrossDown: boolean;
    volOk: boolean;
    inWindow: boolean;
  };
  reason: string;
}

function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(':').map((x) => Number.parseInt(x, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

/**
 * Evaluate the latest closed 5-minute candle strictly against all Dual-SuperTrend rules.
 */
export function evaluateLatestNiftyCandle(
  points: NiftyIndicatorPoint[],
  config: NiftyAlgoConfig,
  hasActivePosition: boolean,
  tradesToday: number
): NiftySignalEvaluation {
  const emptyChecks = {
    vwapOk: false,
    st12_1Dir: null as 1 | -1 | null,
    st14_2Dir: null as 1 | -1 | null,
    rsiBullOk: false,
    rsiBearOk: false,
    rsiMomentumUp: false,
    rsiMomentumDown: false,
    freshCrossUp: false,
    freshCrossDown: false,
    volOk: false,
    inWindow: false,
  };

  if (points.length < 30) {
    return {
      signal: 'NONE',
      candleTime: points.at(-1)?.candle.timeHm ?? '—',
      checks: emptyChecks,
      reason: `Warming up indicators (${points.length}/30 candles available; need ≥200 for full stabilization).`,
    };
  }

  const curr = points[points.length - 1];
  const prev = points[points.length - 2];
  const c = curr.candle;
  const candleMin = hmToMinutes(c.timeHm);
  const startMin = hmToMinutes(config.windowStartHm);
  const endMin = hmToMinutes(config.windowEndHm);
  const inWindow = candleMin >= startMin && candleMin <= endMin;

  const st12 = curr.st12_1Dir;
  const st14 = curr.st14_2Dir;
  const hasRsi =
    curr.rsi4 !== null &&
    curr.rsiWma21 !== null &&
    prev.rsi4 !== null &&
    prev.rsiWma21 !== null;

  const rsiMomentumUp = hasRsi ? curr.rsi4! > prev.rsi4! : false;
  const rsiMomentumDown = hasRsi ? curr.rsi4! < prev.rsi4! : false;
  const freshCrossUp = hasRsi
    ? prev.rsi4! <= prev.rsiWma21! && curr.rsi4! > curr.rsiWma21!
    : false;
  const freshCrossDown = hasRsi
    ? prev.rsi4! >= prev.rsiWma21! && curr.rsi4! < curr.rsiWma21!
    : false;
  const rsiBullOk = hasRsi
    ? curr.rsi4! > curr.rsiWma21! && (rsiMomentumUp || freshCrossUp)
    : false;
  const rsiBearOk = hasRsi
    ? curr.rsi4! < curr.rsiWma21! && (rsiMomentumDown || freshCrossDown)
    : false;

  const vwapAvailable = curr.vwap !== null && curr.vwap > 0;
  const bullVwapOk = !config.useVwapFilter || !vwapAvailable || c.close > curr.vwap!;
  const bearVwapOk = !config.useVwapFilter || !vwapAvailable || c.close < curr.vwap!;

  const volAvailable = curr.volSma20 !== null && curr.volSma20 > 0 && c.volume > 0;
  const volOk = !config.useVolumeFilter || (volAvailable && c.volume > curr.volSma20!);

  const checks = {
    vwapOk: st12 === 1 ? bullVwapOk : bearVwapOk,
    st12_1Dir: st12,
    st14_2Dir: st14,
    rsiBullOk,
    rsiBearOk,
    rsiMomentumUp,
    rsiMomentumDown,
    freshCrossUp,
    freshCrossDown,
    volOk,
    inWindow,
  };

  if (hasActivePosition) {
    return {
      signal: 'NONE',
      candleTime: c.timeHm,
      checks,
      reason: 'Active NIFTY trade already open — managing exit rules only.',
    };
  }
  if (tradesToday >= config.maxTradesPerDay) {
    return {
      signal: 'NONE',
      candleTime: c.timeHm,
      checks,
      reason: `Max trades/day reached (${tradesToday}/${config.maxTradesPerDay}).`,
    };
  }
  if (!inWindow) {
    return {
      signal: 'NONE',
      candleTime: c.timeHm,
      checks,
      reason: `Outside trading window (${config.windowStartHm}–${config.windowEndHm} IST).`,
    };
  }

  // Bullish CE conditions
  const bullReasons: string[] = [];
  if (!bullVwapOk) bullReasons.push('Close ≤ VWAP');
  if (st12 !== 1) bullReasons.push('ST(12,1) not Bullish');
  if (st14 !== 1) bullReasons.push('ST(14,2) not Bullish');
  if (!rsiBullOk) bullReasons.push('RSI(4)/WMA(21) bullish momentum missing');
  if (!volOk) bullReasons.push(volAvailable ? 'Vol ≤ 20 SMA' : 'No index volume (enable Futures proxy or turn off Vol filter)');

  if (bullReasons.length === 0) {
    return {
      signal: 'BUY_CE',
      candleTime: c.timeHm,
      checks: { ...checks, vwapOk: bullVwapOk },
      reason: `BUY ATM CE: Close ${c.close.toFixed(1)} > VWAP${vwapAvailable ? ` ${curr.vwap!.toFixed(1)}` : ' (off)'}, ST(12,1) & ST(14,2) Bullish, RSI(4) ${curr.rsi4!.toFixed(1)} > WMA(21) ${curr.rsiWma21!.toFixed(1)}${freshCrossUp ? ' (fresh cross)' : ' (rising)'}${config.useVolumeFilter ? ', Vol > 20 SMA' : ''}.`,
    };
  }

  // Bearish PE conditions
  const bearReasons: string[] = [];
  if (!bearVwapOk) bearReasons.push('Close ≥ VWAP');
  if (st12 !== -1) bearReasons.push('ST(12,1) not Bearish');
  if (st14 !== -1) bearReasons.push('ST(14,2) not Bearish');
  if (!rsiBearOk) bearReasons.push('RSI(4)/WMA(21) bearish momentum missing');
  if (!volOk) bearReasons.push(volAvailable ? 'Vol ≤ 20 SMA' : 'No index volume (enable Futures proxy or turn off Vol filter)');

  if (bearReasons.length === 0) {
    return {
      signal: 'BUY_PE',
      candleTime: c.timeHm,
      checks: { ...checks, vwapOk: bearVwapOk },
      reason: `BUY ATM PE: Close ${c.close.toFixed(1)} < VWAP${vwapAvailable ? ` ${curr.vwap!.toFixed(1)}` : ' (off)'}, ST(12,1) & ST(14,2) Bearish, RSI(4) ${curr.rsi4!.toFixed(1)} < WMA(21) ${curr.rsiWma21!.toFixed(1)}${freshCrossDown ? ' (fresh cross)' : ' (falling)'}${config.useVolumeFilter ? ', Vol > 20 SMA' : ''}.`,
    };
  }

  const primaryFailed = st12 === 1 ? bullReasons : st12 === -1 ? bearReasons : ['Dual SuperTrend neutral'];
  return {
    signal: 'NONE',
    candleTime: c.timeHm,
    checks,
    reason: `Skipped (${st12 === 1 ? 'Bull bias' : 'Bear bias'}): ${primaryFailed.join(' · ')}.`,
  };
}

/**
 * Check all automated exit rules for an open NIFTY option position.
 * Returns { shouldExit, reason, updatedSlPrice, updatedPeakLtp }.
 */
export function evaluateActiveNiftyExit(
  position: NiftyActivePosition,
  currentOptionLtp: number,
  latestIndicator: NiftyIndicatorPoint | null,
  currentTimeHmIst: string,
  config: NiftyAlgoConfig
): {
  shouldExit: boolean;
  reason: string | null;
  updatedSlPrice: number;
  updatedPeakLtp: number;
} {
  const safeLtp = currentOptionLtp > 0 ? currentOptionLtp : position.currentLtp;
  const peakLtp = Math.max(position.peakLtp, safeLtp);
  let slPrice = position.slPrice;

  // Optional Trailing SL: once option gains +50% of SL distance (or +10 pts), trail SL upward keeping original SL distance
  if (config.trailingSlEnabled && config.slPoints > 0) {
    const candidateSl = Number((peakLtp - config.slPoints).toFixed(2));
    if (peakLtp - position.entryLtp >= Math.min(10, config.slPoints * 0.5) && candidateSl > slPrice) {
      slPrice = candidateSl;
    }
  }

  // 1) Hard Time Square-Off (default 15:15 IST)
  if (hmToMinutes(currentTimeHmIst) >= hmToMinutes(config.squareOffHm)) {
    return {
      shouldExit: true,
      reason: `Auto Square-Off (${config.squareOffHm} IST)`,
      updatedSlPrice: slPrice,
      updatedPeakLtp: peakLtp,
    };
  }

  // 2) Hard Stop-Loss / Trailing SL on option premium
  if (safeLtp <= slPrice) {
    return {
      shouldExit: true,
      reason: slPrice > position.entryLtp ? `Trailing SL Hit (₹${slPrice.toFixed(2)})` : `Hard SL Hit (₹${slPrice.toFixed(2)})`,
      updatedSlPrice: slPrice,
      updatedPeakLtp: peakLtp,
    };
  }

  // 3) Target Hit on option premium
  if (config.targetPoints > 0 && safeLtp >= position.targetPrice) {
    return {
      shouldExit: true,
      reason: `Target Hit (+${config.targetPoints} pts @ ₹${position.targetPrice.toFixed(2)})`,
      updatedSlPrice: slPrice,
      updatedPeakLtp: peakLtp,
    };
  }

  // 4) Primary Trend Reversal: SuperTrend(12, 1) flips opposite on closed 5m candle
  const st12Dir = latestIndicator?.st12_1Dir ?? null;
  if (
    (position.signalType === 'CE' && st12Dir === -1) ||
    (position.signalType === 'PE' && st12Dir === 1)
  ) {
    return {
      shouldExit: true,
      reason: `ST(12,1) Reversal (${position.signalType === 'CE' ? 'turned BEARISH' : 'turned BULLISH'})`,
      updatedSlPrice: slPrice,
      updatedPeakLtp: peakLtp,
    };
  }

  return {
    shouldExit: false,
    reason: null,
    updatedSlPrice: slPrice,
    updatedPeakLtp: peakLtp,
  };
}
