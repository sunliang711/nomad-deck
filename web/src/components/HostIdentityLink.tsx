import { Link } from 'react-router-dom';
import { Server as ServerIcon } from 'lucide-react';
import { Badge, InfoTip } from './UI';

export interface HostIdentityLinkProps {
  to: string;
  name: string;
  address: string;
  controlPlaneBadge?: {
    label: string;
    tone: 'amber' | 'neutral';
    tip: string;
  } | null;
}

/**
 * Renders a host identity block (icon, name, optional control-plane badge, and SSH address)
 * where the entire block navigates to the target host detail route, while keeping the
 * InfoTip interactive above the stretched link overlay.
 */
export function HostIdentityLink({ to, name, address, controlPlaneBadge }: HostIdentityLinkProps) {
  return (
    <div className="group relative rounded-lg px-2 py-1.5 transition-colors hover:bg-indigo-50/70 dark:hover:bg-indigo-950/30 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-400">
      <div className="flex flex-wrap items-center gap-1.5 font-medium">
        <Link
          to={to}
          className="inline-flex items-center gap-1.5 text-left text-[13px] font-semibold text-indigo-600 underline-offset-2 group-hover:underline focus-visible:outline-none dark:text-indigo-400 after:absolute after:inset-0 after:content-['']"
        >
          <ServerIcon
            className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-colors group-hover:text-indigo-500 dark:group-hover:text-indigo-400"
            aria-hidden="true"
          />
          <span>{name}</span>
        </Link>
        {controlPlaneBadge && (
          <span className="inline-flex items-center gap-0.5">
            <Badge tone={controlPlaneBadge.tone}>{controlPlaneBadge.label}</Badge>
            <span className="relative z-10 inline-flex items-center">
              <InfoTip text={controlPlaneBadge.tip} />
            </span>
          </span>
        )}
      </div>
      <div className="mt-0.5 whitespace-nowrap font-mono text-[11px] text-slate-500 transition-colors group-hover:text-slate-700 dark:text-slate-400 dark:group-hover:text-slate-300">
        {address}
      </div>
    </div>
  );
}
