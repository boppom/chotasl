import type {
  BacktestBreakdownRow,
  BacktestEquityPoint,
  BacktestMonthlyRow,
  BacktestReport,
  BacktestTimeframe,
  BacktestTrade,
  Candle,
  ExitMode,
  MarketBias,
} from '../types/strategy.js';
import { INTRADAY_MARGIN_FACTOR } from './optionPricing.js';

export interface MultiDaySymbolSeries {
  symbol: string;
  segment: 'FNO' | 'CASH';
  sectorName: string;
  days: Map<string, Candle[]>;
}

export interface MultiDayIndexSeries {
  name: string;
  yahooSymbol: string;
  days: Map<string, Candle[]>;
}

export interface BacktestOptions {
  timeframe: BacktestTimeframe;
  riskPerTrade: number;
  triggerBufferPct: number;
  maxMovePct: number;
  maxReentries: number;
  emaPeriod: number;
  exitMode: ExitMode;
  segmentFilter: 'ALL' | 'FNO' | 'CASH';
  includeCharges: boolean;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  const idx = Math.max(0, Math.min(11, Number(m) - 1));
  return `${MONTH_NAMES[idx]} ${String(y).slice(2)}`;
}

// Approximate Indian equity intraday round-trip charges (brokerage + STT + exch + stamp + GST)
function estimateIntradayCharges(entryPrice: number, exitPrice: number, qty: number): number {
  const turnover = (entryPrice + exitPrice) * qty;
  return round2(Math.min(40 + turnover * 0.00018, Math.max(6, turnover * 0.00025)));
}

interface SimDayTrade {
  entryTime: string;
  entryPrice: number;
  exitTime: string;
  exitPrice: number;
  exitReason: string;
  qty: number;
  grossPnl: number;
  slPoints: number;
}

