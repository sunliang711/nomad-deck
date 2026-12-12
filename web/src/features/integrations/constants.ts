// Example job templates and doctor stage names of the integrations page.

export type ExampleKind = 'probe' | 'docker_env' | 'docker_file' | 'connect';

export const EXAMPLE_KINDS: Array<{ id: ExampleKind; consulOnly?: boolean; vaultOnly?: boolean; label: string; labelEn: string; desc: string; descEn: string }> = [
  {
    id: 'probe',
    label: '连通性探针',
    labelEn: 'Connectivity Probe',
    desc: '最轻量的批处理脚本，验证 Nomad Workload Identity 登录并在真实任务里测试读键值（不输出明文凭据）。',
    descEn: 'Minimal batch probe verifying Nomad exchanges OIDC JWT for target ACL token and reads KV keys.',
  },
  {
    id: 'docker_env',
    label: '容器环境变量 / 模板注入',
    labelEn: 'Docker Env / Template Injection',
    desc: '适合一般容器应用：通过 template 自动把 Secret/KV 内容注入容器环境变量或文件。',
    descEn: 'For standard container apps: injects secret/KV fields into container environment variables or config files.',
  },
  {
    id: 'docker_file',
    vaultOnly: true,
    label: '容器密码文件挂载',
    labelEn: 'Docker Secret File Mount',
    desc: '适合数据库或支持 *_FILE 的应用：把密码写入权限 0600 的内存文件 /secrets/app.secret，不暴露在环境变量中。',
    descEn: 'For databases or *_FILE apps: renders secrets into /secrets/app.secret (0600 tmpfs) instead of environment variables.',
  },
  {
    id: 'connect',
    consulOnly: true,
    label: 'Consul Connect 服务网格示例',
    labelEn: 'Consul Connect Mesh Example',
    desc: '基于 bridge 网络与同机 Envoy Sidecar 自动签发 mTLS 证书，通过 localhost 上游端口访问后端服务。',
    descEn: 'Uses bridge networking and co-located Envoy sidecars with mTLS certificates via Consul Connect.',
  },
];

export const STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  '1-nomad-jwks': { zh: '1. Nomad JWKS 公钥', en: '1. Nomad JWKS Public Keys' },
  '2-nomad-config': { zh: '2. Nomad 节点配置', en: '2. Nomad Node Config' },
  '3-vault-auth': { zh: '3. Vault JWT 挂载', en: '3. Vault JWT Auth Mount' },
  '3-consul-auth': { zh: '3. Consul JWT Auth / Connect CA', en: '3. Consul JWT Auth & Connect CA' },
  '4-vault-role': { zh: '4. Role 与 Policy', en: '4. Roles & Policies' },
  '4-consul-role': { zh: '4. Consul Role 与 BindingRule', en: '4. Consul Roles & BindingRules' },
  '5-login': { zh: '5. 真实任务登录验证', en: '5. Live Job Login Test' },
};

/** Stage labels that differ for a Nomad -> Consul integration. */
const CONSUL_STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  '2-nomad-config': { zh: '2. Nomad 节点配置与同机拓扑', en: '2. Nomad Config & Topology' },
};

/** Label of a doctor stage for the integration type. */
export function stageLabel(stage: string, integrationType: string | undefined, isEn: boolean): string {
  const l = (integrationType === 'nomad_consul' && CONSUL_STAGE_LABELS[stage]) || STAGE_LABELS[stage];
  return (l && (isEn ? l.en : l.zh)) || stage;
}
