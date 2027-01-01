// Pure TypeScript port of NSE Futures 1-Hour Bullish/Bearish Scanner,
// Sector Momentum Confirmation, 1H VWAP (45° Angle) + Fibonacci Pivot Engine,
// Option Entry/Exit Ladder & Journal Types (isolated from existing screeners).

export type HourlyScanMode = 'bullish' | 'bearish';
export type HourlyUniverseId = 'all_nse_fno' | 'nifty50_fno' | 'bank_fin_fno' | 'custom';
export type HourlyStrikeKey = 'ce_next' | 'pe_next' | 'ce_atm' | 'pe_atm';

export const NSE_HOURLY_SLOTS = ['09:15', '10:15', '11:15', '12:15', '13:15', '14:15', '15:15'] as const;
export const VWAP_ANGLE_NORM_PCT = 0.25;

export interface HourlyBar {
  ts: number;
  date: string;
  hhmm: string;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  sma?: number | null;
  rsi?: number | null;
  vwap?: number;
  vwapAngleDeg?: number;
}

export interface HourlyRuleMeta {
  id: string;
  timeframe: 'Daily' | '1 Hour';
  expression: string;
  shortLabel: string;
}

export interface HourlyRuleCheck {
  passed: boolean;
  actual: number;
  target: number;
  op: '>' | '<';
}

export interface HourlyFibPivots {
  pp: number;
  r1: number;
  r2: number;
  r3: number;
  s1: number;
  s2: number;
  s3: number;
}

export interface HourlyTargetLevel {
  label: string;
  price: number;
  distancePct: number;
}

export interface HourlyOptionTarget {
  step: number;
  label: string;
  price: number;
  distancePct: number;
  profitPerLot: number;
  tslLabel: string;
  tslPrice: number;
  hit: boolean;
}

export interface HourlyOptionActiveTsl {
  price: number;
  label: string;
  stage: number;
  reason: string;
}

export interface HourlyEntryPlan {
  entrySpotValue: number;
  vwapEntry: number;
  pivotEntryName: string;
  pivotEntryPrice: number;
  pivotDistancePct: number;
  vwapPivotNear: boolean;
  supportRoleLabel: string;
  entryZoneLow: number;
  entryZoneHigh: number;
  strikeStep: number;
  lotSize: number;
  atmStrike: number;
  nextAtmCeStrike: number;
  nextAtmPeStrike: number;
  itmCeStrike: number;
  itmPeStrike: number;
  recommendedContract: string;
  firstTarget: HourlyTargetLevel;
  targets: HourlyTargetLevel[];
}

export interface HourlySectorEntry {
  symbol: string;
  name: string;
  close: number;
  changePct: number;
  rank?: number;
}

export interface HourlySectorSummary {
  topGainers: HourlySectorEntry[];
  topLosers: HourlySectorEntry[];
  allSectors: HourlySectorEntry[];
}

export interface HourlySectorConfirmation {
  indexName: string;
  changePct: number | null;
  confirmed: boolean;
  status: 'TOP_GAINER' | 'TOP_LOSER' | 'NEUTRAL';
  rank: number | null;
  label: string;
}

export interface HourlyScanResultRow {
  symbol: string;
  displaySymbol: string;
  sector: string;
  mode: HourlyScanMode;
  lastPrice: number;
  prevClose: number;
  changePct: number;
  volume: number;
  lastBarTime: string;
  pivots: HourlyFibPivots;
  entryPlan: HourlyEntryPlan;
  daily: {
    close: number;
    sma: number;
    rsi: number;
    refExtreme: number;
  };
  hourly: {
    close: number;
    sma: number;
    rsi: number;
    refExtreme: number;
  };
  ruleResults: Record<string, HourlyRuleCheck>;
  passedRulesCount: number;
  totalEnabledRules: number;
  allPassed: boolean;
  sectorConfirmation: HourlySectorConfirmation;
}

export interface HourlyScanResponse {
  ok: boolean;
  scannedAt: string;
  mode: HourlyScanMode;
  candleSlot: string;
  lastCandleTime: string;
  marketStatus: 'LIVE' | 'CLOSED';
  lastTradingDate: string;
  lastTradingBarTime: string;
  universeId: HourlyUniverseId;
  universeLabel: string;
  scannedCount: number;
  matchedCount: number;
  durationMs: number;
  enabledRules: Record<string, boolean>;
  rulesMeta: HourlyRuleMeta[];
  sectorSummary: HourlySectorSummary;
  results: HourlyScanResultRow[];
  error?: string;
}

export interface HourlyOptionChart {
  key: HourlyStrikeKey;
  contract: string;
  fyersSymbol: string | null;
  contractId: string | null;
  optionsAvailable: boolean;
  strike: number;
  optionType: 'CE' | 'PE';
  strikeLabel: string;
  lotSize: number;
  expiryDate: string;
  expiryLabel: string;
  expiryMonth: string;
  dteDays: number;
  rolledToNextExpiry: boolean;
  impliedVolPct: number;
  priceSource: string;
  deltaApprox: number;
  firstCandleLow: number;
  firstCandleHigh: number;
  entryPremium: number;
  vwapEntry: number;
  currentPremium: number;
  currentVwap: number;
  target1Premium: number;
  spotSlPremium: number;
  capitalPerLot: number;
  stopLossValuePerLot: number;
  targetProfitPerLot: number;
  pivots: HourlyFibPivots;
  pivotsBasis: string;
  supportPivot: HourlyTargetLevel;
  entryZoneLow: number;
  entryZoneHigh: number;
  targets: HourlyOptionTarget[];
  activeTsl: HourlyOptionActiveTsl;
  signalSlot: string;
  nextWaitSlot: string | null;
  touched1015Vwap: boolean;
  touchedCurrentVwap: boolean;
  vwapHitAt: string | null;
  vwapHitTimes: string[];
  triggerSource: string | null;
  angle1015Deg: number;
  angleCurrentDeg: number;
  bestPostAngleDeg: number;
  vwapAngle45Passed: boolean;
  distanceFromVwapPct: number;
  onVwapNow: boolean;
  priceAboveVwap: boolean;
  slIntact: boolean;
  optionBuyReady: boolean;
  bars: HourlyBar[];
}

export interface HourlyIntradayResponse {
  ok: boolean;
  symbol: string;
  displaySymbol: string;
  sector: string;
  optionsAvailable: boolean;
  mode: HourlyScanMode;
  signalSlot: string;
  nextWaitSlot: string | null;
  sessionDate: string;
  expiry: {
    expiryDate: string;
    expiryLabel: string;
    expiryMonth: string;
    dteDays: number;
    rolledToNextExpiry: boolean;
    cycle: string;
  };
  marketStatus: 'LIVE' | 'CLOSED';
  lastTradingDate: string;
  lastTradingBarTime: string;
  spotClose: number;
  prevClose: number;
  spotChangePct: number;
  currentVwap: number;
  hvPct: number;
  entryPlan: HourlyEntryPlan;
  optionCharts: Record<HourlyStrikeKey, HourlyOptionChart>;
  firstCandle: {
    time: string;
    open: number;
    high: number;
    low: number;
    close: number;
  };
  candle1015: {
    found: boolean;
    time: string;
    open: number;
    high: number;
    low: number;
    close: number;
    vwap: number;
    touchedVwap: boolean;
    anyPost1015TouchedVwap: boolean;
    vwapHitAt: string | null;
    vwapHitTimes: string[];
    triggerSource: string | null;
  };
  vwapAngle: {
    at1015Deg: number;
    currentDeg: number;
    bestPost1015Deg: number;
    requiredDeg: number;
    passedAt1015: boolean;
  };
  pivots: HourlyFibPivots;
  nearestPivot: {
    name: string;
    price: number;
    distancePct: number;
    isNear: boolean;
  };
  spotStopLoss: {
    level: number;
    brokenOnLastClose: boolean;
    ruleText: string;
  };
  targets: HourlyTargetLevel[];
  bars: HourlyBar[];
  sectorSummary: HourlySectorSummary;
  sectorConfirmation: HourlySectorConfirmation;
  error?: string;
}

