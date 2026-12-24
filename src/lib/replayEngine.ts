import type {
  ActiveSignal,
  Candle,
  EvaluatedCandle,
  EventLogItem,
  MarketBias,
  ReplayScenario,
  SectorInfo,
  StockFixture,
  StrategyConfig,
  TradeSnapshot,
  TradeStatus,
} from '../types/strategy.js';

const NOISE_TIMES = new Set(['09:15', '09:20', '09:25']);

export const SESSION_TIMES: string[] = (() => {
  const times: string[] = [];
  let h = 9;
  let m = 15;
  while (h < 15 || (h === 15 && m <= 25)) {
    times.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    m += 5;
    if (m >= 60) {
      h += 1;
      m -= 60;
    }
  }
  return times;
})();

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface CandleBlueprint {
  startIdx: number;
  endIdx: number;
  drift: number;
  volatility: number;
  baseVol: number;
}

function buildDeterministicSeries(opts: {
  seed: number;
  prevClose: number;
  pctAt0925: number;
  phases: CandleBlueprint[];
  overrides?: Record<number, Partial<Candle> & { forceColor?: 'green' | 'red'; forceVol?: number }>;
  anchorPriceMoves?: Record<number, { o: number; h: number; l: number; c: number; v: number }>;
}): Candle[] {
  const rand = seededRand(opts.seed);
  const candles: Candle[] = [];
  const startPrice = round2(opts.prevClose * (1 + opts.pctAt0925 / 200));
  let cur = startPrice;
  let runningMinVol = Infinity;

  for (let i = 0; i < SESSION_TIMES.length; i++) {
    const time = SESSION_TIMES[i];
    const phase =
      opts.phases.find((p) => i >= p.startIdx && i <= p.endIdx) ??
      opts.phases[opts.phases.length - 1];

    const custom = opts.anchorPriceMoves?.[i];
    if (custom) {
      candles.push({
        time,
        open: round2(custom.o),
        high: round2(custom.h),
        low: round2(custom.l),
        close: round2(custom.c),
        volume: Math.round(custom.v),
      });
      cur = round2(custom.c);
      runningMinVol = Math.min(runningMinVol, Math.round(custom.v));
      continue;
    }

    const noise = (rand() - 0.5) * 2 * phase.volatility;
    const o = cur;
    const c = i === 2 ? round2(opts.prevClose * (1 + opts.pctAt0925 / 100)) : round2(o + phase.drift + noise);
    const bodyHigh = Math.max(o, c);
    const bodyLow = Math.min(o, c);
    const wickUp = rand() * phase.volatility * 0.6;
    const wickDown = rand() * phase.volatility * 0.6;
    const volBase = phase.baseVol * (0.82 + rand() * 0.45);
    // Keep normal bars cleanly above runningMinVol unless explicitly overridden
    let v = Math.round(volBase);
    if (i > 2 && runningMinVol < Infinity && v <= runningMinVol) {
      v = Math.round(runningMinVol * 1.18 + 1500);
    }

    const ov = opts.overrides?.[i];
    const candle: Candle = {
      time,
      open: ov?.open ?? round2(o),
      high: ov?.high ?? round2(bodyHigh + wickUp),
      low: ov?.low ?? round2(bodyLow - wickDown),
      close: ov?.close ?? round2(c),
      volume: ov?.forceVol ?? ov?.volume ?? v,
    };

    if (ov?.forceColor === 'green' && candle.close <= candle.open) {
      const tmp = candle.open;
      candle.open = candle.close;
      candle.close = tmp + Math.max(0.5, phase.volatility * 0.4);
      candle.high = Math.max(candle.high, candle.close + 0.4);
      candle.low = Math.min(candle.low, candle.open - 0.4);
    } else if (ov?.forceColor === 'red' && candle.close >= candle.open) {
      const tmp = candle.open;
      candle.open = candle.close;
      candle.close = tmp - Math.max(0.5, phase.volatility * 0.4);
      candle.high = Math.max(candle.high, candle.open + 0.4);
      candle.low = Math.min(candle.low, candle.close - 0.4);
    }

    candles.push({
      time,
      open: round2(candle.open),
      high: round2(candle.high),
      low: round2(candle.low),
      close: round2(candle.close),
      volume: Math.round(candle.volume),
    });

    runningMinVol = Math.min(runningMinVol, Math.round(candle.volume));
    cur = round2(candle.close);
  }

  return candles;
}

const BEARISH_IT_SECTORS: SectorInfo[] = [
  { name: 'Nifty IT', indexSymbol: '^CNXIT', changePct: -1.84, advances: 1, declines: 9 },
  { name: 'Nifty Media', indexSymbol: '^CNXMEDIA', changePct: -1.21, advances: 1, declines: 3 },
  { name: 'Nifty Metal', indexSymbol: '^CNXMETAL', changePct: -0.94, advances: 3, declines: 7 },
  { name: 'Nifty Realty', indexSymbol: '^CNXREALTY', changePct: -0.78, advances: 2, declines: 3 },
  { name: 'Nifty PSU Bank', indexSymbol: '^CNXPSUBANK', changePct: -0.62, advances: 2, declines: 5 },
  { name: 'Nifty Fin Service', indexSymbol: 'NIFTY_FIN_SERVICE.NS', changePct: -0.45, advances: 4, declines: 6 },
  { name: 'Nifty Bank', indexSymbol: '^NSEBANK', changePct: -0.39, advances: 4, declines: 6 },
  { name: 'Nifty Auto', indexSymbol: '^CNXAUTO', changePct: -0.22, advances: 5, declines: 5 },
  { name: 'Nifty Energy', indexSymbol: '^CNXENERGY', changePct: 0.08, advances: 5, declines: 5 },
  { name: 'Nifty FMCG', indexSymbol: '^CNXFMCG', changePct: 0.34, advances: 7, declines: 3 },
  { name: 'Nifty Pharma', indexSymbol: '^CNXPHARMA', changePct: 0.67, advances: 8, declines: 2 },
];

