import type { PythonFileKey, StrategyConfig } from '../types/strategy.js';

export function buildCliCommand(config: StrategyConfig): string {
  const parts = [
    'python nse_screener.py',
    `--mode ${config.runMode}`,
    config.runMode === 'backtest' ? `--date ${config.backtestDate}` : '',
    `--provider ${config.dataProvider}`,
    `--risk ${config.riskPerTrade}`,
    `--buffer ${config.triggerBufferPct}`,
    `--max-move ${config.maxMovePct}`,
    `--max-reentries ${config.maxReentries}`,
    `--exit-mode ${config.exitMode}`,
    `--ema ${config.emaPeriod}`,
  ].filter(Boolean);

  return parts.join(' ');
}

export function generateDataProvidersPy(config: StrategyConfig): string {
  return `"""
data_providers.py
-----------------
Modular market-data abstraction for the NSE 5-Minute Intraday Screener.

Default provider : YFinanceDataProvider (zero-config, uses .NS suffix)
Live upgrade path: FyersDataProvider    (drop-in swap for Fyers API v3)

Generated default provider: ${config.dataProvider}
"""

from __future__ import annotations

import logging
import os
from abc import ABC, abstractmethod
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

IST = ZoneInfo("Asia/Kolkata")
logger = logging.getLogger("nse_screener.providers")


def normalize_ohlcv(df: pd.DataFrame) -> pd.DataFrame:
    """
    Standardize any vendor OHLCV frame into a clean IST-indexed 5-minute table:
    Columns: ['Open', 'High', 'Low', 'Close', 'Volume']
    Index  : tz-aware DatetimeIndex in Asia/Kolkata
    """
    if df is None or df.empty:
        return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])

    out = df.copy()

    # Handle yfinance MultiIndex columns (e.g., ('Close', 'INFY.NS'))
    if isinstance(out.columns, pd.MultiIndex):
        out.columns = out.columns.get_level_values(0)

    rename_map = {c: str(c).strip().capitalize() for c in out.columns}
    out = out.rename(columns=rename_map)

    required = ["Open", "High", "Low", "Close", "Volume"]
    if not all(col in out.columns for col in required):
        return pd.DataFrame(columns=required)

    out = out[required].apply(pd.to_numeric, errors="coerce")
    out = out.dropna(subset=["Open", "High", "Low", "Close"])
    out["Volume"] = out["Volume"].fillna(0.0).clip(lower=0.0)

    if not isinstance(out.index, pd.DatetimeIndex):
        out.index = pd.to_datetime(out.index, errors="coerce")
    out = out[~out.index.isna()].sort_index()

    if out.index.tz is None:
        out.index = out.index.tz_localize("UTC").tz_convert(IST)
    else:
        out.index = out.index.tz_convert(IST)

    # Remove duplicate bar timestamps if vendor sends overlapping candles
    out = out[~out.index.duplicated(keep="last")]
    return out


def resample_to_5m(df: pd.DataFrame) -> pd.DataFrame:
    """
    Ensure bars are aligned cleanly on 5-minute NSE boundaries starting at 09:15 IST.
    Filters strictly to regular session hours (09:15 to 15:25 candle starts).
    """
    clean = normalize_ohlcv(df)
    if clean.empty:
        return clean

    resampled = (
        clean.resample("5min", label="left", closed="left", origin="start_day", offset="15min")
        .agg(
            {
                "Open": "first",
                "High": "max",
                "Low": "min",
                "Close": "last",
                "Volume": "sum",
            }
        )
        .dropna(subset=["Open", "High", "Low", "Close"])
    )

    session = resampled.between_time("09:15", "15:25")
    return session


class BaseDataProvider(ABC):
    """Abstract interface so data vendors can be swapped without changing strategy logic."""

    name: str = "base"

    @abstractmethod
    def get_intraday_5m(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> pd.DataFrame:
        """
        Return 5-minute OHLCV candles for a single trading session in IST.
        target_date format: 'YYYY-MM-DD' (None means latest/current session).
        """

    @abstractmethod
    def get_batch_intraday_5m(
        self,
        symbols: List[str],
        target_date: Optional[str] = None,
    ) -> Dict[str, pd.DataFrame]:
        """Return mapping of symbol -> 5-minute IST OHLCV DataFrame."""

    @abstractmethod
    def get_prev_close(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> Optional[float]:
        """Return the prior trading day's official close price for % change computation."""

    def get_nifty50_breadth(
        self,
        nifty50_symbols: List[str],
        as_of_time: str = "09:25",
        target_date: Optional[str] = None,
    ) -> Tuple[int, int, Dict[str, float]]:
        """
        Compute Nifty 50 Advances vs Declines at a specific HH:MM IST snapshot.
        Returns: (advances, declines, per_symbol_pct_change)
        """
        frames = self.get_batch_intraday_5m(nifty50_symbols, target_date=target_date)
        advances = 0
        declines = 0
        changes: Dict[str, float] = {}

        for sym in nifty50_symbols:
            df = frames.get(sym)
            if df is None or df.empty:
                continue
            prev_close = self.get_prev_close(sym, target_date=target_date)
            if not prev_close or prev_close <= 0:
                prev_close = float(df["Open"].iloc[0])

            # Pick last bar at or before as_of_time (e.g. 09:20-09:25 bar ends at 09:25)
            snap = df[df.index.strftime("%H:%M") <= as_of_time]
            if snap.empty:
                snap = df.iloc[:1]
            ltp = float(snap["Close"].iloc[-1])
            pct = ((ltp - prev_close) / prev_close) * 100.0
            changes[sym] = pct
            if pct > 0:
                advances += 1
            elif pct < 0:
                declines += 1

        return advances, declines, changes


class YFinanceDataProvider(BaseDataProvider):
    """
    Out-of-the-box data provider backed by Yahoo Finance (NSE symbols with .NS suffix).
    Note: Yahoo Finance retains 5-minute intraday history for roughly the last 60 calendar days.
    """

    name = "yfinance"

    def __init__(self) -> None:
        try:
            import yfinance as yf
        except ImportError as exc:
            raise ImportError(
                "yfinance is required for YFinanceDataProvider. Install via: pip install yfinance"
            ) from exc
        self.yf = yf
        self._prev_close_cache: Dict[Tuple[str, str], Optional[float]] = {}
        self._batch_cache: Dict[Tuple[str, str], pd.DataFrame] = {}

    def _window_params(self, target_date: Optional[str]) -> Dict[str, str]:
        if target_date:
            dt = datetime.strptime(target_date, "%Y-%m-%d")
            start = (dt - timedelta(days=5)).strftime("%Y-%m-%d")
            end = (dt + timedelta(days=2)).strftime("%Y-%m-%d")
            return {"start": start, "end": end, "interval": "5m"}
        return {"period": "5d", "interval": "5m"}

    def _slice_session(self, df: pd.DataFrame, target_date: Optional[str]) -> pd.DataFrame:
        if df.empty:
            return df
        if target_date:
            day_df = df[df.index.strftime("%Y-%m-%d") == target_date]
            return day_df
        latest_day = df.index[-1].strftime("%Y-%m-%d")
        return df[df.index.strftime("%Y-%m-%d") == latest_day]

    def _extract_prev_close_from_history(
        self,
        raw_df: pd.DataFrame,
        session_date: str,
    ) -> Optional[float]:
        if raw_df.empty:
            return None
        prior = raw_df[raw_df.index.strftime("%Y-%m-%d") < session_date]
        if prior.empty:
            return None
        return float(prior["Close"].iloc[-1])

    def get_intraday_5m(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> pd.DataFrame:
        cache_key = (symbol, target_date or "LIVE")
        if cache_key in self._batch_cache and target_date is not None:
            return self._batch_cache[cache_key]

        params = self._window_params(target_date)
        raw = self.yf.download(
            tickers=symbol,
            progress=False,
            auto_adjust=False,
            threads=False,
            **params,
        )
        full_5m = resample_to_5m(raw)
        session_df = self._slice_session(full_5m, target_date)

        if not session_df.empty:
            session_day = session_df.index[0].strftime("%Y-%m-%d")
            prev_c = self._extract_prev_close_from_history(full_5m, session_day)
            if prev_c is not None:
                self._prev_close_cache[(symbol, target_date or "LIVE")] = prev_c

        if target_date is not None:
            self._batch_cache[cache_key] = session_df
        return session_df

    def get_batch_intraday_5m(
        self,
        symbols: List[str],
        target_date: Optional[str] = None,
    ) -> Dict[str, pd.DataFrame]:
        result: Dict[str, pd.DataFrame] = {}
        missing: List[str] = []

        for sym in symbols:
            key = (sym, target_date or "LIVE")
            if target_date is not None and key in self._batch_cache:
                result[sym] = self._batch_cache[key]
            else:
                missing.append(sym)

        if not missing:
            return result

        params = self._window_params(target_date)
        try:
            raw = self.yf.download(
                tickers=missing,
                group_by="ticker",
                progress=False,
                auto_adjust=False,
                threads=True,
                **params,
            )
        except Exception as exc:
            logger.warning("Batch yfinance download failed (%s); falling back per ticker.", exc)
            for sym in missing:
                result[sym] = self.get_intraday_5m(sym, target_date=target_date)
            return result

        for sym in missing:
            try:
                if len(missing) == 1:
                    sub = raw
                elif isinstance(raw.columns, pd.MultiIndex) and sym in raw.columns.get_level_values(0):
                    sub = raw[sym]
                else:
                    sub = pd.DataFrame()
                full_5m = resample_to_5m(sub)
                session_df = self._slice_session(full_5m, target_date)
                if not session_df.empty:
                    session_day = session_df.index[0].strftime("%Y-%m-%d")
                    prev_c = self._extract_prev_close_from_history(full_5m, session_day)
                    if prev_c is not None:
                        self._prev_close_cache[(sym, target_date or "LIVE")] = prev_c
                if target_date is not None:
                    self._batch_cache[(sym, target_date or "LIVE")] = session_df
                result[sym] = session_df
            except Exception as exc:
                logger.debug("Failed parsing %s: %s", sym, exc)
                result[sym] = pd.DataFrame()

        return result

    def get_prev_close(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> Optional[float]:
        key = (symbol, target_date or "LIVE")
        if key in self._prev_close_cache:
            return self._prev_close_cache[key]

        try:
            if target_date:
                dt = datetime.strptime(target_date, "%Y-%m-%d")
                hist = self.yf.download(
                    symbol,
                    start=(dt - timedelta(days=10)).strftime("%Y-%m-%d"),
                    end=target_date,
                    interval="1d",
                    progress=False,
                    auto_adjust=False,
                )
            else:
                hist = self.yf.download(
                    symbol,
                    period="5d",
                    interval="1d",
                    progress=False,
                    auto_adjust=False,
                )
            hist = normalize_ohlcv(hist)
            if hist.empty:
                return None
            if target_date:
                prior = hist[hist.index.strftime("%Y-%m-%d") < target_date]
            else:
                today_str = datetime.now(IST).strftime("%Y-%m-%d")
                prior = hist[hist.index.strftime("%Y-%m-%d") < today_str]
            val = float(prior["Close"].iloc[-1]) if not prior.empty else float(hist["Close"].iloc[0])
            self._prev_close_cache[key] = val
            return val
        except Exception as exc:
            logger.debug("Could not fetch prev close for %s: %s", symbol, exc)
            return None


class FyersDataProvider(BaseDataProvider):
    """
    Production-ready adapter template for Fyers API v3 (live REST & historical candles).

    To activate:
      1. pip install fyers-apiv3
      2. Export FYERS_CLIENT_ID and FYERS_ACCESS_TOKEN in your environment
      3. Run: python nse_screener.py --provider fyers --mode live
    """

    name = "fyers"

    INDEX_SYMBOL_MAP: Dict[str, str] = {
        "^CNXIT": "NSE:NIFTYIT-INDEX",
        "^CNXPHARMA": "NSE:NIFTYPHARMA-INDEX",
        "^CNXMEDIA": "NSE:NIFTYMEDIA-INDEX",
        "^CNXAUTO": "NSE:NIFTYAUTO-INDEX",
        "^NSEBANK": "NSE:NIFTYBANK-INDEX",
        "^CNXMETAL": "NSE:NIFTYMETAL-INDEX",
        "^CNXFMCG": "NSE:NIFTYFMCG-INDEX",
        "NIFTY_FIN_SERVICE.NS": "NSE:FINNIFTY-INDEX",
        "^CNXREALTY": "NSE:NIFTYREALTY-INDEX",
        "^CNXENERGY": "NSE:NIFTYENERGY-INDEX",
        "^CNXPSUBANK": "NSE:NIFTYPSUBANK-INDEX",
    }

    def __init__(
        self,
        client_id: Optional[str] = None,
        access_token: Optional[str] = None,
    ) -> None:
        self.client_id = client_id or os.getenv("FYERS_CLIENT_ID", "")
        self.access_token = access_token or os.getenv("FYERS_ACCESS_TOKEN", "")
        self._prev_close_cache: Dict[str, float] = {}

        if not self.client_id or not self.access_token:
            raise ValueError(
                "Missing Fyers credentials. Set FYERS_CLIENT_ID and FYERS_ACCESS_TOKEN env vars."
            )

        try:
            from fyers_apiv3 import fyersModel
        except ImportError as exc:
            raise ImportError(
                "fyers-apiv3 is required for FyersDataProvider. Install via: pip install fyers-apiv3"
            ) from exc

        self.fyers = fyersModel.FyersModel(
            client_id=self.client_id,
            token=self.access_token,
            is_async=False,
            log_path="",
        )

    @classmethod
    def to_fyers_symbol(cls, yahoo_symbol: str) -> str:
        """Convert Yahoo symbol (INFY.NS / ^NSEBANK) to Fyers format (NSE:INFY-EQ)."""
        if yahoo_symbol in cls.INDEX_SYMBOL_MAP:
            return cls.INDEX_SYMBOL_MAP[yahoo_symbol]
        clean = yahoo_symbol.replace(".NS", "").replace(".BO", "").upper()
        return f"NSE:{clean}-EQ"

    def get_intraday_5m(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> pd.DataFrame:
        session_date = target_date or datetime.now(IST).strftime("%Y-%m-%d")
        fyers_sym = self.to_fyers_symbol(symbol)

        payload = {
            "symbol": fyers_sym,
            "resolution": "5",
            "date_format": "1",
            "range_from": session_date,
            "range_to": session_date,
            "cont_flag": "1",
        }
        response = self.fyers.history(data=payload)
        candles = response.get("candles", []) if isinstance(response, dict) else []

        if not candles:
            return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])

        df = pd.DataFrame(
            candles,
            columns=["Timestamp", "Open", "High", "Low", "Close", "Volume"],
        )
        df["Timestamp"] = pd.to_datetime(df["Timestamp"], unit="s", utc=True).dt.tz_convert(IST)
        df = df.set_index("Timestamp")
        return resample_to_5m(df)

    def get_batch_intraday_5m(
        self,
        symbols: List[str],
        target_date: Optional[str] = None,
    ) -> Dict[str, pd.DataFrame]:
        # Fyers history endpoint accepts one symbol per call; consider throttling per rate limits.
        return {sym: self.get_intraday_5m(sym, target_date=target_date) for sym in symbols}

    def get_prev_close(
        self,
        symbol: str,
        target_date: Optional[str] = None,
    ) -> Optional[float]:
        fyers_sym = self.to_fyers_symbol(symbol)
        cache_key = f"{fyers_sym}:{target_date or 'LIVE'}"
        if cache_key in self._prev_close_cache:
            return self._prev_close_cache[cache_key]

        if not target_date:
            resp = self.fyers.quotes(data={"symbols": fyers_sym})
            data = resp.get("d", []) if isinstance(resp, dict) else []
            if data and "v" in data[0] and "prev_close_price" in data[0]["v"]:
                val = float(data[0]["v"]["prev_close_price"])
                self._prev_close_cache[cache_key] = val
                return val
            return None

        dt = datetime.strptime(target_date, "%Y-%m-%d")
        payload = {
            "symbol": fyers_sym,
            "resolution": "1D",
            "date_format": "1",
            "range_from": (dt - timedelta(days=10)).strftime("%Y-%m-%d"),
            "range_to": (dt - timedelta(days=1)).strftime("%Y-%m-%d"),
            "cont_flag": "1",
        }
        resp = self.fyers.history(data=payload)
        candles = resp.get("candles", []) if isinstance(resp, dict) else []
        if not candles:
            return None
        val = float(candles[-1][4])
        self._prev_close_cache[cache_key] = val
        return val


def create_provider(provider_name: str = "${config.dataProvider}") -> BaseDataProvider:
    """Factory helper returning the selected data provider instance."""
    name = provider_name.strip().lower()
    if name == "yfinance":
        return YFinanceDataProvider()
    if name == "fyers":
        return FyersDataProvider()
    raise ValueError(f"Unsupported provider '{provider_name}'. Choose 'yfinance' or 'fyers'.")
`;
}

