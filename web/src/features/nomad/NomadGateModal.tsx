import { Badge, Button, Modal } from '../../components/UI';
import type { NomadPageState } from './useNomadPage';

/** Quorum safety gate preview of a member. */
export function NomadGateModal({ v }: { v: NomadPageState }) {
  const { gateView, setGateView, tr } = v;
  return (
    <Modal open={Boolean(gateView)} title={tr('仲裁门禁预览', 'Quorum Safety Gate Preview')} onClose={() => setGateView(null)}>
      {gateView && (
        <div className="space-y-4 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-500">{tr('结果：', 'Result: ')}</span>
            <Badge tone={gateView.allowed ? 'green' : 'red'}>{gateView.allowed ? tr('允许', 'Allowed') : tr('拦截', 'Blocked')}</Badge>
          </div>
          <p className="leading-5 text-slate-700 dark:text-slate-200">{gateView.reason}</p>
          <div className="flex justify-end">
            <Button size="sm" variant="primary" onClick={() => setGateView(null)}>{tr('关闭', 'Close')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
