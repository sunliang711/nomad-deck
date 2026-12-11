import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Info, Server } from 'lucide-react';
import { createCluster } from '../api/clusters.ts';
import { listCNIVersions } from '../api/releases.ts';
import { ClientNetworkFields } from '../features/nomad/ClientNetworkFields';
import { ClientPluginFields } from '../features/nomad/ClientPluginFields';
import { TelemetryFields } from '../features/nomad/TelemetryFields';
import { buildClientSettingsPayload, buildTelemetryPayload, defaultClientPluginDraft, defaultTelemetryDraft, type ClientPluginDraft, type TelemetryDraft } from '../features/nomad/clientConfig';
import { normalizeClusterPreferredFamily, type ClusterPreferredAddressFamily } from '../lib/nomadClientNetwork';
import { Badge, Button, EmptyState, ErrorAlert, Input, Modal, Select, StatusBadge } from './ui';
import { useI18n } from '../lib/i18n';
import { isLoopbackAddress } from '../lib/net';

type Member = { node_id: string; role: string; advertise_addr: string; cluster_addr?: string };

export function ClusterCreateModal({ open, product, nodes, onClose, onCreated }: {
  open: boolean;
  product: 'nomad' | 'vault' | 'consul';
  nodes: any[];
  onClose: () => void;
  onCreated: (id: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const [name, setName] = useState('');
  const [mode, setMode] = useState('cluster');
  const [members, setMembers] = useState<Member[]>([]);
  const [region, setRegion] = useState('global');
  const [datacenter, setDatacenter] = useState('dc1');
  const [publicURL, setPublicURL] = useState('');
  const [cniVersions, setCniVersions] = useState<string[]>([]);
  const [cniVersion, setCniVersion] = useState('');
  const [jobGCThreshold, setJobGCThreshold] = useState('');
  const [telemetryDraft, setTelemetryDraft] = useState<TelemetryDraft>(defaultTelemetryDraft);
  const [clientNetworkInterface, setClientNetworkInterface] = useState('');
  const [clientPreferredAddressFamily, setClientPreferredAddressFamily] = useState<ClusterPreferredAddressFamily>('ipv4');
  const [clientDefaults, setClientDefaults] = useState<ClientPluginDraft>(defaultClientPluginDraft);
  const [allowInsecureHTTP, setAllowInsecureHTTP] = useState(false);
  const [verifyHTTPSClient, setVerifyHTTPSClient] = useState(false);
  const [httpPort, setHttpPort] = useState('4646');
  const [rpcPort, setRpcPort] = useState('4647');
  const [serfPort, setSerfPort] = useState('4648');
  const [consulEnableConnect, setConsulEnableConnect] = useState(true);
  const [consulDNSForward, setConsulDNSForward] = useState(true);
  const [consulHTTPSPort, setConsulHTTPSPort] = useState('8501');
  const [consulGRPCPort, setConsulGRPCPort] = useState('8502');
  const [consulGRPCTLSPort, setConsulGRPCTLSPort] = useState('8503');
  const [consulDNSPort, setConsulDNSPort] = useState('8600');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submitting = useRef(false);
  const formId = useId();
  const isNomad = product === 'nomad';
  const isConsul = product === 'consul';
  const productName = isNomad ? 'Nomad' : isConsul ? 'Consul' : 'Vault';
  const servers = (isNomad || isConsul) ? members.filter((m) => m.role !== 'client').length : members.length;
  const loopbackMembers = mode === 'cluster' ? members.filter((m) => isLoopbackAddress(m.advertise_addr)) : [];
  const selectionError = mode === 'single'
    ? members.length !== 1 || (isConsul && members[0]?.role !== 'server')
      ? tr('单机模式请选择 1 台 Server 主机。', 'Select 1 Server host for single-node mode.')
      : ''
    : isNomad
      ? servers < 3 || servers % 2 === 0 ? tr('请选择至少 3 台且为奇数台的 Server，推荐 3 台或 5 台。', 'Select an odd number of at least 3 Servers (3 or 5 recommended).') : ''
      : isConsul
        ? servers < 3 ? tr('Consul 集群模式至少需要 3 台 Server（推荐 3 或 5 台），可另选主机作为 Consul Client。', 'Consul HA cluster requires at least 3 Servers (3 or 5 recommended); additional hosts can join as Clients.') : ''
        : members.length < 3 ? tr('高可用集群至少需要 3 台主机，推荐 3 台或 5 台。', 'HA cluster requires at least 3 hosts (3 or 5 recommended).') : '';
  const memberError = selectionError || (loopbackMembers.length > 0 ? tr('多节点集群成员的管理地址（advertise_addr）不能使用 127.0.0.1 或 localhost，请填写真实内网 IP。', 'Cluster members cannot use 127.0.0.1 or localhost as advertise_addr; enter a real private IP.') : '');

  useEffect(() => {
    if (!open) return;
    setName('');
    // 当可用主机少于 3 台时默认切换至单机体验，避免刚打开就报错阻塞新手
    const preferSingle = nodes.length > 0 && nodes.length < 3;
    setMode(preferSingle ? 'single' : 'cluster');
    const defaultRole = isConsul ? 'server' : 'server_client';
    setMembers(
      preferSingle && nodes.length === 1
        ? [{ node_id: nodes[0].id, role: defaultRole, advertise_addr: nodes[0].host }]
        : [],
    );
    setRegion('global');
    setDatacenter('dc1');
    setPublicURL('');
    setCniVersion('');
    setJobGCThreshold('');
    setTelemetryDraft(defaultTelemetryDraft());
    setClientNetworkInterface('');
    setClientPreferredAddressFamily('ipv4');
    setClientDefaults(defaultClientPluginDraft());
    setAllowInsecureHTTP(false);
    setVerifyHTTPSClient(false);
    setHttpPort(isConsul ? '8500' : '4646');
    setRpcPort(isConsul ? '8300' : '4647');
    setSerfPort(isConsul ? '8301' : '4648');
    setConsulEnableConnect(true);
    setConsulDNSForward(true);
    setConsulHTTPSPort('8501');
    setConsulGRPCPort('8502');
    setConsulGRPCTLSPort('8503');
    setConsulDNSPort('8600');
    setErr('');
    if (isNomad) {
      void listCNIVersions()
        .then((r) => {
          const vers = r.versions || [];
          setCniVersions(vers);
          if (vers.length > 0) setCniVersion(vers[0]);
        })
        .catch(() => setCniVersions([]));
    }
  }, [open, nodes, isNomad, isConsul]);

  const toggleNode = (node: any, checked: boolean) => {
    const defaultRole = isConsul ? 'server' : 'server_client';
    setMembers((prev) => checked
      ? [...(mode === 'single' ? [] : prev), { node_id: node.id, role: defaultRole, advertise_addr: node.host }]
      : prev.filter((m) => m.node_id !== node.id));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current || memberError) return;
    submitting.current = true;
    setBusy(true);
    setErr('');
    try {
      const productPayload = isNomad
        ? {
            region: region.trim() || 'global',
            datacenter: datacenter.trim() || 'dc1',
            allow_insecure_http: allowInsecureHTTP,
            verify_https_client: allowInsecureHTTP ? false : verifyHTTPSClient,
            http_port: Number(httpPort) || 4646,
            rpc_port: Number(rpcPort) || 4647,
            serf_port: Number(serfPort) || 4648,
            cni_version: cniVersion.trim() || undefined,
            job_gc_threshold: jobGCThreshold.trim() || undefined,
            ...buildTelemetryPayload(telemetryDraft),
            client_network_interface: clientNetworkInterface.trim() || undefined,
            client_preferred_address_family: clientPreferredAddressFamily,
            client_defaults: buildClientSettingsPayload(clientDefaults),
          }
        : isConsul
          ? {
              datacenter: datacenter.trim() || 'dc1',
              allow_insecure_http: allowInsecureHTTP,
              verify_https_client: allowInsecureHTTP ? false : verifyHTTPSClient,
              enable_connect: consulEnableConnect,
              dns_forward_enabled: consulDNSForward,
              http_port: Number(httpPort) || 8500,
              https_port: Number(consulHTTPSPort) || 8501,
              grpc_port: Number(consulGRPCPort) || 8502,
              grpc_tls_port: Number(consulGRPCTLSPort) || 8503,
              server_port: Number(rpcPort) || 8300,
              serf_lan_port: Number(serfPort) || 8301,
              dns_port: Number(consulDNSPort) || 8600,
            }
          : {};
      const normalizedMembers = members.map((m) => {
        const addr = m.advertise_addr.trim();
        const clusterAddr = (m.cluster_addr || '').trim() || undefined;
        return isNomad
          ? { node_id: m.node_id, role: m.role, advertise_addr: addr, cluster_addr: clusterAddr }
          : isConsul
            ? { node_id: m.node_id, role: mode === 'single' ? 'server' : m.role, advertise_addr: addr, cluster_addr: clusterAddr }
            : { node_id: m.node_id, advertise_addr: addr, cluster_addr: clusterAddr };
      });
      const res = await createCluster({
        type: product, name: name.trim(), mode, public_api_url: publicURL.trim(),
        ...productPayload,
        nodes: normalizedMembers,
      });
      await onCreated(res.cluster.id);
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr(`创建 ${productName} 集群失败`, `Failed to create ${productName} cluster`));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title={tr(`新建 ${productName} 集群`, `New ${productName} Cluster`)} size="xl" busy={busy} onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {tr(`已选 ${members.length} 台主机 · ${mode === 'single' ? '单机体验' : '高可用集群'}`, `${members.length} host(s) selected · ${mode === 'single' ? 'Single Node' : 'HA Cluster'}`)}
          </span>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button>
            <Button type="submit" form={formId} variant="primary" loading={busy} disabled={Boolean(memberError) || !name.trim()}>
              {tr('创建并前往部署', 'Create & Deploy')} <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-5">
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500 dark:bg-slate-950/60 dark:text-slate-400" aria-label={tr('集群搭建流程', 'Cluster setup steps')}>
          <span className="font-semibold text-indigo-600 dark:text-indigo-300">{tr('1. 配置集群', '1. Configure')}</span>
          <ArrowRight className="h-3 w-3" />
          <span>{tr('2. 一键部署', '2. Deploy')}</span>
          <ArrowRight className="h-3 w-3" />
          <span>{isNomad ? tr('3. 运行任务', '3. Run Jobs') : isConsul ? tr('3. 服务网格与联动', '3. Mesh & Integrations') : tr('3. 初始化托管与解封', '3. Init & Unseal')}</span>
        </div>

        <ErrorAlert message={err} onClose={() => setErr('')} />

        <div className="grid gap-6 md:grid-cols-[1fr_270px]">
          <div className="space-y-5 min-w-0">
            <Input
              label={tr('集群名称', 'Cluster Name')}
              required
              autoComplete="off"
              maxLength={63}
              pattern={'[A-Za-z0-9._\\-]+'}
              placeholder={isNomad ? (mode === 'single' ? tr('例：nomad-dev', 'e.g. nomad-dev') : tr('例：nomad-ha', 'e.g. nomad-ha')) : isConsul ? (mode === 'single' ? tr('例：consul-dev', 'e.g. consul-dev') : tr('例：consul-ha', 'e.g. consul-ha')) : (mode === 'single' ? tr('例：vault-dev', 'e.g. vault-dev') : tr('例：vault-ha', 'e.g. vault-ha'))}
              hint={tr('仅支持字母、数字、点、下划线或连字符，最多 63 位。', 'Letters, digits, dots, underscores, or hyphens only (max 63 chars).')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />

            <fieldset>
              <legend className="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">{tr('部署模式', 'Deployment Mode')}</legend>
              <div className="grid grid-cols-1 min-[480px]:grid-cols-2 gap-2.5">
                {[
                  { value: 'cluster', title: tr('高可用集群', 'HA Cluster'), desc: tr('生产推荐 · 3 台起，可容忍节点故障', 'Recommended for production · 3+ nodes, fault-tolerant') },
                  { value: 'single', title: tr('单机体验', 'Single Node'), desc: tr('1 台主机，快速上手与测试学习', '1 host, quick start and evaluation') },
                ].map((item) => (
                  <label
                    key={item.value}
                    className={`flex items-start gap-2.5 rounded-xl border p-3.5 cursor-pointer transition ${
                      mode === item.value
                        ? 'border-indigo-400 bg-indigo-50/70 dark:border-indigo-500/70 dark:bg-indigo-500/10'
                        : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600'
                    }`}
                  >
                    <input
                      className="mt-0.5"
                      type="radio"
                      name={`${product}-mode`}
                      value={item.value}
                      checked={mode === item.value}
                      onChange={() => {
                        setMode(item.value);
                        if (item.value === 'single') {
                          setMembers((prev) =>
                            prev.length > 0
                              ? prev.slice(0, 1).map((m) => ({ ...m, role: isConsul ? 'server' : 'server_client' }))
                              : nodes.length === 1
                                ? [{ node_id: nodes[0].id, role: isConsul ? 'server' : 'server_client', advertise_addr: nodes[0].host }]
                                : [],
                          );
                        }
                      }}
                    />
                    <span>
                      <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">{item.title}</span>
                      <span className="mt-1 block text-xs leading-5 text-slate-500 dark:text-slate-400">{item.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
              {nodes.length > 0 && nodes.length < 3 && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <Info className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span>{tr(`当前共有 ${nodes.length} 台纳管主机，已默认选用单机体验；接入至少 3 台主机即可组建高可用集群。`, `Currently ${nodes.length} host(s) registered, defaulting to Single Node. Add at least 3 hosts for an HA cluster.`)}</span>
                </p>
              )}
            </fieldset>

            <fieldset aria-label={tr('选择主机', 'Select Hosts')}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {tr('选择主机', 'Select Hosts')} <span className="text-slate-400">· {tr(`已选 ${members.length} 台`, `${members.length} selected`)}</span>
                </div>
                {nodes.length > 1 && mode === 'cluster' && (
                  <Button
                    size="sm"
                    onClick={() =>
                      setMembers(
                        members.length === nodes.length
                          ? []
                          : nodes.map((n) => ({ node_id: n.id, role: isConsul ? 'server' : 'server_client', advertise_addr: n.host })),
                      )
                    }
                  >
                    {members.length === nodes.length ? tr('取消全选', 'Clear All') : tr('全选主机', 'Select All')}
                  </Button>
                )}
              </div>
              {nodes.length === 0 ? (
                <EmptyState
                  icon={<Server className="h-6 w-6" />}
                  title={tr('还没有可用主机', 'No Available Hosts')}
                  description={tr('先添加 Linux 主机并测试 SSH 连接，再回来创建集群。', 'Add Linux hosts and verify SSH connectivity first, then return to create a cluster.')}
                  action={
                    <Link className="primary-button" to="/infra" onClick={onClose}>
                      {tr('前往添加主机', 'Add Hosts')}
                    </Link>
                  }
                />
              ) : (
                <div className="max-h-72 overflow-y-auto space-y-2 p-1 -m-1">
                  {nodes.map((n) => {
                    const picked = members.find((m) => m.node_id === n.id);
                    return (
                      <div
                        key={n.id}
                        className={`rounded-xl border p-3 transition ${
                          picked
                            ? 'border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="flex items-center gap-3 flex-1 min-w-0 cursor-pointer">
                            <input type="checkbox" checked={Boolean(picked)} onChange={(e) => toggleNode(n, e.target.checked)} />
                            <span className="min-w-0">
                              <span className="block text-sm font-medium text-slate-900 dark:text-slate-100 break-all">{n.name}</span>
                              <span className="block text-xs font-mono text-slate-500">{n.host}</span>
                            </span>
                          </label>
                          <StatusBadge value={n.status} />
                        </div>
                        {picked && (
                          <div className={`mt-3 grid grid-cols-1 gap-2.5 ${(isNomad || isConsul) && mode === 'cluster' ? 'sm:grid-cols-2' : ''}`}>
                            {isNomad && mode === 'cluster' && (
                              <Select
                                label={tr(`${n.name} 的节点角色`, `Role for ${n.name}`)}
                                value={picked.role}
                                onChange={(e) =>
                                  setMembers((prev) => prev.map((m) => (m.node_id === n.id ? { ...m, role: e.target.value } : m)))
                                }
                              >
                                <option value="server_client">{tr('Server + Client · 调度并运行任务（入门推荐）', 'Server + Client · Schedule & Run Jobs (Recommended)')}</option>
                                <option value="server">{tr('Server · 仅负责集群调度', 'Server · Scheduling Only')}</option>
                                <option value="client">{tr('Client · 仅运行工作负载', 'Client · Workloads Only')}</option>
                              </Select>
                            )}
                            {isConsul && mode === 'cluster' && (
                              <Select
                                label={tr(`${n.name} 的节点角色`, `Role for ${n.name}`)}
                                value={picked.role}
                                onChange={(e) =>
                                  setMembers((prev) => prev.map((m) => (m.node_id === n.id ? { ...m, role: e.target.value } : m)))
                                }
                              >
                                <option value="server">{tr('Server · Consul Raft 仲裁节点', 'Server · Consul Raft Quorum')}</option>
                                <option value="client">{tr('Client · 本机代理（支持 Connect Envoy Sidecar）', 'Client · Local Agent (Connect Sidecar Ready)')}</option>
                              </Select>
                            )}
                            <div>
                              <Input
                                label={tr('管理地址 (advertise_addr)', 'Management Address (advertise_addr)')}
                                required
                                value={picked.advertise_addr}
                                placeholder={n.host ? tr(`默认：${n.host}`, `Default: ${n.host}`) : tr('例：10.0.0.11', 'e.g. 10.0.0.11')}
                                hint={tr('控制面访问节点 API 的地址，默认填入主机 SSH 地址，并写入节点证书。', 'Address the control plane uses to reach the node API; defaults to the SSH host address and goes into the node certificate.')}
                                onChange={(e) =>
                                  setMembers((prev) =>
                                    prev.map((m) => (m.node_id === n.id ? { ...m, advertise_addr: e.target.value } : m)),
                                  )
                                }
                              />
                              {mode === 'cluster' && isLoopbackAddress(picked.advertise_addr) && (
                                <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                                  {tr('多节点集群不可使用回环地址（127.0.0.1 / localhost），请改为真实内网 IP。', 'Loopback addresses (127.0.0.1 / localhost) are not allowed in multi-node clusters; use a private IP.')}
                                </p>
                              )}
                            </div>
                            <Input
                              label={tr('集群通信地址（可选）', 'Cluster Address (optional)')}
                              value={picked.cluster_addr || ''}
                              placeholder={tr('自动选择', 'Auto')}
                              hint={tr('节点之间通信使用的地址（Nomad RPC/Serf、Vault cluster_addr）。留空时部署会读取网卡：单节点用本机网卡地址，多节点选所有成员共同的网段，找不到时使用管理地址。', 'Address used between nodes (Nomad RPC/Serf, Vault cluster_addr). When empty, deployment reads the NICs: a single node uses its local address, several nodes use a subnet they share, otherwise the management address.')}
                              onChange={(e) =>
                                setMembers((prev) => prev.map((m) => (m.node_id === n.id ? { ...m, cluster_addr: e.target.value } : m)))
                              }
                            />
                          </div>
                        )}
                        {picked && isNomad && picked.role !== 'server' && n.docker_mode === 'absent' && (
                          <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                            {tr('提示：该节点尚未安装 Docker Engine，建群后可在「容器运行时」或 Nomad 集群「节点 → 插件/配置」中直接安装。', 'Note: Docker Engine is not installed on this host yet; you can install it under Docker Runtime or Nomad Cluster → Nodes → Plugins & Config.')}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <p
                className={`mt-2.5 text-xs leading-5 ${
                  memberError ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'
                }`}
                role="status"
              >
                {memberError || (mode === 'single' ? tr('已满足单机体验节点要求。', 'Single-node requirements met.') : tr('已满足高可用集群节点要求。', 'HA cluster requirements met.'))}
              </p>
            </fieldset>

            <details className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5">
              <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-200">
                {tr('高级配置', 'Advanced Settings')}{' '}
                <span className="text-xs font-normal text-slate-400">
                  {isNomad
                    ? tr('· Region / Datacenter / CNI / Host Volume / 驱动插件 / TLS 与端口（初次使用保留默认即可）', '· Region / Datacenter / CNI / Host Volume / Drivers / TLS & Ports (defaults work out of the box)')
                    : isConsul
                      ? tr('· Datacenter / Connect 网格 / .consul DNS / TLS 与端口（默认已开启 Connect 与 DNS 转发）', '· Datacenter / Connect Mesh / .consul DNS / TLS & Ports (Connect & DNS enabled by default)')
                      : tr('· 统一业务入口 URL（初次使用保留默认即可）', '· Public API URL (optional, defaults work out of the box)')}
                </span>
              </summary>
              <div className="mt-4 space-y-4">
                {isNomad && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input label="Region" required pattern={'[A-Za-z0-9_\\-]+'} value={region} onChange={(e) => setRegion(e.target.value)} />
                    <Input label="Datacenter" required pattern={'[A-Za-z0-9_\\-]+'} value={datacenter} onChange={(e) => setDatacenter(e.target.value)} />
                  </div>
                )}
                {isConsul && (
                  <Input label="Datacenter" required pattern={'[a-z0-9_-]+'} value={datacenter} onChange={(e) => setDatacenter(e.target.value.toLowerCase())} />
                )}
                <Input
                  label={tr('统一业务入口 URL（可选）', 'Public API URL (optional)')}
                  type="url"
                  placeholder={tr('例：https://cluster.example.com', 'e.g. https://cluster.example.com')}
                  value={publicURL}
                  onChange={(e) => setPublicURL(e.target.value)}
                  hint={tr('已有负载均衡或域名时填写；留空直接使用节点地址。', 'Specify if behind a load balancer or domain; leave blank to use node addresses directly.')}
                />
                {isNomad && (
                  <>
                    <Input
                      label={tr('Job GC 回收阈值（可选，例如 4h）', 'Job GC Threshold (optional, e.g. 4h)')}
                      placeholder={tr('默认：Nomad 内置', 'Default: Nomad built-in')}
                      value={jobGCThreshold}
                      onChange={(e) => setJobGCThreshold(e.target.value)}
                    />
                    <TelemetryFields value={telemetryDraft} onChange={setTelemetryDraft} />
                    <ClientNetworkFields
                      scope="cluster"
                      networkInterface={clientNetworkInterface}
                      onChangeNetworkInterface={setClientNetworkInterface}
                      preferredAddressFamily={clientPreferredAddressFamily}
                      onChangePreferredAddressFamily={(v) => setClientPreferredAddressFamily(normalizeClusterPreferredFamily(v))}
                    />
                    <p className="rounded-lg bg-indigo-50/70 px-3 py-2 text-[11px] leading-5 text-indigo-900 dark:bg-indigo-500/10 dark:text-indigo-200">
                      {tr(
                        '以下 Client 设置保存为集群级「Client 默认配置」：所有 Client 节点（包括以后扩容加入的节点）都继承这些值。部署后可在「集群运维 → 集群配置」中统一修改，也可在单个节点上按组覆盖。',
                        'The client settings below are saved as cluster-level Client Defaults: every client (including nodes added later) inherits them. Change them later in Cluster Settings, or override per node.',
                      )}
                    </p>
                    <ClientPluginFields
                      hideClientNetwork
                      value={clientDefaults}
                      onChange={setClientDefaults}
                      cniVersions={cniVersions}
                      cniVersion={cniVersion}
                      onChangeCNIVersion={setCniVersion}
                    />
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('TLS 与通信端口', 'TLS & Ports')}</div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <Input label={tr('HTTP 端口', 'HTTP Port')} type="number" min={1} max={65535} value={httpPort} onChange={(e) => setHttpPort(e.target.value)} />
                        <Input label={tr('RPC 端口', 'RPC Port')} type="number" min={1} max={65535} value={rpcPort} onChange={(e) => setRpcPort(e.target.value)} />
                        <Input label={tr('Serf 端口', 'Serf Port')} type="number" min={1} max={65535} value={serfPort} onChange={(e) => setSerfPort(e.target.value)} />
                      </div>
                      <div className="flex flex-wrap gap-4">
                        <label className="flex items-center gap-2 cursor-pointer text-amber-700 dark:text-amber-300">
                          <input
                            type="checkbox"
                            checked={allowInsecureHTTP}
                            onChange={(e) => {
                              setAllowInsecureHTTP(e.target.checked);
                              if (e.target.checked) setVerifyHTTPSClient(false);
                            }}
                          />
                          <span>{tr('关闭 TLS（allow_insecure_http，仅限非生产测试）', 'Disable TLS (allow_insecure_http, dev/test only)')}</span>
                        </label>
                        {!allowInsecureHTTP && (
                          <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200">
                            <input
                              type="checkbox"
                              checked={verifyHTTPSClient}
                              onChange={(e) => setVerifyHTTPSClient(e.target.checked)}
                            />
                            <span>{tr('校验 HTTPS 客户端证书（verify_https_client）', 'Verify HTTPS client certs (verify_https_client)')}</span>
                          </label>
                        )}
                      </div>
                    </div>
                  </>
                )}
                {isConsul && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3 text-xs">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">{tr('Consul Connect 与 DNS 转发', 'Consul Connect & DNS Forwarding')}</div>
                    <div className="flex flex-col gap-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={consulEnableConnect} onChange={(e) => setConsulEnableConnect(e.target.checked)} />
                        <span>{tr('开启 Consul Connect 服务网格（内置 CA + gRPC TLS 8503）', 'Enable Consul Connect service mesh (built-in CA + gRPC TLS 8503)')}</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={consulDNSForward} onChange={(e) => setConsulDNSForward(e.target.checked)} />
                        <span>{tr('接管宿主机 .consul DNS 转发（自动配置 systemd-resolved / dnsmasq 指向 127.0.0.1:8600）', 'Configure host .consul DNS forwarding (systemd-resolved / dnsmasq -> 127.0.0.1:8600)')}</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                      <Input label={tr('HTTPS 端口', 'HTTPS Port')} type="number" min={1} max={65535} value={consulHTTPSPort} onChange={(e) => setConsulHTTPSPort(e.target.value)} />
                      <Input label={tr('gRPC TLS 端口', 'gRPC TLS Port')} type="number" min={1} max={65535} value={consulGRPCTLSPort} onChange={(e) => setConsulGRPCTLSPort(e.target.value)} />
                      <Input label={tr('Server RPC 端口', 'Server RPC')} type="number" min={1} max={65535} value={rpcPort} onChange={(e) => setRpcPort(e.target.value)} />
                      <Input label={tr('DNS 端口', 'DNS Port')} type="number" min={1} max={65535} value={consulDNSPort} onChange={(e) => setConsulDNSPort(e.target.value)} />
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer text-amber-700 dark:text-amber-300">
                      <input
                        type="checkbox"
                        checked={allowInsecureHTTP}
                        onChange={(e) => {
                          setAllowInsecureHTTP(e.target.checked);
                          if (e.target.checked) setVerifyHTTPSClient(false);
                        }}
                      />
                      <span>{tr('关闭 TLS（allow_insecure_http，仅限非生产测试）', 'Disable TLS (allow_insecure_http, dev/test only)')}</span>
                    </label>
                  </div>
                )}
              </div>
            </details>
          </div>

          <aside className="rounded-2xl border border-indigo-100 bg-slate-50 p-5 dark:border-slate-700 dark:bg-slate-950/50 h-fit space-y-4">
            <div>
              <Badge tone="blue">{tr(`${productName} 搭建指南`, `${productName} Setup Guide`)}</Badge>
              <h4 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
                {isNomad ? tr('让任务有处可运行', 'Ready to Run Workloads') : isConsul ? tr('服务发现、KV 与安全网格', 'Service Discovery, KV & Mesh') : tr('集中安全托管密钥', 'Centralized Secret Custody')}
              </h4>
              <p className="mt-2 text-xs leading-6 text-slate-500 dark:text-slate-400">
                {isNomad
                  ? tr('Server 负责调度决策，Client 负责执行任务。入门体验时每台主机同时承担两种角色即可。', 'Servers handle scheduling decisions and Clients execute tasks. For quick starts, each host can run both roles.')
                  : isConsul
                    ? tr('Consul Server 维护 Raft 状态与 Connect CA；Client 作为本机代理支撑服务注册、.consul DNS 与 Connect Envoy Sidecar。', 'Consul Servers run Raft and Connect CA; Clients act as local agents for .consul DNS and Connect Envoy Sidecars.')
                    : tr('Vault 使用 Raft 存储并自动复制数据。单机适合快速体验，3 台及以上组成高可用集群。', 'Vault uses integrated Raft storage with automatic replication. Single-node is great for evaluation; 3+ nodes form an HA cluster.')}
              </p>
            </div>
            <div className="border-t border-slate-200 dark:border-slate-700 pt-3.5 text-sm space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-500">{tr('已选主机', 'Selected Hosts')}</span>
                <strong>{tr(`${members.length} 台`, `${members.length}`)}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{(isNomad || isConsul) ? tr('Server 数量', 'Servers') : tr('Raft 节点', 'Raft Nodes')}</span>
                <strong>{tr(`${servers} 台`, `${servers}`)}</strong>
              </div>
              {(isNomad || isConsul) && (
                <div className="flex justify-between">
                  <span className="text-slate-500">{tr('Client 数量', 'Clients')}</span>
                  <strong>{tr(`${members.filter((m) => m.role !== 'server').length} 台`, `${members.filter((m) => m.role !== 'server').length}`)}</strong>
                </div>
              )}
            </div>
            <p className="flex gap-2 text-xs leading-6 text-slate-500 dark:text-slate-400">
              <Check className="mt-1 h-4 w-4 shrink-0 text-indigo-500" />
              <span>
                {isNomad
                  ? tr('创建后点击「部署集群」，即可自动安装、配置 TLS 并完成 ACL 初始化。', 'After creation, click "Deploy Cluster" to automatically install binaries, configure TLS, and bootstrap ACLs.')
                  : isConsul
                    ? tr('创建后点击「部署集群」，自动完成 TLS、Gossip、ACL Bootstrap、Connect CA 与 DNS 转发配置。', 'After creation, click "Deploy Cluster" to configure TLS, Gossip, ACL Bootstrap, Connect CA, and DNS forwarding.')
                    : tr('创建后点击「部署集群」安装并启动服务，随后在页面内一键初始化托管密钥即可使用。', 'After creation, click "Deploy Cluster" to install and start Vault, then initialize key custody in one click.')}
              </span>
            </p>
          </aside>
        </div>
      </form>
    </Modal>
  );
}