function simulateStockSingleDay(params: {
  candles: Candle[];
  bias: MarketBias;
  isNoiseBar: (c: Candle, index: number) => boolean;
  riskPerTrade: number;
  triggerBufferPct: number;
  maxReentries: number;
  emaPeriod: number;
  exitMode: ExitMode;
  timeExitHm: string;
}): SimDayTrade[] {
  const {
    candles,
    bias,
    isNoiseBar,
    riskPerTrade,
    triggerBufferPct,
    maxReentries,
    emaPeriod,
    exitMode,
    timeExitHm,
  } = params;

  const trades: SimDayTrade[] = [];
  if (candles.length < 3 || (bias !== 'LONG' && bias !== 'SHORT')) return trades;

  const bufFrac = triggerBufferPct / 100;
  const k = 2 / (emaPeriod + 1);
  let ema: number | null = null;
  let runningMinVol = Infinity;
  let attemptsUsed = 0;

  let status: 'WATCHING' | 'PENDING' | 'OPEN' | 'LOCKED' = 'WATCHING';
  let activeSignal: {
    trigger: number;
    sl: number;
    slPoints: number;
    target: number;
    qty: number;
  } | null = null;

  let entryPrice = 0;
  let entryTime = '';
  let currentSL = 0;
  let origSlPoints = 0;
  let target1to2 = 0;
  let qtyInitial = 0;
  let qtyRemaining = 0;
  let bookedHalf = false;
  let tradePnlAccum = 0;
  let emaPendingExitLevel: number | null = null;

  const finalizeTrade = (exitTime: string, exitPrice: number, exitReason: string) => {
    trades.push({
      entryTime,
      entryPrice: round2(entryPrice),
      exitTime,
      exitPrice: round2(exitPrice),
      exitReason,
      qty: qtyInitial,
      grossPnl: round2(tradePnlAccum),
      slPoints: round2(origSlPoints),
    });
    entryPrice = 0;
    qtyInitial = 0;
    qtyRemaining = 0;
    bookedHalf = false;
    tradePnlAccum = 0;
    emaPendingExitLevel = null;
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    ema = ema === null ? c.close : c.close * k + ema * (1 - k);

    const prevMinVol = runningMinVol === Infinity ? null : runningMinVol;
    if (c.volume > 0) {
      runningMinVol = Math.min(runningMinVol, c.volume);
    }

    if (isNoiseBar(c, i) || status === 'LOCKED') continue;

    const candleColor = c.close > c.open ? 'green' : c.close < c.open ? 'red' : 'doji';
    const isOpposite = bias === 'SHORT' ? candleColor === 'green' : candleColor === 'red';
    const isLowestVol = prevMinVol !== null && c.volume > 0 && c.volume < prevMinVol;
    const isLastBar = i === candles.length - 1;

    if (status === 'OPEN') {
      if (
        bookedHalf &&
        (exitMode === 'both' || exitMode === 'ema10') &&
        emaPendingExitLevel !== null
      ) {
        const hitEma =
          bias === 'SHORT' ? c.high > emaPendingExitLevel : c.low < emaPendingExitLevel;
        if (hitEma) {
          const pnlLeg =
            bias === 'SHORT'
              ? (entryPrice - emaPendingExitLevel) * qtyRemaining
              : (emaPendingExitLevel - entryPrice) * qtyRemaining;
          tradePnlAccum += pnlLeg;
          finalizeTrade(c.time, emaPendingExitLevel, `EMA ${emaPeriod} trail`);
          status = 'WATCHING';
          activeSignal = null;
          continue;
        }
      }

      if (qtyRemaining > 0) {
        const hitSl = bias === 'SHORT' ? c.high >= currentSL : c.low <= currentSL;
        if (hitSl) {
          const pnlLeg =
            bias === 'SHORT'
              ? (entryPrice - currentSL) * qtyRemaining
              : (currentSL - entryPrice) * qtyRemaining;
          tradePnlAccum += pnlLeg;
          const wasBooked = bookedHalf;
          finalizeTrade(c.time, currentSL, wasBooked ? 'Cost SL (after 1:2)' : 'Stop Loss');
          activeSignal = null;
          status = !wasBooked && attemptsUsed >= maxReentries ? 'LOCKED' : 'WATCHING';
          if (status === 'LOCKED') continue;
        }
      }

      if (status === 'OPEN' && qtyRemaining > 0 && !bookedHalf) {
        const hitTarget = bias === 'SHORT' ? c.low <= target1to2 : c.high >= target1to2;
        if (hitTarget) {
          const bookQty = Math.max(1, Math.floor(qtyInitial / 2));
          const pnlLeg =
            bias === 'SHORT'
              ? (entryPrice - target1to2) * bookQty
              : (target1to2 - entryPrice) * bookQty;
          tradePnlAccum += pnlLeg;
          qtyRemaining = Math.max(0, qtyInitial - bookQty);
          bookedHalf = true;
          currentSL = entryPrice;
          if (qtyRemaining === 0) {
            finalizeTrade(c.time, target1to2, '1:2 Target');
            status = 'WATCHING';
            activeSignal = null;
            continue;
          }
        }
      }

      if (status === 'OPEN' && qtyRemaining > 0 && bookedHalf && ema !== null) {
        if (bias === 'SHORT' && c.close > ema) emaPendingExitLevel = c.high;
        else if (bias === 'LONG' && c.close < ema) emaPendingExitLevel = c.low;
      }

      if (status === 'OPEN' && qtyRemaining > 0 && (c.time >= timeExitHm || isLastBar)) {
        const pnlLeg =
          bias === 'SHORT'
            ? (entryPrice - c.close) * qtyRemaining
            : (c.close - entryPrice) * qtyRemaining;
        tradePnlAccum += pnlLeg;
        finalizeTrade(c.time, c.close, bookedHalf ? '1:2 + EOD Exit' : 'EOD Exit');
        status = 'LOCKED';
        continue;
      }
    } else if (status === 'PENDING' && activeSignal !== null && !isLastBar) {
      const triggered =
        bias === 'SHORT' ? c.low <= activeSignal.trigger : c.high >= activeSignal.trigger;
      if (triggered) {
        status = 'OPEN';
        attemptsUsed += 1;
        entryPrice = activeSignal.trigger;
        entryTime = c.time;
        currentSL = activeSignal.sl;
        origSlPoints = activeSignal.slPoints;
        target1to2 = activeSignal.target;
        qtyInitial = activeSignal.qty;
        qtyRemaining = activeSignal.qty;
        bookedHalf = false;
        tradePnlAccum = 0;
        emaPendingExitLevel = null;
        continue;
      }
    }

    if (
      !isLastBar &&
      (status === 'WATCHING' || status === 'PENDING') &&
      isOpposite &&
      isLowestVol &&
      attemptsUsed < maxReentries &&
      prevMinVol !== null
    ) {
      const trigger =
        bias === 'SHORT' ? round2(c.low * (1 - bufFrac)) : round2(c.high * (1 + bufFrac));
      const sl = bias === 'SHORT' ? c.high : c.low;
      const slPoints = round2(bias === 'SHORT' ? sl - trigger : trigger - sl);
      if (slPoints > 0) {
        const qty = Math.floor(riskPerTrade / slPoints);
        if (qty > 0) {
          const target = round2(
            bias === 'SHORT' ? trigger - 2 * slPoints : trigger + 2 * slPoints
          );
          activeSignal = { trigger, sl, slPoints, target, qty };
          status = 'PENDING';
        }
      }
    }
  }

  if (status === 'OPEN' && qtyRemaining > 0) {
    const last = candles[candles.length - 1];
    const pnlLeg =
      bias === 'SHORT'
        ? (entryPrice - last.close) * qtyRemaining
        : (last.close - entryPrice) * qtyRemaining;
    tradePnlAccum += pnlLeg;
    finalizeTrade(last.time, last.close, bookedHalf ? '1:2 + EOD Exit' : 'EOD Exit');
  }

  return trades;
}

