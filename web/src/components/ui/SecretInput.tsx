import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  Copy,
  Check,
  Loader2,
} from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../Toast';
import { Button } from './Button';

const STORED_MASK = '********';

export function SecretInput({
  label,
  hint,
  value,
  onChangeValue,
  hasStoredValue = false,
  onRevealStored,
  resetKey,
  className = '',
  disabled,
  required,
  ...rest
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  label?: React.ReactNode;
  hint?: string;
  value: string;
  onChangeValue: (val: string) => void;
  hasStoredValue?: boolean;
  onRevealStored?: () => Promise<string>;
  resetKey?: string | number | boolean;
}) {
  const { tr } = useI18n();
  const [showPlain, setShowPlain] = useState(false);
  const [touched, setTouched] = useState(false);
  const [revealedText, setRevealedText] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  useEffect(() => {
    setTouched(false);
    setRevealedText(null);
    setShowPlain(false);
  }, [hasStoredValue, resetKey]);

  const showingStoredMask = hasStoredValue && !touched && value === '' && revealedText === null;
  const showingRevealed = hasStoredValue && !touched && value === '' && revealedText !== null;
  const displayValue = showingStoredMask ? STORED_MASK : showingRevealed ? revealedText : value;

  const toggleShow = async () => {
    if (showPlain) {
      setShowPlain(false);
      return;
    }
    if (showingStoredMask && onRevealStored) {
      setRevealing(true);
      try {
        const pt = await onRevealStored();
        setRevealedText(pt);
        setShowPlain(true);
      } finally {
        setRevealing(false);
      }
      return;
    }
    setShowPlain(true);
  };

  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">{label}</span>}
      <div className="relative">
        <input
          {...rest}
          disabled={disabled}
          required={required && !hasStoredValue}
          type={showPlain ? 'text' : 'password'}
          value={displayValue}
          onFocus={(e) => {
            if (showingStoredMask) {
              e.currentTarget.select();
            }
            rest.onFocus?.(e);
          }}
          onChange={(e) => {
            let next = e.target.value;
            if (showingStoredMask && next.startsWith(STORED_MASK) && next.length > STORED_MASK.length) {
              next = next.slice(STORED_MASK.length);
            }
            setTouched(true);
            setRevealedText(null);
            onChangeValue(next);
          }}
          className={`w-full rounded-lg border border-[#dce3ee] bg-white py-2 pl-3 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 ${className}`}
        />
        <button
          type="button"
          disabled={revealing}
          onClick={() => void toggleShow()}
          title={showPlain ? tr('隐藏明文', 'Hide plaintext') : tr('显示明文', 'Show plaintext')}
          aria-label={showPlain ? tr('隐藏明文', 'Hide plaintext') : tr('显示明文', 'Show plaintext')}
          className="absolute inset-y-0 right-0 flex items-center px-2.5 text-slate-400 hover:text-indigo-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-indigo-400"
        >
          {revealing ? <Loader2 className="h-4 w-4 animate-spin" /> : showPlain ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function MaskedSecret({ value, label }: { value: string; label?: React.ReactNode }) {
  const { tr } = useI18n();
  const toast = useToast();
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await copyText(value);
      setCopied(true);
      toast.success(tr('已复制到剪贴板', 'Copied to clipboard'), { recordHistory: false });
      window.setTimeout(() => setCopied(false), 1500);
    } catch (ex: any) {
      toast.error(ex?.message || tr('复制失败，请手动复制', 'Copy failed, please copy manually'));
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-indigo-200/70 bg-indigo-50/50 px-3.5 py-2.5 dark:border-indigo-500/30 dark:bg-indigo-950/30">
      <div className="flex items-center justify-between gap-2">
        {label ? (
          <span className="min-w-0 text-xs font-medium text-slate-700 dark:text-slate-200">{label}</span>
        ) : (
          <span />
        )}
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" size="sm" onClick={() => setShow((v) => !v)}>
            {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{show ? tr('隐藏明文', 'Hide') : tr('显示明文', 'Reveal')}</span>
          </Button>
          <Button type="button" size="sm" onClick={() => void copy()}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
          </Button>
        </div>
      </div>
      <code className="block w-full rounded-lg bg-slate-900 px-3 py-2 font-mono text-xs text-indigo-300 dark:bg-slate-950 break-all">
        {show ? value : '****************'}
      </code>
    </div>
  );
}
