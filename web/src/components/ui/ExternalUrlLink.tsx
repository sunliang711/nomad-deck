import { ExternalLink } from 'lucide-react';

export function ExternalUrlLink({ url, empty = '-' }: { url?: string; empty?: string }) {
  const val = (url || '').trim();
  if (!val) return <span className="font-mono text-slate-500">{empty}</span>;
  if (/^https?:\/\//i.test(val)) {
    return (
      <a
        href={val}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-mono text-indigo-600 hover:underline dark:text-indigo-400"
      >
        <span>{val}</span>
        <ExternalLink className="h-3 w-3 shrink-0" />
      </a>
    );
  }
  return <span className="font-mono text-slate-500">{val}</span>;
}