function buildBreakdown(
  trades: BacktestTrade[],
  keyFn: (t: BacktestTrade) => string,
  includeCharges: boolean
): BacktestBreakdownRow[] {
  const map = new Map<string, BacktestTrade[]>();
  for (const t of trades) {
    const k = keyFn(t);
    const list = map.get(k) ?? [];
    list.push(t);
    map.set(k, list);
  }
  const rows: BacktestBreakdownRow[] = [];
  for (const [label, list] of map.entries()) {
    let wins = 0;
    let losses = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let netSum = 0;
    let grossSum = 0;
    for (const t of list) {
      const p = includeCharges ? t.netPnl : t.grossPnl;
      netSum += p;
      grossSum += t.grossPnl;
      if (p > 0.5) {
        wins += 1;
        grossWins += p;
      } else if (p < -0.5) {
        losses += 1;
        grossLosses += Math.abs(p);
      }
    }
    rows.push({
      label,
      trades: list.length,
      wins,
      losses,
      winRatePct: list.length > 0 ? round2((wins / list.length) * 100) : 0,
      netPnl: round2(netSum),
      grossPnl: round2(grossSum),
      profitFactor: grossLosses > 0 ? round2(grossWins / grossLosses) : grossWins > 0 ? null : 0,
    });
  }
  rows.sort((a, b) => b.netPnl - a.netPnl);
  return rows;
}

