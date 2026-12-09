import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export function InfoTip({ text, multiline = false }: { text: string; multiline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean }>({ top: 0, left: 0, below: false });
  const ref = useRef<HTMLSpanElement>(null);

  const show = () => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const below = rect.top < 110;
    const left = Math.min(Math.max(rect.left + rect.width / 2, 136), window.innerWidth - 136);
    setPos({
      top: below ? rect.bottom + 6 : rect.top - 6,
      left,
      below,
    });
    setOpen(true);
  };

  return (
    <>
      <span
        ref={ref}
        tabIndex={0}
        role="note"
        aria-label={text}
        onMouseEnter={show}
        onMouseLeave={() => setOpen(false)}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onClick={(e) => e.stopPropagation()}
        className="ml-1 inline-flex cursor-help items-center align-middle text-slate-400 transition hover:text-indigo-600 focus:outline-none dark:text-slate-500 dark:hover:text-indigo-400"
      >
        <Info className="h-3.5 w-3.5" />
      </span>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              transform: pos.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            }}
            className={`pointer-events-none z-[100] w-64 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] font-normal leading-relaxed text-slate-100 shadow-lg dark:border-slate-600 dark:bg-slate-800${multiline ? ' whitespace-pre-line break-words' : ''}`}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}

export function TermLabel({ term, tip }: { term: React.ReactNode; tip: string }) {
  return (
    <span className="inline-flex items-center">
      <span>{term}</span>
      <InfoTip text={tip} />
    </span>
  );
}
