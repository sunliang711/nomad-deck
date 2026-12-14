import { RefreshCw } from 'lucide-react';
import { rotateMasterKey } from '../../api/settings.ts';
import { SmtpSettingsTab } from './SmtpSettingsTab';
import { ReleaseCacheTab } from './ReleaseCacheTab';
import { Button, ErrorAlert, LoadingState, PageHeader, PasswordConfirmModal } from '../../components/ui';
import { useSettingsPage } from './useSettingsPage';
import { EditorPreferencesCard } from './EditorPreferencesCard';
import { MasterKeyCard } from './MasterKeyCard';
import { OriginSecurityCard } from './OriginSecurityCard';
import { ProxySettingsCard } from './ProxySettingsCard';
import { SettingsGroupCard } from './SettingsGroupCard';
import { SettingsSearchBar } from './SettingsSearchBar';
import { SettingsTabs } from './SettingsTabs';

/** System settings: defaults, releases, clusters, proxy, notifications, cache, editor and security. */
export function SettingsPage() {
  const v = useSettingsPage();
  const { highlightedFocusId, loading, savingSMTP, settings, smtp, setSmtp, proxy, showRotatePw, setShowRotatePw, err, setErr, toast, tab, load, smtpDirty, saveSMTP, settingsFilter, highlightClass, isAdmin, tr } = v;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('系统设置', 'Settings')}
        subtitle={tr('全局调度参数、官方发行版下载源、下载代理、编辑器偏好与数据库主密钥轮换', 'Global scheduling parameters, release mirrors, download proxy, editor preferences, and database master key rotation')}
        actions={
          <Button onClick={() => void load()} loading={loading}>
            {!loading && <RefreshCw className="h-4 w-4" />}
            <span>{tr('刷新', 'Refresh')}</span>
          </Button>
        }
      />

      <SettingsSearchBar v={v} />

      <SettingsTabs v={v} />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      {tab === 'cache' ? (
        <div className={highlightClass('cache-overview')}>
          <ReleaseCacheTab />
        </div>
      ) : tab === 'editor' ? (
        <EditorPreferencesCard v={v} />
      ) : loading ? (
        <LoadingState label={tr('正在加载系统设置...', 'Loading settings...')} />
      ) : (
        <>
          <SettingsGroupCard v={v} />

          <ProxySettingsCard v={v} />

          {tab === 'notifications' && (
            <SmtpSettingsTab
              isAdmin={isAdmin}
              smtp={smtp}
              dirty={smtpDirty}
              saving={savingSMTP}
              highlightedFocusId={highlightedFocusId}
              matchedFocusIds={settingsFilter.active ? settingsFilter.matchedFocusIds : undefined}
              onChange={setSmtp}
              onSave={saveSMTP}
            />
          )}

          <OriginSecurityCard v={v} />

          <MasterKeyCard v={v} />
        </>
      )}

      <PasswordConfirmModal
        open={showRotatePw}
        title={tr('发起主密钥在线轮换', 'Confirm Master Key Rotation')}
        onClose={() => setShowRotatePw(false)}
        onConfirm={async (pw) => {
          await rotateMasterKey(pw);
          toast.success(tr('主密钥轮换已启动，请刷新查看进度', 'Master key rotation started; refresh to view progress'));
          await load();
        }}
      />
    </div>
  );
}
