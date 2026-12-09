import { createPortal } from 'react-dom';
import type { HostRecord, InfraPageState } from './useInfraPage';

/** More-actions menu of one host row, rendered into the page body. */
export function HostRowMenu({ v, n }: { v: InfraPageState; n: HostRecord }) {
  const { tr, setPwResetNode, resettingMidId, openMenu, setOpenMenu, openEditNode, openPushModal, resetNodeMachineID, openDocker, handleDeleteNode, refreshNodeMetrics } = v;
  return (
    <>
                            {openMenu && openMenu.id === n.id && createPortal(
                              <div
                                role="menu"
                                onClick={(e) => e.stopPropagation()}
                                style={{ top: openMenu.top, right: openMenu.right }}
                                className="fixed z-50 flex w-44 flex-col gap-0.5 rounded-xl border border-slate-200 bg-white p-1.5 text-left shadow-xl dark:border-slate-700 dark:bg-slate-900"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenu(null); void openDocker(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('Docker 管理', 'Manage Docker')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenu(null); openEditNode(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('编辑主机', 'Edit Host')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenu(null); void refreshNodeMetrics(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('采集实时负载', 'Refresh Metrics')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenu(null); openPushModal(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('推送 SSH 公钥', 'Push SSH Key')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => { setOpenMenu(null); setPwResetNode(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('重置主机指纹', 'Reset Fingerprint')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={Boolean(n.is_control_plane_host) || resettingMidId === n.id}
                                  title={n.is_control_plane_host ? tr('控制面同机不支持通过页面重置', 'Cannot reset on control-plane host') : undefined}
                                  onClick={() => { setOpenMenu(null); void resetNodeMachineID(n); }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  {tr('重新生成节点 ID', 'Regenerate Machine ID')}
                                </button>
                                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setOpenMenu(null);
                                    void handleDeleteNode(n);
                                  }}
                                  className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                                >
                                  {tr('删除主机', 'Delete Host')}
                                </button>
                              </div>,
                              document.body
                            )}
    </>
  );
}
