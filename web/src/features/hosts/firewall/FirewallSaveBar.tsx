import { Eye } from 'lucide-react';
import { Button } from '../../../components/ui';
import { cloneConfig } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/** Draft status with discard, preview and save actions. */
export function FirewallSaveBar({ v }: { v: HostFirewallState }) {
  const { isAdmin, tr, view, setDraft, saving, previewing, isDirty, hasConflict, doSave, doPreview, anyEnabledInDraft, anyEnabledInSaved, inputTimeline, forwardTimeline } = v;
  const scheduleError = inputTimeline.error || forwardTimeline.error;
  return (
    <>
      {/* Bottom Save Bar */}
      {isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e3e8f1] bg-white px-5 py-3.5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {hasConflict && anyEnabledInDraft
              ? tr('检测到已有自定义防火墙，已禁止下发启用；清理冲突项并重新检测后可应用。', 'Custom firewall conflict detected; rollout blocked until cleared and re-inspected.')
              : isDirty
                ? tr('配置有未保存的改动。', 'You have unsaved changes.')
                : tr('当前草稿与已保存配置一致。', 'Draft matches saved configuration.')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <Button size="sm" onClick={() => view && setDraft(cloneConfig(view.config))}>
                {tr('放弃改动', 'Discard')}
              </Button>
            )}
            <Button size="sm" loading={previewing} onClick={() => void doPreview()}>
              <Eye className="h-3.5 w-3.5" />
              <span>{tr('预览生成规则', 'Preview Ruleset')}</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={(hasConflict && anyEnabledInDraft) || Boolean(scheduleError)}
              onClick={() => void doSave(false)}
            >
              <span>
                {anyEnabledInDraft
                  ? tr('保存并下发规则', 'Save & Apply Rules')
                  : anyEnabledInSaved
                    ? tr('保存并停用防火墙', 'Save & Disable Firewall')
                    : tr('保存草稿', 'Save Draft')}
              </span>
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
