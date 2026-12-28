import { useEffect, useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  cleanTickerName,
  copyToClipboard,
  formatOptionCopyText,
  formatStrikeLabel,
  getStrikeChoices,
} from '../lib/atmStrike';
import { MarketBias } from '../types/strategy';

interface CopyAtmBarProps {
  ticker: string;
  price: number;
  bias: MarketBias;
  compact?: boolean;
}

export function CopyAtmBar({ ticker, price, bias, compact = false }: CopyAtmBarProps) {
  const cleanName = cleanTickerName(ticker);
  const choices = useMemo(
    () => getStrikeChoices(ticker, price, bias),
    [ticker, price, bias]
  );

  const [selectedStrike, setSelectedStrike] = useState<number>(choices.atm);
  const [optionType, setOptionType] = useState<'CE' | 'PE'>(choices.defaultOptionType);
  const [copiedName, setCopiedName] = useState(false);
  const [copiedOption, setCopiedOption] = useState(false);

  useEffect(() => {
    setSelectedStrike(choices.atm);
    setOptionType(choices.defaultOptionType);
  }, [choices.atm, choices.defaultOptionType]);

  const optionLabel = formatOptionCopyText(ticker, selectedStrike, optionType);

  const handleCopyName = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await copyToClipboard(cleanName);
    setCopiedName(true);
    window.setTimeout(() => setCopiedName(false), 1400);
  };

  const handleCopyOption = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await copyToClipboard(optionLabel);
    setCopiedOption(true);
    window.setTimeout(() => setCopiedOption(false), 1400);
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`flex flex-wrap items-center gap-1.5 ${compact ? 'text-[11px]' : 'text-xs'}`}
    >
      {/* One-click Copy Stock Name */}
      <button
        type="button"
        onClick={handleCopyName}
        title={`Copy ${cleanName} to clipboard`}
        className={`inline-flex items-center gap-1 px-2.5 ${
          compact ? 'min-h-[30px]' : 'min-h-[34px]'
        } font-mono font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap`}
      >
        {copiedName ? (
          <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        ) : (
          <Copy className="w-3 h-3 text-slate-400" aria-hidden="true" />
        )}
        <span>{copiedName ? 'Copied' : cleanName}</span>
      </button>

      {/* ATM Strike Selector */}
      <select
        aria-label={`Select strike price for ${cleanName}`}
        value={selectedStrike}
        disabled={choices.strikes.length === 0}
        onChange={(e) => setSelectedStrike(Number(e.target.value))}
        className={`px-2 ${
          compact ? 'min-h-[30px]' : 'min-h-[34px]'
        } font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50`}
      >
        {choices.strikes.length === 0 ? (
          <option value={0}>—</option>
        ) : (
          choices.strikes.map((st) => (
            <option key={st} value={st}>
              {formatStrikeLabel(st)}
              {st === choices.atm ? ' ATM' : ''}
            </option>
          ))
        )}
      </select>

      {/* CE / PE Selector */}
      <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-700">
        {(['CE', 'PE'] as const).map((side) => (
          <button
            key={side}
            type="button"
            onClick={() => setOptionType(side)}
            className={`px-2 ${
              compact ? 'min-h-[26px]' : 'min-h-[28px]'
            } font-mono font-semibold rounded-md transition-colors ${
              optionType === side
                ? side === 'CE'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-red-700 text-white'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {side}
          </button>
        ))}
      </div>

      {/* One-click Copy Option Contract */}
      <button
        type="button"
        disabled={selectedStrike <= 0}
        onClick={handleCopyOption}
        title={`Copy ${optionLabel} to paste into broker`}
        className={`inline-flex items-center gap-1 px-2.5 ${
          compact ? 'min-h-[30px]' : 'min-h-[34px]'
        } font-mono font-semibold rounded-lg border transition-colors whitespace-nowrap disabled:opacity-50 ${
          copiedOption
            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
            : 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 text-blue-800 dark:text-sky-300 hover:bg-blue-100 dark:hover:bg-blue-900/50'
        }`}
      >
        {copiedOption ? (
          <Check className="w-3 h-3" aria-hidden="true" />
        ) : (
          <Copy className="w-3 h-3" aria-hidden="true" />
        )}
        <span>
          {copiedOption
            ? 'Copied!'
            : selectedStrike > 0
            ? `Copy ${formatStrikeLabel(selectedStrike)} ${optionType}`
            : 'No Strike'}
        </span>
      </button>
    </div>
  );
}