const BULLISH_BANK_SECTORS: SectorInfo[] = [
  { name: 'Nifty Bank', indexSymbol: '^NSEBANK', changePct: 1.52, advances: 9, declines: 1 },
  { name: 'Nifty PSU Bank', indexSymbol: '^CNXPSUBANK', changePct: 1.38, advances: 6, declines: 1 },
  { name: 'Nifty Fin Service', indexSymbol: 'NIFTY_FIN_SERVICE.NS', changePct: 1.19, advances: 8, declines: 2 },
  { name: 'Nifty Auto', indexSymbol: '^CNXAUTO', changePct: 0.88, advances: 7, declines: 3 },
  { name: 'Nifty Realty', indexSymbol: '^CNXREALTY', changePct: 0.74, advances: 4, declines: 1 },
  { name: 'Nifty Metal', indexSymbol: '^CNXMETAL', changePct: 0.51, advances: 6, declines: 4 },
  { name: 'Nifty Energy', indexSymbol: '^CNXENERGY', changePct: 0.42, advances: 6, declines: 4 },
  { name: 'Nifty IT', indexSymbol: '^CNXIT', changePct: 0.16, advances: 5, declines: 5 },
  { name: 'Nifty FMCG', indexSymbol: '^CNXFMCG', changePct: -0.14, advances: 4, declines: 6 },
  { name: 'Nifty Media', indexSymbol: '^CNXMEDIA', changePct: -0.28, advances: 2, declines: 2 },
  { name: 'Nifty Pharma', indexSymbol: '^CNXPHARMA', changePct: -0.49, advances: 3, declines: 7 },
];

const METAL_CHOP_SECTORS: SectorInfo[] = [
  { name: 'Nifty Metal', indexSymbol: '^CNXMETAL', changePct: -1.36, advances: 2, declines: 8 },
  { name: 'Nifty Realty', indexSymbol: '^CNXREALTY', changePct: -0.92, advances: 1, declines: 4 },
  { name: 'Nifty Energy', indexSymbol: '^CNXENERGY', changePct: -0.68, advances: 3, declines: 7 },
  { name: 'Nifty Auto', indexSymbol: '^CNXAUTO', changePct: -0.54, advances: 3, declines: 7 },
  { name: 'Nifty Media', indexSymbol: '^CNXMEDIA', changePct: -0.37, advances: 2, declines: 2 },
  { name: 'Nifty Bank', indexSymbol: '^NSEBANK', changePct: -0.21, advances: 4, declines: 6 },
  { name: 'Nifty PSU Bank', indexSymbol: '^CNXPSUBANK', changePct: -0.15, advances: 3, declines: 4 },
  { name: 'Nifty Fin Service', indexSymbol: 'NIFTY_FIN_SERVICE.NS', changePct: 0.04, advances: 5, declines: 5 },
  { name: 'Nifty IT', indexSymbol: '^CNXIT', changePct: 0.25, advances: 6, declines: 4 },
  { name: 'Nifty Pharma', indexSymbol: '^CNXPHARMA', changePct: 0.44, advances: 7, declines: 3 },
  { name: 'Nifty FMCG', indexSymbol: '^CNXFMCG', changePct: 0.59, advances: 8, declines: 2 },
];

function createInfyShortCandles(): Candle[] {
  // Explicitly scripted key bars demonstrating:
  // idx 0..2: Noise window (min vol = 82,000)
  // idx 7 (09:50): First Green lowest-vol candle (68,000) -> Sell-Stop ~1549.2
  // idx 8..9: Price drifts UP without breaking Low -> no entry
  // idx 10 (10:05): Newer Green candle with lower vol (51,000) -> TRAILS Sell-Stop up!
  // idx 12 (10:15): Breaks Low -> ENTRY TRIGGERED
  // idx 23 (11:10): Hits 1:2 target -> 50% booked, SL to cost!
  // idx 49..50 (13:20-13:25): Closes above EMA 10 and breaks high -> Option B exit
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: -2.6, volatility: 2.2, baseVol: 140000 },
    { startIdx: 3, endIdx: 11, drift: 0.2, volatility: 1.4, baseVol: 115000 },
    { startIdx: 12, endIdx: 28, drift: -1.45, volatility: 1.2, baseVol: 128000 },
    { startIdx: 29, endIdx: 48, drift: -0.35, volatility: 1.1, baseVol: 105000 },
    { startIdx: 49, endIdx: 74, drift: 0.75, volatility: 1.2, baseVol: 98000 },
  ];
  return buildDeterministicSeries({
    seed: 101,
    prevClose: 1580.0,
    pctAt0925: -1.9,
    phases,
    anchorPriceMoves: {
      0: { o: 1571.0, h: 1573.5, l: 1561.0, c: 1563.0, v: 265000 },
      1: { o: 1563.0, h: 1565.5, l: 1554.0, c: 1556.5, v: 142000 },
      2: { o: 1556.5, h: 1558.2, l: 1548.8, c: 1550.0, v: 82000 },
      7: { o: 1550.2, h: 1556.4, l: 1549.5, c: 1554.8, v: 68000 },
      8: { o: 1554.8, h: 1559.0, l: 1553.2, c: 1557.6, v: 94000 },
      9: { o: 1557.6, h: 1561.5, l: 1556.0, c: 1559.8, v: 89000 },
      10: { o: 1558.4, h: 1563.2, l: 1556.8, c: 1562.0, v: 51000 },
      11: { o: 1562.0, h: 1562.5, l: 1557.2, c: 1558.2, v: 96000 },
      12: { o: 1558.2, h: 1559.0, l: 1553.4, c: 1554.1, v: 138000 },
      13: { o: 1554.1, h: 1555.0, l: 1548.0, c: 1549.2, v: 145000 },
      23: { o: 1541.0, h: 1541.8, l: 1536.2, c: 1537.5, v: 162000 },
      49: { o: 1535.0, h: 1541.8, l: 1534.5, c: 1540.9, v: 112000 },
      50: { o: 1540.9, h: 1544.6, l: 1539.5, c: 1543.4, v: 121000 },
    },
  });
}

