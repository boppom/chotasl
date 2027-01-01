// Pure TypeScript 1-Year Month-Wise Backtester for NIFTY 50 Dual-SuperTrend (12,1 & 14,2)
// Uses ATM+1 option strike (default: CE = ATM+50, PE = ATM-50) with realistic delta/theta modeling.
import { computeNiftyIndicators, type NiftyCandle } from './niftyIndicators.js';
import type { NiftyStrikeMode } from './niftyScreenerEngine.js';

export interface NiftyBacktestOptions {
  strikeMode: NiftyStrikeMode;
  lotSize: number;
  lots: number;
  slPoints: number;
  targetPoints: number;
  trailingSlEnabled: boolean;
  useVolumeFilter: boolean;
  useVwapFilter: boolean;
  maxTradesPerDay: number;
  windowStartHm: string;
  windowEndHm: string;
  squareOffHm: string;
  includeCharges: boolean;
}

export interface NiftyBacktestTrade {
  id: number;
  date: string;
  monthKey: string;
  side: 'CE' | 'PE';
  strike: number;
  entryTime: string;
  exitTime: string;
  entrySpot: number;
  exitSpot: number;
  entryOptEst: number;
  exitOptEst: number;
  pnlPoints: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  exitReason: string;
}

export interface NiftyBacktestMonthRow {
  monthKey: string; // YYYY-MM
  label: string; // e.g. Jan 2026
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  pnlPoints: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
}

export interface NiftyBacktestEquityPoint {
  date: string;
  cumulativeNetPnl: number;
  drawdown: number;
}

