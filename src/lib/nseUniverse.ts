export type StockSegment = 'FNO' | 'CASH';

export interface SectorDefinition {
  name: string;
  yahooSymbol: string;
  fyersSymbol: string;
  foStocks: string[];
  cashStocks: string[];
}

export const SECTOR_DEFINITIONS: SectorDefinition[] = [
  {
    name: 'Nifty IT',
    yahooSymbol: '^CNXIT',
    fyersSymbol: 'NSE:NIFTYIT-INDEX',
    foStocks: [
      'TCS.NS', 'INFY.NS', 'HCLTECH.NS', 'WIPRO.NS', 'TECHM.NS',
      'LTM.NS', 'PERSISTENT.NS', 'COFORGE.NS', 'MPHASIS.NS',
      'TATAELXSI.NS', 'KPITTECH.NS',
    ],
    cashStocks: ['LTTS.NS', 'CYIENT.NS', 'SONATSOFTW.NS', 'ZENSARTECH.NS'],
  },
  {
    name: 'Nifty Pharma',
    yahooSymbol: '^CNXPHARMA',
    fyersSymbol: 'NSE:NIFTYPHARMA-INDEX',
    foStocks: [
      'SUNPHARMA.NS', 'CIPLA.NS', 'DRREDDY.NS', 'DIVISLAB.NS', 'LUPIN.NS',
      'AUROPHARMA.NS', 'BIOCON.NS', 'TORNTPHARM.NS', 'ALKEM.NS', 'GLENMARK.NS',
      'LAURUSLABS.NS',
    ],
    cashStocks: ['AJANTPHARM.NS', 'IPCALAB.NS'],
  },
  {
    name: 'Nifty Media',
    yahooSymbol: '^CNXMEDIA',
    fyersSymbol: 'NSE:NIFTYMEDIA-INDEX',
    foStocks: [],
    cashStocks: [
      'ZEEL.NS', 'SUNTV.NS', 'PVRINOX.NS', 'NAZARA.NS',
      'NETWORK18.NS', 'TVTODAY.NS', 'SAREGAMA.NS', 'TIPSMUSIC.NS',
    ],
  },
  {
    name: 'Nifty Auto',
    yahooSymbol: '^CNXAUTO',
    fyersSymbol: 'NSE:NIFTYAUTO-INDEX',
    foStocks: [
      'TMPV.NS', 'MARUTI.NS', 'M&M.NS', 'BAJAJ-AUTO.NS', 'EICHERMOT.NS',
      'HEROMOTOCO.NS', 'TVSMOTOR.NS', 'ASHOKLEY.NS', 'BHARATFORG.NS', 'MOTHERSON.NS',
      'SONACOMS.NS', 'TIINDIA.NS',
    ],
    cashStocks: ['TMCV.NS', 'APOLLOTYRE.NS', 'CEATLTD.NS'],
  },
  {
    name: 'Nifty Bank',
    yahooSymbol: '^NSEBANK',
    fyersSymbol: 'NSE:NIFTYBANK-INDEX',
    foStocks: [
      'HDFCBANK.NS', 'ICICIBANK.NS', 'SBIN.NS', 'AXISBANK.NS', 'KOTAKBANK.NS',
      'INDUSINDBK.NS', 'BANKBARODA.NS', 'PNB.NS', 'FEDERALBNK.NS', 'IDFCFIRSTB.NS',
      'RBLBANK.NS', 'CUB.NS', 'KARURVYSYA.NS',
    ],
    cashStocks: ['SOUTHBANK.NS'],
  },
  {
    name: 'Nifty Metal',
    yahooSymbol: '^CNXMETAL',
    fyersSymbol: 'NSE:NIFTYMETAL-INDEX',
    foStocks: [
      'TATASTEEL.NS', 'HINDALCO.NS', 'JSWSTEEL.NS', 'VEDL.NS', 'COALINDIA.NS',
      'JINDALSTEL.NS', 'NMDC.NS', 'SAIL.NS', 'NATIONALUM.NS', 'HINDZINC.NS',
      'APLAPOLLO.NS',
    ],
    cashStocks: ['RATNAMANI.NS', 'WELCORP.NS', 'JSL.NS'],
  },
  {
    name: 'Nifty FMCG',
    yahooSymbol: '^CNXFMCG',
    fyersSymbol: 'NSE:NIFTYFMCG-INDEX',
    foStocks: [
      'ITC.NS', 'HINDUNILVR.NS', 'NESTLEIND.NS', 'BRITANNIA.NS', 'DABUR.NS',
      'GODREJCP.NS', 'MARICO.NS', 'COLPAL.NS', 'TATACONSUM.NS', 'UNITDSPR.NS',
      'VBL.NS', 'RADICO.NS',
    ],
    cashStocks: ['EMAMILTD.NS', 'JYOTHYLAB.NS'],
  },
  {
    name: 'Nifty Fin Service',
    yahooSymbol: 'NIFTY_FIN_SERVICE.NS',
    fyersSymbol: 'NSE:FINNIFTY-INDEX',
    foStocks: [
      'BAJFINANCE.NS', 'BAJAJFINSV.NS', 'HDFCLIFE.NS', 'SBILIFE.NS', 'ICICIGI.NS',
      'CHOLAFIN.NS', 'SHRIRAMFIN.NS', 'MUTHOOTFIN.NS', 'RECLTD.NS', 'PFC.NS',
      'CDSL.NS', 'BSE.NS', 'ANGELONE.NS', 'MANAPPURAM.NS',
    ],
    cashStocks: [],
  },
  {
    name: 'Nifty Realty',
    yahooSymbol: '^CNXREALTY',
    fyersSymbol: 'NSE:NIFTYREALTY-INDEX',
    foStocks: [
      'DLF.NS', 'GODREJPROP.NS', 'OBEROIRLTY.NS', 'PRESTIGE.NS', 'LODHA.NS',
      'PHOENIXLTD.NS',
    ],
    cashStocks: ['BRIGADE.NS', 'SOBHA.NS', 'SUNTECK.NS'],
  },
  {
    name: 'Nifty Energy',
    yahooSymbol: '^CNXENERGY',
    fyersSymbol: 'NSE:NIFTYENERGY-INDEX',
    foStocks: [
      'RELIANCE.NS', 'NTPC.NS', 'POWERGRID.NS', 'ONGC.NS', 'BPCL.NS',
      'IOC.NS', 'GAIL.NS', 'TATAPOWER.NS', 'ADANIENT.NS', 'ADANIGREEN.NS',
      'SUZLON.NS', 'JSWENERGY.NS',
    ],
    cashStocks: ['TORNTPOWER.NS', 'CESC.NS'],
  },
  {
    name: 'Nifty PSU Bank',
    yahooSymbol: '^CNXPSUBANK',
    fyersSymbol: 'NSE:NIFTYPSUBANK-INDEX',
    foStocks: [
      'SBIN.NS', 'BANKBARODA.NS', 'PNB.NS', 'CANBK.NS', 'UNIONBANK.NS',
      'BANKINDIA.NS', 'INDIANB.NS', 'MAHABANK.NS',
    ],
    cashStocks: ['CENTRALBK.NS', 'UCOBANK.NS', 'IOB.NS'],
  },
];

