import React, { useMemo } from 'react';

const PYTHON_KEYWORDS = new Set([
  'from',
  'import',
  'class',
  'def',
  'return',
  'if',
  'elif',
  'else',
  'for',
  'while',
  'in',
  'not',
  'and',
  'or',
  'is',
  'try',
  'except',
  'finally',
  'raise',
  'as',
  'with',
  'pass',
  'continue',
  'break',
  'lambda',
  'yield',
  'assert',
  'True',
  'False',
  'None',
]);

const PYTHON_BUILTINS = new Set([
  'float',
  'int',
  'str',
  'bool',
  'dict',
  'list',
  'set',
  'tuple',
  'len',
  'min',
  'max',
  'abs',
  'round',
  'range',
  'enumerate',
  'isinstance',
  'print',
  'sorted',
  'sum',
  'all',
  'any',
  'Dict',
  'List',
  'Optional',
  'Tuple',
  'ABC',
  'abstractmethod',
  'dataclass',
  'field',
]);

const TOKEN_REGEX =
  /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[A-Za-z_][A-Za-z0-9_.]*)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

function highlightPythonLine(line: string, lineIdx: number, inDocstring: boolean): React.ReactNode {
  if (inDocstring) {
    return <span className="text-emerald-700 dark:text-emerald-400">{line || ' '}</span>;
  }

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const [full, comment, str, decorator, num, word] = match;
    if (comment) {
      parts.push(
        <span key={`${lineIdx}-${match.index}`} className="text-slate-500 dark:text-slate-500 italic">
          {full}
        </span>
      );
    } else if (str) {
      parts.push(
        <span key={`${lineIdx}-${match.index}`} className="text-emerald-700 dark:text-emerald-400">
          {full}
        </span>
      );
    } else if (decorator) {
      parts.push(
        <span key={`${lineIdx}-${match.index}`} className="text-amber-700 dark:text-amber-300">
          {full}
        </span>
      );
    } else if (num) {
      parts.push(
        <span key={`${lineIdx}-${match.index}`} className="text-amber-700 dark:text-orange-300">
          {full}
        </span>
      );
    } else if (word && PYTHON_KEYWORDS.has(word)) {
      parts.push(
        <span
          key={`${lineIdx}-${match.index}`}
          className="text-blue-700 dark:text-sky-300 font-medium"
        >
          {full}
        </span>
      );
    } else if (word && PYTHON_BUILTINS.has(word)) {
      parts.push(
        <span key={`${lineIdx}-${match.index}`} className="text-teal-700 dark:text-teal-300">
          {full}
        </span>
      );
    } else {
      parts.push(full);
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }

  return parts.length > 0 ? parts : ' ';
}

interface PythonSyntaxViewProps {
  code: string;
  language: 'python' | 'markdown' | 'text';
  highlightLine?: number | null;
}

export function PythonSyntaxView({ code, language, highlightLine }: PythonSyntaxViewProps) {
  const renderedLines = useMemo(() => {
    const rawLines = code.split('\n');
    let inTripleQuote = false;

    return rawLines.map((line, idx) => {
      let node: React.ReactNode;
      if (language === 'python') {
        const tripleCount = (line.match(/"""/g) || []).length;
        const treatAsDoc = inTripleQuote || (line.trim().startsWith('"""') && tripleCount === 1);
        node = highlightPythonLine(line, idx, treatAsDoc);
        if (tripleCount % 2 === 1) {
          inTripleQuote = !inTripleQuote;
        }
      } else if (language === 'markdown') {
        if (line.startsWith('#')) {
          node = (
            <span className="text-blue-700 dark:text-sky-300 font-semibold">{line}</span>
          );
        } else if (line.startsWith('```')) {
          node = <span className="text-amber-700 dark:text-amber-300">{line}</span>;
        } else {
          node = line || ' ';
        }
      } else {
        if (line.trim().startsWith('#')) {
          node = (
            <span className="text-slate-500 dark:text-slate-500 italic">{line}</span>
          );
        } else {
          node = line || ' ';
        }
      }

      return { lineNumber: idx + 1, node };
    });
  }, [code, language]);

  return (
    <div className="overflow-auto font-mono text-[12.5px] leading-[1.6] bg-white dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 max-h-[680px]">
      <table className="w-full border-collapse">
        <tbody>
          {renderedLines.map(({ lineNumber, node }) => {
            const isHighlighted = highlightLine === lineNumber;
            return (
              <tr
                key={lineNumber}
                id={`code-line-${lineNumber}`}
                className={
                  isHighlighted
                    ? 'bg-blue-50 dark:bg-blue-950/50'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                }
              >
                <td className="select-none text-right pr-4 pl-4 py-0 text-slate-400 dark:text-slate-600 tabular-nums align-top w-14 border-r border-slate-100 dark:border-slate-800/70">
                  {lineNumber}
                </td>
                <td className="pl-4 pr-6 py-0 whitespace-pre">{node}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