export function generateMainScreenerPy(config: StrategyConfig): string {
  return `#!/usr/bin/env python3
"""
nse_screener.py
---------------
Production-ready automated NSE F&O intraday stock screener implementing the
3-step price-action & lowest-volume reversal strategy on 5-minute candles.

Strategy Rules:
  Step 1 (09:25 - 09:30 IST):
    - Ignore first 10 minutes of opening noise (09:15 - 09:25 IST).
    - Compute Nifty 50 Advances vs Declines at 09:25 IST:
        Declines > Advances  -> SHORT (Bearish Bias)
        Advances > Declines  -> LONG  (Bullish Bias)
    - Rank 11 NSE Sectoral Indices and pick:
        SHORT -> largest negative % change sector
        LONG  -> largest positive % change sector
    - Restrict strictly to F&O stocks in that sector; exclude any stock moved
      more than ±${config.maxMovePct.toFixed(1)}% (or likely circuit hit) by 09:25-09:30 IST.
    - Prioritize Top Losers (SHORT) or Top Gainers (LONG) inside that sector.

  Step 2 (After 09:30 AM IST, 5-min candles):
    - Ignore first three 5-min candles: 09:15-09:20, 09:20-09:25, 09:25-09:30.
    - Track running day_lowest_volume continuously starting from 09:15 AM.
    - SHORT: Opposite-color Green candle (Close > Open) with Volume < prev day_lowest_volume.
             Pending Sell-Stop slightly below Low; SL at High. Trail to newer lower-vol Green.
    - LONG : Opposite-color Red candle (Close < Open) with Volume < prev day_lowest_volume.
             Pending Buy-Stop slightly above High; SL at Low. Trail to newer lower-vol Red.

  Step 3 (Risk Management, Exits & Re-entries):
    - Position Sizing: qty = floor(RISK_PER_TRADE / abs(entry_price - stop_loss))
    - Partial Booking: Book 50% at 1:2 R:R and move SL of remaining 50% to Cost.
    - Final Exit Options (both displayed in CLI dashboard):
        Option A: Intraday time exit at ${config.timeExitHm} IST
        Option B: Trailing EMA ${config.emaPeriod} exit (candle close beyond EMA ${config.emaPeriod} + H/L break)
    - Max Re-entries : ${config.maxReentries} attempts per stock per day before ignoring.

Usage:
  Live polling mode : python nse_screener.py --mode live --provider yfinance
  Backtest / replay : python nse_screener.py --mode backtest --date ${config.backtestDate}
"""

from __future__ import annotations

import argparse
import logging
import math
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from rich import box
from rich.console import Console
from rich.layout import Layout
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from data_providers import BaseDataProvider, create_provider

IST = ZoneInfo("Asia/Kolkata")
logging.basicConfig(
    level=logging.WARNING,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("nse_screener")


# ============================================================================
# 1. DEFAULT STRATEGY CONFIGURATION (configurable via CLI flags)
# ============================================================================

@dataclass
class ScreenerConfig:
    mode: str = "${config.runMode}"                 # "live" or "backtest"
    provider: str = "${config.dataProvider}"        # "yfinance" or "fyers"
    backtest_date: Optional[str] = "${config.backtestDate}"
    risk_per_trade: float = ${config.riskPerTrade.toFixed(1)}         # INR risk per trade
    trigger_buffer_pct: float = ${config.triggerBufferPct}        # % offset beyond signal H/L
    max_move_pct: float = ${config.maxMovePct}              # Exclude stocks > ±X% at 09:25
    max_reentries: int = ${config.maxReentries}                # Max attempts per ticker / day
    exit_mode: str = "${config.exitMode}"               # "both", "time", or "ema10"
    ema_period: int = ${config.emaPeriod}
    time_exit_hm: str = "${config.timeExitHm}"
    poll_buffer_sec: int = ${config.pollBufferSec}             # Sleep buffer after 5m candle close
    sector_override: Optional[str] = None
    top_n_stocks: int = 10


# ============================================================================
# 2. NSE UNIVERSE: 11 MAJOR SECTORAL INDICES & F&O STOCK CONSTITUENTS (.NS)
#    Update periodically when NSE revises quarterly F&O inclusion lists.
# ============================================================================

SECTOR_INDICES: Dict[str, str] = {
    "Nifty IT": "^CNXIT",
    "Nifty Pharma": "^CNXPHARMA",
    "Nifty Media": "^CNXMEDIA",
    "Nifty Auto": "^CNXAUTO",
    "Nifty Bank": "^NSEBANK",
    "Nifty Metal": "^CNXMETAL",
    "Nifty FMCG": "^CNXFMCG",
    "Nifty Fin Service": "NIFTY_FIN_SERVICE.NS",
    "Nifty Realty": "^CNXREALTY",
    "Nifty Energy": "^CNXENERGY",
    "Nifty PSU Bank": "^CNXPSUBANK",
}

SECTOR_FO_UNIVERSE: Dict[str, List[str]] = {
    "Nifty IT": [
        "TCS.NS", "INFY.NS", "HCLTECH.NS", "WIPRO.NS", "TECHM.NS",
        "LTM.NS", "PERSISTENT.NS", "COFORGE.NS", "MPHASIS.NS",
        "TATAELXSI.NS", "KPITTECH.NS",
    ],
    "Nifty Pharma": [
        "SUNPHARMA.NS", "CIPLA.NS", "DRREDDY.NS", "DIVISLAB.NS", "LUPIN.NS",
        "AUROPHARMA.NS", "BIOCON.NS", "TORNTPHARM.NS", "ALKEM.NS", "GLENMARK.NS",
        "LAURUSLABS.NS",
    ],
    "Nifty Media": [],
    "Nifty Auto": [
        "TMPV.NS", "MARUTI.NS", "M&M.NS", "BAJAJ-AUTO.NS", "EICHERMOT.NS",
        "HEROMOTOCO.NS", "TVSMOTOR.NS", "ASHOKLEY.NS", "BHARATFORG.NS", "MOTHERSON.NS",
        "SONACOMS.NS", "TIINDIA.NS",
    ],
    "Nifty Bank": [
        "HDFCBANK.NS", "ICICIBANK.NS", "SBIN.NS", "AXISBANK.NS", "KOTAKBANK.NS",
        "INDUSINDBK.NS", "BANKBARODA.NS", "PNB.NS", "FEDERALBNK.NS", "IDFCFIRSTB.NS",
        "RBLBANK.NS", "CUB.NS", "KARURVYSYA.NS",
    ],
    "Nifty Metal": [
        "TATASTEEL.NS", "HINDALCO.NS", "JSWSTEEL.NS", "VEDL.NS", "COALINDIA.NS",
        "JINDALSTEL.NS", "NMDC.NS", "SAIL.NS", "NATIONALUM.NS", "HINDZINC.NS",
        "APLAPOLLO.NS",
    ],
    "Nifty FMCG": [
        "ITC.NS", "HINDUNILVR.NS", "NESTLEIND.NS", "BRITANNIA.NS", "DABUR.NS",
        "GODREJCP.NS", "MARICO.NS", "COLPAL.NS", "TATACONSUM.NS", "UNITDSPR.NS",
        "VBL.NS", "RADICO.NS",
    ],
    "Nifty Fin Service": [
        "BAJFINANCE.NS", "BAJAJFINSV.NS", "HDFCLIFE.NS", "SBILIFE.NS", "ICICIGI.NS",
        "CHOLAFIN.NS", "SHRIRAMFIN.NS", "MUTHOOTFIN.NS", "RECLTD.NS", "PFC.NS",
        "CDSL.NS", "BSE.NS", "ANGELONE.NS", "MANAPPURAM.NS",
    ],
    "Nifty Realty": [
        "DLF.NS", "GODREJPROP.NS", "OBEROIRLTY.NS", "PRESTIGE.NS", "LODHA.NS",
        "PHOENIXLTD.NS",
    ],
    "Nifty Energy": [
        "RELIANCE.NS", "NTPC.NS", "POWERGRID.NS", "ONGC.NS", "BPCL.NS",
        "IOC.NS", "GAIL.NS", "TATAPOWER.NS", "ADANIENT.NS", "ADANIGREEN.NS",
        "SUZLON.NS", "JSWENERGY.NS",
    ],
    "Nifty PSU Bank": [
        "SBIN.NS", "BANKBARODA.NS", "PNB.NS", "CANBK.NS", "UNIONBANK.NS",
        "BANKINDIA.NS", "INDIANB.NS", "MAHABANK.NS",
    ],
}

# Nifty 50 constituents used strictly for 09:25 IST Advance/Decline sentiment gauge
NIFTY_50_SYMBOLS: List[str] = [
    "ADANIENT.NS", "ADANIPORTS.NS", "APOLLOHOSP.NS", "ASIANPAINT.NS", "AXISBANK.NS",
    "BAJAJ-AUTO.NS", "BAJFINANCE.NS", "BAJAJFINSV.NS", "BEL.NS", "BPCL.NS",
    "BHARTIARTL.NS", "BRITANNIA.NS", "CIPLA.NS", "COALINDIA.NS", "DRREDDY.NS",
    "EICHERMOT.NS", "GRASIM.NS", "HCLTECH.NS", "HDFCBANK.NS", "HDFCLIFE.NS",
    "HEROMOTOCO.NS", "HINDALCO.NS", "HINDUNILVR.NS", "ICICIBANK.NS", "ITC.NS",
    "INDUSINDBK.NS", "INFY.NS", "JSWSTEEL.NS", "KOTAKBANK.NS", "LT.NS",
    "M&M.NS", "MARUTI.NS", "NTPC.NS", "NESTLEIND.NS", "ONGC.NS",
    "POWERGRID.NS", "RELIANCE.NS", "SBILIFE.NS", "SBIN.NS", "SHRIRAMFIN.NS",
    "SUNPHARMA.NS", "TCS.NS", "TATACONSUM.NS", "TMPV.NS", "TATASTEEL.NS",
    "TECHM.NS", "TITAN.NS", "TRENT.NS", "ULTRACEMCO.NS", "WIPRO.NS",
]


# ============================================================================
# 3. DATA MODELS FOR STEP 1 SNAPSHOT & STEP 2/3 STATE MACHINE
# ============================================================================

@dataclass
class SentimentSnapshot:
    advances: int
    declines: int
    bias: str                       # "SHORT" | "LONG"
    selected_sector: str
    sector_change_pct: float
    sector_rankings: List[Tuple[str, float]] = field(default_factory=list)


@dataclass
class PendingOrder:
    candle_time: str
    candle_volume: float
    prev_day_low_volume: float
    signal_high: float
    signal_low: float
    trigger_price: float
    stop_loss: float
    sl_points: float
    target_price: float
    quantity: int


@dataclass
class StockState:
    ticker: str
    prev_close: float
    pct_change_0925: float
    current_price: float
    current_pct_change: float
    excluded_reason: Optional[str] = None
    status: str = "WATCHING"
    attempts_used: int = 0
    pending: Optional[PendingOrder] = None
    entry_price: Optional[float] = None
    entry_time: Optional[str] = None
    current_sl: Optional[float] = None
    target_price: Optional[float] = None
    qty_initial: int = 0
    qty_remaining: int = 0
    half_booked: bool = False
    booked_time: Optional[str] = None
    exit_price: Optional[float] = None
    exit_time: Optional[str] = None
    ema_exit_confirm_level: Optional[float] = None
    realized_pnl: float = 0.0
    unrealized_pnl: float = 0.0
    option_a_status: str = "Pending 15:15"
    option_b_status: str = "Tracking EMA10"
    last_signal_time: str = "-"
    last_signal_vol: float = 0.0
    last_prev_min_vol: float = 0.0


# ============================================================================
# 4. STRATEGY ENGINE (EXACT 3-STEP LOGIC)
# ============================================================================

class IntradayLowVolumeStrategy:
    """Implements Step 1 market filter, Step 2 lowest-volume setup, and Step 3 trade lifecycle."""

    NOISE_CANDLE_TIMES = {"09:15", "09:20", "09:25"}

    def __init__(self, provider: BaseDataProvider, config: ScreenerConfig) -> None:
        self.provider = provider
        self.config = config

    # ---- Step 1: Market Sentiment & Sector Selection (09:25 - 09:30 IST) ----
    def evaluate_step1_sentiment(self, target_date: Optional[str] = None) -> SentimentSnapshot:
        advances, declines, _ = self.provider.get_nifty50_breadth(
            NIFTY_50_SYMBOLS,
            as_of_time="09:25",
            target_date=target_date,
        )

        # If equal or unavailable, fall back carefully to SHORT on declines >= advances
        bias = "LONG" if advances > declines else "SHORT"

        sector_symbols = list(SECTOR_INDICES.values())
        frames = self.provider.get_batch_intraday_5m(sector_symbols, target_date=target_date)

        rankings: List[Tuple[str, float]] = []
        for sector_name, idx_sym in SECTOR_INDICES.items():
            df = frames.get(idx_sym)
            if df is None or df.empty:
                continue
            prev_close = self.provider.get_prev_close(idx_sym, target_date=target_date)
            if not prev_close or prev_close <= 0:
                prev_close = float(df["Open"].iloc[0])

            snap = df[df.index.strftime("%H:%M") <= "09:25"]
            if snap.empty:
                snap = df.iloc[:1]
            ltp = float(snap["Close"].iloc[-1])
            pct_chg = ((ltp - prev_close) / prev_close) * 100.0
            rankings.append((sector_name, round(pct_chg, 2)))

        if not rankings:
            # Safe fallback if index ticker data is temporarily missing
            fallback_sector = self.config.sector_override or "Nifty IT"
            return SentimentSnapshot(
                advances=advances,
                declines=declines,
                bias=bias,
                selected_sector=fallback_sector,
                sector_change_pct=0.0,
                sector_rankings=[(fallback_sector, 0.0)],
            )

        if bias == "SHORT":
            rankings.sort(key=lambda item: item[1])                # Most negative first
        else:
            rankings.sort(key=lambda item: item[1], reverse=True)  # Most positive first

        if self.config.sector_override and self.config.sector_override in SECTOR_FO_UNIVERSE:
            chosen_name = self.config.sector_override
            chosen_pct = dict(rankings).get(chosen_name, 0.0)
        else:
            chosen_name, chosen_pct = rankings[0]

        return SentimentSnapshot(
            advances=advances,
            declines=declines,
            bias=bias,
            selected_sector=chosen_name,
            sector_change_pct=chosen_pct,
            sector_rankings=rankings,
        )

    # ---- Step 2 & 3: Indicator enrichment ----
    def enrich_indicators(self, df: pd.DataFrame) -> pd.DataFrame:
        """
        Compute:
          - EMA_10 on 5-min Close prices
          - prev_day_lowest_volume (strictly prior bars starting from 09:15 AM)
          - day_lowest_volume (running minimum including current bar)
        """
        out = df.copy()
        out["EMA"] = out["Close"].ewm(span=self.config.ema_period, adjust=False).mean()
        out["DayLowVol"] = out["Volume"].cummin()
        out["PrevDayLowVol"] = out["DayLowVol"].shift(1)
        out["IsGreen"] = out["Close"] > out["Open"]
        out["IsRed"] = out["Close"] < out["Open"]
        return out

    def _compute_trigger_prices(
        self,
        bias: str,
        sig_high: float,
        sig_low: float,
    ) -> Tuple[float, float, float, float, int]:
        """Compute Trigger Entry, Stop Loss, SL Points, 1:2 Target, and dynamic Qty."""
        buf_frac = self.config.trigger_buffer_pct / 100.0
        if bias == "SHORT":
            trigger = round(sig_low * (1.0 - buf_frac), 2)
            sl = round(sig_high, 2)
            sl_pts = round(sl - trigger, 2)
            target = round(trigger - 2.0 * sl_pts, 2)
        else:
            trigger = round(sig_high * (1.0 + buf_frac), 2)
            sl = round(sig_low, 2)
            sl_pts = round(trigger - sl, 2)
            target = round(trigger + 2.0 * sl_pts, 2)

        if sl_pts <= 0:
            return trigger, sl, 0.0, target, 0

        qty = int(math.floor(self.config.risk_per_trade / sl_pts))
        return trigger, sl, sl_pts, target, max(qty, 0)

    def evaluate_stock(
        self,
        ticker: str,
        raw_df: pd.DataFrame,
        prev_close: float,
        bias: str,
        up_to_time: Optional[str] = None,
    ) -> StockState:
        """
        Run the complete bar-by-bar state machine on a single F&O stock.
        up_to_time ('HH:MM') slices the session for Replay / Live polling snapshots.
        """
        df = self.enrich_indicators(raw_df)
        if up_to_time:
            df = df[df.index.strftime("%H:%M") <= up_to_time]

        if df.empty:
            return StockState(
                ticker=ticker,
                prev_close=prev_close,
                pct_change_0925=0.0,
                current_price=prev_close,
                current_pct_change=0.0,
                excluded_reason="No 5m data",
                status="WATCHING",
            )

        snap_0925 = df[df.index.strftime("%H:%M") <= "09:25"]
        price_0925 = float(snap_0925["Close"].iloc[-1]) if not snap_0925.empty else float(df["Close"].iloc[0])
        pct_0925 = ((price_0925 - prev_close) / prev_close) * 100.0 if prev_close > 0 else 0.0

        last_price = float(df["Close"].iloc[-1])
        cur_pct = ((last_price - prev_close) / prev_close) * 100.0 if prev_close > 0 else 0.0

        state = StockState(
            ticker=ticker,
            prev_close=round(prev_close, 2),
            pct_change_0925=round(pct_0925, 2),
            current_price=round(last_price, 2),
            current_pct_change=round(cur_pct, 2),
        )

        # Exhaustion filter (> ±5% move by 09:25-09:30 IST)
        if abs(pct_0925) > self.config.max_move_pct:
            state.excluded_reason = f"Moved {pct_0925:+.2f}% (> ±{self.config.max_move_pct:.1f}%)"
            state.status = "EXCLUDED"
            return state

        for ts, row in df.iterrows():
            hm = ts.strftime("%H:%M")
            open_p = float(row["Open"])
            high_p = float(row["High"])
            low_p = float(row["Low"])
            close_p = float(row["Close"])
            vol = float(row["Volume"])
            ema = float(row["EMA"])
            prev_min_vol = float(row["PrevDayLowVol"]) if not np.isnan(row["PrevDayLowVol"]) else None

            # Ignore first three 5-minute candles (09:15, 09:20, 09:25) for signals
            if hm in self.NOISE_CANDLE_TIMES:
                continue

            # Ignore stock completely once max stop-outs are exhausted
            if state.status in {"LOCKED (MAX SL)", "EXITED (TIME)", "EXITED (EMA10)"}:
                continue

            # ----------------------------------------------------------------
            # A. MANAGE OPEN POSITION (TRIGGERED or 1:2 BOOKED)
            # ----------------------------------------------------------------
            if state.status in {"TRIGGERED", "1:2 BOOKED"} and state.entry_price is not None:
                entry = state.entry_price
                cur_sl = state.current_sl if state.current_sl is not None else entry
                target = state.target_price if state.target_price is not None else entry

                # Check Option B EMA confirmation breakout trigger from previous bar
                if (
                    state.half_booked
                    and self.config.exit_mode in {"both", "ema10"}
                    and state.ema_exit_confirm_level is not None
                ):
                    level = state.ema_exit_confirm_level
                    ema_hit = (high_p > level) if bias == "SHORT" else (low_p < level)
                    if ema_hit:
                        exit_p = level
                        pnl_leg = (
                            (entry - exit_p) * state.qty_remaining
                            if bias == "SHORT"
                            else (exit_p - entry) * state.qty_remaining
                        )
                        state.realized_pnl += pnl_leg
                        state.qty_remaining = 0
                        state.exit_price = round(exit_p, 2)
                        state.exit_time = hm
                        state.option_b_status = f"Exited @{exit_p:.2f} ({hm})"
                        if self.config.exit_mode == "ema10":
                            state.status = "EXITED (EMA10)"
                            continue

                # Check Stop Loss hit (conservative intrabar priority)
                sl_hit = (high_p >= cur_sl) if bias == "SHORT" else (low_p <= cur_sl)
                if sl_hit:
                    pnl_leg = (
                        (entry - cur_sl) * state.qty_remaining
                        if bias == "SHORT"
                        else (cur_sl - entry) * state.qty_remaining
                    )
                    state.realized_pnl += pnl_leg
                    state.qty_remaining = 0
                    state.exit_price = round(cur_sl, 2)
                    state.exit_time = hm
                    state.entry_price = None
                    state.ema_exit_confirm_level = None

                    if state.half_booked:
                        # Breakeven stop on runner leg after 1:2 already locked profit
                        state.status = "1:2 BOOKED"
                        state.option_a_status = f"Cost SL @{cur_sl:.2f}"
                        state.option_b_status = f"Cost SL @{cur_sl:.2f}"
                        continue

                    if state.attempts_used >= self.config.max_reentries:
                        state.status = "LOCKED (MAX SL)"
                    else:
                        state.status = "SL HIT"
                    continue

                # Check 1:2 partial profit target
                if not state.half_booked:
                    tgt_hit = (low_p <= target) if bias == "SHORT" else (high_p >= target)
                    if tgt_hit:
                        book_qty = max(1, state.qty_initial // 2) if state.qty_initial > 1 else state.qty_initial
                        pnl_half = (
                            (entry - target) * book_qty
                            if bias == "SHORT"
                            else (target - entry) * book_qty
                        )
                        state.realized_pnl += pnl_half
                        state.qty_remaining = max(0, state.qty_initial - book_qty)
                        state.half_booked = True
                        state.booked_time = hm
                        state.current_sl = entry  # Move remaining SL to Cost (risk-free)
                        state.status = "1:2 BOOKED"

                # Track EMA 10 exit confirmation signal (only active after 1:2 or monitored)
                if state.half_booked:
                    if bias == "SHORT" and close_p > ema:
                        state.ema_exit_confirm_level = round(high_p, 2)
                        state.option_b_status = f"Watch > {high_p:.2f} (EMA {ema:.2f})"
                    elif bias == "LONG" and close_p < ema:
                        state.ema_exit_confirm_level = round(low_p, 2)
                        state.option_b_status = f"Watch < {low_p:.2f} (EMA {ema:.2f})"
                    else:
                        state.option_b_status = f"Hold (EMA {ema:.2f})"

                # Option A: Intraday Time Exit (15:15 IST)
                if hm >= self.config.time_exit_hm and state.qty_remaining > 0:
                    pnl_leg = (
                        (entry - close_p) * state.qty_remaining
                        if bias == "SHORT"
                        else (close_p - entry) * state.qty_remaining
                    )
                    state.realized_pnl += pnl_leg
                    state.qty_remaining = 0
                    state.exit_price = round(close_p, 2)
                    state.exit_time = hm
                    state.option_a_status = f"Time Exit @{close_p:.2f} ({hm})"
                    state.status = "EXITED (TIME)"
                continue

            # ----------------------------------------------------------------
            # B. CHECK PENDING STOP ORDER TRIGGER
            # ----------------------------------------------------------------
            if state.status == "PENDING TRIGGER" and state.pending is not None:
                triggered = (
                    (low_p <= state.pending.trigger_price)
                    if bias == "SHORT"
                    else (high_p >= state.pending.trigger_price)
                )
                if triggered:
                    p = state.pending
                    state.status = "TRIGGERED"
                    state.attempts_used += 1
                    state.entry_price = p.trigger_price
                    state.entry_time = hm
                    state.current_sl = p.stop_loss
                    state.target_price = p.target_price
                    state.qty_initial = p.quantity
                    state.qty_remaining = p.quantity
                    state.half_booked = False
                    state.ema_exit_confirm_level = None
                    state.option_a_status = f"Exit at {self.config.time_exit_hm}"
                    state.option_b_status = f"EMA{self.config.ema_period} trail armed"
                    continue

            # ----------------------------------------------------------------
            # C. CHECK NEW OPPOSITE-COLOR LOWEST-VOLUME SIGNAL (includes trailing)
            # ----------------------------------------------------------------
            is_opposite = (close_p > open_p) if bias == "SHORT" else (close_p < open_p)
            is_strictly_lowest = (
                prev_min_vol is not None and vol > 0 and vol < prev_min_vol
            )

            if is_opposite and is_strictly_lowest and state.attempts_used < self.config.max_reentries:
                trigger, sl, sl_pts, target, qty = self._compute_trigger_prices(
                    bias, high_p, low_p
                )
                if qty > 0 and sl_pts > 0:
                    state.pending = PendingOrder(
                        candle_time=hm,
                        candle_volume=vol,
                        prev_day_low_volume=prev_min_vol,
                        signal_high=round(high_p, 2),
                        signal_low=round(low_p, 2),
                        trigger_price=trigger,
                        stop_loss=sl,
                        sl_points=sl_pts,
                        target_price=target,
                        quantity=qty,
                    )
                    state.last_signal_time = hm
                    state.last_signal_vol = vol
                    state.last_prev_min_vol = prev_min_vol
                    state.status = "PENDING TRIGGER"

        # Compute mark-to-market unrealized PnL for open legs
        if state.entry_price is not None and state.qty_remaining > 0:
            state.unrealized_pnl = round(
                (state.entry_price - last_price) * state.qty_remaining
                if bias == "SHORT"
                else (last_price - state.entry_price) * state.qty_remaining,
                2,
            )
        state.realized_pnl = round(state.realized_pnl, 2)
        return state


# ============================================================================
# 5. RICH CLI DASHBOARD RENDERER
# ============================================================================

def format_vol(val: float) -> str:
    if val <= 0:
        return "-"
    if val >= 1_000_000:
        return f"{val / 1_000_000:.2f}M"
    if val >= 1_000:
        return f"{val / 1_000:.1f}k"
    return f"{int(val)}"


def render_dashboard(
    console: Console,
    sentiment: SentimentSnapshot,
    states: List[StockState],
    config: ScreenerConfig,
    snapshot_time: str,
) -> None:
    bias_style = "bold green" if sentiment.bias == "LONG" else "bold red"

    header_text = Text()
    header_text.append("NSE F&O INTRADAY SCREENER   ", style="bold white")
    header_text.append(f"Mode: {config.mode.upper()}   ", style="cyan")
    header_text.append(f"Provider: {config.provider}   ", style="cyan")
    header_text.append(f"IST: {snapshot_time}\\n", style="white")
    header_text.append("Market Bias: ", style="dim")
    header_text.append(f"{sentiment.bias} ", style=bias_style)
    header_text.append(f"(Adv {sentiment.advances} / Dec {sentiment.declines})   ", style="white")
    header_text.append("Sector: ", style="dim")
    header_text.append(
        f"{sentiment.selected_sector} ({sentiment.sector_change_pct:+.2f}%)   ",
        style=bias_style,
    )
    header_text.append(f"Risk/Trade: INR {config.risk_per_trade:,.0f}", style="yellow")

    console.print(Panel(header_text, border_style="bright_blue", box=box.ROUNDED))

    table = Table(
        box=box.SIMPLE_HEAVY,
        header_style="bold cyan",
        expand=True,
        show_lines=False,
    )
    table.add_column("Ticker", style="bold white", no_wrap=True)
    table.add_column("% Chg", justify="right", no_wrap=True)
    table.add_column("Sig Time", justify="center", no_wrap=True)
    table.add_column("Sig Vol / Prev Low", justify="right", no_wrap=True)
    table.add_column("Trigger", justify="right", no_wrap=True)
    table.add_column("SL", justify="right", no_wrap=True)
    table.add_column("SL Pts", justify="right", no_wrap=True)
    table.add_column("1:2 Target", justify="right", no_wrap=True)
    table.add_column("Qty", justify="right", no_wrap=True)
    table.add_column("Att", justify="center", no_wrap=True)
    table.add_column("Exit Plan (A / B)", no_wrap=False)
    table.add_column("Status", justify="left", no_wrap=True)

    status_styles = {
        "WATCHING": "dim white",
        "PENDING TRIGGER": "bold yellow",
        "TRIGGERED": "bold cyan",
        "1:2 BOOKED": "bold green",
        "SL HIT": "bold red",
        "LOCKED (MAX SL)": "red",
        "EXITED (TIME)": "green",
        "EXITED (EMA10)": "green",
        "EXCLUDED": "dim red",
    }

    for st in states:
        pct_style = "green" if st.current_pct_change > 0 else "red" if st.current_pct_change < 0 else "white"
        p = st.pending
        sig_time = p.candle_time if p else st.last_signal_time
        vol_pair = (
            f"{format_vol(p.candle_volume)} / {format_vol(p.prev_day_low_volume)}"
            if p
            else "-"
        )
        trigger_str = f"{(st.entry_price or p.trigger_price):.2f}" if (st.entry_price or p) else "-"
        sl_val = st.current_sl if st.current_sl is not None else (p.stop_loss if p else None)
        sl_str = f"{sl_val:.2f}" if sl_val is not None else "-"
        sl_pts_str = f"{p.sl_points:.2f}" if p else "-"
        tgt_val = st.target_price if st.target_price is not None else (p.target_price if p else None)
        tgt_str = f"{tgt_val:.2f}" if tgt_val is not None else "-"
        qty_str = str(st.qty_initial or (p.quantity if p else 0)) if (st.qty_initial or p) else "-"
        exit_plan = (
            st.excluded_reason
            if st.excluded_reason
            else f"A: {st.option_a_status} | B: {st.option_b_status}"
        )

        table.add_row(
            st.ticker.replace(".NS", ""),
            f"[{pct_style}]{st.current_pct_change:+.2f}%[/{pct_style}]",
            sig_time,
            vol_pair,
            trigger_str,
            sl_str,
            sl_pts_str,
            tgt_str,
            qty_str,
            f"{st.attempts_used}/{config.max_reentries}",
            exit_plan,
            f"[{status_styles.get(st.status, 'white')}]{st.status}[/{status_styles.get(st.status, 'white')}]",
        )

    console.print(table)


# ============================================================================
# 6. RUN MODES: LIVE POLLING & BACKTEST / REPLAY
# ============================================================================

def seconds_until_next_5m_close(buffer_sec: int = 4) -> float:
    now = datetime.now(IST)
    minutes_past = now.minute % 5
    next_close = now.replace(second=0, microsecond=0) + timedelta(minutes=(5 - minutes_past))
    wait = (next_close - now).total_seconds() + buffer_sec
    return max(wait, 5.0)


def run_scan_once(
    strategy: IntradayLowVolumeStrategy,
    provider: BaseDataProvider,
    config: ScreenerConfig,
    sentiment: SentimentSnapshot,
    up_to_time: Optional[str] = None,
) -> List[StockState]:
    universe = SECTOR_FO_UNIVERSE.get(sentiment.selected_sector, [])
    target_date = config.backtest_date if config.mode == "backtest" else None
    frames = provider.get_batch_intraday_5m(universe, target_date=target_date)

    states: List[StockState] = []
    for sym in universe:
        df = frames.get(sym)
        if df is None or df.empty:
            continue
        prev_close = provider.get_prev_close(sym, target_date=target_date)
        if not prev_close or prev_close <= 0:
            prev_close = float(df["Open"].iloc[0])
        st = strategy.evaluate_stock(
            ticker=sym,
            raw_df=df,
            prev_close=prev_close,
            bias=sentiment.bias,
            up_to_time=up_to_time,
        )
        states.append(st)

    # Prioritize Top Losers (SHORT) or Top Gainers (LONG) inside the selected sector
    states.sort(
        key=lambda item: item.pct_change_0925,
        reverse=(sentiment.bias == "LONG"),
    )
    return states[: config.top_n_stocks]


def parse_args() -> ScreenerConfig:
    parser = argparse.ArgumentParser(description="NSE F&O 5-Min Lowest-Volume Intraday Screener")
    parser.add_argument("--mode", choices=["live", "backtest"], default="${config.runMode}")
    parser.add_argument("--date", dest="backtest_date", default="${config.backtestDate}", help="YYYY-MM-DD for backtest mode")
    parser.add_argument("--provider", choices=["yfinance", "fyers"], default="${config.dataProvider}")
    parser.add_argument("--risk", type=float, default=${config.riskPerTrade}, help="Fixed INR risk per trade")
    parser.add_argument("--buffer", type=float, default=${config.triggerBufferPct}, help="Trigger buffer %% beyond signal H/L")
    parser.add_argument("--max-move", type=float, default=${config.maxMovePct}, help="Exclude stocks moved > ±X%% by 09:25")
    parser.add_argument("--max-reentries", type=int, default=${config.maxReentries}, help="Max trade attempts per stock per day")
    parser.add_argument("--exit-mode", choices=["both", "time", "ema10"], default="${config.exitMode}")
    parser.add_argument("--ema", type=int, default=${config.emaPeriod}, help="EMA period for Option B trailing exit")
    parser.add_argument("--sector", default=None, help="Optional manual sector override (e.g., 'Nifty IT')")
    parser.add_argument("--replay", action="store_true", help="Step candle-by-candle in backtest mode")
    args = parser.parse_args()

    return ScreenerConfig(
        mode=args.mode,
        provider=args.provider,
        backtest_date=args.backtest_date if args.mode == "backtest" else None,
        risk_per_trade=args.risk,
        trigger_buffer_pct=args.buffer,
        max_move_pct=args.max_move,
        max_reentries=args.max_reentries,
        exit_mode=args.exit_mode,
        ema_period=args.ema,
        sector_override=args.sector,
    )


def main() -> None:
    config = parse_args()
    console = Console()
    provider = create_provider(config.provider)
    strategy = IntradayLowVolumeStrategy(provider, config)

    console.print(f"[bold cyan]Initializing Step 1 sentiment scan ({config.provider})...[/bold cyan]")
    target_date = config.backtest_date if config.mode == "backtest" else None
    sentiment = strategy.evaluate_step1_sentiment(target_date=target_date)

    if config.mode == "backtest":
        states = run_scan_once(strategy, provider, config, sentiment, up_to_time="15:25")
        console.clear()
        render_dashboard(
            console,
            sentiment,
            states,
            config,
            snapshot_time=f"{config.backtest_date} 15:25 IST (EOD Replay)",
        )
        return

    # Live Polling Mode: refreshes precisely after every 5-minute candle close
    try:
        while True:
            now_ist = datetime.now(IST)
            if now_ist.strftime("%H:%M") > "15:30":
                console.print("[yellow]NSE session ended (15:30 IST). Exiting screener.[/yellow]")
                break

            states = run_scan_once(strategy, provider, config, sentiment, up_to_time=None)
            console.clear()
            render_dashboard(
                console,
                sentiment,
                states,
                config,
                snapshot_time=now_ist.strftime("%Y-%m-%d %H:%M:%S IST"),
            )

            wait_sec = seconds_until_next_5m_close(config.poll_buffer_sec)
            console.print(f"[dim]Next 5-min candle scan in {wait_sec:.0f}s (Ctrl+C to stop)...[/dim]")
            time.sleep(wait_sec)
    except KeyboardInterrupt:
        console.print("\\n[yellow]Screener stopped by user.[/yellow]")


if __name__ == "__main__":
    main()
`;
}

