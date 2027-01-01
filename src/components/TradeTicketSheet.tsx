import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, RefreshCw, Send, ShieldCheck, X } from 'lucide-react';
import {
  cleanTickerName,
  copyToClipboard,
  formatFyersOptionSymbol,
  formatOptionCopyText,
  formatStrikeLabel,
  getStrikeChoices,
} from '../lib/atmStrike';
import { getStockSegment } from '../lib/nseUniverse';
import {
  estimateBlackScholesOption,
  formatInr,
  formatPct,
  getEquityCapitalMetrics,
  getEstimatedLotSize,
  getNextMonthlyExpiry,
} from '../lib/optionPricing';
import { BrokerOrderRecord, FyersStatusResponse, TradeAlert } from '../types/strategy';
import { CopyAtmBar } from './CopyAtmBar';

interface TradeTicketSheetProps {
  alert: TradeAlert | null;
  initialMode?: 'paper' | 'live';
  fyersStatus: FyersStatusResponse | null;
  onClose: () => void;
  onOrderSubmitted: (order: BrokerOrderRecord) => void;
}

interface OptionQuoteState {
  premium: number;
  delta: number;
  dteDays: number;
  expiryDate: string;
  fyersSymbol: string;
  source: 'fyers_live' | 'bs_estimate';
  feed?: 'fyers_quotes' | 'options_chain' | 'bs_estimate';
  bid?: number;
  ask?: number;
  spread?: number;
  ageSec?: number | null;
  isFresh?: boolean;
  staleReason?: string;
  lotSize?: number;
  tickSize?: number;
  lotSource?: 'fyers_master' | 'static_fallback';
  strikes?: number[];
  atmStrike?: number;
}

function roundTick(n: number): number {
  return Number((Math.round(n * 20) / 20).toFixed(2));
}

