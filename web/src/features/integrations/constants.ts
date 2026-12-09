// Example job templates and doctor stage names of the integrations page.

export type ExampleKind = 'probe' | 'docker_env' | 'docker_file';

export const EXAMPLE_KINDS: Array<{ id: ExampleKind; label: string; labelEn: string; desc: string; descEn: string }> = [
  {
    id: 'probe',
    label: '连通性探针',
    labelEn: 'Connectivity Probe',
    desc: '最轻量的批处理脚本，验证 Nomad 能换取 Vault Token 并读取指定 Secret 的键名（不输出密码明文）。',
    descEn: 'Minimal batch probe verifying Nomad exchanges OIDC JWT for a Vault token and reads key names (never prints secret values).',
  },
  {
    id: 'docker_env',
    label: '容器环境变量注入',
    labelEn: 'Docker Env Injection',
    desc: '适合一般容器应用：通过 env = true 把 Vault Secret 中的字段自动注入为容器环境变量。',
    descEn: 'For standard container apps: injects Vault Secret fields as container environment variables via env = true.',
  },
  {
    id: 'docker_file',
    label: '容器密码文件挂载',
    labelEn: 'Docker Secret File Mount',
    desc: '适合数据库或支持 *_FILE 的应用：把密码写入权限 0600 的内存文件 /secrets/app.secret，不暴露在环境变量中。',
    descEn: 'For databases or *_FILE apps: renders secrets into /secrets/app.secret (0600 tmpfs) instead of environment variables.',
  },
];

export const STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  '1-nomad-jwks': { zh: '1. Nomad JWKS 公钥', en: '1. Nomad JWKS Public Keys' },
  '2-nomad-config': { zh: '2. Nomad 节点配置', en: '2. Nomad Node Config' },
  '3-vault-auth': { zh: '3. Vault JWT 挂载', en: '3. Vault JWT Auth Mount' },
  '4-vault-role': { zh: '4. Role 与 Policy', en: '4. Roles & Policies' },
  '5-login': { zh: '5. 真实任务登录验证', en: '5. Live Job Login Test' },
};
