import { useI18n } from '../../lib/i18n';
import { hasCustomHCLClientNetworkOverride, preferredAddressFamilyLabel, type ClusterPreferredAddressFamily } from '../../lib/nomadClientNetwork';
import { Input, Select, TermLabel } from '../../components/ui';

export function ClientNetworkFields({
  scope,
  networkInterface,
  onChangeNetworkInterface,
  preferredAddressFamily,
  onChangePreferredAddressFamily,
  clusterNetworkInterface,
  clusterPreferredAddressFamily = 'ipv4',
  customHCL,
}: {
  scope: 'cluster' | 'node';
  networkInterface: string;
  onChangeNetworkInterface: (v: string) => void;
  preferredAddressFamily: string;
  onChangePreferredAddressFamily: (v: string) => void;
  clusterNetworkInterface?: string;
  clusterPreferredAddressFamily?: ClusterPreferredAddressFamily;
  customHCL?: string;
}) {
  const { tr } = useI18n();
  const hasHCLConflict = hasCustomHCLClientNetworkOverride(customHCL);
  const clusterFamilyText = preferredAddressFamilyLabel(clusterPreferredAddressFamily, tr);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
      <div className="font-semibold text-slate-800 dark:text-slate-100">
        <TermLabel
          term={
            scope === 'cluster'
              ? tr('Client 默认网络（地址族与网卡）', 'Client Default Network (Address Family & Interface)')
              : tr('Client 默认网络覆盖（地址族与网卡）', 'Client Default Network Override (Address Family & Interface)')
          }
          tip={tr(
            '写入 10-base.hcl 的 client { network_interface / preferred_address_family }。双栈网卡（同时有 IPv4 和 IPv6）未指定优先地址族时，Nomad 可能会把 Job 端口绑定到 IPv6 地址上。',
            'Written to client { network_interface / preferred_address_family } in 10-base.hcl. On dual-stack interfaces (both IPv4 and IPv6), leaving preferred_address_family unset may cause Nomad to bind Job ports onto IPv6.',
          )}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Select
          label={tr('优先地址族 (preferred_address_family)', 'Preferred Address Family')}
          value={preferredAddressFamily}
          onChange={(e) => onChangePreferredAddressFamily(e.target.value)}
        >
          {scope === 'node' && (
            <option value="">{tr(`继承集群默认（${clusterFamilyText}）`, `Inherit cluster default (${clusterFamilyText})`)}</option>
          )}
          <option value="ipv4">{scope === 'cluster' ? tr('优先 IPv4 (ipv4) · 推荐', 'Prefer IPv4 (ipv4) · Recommended') : tr('优先 IPv4 (ipv4)', 'Prefer IPv4 (ipv4)')}</option>
          <option value="ipv6">{tr('优先 IPv6 (ipv6)', 'Prefer IPv6 (ipv6)')}</option>
          <option value="auto">{tr('自动探测 (不指定)', 'Auto-detect (omit)')}</option>
        </Select>
        <Input
          label={tr('默认指纹网卡 (network_interface，可选)', 'Default Interface (network_interface, optional)')}
          placeholder={
            scope === 'node' && clusterNetworkInterface
              ? tr(`继承：${clusterNetworkInterface}`, `Inherited: ${clusterNetworkInterface}`)
              : tr('自动探测（例：eth0）', 'Auto (e.g. eth0)')
          }
          pattern="[A-Za-z0-9._:-]{1,64}"
          value={networkInterface}
          onChange={(e) => onChangeNetworkInterface(e.target.value)}
        />
      </div>
      <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
        {scope === 'cluster'
          ? tr(
              '对集群内所有 Client / Server+Client 节点生效（可在单个节点的配置中覆盖）。双栈主机建议保持「优先 IPv4」；修改后需重跑存量 Job 才会按新地址重新分配端口。',
              'Applies to all Client / Server+Client nodes unless overridden per node. Prefer IPv4 is recommended on dual-stack hosts; existing Jobs must be re-run to rebind ports.',
            )
          : tr(
              '留空表示沿用集群默认；修改后仅对之后新调度的 Allocation 生效，已运行 Job 需重新部署或重启任务才会换绑宿主机端口。',
              'Leave blank to inherit cluster defaults. Changes apply to newly scheduled allocations; running Jobs must be re-run to rebind host ports.',
            )}
      </p>
      {hasHCLConflict && (
        <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          {tr(
            '检测到下方「自定义 HCL」中也设置了 preferred_address_family 或 network_interface，生效时自定义 HCL 会覆盖此处表单设置，建议统一移至此处管理。',
            'Custom HCL below also defines preferred_address_family or network_interface and will override this form; consider removing it from Custom HCL.',
          )}
        </p>
      )}
    </div>
  );
}