export function TradeTicketSheet({
  alert,
  initialMode = 'paper',
  fyersStatus,
  onClose,
  onOrderSubmitted,
}: TradeTicketSheetProps) {
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [instrument, setInstrument] = useState<'OPTION' | 'EQUITY'>('OPTION');
  const [exitLegMode, setExitLegMode] = useState<'split_50_50' | 'sl_only' | 'full_target'>('split_50_50');
  const [confirmLive, setConfirmLive] = useState(false);
  const [orderType, setOrderType] = useState<'STOP_LIMIT' | 'LIMIT' | 'MARKET'>('STOP_LIMIT');
  const [slippagePct, setSlippagePct] = useState<number>(0.5);

  // Stock (MIS Equity) state
  const [eqQty, setEqQty] = useState<string>('1');
  const [eqEntry, setEqEntry] = useState<number>(0);
  const [eqSl, setEqSl] = useState<number>(0);
  const [eqTarget, setEqTarget] = useState<number>(0);

  // Option (CE/PE) state
  const [optionType, setOptionType] = useState<'CE' | 'PE'>('CE');
  const [selectedStrike, setSelectedStrike] = useState<number>(0);
  const [lots, setLots] = useState<string>('1');
  const [optEntry, setOptEntry] = useState<number>(0);
  const [optSl, setOptSl] = useState<number>(0);
  const [optTarget, setOptTarget] = useState<number>(0);
  const [optQuote, setOptQuote] = useState<OptionQuoteState | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [quoteRefreshTick, setQuoteRefreshTick] = useState(0);
  const userEditedPricesRef = useRef(false);
  const [copiedContract, setCopiedContract] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const isFnoStock = alert ? getStockSegment(alert.ticker) === 'FNO' : false;
  const strategyOptionType: 'CE' | 'PE' = alert?.side === 'SELL' ? 'PE' : 'CE';

  const isAlertCandle = alert ? alert.kind !== 'ENTRY_TRIGGERED' : false;
  const baseSpot = useMemo(() => {
    if (!alert) return 0;
    return alert.triggerPrice && alert.triggerPrice > 0 ? roundTick(alert.triggerPrice) : 0;
  }, [alert]);

  const currentSpot = useMemo(() => {
    if (!alert) return 0;
    return alert.currentSpot && alert.currentSpot > 0 ? roundTick(alert.currentSpot) : 0;
  }, [alert]);

  const spotAlreadyCrossed = useMemo(() => {
    if (!alert || !isAlertCandle || currentSpot <= 0 || baseSpot <= 0) return false;
    return alert.side === 'SELL' ? currentSpot <= baseSpot : currentSpot >= baseSpot;
  }, [alert, isAlertCandle, currentSpot, baseSpot]);

  const remainingSpotDist = useMemo(() => {
    if (!alert || !isAlertCandle || currentSpot <= 0 || baseSpot <= 0 || spotAlreadyCrossed) {
      return 0;
    }
    return alert.side === 'SELL'
      ? Math.max(0, currentSpot - baseSpot)
      : Math.max(0, baseSpot - currentSpot);
  }, [alert, isAlertCandle, currentSpot, baseSpot, spotAlreadyCrossed]);

  const orderTypeRef = useRef(orderType);
  orderTypeRef.current = orderType;

  const baseStockSlDist = useMemo(() => {
    if (!alert || baseSpot <= 0) return 0;
    const rawSl =
      alert.stopLoss && alert.stopLoss > 0
        ? roundTick(alert.stopLoss)
        : roundTick(alert.side === 'BUY' ? baseSpot * 0.995 : baseSpot * 1.005);
    return Math.abs(baseSpot - rawSl);
  }, [alert, baseSpot]);

  const baseStockTgtDist = useMemo(() => {
    if (!alert || baseSpot <= 0) return 0;
    if (alert.targetPrice && alert.targetPrice > 0) {
      return Math.abs(roundTick(alert.targetPrice) - baseSpot);
    }
    return baseStockSlDist * 2;
  }, [alert, baseSpot, baseStockSlDist]);

  const strikeChoices = useMemo(() => {
    if (!alert || baseSpot <= 0) {
      return { atm: 0, step: 5, defaultOptionType: 'CE' as const, strikes: [] as number[] };
    }
    return getStrikeChoices(alert.ticker, baseSpot, alert.bias);
  }, [alert, baseSpot]);

  useEffect(() => {
    if (!alert) return;
    const fno = getStockSegment(alert.ticker) === 'FNO';
    const baseSl =
      alert.stopLoss && alert.stopLoss > 0
        ? roundTick(alert.stopLoss)
        : baseSpot > 0
        ? roundTick(alert.side === 'BUY' ? baseSpot * 0.995 : baseSpot * 1.005)
        : 0;
    const slDist = baseSpot > 0 && baseSl > 0 ? Math.abs(baseSpot - baseSl) : 0;
    const baseTarget =
      alert.targetPrice && alert.targetPrice > 0
        ? roundTick(alert.targetPrice)
        : baseSpot > 0 && slDist > 0
        ? roundTick(
            alert.side === 'BUY'
              ? baseSpot + slDist * 2
              : Math.max(0.05, baseSpot - slDist * 2)
          )
        : 0;

    setMode(initialMode);
    setInstrument(fno ? 'OPTION' : 'EQUITY');
    setExitLegMode('split_50_50');
    setConfirmLive(false);
    setOrderType(
      alert.kind === 'ENTRY_TRIGGERED' || spotAlreadyCrossed ? 'LIMIT' : 'STOP_LIMIT'
    );
    setSlippagePct(0.5);

    setEqQty(String(Math.max(1, alert.quantity ?? (slDist > 0 ? Math.floor(1000 / slDist) : 1))));
    setEqEntry(baseSpot);
    setEqSl(baseSl);
    setEqTarget(baseTarget);

    const sc = getStrikeChoices(alert.ticker, baseSpot, alert.bias);
    setOptionType(alert.side === 'SELL' ? 'PE' : 'CE');
    setSelectedStrike(sc.atm);
    setLots('1');
    setOptQuote(null);
    userEditedPricesRef.current = false;
    setError(null);
    setSuccessMsg(null);
  }, [alert, initialMode, baseSpot, spotAlreadyCrossed]);

  const computeOptionLevelsForOrderType = (
    q: OptionQuoteState,
    targetOrderType: 'STOP_LIMIT' | 'LIMIT' | 'MARKET'
  ) => {
    const prem = roundTick(Math.max(0.05, q.premium));
    const absDelta = Math.max(0.15, Math.min(0.95, Math.abs(q.delta)));
    const shouldProjectAboveLtp =
      targetOrderType === 'STOP_LIMIT' && isAlertCandle && !spotAlreadyCrossed;
    const liveRef = roundTick(Math.max(prem, q.ask && q.ask > 0 ? q.ask : 0));
    const minBuffer = Math.max(0.1, roundTick(liveRef * 0.002));
    const entry = shouldProjectAboveLtp
      ? roundTick(Math.max(liveRef + minBuffer, prem + remainingSpotDist * absDelta))
      : prem;
    const slPts = roundTick(
      Math.min(Math.max(0.05, entry - 0.05), Math.max(0.05, baseStockSlDist * absDelta))
    );
    const tgtPts = roundTick(Math.max(0.05, baseStockTgtDist * absDelta));
    return {
      entry,
      sl: roundTick(Math.max(0.05, entry - slPts)),
      target: roundTick(entry + tgtPts),
    };
  };

  // Fetch live Fyers / Black-Scholes option quote on contract change/manual refresh and poll every 3s while open
  useEffect(() => {
    if (!alert || !isFnoStock || instrument !== 'OPTION' || selectedStrike <= 0 || baseSpot <= 0) {
      return;
    }

    let cancelled = false;
    const applyEstimate = (q: OptionQuoteState, updatePriceFields: boolean) => {
      setOptQuote(q);
      if (!updatePriceFields) return;
      const levels = computeOptionLevelsForOrderType(q, orderTypeRef.current);
      setOptEntry(levels.entry);
      setOptSl(levels.sl);
      setOptTarget(levels.target);
    };

    const localEst = estimateBlackScholesOption(baseSpot, selectedStrike, optionType);
    const localExp = getNextMonthlyExpiry();
    userEditedPricesRef.current = false;
    applyEstimate(
      {
        premium: localEst.premium,
        delta: localEst.delta,
        dteDays: localEst.dteDays,
        expiryDate: localEst.expiryDate || localExp.dateStr,
        fyersSymbol: formatFyersOptionSymbol(alert.ticker, selectedStrike, optionType),
        source: 'bs_estimate',
        feed: 'bs_estimate',
        ageSec: null,
        isFresh: false,
      },
      true
    );

    const params = new URLSearchParams({
      ticker: alert.ticker,
      spot: String(baseSpot),
      strike: String(selectedStrike),
      type: optionType,
    });

    const fetchQuote = (isBackgroundPoll: boolean) => {
      if (cancelled || (isBackgroundPoll && typeof document !== 'undefined' && document.hidden)) {
        return;
      }
      if (!isBackgroundPoll) setLoadingQuote(true);
      fetch(`/api/options/quote?${params.toString()}`, { credentials: 'include' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: (OptionQuoteState & { ok?: boolean }) | null) => {
          if (cancelled || !j?.ok || !Number.isFinite(j.premium) || j.premium <= 0) return;
          const shouldOverwriteInputs = !isBackgroundPoll || !userEditedPricesRef.current;
          applyEstimate(
            {
              premium: j.premium,
              delta: j.delta,
              dteDays: j.dteDays,
              expiryDate: j.expiryDate,
              fyersSymbol:
                j.fyersSymbol || formatFyersOptionSymbol(alert.ticker, selectedStrike, optionType),
              source: j.source === 'fyers_live' ? 'fyers_live' : 'bs_estimate',
              feed:
                j.feed === 'fyers_quotes' || j.feed === 'options_chain' || j.feed === 'bs_estimate'
                  ? j.feed
                  : undefined,
              bid: typeof j.bid === 'number' && j.bid > 0 ? j.bid : undefined,
              ask: typeof j.ask === 'number' && j.ask > 0 ? j.ask : undefined,
              spread: typeof j.spread === 'number' && j.spread >= 0 ? j.spread : undefined,
              ageSec: typeof j.ageSec === 'number' ? j.ageSec : null,
              isFresh: typeof j.isFresh === 'boolean' ? j.isFresh : undefined,
              staleReason: typeof j.staleReason === 'string' ? j.staleReason : undefined,
              lotSize: typeof j.lotSize === 'number' && j.lotSize > 0 ? j.lotSize : undefined,
              tickSize: typeof j.tickSize === 'number' && j.tickSize > 0 ? j.tickSize : undefined,
              lotSource: j.lotSource === 'fyers_master' ? 'fyers_master' : 'static_fallback',
              strikes: Array.isArray(j.strikes) && j.strikes.length > 0 ? j.strikes : undefined,
              atmStrike:
                typeof j.atmStrike === 'number' && j.atmStrike > 0 ? j.atmStrike : undefined,
            },
            shouldOverwriteInputs
          );
        })
        .catch(() => {
          // Keep last valid quote / Black-Scholes estimate
        })
        .finally(() => {
          if (!cancelled && !isBackgroundPoll) setLoadingQuote(false);
        });
    };

    fetchQuote(false);
    const timer = window.setInterval(() => fetchQuote(true), 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    alert,
    isFnoStock,
    instrument,
    selectedStrike,
    optionType,
    baseSpot,
    baseStockSlDist,
    baseStockTgtDist,
    remainingSpotDist,
    isAlertCandle,
    spotAlreadyCrossed,
    quoteRefreshTick,
  ]);

  if (!alert) return null;

  const isOption = instrument === 'OPTION' && isFnoStock;
  const isFyersConnected = Boolean(fyersStatus?.configured);
  const staticIpActive = Boolean(fyersStatus?.hasStaticProxy);
  const cleanName = cleanTickerName(alert.ticker);

  // Order direction: Option BUY (CE or PE) is ALWAYS side='BUY'
  const effectiveSide: 'BUY' | 'SELL' = isOption ? 'BUY' : alert.side;
  const parsedLots = Number.parseInt(lots, 10);
  const parsedEqQty = Number.parseInt(eqQty, 10);
  const safeLots = Number.isFinite(parsedLots) && parsedLots >= 1 ? parsedLots : 1;
  const safeLotSize =
    optQuote?.lotSize && optQuote.lotSize > 0
      ? optQuote.lotSize
      : getEstimatedLotSize(alert.ticker, baseSpot);
  const availableStrikes =
    optQuote?.strikes && optQuote.strikes.length > 0 ? optQuote.strikes : strikeChoices.strikes;
  const effectiveAtm =
    optQuote?.atmStrike && optQuote.atmStrike > 0 ? optQuote.atmStrike : strikeChoices.atm;
  const effectiveQty = isOption
    ? safeLots * safeLotSize
    : Number.isFinite(parsedEqQty) && parsedEqQty >= 1
    ? parsedEqQty
    : 1;

  const entryTick = roundTick((isOption ? optEntry : eqEntry) || 0);
  const slTick = roundTick((isOption ? optSl : eqSl) || 0);
  const tgtTick = roundTick((isOption ? optTarget : eqTarget) || 0);
  const slPoints = roundTick(Math.abs(entryTick - slTick));
  const tpPoints = roundTick(Math.abs(tgtTick - entryTick));

  const canSplitHalf = isOption ? safeLots >= 2 : effectiveQty >= 2;
  const bookLots = Math.floor(safeLots / 2);
  const runnerLots = safeLots - bookLots;
  const bookQty = isOption ? bookLots * safeLotSize : Math.floor(effectiveQty / 2);
  const runnerQty = effectiveQty - bookQty;

  const requiresTarget =
    exitLegMode === 'full_target' || (exitLegMode === 'split_50_50' && canSplitHalf);

  const contractLabel = isOption
    ? formatOptionCopyText(alert.ticker, selectedStrike, optionType)
    : cleanName;
  const displayFyersSymbol = isOption
    ? optQuote?.fyersSymbol || formatFyersOptionSymbol(alert.ticker, selectedStrike, optionType)
    : `NSE:${cleanName}-EQ`;

  const eqMetrics = getEquityCapitalMetrics(entryTick || 1, slTick || 1, tgtTick || 1, effectiveQty);
  const optCapital = entryTick * effectiveQty;
  const optMaxLoss = slPoints * effectiveQty;
  const optProfit = tpPoints * effectiveQty;
  const optLossPct = optCapital > 0 ? (optMaxLoss / optCapital) * 100 : 0;
  const optProfitPct = optCapital > 0 ? (optProfit / optCapital) * 100 : 0;

  const slSideOk =
    entryTick > 0 &&
    slTick > 0 &&
    slPoints >= 0.05 &&
    (effectiveSide === 'BUY' ? slTick < entryTick : slTick > entryTick);
  const tpSideOk =
    !requiresTarget ||
    (tgtTick > 0 &&
      tpPoints >= 0.05 &&
      (effectiveSide === 'BUY' ? tgtTick > entryTick : tgtTick < entryTick));
  const contractOk = !isOption || (selectedStrike > 0 && safeLotSize > 0 && safeLots > 0);
  const geometryValid = slSideOk && tpSideOk && contractOk;

  const liveOptionRef =
    isOption && optQuote?.source === 'fyers_live'
      ? roundTick(Math.max(optQuote.premium, optQuote.ask && optQuote.ask > 0 ? optQuote.ask : 0))
      : 0;
  const slLimitBelowLtp =
    isOption &&
    orderType === 'STOP_LIMIT' &&
    effectiveSide === 'BUY' &&
    liveOptionRef > 0 &&
    entryTick <= liveOptionRef;
  const safeBumpTrigger =
    liveOptionRef > 0
      ? roundTick(liveOptionRef + Math.max(0.1, roundTick(liveOptionRef * 0.002)))
      : 0;

  const liveBlockedReason = !isFyersConnected
    ? 'Click Fyers Connect in the top-right header before placing a live order.'
    : !contractOk
    ? 'Select a valid option strike and lot size before placing a live option order.'
    : slLimitBelowLtp
    ? `BUY SL-Limit trigger (₹${entryTick.toFixed(2)}) must be strictly above live LTP/Ask (₹${liveOptionRef.toFixed(2)}) or Fyers will reject it.`
    : !geometryValid
    ? effectiveSide === 'BUY'
      ? requiresTarget
        ? `For BUY ${isOption ? optionType : ''} live orders, Stop Loss must be below Entry and Target above Entry (min ₹0.05 away).`
        : `For BUY ${isOption ? optionType : ''} live orders, Stop Loss must be below Entry (min ₹0.05 away).`
      : requiresTarget
      ? 'For SELL live orders, Stop Loss must be above Entry and Target below Entry (min ₹0.05 away).'
      : 'For SELL live orders, Stop Loss must be above Entry (min ₹0.05 away).'
    : null;

  const handleBumpTriggerAboveLtp = () => {
    if (!isOption || safeBumpTrigger <= 0) return;
    const oldEntry = entryTick > 0 ? entryTick : safeBumpTrigger;
    const slDist = Math.max(0.05, oldEntry - slTick);
    const tgtDist = Math.max(0.05, tgtTick - oldEntry);
    setOptEntry(safeBumpTrigger);
    setOptSl(roundTick(Math.max(0.05, safeBumpTrigger - Math.min(safeBumpTrigger - 0.05, slDist))));
    setOptTarget(roundTick(safeBumpTrigger + tgtDist));
    userEditedPricesRef.current = true;
    setConfirmLive(false);
    setError(null);
  };

  const handleModeChange = (nextMode: 'paper' | 'live') => {
    setMode(nextMode);
    setConfirmLive(false);
    setError(null);
    setSuccessMsg(null);
  };

  const handleInstrumentChange = (next: 'OPTION' | 'EQUITY') => {
    if (next === 'OPTION' && !isFnoStock) return;
    setInstrument(next);
    setConfirmLive(false);
    setError(null);
    setSuccessMsg(null);
  };

  const handleCopyContract = async () => {
    await copyToClipboard(contractLabel);
    setCopiedContract(true);
    window.setTimeout(() => setCopiedContract(false), 1400);
  };

  const handleSubmit = async () => {
    if (!Number.isFinite(entryTick) || entryTick <= 0) {
      setError(`Please enter a valid positive ${isOption ? 'Option Premium' : 'Entry price'}.`);
      return;
    }

    if (mode === 'live') {
      if (liveBlockedReason) {
        setError(liveBlockedReason);
        return;
      }
      if (!confirmLive) {
        setError('Tick the confirmation box before placing a real-money Fyers order.');
        return;
      }
    }

    const baseEntryTick = entryTick;
    const appliedSlipPct = orderType === 'LIMIT' ? slippagePct : 0;
    const effectiveOrderEntry =
      orderType === 'LIMIT' && appliedSlipPct > 0
        ? effectiveSide === 'BUY'
          ? roundTick(Math.max(baseEntryTick + 0.05, baseEntryTick * (1 + appliedSlipPct / 100)))
          : roundTick(Math.max(0.05, Math.min(baseEntryTick - 0.05, baseEntryTick * (1 - appliedSlipPct / 100))))
        : baseEntryTick;

    const safeSl =
      Number.isFinite(slTick) && slTick > 0
        ? slTick
        : roundTick(
            effectiveSide === 'BUY'
              ? Math.max(0.05, baseEntryTick * (isOption ? 0.8 : 0.995))
              : baseEntryTick * 1.005
          );
    const safeDist = Math.abs(baseEntryTick - safeSl);
    const rawSafeTarget =
      Number.isFinite(tgtTick) && tgtTick > 0
        ? tgtTick
        : roundTick(
            effectiveSide === 'BUY'
              ? baseEntryTick + safeDist * 2
              : Math.max(0.05, baseEntryTick - safeDist * 2)
          );
    const safeTarget =
      effectiveSide === 'BUY'
        ? roundTick(Math.max(effectiveOrderEntry + 0.05, rawSafeTarget))
        : roundTick(Math.max(0.05, Math.min(effectiveOrderEntry - 0.05, rawSafeTarget)));

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const payload: Record<string, unknown> = {
        ticker: alert.ticker,
        instrument: isOption ? 'OPTION' : 'EQUITY',
        side: effectiveSide,
        orderType,
        slippagePct: appliedSlipPct,
        mode,
        exitLegMode,
        confirmLive: mode === 'live' ? confirmLive : false,
        qty: effectiveQty,
        entryPrice: effectiveOrderEntry,
        stopLoss: safeSl,
        targetPrice: safeTarget,
        sourceKind: alert.kind === 'ENTRY_TRIGGERED' ? 'LIVE_ENTRY' : 'ALERT_CANDLE',
        signalCandleTime: alert.time,
      };
      if (isOption) {
        payload.optionType = optionType;
        payload.strike = selectedStrike;
        payload.expiryDate = optQuote?.expiryDate || getNextMonthlyExpiry().dateStr;
        payload.contractLabel = contractLabel;
        payload.fyersSymbol = displayFyersSymbol;
        payload.lotSize = safeLotSize;
        payload.lots = safeLots;
        payload.spot = baseSpot;
        if (currentSpot > 0) payload.currentSpot = currentSpot;
        payload.stockSlDist = baseStockSlDist;
        payload.stockTgtDist = baseStockTgtDist;
      }

      const resp = await fetch('/api/fyers/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        order?: BrokerOrderRecord;
      };
      if (json.order) {
        onOrderSubmitted(json.order);
      }
      if (!resp.ok || !json.order || !json.ok) {
        setError(
          json.error ||
            json.order?.brokerMessage ||
            (mode === 'live' ? 'Fyers rejected the live order.' : 'Could not record paper trade.')
        );
        return;
      }
      if (isOption) {
        setOptSl(safeSl);
        setOptTarget(safeTarget);
      } else {
        setEqSl(safeSl);
        setEqTarget(safeTarget);
      }
      if (mode === 'live') {
        setConfirmLive(false);
        setSuccessMsg(
          exitLegMode === 'split_50_50' && canSplitHalf
            ? `Split orders sent (${json.order.brokerOrderId || 'OK'}): ${bookQty} qty SL+1:2 Target, ${runnerQty} qty SL-only runner.`
            : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf)
            ? `Live SL-only order ${json.order.brokerOrderId || ''} sent (trail SL to cost manually in Fyers).`
            : `Live Fyers order ${json.order.brokerOrderId || ''} sent with SL (${slPoints.toFixed(2)} pts) & Target (${tpPoints.toFixed(2)} pts).`
        );
      } else {
        setSuccessMsg(
          `Paper ${isOption ? `${contractLabel} ` : ''}trade ${json.order.brokerOrderId} logged cleanly.`
        );
      }
    } catch {
      setError(
        mode === 'live'
          ? 'Network error contacting server order route.'
          : 'Network error logging paper trade.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-slate-950/55 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ticket-title"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-lg max-h-[92vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl md:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="md:hidden pt-3 pb-1 flex justify-center">
          <span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-xs font-mono font-bold ${
                  isOption
                    ? optionType === 'CE'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-700 dark:text-red-400'
                    : alert.side === 'BUY'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {isOption ? `BUY ${optionType}` : alert.side}
              </span>
              <h2
                id="ticket-title"
                className="text-base font-bold font-mono text-slate-900 dark:text-white truncate"
              >
                {isOption ? contractLabel : cleanName}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {alert.title} · {alert.time} IST · Signal {alert.side === 'BUY' ? 'LONG (CE)' : 'SHORT (PE)'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trade ticket"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Paper / Live Fyers Mode Switch */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => handleModeChange('paper')}
                className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors ${
                  mode === 'paper'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Paper Trade (Safe)
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('live')}
                className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
                  mode === 'live'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isFyersConnected
                      ? mode === 'live'
                        ? 'bg-white'
                        : 'bg-emerald-500'
                      : 'bg-slate-400'
                  }`}
                  aria-hidden="true"
                />
                Live Fyers Order
              </button>
            </div>

            {/* Instrument Switch: Option (CE / PE) vs Stock (MIS) */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                disabled={!isFnoStock}
                onClick={() => handleInstrumentChange('OPTION')}
                className={`min-h-[36px] text-xs font-semibold rounded-lg transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                  isOption
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {isFnoStock ? `Option (BUY ${strategyOptionType})` : 'Option (Cash Only)'}
              </button>
              <button
                type="button"
                onClick={() => handleInstrumentChange('EQUITY')}
                className={`min-h-[36px] text-xs font-semibold rounded-lg transition-colors ${
                  !isOption
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Stock (Intraday MIS)
              </button>
            </div>

            {mode === 'live' && (
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    Real-money {isOption ? `Option BUY (${optionType})` : 'INTRADAY MIS'} order via Fyers API v3
                  </div>
                  <p className="text-[11px] leading-snug opacity-90">
                    {exitLegMode === 'split_50_50' && canSplitHalf ? (
                      <>
                        Sends 2 orders: <strong>{bookQty} qty</strong> with SL ({slPoints.toFixed(2)} pts) + 1:2 Target ({tpPoints.toFixed(2)} pts), and <strong>{runnerQty} qty</strong> with SL only so you can trail to cost in Fyers.
                      </>
                    ) : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf) ? (
                      <>
                        {isOption && safeLots === 1 ? '1 lot cannot be split — attaches ' : 'Attaches '}
                        <strong>stopLoss ({slPoints.toFixed(2)} pts)</strong> only (no Target leg) so you control partial exit and trail SL to cost manually in Fyers.
                      </>
                    ) : (
                      <>
                        Attaches <strong>stopLoss ({slPoints.toFixed(2)} pts)</strong> and <strong>takeProfit ({tpPoints.toFixed(2)} pts)</strong> (exits 100% at Target).
                      </>
                    )}{' '}
                    Outbound static IP proxy: <strong>{staticIpActive ? 'On' : 'Off'}</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Option Contract Selector OR Stock Copy Strip */}
          {isOption ? (
            <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Strategy option pick: <strong className="font-mono text-slate-900 dark:text-white">BUY {strategyOptionType}</strong> ({alert.bias === 'LONG' ? 'Bullish' : 'Bearish'})
                </div>
                <button
                  type="button"
                  onClick={() => setQuoteRefreshTick((t) => t + 1)}
                  disabled={loadingQuote}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 dark:text-sky-400 hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingQuote ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Refresh LTP
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Option strike price"
                  value={selectedStrike}
                  disabled={availableStrikes.length === 0}
                  onChange={(e) => {
                    setSelectedStrike(Number(e.target.value));
                    setConfirmLive(false);
                  }}
                  className="min-h-[38px] px-2.5 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  {availableStrikes.length === 0 ? (
                    <option value={0}>—</option>
                  ) : (
                    availableStrikes.map((st) => (
                      <option key={st} value={st}>
                        {formatStrikeLabel(st)}
                        {st === effectiveAtm ? ' (ATM)' : ''}
                      </option>
                    ))
                  )}
                </select>

                <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                  {(['CE', 'PE'] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      onClick={() => {
                        setOptionType(side);
                        setConfirmLive(false);
                      }}
                      className={`min-h-[32px] px-3 text-xs font-mono font-bold rounded-md transition-colors ${
                        optionType === side
                          ? side === 'CE'
                            ? 'bg-emerald-700 text-white'
                            : 'bg-red-700 text-white'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {side}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={handleCopyContract}
                  className="min-h-[38px] inline-flex items-center gap-1 px-2.5 text-[11px] font-mono font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                >
                  {copiedContract ? (
                    <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copiedContract ? 'Copied' : contractLabel}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                <span className="truncate">{displayFyersSymbol}</span>
                <span>
                  Exp {optQuote?.expiryDate || getNextMonthlyExpiry().dateStr}
                  {optQuote ? ` · ${optQuote.dteDays}d · Δ ${optQuote.delta.toFixed(2)}` : ''}
                  {' · '}
                  <strong
                    className={
                      optQuote?.source === 'fyers_live' && optQuote.isFresh !== false
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }
                  >
                    {loadingQuote
                      ? 'Fetching…'
                      : optQuote?.source === 'fyers_live'
                      ? optQuote.isFresh === false
                        ? optQuote.ageSec !== null && optQuote.ageSec !== undefined && optQuote.ageSec > 120
                          ? `Stale (${optQuote.ageSec}s ago)`
                          : 'Market closed'
                        : `Fyers Live${optQuote.ageSec !== null && optQuote.ageSec !== undefined ? ` · ${optQuote.ageSec}s` : ''}`
                      : 'Est. BS'}
                  </strong>
                </span>
              </div>
              {optQuote && (optQuote.bid !== undefined || optQuote.ask !== undefined || (optQuote.source === 'fyers_live' && optQuote.isFresh === false)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
                  {optQuote.bid !== undefined && optQuote.ask !== undefined ? (
                    <span className="text-slate-600 dark:text-slate-400">
                      LTP ₹{optQuote.premium.toFixed(2)} · Bid ₹{optQuote.bid.toFixed(2)} / Ask ₹{optQuote.ask.toFixed(2)}
                    </span>
                  ) : (
                    <span />
                  )}
                  {optQuote.source === 'fyers_live' && optQuote.isFresh === false && (
                    <span className="text-amber-700 dark:text-amber-400 font-medium">
                      {optQuote.staleReason || 'Quote may be stale — verify in Fyers'}
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Quick copy for broker
              </div>
              <CopyAtmBar ticker={alert.ticker} price={baseSpot} bias={alert.bias} />
            </div>
          )}

          {/* Exit Leg Strategy */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Exit Leg Plan (Target &amp; Runner)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  [
                    'split_50_50',
                    isOption
                      ? safeLots >= 2
                        ? `50/50 (${bookLots}L/${runnerLots}L)`
                        : '50/50 (1L SL)'
                      : effectiveQty >= 2
                      ? `50/50 (${bookQty}/${runnerQty})`
                      : '50/50 (SL)',
                  ],
                  ['sl_only', 'SL Only'],
                  ['full_target', 'Full 1:2'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setExitLegMode(id);
                    setConfirmLive(false);
                    setError(null);
                  }}
                  className={`min-h-[40px] text-xs font-medium rounded-lg border transition-colors ${
                    exitLegMode === id
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600 text-emerald-800 dark:text-emerald-300'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Order Type */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Entry Order Type
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['STOP_LIMIT', 'MARKET', 'LIMIT'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setOrderType(t);
                    setConfirmLive(false);
                    setError(null);
                    if (isOption && optQuote && !userEditedPricesRef.current) {
                      const levels = computeOptionLevelsForOrderType(optQuote, t);
                      setOptEntry(levels.entry);
                      setOptSl(levels.sl);
                      setOptTarget(levels.target);
                    }
                  }}
                  className={`min-h-[40px] text-xs font-medium rounded-lg border transition-colors ${
                    orderType === t
                      ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-600 text-blue-800 dark:text-sky-300'
                      : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t === 'STOP_LIMIT' ? 'SL-Limit' : t === 'MARKET' ? 'Market' : 'Limit + Slip'}
                </button>
              ))}
            </div>
            {isAlertCandle && spotAlreadyCrossed && (
              <p className="text-[11px] text-amber-800 dark:text-amber-300 pt-0.5">
                Spot (₹{currentSpot.toFixed(2)}) already crossed the alert candle level (₹{baseSpot.toFixed(2)}). Use <strong>Limit + Slip</strong> — a BUY SL-Limit at the old alert level sits below live LTP and will be rejected by Fyers.
              </p>
            )}
            {orderType === 'STOP_LIMIT' && isAlertCandle && !spotAlreadyCrossed && (
              <p className="text-[11px] text-indigo-700 dark:text-indigo-300 pt-0.5">
                Prepared for alert candle {alert.time} IST — SL-Limit trigger is projected above live LTP/Ask for the remaining spot move to ₹{baseSpot.toFixed(2)} (Fyers auto-releases if the candle fails or trails when Auto-Trade is playing).
              </p>
            )}
            {orderType === 'LIMIT' && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <div className="flex items-center gap-2">
                  <label htmlFor="tkt-slippage" className="text-[11px] text-slate-500 dark:text-slate-400">
                    Max Slippage
                  </label>
                  <select
                    id="tkt-slippage"
                    value={String(slippagePct)}
                    onChange={(e) => {
                      setSlippagePct(Number(e.target.value));
                      setConfirmLive(false);
                    }}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                  >
                    <option value="0">0% (exact)</option>
                    <option value="0.25">+0.25%</option>
                    <option value="0.5">+0.5%</option>
                    <option value="1">+1.0%</option>
                    <option value="1.5">+1.5%</option>
                    <option value="2">+2.0%</option>
                  </select>
                </div>
                {entryTick > 0 && (
                  <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                    Limit Cap:{' '}
                    <strong>
                      ₹
                      {(slippagePct > 0
                        ? effectiveSide === 'BUY'
                          ? roundTick(Math.max(entryTick + 0.05, entryTick * (1 + slippagePct / 100)))
                          : roundTick(Math.max(0.05, Math.min(entryTick - 0.05, entryTick * (1 - slippagePct / 100))))
                        : entryTick
                      ).toFixed(2)}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Quantity / Lots & Price Inputs */}
          <div className="grid grid-cols-2 gap-3">
            {isOption ? (
              <>
                <div className="space-y-1">
                  <label htmlFor="tkt-lots" className="block text-xs text-slate-500 dark:text-slate-400">
                    Lots (Qty = {effectiveQty})
                  </label>
                  <div className="flex items-stretch">
                    <button
                      type="button"
                      aria-label="Decrease lots"
                      onClick={() => {
                        setLots(String(Math.max(1, safeLots - 1)));
                        setConfirmLive(false);
                      }}
                      className="min-w-[40px] min-h-[44px] inline-flex items-center justify-center rounded-l-lg border border-r-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-mono text-base font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      −
                    </button>
                    <input
                      id="tkt-lots"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={lots}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D+/g, '');
                        setLots(digits);
                        setConfirmLive(false);
                      }}
                      onBlur={() => {
                        if (!lots || Number.parseInt(lots, 10) < 1) setLots('1');
                        else setLots(String(Number.parseInt(lots, 10)));
                      }}
                      className="w-full min-w-0 min-h-[44px] px-2 text-center text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    />
                    <button
                      type="button"
                      aria-label="Increase lots"
                      onClick={() => {
                        setLots(String(safeLots + 1));
                        setConfirmLive(false);
                      }}
                      className="min-w-[40px] min-h-[44px] inline-flex items-center justify-center rounded-r-lg border border-l-0 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-mono text-base font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    Lot Size (Fixed)
                  </span>
                  <div
                    aria-label={`Fixed lot size ${safeLotSize}`}
                    className="w-full min-h-[44px] px-3 flex items-center text-sm font-mono tabular-nums bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300 select-none"
                  >
                    {safeLotSize} qty
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-1">
                <label htmlFor="tkt-qty" className="block text-xs text-slate-500 dark:text-slate-400">
                  Quantity
                </label>
                <input
                  id="tkt-qty"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={eqQty}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D+/g, '');
                    setEqQty(digits);
                    setConfirmLive(false);
                  }}
                  onBlur={() => {
                    if (!eqQty || Number.parseInt(eqQty, 10) < 1) setEqQty('1');
                    else setEqQty(String(Number.parseInt(eqQty, 10)));
                  }}
                  className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                />
              </div>
            )}

            <div className={`space-y-1 ${isOption ? 'col-span-2 sm:col-span-2' : ''}`}>
              <label htmlFor="tkt-entry" className="block text-xs text-slate-500 dark:text-slate-400">
                {isOption ? `Option Premium Entry (₹) · Spot ₹${baseSpot.toFixed(2)}` : 'Entry / Trigger'}
              </label>
              <input
                id="tkt-entry"
                type="number"
                step="0.05"
                value={isOption ? optEntry : eqEntry}
                onChange={(e) => {
                  const val = Number(e.target.value) || 0;
                  if (isOption) {
                    userEditedPricesRef.current = true;
                    setOptEntry(val);
                  } else setEqEntry(val);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="tkt-sl" className="block text-xs text-slate-500 dark:text-slate-400">
                Stop Loss Leg ({slPoints.toFixed(2)} pts)
              </label>
              <input
                id="tkt-sl"
                type="number"
                step="0.05"
                value={isOption ? optSl : eqSl}
                onChange={(e) => {
                  const val = Number(e.target.value) || 0;
                  if (isOption) {
                    userEditedPricesRef.current = true;
                    setOptSl(val);
                  } else setEqSl(val);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-red-700 dark:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="tkt-tgt" className="block text-xs text-slate-500 dark:text-slate-400">
                {exitLegMode === 'sl_only'
                  ? '1:2 Target (Reference)'
                  : `Target Leg (${tpPoints.toFixed(2)} pts)`}
              </label>
              <input
                id="tkt-tgt"
                type="number"
                step="0.05"
                value={isOption ? optTarget : eqTarget}
                disabled={exitLegMode === 'sl_only'}
                onChange={(e) => {
                  const val = Number(e.target.value) || 0;
                  if (isOption) {
                    userEditedPricesRef.current = true;
                    setOptTarget(val);
                  } else setEqTarget(val);
                  setConfirmLive(false);
                }}
                className="w-full min-h-[44px] px-3 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-emerald-700 dark:text-emerald-400 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
          </div>

          {/* Capital Required & % Risk/Reward Summary */}
          <div className="grid grid-cols-3 gap-2 px-3.5 py-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                {isOption ? 'Capital (Premium)' : 'Capital (5x MIS)'}
              </div>
              <div className="font-bold text-slate-900 dark:text-white">
                {formatInr(isOption ? optCapital : eqMetrics.marginCapital)}
              </div>
              <div className="text-[10px] text-slate-400">
                {isOption ? `${safeLots}L × ${safeLotSize}` : `Full ${formatInr(eqMetrics.fullCapital)}`}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Max Loss (SL)</div>
              <div className="font-bold text-red-700 dark:text-red-400">
                -{formatInr(isOption ? optMaxLoss : eqMetrics.lossAmt)}
              </div>
              <div className="text-[10px] text-red-700/80 dark:text-red-400/90">
                -{formatPct(isOption ? optLossPct : eqMetrics.lossPctOnMargin)} cap
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Profit (Target)</div>
              <div className="font-bold text-emerald-700 dark:text-emerald-400">
                +{formatInr(isOption ? optProfit : eqMetrics.profitAmt)}
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/90">
                +{formatPct(isOption ? optProfitPct : eqMetrics.profitPctOnMargin)} cap
              </div>
            </div>
          </div>

          {mode === 'live' && liveBlockedReason && (
            <div className="px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg space-y-2">
              <div>{liveBlockedReason}</div>
              {slLimitBelowLtp && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleBumpTriggerAboveLtp}
                    className="min-h-[32px] px-2.5 text-[11px] font-semibold rounded-md bg-amber-600 hover:bg-amber-500 text-white"
                  >
                    Bump Above LTP (₹{safeBumpTrigger.toFixed(2)})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOrderType('LIMIT');
                      setConfirmLive(false);
                      setError(null);
                      if (optQuote && !userEditedPricesRef.current) {
                        const levels = computeOptionLevelsForOrderType(optQuote, 'LIMIT');
                        setOptEntry(levels.entry);
                        setOptSl(levels.sl);
                        setOptTarget(levels.target);
                      }
                    }}
                    className="min-h-[32px] px-2.5 text-[11px] font-semibold rounded-md border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
                  >
                    Switch to Limit + Slip
                  </button>
                </div>
              )}
            </div>
          )}

          {mode === 'live' && !liveBlockedReason && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/70 cursor-pointer text-xs text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={confirmLive}
                onChange={(e) => setConfirmLive(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-amber-600 shrink-0"
              />
              <span>
                {exitLegMode === 'split_50_50' && canSplitHalf ? (
                  <>
                    I confirm placing <strong>2 real-money {effectiveSide} orders</strong> on Fyers: <strong className="font-mono">{bookQty} {displayFyersSymbol}</strong> (SL ₹{slTick.toFixed(2)} + Target ₹{tgtTick.toFixed(2)}) and <strong className="font-mono">{runnerQty} {displayFyersSymbol}</strong> (SL ₹{slTick.toFixed(2)} only, runner held).
                  </>
                ) : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf) ? (
                  <>
                    I confirm placing a real-money <strong>{effectiveSide}</strong> order for <strong className="font-mono">{effectiveQty} × {displayFyersSymbol}</strong> with SL ₹{slTick.toFixed(2)} only (no Target leg attached).
                  </>
                ) : (
                  <>
                    I confirm placing a real-money <strong>{effectiveSide}</strong> order for <strong className="font-mono">{effectiveQty} × {displayFyersSymbol}</strong> with SL ₹{slTick.toFixed(2)} and Target ₹{tgtTick.toFixed(2)} (exits 100%).
                  </>
                )}
              </span>
            </label>
          )}

          {error && (
            <div className="px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg">
              {error}
            </div>
          )}

          {successMsg && (
            <div className="px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-lg">
              {successMsg}
            </div>
          )}

          <button
            type="button"
            disabled={submitting || (mode === 'live' && (Boolean(liveBlockedReason) || !confirmLive))}
            onClick={handleSubmit}
            className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition-colors ${
              mode === 'live'
                ? 'bg-amber-600 hover:bg-amber-500'
                : effectiveSide === 'BUY'
                ? 'bg-emerald-700 hover:bg-emerald-600'
                : 'bg-red-700 hover:bg-red-600'
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {mode === 'live' ? (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Send className="w-4 h-4" aria-hidden="true" />
            )}
            {submitting
              ? mode === 'live'
                ? 'Sending to Fyers…'
                : 'Logging…'
              : mode === 'live'
              ? exitLegMode === 'split_50_50' && canSplitHalf
                ? `Place Split 50/50 Live ${isOption ? `BUY ${optionType}` : alert.side}`
                : exitLegMode === 'sl_only' || (exitLegMode === 'split_50_50' && !canSplitHalf)
                ? `Place SL-Only Live ${isOption ? `BUY ${optionType}` : alert.side}`
                : `Place Live ${isOption ? `BUY ${optionType}` : alert.side} (Full 1:2)`
              : `Log Paper ${isOption ? `BUY ${optionType}` : alert.side} Trade`}
          </button>
        </div>
      </div>
    </div>
  );
}