function createTcsShortCandles(): Candle[] {
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: -4.2, volatility: 3.1, baseVol: 95000 },
    { startIdx: 3, endIdx: 14, drift: -0.6, volatility: 2.2, baseVol: 78000 },
    { startIdx: 15, endIdx: 38, drift: -1.65, volatility: 2.0, baseVol: 82000 },
    { startIdx: 39, endIdx: 74, drift: -0.35, volatility: 1.8, baseVol: 74000 },
  ];
  return buildDeterministicSeries({
    seed: 202,
    prevClose: 3980.0,
    pctAt0925: -1.65,
    phases,
    anchorPriceMoves: {
      2: { o: 3926.0, h: 3928.0, l: 3911.0, c: 3914.3, v: 58000 },
      11: { o: 3908.0, h: 3918.5, l: 3906.0, c: 3916.2, v: 42000 },
      12: { o: 3916.2, h: 3917.0, l: 3901.5, c: 3904.0, v: 91000 },
      28: { o: 3882.0, h: 3883.0, l: 3871.0, c: 3873.5, v: 99000 },
      72: { o: 3856.0, h: 3859.0, l: 3851.0, c: 3853.2, v: 83000 },
    },
  });
}

function createTechmReentryCandles(): Candle[] {
  // Demonstrates 1st SL hit -> 2nd lower-volume Green signal -> successful 1:2 booking!
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: -2.0, volatility: 2.0, baseVol: 76000 },
    { startIdx: 3, endIdx: 12, drift: 0.4, volatility: 1.6, baseVol: 68000 },
    { startIdx: 13, endIdx: 22, drift: 0.9, volatility: 1.6, baseVol: 72000 },
    { startIdx: 23, endIdx: 48, drift: -1.4, volatility: 1.4, baseVol: 78000 },
    { startIdx: 49, endIdx: 74, drift: -0.2, volatility: 1.2, baseVol: 65000 },
  ];
  return buildDeterministicSeries({
    seed: 303,
    prevClose: 1640.0,
    pctAt0925: -2.1,
    phases,
    anchorPriceMoves: {
      2: { o: 1612.0, h: 1614.0, l: 1603.5, c: 1605.5, v: 52000 },
      6: { o: 1606.0, h: 1611.2, l: 1605.0, c: 1609.8, v: 39000 },
      7: { o: 1609.8, h: 1610.5, l: 1603.2, c: 1604.5, v: 74000 },
      9: { o: 1607.0, h: 1613.5, l: 1606.2, c: 1612.1, v: 81000 }, // Hits 1st SL
      18: { o: 1616.0, h: 1622.5, l: 1615.0, c: 1621.0, v: 27000 }, // 2nd Green lowest-vol
      19: { o: 1621.0, h: 1621.8, l: 1613.0, c: 1614.2, v: 79000 }, // Entry #2 triggered
      35: { o: 1601.0, h: 1601.5, l: 1594.0, c: 1595.5, v: 92000 }, // Hits 1:2 target
    },
  });
}

function createHcltechPendingCandles(): Candle[] {
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: -1.8, volatility: 1.8, baseVol: 92000 },
    { startIdx: 3, endIdx: 35, drift: -0.1, volatility: 1.3, baseVol: 82000 },
    { startIdx: 36, endIdx: 74, drift: 0.2, volatility: 1.2, baseVol: 78000 },
  ];
  return buildDeterministicSeries({
    seed: 404,
    prevClose: 1890.0,
    pctAt0925: -1.25,
    phases,
    anchorPriceMoves: {
      2: { o: 1872.0, h: 1874.5, l: 1864.5, c: 1866.4, v: 64000 },
      24: { o: 1862.0, h: 1867.2, l: 1860.8, c: 1866.1, v: 46000 },
      25: { o: 1866.1, h: 1869.0, l: 1862.2, c: 1868.4, v: 81000 },
    },
  });
}

function createCoforgeExcludedCandles(): Candle[] {
  return buildDeterministicSeries({
    seed: 505,
    prevClose: 8420.0,
    pctAt0925: -5.62,
    phases: [
      { startIdx: 0, endIdx: 2, drift: -15.0, volatility: 10.0, baseVol: 65000 },
      { startIdx: 3, endIdx: 74, drift: -1.5, volatility: 8.5, baseVol: 48000 },
    ],
  });
}

