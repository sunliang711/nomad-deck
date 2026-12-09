import { deleteNomadVariable, revealNomadVariable } from '../../api/nomad.ts';
import { Button, Card, EmptyState, TermLabel } from '../../components/ui';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Nomad variables. */
export function WorkbenchVariables({ w }: { w: NomadWorkbenchState }) {
  const { subTab, namespace, variables, setVarEdit, setErr, toast, askConfirm, loadInfraViews, filteredVariables, clusterId, isAdmin, tr } = w;
  return (
    <>
          {subTab === 'variables' && (
            <Card
              title={<TermLabel term="Nomad Variables" tip={tr('路径隔离的机密变量（按 CAS ModifyIndex 控制并发写冲突），可在 Job template 中注入。', 'Path-scoped secret variables with CAS optimistic locking, injectable into Job templates.')} />}
              actions={
                isAdmin && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setVarEdit({ namespace: namespace === '*' ? 'default' : namespace, path: '', items: '{}' })}
                  >
                    {tr('新建 Variable', 'New Variable')}
                  </Button>
                )
              }
            >
              {filteredVariables.length === 0 ? (
                <EmptyState title={tr('暂无 Nomad Variables', 'No Nomad Variables')} description={tr('适用于轻量化配置存储；跨集群或高敏密钥推荐使用 Vault 联动。', 'Lightweight config storage; use Vault integration for cross-cluster or high-sensitivity secrets.')} />
              ) : (
                <div className="space-y-2 text-xs">
                  {filteredVariables.map((v) => (
                    <div
                      key={`${v.namespace}:${v.path}`}
                      className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                    >
                      <span className="font-mono">
                        {v.namespace} / {v.path}
                      </span>
                      {isAdmin && (
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            onClick={() =>
                              void revealNomadVariable(clusterId, v.path, v.namespace)
                                .then((r) =>
                                  setVarEdit({
                                    namespace: r.variable?.namespace || v.namespace,
                                    path: r.variable?.path || v.path,
                                    items: JSON.stringify(r.variable?.items || {}, null, 2),
                                    modifyIndex: r.variable?.modify_index,
                                  }),
                                )
                                .catch((ex) => setErr(ex.message))
                            }
                          >
                            {tr('查看原文 / 编辑', 'Reveal / Edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger-outline"
                            onClick={() =>
                              void askConfirm(tr(`确定要删除变量「${v.namespace} / ${v.path}」吗？`, `Delete variable "${v.namespace} / ${v.path}"?`), {
                                title: tr('删除 Variable', 'Delete Variable'),
                                confirmText: tr('确认删除', 'Delete'),
                                danger: true,
                              })
                                .then((ok) =>
                                  ok
                                    ? deleteNomadVariable(clusterId, v.path, v.namespace, v.modify_index).then(() => {
                                        toast.success(tr('Variable 已删除', 'Variable deleted'));
                                        return loadInfraViews('variables');
                                      })
                                    : undefined,
                                )
                                .catch((ex) => setErr(ex.message))
                            }
                          >
                            {tr('删除', 'Delete')}
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
    </>
  );
}
