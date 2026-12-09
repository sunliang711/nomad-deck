import { Plus, RefreshCw, Shield } from 'lucide-react';
import { Button, ErrorAlert, PageHeader, PasswordConfirmModal } from '../../components/ui';
import { useCronPage } from './useCronPage';
import { CronEditDrawer } from './CronEditDrawer';
import { CronJobTable } from './CronJobTable';
import { CronRunsDrawer } from './CronRunsDrawer';
import { SafeKeepTargetsModal } from './SafeKeepTargetsModal';

/** Scheduled tasks: built-in maintenance jobs and custom tasks. */
export function CronPage() {
  const v = useCronPage();
  const { jobs, err, setErr, pwAction, setPwAction, load, openCreateDrawer, openDrConfig, isAdmin, tr } = v;

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr('定时任务', 'Cron Jobs')}
        subtitle={tr('管理内置与自定义定时任务的启用状态、执行计划与任务参数，支持立即手动触发并查看执行历史。', 'Manage enabled state, schedules, and parameters for built-in and custom cron jobs, with manual triggers and run history.')}
        actions={
          <>
            <Button onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <>
                <Button onClick={openDrConfig}>
                  <Shield className="h-4 w-4" />
                  <span>{tr('配置 SafeKeep', 'Configure SafeKeep')}</span>
                </Button>
                <Button variant="primary" onClick={openCreateDrawer}>
                  <Plus className="h-4 w-4" />
                  <span>{tr('新建自定义任务', 'New Custom Job')}</span>
                </Button>
              </>
            )}
          </>
        }
      />

      <ErrorAlert message={err} onClose={() => setErr('')} />

      <CronJobTable v={v} />

      <CronEditDrawer v={v} />

      <CronRunsDrawer v={v} />

      <SafeKeepTargetsModal v={v} />

      <PasswordConfirmModal
        open={Boolean(pwAction)}
        title={pwAction?.title || ''}
        onClose={() => setPwAction(null)}
        onConfirm={async (pw) => {
          if (pwAction) await pwAction.run(pw);
        }}
      />
    </div>
  );
}