function createHdfcLongCandles(): Candle[] {
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: 2.8, volatility: 2.2, baseVol: 210000 },
    { startIdx: 3, endIdx: 12, drift: -0.3, volatility: 1.5, baseVol: 165000 },
    { startIdx: 13, endIdx: 34, drift: 1.55, volatility: 1.3, baseVol: 188000 },
    { startIdx: 35, endIdx: 55, drift: 0.45, volatility: 1.1, baseVol: 158000 },
    { startIdx: 56, endIdx: 74, drift: -0.65, volatility: 1.2, baseVol: 145000 },
  ];
  return buildDeterministicSeries({
    seed: 601,
    prevClose: 1712.0,
    pctAt0925: 1.72,
    phases,
    anchorPriceMoves: {
      2: { o: 1732.0, h: 1743.5, l: 1730.0, c: 1741.4, v: 124000 },
      7: { o: 1741.0, h: 1742.0, l: 1735.5, c: 1736.8, v: 98000 }, // Red lowest vol #1
      8: { o: 1736.8, h: 1738.5, l: 1731.0, c: 1732.4, v: 138000 }, // Price drifts lower -> no entry
      10: { o: 1734.2, h: 1736.8, l: 1730.2, c: 1731.5, v: 79000 }, // Red lowest vol #2 -> TRAILS Buy-Stop down!
      11: { o: 1731.5, h: 1739.4, l: 1731.0, c: 1738.2, v: 196000 }, // Buy-Stop triggered!
      22: { o: 1748.5, h: 1756.0, l: 1747.8, c: 1754.2, v: 215000 }, // 1:2 booked
      58: { o: 1759.0, h: 1760.2, l: 1753.0, c: 1754.2, v: 151000 }, // Close < EMA 10
      59: { o: 1754.2, h: 1755.5, l: 1749.2, c: 1750.4, v: 162000 }, // Low broken -> Option B exit
    },
  });
}

function createIciciLongCandles(): Candle[] {
  const phases: CandleBlueprint[] = [
    { startIdx: 0, endIdx: 2, drift: 2.2, volatility: 1.8, baseVol: 185000 },
    { startIdx: 3, endIdx: 16, drift: 0.2, volatility: 1.2, baseVol: 145000 },
    { startIdx: 17, endIdx: 74, drift: 0.65, volatility: 1.1, baseVol: 155000 },
  ];
  return buildDeterministicSeries({
    seed: 702,
    prevClose: 1280.0,
    pctAt0925: 1.48,
    phases,
    anchorPriceMoves: {
      2: { o: 1293.0, h: 1300.5, l: 1292.0, c: 1299.0, v: 108000 },
      13: { o: 1301.2, h: 1302.0, l: 1296.8, c: 1297.6, v: 74000 },
      14: { o: 1297.6, h: 1304.2, l: 1297.0, c: 1303.4, v: 176000 },
      34: { o: 1313.0, h: 1318.8, l: 1312.2, c: 1317.4, v: 188000 },
    },
  });
}

function createSbinLongCandles(): Candle[] {
  return buildDeterministicSeries({
    seed: 803,
    prevClose: 834.0,
    pctAt0925: 1.15,
    phases: [
      { startIdx: 0, endIdx: 2, drift: 1.4, volatility: 1.1, baseVol: 240000 },
      { startIdx: 3, endIdx: 74, drift: 0.15, volatility: 0.85, baseVol: 185000 },
    ],
    anchorPriceMoves: {
      2: { o: 840.2, h: 844.5, l: 839.5, c: 843.6, v: 152000 },
      21: { o: 846.8, h: 847.2, l: 843.8, c: 844.3, v: 99000 },
    },
  });
}

function createIndusindExcludedCandles(): Candle[] {
  return buildDeterministicSeries({
    seed: 904,
    prevClose: 980.0,
    pctAt0925: 5.48,
    phases: [
      { startIdx: 0, endIdx: 2, drift: 6.2, volatility: 3.5, baseVol: 180000 },
      { startIdx: 3, endIdx: 74, drift: 0.3, volatility: 2.2, baseVol: 140000 },
    ],
  });
}

function createVedlDoubleSlCandles(): Candle[] {
  // Demonstrates 2 consecutive stop-outs -> LOCKED (MAX SL)
  return buildDeterministicSeries({
    seed: 1001,
    prevClose: 472.0,
    pctAt0925: -1.78,
    phases: [
      { startIdx: 0, endIdx: 2, drift: -1.1, volatility: 0.8, baseVol: 160000 },
      { startIdx: 3, endIdx: 32, drift: 0.35, volatility: 0.7, baseVol: 140000 },
      { startIdx: 33, endIdx: 74, drift: -0.1, volatility: 0.65, baseVol: 120000 },
    ],
    anchorPriceMoves: {
      2: { o: 465.2, h: 466.0, l: 462.8, c: 463.6, v: 102000 },
      6: { o: 463.4, h: 465.2, l: 463.0, c: 464.8, v: 78000 },
      7: { o: 464.8, h: 465.0, l: 462.0, c: 462.6, v: 145000 }, // Entry #1
      9: { o: 463.8, h: 466.4, l: 463.4, c: 465.8, v: 162000 }, // SL #1 hit
      18: { o: 467.8, h: 469.9, l: 467.4, c: 469.4, v: 54000 }, // Signal #2 (new lowest vol)
      19: { o: 469.4, h: 469.6, l: 466.5, c: 467.0, v: 158000 }, // Entry #2
      22: { o: 468.5, h: 471.2, l: 468.0, c: 470.8, v: 171000 }, // SL #2 hit -> LOCKED
    },
  });
}

function createTataSteelShortCandles(): Candle[] {
  return buildDeterministicSeries({
    seed: 1002,
    prevClose: 152.5,
    pctAt0925: -1.42,
    phases: [
      { startIdx: 0, endIdx: 2, drift: -0.4, volatility: 0.3, baseVol: 480000 },
      { startIdx: 3, endIdx: 12, drift: 0.05, volatility: 0.25, baseVol: 390000 },
      { startIdx: 13, endIdx: 74, drift: -0.1, volatility: 0.22, baseVol: 410000 },
    ],
    anchorPriceMoves: {
      2: { o: 150.9, h: 151.1, l: 150.1, c: 150.33, v: 295000 },
      9: { o: 150.4, h: 151.15, l: 150.3, c: 150.95, v: 210000 },
      10: { o: 150.95, h: 151.0, l: 149.9, c: 150.05, v: 460000 },
      28: { o: 148.2, h: 148.25, l: 147.2, c: 147.35, v: 510000 },
    },
  });
}