export function runHistoricalBacktest(params: {
  sectorSeries: MultiDayIndexSeries[];
  stockSeries: MultiDaySymbolSeries[];
  options: BacktestOptions;
  cached?: boolean;
}): BacktestReport {
  const { sectorSeries, stockSeries, options, cached = false } = params;
  const is5m = options.timeframe === '60d_5m';
  const noise5m = new Set(['09:15', '09:20', '09:25']);

  const dateSet = new Set<string>();
  for (const sec of sectorSeries) {
    for (const d of sec.days.keys()) dateSet.add(d);
  }
  const allDates = Array.from(dateSet).sort();

  const allTrades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];
  const referenceCapital = Math.max(100_000, options.riskPerTrade * 50);

  const prevCloseStock = new Map<string, number>();
  const prevCloseSector = new Map<string, number>();

  let cumNet = 0;
  let cumGross = 0;
  let peakEquity = 0;
  let maxDrawdownAmt = 0;
  let maxDrawdownPct = 0;
  let totalCharges = 0;

  const stocksBySector = new Map<string, MultiDaySymbolSeries[]>();
  for (const st of stockSeries) {
    const arr = stocksBySector.get(st.sectorName) ?? [];
    arr.push(st);
    stocksBySector.set(st.sectorName, arr);
  }

  let simulatedDays = 0;
  let daysWithTrades = 0;

  for (const date of allDates) {
    let adv = 0;
    let dec = 0;

    for (const st of stockSeries) {
      const candles = st.days.get(date);
      const prev = prevCloseStock.get(st.symbol);
      if (!candles || candles.length === 0 || !prev || prev <= 0) continue;
      const refIdx = is5m ? Math.min(2, candles.length - 1) : 0;
      const pct = ((candles[refIdx].close - prev) / prev) * 100;
      if (pct > 0) adv += 1;
      else if (pct < 0) dec += 1;
    }

    const sectorScores: { name: string; changePct: number }[] = [];
    for (const sec of sectorSeries) {
      const candles = sec.days.get(date);
      const prev = prevCloseSector.get(sec.name);
      if (!candles || candles.length === 0 || !prev || prev <= 0) continue;
      const refIdx = is5m ? Math.min(2, candles.length - 1) : 0;
      const pct = ((candles[refIdx].close - prev) / prev) * 100;
      sectorScores.push({ name: sec.name, changePct: pct });
    }

    if (sectorScores.length >= 2 && adv + dec >= 6) {
      simulatedDays += 1;
      const bias: MarketBias = adv > dec ? 'LONG' : 'SHORT';
      sectorScores.sort((a, b) =>
        bias === 'LONG' ? b.changePct - a.changePct : a.changePct - b.changePct
      );
      const top2 = sectorScores.slice(0, 2);

      const seenSym = new Set<string>();
      const dayTrades: BacktestTrade[] = [];

      for (const secPick of top2) {
        const list = stocksBySector.get(secPick.name) ?? [];
        for (const st of list) {
          if (seenSym.has(st.symbol)) continue;
          if (options.segmentFilter !== 'ALL' && st.segment !== options.segmentFilter) continue;
          seenSym.add(st.symbol);

          const candles = st.days.get(date);
          const prev = prevCloseStock.get(st.symbol);
          if (!candles || candles.length < 4 || !prev || prev <= 0) continue;

          const refIdx = is5m ? Math.min(2, candles.length - 1) : 0;
          const openPct = ((candles[refIdx].close - prev) / prev) * 100;
          if (Math.abs(openPct) > options.maxMovePct) continue;

          const simulated = simulateStockSingleDay({
            candles,
            bias,
            isNoiseBar: (c, idx) => (is5m ? noise5m.has(c.time) : idx === 0),
            riskPerTrade: options.riskPerTrade,
            triggerBufferPct: options.triggerBufferPct,
            maxReentries: options.maxReentries,
            emaPeriod: options.emaPeriod,
            exitMode: options.exitMode,
            timeExitHm: '15:15',
          });

          for (const tr of simulated) {
            const marginCap = round2(tr.entryPrice * tr.qty * INTRADAY_MARGIN_FACTOR);
            const chg = estimateIntradayCharges(tr.entryPrice, tr.exitPrice, tr.qty);
            const netPnl = options.includeCharges ? round2(tr.grossPnl - chg) : round2(tr.grossPnl);
            const riskBase = tr.slPoints * tr.qty;
            const rMult = riskBase > 0 ? round2(netPnl / riskBase) : 0;
            const outcome: 'WIN' | 'LOSS' | 'BE' =
              netPnl > 0.5 ? 'WIN' : netPnl < -0.5 ? 'LOSS' : 'BE';
            totalCharges += chg;
            dayTrades.push({
              date,
              ticker: st.symbol,
              segment: st.segment,
              sectorName: secPick.name,
              side: bias,
              entryTime: tr.entryTime,
              entryPrice: tr.entryPrice,
              exitTime: tr.exitTime,
              exitPrice: tr.exitPrice,
              exitReason: tr.exitReason,
              qty: tr.qty,
              capitalMargin: marginCap,
              grossPnl: tr.grossPnl,
              charges: chg,
              netPnl,
              returnPct: marginCap > 0 ? round2((netPnl / marginCap) * 100) : 0,
              rMultiple: rMult,
              outcome,
            });
          }
        }
      }

      if (dayTrades.length > 0) daysWithTrades += 1;
      allTrades.push(...dayTrades);

      const dayGross = round2(dayTrades.reduce((s, t) => s + t.grossPnl, 0));
      const dayNet = round2(dayTrades.reduce((s, t) => s + t.netPnl, 0));
      cumGross = round2(cumGross + dayGross);
      cumNet = round2(cumNet + dayNet);
      if (cumNet > peakEquity) peakEquity = cumNet;
      const dd = round2(peakEquity - cumNet);
      const ddPct = round2((dd / referenceCapital) * 100);
      if (dd > maxDrawdownAmt) maxDrawdownAmt = dd;
      if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

      equityCurve.push({
        date,
        dayPnl: dayNet,
        dayGrossPnl: dayGross,
        cumulativeNetPnl: cumNet,
        cumulativeGrossPnl: cumGross,
        drawdownAmt: dd,
        drawdownPct: ddPct,
        tradesCount: dayTrades.length,
        bias,
        sectors: top2.map((t) => t.name),
      });
    }

    for (const st of stockSeries) {
      const candles = st.days.get(date);
      if (candles && candles.length > 0) {
        prevCloseStock.set(st.symbol, candles[candles.length - 1].close);
      }
    }
    for (const sec of sectorSeries) {
      const candles = sec.days.get(date);
      if (candles && candles.length > 0) {
        prevCloseSector.set(sec.name, candles[candles.length - 1].close);
      }
    }
  }

  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let grossWinSum = 0;
  let grossLossSum = 0;
  let winPnlSum = 0;
  let lossPnlSum = 0;
  let capSum = 0;
  let rSum = 0;
  let curWinStreak = 0;
  let curLossStreak = 0;
  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let bestTrade: BacktestTrade | null = null;
  let worstTrade: BacktestTrade | null = null;

  for (const t of allTrades) {
    const p = t.netPnl;
    capSum += t.capitalMargin;
    rSum += t.rMultiple;
    if (!bestTrade || p > bestTrade.netPnl) bestTrade = t;
    if (!worstTrade || p < worstTrade.netPnl) worstTrade = t;

    if (p > 0.5) {
      wins += 1;
      grossWinSum += p;
      winPnlSum += p;
      curWinStreak += 1;
      curLossStreak = 0;
      if (curWinStreak > longestWinStreak) longestWinStreak = curWinStreak;
    } else if (p < -0.5) {
      losses += 1;
      grossLossSum += Math.abs(p);
      lossPnlSum += p;
      curLossStreak += 1;
      curWinStreak = 0;
      if (curLossStreak > longestLossStreak) longestLossStreak = curLossStreak;
    } else {
      breakeven += 1;
      curWinStreak = 0;
      curLossStreak = 0;
    }
  }

  const totalTrades = allTrades.length;
  const winRatePct = totalTrades > 0 ? round2((wins / totalTrades) * 100) : 0;
  const profitFactor =
    grossLossSum > 0 ? round2(grossWinSum / grossLossSum) : grossWinSum > 0 ? null : 0;
  const avgWinAmt = wins > 0 ? round2(winPnlSum / wins) : 0;
  const avgLossAmt = losses > 0 ? round2(lossPnlSum / losses) : 0;
  const avgR = totalTrades > 0 ? round2(rSum / totalTrades) : 0;
  const expectancyAmt = totalTrades > 0 ? round2(cumNet / totalTrades) : 0;
  const avgCapitalPerTrade = totalTrades > 0 ? round2(capSum / totalTrades) : 0;

  let winningDays = 0;
  let losingDays = 0;
  let flatDays = 0;
  for (const pt of equityCurve) {
    if (pt.dayPnl > 0.5) winningDays += 1;
    else if (pt.dayPnl < -0.5) losingDays += 1;
    else flatDays += 1;
  }
  const activeDayTotal = winningDays + losingDays;
  const dayWinRatePct = activeDayTotal > 0 ? round2((winningDays / activeDayTotal) * 100) : 0;

  const monthlyMap = new Map<string, BacktestTrade[]>();
  for (const t of allTrades) {
    const ym = t.date.slice(0, 7);
    const list = monthlyMap.get(ym) ?? [];
    list.push(t);
    monthlyMap.set(ym, list);
  }
  const monthly: BacktestMonthlyRow[] = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, list]) => {
      let mWins = 0;
      let mLosses = 0;
      let mBe = 0;
      let mGross = 0;
      let mCharges = 0;
      let mNet = 0;
      for (const t of list) {
        if (t.outcome === 'WIN') mWins += 1;
        else if (t.outcome === 'LOSS') mLosses += 1;
        else mBe += 1;
        mGross += t.grossPnl;
        mCharges += t.charges;
        mNet += t.netPnl;
      }
      return {
        month,
        label: monthLabel(month),
        trades: list.length,
        wins: mWins,
        losses: mLosses,
        breakeven: mBe,
        winRatePct: list.length > 0 ? round2((mWins / list.length) * 100) : 0,
        grossPnl: round2(mGross),
        charges: round2(mCharges),
        netPnl: round2(mNet),
        returnPct: round2((mNet / referenceCapital) * 100),
      };
    });

  return {
    ok: true,
    timeframe: options.timeframe,
    timeframeLabel: is5m
      ? 'Last 60 Days (Exact 5-Min Candles)'
      : 'Last 1 Year (60-Min Intraday Candles)',
    dataNote: is5m
      ? 'Exact 5-minute candle simulation matching the live scanner rule-for-rule across the maximum 60-day history allowed by Yahoo Finance.'
      : 'Full 1-year historical test using NSE 60-minute intraday candles (~7 bars/day). Free Yahoo Finance caps 5-minute candles at 60 days; switch to Last 60 Days for exact 5m execution.',
    startDate: equityCurve[0]?.date ?? allDates[0] ?? '',
    endDate: equityCurve[equityCurve.length - 1]?.date ?? allDates[allDates.length - 1] ?? '',
    tradingDays: simulatedDays,
    daysWithTrades,
    symbolsScanned: stockSeries.length,
    riskPerTrade: options.riskPerTrade,
    referenceCapital,
    includeCharges: options.includeCharges,
    exitMode: options.exitMode,
    maxReentries: options.maxReentries,
    maxMovePct: options.maxMovePct,
    segmentFilter: options.segmentFilter,
    totalTrades,
    wins,
    losses,
    breakeven,
    winRatePct,
    grossPnl: round2(cumGross),
    totalCharges: round2(totalCharges),
    netPnl: round2(cumNet),
    netReturnOnRefCapPct: round2((cumNet / referenceCapital) * 100),
    avgCapitalPerTrade,
    profitFactor,
    avgWinAmt,
    avgLossAmt,
    avgR,
    expectancyAmt,
    maxDrawdownAmt,
    maxDrawdownPct,
    winningDays,
    losingDays,
    flatDays,
    dayWinRatePct,
    longestWinStreak,
    longestLossStreak,
    bestTrade,
    worstTrade,
    equityCurve,
    monthly,
    bySegment: buildBreakdown(allTrades, (t) => (t.segment === 'FNO' ? 'F&O Intraday' : 'Stock Intraday (Cash)'), options.includeCharges),
    bySide: buildBreakdown(allTrades, (t) => (t.side === 'LONG' ? 'LONG (CE Side)' : 'SHORT (PE Side)'), options.includeCharges),
    bySector: buildBreakdown(allTrades, (t) => t.sectorName, options.includeCharges),
    recentTrades: [...allTrades].reverse().slice(0, 150),
    cached,
  };
}
