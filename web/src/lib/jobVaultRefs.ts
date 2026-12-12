import type { JobVaultRefs } from '../api/jobs.ts';

/** Formats a multi-line tooltip summarizing Vault roles, policies, and secret paths for a job. */
export function formatJobVaultTooltip(vault: JobVaultRefs | undefined, isEn = false): string {
  if (!vault) return '';
  const roles = Array.isArray(vault.roles) ? vault.roles : [];
  const policies = Array.isArray(vault.policies) ? vault.policies : [];
  const secrets = Array.isArray(vault.secrets) ? vault.secrets : [];
  const lines: string[] = [];

  if (roles.length > 0) {
    lines.push(`Role: ${roles.join(', ')}`);
  }
  if (policies.length > 0) {
    lines.push(`${isEn ? 'Policies' : 'Policy'}: ${policies.join(', ')}`);
  }
  if (secrets.length > 0) {
    lines.push(isEn ? 'Secret paths:' : 'Secret 路径：');
    for (const s of secrets) {
      if (s.dynamic) {
        lines.push(isEn ? '• <dynamic expression>' : '• <动态路径表达式>');
        continue;
      }
      const keysPart = s.keys && s.keys.length > 0 ? ` (${s.keys.join(', ')})` : '';
      lines.push(`• ${s.path}${keysPart}`);
    }
  } else if (vault.has_token) {
    lines.push(
      isEn
        ? 'VAULT_TOKEN only (no static secret path in templates)'
        : '仅注入 VAULT_TOKEN（模板未直接引用静态 secret 路径）',
    );
  }
  return lines.join('\n');
}

/** Reports whether a job's Vault roles, policies, secret paths, or keys match a lowercase search query. */
export function matchesJobVaultSearch(vault: JobVaultRefs | undefined, queryLower: string): boolean {
  if (!vault || !queryLower) return false;
  if (vault.roles?.some((r) => r.toLowerCase().includes(queryLower))) return true;
  if (vault.policies?.some((p) => p.toLowerCase().includes(queryLower))) return true;
  return Boolean(
    vault.secrets?.some(
      (s) =>
        s.path.toLowerCase().includes(queryLower) ||
        Boolean(s.raw_path && s.raw_path.toLowerCase().includes(queryLower)) ||
        Boolean(s.keys?.some((k) => k.toLowerCase().includes(queryLower))),
    ),
  );
}