export interface NiftyBacktestReport {
  ok: boolean;
  dataSource: 'fyers_5m_1y' | 'yahoo_60m_1y' | 'yahoo_5m_60d';
  timeframeLabel: string;
  dataNote: string;
  strikeMode: NiftyStrikeMode;
  lotSize: number;
  lots: number;
  qty: number;
  startDate: string;
  endDate: string;
  tradingDays: number;
  totalCandles: number;
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number;
  totalPoints: number;
  grossPnl: number;
  totalCharges: number;
  netPnl: number;
  profitFactor: number | null;
  avgWinAmt: number;
  avgLossAmt: number;
  maxDrawdownAmt: number;
  monthly: NiftyBacktestMonthRow[];
  equityCurve: NiftyBacktestEquityPoint[];
  recentTrades: NiftyBacktestTrade[];
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(':').map((x) => Number.parseInt(x, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function resolveStrike(spot: number, side: 'CE' | 'PE', strikeMode: NiftyStrikeMode): {
  strike: number;
  delta: number;
  basePremium: number;
} {
  const atm = Math.round(spot / 50) * 50;
  if (strikeMode === 'ATM+1') {
    return {
      strike: side === 'CE' ? atm + 50 : atm - 50,
      delta: 0.44, // OTM 1-strike typical weekly delta
      basePremium: 118, // typical NIFTY weekly ATM+1 option premium
    };
  }
  if (strikeMode === 'ITM-1') {
    return {
      strike: side === 'CE' ? atm - 50 : atm + 50,
      delta: 0.58,
      basePremium: 175,
    };
  }
  return {
    strike: atm,
    delta: 0.5,
    basePremium: 145,
  };
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  const mIdx = Number(m) - 1;
  return `${MONTH_NAMES[mIdx] ?? m} ${y}`;
}

/** Realistic NIFTY options intraday brokerage + statutory charges (₹ per round trip) */
function estimateRoundTripCharges(entryOpt: number, exitOpt: number, qty: number): number {
  const brokerage = 40; // ₹20 buy + ₹20 sell
  const buyTurn = entryOpt * qty;
  const sellTurn = exitOpt * qty;
  const stt = sellTurn * 0.001; // 0.1% STT on sell option premium
  const exch = (buyTurn + sellTurn) * 0.00035;
  const gst = (brokerage + exch) * 0.18;
  const stamp = buyTurn * 0.00003;
  return round2(brokerage + stt + exch + gst + stamp);
}

/** Build estimated 5m option candles from spot candles for fallback live option chart preview */
export function buildEstimatedOptionCandles(
  spotCandles: NiftyCandle[],
  side: 'CE' | 'PE',
  strikeMode: NiftyStrikeMode,
  liveAnchorLtp?: number
): NiftyCandle[] {
  if (spotCandles.length === 0) return [];
  const lastClose = spotCandles[spotCandles.length - 1].close;
  const { delta, basePremium } = resolveStrike(lastClose, side, strikeMode);
  const anchorPrem = liveAnchorLtp && liveAnchorLtp > 0 ? liveAnchorLtp : basePremium;
  const sign = side === 'CE' ? 1 : -1;

  return spotCandles.map((c) => {
    const oP = Math.max(2, anchorPrem + (c.open - lastClose) * sign * delta);
    const cP = Math.max(2, anchorPrem + (c.close - lastClose) * sign * delta);
    const hSpot = sign === 1 ? c.high : c.low;
    const lSpot = sign === 1 ? c.low : c.high;
    const hP = Math.max(oP, cP, anchorPrem + (hSpot - lastClose) * sign * delta);
    const lP = Math.max(1, Math.min(oP, cP, anchorPrem + (lSpot - lastClose) * sign * delta));
    return {
      ...c,
      open: round2(oP),
      high: round2(hP),
      low: round2(lP),
      close: round2(cP),
    };
  });
}

export function runNiftyBacktest(
  candles: NiftyCandle[],
  options: NiftyBacktestOptions,
  meta: {
    dataSource: NiftyBacktestReport['dataSource'];
    timeframeLabel: string;
    dataNote: string;
  }
): NiftyBacktestReport {
  const points = computeNiftyIndicators(candles);
  const qty = Math.max(1, options.lots) * Math.max(1, options.lotSize);
  const startMin = hmToMinutes(options.windowStartHm);
  const endMin = hmToMinutes(options.windowEndHm);
  const sqOffMin = hmToMinutes(options.squareOffHm);
  const hasAnyVolume = candles.some((c) => c.volume > 0);
  // Automatically relax Volume/VWAP filter when an index feed contains zero volume so the backtest stays meaningful
  const effVolFilter = options.useVolumeFilter && hasAnyVolume;
  const effVwapFilter = options.useVwapFilter && hasAnyVolume;

  const trades: NiftyBacktestTrade[] = [];
  const tradingDaysSet = new Set<string>();
  const barsPerHour = meta.dataSource === 'yahoo_60m_1y' ? 1 : 12;

  let active: {
    side: 'CE' | 'PE';
    strike: number;
    delta: number;
    entryDate: string;
    entryTime: string;
    entrySpot: number;
    entryOpt: number;
    peakOpt: number;
    slOpt: number;
    targetOpt: number;
    barsHeld: number;
  } | null = null;

  let armed: {
    side: 'CE' | 'PE';
    triggerSpot: number;
    armedTime: string;
  } | null = null;
  let recentCrossUpIdx = -1;
  let recentCrossDownIdx = -1;

  let currentDate = '';
  let tradesToday = 0;

  const closeActive = (exitDate: string, exitTime: string, exitSpot: number, exitOptRaw: number, reason: string) => {
    if (!active) return;
    const exitOpt = round2(Math.max(1, exitOptRaw));
    const pnlPoints = round2(exitOpt - active.entryOpt);
    const grossPnl = round2(pnlPoints * qty);
    const charges = options.includeCharges ? estimateRoundTripCharges(active.entryOpt, exitOpt, qty) : 0;
    const netPnl = round2(grossPnl - charges);
    trades.push({
      id: trades.length + 1,
      date: active.entryDate,
      monthKey: active.entryDate.slice(0, 7),
      side: active.side,
      strike: active.strike,
      entryTime: active.entryTime,
      exitTime: exitDate === active.entryDate ? exitTime : `${exitDate} ${exitTime}`,
      entrySpot: round2(active.entrySpot),
      exitSpot: round2(exitSpot),
      entryOptEst: round2(active.entryOpt),
      exitOptEst: exitOpt,
      pnlPoints,
      grossPnl,
      charges,
      netPnl,
      exitReason: reason,
    });
    active = null;
  };

  for (let i = 35; i < points.length; i++) {
    const curr = points[i];
    const prev = points[i - 1];
    const c = curr.candle;
    tradingDaysSet.add(c.dateStr);

    // Day rollover safety square-off
    if (c.dateStr !== currentDate) {
      if (active) {
        const sign = active.side === 'CE' ? 1 : -1;
        const estExit = active.entryOpt + (prev.candle.close - active.entrySpot) * sign * active.delta;
        closeActive(prev.candle.dateStr, options.squareOffHm, prev.candle.close, estExit, 'Auto Square-Off (Day End)');
      }
      currentDate = c.dateStr;
      tradesToday = 0;
      armed = null;
      recentCrossUpIdx = -1;
      recentCrossDownIdx = -1;
    }

    const barMin = hmToMinutes(c.timeHm);

    // Always track RSI(4)/WMA(21) crosses even while a trade is open so we never miss a fresh ST confirmation
    const hasRsi =
      curr.rsi4 !== null && curr.rsiWma21 !== null && prev.rsi4 !== null && prev.rsiWma21 !== null;
    const crossUp = hasRsi && prev.rsi4! <= prev.rsiWma21! && curr.rsi4! > curr.rsiWma21!;
    const crossDown = hasRsi && prev.rsi4! >= prev.rsiWma21! && curr.rsi4! < curr.rsiWma21!;
    if (crossUp) recentCrossUpIdx = i;
    if (crossDown) recentCrossDownIdx = i;

    // Manage active position exits
    if (active) {
      active.barsHeld += 1;
      const sign = active.side === 'CE' ? 1 : -1;
      // Mild intraday theta decay (~0.45 pts/hour on weekly ATM+1 option)
      const thetaDecay = (active.barsHeld / barsPerHour) * 0.45;
      const favSpot = sign === 1 ? c.high : c.low;
      const advSpot = sign === 1 ? c.low : c.high;

      const closeOpt = active.entryOpt + (c.close - active.entrySpot) * sign * active.delta - thetaDecay;
      const highOpt = active.entryOpt + (favSpot - active.entrySpot) * sign * active.delta - thetaDecay;
      const lowOpt = active.entryOpt + (advSpot - active.entrySpot) * sign * active.delta - thetaDecay;

      if (highOpt > active.peakOpt) {
        active.peakOpt = highOpt;
        if (
          options.trailingSlEnabled &&
          options.slPoints > 0 &&
          active.peakOpt - active.entryOpt >= Math.min(10, options.slPoints * 0.5)
        ) {
          const candSl = active.peakOpt - options.slPoints;
          if (candSl > active.slOpt) active.slOpt = candSl;
        }
      }

      if (lowOpt <= active.slOpt) {
        const label = active.slOpt > active.entryOpt ? 'Trailing SL Hit' : 'Hard SL Hit';
        closeActive(c.dateStr, c.timeHm, advSpot, active.slOpt, label);
        continue;
      }
      if (options.targetPoints > 0 && highOpt >= active.targetOpt) {
        closeActive(c.dateStr, c.timeHm, favSpot, active.targetOpt, 'Target Hit');
        continue;
      }
      if (barMin >= sqOffMin) {
        closeActive(c.dateStr, c.timeHm, c.close, closeOpt, `Auto Square-Off (${options.squareOffHm})`);
        continue;
      }
      if (
        (active.side === 'CE' && curr.st12_1Dir === -1) ||
        (active.side === 'PE' && curr.st12_1Dir === 1)
      ) {
        closeActive(c.dateStr, c.timeHm, c.close, closeOpt, 'ST(12,1) Reversal');
        continue;
      }
      continue;
    }

    // Check two-step armed breakout entry on closed bar
    if (!hasRsi) continue;

    const bothGreen = curr.st12_1Dir === 1 && curr.st14_2Dir === 1;
    const bothRed = curr.st12_1Dir === -1 && curr.st14_2Dir === -1;
    const prevBothGreen = prev.st12_1Dir === 1 && prev.st14_2Dir === 1;
    const prevBothRed = prev.st12_1Dir === -1 && prev.st14_2Dir === -1;
    const turnedBothGreen = bothGreen && !prevBothGreen;
    const turnedBothRed = bothRed && !prevBothRed;

    // 1) Check breakout or invalidation of currently armed candle
    if (armed) {
      if (armed.side === 'CE') {
        if (!bothGreen) {
          armed = null;
        } else if (c.high > armed.triggerSpot && tradesToday < options.maxTradesPerDay && barMin >= startMin && barMin <= endMin) {
          const entrySpot = Math.max(c.open, armed.triggerSpot);
          const { strike, delta, basePremium } = resolveStrike(entrySpot, 'CE', options.strikeMode);
          active = {
            side: 'CE',
            strike,
            delta,
            entryDate: c.dateStr,
            entryTime: c.timeHm,
            entrySpot,
            entryOpt: basePremium,
            peakOpt: basePremium,
            slOpt: Math.max(1, basePremium - options.slPoints),
            targetOpt: basePremium + options.targetPoints,
            barsHeld: 0,
          };
          tradesToday += 1;
          armed = null;
          continue;
        }
      } else {
        if (!bothRed) {
          armed = null;
        } else if (c.low < armed.triggerSpot && tradesToday < options.maxTradesPerDay && barMin >= startMin && barMin <= endMin) {
          const entrySpot = Math.min(c.open, armed.triggerSpot);
          const { strike, delta, basePremium } = resolveStrike(entrySpot, 'PE', options.strikeMode);
          active = {
            side: 'PE',
            strike,
            delta,
            entryDate: c.dateStr,
            entryTime: c.timeHm,
            entrySpot,
            entryOpt: basePremium,
            peakOpt: basePremium,
            slOpt: Math.max(1, basePremium - options.slPoints),
            targetOpt: basePremium + options.targetPoints,
            barsHeld: 0,
          };
          tradesToday += 1;
          armed = null;
          continue;
        }
      }
    }

    if (tradesToday >= options.maxTradesPerDay) continue;
    if (barMin < startMin || barMin > endMin) continue;

    // 2) Arm fresh CE / PE setup on closed candle
    const volOk = !effVolFilter || (curr.volSma20 !== null && c.volume > curr.volSma20);
    const vwapOkBull = !effVwapFilter || (curr.vwap !== null && c.close > curr.vwap);
    const vwapOkBear = !effVwapFilter || (curr.vwap !== null && c.close < curr.vwap);
    const hasRecentCrossUp =
      crossUp || (recentCrossUpIdx >= 0 && i - recentCrossUpIdx <= 8 && curr.rsi4! > curr.rsiWma21!);
    const hasRecentCrossDown =
      crossDown || (recentCrossDownIdx >= 0 && i - recentCrossDownIdx <= 8 && curr.rsi4! < curr.rsiWma21!);

    if (bothGreen && vwapOkBull && volOk && (crossUp || (turnedBothGreen && hasRecentCrossUp))) {
      armed = { side: 'CE', triggerSpot: c.high, armedTime: c.timeHm };
    } else if (bothRed && vwapOkBear && volOk && (crossDown || (turnedBothRed && hasRecentCrossDown))) {
      armed = { side: 'PE', triggerSpot: c.low, armedTime: c.timeHm };
    }
  }

  // Close any residual open trade at last bar
  if (active && points.length > 0) {
    const last = points[points.length - 1].candle;
    const sign = active.side === 'CE' ? 1 : -1;
    const estExit = active.entryOpt + (last.close - active.entrySpot) * sign * active.delta;
    closeActive(last.dateStr, last.timeHm, last.close, estExit, 'End of Backtest');
  }

  // Aggregate month-wise breakdown
  const monthMap = new Map<string, NiftyBacktestMonthRow>();
  let totalPoints = 0;
  let grossPnl = 0;
  let totalCharges = 0;
  let netPnl = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let winSum = 0;
  let lossSum = 0;

  let cum = 0;
  let peakCum = 0;
  let maxDrawdownAmt = 0;
  const equityByDate = new Map<string, { cum: number; dd: number }>();

  for (const t of trades) {
    totalPoints += t.pnlPoints;
    grossPnl += t.grossPnl;
    totalCharges += t.charges;
    netPnl += t.netPnl;
    if (t.netPnl > 0) {
      wins += 1;
      winSum += t.netPnl;
    } else if (t.netPnl < 0) {
      losses += 1;
      lossSum += Math.abs(t.netPnl);
    } else {
      breakeven += 1;
    }

    cum += t.netPnl;
    if (cum > peakCum) peakCum = cum;
    const dd = peakCum - cum;
    if (dd > maxDrawdownAmt) maxDrawdownAmt = dd;
    equityByDate.set(t.date, { cum: round2(cum), dd: round2(dd) });

    const mRow = monthMap.get(t.monthKey) ?? {
      monthKey: t.monthKey,
      label: formatMonthLabel(t.monthKey),
      trades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      pnlPoints: 0,
      grossPnl: 0,
      charges: 0,
      netPnl: 0,
    };
    mRow.trades += 1;
    if (t.netPnl > 0) mRow.wins += 1;
    else if (t.netPnl < 0) mRow.losses += 1;
    mRow.pnlPoints = round2(mRow.pnlPoints + t.pnlPoints);
    mRow.grossPnl = round2(mRow.grossPnl + t.grossPnl);
    mRow.charges = round2(mRow.charges + t.charges);
    mRow.netPnl = round2(mRow.netPnl + t.netPnl);
    monthMap.set(t.monthKey, mRow);
  }

  const monthly = Array.from(monthMap.values())
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
    .map((m) => ({
      ...m,
      winRatePct: m.trades > 0 ? round2((m.wins / m.trades) * 100) : 0,
    }));

  const equityCurve: NiftyBacktestEquityPoint[] = Array.from(equityByDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({ date, cumulativeNetPnl: val.cum, drawdown: val.dd }));

  return {
    ok: true,
    dataSource: meta.dataSource,
    timeframeLabel: meta.timeframeLabel,
    dataNote:
      meta.dataNote +
      (!hasAnyVolume && (options.useVolumeFilter || options.useVwapFilter)
        ? ' Note: Index feed lacks bar volume, so Vol/VWAP filters were auto-relaxed for this historical run.'
        : ''),
    strikeMode: options.strikeMode,
    lotSize: options.lotSize,
    lots: options.lots,
    qty,
    startDate: candles[0]?.dateStr ?? '',
    endDate: candles.at(-1)?.dateStr ?? '',
    tradingDays: tradingDaysSet.size,
    totalCandles: candles.length,
    totalTrades: trades.length,
    wins,
    losses,
    breakeven,
    winRatePct: trades.length > 0 ? round2((wins / trades.length) * 100) : 0,
    totalPoints: round2(totalPoints),
    grossPnl: round2(grossPnl),
    totalCharges: round2(totalCharges),
    netPnl: round2(netPnl),
    profitFactor: lossSum > 0 ? round2(winSum / lossSum) : winSum > 0 ? 99 : null,
    avgWinAmt: wins > 0 ? round2(winSum / wins) : 0,
    avgLossAmt: losses > 0 ? round2(lossSum / losses) : 0,
    maxDrawdownAmt: round2(maxDrawdownAmt),
    monthly,
    equityCurve,
    recentTrades: [...trades].reverse().slice(0, 100),
  };
}