export interface HourlyBacktestTrade {
  date: string;
  symbol: string;
  mode: HourlyScanMode;
  entryTime: string;
  entryPrice: number;
  vwapAtEntry: number;
  vwapAngleDeg: number;
  pivotRef: string;
  targetPrice: number;
  exitTime: string;
  exitPrice: number;
  lotSize: number;
  pnlPoints: number;
  pnlPct: number;
  pnlValue: number;
  exitReason: string;
}

export interface HourlyBacktestMonthlyRow {
  month: string;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  returnPct: number;
  netPnlValue: number;
}

export interface HourlyBacktestResponse {
  ok: boolean;
  mode: HourlyScanMode;
  universeLabel: string;
  windowNote: string;
  requireVwapAngle: boolean;
  requireVwapTouch: boolean;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalReturnPct: number;
  avgWinPct: number;
  avgLossPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalProfitValue: number;
  totalLossValue: number;
  netPnlValue: number;
  maxDrawdownValue: number;
  monthlyBreakdown: HourlyBacktestMonthlyRow[];
  durationMs: number;
  trades: HourlyBacktestTrade[];
  error?: string;
}

export interface HourlyJournalItem {
  id: string;
  date: string;
  stock: string;
  option: string;
  entry: number;
  firstCandleLowSl: number;
  exit: number;
  qty: number;
  pnlInr: number;
  notes: string;
}

export const DEFAULT_HOURLY_ENABLED_RULES: Record<string, boolean> = {
  daily_sma: true,
  daily_bar_1: true,
  daily_bar_2: true,
  daily_bar_3: true,
  daily_bar_4: true,
  daily_bar_5: true,
  hourly_sma: true,
  hourly_bar_1: true,
  hourly_bar_2: true,
  hourly_bar_3: true,
  hourly_bar_4: true,
  hourly_bar_5: true,
  daily_rsi: true,
  hourly_rsi: true,
};

export const HOURLY_SECTOR_INDICES: ReadonlyArray<[string, string]> = [
  ['^NSEBANK', 'Nifty Bank'],
  ['^CNXPSUBANK', 'Nifty PSU Bank'],
  ['^CNXIT', 'Nifty IT'],
  ['^CNXAUTO', 'Nifty Auto'],
  ['^CNXPHARMA', 'Nifty Pharma'],
  ['^CNXMETAL', 'Nifty Metal'],
  ['^CNXFMCG', 'Nifty FMCG'],
  ['^CNXENERGY', 'Nifty Energy'],
  ['^CNXREALTY', 'Nifty Realty'],
  ['^CNXINFRA', 'Nifty Infra'],
];

const PSU_BANKS = new Set(['SBIN.NS', 'BANKBARODA.NS', 'PNB.NS', 'CANBK.NS', 'UNIONBANK.NS']);

const SECTOR_TO_INDEX: Record<string, string> = {
  Banking: 'Nifty Bank',
  NBFC: 'Nifty Bank',
  Financials: 'Nifty Bank',
  Insurance: 'Nifty Bank',
  'Housing Finance': 'Nifty Bank',
  'Power Finance': 'Nifty Bank',
  Cards: 'Nifty Bank',
  Exchange: 'Nifty Bank',
  Depository: 'Nifty Bank',
  Broking: 'Nifty Bank',
  'Financial Tech': 'Nifty Bank',
  'IT Services': 'Nifty IT',
  'ER&D': 'Nifty IT',
  'Auto Tech': 'Nifty IT',
  Internet: 'Nifty IT',
  Fintech: 'Nifty IT',
  'Consumer Tech': 'Nifty IT',
  Auto: 'Nifty Auto',
  'Auto Ancillary': 'Nifty Auto',
  Tyres: 'Nifty Auto',
  Batteries: 'Nifty Auto',
  Pharma: 'Nifty Pharma',
  Healthcare: 'Nifty Pharma',
  Diagnostics: 'Nifty Pharma',
  Metals: 'Nifty Metal',
  'Metals & Mining': 'Nifty Metal',
  FMCG: 'Nifty FMCG',
  Beverages: 'Nifty FMCG',
  QSR: 'Nifty FMCG',
  Consumer: 'Nifty FMCG',
  Retail: 'Nifty FMCG',
  Apparel: 'Nifty FMCG',
  'Consumer Durables': 'Nifty FMCG',
  Electricals: 'Nifty FMCG',
  Hospitality: 'Nifty FMCG',
  Energy: 'Nifty Energy',
  Power: 'Nifty Energy',
  Gas: 'Nifty Energy',
  'Power Exchange': 'Nifty Energy',
  'Real Estate': 'Nifty Realty',
  Infrastructure: 'Nifty Infra',
  Cement: 'Nifty Infra',
  'Capital Goods': 'Nifty Infra',
  Defence: 'Nifty Infra',
  'Travel & Rail': 'Nifty Infra',
  Logistics: 'Nifty Infra',
  Aviation: 'Nifty Infra',
  Telecom: 'Nifty Infra',
  'Telecom Infra': 'Nifty Infra',
  Chemicals: 'Nifty Infra',
  Paints: 'Nifty Infra',
  Agrochem: 'Nifty Infra',
  Fertilizers: 'Nifty Infra',
  Cables: 'Nifty Infra',
  Pipes: 'Nifty Infra',
  EMS: 'Nifty Infra',
  Conglomerate: 'Nifty Infra',
};