function createHindalcoShortCandles(): Candle[] {
  return buildDeterministicSeries({
    seed: 1003,
    prevClose: 668.0,
    pctAt0925: -1.18,
    phases: [
      { startIdx: 0, endIdx: 2, drift: -1.3, volatility: 1.0, baseVol: 142000 },
      { startIdx: 3, endIdx: 74, drift: -0.12, volatility: 0.85, baseVol: 118000 },
    ],
    anchorPriceMoves: {
      2: { o: 662.0, h: 663.2, l: 659.4, c: 660.1, v: 91000 },
      15: { o: 658.2, h: 660.4, l: 657.6, c: 659.8, v: 64000 },
      16: { o: 659.8, h: 660.1, l: 656.5, c: 657.2, v: 131000 },
      38: { o: 652.0, h: 652.4, l: 649.1, c: 649.8, v: 149000 },
    },
  });
}

export const REPLAY_SCENARIOS: ReplayScenario[] = [
  {
    id: 'bearish-it',
    title: 'Bearish IT Breakdown',
    date: '2026-12-18',
    summary:
      'Declines lead 34–16 at 09:25 IST. Nifty IT drops -1.84%, triggering trailing Green lowest-vol shorts, a 1st-SL re-entry on TECHM, and ±5% exhaustion exclusion on COFORGE.',
    niftyAdvances: 16,
    niftyDeclines: 34,
    selectedSector: 'Nifty IT',
    sectors: BEARISH_IT_SECTORS,
    stocks: [
      {
        ticker: 'INFY.NS',
        company: 'Infosys Ltd',
        prevClose: 1580.0,
        pctChangeAt0925: -1.9,
        candles: createInfyShortCandles(),
      },
      {
        ticker: 'TCS.NS',
        company: 'Tata Consultancy Services',
        prevClose: 3980.0,
        pctChangeAt0925: -1.65,
        candles: createTcsShortCandles(),
      },
      {
        ticker: 'TECHM.NS',
        company: 'Tech Mahindra Ltd',
        prevClose: 1640.0,
        pctChangeAt0925: -2.1,
        candles: createTechmReentryCandles(),
      },
      {
        ticker: 'HCLTECH.NS',
        company: 'HCL Technologies Ltd',
        prevClose: 1890.0,
        pctChangeAt0925: -1.25,
        candles: createHcltechPendingCandles(),
      },
      {
        ticker: 'COFORGE.NS',
        company: 'Coforge Ltd',
        prevClose: 8420.0,
        pctChangeAt0925: -5.62,
        candles: createCoforgeExcludedCandles(),
      },
    ],
  },
  {
    id: 'bullish-bank',
    title: 'Bullish Bank Breakout',
    date: '2026-12-16',
    summary:
      'Advances dominate 37–13 at 09:25 IST. Nifty Bank leads +1.52%, triggering trailing Red lowest-vol longs on HDFCBANK & ICICIBANK while excluding INDUSINDBK (> +5%).',
    niftyAdvances: 37,
    niftyDeclines: 13,
    selectedSector: 'Nifty Bank',
    sectors: BULLISH_BANK_SECTORS,
    stocks: [
      {
        ticker: 'HDFCBANK.NS',
        company: 'HDFC Bank Ltd',
        prevClose: 1712.0,
        pctChangeAt0925: 1.72,
        candles: createHdfcLongCandles(),
      },
      {
        ticker: 'ICICIBANK.NS',
        company: 'ICICI Bank Ltd',
        prevClose: 1280.0,
        pctChangeAt0925: 1.48,
        candles: createIciciLongCandles(),
      },
      {
        ticker: 'SBIN.NS',
        company: 'State Bank of India',
        prevClose: 834.0,
        pctChangeAt0925: 1.15,
        candles: createSbinLongCandles(),
      },
      {
        ticker: 'INDUSINDBK.NS',
        company: 'IndusInd Bank Ltd',
        prevClose: 980.0,
        pctChangeAt0925: 5.48,
        candles: createIndusindExcludedCandles(),
      },
    ],
  },
  {
    id: 'metal-chop',
    title: 'Metal Chop & 2x Stop-Out',
    date: '2026-12-11',
    summary:
      'Declines edge 29–21. Demonstrates the max 2-attempt lockout rule on VEDL after two consecutive stop-outs alongside clean trend runners on TATASTEEL and HINDALCO.',
    niftyAdvances: 21,
    niftyDeclines: 29,
    selectedSector: 'Nifty Metal',
    sectors: METAL_CHOP_SECTORS,
    stocks: [
      {
        ticker: 'VEDL.NS',
        company: 'Vedanta Ltd',
        prevClose: 472.0,
        pctChangeAt0925: -1.78,
        candles: createVedlDoubleSlCandles(),
      },
      {
        ticker: 'TATASTEEL.NS',
        company: 'Tata Steel Ltd',
        prevClose: 152.5,
        pctChangeAt0925: -1.42,
        candles: createTataSteelShortCandles(),
      },
      {
        ticker: 'HINDALCO.NS',
        company: 'Hindalco Industries',
        prevClose: 668.0,
        pctChangeAt0925: -1.18,
        candles: createHindalcoShortCandles(),
      },
    ],
  },
];