// Fast breadth proxy using liquid Nifty 50 heavyweights across every sector
export const NIFTY_50_BREADTH_SYMBOLS: string[] = [
  'RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'INFY.NS',
  'BHARTIARTL.NS', 'ITC.NS', 'SBIN.NS', 'LT.NS', 'HINDUNILVR.NS',
  'AXISBANK.NS', 'KOTAKBANK.NS', 'BAJFINANCE.NS', 'M&M.NS', 'MARUTI.NS',
  'SUNPHARMA.NS', 'TITAN.NS', 'HCLTECH.NS', 'NTPC.NS', 'TATASTEEL.NS',
  'TMPV.NS', 'POWERGRID.NS', 'ONGC.NS', 'ULTRACEMCO.NS', 'ASIANPAINT.NS',
  'ADANIENT.NS', 'COALINDIA.NS', 'JSWSTEEL.NS', 'HINDALCO.NS', 'BAJAJFINSV.NS',
  'WIPRO.NS', 'TECHM.NS', 'DRREDDY.NS', 'CIPLA.NS', 'INDUSINDBK.NS',
  'EICHERMOT.NS', 'HEROMOTOCO.NS', 'BAJAJ-AUTO.NS', 'BPCL.NS', 'NESTLEIND.NS',
];

export const ALL_ALLOWED_FO_SYMBOLS: Set<string> = new Set(
  SECTOR_DEFINITIONS.flatMap((s) => s.foStocks)
);

export const ALL_ALLOWED_CASH_SYMBOLS: Set<string> = new Set(
  SECTOR_DEFINITIONS.flatMap((s) => s.cashStocks)
);

export const ALL_ALLOWED_BREADTH_SYMBOLS: Set<string> = new Set(NIFTY_50_BREADTH_SYMBOLS);

export const ALL_ALLOWED_STOCK_SYMBOLS: Set<string> = new Set([
  ...ALL_ALLOWED_FO_SYMBOLS,
  ...ALL_ALLOWED_CASH_SYMBOLS,
]);

export const ALL_ALLOWED_INDEX_SYMBOLS: Set<string> = new Set(
  SECTOR_DEFINITIONS.map((s) => s.yahooSymbol)
);

export function getStockSegment(symbol: string): StockSegment {
  return ALL_ALLOWED_FO_SYMBOLS.has(symbol) ? 'FNO' : 'CASH';
}

export function toFyersSymbol(yahooSymbol: string): string {
  const indexMatch = SECTOR_DEFINITIONS.find((s) => s.yahooSymbol === yahooSymbol);
  if (indexMatch) return indexMatch.fyersSymbol;
  const clean = yahooSymbol.replace(/\.NS$/i, '').replace(/\.BO$/i, '').toUpperCase();
  return `NSE:${clean}-EQ`;
}

export function getIstNowParts(): {
  dateStr: string;
  timeHm: string;
  timeHms: string;
  weekday: number; // 0 = Sun ... 6 = Sat
  isMarketOpen: boolean;
} {
  const now = new Date();
  const fmtDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const fmtTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const fmtDay = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
  });

  const dateStr = fmtDate.format(now);
  const timeHms = fmtTime.format(now);
  const timeHm = timeHms.slice(0, 5);
  const dayStr = fmtDay.format(now);
  const dayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  const weekday = dayMap[dayStr] ?? 1;
  const isWeekday = weekday >= 1 && weekday <= 5;
  const isMarketOpen = isWeekday && timeHm >= '09:15' && timeHm <= '15:30';

  return { dateStr, timeHm, timeHms, weekday, isMarketOpen };
}
