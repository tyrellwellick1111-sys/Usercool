import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import React, { memo, useState } from 'react';
import { parseFencedCodeBlockMeta } from '../shared/jarvisLogic';

interface MessageContentProps {
  content: string;
  isUser?: boolean;
}

function CodeBlockCard({
  headerLine,
  rawCode,
}: {
  headerLine: string;
  rawCode: string;
}) {
  const [copied, setCopied] = useState(false);
  const codeText = rawCode.trim();
  const { language, filename } = parseFencedCodeBlockMeta(headerLine, codeText);

  const handleCopyCode = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(codeText);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      try {
        const helper = document.createElement('textarea');
        helper.value = codeText;
        helper.setAttribute('readonly', 'true');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(helper);
        if (ok) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }
      } catch {
        // Ignore clipboard failures in restricted contexts
      }
    }
  };

  const handleDownloadCode = () => {
    try {
      const blob = new Blob([codeText + '\n'], {
        type: 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // Ignore download failures
    }
  };

  return (
    <div
      data-testid="code-block"
      className="w-full max-w-full rounded-xl border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-900 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
          <span className="font-mono text-slate-200 truncate">{filename}</span>
          {language && language !== 'text' && (
            <span className="font-mono text-[11px] text-slate-400 shrink-0">
              {language}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            aria-label={`Copy ${filename}`}
            className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1.5 font-medium transition-colors"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadCode}
            aria-label={`Download ${filename}`}
            title={`Download as ${filename}`}
            className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1.5 font-medium transition-colors"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Download</span>
          </button>
        </div>
      </div>

      <pre className="p-3.5 text-xs font-mono overflow-x-auto leading-relaxed text-slate-100 select-text">
        <code>{codeText}</code>
      </pre>
    </div>
  );
}

function renderInlineFormatting(text: string, isUser: boolean): React.ReactNode[] {
  // Tokenize **bold** and `code` safely into React elements
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong
          key={idx}
          className={
            isUser
              ? 'font-semibold text-white'
              : 'font-semibold text-slate-900 dark:text-white'
          }
        >
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className={`px-1.5 py-0.5 rounded text-[13px] font-mono ${
            isUser
              ? 'bg-blue-700/60 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
          }`}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const MessageContent = memo(function MessageContent({
  content,
  isUser = false,
}: MessageContentProps) {
  // Split fenced code blocks first
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2.5 break-words min-w-0">
      {segments.map((segment, segIdx) => {
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const headerLine = firstNewline >= 0 ? inner.slice(0, firstNewline) : '';
          const codeBody =
            firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;

          return (
            <CodeBlockCard
              key={segIdx}
              headerLine={headerLine}
              rawCode={codeBody}
            />
          );
        }

        const lines = segment.split('\n');
        const blocks: React.ReactNode[] = [];
        let listBuffer: Array<{ ordered: boolean; text: string }> = [];

        const flushList = (keyPrefix: string) => {
          if (listBuffer.length === 0) return;
          const isOrdered = listBuffer[0].ordered;
          const ListTag = isOrdered ? 'ol' : 'ul';
          blocks.push(
            <ListTag
              key={`${keyPrefix}-list`}
              className={`space-y-1 pl-5 ${
                isOrdered ? 'list-decimal' : 'list-disc'
              }`}
            >
              {listBuffer.map((item, idx) => (
                <li key={idx} className="leading-relaxed">
                  {renderInlineFormatting(item.text, isUser)}
                </li>
              ))}
            </ListTag>
          );
          listBuffer = [];
        };

        lines.forEach((line, lineIdx) => {
          const trimmed = line.trim();
          const bulletMatch = /^[-*]\s+(.+)$/.exec(trimmed);
          const orderedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
          const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);

          if (bulletMatch) {
            if (listBuffer.length > 0 && listBuffer[0].ordered) {
              flushList(`${segIdx}-${lineIdx}`);
            }
            listBuffer.push({ ordered: false, text: bulletMatch[1] });
          } else if (orderedMatch) {
            if (listBuffer.length > 0 && !listBuffer[0].ordered) {
              flushList(`${segIdx}-${lineIdx}`);
            }
            listBuffer.push({ ordered: true, text: orderedMatch[1] });
          } else {
            flushList(`${segIdx}-${lineIdx}`);
            if (!trimmed) {
              return;
            }
            if (/^([-*_])\1{2,}$/.test(trimmed)) {
              blocks.push(
                <hr
                  key={`${segIdx}-${lineIdx}`}
                  className="border-slate-200 dark:border-slate-800 my-2"
                />
              );
            } else if (headingMatch) {
              blocks.push(
                <h4
                  key={`${segIdx}-${lineIdx}`}
                  className="font-display font-semibold text-base text-slate-900 dark:text-white pt-1"
                >
                  {renderInlineFormatting(headingMatch[1], isUser)}
                </h4>
              );
            } else {
              blocks.push(
                <p key={`${segIdx}-${lineIdx}`} className="leading-relaxed">
                  {renderInlineFormatting(trimmed, isUser)}
                </p>
              );
            }
          }
        });

        flushList(`${segIdx}-end`);
        return <React.Fragment key={segIdx}>{blocks}</React.Fragment>;
      })}
    </div>
  );
});