export function generateRequirementsTxt(config: StrategyConfig): string {
  const fyersLine =
    config.dataProvider === 'fyers'
      ? 'fyers-apiv3>=3.1.4'
      : '# Optional live broker upgrade (uncomment when switching from yfinance to Fyers):\n# fyers-apiv3>=3.1.4';

  return `yfinance>=0.2.50
pandas>=2.2.0
numpy>=1.26.0
rich>=13.9.0
tabulate>=0.9.0
tzdata>=2024.2
${fyersLine}
`;
}

export function generateReadmeMd(config: StrategyConfig): string {
  return `# NSE F&O 5-Minute Intraday Screener

Automated Python scanner implementing the 3-step price-action & lowest-volume reversal strategy for NSE F&O equities.

## Files

- \`nse_screener.py\` — Core 3-step strategy engine, risk calculator, CLI dashboard, and polling/backtest runner.
- \`data_providers.py\` — Clean provider abstraction (\`YFinanceDataProvider\` out of the box + \`FyersDataProvider\` drop-in template).
- \`requirements.txt\` — Minimal Python dependencies.

## Quick Setup (Python 3.10+)

\`\`\`bash
python -m venv .venv
source .venv/bin/activate      # Windows PowerShell: .venv\\Scripts\\Activate.ps1
pip install -r requirements.txt
\`\`\`

## Running the Screener

Run with your configured parameters:

\`\`\`bash
${buildCliCommand(config)}
\`\`\`

### Backtest / Past Date Replay (yfinance ~60-day intraday window)

\`\`\`bash
python nse_screener.py --mode backtest --date ${config.backtestDate} --risk ${config.riskPerTrade} --exit-mode ${config.exitMode}
\`\`\`

### Live Polling Mode (refreshes after each 5-minute candle close)

\`\`\`bash
python nse_screener.py --mode live --provider yfinance --risk ${config.riskPerTrade}
\`\`\`

### Upgrading to Fyers API v3 (Live Tick / Low-Latency Candles)

1. Install Fyers SDK: \`pip install fyers-apiv3\`
2. Export your credentials in your shell:
   \`\`\`bash
   export FYERS_CLIENT_ID="YOUR_APP_ID-100"
   export FYERS_ACCESS_TOKEN="YOUR_DAILY_ACCESS_TOKEN"
   \`\`\`
3. Run using the Fyers adapter with zero changes to strategy logic:
   \`\`\`bash
   python nse_screener.py --mode live --provider fyers --risk ${config.riskPerTrade}
   \`\`\`

## Risk & Disclaimer

Verify current quarterly NSE F&O constituent lists and daily price bands/circuits before deploying live orders. This scanner generates trade signals and risk-sized quantities for research and manual confirmation—it does not place automated broker orders.
`;
}

export function getGeneratedFiles(config: StrategyConfig): Record<PythonFileKey, string> {
  return {
    'nse_screener.py': generateMainScreenerPy(config),
    'data_providers.py': generateDataProvidersPy(config),
    'requirements.txt': generateRequirementsTxt(config),
    'README.md': generateReadmeMd(config),
  };
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