export const HOURLY_FUTURES_UNIVERSE: ReadonlyArray<[string, string]> = [
  ['^NSEI', 'Index Futures'],
  ['^NSEBANK', 'Index Futures'],
  ['RELIANCE.NS', 'Energy'],
  ['TCS.NS', 'IT Services'],
  ['HDFCBANK.NS', 'Banking'],
  ['ICICIBANK.NS', 'Banking'],
  ['INFY.NS', 'IT Services'],
  ['SBIN.NS', 'Banking'],
  ['BHARTIARTL.NS', 'Telecom'],
  ['ITC.NS', 'FMCG'],
  ['LT.NS', 'Infrastructure'],
  ['AXISBANK.NS', 'Banking'],
  ['KOTAKBANK.NS', 'Banking'],
  ['HINDUNILVR.NS', 'FMCG'],
  ['BAJFINANCE.NS', 'Financials'],
  ['MARUTI.NS', 'Auto'],
  ['M&M.NS', 'Auto'],
  ['SUNPHARMA.NS', 'Pharma'],
  ['TITAN.NS', 'Consumer'],
  ['ASIANPAINT.NS', 'Chemicals'],
  ['WIPRO.NS', 'IT Services'],
  ['HCLTECH.NS', 'IT Services'],
  ['ULTRACEMCO.NS', 'Cement'],
  ['NTPC.NS', 'Power'],
  ['POWERGRID.NS', 'Power'],
  ['ONGC.NS', 'Energy'],
  ['COALINDIA.NS', 'Metals & Mining'],
  ['ADANIENT.NS', 'Conglomerate'],
  ['ADANIPORTS.NS', 'Infrastructure'],
  ['JSWSTEEL.NS', 'Metals'],
  ['TATASTEEL.NS', 'Metals'],
  ['HINDALCO.NS', 'Metals'],
  ['BAJAJFINSV.NS', 'Financials'],
  ['TECHM.NS', 'IT Services'],
  ['DRREDDY.NS', 'Pharma'],
  ['CIPLA.NS', 'Pharma'],
  ['APOLLOHOSP.NS', 'Healthcare'],
  ['EICHERMOT.NS', 'Auto'],
  ['BAJAJ-AUTO.NS', 'Auto'],
  ['HEROMOTOCO.NS', 'Auto'],
  ['GRASIM.NS', 'Cement'],
  ['INDUSINDBK.NS', 'Banking'],
  ['BRITANNIA.NS', 'FMCG'],
  ['NESTLEIND.NS', 'FMCG'],
  ['TATACONSUM.NS', 'FMCG'],
  ['SBILIFE.NS', 'Insurance'],
  ['HDFCLIFE.NS', 'Insurance'],
  ['SHRIRAMFIN.NS', 'Financials'],
  ['TRENT.NS', 'Retail'],
  ['BEL.NS', 'Defence'],
  ['JIOFIN.NS', 'Financials'],
  ['AMBUJACEM.NS', 'Cement'],
  ['ACC.NS', 'Cement'],
  ['SHREECEM.NS', 'Cement'],
  ['DALBHARAT.NS', 'Cement'],
  ['JKCEMENT.NS', 'Cement'],
  ['BLUESTARCO.NS', 'Consumer Durables'],
  ['PGEL.NS', 'EMS'],
  ['LICI.NS', 'Insurance'],
  ['ICICIGI.NS', 'Insurance'],
  ['ICICIPRULI.NS', 'Insurance'],
  ['COFORGE.NS', 'IT Services'],
  ['PERSISTENT.NS', 'IT Services'],
  ['MPHASIS.NS', 'IT Services'],
  ['LTIM.NS', 'IT Services'],
  ['LTTS.NS', 'ER&D'],
  ['TATAELXSI.NS', 'ER&D'],
  ['KPITTECH.NS', 'Auto Tech'],
  ['TATACOMM.NS', 'Telecom'],
  ['COROMANDEL.NS', 'Fertilizers'],
  ['CHAMBLFERT.NS', 'Fertilizers'],
  ['DLF.NS', 'Real Estate'],
  ['GODREJPROP.NS', 'Real Estate'],
  ['OBEROIRLTY.NS', 'Real Estate'],
  ['PRESTIGE.NS', 'Real Estate'],
  ['LODHA.NS', 'Real Estate'],
  ['FORTIS.NS', 'Healthcare'],
  ['MAXHEALTH.NS', 'Healthcare'],
  ['SYNGENE.NS', 'Healthcare'],
  ['LALPATHLAB.NS', 'Diagnostics'],
  ['HAVELLS.NS', 'Electricals'],
  ['VOLTAS.NS', 'Consumer Durables'],
  ['CROMPTON.NS', 'Electricals'],
  ['DIXON.NS', 'EMS'],
  ['POLYCAB.NS', 'Cables'],
  ['KEI.NS', 'Cables'],
  ['INDHOTEL.NS', 'Hospitality'],
  ['PIDILITIND.NS', 'Chemicals'],
  ['BERGEPAINT.NS', 'Paints'],
  ['SRF.NS', 'Chemicals'],
  ['PIIND.NS', 'Agrochem'],
  ['UPL.NS', 'Agrochem'],
  ['DEEPAKNTR.NS', 'Chemicals'],
  ['NAVINFLUOR.NS', 'Chemicals'],
  ['TATACHEM.NS', 'Chemicals'],
  ['AARTIIND.NS', 'Chemicals'],
  ['BANKBARODA.NS', 'Banking'],
  ['PNB.NS', 'Banking'],
  ['CANBK.NS', 'Banking'],
  ['UNIONBANK.NS', 'Banking'],
  ['IDFCFIRSTB.NS', 'Banking'],
  ['FEDERALBNK.NS', 'Banking'],
  ['AUBANK.NS', 'Banking'],
  ['BANDHANBNK.NS', 'Banking'],
  ['RBLBANK.NS', 'Banking'],
  ['CHOLAFIN.NS', 'NBFC'],
  ['MUTHOOTFIN.NS', 'NBFC'],
  ['MANAPPURAM.NS', 'NBFC'],
  ['M&MFIN.NS', 'NBFC'],
  ['LICHSGFIN.NS', 'Housing Finance'],
  ['PFC.NS', 'Power Finance'],
  ['RECLTD.NS', 'Power Finance'],
  ['SBICARD.NS', 'Cards'],
  ['ABCAPITAL.NS', 'Financials'],
  ['BSE.NS', 'Exchange'],
  ['MCX.NS', 'Exchange'],
  ['CDSL.NS', 'Depository'],
  ['ANGELONE.NS', 'Broking'],
  ['CAMS.NS', 'Financial Tech'],
  ['KFINTECH.NS', 'Financial Tech'],
  ['HAL.NS', 'Defence'],
  ['BHEL.NS', 'Capital Goods'],
  ['SIEMENS.NS', 'Capital Goods'],
  ['ABB.NS', 'Capital Goods'],
  ['CGPOWER.NS', 'Capital Goods'],
  ['CUMMINSIND.NS', 'Capital Goods'],
  ['IRCTC.NS', 'Travel & Rail'],
  ['BPCL.NS', 'Energy'],
  ['IOC.NS', 'Energy'],
  ['GAIL.NS', 'Gas'],
  ['HINDPETRO.NS', 'Energy'],
  ['IGL.NS', 'Gas'],
  ['MGL.NS', 'Gas'],
  ['PETRONET.NS', 'Gas'],
  ['JINDALSTEL.NS', 'Metals'],
  ['SAIL.NS', 'Metals'],
  ['NMDC.NS', 'Metals & Mining'],
  ['VEDL.NS', 'Metals & Mining'],
  ['NATIONALUM.NS', 'Metals'],
  ['HINDCOPPER.NS', 'Metals'],
  ['APLAPOLLO.NS', 'Metals'],
  ['TATAPOWER.NS', 'Power'],
  ['TORNTPOWER.NS', 'Power'],
  ['NHPC.NS', 'Power'],
  ['IEX.NS', 'Power Exchange'],
  ['BHARATFORG.NS', 'Auto Ancillary'],
  ['MOTHERSON.NS', 'Auto Ancillary'],
  ['SONACOMS.NS', 'Auto Ancillary'],
  ['ASHOKLEY.NS', 'Auto'],
  ['ESCORTS.NS', 'Auto'],
  ['TVSMOTOR.NS', 'Auto'],
  ['BALKRISIND.NS', 'Tyres'],
  ['MRF.NS', 'Tyres'],
  ['APOLLOTYRE.NS', 'Tyres'],
  ['EXIDEIND.NS', 'Batteries'],
  ['DABUR.NS', 'FMCG'],
  ['MARICO.NS', 'FMCG'],
  ['GODREJCP.NS', 'FMCG'],
  ['COLPAL.NS', 'FMCG'],
  ['UBL.NS', 'Beverages'],
  ['UNITDSPR.NS', 'Beverages'],
  ['VBL.NS', 'Beverages'],
  ['JUBLFOOD.NS', 'QSR'],
  ['PAGEIND.NS', 'Apparel'],
  ['KALYANKJIL.NS', 'Retail'],
  ['NYKAA.NS', 'Retail'],
  ['ASTRAL.NS', 'Pipes'],
  ['SUPREMEIND.NS', 'Pipes'],
  ['LUPIN.NS', 'Pharma'],
  ['AUROPHARMA.NS', 'Pharma'],
  ['BIOCON.NS', 'Pharma'],
  ['TORNTPHARM.NS', 'Pharma'],
  ['ALKEM.NS', 'Pharma'],
  ['GLENMARK.NS', 'Pharma'],
  ['LAURUSLABS.NS', 'Pharma'],
  ['GRANULES.NS', 'Pharma'],
  ['DIVISLAB.NS', 'Pharma'],
  ['NAUKRI.NS', 'Internet'],
  ['PAYTM.NS', 'Fintech'],
  ['POLICYBZR.NS', 'Fintech'],
  ['DELHIVERY.NS', 'Logistics'],
  ['CONCOR.NS', 'Logistics'],
  ['INDIGO.NS', 'Aviation'],
  ['GMRAIRPORT.NS', 'Infrastructure'],
  ['INDUSTOWER.NS', 'Telecom Infra'],
  ['IDEA.NS', 'Telecom'],
  ['COCHINSHIP.NS', 'Defence'],
  ['MAZDOCK.NS', 'Defence'],
  ['BDL.NS', 'Defence'],
  ['SOLARINDS.NS', 'Defence'],
  ['HUDCO.NS', 'Financials'],
  ['IRFC.NS', 'Financials'],
  ['HDFCAMC.NS', 'Financials'],
  ['IIFL.NS', 'Financials'],
  ['PNBHOUSING.NS', 'Housing Finance'],
  ['POONAWALLA.NS', 'NBFC'],
  ['MFSL.NS', 'Insurance'],
  ['YESBANK.NS', 'Banking'],
  ['IREDA.NS', 'Power Finance'],
  ['NBCC.NS', 'Infrastructure'],
  ['RVNL.NS', 'Infrastructure'],
  ['TITAGARH.NS', 'Capital Goods'],
  ['SJVN.NS', 'Power'],
  ['JSWENERGY.NS', 'Power'],
  ['SUZLON.NS', 'Power'],
  ['ADANIENSOL.NS', 'Power'],
  ['ADANIGREEN.NS', 'Power'],
  ['TIINDIA.NS', 'Auto Ancillary'],
  ['UNOMINDA.NS', 'Auto Ancillary'],
  ['DMART.NS', 'Retail'],
  ['MANKIND.NS', 'Pharma'],
  ['ZYDUSLIFE.NS', 'Pharma'],
  ['PATANJALI.NS', 'FMCG'],
  ['OIL.NS', 'Energy'],
];

