import { type EditorTabMode } from '../../lib/editorIndentation';
import { Badge, Card, Select, Switch } from '../../components/UI';
import type { SettingsPageState } from './useSettingsPage';

/** Editor preferences stored in this browser. */
export function EditorPreferencesCard({ v }: { v: SettingsPageState }) {
  const { vimEnabled, editorTabMode, tab, handleVimToggle, handleTabModeChange, isFocusHighlighted, highlightClass, tr } = v;
  return (
    <Card
      title={tr('编辑器偏好（仅当前浏览器）', 'Editor Preferences (Browser Local)')}
      description={tr(
        '以下设置保存在当前浏览器的 localStorage 中，修改后立即对全站所有可编辑多行文本框生效，不会上传到服务端，也不影响其他用户或设备。',
        'Saved in this browser’s localStorage only. Changes apply immediately to all editable multiline textboxes and are not stored on the server.',
      )}
      actions={<Badge tone="blue">{tr('浏览器本地', 'Browser Local')}</Badge>}
    >
      <div className="max-w-3xl divide-y divide-slate-100 dark:divide-slate-800">
        <div
          data-setting-focus="editor-vim"
          className={`flex flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-center sm:justify-between ${isFocusHighlighted('editor-vim') ? `px-3 -mx-3 ${highlightClass('editor-vim')}` : ''}`}
        >
          <div className="space-y-1">
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {tr('多行文本框 Vim 模式', 'Vim Mode for Multiline Editors')}
            </div>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {tr(
                '开启后，全站可编辑的多行文本框与 HCL / JSON 代码编辑器将启用 Vim 键位（Normal / Insert / Visual 模式，支持 :w 触发校验或保存），并在编辑区顶部显示当前模式与快捷键速查。',
                'Enable Vim keybindings (Normal / Insert / Visual modes, :w validation/save) for all editable multiline textboxes and code editors, displaying a mode badge and shortcut help above the editor.',
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2.5 sm:pl-6">
            <Switch
              checked={vimEnabled}
              label={tr('开启多行文本框 Vim 模式', 'Enable Vim mode for multiline editors')}
              onChange={handleVimToggle}
            />
            <span className="w-14 text-xs font-medium text-slate-600 dark:text-slate-300">
              {vimEnabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
            </span>
          </div>
        </div>

        <div
          data-setting-focus="editor-tab-mode"
          className={`flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between ${isFocusHighlighted('editor-tab-mode') ? `px-3 -mx-3 ${highlightClass('editor-tab-mode')}` : ''}`}
        >
          <div className="space-y-1">
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {tr('Tab 键缩进方式', 'Tab Key Indentation')}
            </div>
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {tr(
                '设置在多行文本框与代码编辑器中按 Tab / Shift+Tab 键时插入或调整的缩进单位（支持单光标插入与多行选区整体缩进）。',
                'Choose the indentation unit inserted or adjusted when pressing Tab / Shift+Tab in multiline textboxes and code editors.',
              )}
            </p>
          </div>
          <div className="shrink-0 sm:w-48 sm:pl-6">
            <Select
              aria-label={tr('Tab 缩进方式', 'Tab indentation mode')}
              value={editorTabMode}
              onChange={(e) => handleTabModeChange(e.target.value as EditorTabMode)}
            >
              <option value="spaces-2">{tr('2 个空格（默认）', '2 spaces (default)')}</option>
              <option value="tab">{tr('Tab 字符 (\\t)', 'Tab character (\\t)')}</option>
            </Select>
          </div>
        </div>
      </div>
      <div className="mt-2 border-t border-slate-100 pt-3 text-xs text-slate-400 dark:border-slate-800">
        {tr('更改已自动保存在当前浏览器本地，无需提交保存，刷新或跨标签页均保持同步。', 'Changes are saved locally in this browser automatically and synced immediately across tabs.')}
      </div>
    </Card>
  );
}
