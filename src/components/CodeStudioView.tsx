import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, FileText, Moon, Sun } from 'lucide-react';
import {
  buildCliCommand,
  downloadTextFile,
  getGeneratedFiles,
} from '../lib/pythonTemplates';
import { PythonFileKey, StrategyConfig } from '../types/strategy';
import { ConfigPanel } from './ConfigPanel';
import { PythonSyntaxView } from './PythonSyntaxView';

interface CodeStudioViewProps {
  config: StrategyConfig;
  onConfigChange: (next: StrategyConfig) => void;
  isDark: boolean;
  onToggleTheme: () => void;
}

const FILE_META: { key: PythonFileKey; subtitle: string; lang: 'python' | 'markdown' | 'text' }[] = [
  { key: 'nse_screener.py', subtitle: '3-step engine & Rich CLI', lang: 'python' },
  { key: 'data_providers.py', subtitle: 'yfinance + Fyers adapter', lang: 'python' },
  { key: 'requirements.txt', subtitle: 'pip dependencies', lang: 'text' },
  { key: 'README.md', subtitle: 'Setup & run guide', lang: 'markdown' },
];

export function CodeStudioView({
  config,
  onConfigChange,
  isDark,
  onToggleTheme,
}: CodeStudioViewProps) {
  const [selectedFile, setSelectedFile] = useState<PythonFileKey>('nse_screener.py');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);

  const files = useMemo(() => getGeneratedFiles(config), [config]);
  const currentCode = files[selectedFile];
  const currentMeta = FILE_META.find((f) => f.key === selectedFile) ?? FILE_META[0];
  const cliCommand = useMemo(() => buildCliCommand(config), [config]);

  const sectionAnchors = useMemo(() => {
    const lines = currentCode.split('\n');
    const anchors: { label: string; line: number }[] = [];
    lines.forEach((line, idx) => {
      if (selectedFile === 'nse_screener.py') {
        if (line.match(/^# [1-6]\.\s+/)) {
          anchors.push({ label: line.replace(/^#\s*/, '').trim(), line: idx + 1 });
        }
      } else if (selectedFile === 'data_providers.py') {
        if (line.startsWith('class ')) {
          anchors.push({ label: line.split('(')[0].replace('class ', '').trim(), line: idx + 1 });
        }
      }
    });
    return anchors;
  }, [currentCode, selectedFile]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(id);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard fallback for restricted iframes
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedKey(id);
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const handleJump = (line: number) => {
    setHighlightLine(line);
    const el = document.getElementById(`code-line-${line}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleDownloadAll = () => {
    (Object.keys(files) as PythonFileKey[]).forEach((name, idx) => {
      window.setTimeout(() => downloadTextFile(name, files[name]), idx * 180);
    });
  };

  const lineCount = currentCode.split('\n').length;

  return (
    <div className="space-y-8">
      {/* Intro & Live CLI Quick-Start Strip */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="max-w-2xl space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
            Production Python Screener for NSE F&amp;O Intraday Setups
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Adjust risk, trigger buffer, exhaustion cap, exit rules, or broker adapter on the left—every Python file and command updates immediately. Uses yfinance with <span className="font-mono text-slate-800 dark:text-slate-200">.NS</span> suffixes out of the box and includes a drop-in Fyers API v3 adapter.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {isDark ? <Sun className="w-3.5 h-3.5" aria-hidden="true" /> : <Moon className="w-3.5 h-3.5" aria-hidden="true" />}
            {isDark ? 'Light' : 'Dark'}
          </button>
          <button
            type="button"
            onClick={handleDownloadAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download All 4 Files
          </button>
        </div>
      </div>

      {/* Generated Run Command */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-slate-900 dark:bg-slate-900 border border-slate-800 rounded-md">
        <div className="overflow-x-auto">
          <code className="text-xs font-mono text-sky-300 whitespace-nowrap">
            {cliCommand}
          </code>
        </div>
        <button
          type="button"
          onClick={() => handleCopy('cli-cmd', cliCommand)}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded transition-colors whitespace-nowrap shrink-0"
        >
          {copiedKey === 'cli-cmd' ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              Copy Command
            </>
          )}
        </button>
      </div>

      {/* Main Split Workspace: Parameter & File Sidebar + Code Viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)] gap-8 items-start">
        <aside className="space-y-8">
          {/* File Explorer */}
          <div className="space-y-2.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Project Files
            </h2>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md bg-white dark:bg-slate-900">
              {FILE_META.map((file) => {
                const active = selectedFile === file.key;
                const Icon = file.lang === 'python' ? FileCode2 : FileText;
                return (
                  <button
                    key={file.key}
                    type="button"
                    onClick={() => {
                      setSelectedFile(file.key);
                      setHighlightLine(null);
                    }}
                    className={`w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 transition-colors ${
                      active
                        ? 'bg-blue-50/80 dark:bg-blue-950/40 text-blue-900 dark:text-sky-200'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 mt-0.5 shrink-0 ${
                        active ? 'text-blue-700 dark:text-sky-400' : 'text-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block font-mono text-xs font-medium truncate">
                        {file.key}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {file.subtitle}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Strategy Parameters */}
          <div className="pt-6 border-t border-slate-200 dark:border-slate-800">
            <ConfigPanel config={config} onChange={onConfigChange} />
          </div>
        </aside>

        {/* Code Viewer Pane */}
        <section className="min-w-0 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-white dark:bg-[#0B1120]">
          {/* Viewer Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs min-w-0">
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                {selectedFile}
              </span>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
                {lineCount} lines
              </span>
              <span aria-hidden="true" className="text-slate-400 hidden sm:inline">·</span>
              <span className="text-slate-500 dark:text-slate-400 hidden sm:inline truncate">
                {currentMeta.subtitle}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleCopy(selectedFile, currentCode)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedKey === selectedFile ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy Code
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile(selectedFile, currentCode)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download
              </button>
            </div>
          </div>

          {/* Section Quick-Jump Bar */}
          {sectionAnchors.length > 0 && (
            <div className="flex items-center gap-2 px-4 py-2 overflow-x-auto bg-white dark:bg-slate-950/60 border-b border-slate-100 dark:border-slate-800/80 text-xs">
              <span className="text-slate-400 shrink-0">Jump to:</span>
              {sectionAnchors.map((anchor) => (
                <button
                  key={anchor.line}
                  type="button"
                  onClick={() => handleJump(anchor.line)}
                  className="text-slate-600 dark:text-slate-400 hover:text-blue-700 dark:hover:text-sky-300 font-medium whitespace-nowrap shrink-0 transition-colors"
                >
                  {anchor.label}
                </button>
              ))}
            </div>
          )}

          <PythonSyntaxView
            code={currentCode}
            language={currentMeta.lang}
            highlightLine={highlightLine}
          />
        </section>
      </div>
    </div>
  );
}