export const SYMBOL_TO_RAW_SECTOR: Record<string, string> = Object.fromEntries(HOURLY_FUTURES_UNIVERSE);

const STRIKE_STEP_OVERRIDES: Record<string, number> = {
  '^NSEI': 50,
  '^NSEBANK': 100,
  'TATASTEEL.NS': 5,
  'COALINDIA.NS': 5,
  'TATAPOWER.NS': 5,
  'COCHINSHIP.NS': 20,
  'HDFCBANK.NS': 10,
  'ICICIBANK.NS': 10,
  'AXISBANK.NS': 20,
  'SBIN.NS': 10,
  'RELIANCE.NS': 20,
};

export const FALLBACK_NSE_LOT_SIZES: Record<string, number> = {
  '^NSEI': 75,
  '^NSEBANK': 30,
  'ADANIENT.NS': 300,
  'ADANIPORTS.NS': 475,
  'AMBUJACEM.NS': 1050,
  'APOLLOHOSP.NS': 125,
  'ASIANPAINT.NS': 250,
  'AXISBANK.NS': 625,
  'BAJAJ-AUTO.NS': 75,
  'BAJAJFINSV.NS': 500,
  'BAJFINANCE.NS': 125,
  'BANKBARODA.NS': 2925,
  'BEL.NS': 2850,
  'BHARTIARTL.NS': 475,
  'BPCL.NS': 1800,
  'CIPLA.NS': 325,
  'COALINDIA.NS': 1350,
  'COFORGE.NS': 375,
  'DLF.NS': 825,
  'DRREDDY.NS': 625,
  'EICHERMOT.NS': 175,
  'GRASIM.NS': 250,
  'HAL.NS': 150,
  'HAVELLS.NS': 500,
  'HCLTECH.NS': 350,
  'HDFCBANK.NS': 550,
  'HDFCLIFE.NS': 1100,
  'HEROMOTOCO.NS': 150,
  'HINDALCO.NS': 1400,
  'HINDUNILVR.NS': 300,
  'ICICIBANK.NS': 700,
  'INDHOTEL.NS': 1000,
  'INDUSINDBK.NS': 500,
  'INFY.NS': 400,
  'ITC.NS': 1600,
  'JSWSTEEL.NS': 675,
  'KOTAKBANK.NS': 400,
  'LT.NS': 150,
  'M&M.NS': 200,
  'MARUTI.NS': 50,
  'NTPC.NS': 1500,
  'ONGC.NS': 2250,
  'PERSISTENT.NS': 100,
  'PIDILITIND.NS': 250,
  'PNB.NS': 8000,
  'POWERGRID.NS': 1900,
  'RELIANCE.NS': 500,
  'SBIN.NS': 750,
  'SHREECEM.NS': 25,
  'SUNPHARMA.NS': 350,
  'TATACONSUM.NS': 550,
  'TATAPOWER.NS': 1450,
  'TATASTEEL.NS': 5500,
  'TCS.NS': 175,
  'TECHM.NS': 600,
  'TITAN.NS': 175,
  'TRENT.NS': 100,
  'ULTRACEMCO.NS': 100,
  'WIPRO.NS': 3000,
};

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function fmtStrike(val: number): number {
  const r = round2(val);
  return Math.abs(r - Math.round(r)) < 1e-6 ? Math.round(r) : r;
}

export function normalizeHourlySymbol(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (s === 'NIFTY' || s === 'NIFTY50' || s === 'NIFTY 50' || s === '^NSEI') return '^NSEI';
  if (s === 'BANKNIFTY' || s === 'BANK NIFTY' || s === '^NSEBANK') return '^NSEBANK';
  if (!s.includes('.') && !s.startsWith('^')) return `${s}.NS`;
  return s;
}

