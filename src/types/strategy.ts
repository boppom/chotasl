export type MarketBias = 'LONG' | 'SHORT' | 'NEUTRAL';

export type BiasMode = 'live' | '0925';

export type ExitMode = 'both' | 'time' | 'ema10';

export type DataProviderType = 'yfinance' | 'fyers';

export type RunMode = 'live' | 'backtest';

export type AppTab =
  | 'live'
  | 'nifty'
  | 'hourly'
  | 'bearish'
  | 'alerts'
  | 'backtest'
  | 'fyers'
  | 'replay'
  | 'code'
  | 'cli'
  | 'rules';

export type PythonFileKey = 'nse_screener.py' | 'data_providers.py' | 'requirements.txt' | 'README.md';

export type TradeStatus =
  | 'EXCLUDED'
  | 'WATCHING'
  | 'PENDING TRIGGER'
  | 'TRIGGERED'
  | '1:2 BOOKED'
  | 'SL HIT'
  | 'EXITED (TIME)'
  | 'EXITED (EMA10)'
  | 'LOCKED (MAX SL)';

export interface StrategyConfig {
  riskPerTrade: number;
  triggerBufferPct: number;
  maxMovePct: number;
  maxReentries: number;
  exitMode: ExitMode;
  dataProvider: DataProviderType;
  runMode: RunMode;
  backtestDate: string;
  emaPeriod: number;
  pollBufferSec: number;
  timeExitHm: string;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  riskPerTrade: 1000,
  triggerBufferPct: 0.05,
  maxMovePct: 5.0,
  maxReentries: 2,
  exitMode: 'both',
  dataProvider: 'yfinance',
  runMode: 'backtest',
  backtestDate: '2026-12-18',
  emaPeriod: 10,
  pollBufferSec: 4,
  timeExitHm: '15:15',
};

