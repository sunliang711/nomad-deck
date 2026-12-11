import { ArrowRight, KeyRound, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Badge, Button, Card } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Guidance before deployment and, for Vault, before initialization. */
export function ClusterSetupSteps({ o }: { o: ClusterOpsState }) {
  const { cluster, clusterNodes, isAdmin, deployVer, setDeployVer, confirmSwap, setConfirmSwap, onDeploy, onInitVault, onUninstall, onConfigureNode, nodeConfigs, section, onOpenStatusTab, busyKey, showStatusSection, showOpsSubPanel, openClusterConfig, runBusy, clusterVersion, isVault, isNotDeployed, needsRedeploy, isVaultAwaitInit, blocked, productName, versionPicker, proxyOption, tr } = o;
  return (
    <>
          {section === 'ops' && !showOpsSubPanel && isNotDeployed && isAdmin && (
            <Card
              title={tr('集群运维', 'Cluster Operations')}
              actions={
                openClusterConfig ? (
                  <Button size="sm" disabled={blocked} onClick={openClusterConfig}>
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>{tr('集群配置', 'Cluster Config')}</span>
                  </Button>
                ) : undefined
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
                  {tr(
                    `当前 ${productName} 集群尚未部署。请先前往「集群状态详情」完成首次部署${openClusterConfig ? '，或前往「集群配置」调整部署前参数' : ''}。`,
                    `This ${productName} cluster is not deployed yet. Deploy it from the Cluster Status tab first${openClusterConfig ? ', or switch to Cluster Config to adjust pre-deploy parameters' : ''}.`,
                  )}
                </p>
                {onOpenStatusTab && (
                  <Button variant="primary" size="sm" onClick={onOpenStatusTab}>
                    {tr('前往集群状态详情', 'Go to Cluster Status')} <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Card>
          )}

          {/* 阶段 1：尚未部署任何节点 */}
          {showStatusSection && (isNotDeployed || needsRedeploy) && isAdmin && (
            <Card
              title={tr('下一步：部署集群服务', 'Next: Deploy Cluster Services')}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {openClusterConfig && (
                    <Button size="sm" disabled={blocked} onClick={openClusterConfig}>
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>{tr('集群配置', 'Cluster Config')}</span>
                    </Button>
                  )}
                  {onUninstall && !needsRedeploy && (
                    <Button size="sm" variant="ghost" disabled={blocked} onClick={() => void runBusy('uninstall', onUninstall)}>
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                      <span className="text-rose-600 dark:text-rose-400">{tr('删除未部署配置', 'Delete Config')}</span>
                    </Button>
                  )}
                </div>
              }
            >
              <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(260px,1fr)]">
                <div className="space-y-3">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {tr(`主机已就绪，开始部署 ${productName}`, `Hosts Ready — Deploy ${productName}`)}
                  </h3>
                  <p className="text-sm leading-6 text-slate-500 dark:text-slate-400">
                    {isVault
                      ? tr('控制面将通过 SSH 下载官方 Vault 程序包、生成 TLS 证书并启动服务。启动完成后，可直接在当前页面一键初始化并自动解封。', 'The control plane will download Vault over SSH, provision TLS certs, and start the service. Once up, initialize and auto-unseal in one click here.')
                      : productName === 'Consul'
                        ? tr('控制面将通过 SSH 下载官方 Consul 程序包、配置 TLS 与 Gossip 加密、启动服务并自动完成集群组建、ACL Bootstrap 与 .consul DNS 转发。', 'The control plane will download Consul over SSH, configure TLS and gossip encryption, start the service, form the cluster, bootstrap ACLs, and set up .consul DNS forwarding.')
                        : tr('控制面将通过 SSH 下载官方 Nomad 程序包、配置 mTLS 加密通信、启动服务并自动完成集群组建与 ACL 初始化。', 'The control plane will download Nomad over SSH, configure mTLS, start the service, form the cluster, and bootstrap ACLs.')}
                  </p>
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300 space-y-2">
                    <div className="font-medium text-slate-800 dark:text-slate-100">{tr('已选目标主机', 'Target Hosts')} ({clusterNodes.length})</div>
                    {clusterNodes.map((n: any) => {
                      const cfg = nodeConfigs?.[n.node_id];
                      const hvCount = Array.isArray(cfg?.host_volumes) ? cfg.host_volumes.length : 0;
                      const hnCount = Array.isArray(cfg?.host_networks) ? cfg.host_networks.length : 0;
                      return (
                        <div key={n.node_id} className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono">
                            <span className="font-semibold text-slate-800 dark:text-slate-100">{n.name}</span>
                            <span className="text-slate-500">{n.api_addr || n.advertise_addr}</span>
                            {cfg?.cni && <Badge tone="blue">CNI</Badge>}
                            {cfg?.raw_exec && <Badge tone="purple">raw_exec</Badge>}
                            {hvCount > 0 && <Badge tone="green">HostVolume×{hvCount}</Badge>}
                            {hnCount > 0 && <Badge tone="blue">HostNet×{hnCount}</Badge>}
                          </div>
                          {onConfigureNode && (
                            <Button size="sm" disabled={blocked} onClick={() => onConfigureNode(n)}>
                              <SlidersHorizontal className="h-3 w-3" />
                              <span>{tr('插件/配置', 'Plugins & Config')}</span>
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-3.5">
                  {versionPicker(deployVer, setDeployVer, tr('部署版本', 'Deploy Version'))}
                  {proxyOption}
                  {isVault && setConfirmSwap && (
                    <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
                      <input
                        className="mt-0.5"
                        type="checkbox"
                        checked={confirmSwap}
                        onChange={(e) => setConfirmSwap(e.target.checked)}
                      />
                      <span>{tr('若目标主机开启未加密 Swap，我已知悉内存密钥可能被换出到磁盘，仍继续部署。', 'I understand unencrypted Swap on target hosts may page in-memory secrets to disk, and wish to proceed.')}</span>
                    </label>
                  )}
                  <Button variant="primary" loading={busyKey === 'deploy'} disabled={blocked} onClick={() => void runBusy('deploy', onDeploy)}>
                    {tr('部署集群', 'Deploy Cluster')} <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {/* 阶段 2（Vault 专属）：二进制已安装运行，引导一键初始化托管 */}
          {showStatusSection && isVaultAwaitInit && isAdmin && (
            <Card title={tr('下一步：初始化 Vault 并托管密钥', 'Next: Initialize Vault & Key Custody')}>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1.5 max-w-2xl">
                  <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
                    <KeyRound className="h-4 w-4 text-indigo-500" />
                    <span>{tr(`Vault 服务已安装运行（v${clusterVersion}），等待首次初始化`, `Vault is running (v${clusterVersion}), awaiting initialization`)}</span>
                  </div>
                  <p className="text-sm leading-6 text-slate-500 dark:text-slate-400">
                    {tr(
                      '点击右侧按钮将自动执行 Shamir 密钥分片初始化、加密托管 Unseal Key 并完成自动解封。完成后即可在「Auth / Policy / KV」中管理密钥或对接 Nomad 联动。',
                      'Click the button on the right to perform Shamir initialization, encrypt & store unseal keys, and auto-unseal Vault. Afterward you can manage Auth, Policies, KV, or Nomad integrations.',
                    )}
                  </p>
                </div>
                {onInitVault && (
                  <Button
                    variant="primary"
                    loading={busyKey === 'init-vault'}
                    disabled={blocked}
                    onClick={() => void runBusy('init-vault', onInitVault)}
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>{tr('一键初始化并解封 Vault', 'Initialize & Unseal Vault')}</span>
                  </Button>
                )}
              </div>
            </Card>
          )}
    </>
  );
}