export function hourlyDisplayName(symbol: string): string {
  if (symbol === '^NSEI') return 'NIFTY';
  if (symbol === '^NSEBANK') return 'BANKNIFTY';
  return symbol.replace(/\.NS$/i, '');
}

export function mapSectorIndexName(symbol: string, rawSector: string): string {
  if (symbol === '^NSEBANK') return 'Nifty Bank';
  if (PSU_BANKS.has(symbol)) return 'Nifty PSU Bank';
  return SECTOR_TO_INDEX[rawSector] ?? 'Nifty Infra';
}

export function getHourlyRulesMeta(mode: HourlyScanMode): HourlyRuleMeta[] {
  if (mode === 'bearish') {
    return [
      { id: 'daily_sma', timeframe: 'Daily', expression: 'Daily Close Less than Daily Sma( Daily Close , 20 )', shortLabel: 'D Close < SMA(20)' },
      { id: 'daily_bar_1', timeframe: 'Daily', expression: 'Daily Close Less than 1 day ago Low', shortLabel: 'D Close < Low[-1]' },
      { id: 'daily_bar_2', timeframe: 'Daily', expression: 'Daily Close Less than 2 days ago Low', shortLabel: 'D Close < Low[-2]' },
      { id: 'daily_bar_3', timeframe: 'Daily', expression: 'Daily Close Less than 3 days ago Low', shortLabel: 'D Close < Low[-3]' },
      { id: 'daily_bar_4', timeframe: 'Daily', expression: 'Daily Close Less than 4 days ago Low', shortLabel: 'D Close < Low[-4]' },
      { id: 'daily_bar_5', timeframe: 'Daily', expression: 'Daily Close Less than 5 days ago Low', shortLabel: 'D Close < Low[-5]' },
      { id: 'hourly_sma', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [0] 1 hour Sma( [0] 1 hour Close , 20 )', shortLabel: '1H Close < SMA(20)' },
      { id: 'hourly_bar_1', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [-1] 1 hour Low', shortLabel: '1H Close < Low[-1]' },
      { id: 'hourly_bar_2', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [-2] 1 hour Low', shortLabel: '1H Close < Low[-2]' },
      { id: 'hourly_bar_3', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [-3] 1 hour Low', shortLabel: '1H Close < Low[-3]' },
      { id: 'hourly_bar_4', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [-4] 1 hour Low', shortLabel: '1H Close < Low[-4]' },
      { id: 'hourly_bar_5', timeframe: '1 Hour', expression: '[0] 1 hour Close Less than [-5] 1 hour Low', shortLabel: '1H Close < Low[-5]' },
      { id: 'daily_rsi', timeframe: 'Daily', expression: 'Daily Rsi(14) Less than Number 40', shortLabel: 'Daily RSI(14) < 40' },
      { id: 'hourly_rsi', timeframe: '1 Hour', expression: '[0] 1 hour Rsi(14) Less than Number 40', shortLabel: '1H RSI(14) < 40' },
    ];
  }
  return [
    { id: 'daily_sma', timeframe: 'Daily', expression: 'Daily Close Greater than Daily Sma( Daily Close , 20 )', shortLabel: 'D Close > SMA(20)' },
    { id: 'daily_bar_1', timeframe: 'Daily', expression: 'Daily Close Greater than 1 day ago High', shortLabel: 'D Close > High[-1]' },
    { id: 'daily_bar_2', timeframe: 'Daily', expression: 'Daily Close Greater than 2 days ago High', shortLabel: 'D Close > High[-2]' },
    { id: 'daily_bar_3', timeframe: 'Daily', expression: 'Daily Close Greater than 3 days ago High', shortLabel: 'D Close > High[-3]' },
    { id: 'daily_bar_4', timeframe: 'Daily', expression: 'Daily Close Greater than 4 days ago High', shortLabel: 'D Close > High[-4]' },
    { id: 'daily_bar_5', timeframe: 'Daily', expression: 'Daily Close Greater than 5 days ago High', shortLabel: 'D Close > High[-5]' },
    { id: 'hourly_sma', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [0] 1 hour Sma( [0] 1 hour Close , 20 )', shortLabel: '1H Close > SMA(20)' },
    { id: 'hourly_bar_1', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [-1] 1 hour High', shortLabel: '1H Close > High[-1]' },
    { id: 'hourly_bar_2', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [-2] 1 hour High', shortLabel: '1H Close > High[-2]' },
    { id: 'hourly_bar_3', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [-3] 1 hour High', shortLabel: '1H Close > High[-3]' },
    { id: 'hourly_bar_4', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [-4] 1 hour High', shortLabel: '1H Close > High[-4]' },
    { id: 'hourly_bar_5', timeframe: '1 Hour', expression: '[0] 1 hour Close Greater than [-5] 1 hour High', shortLabel: '1H Close > High[-5]' },
    { id: 'daily_rsi', timeframe: 'Daily', expression: 'Daily Rsi(14) Greater than Number 60', shortLabel: 'Daily RSI(14) > 60' },
    { id: 'hourly_rsi', timeframe: '1 Hour', expression: '[0] 1 hour Rsi(14) Greater than Number 60', shortLabel: '1H RSI(14) > 60' },
  ];
}

export function getNseStrikeStep(symbol: string, price: number): number {
  if (symbol in STRIKE_STEP_OVERRIDES) return STRIKE_STEP_OVERRIDES[symbol];
  if (price < 50) return 1;
  if (price < 150) return 2.5;
  if (price < 450) return 5;
  if (price < 1000) return 10;
  if (price < 2500) return 20;
  if (price < 5000) return 50;
  if (price < 10000) return 100;
  return 200;
}

export function getFallbackLotSize(symbol: string, spotPrice: number): number {
  if (FALLBACK_NSE_LOT_SIZES[symbol]) return FALLBACK_NSE_LOT_SIZES[symbol];
  const approx = Math.round(650000 / Math.max(20, spotPrice) / 25) * 25;
  return Math.max(25, approx);
}

export function buildHourlyUniverse(
  universeId: HourlyUniverseId,
  customSymbols?: string[]
): { label: string; items: Array<[string, string]> } {
  if (universeId === 'custom' && customSymbols?.length) {
    const seen = new Set<string>();
    const out: Array<[string, string]> = [];
    for (const raw of customSymbols) {
      if (!raw.trim()) continue;
      const sym = normalizeHourlySymbol(raw);
      if (!seen.has(sym)) {
        seen.add(sym);
        out.push([sym, SYMBOL_TO_RAW_SECTOR[sym] ?? 'Custom']);
      }
    }
    return { label: 'Custom Watchlist', items: out };
  }

  if (universeId === 'bank_fin_fno') {
    const bankSectors = new Set([
      'Banking',
      'NBFC',
      'Financials',
      'Insurance',
      'Housing Finance',
      'Power Finance',
      'Cards',
      'Exchange',
      'Depository',
      'Broking',
      'Financial Tech',
    ]);
    return {
      label: 'Banking & Financials F&O',
      items: HOURLY_FUTURES_UNIVERSE.filter(
        ([sym, sec]) => bankSectors.has(sec) || sym === '^NSEBANK'
      ),
    };
  }

  if (universeId === 'nifty50_fno') {
    return {
      label: 'Nifty 50 & Index Futures',
      items: HOURLY_FUTURES_UNIVERSE.slice(0, 51),
    };
  }

  return { label: 'Full NSE Futures + Indices', items: [...HOURLY_FUTURES_UNIVERSE] };
}

export function normalizeNseHourlyBars(bars: HourlyBar[]): HourlyBar[] {
  const out: HourlyBar[] = [];
  for (const b of bars) {
    const [hhStr, mmStr] = b.hhmm.split(':');
    const totalM = Number(hhStr) * 60 + Number(mmStr);
    let bucketIdx = 0;
    if (totalM >= 9 * 60 + 15) {
      bucketIdx = Math.min(6, Math.floor((totalM - (9 * 60 + 15)) / 60));
    }
    const bM = 9 * 60 + 15 + bucketIdx * 60;
    const bHhmm = `${String(Math.floor(bM / 60)).padStart(2, '0')}:${String(bM % 60).padStart(2, '0')}`;
    const prev = out[out.length - 1];
    if (prev && prev.date === b.date && prev.hhmm === bHhmm) {
      prev.high = round2(Math.max(prev.high, b.high));
      prev.low = round2(Math.min(prev.low, b.low));
      prev.close = round2(b.close);
      prev.volume = Math.max(0, Math.round(prev.volume + b.volume));
    } else {
      out.push({
        ...b,
        hhmm: bHhmm,
        time: `${b.date} ${bHhmm}`,
      });
    }
  }
  return out;
}

export function computeSmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let running = 0;
  for (let i = 0; i < period; i++) running += values[i];
  out[period - 1] = running / period;
  for (let i = period; i < values.length; i++) {
    running += values[i] - values[i - period];
    out[i] = running / period;
  }
  return out;
}

export function computeWilderRsiSeries(closes: number[], period = 14): Array<number | null> {
  const n = closes.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (period <= 0 || n <= period) return out;

  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < period; i++) {
    avgGain += gains[i];
    avgLoss += losses[i];
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? (avgGain > 0 ? 100 : 50) : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period; i < gains.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    out[i + 1] = avgLoss === 0 ? (avgGain > 0 ? 100 : 50) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function enrichHourlyBars(bars: HourlyBar[], smaPeriod = 20, rsiPeriod = 14): HourlyBar[] {
  const closes = bars.map((b) => b.close);
  const smas = computeSmaSeries(closes, smaPeriod);
  const rsis = computeWilderRsiSeries(closes, rsiPeriod);
  return bars.map((bar, i) => ({
    ...bar,
    sma: smas[i] != null ? round2(smas[i] as number) : null,
    rsi: rsis[i] != null ? round2(rsis[i] as number) : null,
  }));
}

export function computeFibonacciPivots(prevHigh: number, prevLow: number, prevClose: number): HourlyFibPivots {
  const pp = (prevHigh + prevLow + prevClose) / 3;
  const rng = prevHigh - prevLow;
  return {
    pp: round2(pp),
    r1: round2(pp + 0.382 * rng),
    r2: round2(pp + 0.618 * rng),
    r3: round2(pp + 1.0 * rng),
    s1: round2(pp - 0.382 * rng),
    s2: round2(pp - 0.618 * rng),
    s3: round2(pp - 1.0 * rng),
  };
}

export function computeVwapWithAngle(
  sessionBars: HourlyBar[],
  normPct = VWAP_ANGLE_NORM_PCT
): HourlyBar[] {
  const hasRealVolume = sessionBars.some((b) => (b.volume || 0) > 0);
  let cumPv = 0;
  let cumVol = 0;
  let prevVwap: number | null = null;
  return sessionBars.map((bar) => {
    const tp = (bar.high + bar.low + bar.close) / 3;
    const vol = hasRealVolume ? Math.max(0, Math.round(bar.volume || 0)) : 1;
    cumPv += tp * vol;
    cumVol += vol;
    const vwapVal = cumVol > 0 ? round2(cumPv / cumVol) : round2(tp);
    let angleDeg = 0;
    if (prevVwap !== null && prevVwap > 0) {
      const pctSlope = ((vwapVal - prevVwap) / prevVwap) * 100;
      angleDeg = Number(((Math.atan(pctSlope / Math.max(0.05, normPct)) * 180) / Math.PI).toFixed(1));
    }
    prevVwap = vwapVal;
    return { ...bar, vwap: vwapVal, vwapAngleDeg: angleDeg };
  });
}

export function touchesLevel(bar: HourlyBar, level: number, tolPct = 0.45): boolean {
  if (level <= 0) return false;
  if (bar.low <= level && level <= bar.high) return true;
  const distPct =
    (Math.min(Math.abs(bar.low - level), Math.abs(bar.high - level), Math.abs(bar.close - level)) / level) *
    100;
  return distPct <= tolPct;
}

export function evaluateHourlyRuleSnapshot(
  dailyEnriched: HourlyBar[],
  hourlyEnriched: HourlyBar[],
  mode: HourlyScanMode,
  enabledRules: Record<string, boolean>
): {
  ruleChecks: Record<string, HourlyRuleCheck>;
  passedCount: number;
  totalEnabled: number;
  allPassed: boolean;
  dRefExtreme: number;
  hRefExtreme: number;
} | null {
  if (dailyEnriched.length < 22 || hourlyEnriched.length < 22) return null;
  const dLast = dailyEnriched[dailyEnriched.length - 1];
  const hLast = hourlyEnriched[hourlyEnriched.length - 1];
  if (dLast.sma == null || dLast.rsi == null || hLast.sma == null || hLast.rsi == null) return null;

  const dClose = dLast.close;
  const hClose = hLast.close;
  const isBullish = mode !== 'bearish';
  const ruleChecks: Record<string, HourlyRuleCheck> = {};
  let dRefExtreme = 0;
  let hRefExtreme = 0;

  if (isBullish) {
    const dPrevRefs = [1, 2, 3, 4, 5].map((k) => dailyEnriched[dailyEnriched.length - 1 - k].high);
    const hPrevRefs = [1, 2, 3, 4, 5].map((k) => hourlyEnriched[hourlyEnriched.length - 1 - k].high);
    ruleChecks.daily_sma = { passed: dClose > dLast.sma, actual: dClose, target: dLast.sma, op: '>' };
    ruleChecks.hourly_sma = { passed: hClose > hLast.sma, actual: hClose, target: hLast.sma, op: '>' };
    for (let k = 1; k <= 5; k++) {
      ruleChecks[`daily_bar_${k}`] = { passed: dClose > dPrevRefs[k - 1], actual: dClose, target: dPrevRefs[k - 1], op: '>' };
      ruleChecks[`hourly_bar_${k}`] = { passed: hClose > hPrevRefs[k - 1], actual: hClose, target: hPrevRefs[k - 1], op: '>' };
    }
    ruleChecks.daily_rsi = { passed: dLast.rsi > 60, actual: dLast.rsi, target: 60, op: '>' };
    ruleChecks.hourly_rsi = { passed: hLast.rsi > 60, actual: hLast.rsi, target: 60, op: '>' };
    dRefExtreme = round2(Math.max(...dPrevRefs));
    hRefExtreme = round2(Math.max(...hPrevRefs));
  } else {
    const dPrevRefs = [1, 2, 3, 4, 5].map((k) => dailyEnriched[dailyEnriched.length - 1 - k].low);
    const hPrevRefs = [1, 2, 3, 4, 5].map((k) => hourlyEnriched[hourlyEnriched.length - 1 - k].low);
    ruleChecks.daily_sma = { passed: dClose < dLast.sma, actual: dClose, target: dLast.sma, op: '<' };
    ruleChecks.hourly_sma = { passed: hClose < hLast.sma, actual: hClose, target: hLast.sma, op: '<' };
    for (let k = 1; k <= 5; k++) {
      ruleChecks[`daily_bar_${k}`] = { passed: dClose < dPrevRefs[k - 1], actual: dClose, target: dPrevRefs[k - 1], op: '<' };
      ruleChecks[`hourly_bar_${k}`] = { passed: hClose < hPrevRefs[k - 1], actual: hClose, target: hPrevRefs[k - 1], op: '<' };
    }
    ruleChecks.daily_rsi = { passed: dLast.rsi < 40, actual: dLast.rsi, target: 40, op: '<' };
    ruleChecks.hourly_rsi = { passed: hLast.rsi < 40, actual: hLast.rsi, target: 40, op: '<' };
    dRefExtreme = round2(Math.min(...dPrevRefs));
    hRefExtreme = round2(Math.min(...hPrevRefs));
  }

  const activeIds = Object.entries(enabledRules)
    .filter(([id, on]) => on && id in ruleChecks)
    .map(([id]) => id);
  const passedCount = activeIds.filter((id) => ruleChecks[id].passed).length;
  const totalEnabled = activeIds.length;
  return {
    ruleChecks,
    passedCount,
    totalEnabled,
    allPassed: totalEnabled > 0 && passedCount === totalEnabled,
    dRefExtreme,
    hRefExtreme,
  };
}

export function computeSectorConfirmation(
  symbol: string,
  rawSector: string,
  mode: HourlyScanMode,
  sectorSummary: HourlySectorSummary
): HourlySectorConfirmation {
  const indexName = mapSectorIndexName(symbol, rawSector);
  const allMap = new Map(sectorSummary.allSectors.map((s) => [s.name, s.changePct]));
  const gainersMap = new Map(sectorSummary.topGainers.map((s) => [s.name, s]));
  const losersMap = new Map(sectorSummary.topLosers.map((s) => [s.name, s]));
  const sectorChg = allMap.get(indexName) ?? null;

  if (mode === 'bullish') {
    const g = gainersMap.get(indexName);
    if (g) {
      return {
        indexName,
        changePct: g.changePct,
        confirmed: true,
        status: 'TOP_GAINER',
        rank: g.rank ?? null,
        label: `Top #${g.rank} Gainer (${indexName})`,
      };
    }
    const l = losersMap.get(indexName);
    if (l) {
      return {
        indexName,
        changePct: l.changePct,
        confirmed: false,
        status: 'TOP_LOSER',
        rank: l.rank ?? null,
        label: `In Top #${l.rank} Loser (${indexName})`,
      };
    }
  } else {
    const l = losersMap.get(indexName);
    if (l) {
      return {
        indexName,
        changePct: l.changePct,
        confirmed: true,
        status: 'TOP_LOSER',
        rank: l.rank ?? null,
        label: `Top #${l.rank} Loser (${indexName})`,
      };
    }
    const g = gainersMap.get(indexName);
    if (g) {
      return {
        indexName,
        changePct: g.changePct,
        confirmed: false,
        status: 'TOP_GAINER',
        rank: g.rank ?? null,
        label: `In Top #${g.rank} Gainer (${indexName})`,
      };
    }
  }

  return {
    indexName,
    changePct: sectorChg,
    confirmed: false,
    status: 'NEUTRAL',
    rank: null,
    label: indexName,
  };
}

export function computeOptionEntryPlan(params: {
  symbol: string;
  currentVwap: number;
  spotClose: number;
  pivots: HourlyFibPivots;
  mode: HourlyScanMode;
  prevRange?: number;
  strikes?: number[];
  lotSizeOverride?: number;
}): HourlyEntryPlan {
  const { symbol, currentVwap, spotClose, pivots, mode, prevRange, strikes, lotSizeOverride } = params;
  const isBullish = mode !== 'bearish';
  const pivotItems: Array<[string, number]> = [
    ['S3', pivots.s3],
    ['S2', pivots.s2],
    ['S1', pivots.s1],
    ['PP', pivots.pp],
    ['R1', pivots.r1],
    ['R2', pivots.r2],
    ['R3', pivots.r3],
  ];

  let nearestPName = pivotItems[0][0];
  let nearestPVal = pivotItems[0][1];
  let bestDist = Math.abs(currentVwap - nearestPVal);
  for (const [n, v] of pivotItems) {
    const d = Math.abs(currentVwap - v);
    if (d < bestDist) {
      bestDist = d;
      nearestPName = n;
      nearestPVal = v;
    }
  }
  const pivotDistPct = currentVwap > 0 ? round2((Math.abs(currentVwap - nearestPVal) / currentVwap) * 100) : 0;
  const vwapPivotNear = pivotDistPct <= 0.75;

  const entrySpot = round2(currentVwap > 0 ? currentVwap : spotClose);
  const entryZoneLow = vwapPivotNear ? round2(Math.min(entrySpot, nearestPVal)) : entrySpot;
  const entryZoneHigh = vwapPivotNear ? round2(Math.max(entrySpot, nearestPVal)) : entrySpot;
  const supportRoleLabel = isBullish
    ? vwapPivotNear
      ? `Dual Support: VWAP + ${nearestPName}`
      : 'VWAP Support'
    : vwapPivotNear
    ? `Dual Resistance: VWAP + ${nearestPName}`
    : 'VWAP Resistance';

  const atmRef = spotClose > 0 ? spotClose : entrySpot;
  const step = getNseStrikeStep(symbol, atmRef);
  const vwapRaw = Math.round(entrySpot / step) * step;

  let atmStrike = fmtStrike(Math.round(atmRef / step) * step);
  let nextCeStrike = fmtStrike(vwapRaw + step);
  let nextPeStrike = fmtStrike(vwapRaw - step);

  if (strikes && strikes.length > 0) {
    atmStrike = fmtStrike(
      strikes.reduce((best, s) => (Math.abs(s - atmRef) < Math.abs(best - atmRef) ? s : best), strikes[0])
    );
    const ceCands = strikes.filter((s) => s > vwapRaw);
    const peCands = strikes.filter((s) => s < vwapRaw);
    if (ceCands.length > 0) nextCeStrike = fmtStrike(ceCands[0]);
    if (peCands.length > 0) nextPeStrike = fmtStrike(peCands[peCands.length - 1]);
  }

  const rngEst = prevRange && prevRange > 0 ? prevRange : Math.max(1, pivots.r3 - pivots.pp);
  const bullishFloor = vwapPivotNear ? Math.max(entrySpot, nearestPVal) : entrySpot;
  const bearishCeiling = vwapPivotNear ? Math.min(entrySpot, nearestPVal) : entrySpot;

  let candTargets: HourlyTargetLevel[];
  if (isBullish) {
    const orderedUp: Array<[string, number]> = [
      ['S3', pivots.s3],
      ['S2', pivots.s2],
      ['S1', pivots.s1],
      ['PP', pivots.pp],
      ['R1', pivots.r1],
      ['R2', pivots.r2],
      ['R3', pivots.r3],
      ['R4', round2(pivots.pp + 1.618 * rngEst)],
    ];
    candTargets = orderedUp
      .filter(([name, val]) => (!vwapPivotNear || name !== nearestPName) && val > bullishFloor * 1.002)
      .map(([label, price]) => ({
        label,
        price: round2(price),
        distancePct: round2(((price - entrySpot) / Math.max(0.01, entrySpot)) * 100),
      }));
  } else {
    const orderedDown: Array<[string, number]> = [
      ['R3', pivots.r3],
      ['R2', pivots.r2],
      ['R1', pivots.r1],
      ['PP', pivots.pp],
      ['S1', pivots.s1],
      ['S2', pivots.s2],
      ['S3', pivots.s3],
      ['S4', round2(pivots.pp - 1.618 * rngEst)],
    ];
    candTargets = orderedDown
      .filter(([name, val]) => (!vwapPivotNear || name !== nearestPName) && val < bearishCeiling * 0.998)
      .map(([label, price]) => ({
        label,
        price: round2(price),
        distancePct: round2(((entrySpot - price) / Math.max(0.01, entrySpot)) * 100),
      }));
  }

  if (candTargets.length === 0) {
    candTargets = [
      {
        label: 'Fib Ext',
        price: round2(entrySpot * (isBullish ? 1.012 : 0.988)),
        distancePct: 1.2,
      },
    ];
  }

  const lotSize = lotSizeOverride && lotSizeOverride > 0 ? lotSizeOverride : getFallbackLotSize(symbol, atmRef);
  return {
    entrySpotValue: entrySpot,
    vwapEntry: round2(currentVwap),
    pivotEntryName: nearestPName,
    pivotEntryPrice: round2(nearestPVal),
    pivotDistancePct: pivotDistPct,
    vwapPivotNear,
    supportRoleLabel,
    entryZoneLow,
    entryZoneHigh,
    strikeStep: fmtStrike(step),
    lotSize,
    atmStrike,
    nextAtmCeStrike: nextCeStrike,
    nextAtmPeStrike: nextPeStrike,
    itmCeStrike: nextPeStrike,
    itmPeStrike: nextCeStrike,
    recommendedContract: isBullish ? `${nextCeStrike} CE` : `${nextPeStrike} PE`,
    firstTarget: candTargets[0],
    targets: candTargets.slice(0, 3),
  };
}

// Fast Abramowitz-Stegun error function approximation for BSM option pricing
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

export function computeRealizedHv(dailyBars: HourlyBar[]): number {
  const closes = dailyBars.slice(-22).map((b) => b.close).filter((c) => c > 0);
  if (closes.length < 5) return 0.28;
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 3) return 0.28;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1);
  const hv = Math.sqrt(variance) * Math.sqrt(252);
  return Number(Math.min(0.85, Math.max(0.18, hv)).toFixed(4));
}

export function bsmOptionPrice(
  spot: number,
  strike: number,
  optType: 'CE' | 'PE',
  sigma: number,
  tYears = 7 / 365,
  r = 0.065
): { price: number; delta: number } {
  if (spot <= 0 || strike <= 0 || sigma <= 0 || tYears <= 0) {
    const intrinsic = optType === 'CE' ? Math.max(0.05, spot - strike) : Math.max(0.05, strike - spot);
    return { price: round2(intrinsic), delta: optType === 'CE' ? 0.5 : -0.5 };
  }
  const sqrtT = Math.sqrt(tYears);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * tYears) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const disc = Math.exp(-r * tYears);
  if (optType === 'CE') {
    const px = spot * normCdf(d1) - strike * disc * normCdf(d2);
    return { price: round2(Math.max(0.15, px)), delta: round2(normCdf(d1)) };
  }
  const px = strike * disc * normCdf(-d2) - spot * normCdf(-d1);
  return { price: round2(Math.max(0.15, px)), delta: round2(normCdf(d1) - 1) };
}

export function solveImpliedVol(
  targetLtp: number,
  spot: number,
  strike: number,
  optType: 'CE' | 'PE',
  tYears: number,
  fallbackSigma = 0.28
): number {
  if (targetLtp <= 0 || spot <= 0 || strike <= 0 || tYears <= 0) return fallbackSigma;
  const intrinsic = optType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  if (targetLtp <= intrinsic + 0.05) return fallbackSigma;
  let lo = 0.08;
  let hi = 1.5;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    const { price } = bsmOptionPrice(spot, strike, optType, mid, tYears);
    if (price < targetLtp) lo = mid;
    else hi = mid;
  }
  return Number((0.5 * (lo + hi)).toFixed(4));
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function lastTuesdayOfMonth(year: number, monthIdx0: number): Date {
  const lastDay = new Date(Date.UTC(year, monthIdx0 + 1, 0));
  while (lastDay.getUTCDay() !== 2) {
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  }
  return lastDay;
}

export function resolveActiveNseExpiry(symbol: string, sessionDateStr: string): {
  expiryDate: string;
  expiryLabel: string;
  expiryMonth: string;
  dteDays: number;
  rolledToNextExpiry: boolean;
  cycle: string;
} {
  const [y, m, d] = sessionDateStr.slice(0, 10).split('-').map(Number);
  const sessDate = new Date(Date.UTC(y || 2027, (m || 1) - 1, d || 1));
  const isWeeklyIndex = symbol === '^NSEI';
  let activeExp: Date;
  let rolled = false;

  if (isWeeklyIndex) {
    const daysUntilTue = (2 - sessDate.getUTCDay() + 7) % 7;
    const curExp = new Date(sessDate.getTime());
    curExp.setUTCDate(curExp.getUTCDate() + daysUntilTue);
    activeExp = curExp;
  } else {
    const curMonthExp = lastTuesdayOfMonth(sessDate.getUTCFullYear(), sessDate.getUTCMonth());
    if (sessDate.getTime() > curMonthExp.getTime()) {
      const nextYear = sessDate.getUTCMonth() === 11 ? sessDate.getUTCFullYear() + 1 : sessDate.getUTCFullYear();
      const nextMonth = (sessDate.getUTCMonth() + 1) % 12;
      activeExp = lastTuesdayOfMonth(nextYear, nextMonth);
      rolled = true;
    } else {
      activeExp = curMonthExp;
    }
  }

  const expiryDate = activeExp.toISOString().slice(0, 10);
  const expiryMonth = MONTH_NAMES[activeExp.getUTCMonth()];
  const expiryLabel = `${String(activeExp.getUTCDate()).padStart(2, '0')} ${expiryMonth}`;
  const dteDays = Math.max(0, Math.round((activeExp.getTime() - sessDate.getTime()) / 86_400_000));
  return {
    expiryDate,
    expiryLabel,
    expiryMonth,
    dteDays,
    rolledToNextExpiry: rolled,
    cycle: isWeeklyIndex ? 'Weekly' : 'Monthly',
  };
}
