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
export type NiftyTimeframe = '5m' | '15m';

export interface NiftyMarketPayload {
  ok: boolean;
  timeframe?: NiftyTimeframe;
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

export interface NiftyBreadthStock {
  symbol: string;
  ltp: number;
  prevClose: number;
  changePct: number;
}

export interface NiftyBreadthPayload {
  ok: boolean;
  source: 'fyers' | 'yahoo_fallback';
  advances: number;
  declines: number;
  unchanged: number;
  total: number;
  ratio: number; // advances / max(1, declines)
  advancePct: number; // 0-100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  ceSupported: boolean;
  peSupported: boolean;
  topGainers: NiftyBreadthStock[];
  topLosers: NiftyBreadthStock[];
  updatedAtIst: string;
}

export interface NiftyAlgoConfig {
  mode: 'paper' | 'live';
  entryOrderMode?: 'AUTO_SL_LIMIT' | 'LIMIT';
  strikeMode: NiftyStrikeMode;
  selectedExpiry: string; // expiry timestamp string or '' for nearest active weekly
  lots: number;
  slPoints: number;
  targetPoints: number;
  trailingSlEnabled: boolean;
  useVolumeFilter: boolean;
  useVwapFilter: boolean;
  useBreadthFilter: boolean; // block CE if declines >= advances, block PE if advances >= declines
  useFuturesProxy: boolean;
  maxTradesPerDay: number;
  maxDailyLossInr: number;
  dailyProfitLockInr: number;
  windowStartHm: string; // default '09:20'
  windowEndHm: string; // default '15:00'
  squareOffHm: string; // default '15:15'
}

export const DEFAULT_NIFTY_CONFIG: NiftyAlgoConfig = {
  mode: 'paper',
  entryOrderMode: 'AUTO_SL_LIMIT',
  strikeMode: 'ATM+1',
  selectedExpiry: '',
  lots: 1,
  slPoints: 20,
  targetPoints: 40,
  trailingSlEnabled: true,
  useVolumeFilter: true,
  useVwapFilter: true,
  useBreadthFilter: true,
  useFuturesProxy: false,
  maxTradesPerDay: 3,
  maxDailyLossInr: 2600,
  dailyProfitLockInr: 5200,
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

export interface NiftyArmedSetup {
  side: 'CE' | 'PE';
  dateStr: string;
  candleTime: string;
  triggerPrice: number; // armed candle high for CE, armed candle low for PE
  candleHigh: number;
  candleLow: number;
  candleClose: number;
  rsi4: number;
  rsiWma21: number;
  triggerKind: 'simultaneous_cross' | 'st_confirm_after_cross';
  reason: string;
}

export interface NiftySignalEvaluation {
  signal: 'BUY_CE' | 'BUY_PE' | 'NONE';
  signalStatus: 'IDLE' | 'ARMED_CE' | 'ARMED_PE' | 'BUY_CE' | 'BUY_PE';
  candleTime: string;
  armedSetup: NiftyArmedSetup | null;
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
 * Evaluate the latest closed 5-minute candle using the two-step Dual-SuperTrend Armed Breakout rule:
 * 1) ARM CE: RSI(4)/WMA(21) cross above AND Both ST(12,1) & ST(14,2) are GREEN on a closed 5m candle
 *    (either on the same bar or ST turning both GREEN within 5 bars of the cross while RSI > WMA).
 *    Entry level = Armed candle HIGH.
 * 2) BUY CE: Subsequent closed bar breaks ABOVE armed candle HIGH (or live spot LTP breaks above it)
 *    while Both ST stay GREEN. Disarms immediately if either ST turns RED.
 * Exact mirror for BUY PE (RSI cross below + Both ST RED -> buy below armed candle LOW).
 */
export function evaluateLatestNiftyCandle(
  points: NiftyIndicatorPoint[],
  config: NiftyAlgoConfig,
  hasActivePosition: boolean,
  tradesToday: number,
  liveSpotLtp?: number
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
      signalStatus: 'IDLE',
      candleTime: points.at(-1)?.candle.timeHm ?? '—',
      armedSetup: null,
      checks: emptyChecks,
      reason: `Warming up indicators (${points.length}/30 candles available; need ≥200 for full stabilization).`,
    };
  }

  const curr = points[points.length - 1];
  const prev = points[points.length - 2];
  const c = curr.candle;
  const sessionDate = c.dateStr;
  const candleMin = hmToMinutes(c.timeHm);
  const startMin = hmToMinutes(config.windowStartHm);
  const endMin = hmToMinutes(config.windowEndHm);
  const inWindow = candleMin >= startMin && candleMin <= endMin;

  const hasAnyVolume = points.slice(-60).some((p) => p.candle.volume > 0);
  const vwapAvailable = curr.vwap !== null && curr.vwap > 0;
  const bullVwapOk = !config.useVwapFilter || !vwapAvailable || c.close > curr.vwap!;
  const bearVwapOk = !config.useVwapFilter || !vwapAvailable || c.close < curr.vwap!;
  const volAvailable = curr.volSma20 !== null && curr.volSma20 > 0 && c.volume > 0;
  const volOk = !config.useVolumeFilter || !hasAnyVolume || (volAvailable && c.volume > curr.volSma20!);

  const hasRsiCurr =
    curr.rsi4 !== null &&
    curr.rsiWma21 !== null &&
    prev.rsi4 !== null &&
    prev.rsiWma21 !== null;
  const rsiMomentumUp = hasRsiCurr ? curr.rsi4! > prev.rsi4! : false;
  const rsiMomentumDown = hasRsiCurr ? curr.rsi4! < prev.rsi4! : false;
  const freshCrossUp = hasRsiCurr
    ? prev.rsi4! <= prev.rsiWma21! && curr.rsi4! > curr.rsiWma21!
    : false;
  const freshCrossDown = hasRsiCurr
    ? prev.rsi4! >= prev.rsiWma21! && curr.rsi4! < curr.rsiWma21!
    : false;
  const rsiBullOk = hasRsiCurr ? curr.rsi4! > curr.rsiWma21! : false;
  const rsiBearOk = hasRsiCurr ? curr.rsi4! < curr.rsiWma21! : false;

  const st12 = curr.st12_1Dir;
  const st14 = curr.st14_2Dir;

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
      signalStatus: 'IDLE',
      candleTime: c.timeHm,
      armedSetup: null,
      checks,
      reason: 'Active NIFTY trade already open — managing exit rules only.',
    };
  }
  if (tradesToday >= config.maxTradesPerDay) {
    return {
      signal: 'NONE',
      signalStatus: 'IDLE',
      candleTime: c.timeHm,
      armedSetup: null,
      checks,
      reason: `Max trades/day reached (${tradesToday}/${config.maxTradesPerDay}).`,
    };
  }
  if (!inWindow) {
    return {
      signal: 'NONE',
      signalStatus: 'IDLE',
      candleTime: c.timeHm,
      armedSetup: null,
      checks,
      reason: `Outside trading window (${config.windowStartHm}–${config.windowEndHm} IST).`,
    };
  }

  // Walk current trading session chronologically to track the exact armed candle & breakout trigger
  let armed: NiftyArmedSetup | null = null;
  let lastTrigger: { side: 'CE' | 'PE'; armed: NiftyArmedSetup; barIndex: number } | null = null;
  let recentCrossUpIdx = -1;
  let recentCrossDownIdx = -1;

  for (let i = Math.max(1, 25); i < points.length; i++) {
    const p = points[i];
    const pp = points[i - 1];
    const bar = p.candle;
    if (bar.dateStr !== sessionDate) continue;

    const barMin = hmToMinutes(bar.timeHm);
    const hasRsi =
      p.rsi4 !== null && p.rsiWma21 !== null && pp.rsi4 !== null && pp.rsiWma21 !== null;
    if (!hasRsi) continue;

    const crossUp = pp.rsi4! <= pp.rsiWma21! && p.rsi4! > p.rsiWma21!;
    const crossDown = pp.rsi4! >= pp.rsiWma21! && p.rsi4! < p.rsiWma21!;
    if (crossUp) recentCrossUpIdx = i;
    if (crossDown) recentCrossDownIdx = i;

    const bothGreen = p.st12_1Dir === 1 && p.st14_2Dir === 1;
    const bothRed = p.st12_1Dir === -1 && p.st14_2Dir === -1;
    const prevBothGreen = pp.st12_1Dir === 1 && pp.st14_2Dir === 1;
    const prevBothRed = pp.st12_1Dir === -1 && pp.st14_2Dir === -1;
    const turnedBothGreen = bothGreen && !prevBothGreen;
    const turnedBothRed = bothRed && !prevBothRed;

    // 1) Check breakout / invalidation of existing armed candle first
    if (armed) {
      if (armed.side === 'CE') {
        if (!bothGreen) {
          armed = null;
        } else if (bar.high > armed.candleHigh) {
          lastTrigger = { side: 'CE', armed, barIndex: i };
          armed = null;
        }
      } else {
        if (!bothRed) {
          armed = null;
        } else if (bar.low < armed.candleLow) {
          lastTrigger = { side: 'PE', armed, barIndex: i };
          armed = null;
        }
      }
    }

    if (barMin < startMin || barMin > endMin) continue;

    // 2) Check whether this closed candle arms a fresh CE / PE setup
    const barVwapAvail = p.vwap !== null && p.vwap > 0;
    const barBullVwap = !config.useVwapFilter || !barVwapAvail || bar.close > p.vwap!;
    const barBearVwap = !config.useVwapFilter || !barVwapAvail || bar.close < p.vwap!;
    const barVolAvail = p.volSma20 !== null && p.volSma20 > 0 && bar.volume > 0;
    const barVolOk = !config.useVolumeFilter || !hasAnyVolume || (barVolAvail && bar.volume > p.volSma20!);

    const hasRecentCrossUp =
      crossUp || (recentCrossUpIdx >= 0 && i - recentCrossUpIdx <= 8 && p.rsi4! > p.rsiWma21!);
    const hasRecentCrossDown =
      crossDown || (recentCrossDownIdx >= 0 && i - recentCrossDownIdx <= 8 && p.rsi4! < p.rsiWma21!);

    if (bothGreen && barBullVwap && barVolOk && (crossUp || (turnedBothGreen && hasRecentCrossUp))) {
      const kind = crossUp ? 'simultaneous_cross' : 'st_confirm_after_cross';
      const volNote = config.useVolumeFilter && !hasAnyVolume ? ' · Vol auto-bypassed (0 vol feed)' : '';
      armed = {
        side: 'CE',
        dateStr: bar.dateStr,
        candleTime: bar.timeHm,
        triggerPrice: bar.high,
        candleHigh: bar.high,
        candleLow: bar.low,
        candleClose: bar.close,
        rsi4: p.rsi4!,
        rsiWma21: p.rsiWma21!,
        triggerKind: kind,
        reason: `ARMED ${config.strikeMode} CE (bar ${bar.timeHm}): ${kind === 'simultaneous_cross' ? 'RSI(4) crossed above WMA(21) with' : 'Both ST turned GREEN after RSI(4)/WMA(21) cross —'} ST(12,1) & ST(14,2) GREEN · Buy above high ₹${bar.high.toFixed(2)}${volNote}.`,
      };
    } else if (bothRed && barBearVwap && barVolOk && (crossDown || (turnedBothRed && hasRecentCrossDown))) {
      const kind = crossDown ? 'simultaneous_cross' : 'st_confirm_after_cross';
      const volNote = config.useVolumeFilter && !hasAnyVolume ? ' · Vol auto-bypassed (0 vol feed)' : '';
      armed = {
        side: 'PE',
        dateStr: bar.dateStr,
        candleTime: bar.timeHm,
        triggerPrice: bar.low,
        candleHigh: bar.high,
        candleLow: bar.low,
        candleClose: bar.close,
        rsi4: p.rsi4!,
        rsiWma21: p.rsiWma21!,
        triggerKind: kind,
        reason: `ARMED ${config.strikeMode} PE (bar ${bar.timeHm}): ${kind === 'simultaneous_cross' ? 'RSI(4) crossed below WMA(21) with' : 'Both ST turned RED after RSI(4)/WMA(21) cross —'} ST(12,1) & ST(14,2) RED · Buy below low ₹${bar.low.toFixed(2)}${volNote}.`,
      };
    }
  }

  const lastIdx = points.length - 1;

  // Triggered on the latest closed bar!
  if (lastTrigger && lastTrigger.barIndex === lastIdx) {
    const isCe = lastTrigger.side === 'CE';
    return {
      signal: isCe ? 'BUY_CE' : 'BUY_PE',
      signalStatus: isCe ? 'BUY_CE' : 'BUY_PE',
      candleTime: c.timeHm,
      armedSetup: lastTrigger.armed,
      checks,
      reason: `BUY ${config.strikeMode} ${lastTrigger.side}: ${isCe ? 'Broke ABOVE' : 'Broke BELOW'} armed bar ${lastTrigger.armed.candleTime} ${isCe ? 'high' : 'low'} ₹${lastTrigger.armed.triggerPrice.toFixed(2)} (bar ${c.timeHm} ${isCe ? 'high' : 'low'} ₹${(isCe ? c.high : c.low).toFixed(2)}) with Both ST ${isCe ? 'GREEN' : 'RED'}.`,
    };
  }

  // Triggered live if current spot LTP already crossed the active armed candle high/low!
  if (armed && liveSpotLtp && liveSpotLtp > 0) {
    const bothGreenNow = st12 === 1 && st14 === 1;
    const bothRedNow = st12 === -1 && st14 === -1;
    if (armed.side === 'CE' && bothGreenNow && liveSpotLtp > armed.candleHigh) {
      return {
        signal: 'BUY_CE',
        signalStatus: 'BUY_CE',
        candleTime: c.timeHm,
        armedSetup: armed,
        checks,
        reason: `BUY ${config.strikeMode} CE: Live spot ₹${liveSpotLtp.toFixed(2)} broke ABOVE armed bar ${armed.candleTime} high ₹${armed.candleHigh.toFixed(2)} (Both ST GREEN).`,
      };
    }
    if (armed.side === 'PE' && bothRedNow && liveSpotLtp < armed.candleLow) {
      return {
        signal: 'BUY_PE',
        signalStatus: 'BUY_PE',
        candleTime: c.timeHm,
        armedSetup: armed,
        checks,
        reason: `BUY ${config.strikeMode} PE: Live spot ₹${liveSpotLtp.toFixed(2)} broke BELOW armed bar ${armed.candleTime} low ₹${armed.candleLow.toFixed(2)} (Both ST RED).`,
      };
    }
  }

  // Currently armed and waiting for breakout above armed high (CE) / below armed low (PE)
  if (armed) {
    return {
      signal: 'NONE',
      signalStatus: armed.side === 'CE' ? 'ARMED_CE' : 'ARMED_PE',
      candleTime: c.timeHm,
      armedSetup: armed,
      checks,
      reason: armed.reason,
    };
  }

  // Otherwise explain cleanly why the latest closed bar is waiting
  const reasons: string[] = [];
  if (st12 === 1 && st14 === 1) {
    if (!bullVwapOk) reasons.push('Close ≤ VWAP');
    if (!volOk) reasons.push('Vol ≤ 20 SMA');
    if (!freshCrossUp) reasons.push('Waiting for fresh RSI(4) cross above WMA(21)');
  } else if (st12 === -1 && st14 === -1) {
    if (!bearVwapOk) reasons.push('Close ≥ VWAP');
    if (!volOk) reasons.push('Vol ≤ 20 SMA');
    if (!freshCrossDown) reasons.push('Waiting for fresh RSI(4) cross below WMA(21)');
  } else {
    reasons.push(`ST mismatch — ST(12,1) ${st12 === 1 ? 'GREEN' : 'RED'}, ST(14,2) ${st14 === 1 ? 'GREEN' : 'RED'}`);
  }

  return {
    signal: 'NONE',
    signalStatus: 'IDLE',
    candleTime: c.timeHm,
    armedSetup: null,
    checks,
    reason: `Waiting: ${reasons.join(' · ')}.`,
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

export interface NiftyTriggerAlertItem {
  id: string;
  status: 'ARMED' | 'TRIGGERED' | 'DISARMED';
  side: 'CE' | 'PE';
  candleTime: string;
  armedCandleTime: string;
  spotTrigger: number;
  spotPrice: number;
  strike: number;
  optionSymbol: string;
  lots: number;
  lotSize: number;
  qty: number;
  entryPremium: number;
  isEstimatedPremium: boolean;
  capitalRequired: number;
  slPremium: number;
  maxLossAmount: number;
  slPct: number;
  targetPremium: number;
  profitAmount: number;
  targetPct: number;
  riskReward: string;
  isLiveBreakout?: boolean;
  reason: string;
}

export interface NiftyFyersOrderFeedItem {
  id: string;
  brokerOrderId: string;
  mode: 'live' | 'paper';
  orderType: 'LIMIT' | 'STOP_LIMIT' | 'MARKET';
  side: 'BUY' | 'SELL';
  signalType: 'CE' | 'PE';
  optionSymbol: string;
  strike: number;
  qty: number;
  lots: number;
  stopPrice?: number;
  limitPrice: number;
  fillPrice: number;
  slippagePts: number;
  spotTrigger?: number;
  slPrice: number;
  targetPrice: number;
  capitalRequired: number;
  status: 'SUBMITTED' | 'FILLED' | 'REJECTED' | 'SIMULATED';
  submittedAtIst: string;
  candleTime: string;
  message: string;
}

export interface NiftySessionAlertMeta {
  lotSize: number;
  atmStrike: number | null;
  ceStrike: number | null;
  peStrike: number | null;
  ceLeg: NiftyOptionChainLeg | null;
  peLeg: NiftyOptionChainLeg | null;
  liveSpotLtp?: number | null;
  /** Optional map of HH:MM -> option close price for the currently loaded option chart side */
  optionChartSide?: 'CE' | 'PE';
  optionChartPricesByTime?: Record<string, number>;
  optionChartIsLive?: boolean;
}

function estimatedWeeklyOptionPremium(strikeMode: NiftyStrikeMode): number {
  if (strikeMode === 'ATM') return 145;
  if (strikeMode === 'ITM-1') return 175;
  return 118; // ATM+1 default
}

function approxOptionDelta(strikeMode: NiftyStrikeMode): number {
  if (strikeMode === 'ITM-1') return 0.62;
  if (strikeMode === 'ATM') return 0.5;
  return 0.44; // ATM+1
}

function roundTickLocal(val: number): number {
  return Math.round(Math.max(0.05, val) * 20) / 20;
}

function computeAlertTradePlan(
  side: 'CE' | 'PE',
  spotPrice: number,
  candleTime: string,
  config: NiftyAlgoConfig,
  meta: NiftySessionAlertMeta
) {
  const lotSize = Math.max(1, meta.lotSize || 65);
  const lots = Math.max(1, config.lots || 1);
  const qty = lots * lotSize;

  const baseAtm = meta.atmStrike ?? Math.round(spotPrice / 50) * 50;
  const fallbackStrike =
    config.strikeMode === 'ATM+1'
      ? side === 'CE'
        ? baseAtm + 50
        : baseAtm - 50
      : config.strikeMode === 'ITM-1'
        ? side === 'CE'
          ? baseAtm - 50
          : baseAtm + 50
        : baseAtm;

  const strike =
    (side === 'CE' ? meta.ceStrike : meta.peStrike) ?? fallbackStrike;
  const leg = side === 'CE' ? meta.ceLeg : meta.peLeg;
  const liveLegLtp = leg && leg.ltp > 0 ? leg.ltp : 0;
  const refSpot =
    meta.liveSpotLtp && meta.liveSpotLtp > 0 ? meta.liveSpotLtp : spotPrice;

  // 1) If we have an exact option candle price for this side & timestamp, use it directly
  const candleOptPrice =
    meta.optionChartSide === side && meta.optionChartPricesByTime
      ? meta.optionChartPricesByTime[candleTime]
      : undefined;

  let entryPremium: number;
  let isEstimatedPremium: boolean;
  if (candleOptPrice && candleOptPrice > 0) {
    entryPremium = roundTickLocal(candleOptPrice);
    isEstimatedPremium = !meta.optionChartIsLive;
  } else {
    // 2) Project the option premium at this alert's spot level using directional delta
    const anchorPrem =
      liveLegLtp > 0 ? liveLegLtp : estimatedWeeklyOptionPremium(config.strikeMode);
    const delta = approxOptionDelta(config.strikeMode);
    const spotDiff = spotPrice - refSpot;
    const projected = side === 'CE' ? anchorPrem + spotDiff * delta : anchorPrem - spotDiff * delta;
    entryPremium = roundTickLocal(Math.max(5, projected));
    isEstimatedPremium = true;
  }

  const optionSymbol = leg?.symbol || `NIFTY ${strike} ${side} (${config.strikeMode})`;

  const capitalRequired = Number((entryPremium * qty).toFixed(2));
  const slPts = Math.max(0, config.slPoints || 0);
  const tgtPts = Math.max(0, config.targetPoints || 0);
  const slPremium = Number(Math.max(0.05, entryPremium - slPts).toFixed(2));
  const actualSlPts = Math.max(0, entryPremium - slPremium);
  const maxLossAmount = Number((actualSlPts * qty).toFixed(2));
  const slPct = capitalRequired > 0 ? Number(((maxLossAmount / capitalRequired) * 100).toFixed(2)) : 0;
  const targetPremium = Number((entryPremium + tgtPts).toFixed(2));
  const profitAmount = Number((tgtPts * qty).toFixed(2));
  const targetPct = capitalRequired > 0 ? Number(((profitAmount / capitalRequired) * 100).toFixed(2)) : 0;
  const riskReward = actualSlPts > 0 ? `1:${(tgtPts / actualSlPts).toFixed(1)}` : '—';

  return {
    strike,
    optionSymbol,
    lots,
    lotSize,
    qty,
    entryPremium,
    isEstimatedPremium,
    capitalRequired,
    slPremium,
    maxLossAmount,
    slPct,
    targetPremium,
    profitAmount,
    targetPct,
    riskReward,
  };
}

/**
 * Collect every ARMED / TRIGGERED / DISARMED CE & PE setup from the latest trading session
 * using the exact same two-step RSI(4)/WMA(21) cross + Both ST Green/Red breakout logic,
 * enriched with exact Capital Required, Stop Loss (₹ and %), Target Profit (₹ and %), and R:R.
 * Returns items sorted newest-first.
 */
export function collectNiftySessionAlerts(
  points: NiftyIndicatorPoint[],
  config: NiftyAlgoConfig,
  meta: NiftySessionAlertMeta
): NiftyTriggerAlertItem[] {
  if (points.length < 30) return [];

  const latest = points[points.length - 1];
  const sessionDate = latest.candle.dateStr;
  const startMin = hmToMinutes(config.windowStartHm);
  const endMin = hmToMinutes(config.windowEndHm);
  const hasAnyVolume = points.slice(-60).some((p) => p.candle.volume > 0);

  const items: NiftyTriggerAlertItem[] = [];
  let armed: NiftyArmedSetup | null = null;
  let recentCrossUpIdx = -1;
  let recentCrossDownIdx = -1;

  for (let i = Math.max(1, 25); i < points.length; i++) {
    const p = points[i];
    const pp = points[i - 1];
    const bar = p.candle;
    if (bar.dateStr !== sessionDate) continue;

    const barMin = hmToMinutes(bar.timeHm);
    const hasRsi =
      p.rsi4 !== null && p.rsiWma21 !== null && pp.rsi4 !== null && pp.rsiWma21 !== null;
    if (!hasRsi) continue;

    const crossUp = pp.rsi4! <= pp.rsiWma21! && p.rsi4! > p.rsiWma21!;
    const crossDown = pp.rsi4! >= pp.rsiWma21! && p.rsi4! < p.rsiWma21!;
    if (crossUp) recentCrossUpIdx = i;
    if (crossDown) recentCrossDownIdx = i;

    const bothGreen = p.st12_1Dir === 1 && p.st14_2Dir === 1;
    const bothRed = p.st12_1Dir === -1 && p.st14_2Dir === -1;
    const prevBothGreen = pp.st12_1Dir === 1 && pp.st14_2Dir === 1;
    const prevBothRed = pp.st12_1Dir === -1 && pp.st14_2Dir === -1;
    const turnedBothGreen = bothGreen && !prevBothGreen;
    const turnedBothRed = bothRed && !prevBothRed;

    // 1) Check breakout or invalidation of existing armed setup first
    if (armed) {
      if (armed.side === 'CE') {
        if (!bothGreen) {
          const plan = computeAlertTradePlan('CE', bar.close, bar.timeHm, config, meta);
          items.push({
            id: `DISARM-CE-${bar.timeHm}-${armed.candleTime}`,
            status: 'DISARMED',
            side: 'CE',
            candleTime: bar.timeHm,
            armedCandleTime: armed.candleTime,
            spotTrigger: armed.candleHigh,
            spotPrice: bar.close,
            ...plan,
            reason: `Disarmed CE setup from ${armed.candleTime} (ST flipped off all-Green before breaking ₹${armed.candleHigh.toFixed(2)}).`,
          });
          armed = null;
        } else if (bar.high > armed.candleHigh) {
          const plan = computeAlertTradePlan('CE', bar.high, bar.timeHm, config, meta);
          items.push({
            id: `TRIG-CE-${bar.timeHm}-${armed.candleTime}`,
            status: 'TRIGGERED',
            side: 'CE',
            candleTime: bar.timeHm,
            armedCandleTime: armed.candleTime,
            spotTrigger: armed.candleHigh,
            spotPrice: bar.high,
            ...plan,
            reason: `BUY ${config.strikeMode} CE: Broke ABOVE armed bar ${armed.candleTime} high ₹${armed.candleHigh.toFixed(2)} (bar high ₹${bar.high.toFixed(2)}) with Both ST GREEN.`,
          });
          armed = null;
        }
      } else {
        if (!bothRed) {
          const plan = computeAlertTradePlan('PE', bar.close, bar.timeHm, config, meta);
          items.push({
            id: `DISARM-PE-${bar.timeHm}-${armed.candleTime}`,
            status: 'DISARMED',
            side: 'PE',
            candleTime: bar.timeHm,
            armedCandleTime: armed.candleTime,
            spotTrigger: armed.candleLow,
            spotPrice: bar.close,
            ...plan,
            reason: `Disarmed PE setup from ${armed.candleTime} (ST flipped off all-Red before breaking ₹${armed.candleLow.toFixed(2)}).`,
          });
          armed = null;
        } else if (bar.low < armed.candleLow) {
          const plan = computeAlertTradePlan('PE', bar.low, bar.timeHm, config, meta);
          items.push({
            id: `TRIG-PE-${bar.timeHm}-${armed.candleTime}`,
            status: 'TRIGGERED',
            side: 'PE',
            candleTime: bar.timeHm,
            armedCandleTime: armed.candleTime,
            spotTrigger: armed.candleLow,
            spotPrice: bar.low,
            ...plan,
            reason: `BUY ${config.strikeMode} PE: Broke BELOW armed bar ${armed.candleTime} low ₹${armed.candleLow.toFixed(2)} (bar low ₹${bar.low.toFixed(2)}) with Both ST RED.`,
          });
          armed = null;
        }
      }
    }

    if (barMin < startMin || barMin > endMin) continue;

    // 2) Check whether this closed candle arms a fresh CE / PE setup
    const barVwapAvail = p.vwap !== null && p.vwap > 0;
    const barBullVwap = !config.useVwapFilter || !barVwapAvail || bar.close > p.vwap!;
    const barBearVwap = !config.useVwapFilter || !barVwapAvail || bar.close < p.vwap!;
    const barVolAvail = p.volSma20 !== null && p.volSma20 > 0 && bar.volume > 0;
    const barVolOk = !config.useVolumeFilter || !hasAnyVolume || (barVolAvail && bar.volume > p.volSma20!);

    const hasRecentCrossUp =
      crossUp || (recentCrossUpIdx >= 0 && i - recentCrossUpIdx <= 8 && p.rsi4! > p.rsiWma21!);
    const hasRecentCrossDown =
      crossDown || (recentCrossDownIdx >= 0 && i - recentCrossDownIdx <= 8 && p.rsi4! < p.rsiWma21!);

    if (bothGreen && barBullVwap && barVolOk && (crossUp || (turnedBothGreen && hasRecentCrossUp))) {
      const kind = crossUp ? 'simultaneous_cross' : 'st_confirm_after_cross';
      armed = {
        side: 'CE',
        dateStr: bar.dateStr,
        candleTime: bar.timeHm,
        triggerPrice: bar.high,
        candleHigh: bar.high,
        candleLow: bar.low,
        candleClose: bar.close,
        rsi4: p.rsi4!,
        rsiWma21: p.rsiWma21!,
        triggerKind: kind,
        reason: `ARMED ${config.strikeMode} CE: ${kind === 'simultaneous_cross' ? 'RSI(4) crossed above WMA(21) with' : 'Both ST turned GREEN after RSI(4)/WMA(21) cross —'} ST(12,1) & ST(14,2) GREEN · Buy above ₹${bar.high.toFixed(2)}.`,
      };
      const plan = computeAlertTradePlan('CE', bar.close, bar.timeHm, config, meta);
      items.push({
        id: `ARM-CE-${bar.timeHm}`,
        status: 'ARMED',
        side: 'CE',
        candleTime: bar.timeHm,
        armedCandleTime: bar.timeHm,
        spotTrigger: bar.high,
        spotPrice: bar.close,
        ...plan,
        reason: armed.reason,
      });
    } else if (bothRed && barBearVwap && barVolOk && (crossDown || (turnedBothRed && hasRecentCrossDown))) {
      const kind = crossDown ? 'simultaneous_cross' : 'st_confirm_after_cross';
      armed = {
        side: 'PE',
        dateStr: bar.dateStr,
        candleTime: bar.timeHm,
        triggerPrice: bar.low,
        candleHigh: bar.high,
        candleLow: bar.low,
        candleClose: bar.close,
        rsi4: p.rsi4!,
        rsiWma21: p.rsiWma21!,
        triggerKind: kind,
        reason: `ARMED ${config.strikeMode} PE: ${kind === 'simultaneous_cross' ? 'RSI(4) crossed below WMA(21) with' : 'Both ST turned RED after RSI(4)/WMA(21) cross —'} ST(12,1) & ST(14,2) RED · Buy below ₹${bar.low.toFixed(2)}.`,
      };
      const plan = computeAlertTradePlan('PE', bar.close, bar.timeHm, config, meta);
      items.push({
        id: `ARM-PE-${bar.timeHm}`,
        status: 'ARMED',
        side: 'PE',
        candleTime: bar.timeHm,
        armedCandleTime: bar.timeHm,
        spotTrigger: bar.low,
        spotPrice: bar.close,
        ...plan,
        reason: armed.reason,
      });
    }
  }

  // Live spot LTP breakout check on an active armed setup
  const liveSpot = meta.liveSpotLtp && meta.liveSpotLtp > 0 ? meta.liveSpotLtp : 0;
  if (armed && liveSpot > 0) {
    const bothGreenNow = latest.st12_1Dir === 1 && latest.st14_2Dir === 1;
    const bothRedNow = latest.st12_1Dir === -1 && latest.st14_2Dir === -1;
    if (armed.side === 'CE' && bothGreenNow && liveSpot > armed.candleHigh) {
      const plan = computeAlertTradePlan('CE', liveSpot, latest.candle.timeHm, config, meta);
      items.push({
        id: `LIVE-TRIG-CE-${armed.candleTime}`,
        status: 'TRIGGERED',
        side: 'CE',
        candleTime: latest.candle.timeHm,
        armedCandleTime: armed.candleTime,
        spotTrigger: armed.candleHigh,
        spotPrice: liveSpot,
        isLiveBreakout: true,
        ...plan,
        reason: `BUY ${config.strikeMode} CE: Live spot ₹${liveSpot.toFixed(2)} broke ABOVE armed bar ${armed.candleTime} high ₹${armed.candleHigh.toFixed(2)} (Both ST GREEN).`,
      });
    } else if (armed.side === 'PE' && bothRedNow && liveSpot < armed.candleLow) {
      const plan = computeAlertTradePlan('PE', liveSpot, latest.candle.timeHm, config, meta);
      items.push({
        id: `LIVE-TRIG-PE-${armed.candleTime}`,
        status: 'TRIGGERED',
        side: 'PE',
        candleTime: latest.candle.timeHm,
        armedCandleTime: armed.candleTime,
        spotTrigger: armed.candleLow,
        spotPrice: liveSpot,
        isLiveBreakout: true,
        ...plan,
        reason: `BUY ${config.strikeMode} PE: Live spot ₹${liveSpot.toFixed(2)} broke BELOW armed bar ${armed.candleTime} low ₹${armed.candleLow.toFixed(2)} (Both ST RED).`,
      });
    }
  }

  return items.reverse();
}