export function evaluateStockReplay(
  stock: StockFixture,
  bias: MarketBias,
  config: StrategyConfig,
  maxCandleIndex: number
): TradeSnapshot {
  const effectiveIdx = Math.max(0, Math.min(maxCandleIndex, stock.candles.length - 1));
  const slice = stock.candles.slice(0, effectiveIdx + 1);
  const k = 2 / (config.emaPeriod + 1);
  const bufFrac = config.triggerBufferPct / 100;

  let ema: number | null = null;
  let runningMinVol = Infinity;

  let status: TradeStatus = 'WATCHING';
  let attemptsUsed = 0;
  let activeSignal: ActiveSignal | null = null;
  let entryPrice: number | null = null;
  let entryTime: string | null = null;
  let currentSL: number | null = null;
  let target1to2: number | null = null;
  let qtyInitial = 0;
  let qtyRemaining = 0;
  let bookedHalf = false;
  let bookedTime: string | null = null;
  let exitPrice: number | null = null;
  let exitTime: string | null = null;
  let exitReason: string | null = null;
  let emaPendingExitLevel: number | null = null;
  let realizedPnl = 0;
  let optionATimeExitNote = `Exit at ${config.timeExitHm}`;
  let optionBEmaExitNote = `EMA ${config.emaPeriod} trail armed`;
  let lastSignalNote = 'Waiting for post-09:30 opposite-color lowest-volume bar';

  const events: EventLogItem[] = [];
  const evaluatedCandles: EvaluatedCandle[] = [];

  const isExcluded = Boolean(stock.hitCircuit || Math.abs(stock.pctChangeAt0925) > config.maxMovePct);
  const excludedReason = isExcluded
    ? stock.hitCircuit
      ? 'Hit price band / circuit'
      : `Moved ${stock.pctChangeAt0925 > 0 ? '+' : ''}${stock.pctChangeAt0925.toFixed(2)}% (> ±${config.maxMovePct.toFixed(1)}%)`
    : null;

  if (isExcluded) {
    status = 'EXCLUDED';
    lastSignalNote = excludedReason ?? 'Excluded by Step 1 filter';
    events.push({
      candleIndex: 2,
      time: '09:25',
      ticker: stock.ticker,
      type: 'info',
      message: `Excluded: ${lastSignalNote}`,
    });
  }

  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    ema = ema === null ? c.close : round2(c.close * k + ema * (1 - k));
    const prevMinVol = runningMinVol === Infinity ? null : runningMinVol;
    if (c.volume > 0) {
      runningMinVol = Math.min(runningMinVol, c.volume);
    }

    const isNoiseWindow = NOISE_TIMES.has(c.time);
    const candleColor: 'green' | 'red' | 'doji' =
      c.close > c.open ? 'green' : c.close < c.open ? 'red' : 'doji';
    const isOppositeColor =
      bias === 'SHORT' ? candleColor === 'green' : bias === 'LONG' ? candleColor === 'red' : false;
    const isLowestVol = prevMinVol !== null && c.volume > 0 && c.volume < prevMinVol;

    let isSignalCandle = false;
    let barEvent: string | undefined;

    if (!isExcluded && !isNoiseWindow && status !== 'LOCKED (MAX SL)' && status !== 'EXITED (TIME)' && status !== 'EXITED (EMA10)') {
      // A. Manage active position
      if ((status === 'TRIGGERED' || status === '1:2 BOOKED') && entryPrice !== null) {
        const entry = entryPrice;
        const sl = currentSL ?? entry;
        const target = target1to2 ?? entry;

        // Option B EMA breakout exit check
        if (
          bookedHalf &&
          (config.exitMode === 'both' || config.exitMode === 'ema10') &&
          emaPendingExitLevel !== null
        ) {
          const hitEmaBreak =
            bias === 'SHORT' ? c.high > emaPendingExitLevel : c.low < emaPendingExitLevel;
          if (hitEmaBreak) {
            const pnlLeg =
              bias === 'SHORT'
                ? (entry - emaPendingExitLevel) * qtyRemaining
                : (emaPendingExitLevel - entry) * qtyRemaining;
            realizedPnl += pnlLeg;
            qtyRemaining = 0;
            exitPrice = emaPendingExitLevel;
            exitTime = c.time;
            exitReason = `EMA ${config.emaPeriod} break`;
            optionBEmaExitNote = `Exited @ ${emaPendingExitLevel.toFixed(2)} (${c.time})`;
            barEvent = `Option B EMA${config.emaPeriod} exit @ ${emaPendingExitLevel.toFixed(2)}`;
            events.push({
              candleIndex: i,
              time: c.time,
              ticker: stock.ticker,
              type: 'exit',
              message: `Remaining 50% exited via EMA ${config.emaPeriod} confirmation @ ${emaPendingExitLevel.toFixed(2)}`,
            });
            if (config.exitMode === 'ema10') {
              status = 'EXITED (EMA10)';
            }
          }
        }

        // Stop Loss check (skip if already flattened)
        if (qtyRemaining > 0) {
          const hitSl = bias === 'SHORT' ? c.high >= sl : c.low <= sl;
          if (hitSl) {
            const pnlLeg =
              bias === 'SHORT' ? (entry - sl) * qtyRemaining : (sl - entry) * qtyRemaining;
            realizedPnl += pnlLeg;
            qtyRemaining = 0;
            exitPrice = sl;
            exitTime = c.time;
            const wasBooked = bookedHalf;
            entryPrice = null;
            emaPendingExitLevel = null;

            if (wasBooked) {
              exitReason = 'Breakeven SL';
              optionATimeExitNote = `Cost SL @ ${sl.toFixed(2)}`;
              optionBEmaExitNote = `Cost SL @ ${sl.toFixed(2)}`;
              barEvent = `Runner stopped at Cost (${sl.toFixed(2)})`;
              events.push({
                candleIndex: i,
                time: c.time,
                ticker: stock.ticker,
                type: 'exit',
                message: `Runner 50% exited risk-free at Cost SL ${sl.toFixed(2)}`,
              });
              status = '1:2 BOOKED';
            } else if (attemptsUsed >= config.maxReentries) {
              status = 'LOCKED (MAX SL)';
              exitReason = 'SL #2 (Locked)';
              barEvent = `SL hit (${attemptsUsed}/${config.maxReentries}) — ticker locked`;
              events.push({
                candleIndex: i,
                time: c.time,
                ticker: stock.ticker,
                type: 'sl',
                message: `Stop Loss hit @ ${sl.toFixed(2)} (attempt ${attemptsUsed}/${config.maxReentries}). Ticker locked for today.`,
              });
            } else {
              status = 'SL HIT';
              exitReason = `SL #${attemptsUsed}`;
              barEvent = `SL hit (${attemptsUsed}/${config.maxReentries}) — awaiting re-entry`;
              events.push({
                candleIndex: i,
                time: c.time,
                ticker: stock.ticker,
                type: 'sl',
                message: `Stop Loss hit @ ${sl.toFixed(2)} (attempt ${attemptsUsed}/${config.maxReentries}). Watching for next lowest-vol signal.`,
              });
            }
          }
        }

        // 1:2 Partial Booking check
        if (qtyRemaining > 0 && !bookedHalf) {
          const hitTarget = bias === 'SHORT' ? c.low <= target : c.high >= target;
          if (hitTarget) {
            const bookQty = qtyInitial > 1 ? Math.floor(qtyInitial / 2) : qtyInitial;
            const pnlHalf =
              bias === 'SHORT' ? (entry - target) * bookQty : (target - entry) * bookQty;
            realizedPnl += pnlHalf;
            qtyRemaining = Math.max(0, qtyInitial - bookQty);
            bookedHalf = true;
            bookedTime = c.time;
            currentSL = entry;
            status = '1:2 BOOKED';
            barEvent = `1:2 booked (50% = ${bookQty} qty), SL → Cost`;
            events.push({
              candleIndex: i,
              time: c.time,
              ticker: stock.ticker,
              type: 'book',
              message: `1:2 Target hit @ ${target.toFixed(2)}. Booked ${bookQty} qty; SL trailed to cost ${entry.toFixed(2)}.`,
            });
          }
        }

        // EMA 10 exit watch after 1:2 booked
        if (qtyRemaining > 0 && bookedHalf && ema !== null) {
          if (bias === 'SHORT' && c.close > ema) {
            emaPendingExitLevel = c.high;
            optionBEmaExitNote = `Watch > ${c.high.toFixed(2)} (EMA ${ema.toFixed(2)})`;
          } else if (bias === 'LONG' && c.close < ema) {
            emaPendingExitLevel = c.low;
            optionBEmaExitNote = `Watch < ${c.low.toFixed(2)} (EMA ${ema.toFixed(2)})`;
          } else {
            optionBEmaExitNote = `Hold (EMA ${ema.toFixed(2)})`;
          }
        }

        // Option A Time Exit at 15:15 IST
        if (qtyRemaining > 0 && c.time >= config.timeExitHm) {
          const pnlLeg =
            bias === 'SHORT'
              ? (entry - c.close) * qtyRemaining
              : (c.close - entry) * qtyRemaining;
          realizedPnl += pnlLeg;
          qtyRemaining = 0;
          exitPrice = c.close;
          exitTime = c.time;
          exitReason = `Time exit ${c.time}`;
          optionATimeExitNote = `Exited @ ${c.close.toFixed(2)} (${c.time})`;
          status = 'EXITED (TIME)';
          barEvent = `Option A time exit @ ${c.close.toFixed(2)}`;
          events.push({
            candleIndex: i,
            time: c.time,
            ticker: stock.ticker,
            type: 'exit',
            message: `Option A (${config.timeExitHm} IST): exited remaining qty @ ${c.close.toFixed(2)}.`,
          });
        }
      }
      // B. Check Pending Stop order fill
      else if (status === 'PENDING TRIGGER' && activeSignal !== null) {
        const triggered =
          bias === 'SHORT'
            ? c.low <= activeSignal.triggerPrice
            : c.high >= activeSignal.triggerPrice;
        if (triggered) {
          status = 'TRIGGERED';
          attemptsUsed += 1;
          entryPrice = activeSignal.triggerPrice;
          entryTime = c.time;
          currentSL = activeSignal.stopLoss;
          target1to2 = activeSignal.targetPrice;
          qtyInitial = activeSignal.quantity;
          qtyRemaining = activeSignal.quantity;
          bookedHalf = false;
          emaPendingExitLevel = null;
          optionATimeExitNote = `Exit at ${config.timeExitHm}`;
          optionBEmaExitNote = `EMA ${config.emaPeriod} trail armed`;
          barEvent = `${bias} Triggered @ ${entryPrice.toFixed(2)} (${qtyInitial} qty)`;
          events.push({
            candleIndex: i,
            time: c.time,
            ticker: stock.ticker,
            type: 'entry',
            message: `${bias} triggered @ ${entryPrice.toFixed(2)} | SL ${currentSL.toFixed(2)} | Qty ${qtyInitial} (Attempt ${attemptsUsed}/${config.maxReentries})`,
          });
        }
      }

      // C. Check new opposite-color lowest-volume signal (fresh or trailing)
      if (
        (status === 'WATCHING' || status === 'PENDING TRIGGER' || status === 'SL HIT') &&
        isOppositeColor &&
        isLowestVol &&
        attemptsUsed < config.maxReentries &&
        prevMinVol !== null
      ) {
        const trigger =
          bias === 'SHORT'
            ? round2(c.low * (1 - bufFrac))
            : round2(c.high * (1 + bufFrac));
        const sl = bias === 'SHORT' ? c.high : c.low;
        const slPoints = round2(bias === 'SHORT' ? sl - trigger : trigger - sl);
        if (slPoints > 0) {
          const target = round2(
            bias === 'SHORT' ? trigger - 2 * slPoints : trigger + 2 * slPoints
          );
          const quantity = Math.floor(config.riskPerTrade / slPoints);
          if (quantity > 0) {
            const wasTrailing = status === 'PENDING TRIGGER' && activeSignal !== null;
            isSignalCandle = true;
            activeSignal = {
              candleIndex: i,
              candleTime: c.time,
              candleVolume: c.volume,
              prevDayLowestVolume: prevMinVol,
              signalHigh: c.high,
              signalLow: c.low,
              triggerPrice: trigger,
              stopLoss: sl,
              slPoints,
              targetPrice: target,
              quantity,
            };
            status = 'PENDING TRIGGER';
            lastSignalNote = wasTrailing
              ? `Trailed order to ${c.time} (${formatVolCompact(c.volume)} < ${formatVolCompact(prevMinVol)})`
              : `New ${candleColor} signal at ${c.time} (${formatVolCompact(c.volume)} < ${formatVolCompact(prevMinVol)})`;
            barEvent = wasTrailing
              ? `Trailed ${bias === 'SHORT' ? 'Sell-Stop' : 'Buy-Stop'} → ${trigger.toFixed(2)}`
              : `Signal candle → ${bias === 'SHORT' ? 'Sell-Stop' : 'Buy-Stop'} ${trigger.toFixed(2)}`;
            events.push({
              candleIndex: i,
              time: c.time,
              ticker: stock.ticker,
              type: wasTrailing ? 'trail' : 'signal',
              message: `${wasTrailing ? 'Trailed' : 'New'} ${candleColor} lowest-vol signal (${formatVolCompact(c.volume)} vs ${formatVolCompact(prevMinVol)}): ${bias === 'SHORT' ? 'Sell-Stop' : 'Buy-Stop'} @ ${trigger.toFixed(2)}, SL ${sl.toFixed(2)}, Qty ${quantity}`,
            });
          }
        }
      }
    }

    evaluatedCandles.push({
      ...c,
      index: i,
      ema10: ema,
      dayLowestVolume: runningMinVol === Infinity ? 0 : runningMinVol,
      prevDayLowestVolume: prevMinVol,
      isNoiseWindow,
      isOppositeColor,
      isSignalCandle,
      candleColor,
      statusAtClose: status,
      event: barEvent,
    });
  }

  const lastBar = slice[slice.length - 1];
  const currentPrice = lastBar.close;
  const pctChange = round2(((currentPrice - stock.prevClose) / stock.prevClose) * 100);
  const unrealizedPnl =
    entryPrice !== null && qtyRemaining > 0
      ? round2(
          bias === 'SHORT'
            ? (entryPrice - currentPrice) * qtyRemaining
            : (currentPrice - entryPrice) * qtyRemaining
        )
      : 0;
  realizedPnl = round2(realizedPnl);

  return {
    ticker: stock.ticker,
    company: stock.company,
    prevClose: stock.prevClose,
    currentPrice,
    pctChange,
    pctChangeAt0925: stock.pctChangeAt0925,
    excludedReason,
    status,
    attemptsUsed,
    activeSignal,
    entryPrice,
    entryTime,
    currentSL,
    target1to2,
    qtyInitial,
    qtyRemaining,
    bookedHalf,
    bookedTime,
    exitPrice,
    exitTime,
    exitReason,
    emaPendingExitLevel,
    realizedPnl,
    unrealizedPnl,
    totalPnl: round2(realizedPnl + unrealizedPnl),
    lastSignalNote,
    evaluatedCandles,
    events,
    optionATimeExitNote,
    optionBEmaExitNote,
  };
}

