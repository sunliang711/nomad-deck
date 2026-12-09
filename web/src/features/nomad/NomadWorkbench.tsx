import { ErrorAlert } from '../../components/UI';
import { NomadClientDetailDrawer } from './NomadClientDetailDrawer';
import { useNomadWorkbench, type NomadWorkbenchProps } from './useNomadWorkbench';
import { WorkbenchClients } from './WorkbenchClients';
import { WorkbenchEvaluations } from './WorkbenchEvaluations';
import { WorkbenchSearchModal } from './WorkbenchSearchModal';
import { WorkbenchServers } from './WorkbenchServers';
import { WorkbenchStorage } from './WorkbenchStorage';
import { WorkbenchToolbar } from './WorkbenchToolbar';
import { WorkbenchTopology } from './WorkbenchTopology';
import { WorkbenchVariableModal } from './WorkbenchVariableModal';
import { WorkbenchVariables } from './WorkbenchVariables';

/** Live workbench of a Nomad cluster: clients, servers, topology, storage, variables and evaluations. */
export function NomadWorkbench(props: NomadWorkbenchProps) {
  const w = useNomadWorkbench(props);
  const { clientDetailId, setClientDetailId, err, setErr, clusterId } = w;

  return (
    <div className="space-y-4">
      <WorkbenchToolbar w={w} />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      <WorkbenchClients w={w} />

      {clientDetailId && (
        <NomadClientDetailDrawer clusterId={clusterId} nodeId={clientDetailId} onClose={() => setClientDetailId('')} />
      )}

      <WorkbenchServers w={w} />

      <WorkbenchTopology w={w} />

      <WorkbenchStorage w={w} />

      <WorkbenchVariables w={w} />

      <WorkbenchEvaluations w={w} />

      <WorkbenchSearchModal w={w} />

      <WorkbenchVariableModal w={w} />
    </div>
  );
}