export interface Candle {
  time: string; // HH:MM IST
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface EvaluatedCandle extends Candle {
  index: number;
  ema10: number | null;
  dayLowestVolume: number;
  prevDayLowestVolume: number | null;
  isNoiseWindow: boolean;
  isOppositeColor: boolean;
  isSignalCandle: boolean;
  candleColor: 'green' | 'red' | 'doji';
  statusAtClose: TradeStatus;
  event?: string;
}

export interface SectorInfo {
  name: string;
  indexSymbol: string;
  changePct: number;
  advances: number;
  declines: number;
}

export interface StockFixture {
  ticker: string;
  company: string;
  prevClose: number;
  pctChangeAt0925: number;
  hitCircuit?: boolean;
  candles: Candle[];
}

export interface ReplayScenario {
  id: string;
  title: string;
  date: string;
  summary: string;
  niftyAdvances: number;
  niftyDeclines: number;
  sectors: SectorInfo[];
  selectedSector: string;
  stocks: StockFixture[];
}

export interface ActiveSignal {
  candleIndex: number;
  candleTime: string;
  candleVolume: number;
  prevDayLowestVolume: number;
  signalHigh: number;
  signalLow: number;
  triggerPrice: number;
  stopLoss: number;
  slPoints: number;
  targetPrice: number;
  quantity: number;
}

export interface TradeSnapshot {
  ticker: string;
  company: string;
  segment?: 'FNO' | 'CASH';
  sectorName?: string;
  prevClose: number;
  currentPrice: number;
  pctChange: number;
  pctChangeAt0925: number;
  excludedReason: string | null;
  status: TradeStatus;
  attemptsUsed: number;
  activeSignal: ActiveSignal | null;
  entryPrice: number | null;
  entryTime: string | null;
  currentSL: number | null;
  target1to2: number | null;
  qtyInitial: number;
  qtyRemaining: number;
  bookedHalf: boolean;
  bookedTime: string | null;
  exitPrice: number | null;
  exitTime: string | null;
  exitReason: string | null;
  emaPendingExitLevel: number | null;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  lastSignalNote: string;
  evaluatedCandles: EvaluatedCandle[];
  events: EventLogItem[];
  optionATimeExitNote: string;
  optionBEmaExitNote: string;
}

export interface EventLogItem {
  candleIndex: number;
  time: string;
  ticker: string;
  type: 'info' | 'signal' | 'trail' | 'entry' | 'book' | 'sl' | 'exit';
  message: string;
}

export type AlertKind =
  | 'LOWEST_VOL_SIGNAL'
  | 'ORDER_TRAILED'
  | 'ENTRY_TRIGGERED'
  | 'TARGET_1_2_BOOKED'
  | 'SL_HIT'
  | 'LOCKED_MAX_SL'
  | 'EXIT_EMA10'
  | 'EXIT_TIME';

export interface TradeAlert {
  id: string;
  kind: AlertKind;
  ticker: string;
  segment?: 'FNO' | 'CASH';
  sectorName?: string;
  fyersSymbol: string;
  bias: MarketBias;
  side: 'BUY' | 'SELL';
  time: string; // candle IST HH:MM
  sessionDate: string;
  title: string;
  message: string;
  candleVolume?: number;
  prevLowestVolume?: number;
  triggerPrice?: number;
  currentSpot?: number;
  stopLoss?: number;
  slPoints?: number;
  targetPrice?: number;
  quantity?: number;
  isLiveActionable: boolean;
}

export interface BreadthStockItem {
  ticker: string;
  pctChangeAt0925: number;
  pctChangeLive: number;
  currentPrice: number;
}

export type MarketDirectionLabel =
  | 'Strong Bullish'
  | 'Mild Bullish'
  | 'Neutral / Choppy'
  | 'Mild Bearish'
  | 'Strong Bearish';

export type BreadthShiftStatus =
  | 'Strengthening Bullish'
  | 'Strengthening Bearish'
  | 'Reversing to Bullish'
  | 'Reversing to Bearish'
  | 'Holding Trend'
  | 'Sideways';

export interface MarketBreadth {
  sampleSize: number;
  advances0925: number;
  declines0925: number;
  unchanged0925: number;
  advancesLive: number;
  declinesLive: number;
  unchangedLive: number;
  adRatio0925: number | null;
  adRatioLive: number | null;
  avgChange0925: number;
  avgChangeLive: number;
  bias0925: MarketBias;
  biasLive: MarketBias;
  directionLabel: MarketDirectionLabel;
  shiftStatus: BreadthShiftStatus;
  guidance: string;
  topGainers: BreadthStockItem[];
  topLosers: BreadthStockItem[];
  stocks: BreadthStockItem[];
}

export interface LiveScanResponse {
  ok: boolean;
  providerUsed: 'yfinance' | 'fyers';
  sessionDate: string;
  fetchedAtIst: string;
  isMarketOpen: boolean;
  marketStatusLabel: string;
  niftyAdvances: number;
  niftyDeclines: number;
  breadthSampleSize: number;
  breadth?: MarketBreadth;
  bias: MarketBias;
  biasMode?: BiasMode;
  optionBias?: 'CE' | 'PE';
  selectedSector: string;
  selectedSectors: { name: string; changePct: number }[];
  sectorChangePct: number;
  sectorRankings: SectorInfo[];
  snapshots: TradeSnapshot[];
  alerts: TradeAlert[];
  warnings: string[];
  cached: boolean;
}

export interface FyersStatusResponse {
  configured: boolean;
  hasClientId: boolean;
  hasAccessToken: boolean;
  hasSecretKey: boolean;
  hasRedirectUriEnv: boolean;
  hasStaticProxy: boolean;
  hasStaticIp: boolean;
  hasTelegram: boolean;
  connectedViaOAuth: boolean;
  tokenSource: 'oauth' | 'env' | 'none';
  fyersId: string | null;
  clientIdMasked: string | null;
  redirectUri: string;
  envVars: string[];
}

export interface BrokerOrderRecord {
  id: string;
  createdAtIst: string;
  mode: 'paper' | 'live';
  instrument?: 'EQUITY' | 'OPTION';
  optionType?: 'CE' | 'PE';
  strike?: number;
  expiryDate?: string;
  contractLabel?: string;
  lotSize?: number;
  lots?: number;
  ticker: string;
  fyersSymbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'STOP_LIMIT' | 'MARKET' | 'LIMIT';
  qty: number;
  entryPrice: number;
  stopLoss: number;
  targetPrice: number;
  slPoints?: number;
  tpPoints?: number;
  exitLegMode?: 'full_target' | 'split_50_50' | 'sl_only';
  brokerOrderIds?: string[];
  status: 'PAPER_PLACED' | 'FYERS_SUBMITTED' | 'FYERS_FAILED' | 'CANCELLED';
  autoTrade?: boolean;
  sourceKind?: 'ALERT_CANDLE' | 'LIVE_ENTRY';
  signalCandleTime?: string;
  signalKey?: string;
  cancelledReason?: string;
  releasedAtIst?: string;
  brokerOrderId?: string;
  brokerMessage: string;
  fyersPayload: Record<string, unknown>;
}

export interface FyersOrderbookItem {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'LIMIT' | 'MARKET' | 'SL-M' | 'SL-L' | 'OTHER';
  status: 'FILLED' | 'PENDING' | 'REJECTED' | 'CANCELLED' | 'TRANSIT' | 'OTHER';
  statusCode: number;
  qty: number;
  filledQty: number;
  remainingQty: number;
  tradedPrice: number;
  limitPrice: number;
  stopPrice: number;
  productType: string;
  orderDateTime: string;
  message: string;
  source: string;
}

export interface FyersOrderbookResponse {
  ok: boolean;
  orders: FyersOrderbookItem[];
  fetchedAtIst: string;
  error?: string;
}

export interface AutoTradeConfig {
  mode: 'paper' | 'live';
  triggerOn: 'ALERT_CANDLE' | 'ENTRY_TRIGGERED';
  lots: number;
  exitLegMode: 'split_50_50' | 'sl_only' | 'full_target';
  orderType: 'MARKET' | 'LIMIT' | 'STOP_LIMIT';
  slippagePct: number;
  maxTradesPerDay: number;
}

export interface AutoTradeLogEntry {
  id: string;
  timeIst: string;
  ticker: string;
  contractLabel: string;
  mode: 'paper' | 'live';
  status: 'PLACED' | 'RELEASED' | 'SKIPPED' | 'ERROR' | 'PAUSED';
  message: string;
}

export type BacktestTimeframe = '1y_60m' | '60d_5m';

export interface BacktestTrade {
  date: string;
  ticker: string;
  segment: 'FNO' | 'CASH';
  sectorName: string;
  side: 'LONG' | 'SHORT';
  entryTime: string;
  entryPrice: number;
  exitTime: string;
  exitPrice: number;
  exitReason: string;
  qty: number;
  capitalMargin: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  returnPct: number;
  rMultiple: number;
  outcome: 'WIN' | 'LOSS' | 'BE';
}

export interface BacktestEquityPoint {
  date: string;
  dayPnl: number;
  dayGrossPnl: number;
  cumulativeNetPnl: number;
  cumulativeGrossPnl: number;
  drawdownAmt: number;
  drawdownPct: number;
  tradesCount: number;
  bias: MarketBias;
  sectors: string[];
}

export interface BacktestMonthlyRow {
  month: string;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  returnPct: number;
}

export interface BacktestBreakdownRow {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnl: number;
  grossPnl: number;
  profitFactor: number | null;
}

export interface BacktestReport {
  ok: boolean;
  timeframe: BacktestTimeframe;
  timeframeLabel: string;
  dataNote: string;
  startDate: string;
  endDate: string;
  tradingDays: number;
  daysWithTrades: number;
  symbolsScanned: number;
  riskPerTrade: number;
  referenceCapital: number;
  includeCharges: boolean;
  exitMode: ExitMode;
  maxReentries: number;
  maxMovePct: number;
  segmentFilter: 'ALL' | 'FNO' | 'CASH';
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number;
  grossPnl: number;
  totalCharges: number;
  netPnl: number;
  netReturnOnRefCapPct: number;
  avgCapitalPerTrade: number;
  profitFactor: number | null;
  avgWinAmt: number;
  avgLossAmt: number;
  avgR: number;
  expectancyAmt: number;
  maxDrawdownAmt: number;
  maxDrawdownPct: number;
  winningDays: number;
  losingDays: number;
  flatDays: number;
  dayWinRatePct: number;
  longestWinStreak: number;
  longestLossStreak: number;
  bestTrade: BacktestTrade | null;
  worstTrade: BacktestTrade | null;
  equityCurve: BacktestEquityPoint[];
  monthly: BacktestMonthlyRow[];
  bySegment: BacktestBreakdownRow[];
  bySide: BacktestBreakdownRow[];
  bySector: BacktestBreakdownRow[];
  recentTrades: BacktestTrade[];
  cached: boolean;
}

export interface SavedSessionSnapshot {
  key: string;
  sessionDate: string;
  bias: MarketBias;
  sectorName: string;
  snapshot: TradeSnapshot;
  lastSeenIst: string;
}
