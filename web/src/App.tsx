import { lazy } from 'react';
import { DeferredContent } from './components/DeferredContent';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { useI18n } from './lib/i18n';
import { OpsDrawerProvider } from './lib/opsDrawer';
import { JobComposerProvider } from './lib/jobComposer';
import { HostTerminalProvider } from './lib/hostTerminals';
import { MinimizedDockProvider } from './components/MinimizedDock';
import { Layout } from './components/Layout';
import { LoadingState } from './components/ui';
import { LoginPage, SessionExpiredModal } from './pages/LoginPage';
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })));
const DockerPage = lazy(() => import('./features/docker/DockerPage').then((module) => ({ default: module.DockerPage })));
const InfraPage = lazy(() => import('./features/hosts/InfraPage').then((module) => ({ default: module.InfraPage })));
const NomadPage = lazy(() => import('./features/nomad/NomadPage').then((module) => ({ default: module.NomadPage })));
const VaultPage = lazy(() => import('./features/vault/VaultPage').then((module) => ({ default: module.VaultPage })));
const ConsulPage = lazy(() => import('./features/consul/ConsulPage').then((module) => ({ default: module.ConsulPage })));
const IntegrationsPage = lazy(() => import('./features/integrations/IntegrationsPage').then((module) => ({ default: module.IntegrationsPage })));
const JobCenterPage = lazy(() => import('./features/jobs/JobCenterPage').then((module) => ({ default: module.JobCenterPage })));
const CronPage = lazy(() => import('./features/cron/CronPage').then((module) => ({ default: module.CronPage })));
const AuditPage = lazy(() => import('./pages/AuditPage').then((module) => ({ default: module.AuditPage })));
const MigrationBackupPage = lazy(() => import('./pages/MigrationBackupPage').then((module) => ({ default: module.MigrationBackupPage })));
const SettingsPage = lazy(() => import('./features/settings/SettingsPage').then((module) => ({ default: module.SettingsPage })));
const AccountsPage = lazy(() => import('./pages/AccountsPage').then((module) => ({ default: module.AccountsPage })));
const VersionPage = lazy(() => import('./pages/VersionPage').then((module) => ({ default: module.VersionPage })));

function AppRoutes() {
  const { loading, authenticated, sessionExpired } = useAuth();
  const { tr } = useI18n();
  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center bg-[#f5f7fb] dark:bg-[#0b1120]">
        <LoadingState label={tr('正在加载 NomadDeck 控制面...', 'Loading NomadDeck Control Plane...')} />
      </div>
    );
  }
  if (!authenticated) {
    return <LoginPage />;
  }
  return (
    <OpsDrawerProvider>
      <MinimizedDockProvider>
      <JobComposerProvider>
      <HostTerminalProvider>
      <Layout>
        <DeferredContent>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/infra" element={<InfraPage />} />
          <Route path="/infra/hosts/:nodeId" element={<InfraPage />} />
          <Route path="/docker" element={<DockerPage />} />
          <Route path="/docker/hosts/:nodeId" element={<DockerPage />} />
          <Route path="/nomad" element={<NomadPage />} />
          <Route path="/vault" element={<VaultPage />} />
          <Route path="/consul" element={<ConsulPage />} />
          <Route path="/integrations" element={<IntegrationsPage />} />
          <Route path="/jobs" element={<JobCenterPage />} />
          <Route path="/operations" element={<Navigate to="/audit" replace />} />
          <Route path="/cron" element={<CronPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/migration-backup" element={<MigrationBackupPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/version" element={<VersionPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </DeferredContent>
      </Layout>
      {sessionExpired && <SessionExpiredModal />}
      </HostTerminalProvider>
      </JobComposerProvider>
      </MinimizedDockProvider>
    </OpsDrawerProvider>
  );
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
