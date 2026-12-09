import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

// Files that still write API paths inline. Every endpoint belongs in a module
// under src/api; remove a file from this list once its calls are migrated.
const legacyInlineApiPaths = [
  'src/components/BuilderQuickAddDialog.tsx',
  'src/components/ClusterAddrModal.tsx',
  'src/components/ClusterCreateModal.tsx',
  'src/components/ClusterOpsSection.tsx',
  'src/components/CommandPalette.tsx',
  'src/components/DockerBatchProgress.tsx',
  'src/components/DockerManageModal.tsx',
  'src/components/HostBatchAddModal.tsx',
  'src/components/HostFirewallTab.tsx',
  'src/components/HostProxyCard.tsx',
  'src/components/HostVolumeCreateModal.tsx',
  'src/components/JobComposerPanel.tsx',
  'src/components/JobExportModal.tsx',
  'src/components/JobRuntimePanel.tsx',
  'src/components/JobUsagePanel.tsx',
  'src/components/NodeCredentialsModal.tsx',
  'src/components/NodeFileBrowser.tsx',
  'src/components/NodeHostVolumesDrawer.tsx',
  'src/components/NomadClientDetailDrawer.tsx',
  'src/components/NomadConfigModals.tsx',
  'src/components/NomadWorkbench.tsx',
  'src/components/PreflightQuickFixModals.tsx',
  'src/components/SmtpSettingsTab.tsx',
  'src/components/TerminalModal.tsx',
  'src/components/UninstallClusterModal.tsx',
  'src/components/VaultKVArchiveModal.tsx',
  'src/components/VaultKVWorkbench.tsx',
  'src/components/VisualJobBuilder.tsx',
  'src/lib/opsDrawer.tsx',
  'src/lib/volumeTransfer.ts',
  'src/pages/CronPage.tsx',
  'src/pages/DashboardPage.tsx',
  'src/pages/DockerPage.tsx',
  'src/pages/InfraPage.tsx',
  'src/pages/IntegrationsPage.tsx',
  'src/pages/JobCenterPage.tsx',
  'src/pages/MigrationBackupPage.tsx',
  'src/pages/NomadPage.tsx',
  'src/pages/SettingsPage.tsx',
  'src/pages/VaultPage.tsx',
  'src/pages/WorkloadMigrationPanel.tsx',
];

const inlineApiPathMessage = 'Call an endpoint function from src/api instead of writing /api/v1/ paths here.';

// Conservative baseline: errors are limited to rules whose violations are
// real bugs (hook call order). Everything else is reported as a warning so
// it can be paid down gradually without blocking CI.
export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'scripts/**', 'test/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/api/**', 'src/lib/api.ts', ...legacyInlineApiPaths],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'Literal[value=/\\/api\\/v1\\//]', message: inlineApiPathMessage },
        { selector: 'TemplateElement[value.raw=/\\/api\\/v1\\//]', message: inlineApiPathMessage },
      ],
    },
  },
);