export function getScenarioBias(scenario: ReplayScenario): MarketBias {
  if (scenario.niftyAdvances > scenario.niftyDeclines) return 'LONG';
  if (scenario.niftyDeclines > scenario.niftyAdvances) return 'SHORT';
  return 'NEUTRAL';
}

export function formatVolCompact(val: number): string {
  if (val <= 0) return '-';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return String(Math.round(val));
}

export function parseOhlcvCsv(csvText: string): { candles: Candle[]; error?: string } {
  const lines = csvText
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 4) {
    return { candles: [], error: 'CSV must contain a header row and at least 4 candle rows.' };
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/["']/g, ''));
  const findCol = (names: string[]) => headers.findIndex((h) => names.some((n) => h.includes(n)));

  const tIdx = findCol(['time', 'date', 'timestamp', 'datetime']);
  const oIdx = findCol(['open']);
  const hIdx = findCol(['high']);
  const lIdx = findCol(['low']);
  const cIdx = findCol(['close']);
  const vIdx = findCol(['vol']);

  if ([oIdx, hIdx, lIdx, cIdx, vIdx].some((idx) => idx === -1)) {
    return {
      candles: [],
      error: 'Missing required columns. Expected headers: Time/Date, Open, High, Low, Close, Volume.',
    };
  }

  const candles: Candle[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/["']/g, ''));
    const rawTime = tIdx >= 0 ? cols[tIdx] : SESSION_TIMES[i - 1] ?? `09:${15 + i * 5}`;
    const timeMatch = rawTime.match(/(\d{1,2}:\d{2})/);
    const time = timeMatch ? timeMatch[1].padStart(5, '0') : rawTime.slice(0, 5);
    const open = Number(cols[oIdx]);
    const high = Number(cols[hIdx]);
    const low = Number(cols[lIdx]);
    const close = Number(cols[cIdx]);
    const volume = Number(cols[vIdx]);
    if ([open, high, low, close, volume].some((n) => Number.isNaN(n))) continue;
    candles.push({
      time,
      open: round2(open),
      high: round2(high),
      low: round2(low),
      close: round2(close),
      volume: Math.max(0, Math.round(volume)),
    });
  }

  if (candles.length < 4) {
    return { candles: [], error: 'No valid numeric OHLCV rows could be parsed.' };
  }

  return { candles };
}
