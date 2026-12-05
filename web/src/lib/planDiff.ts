// Nomad Plan Diff 扁平化：把嵌套的 Job / TaskGroup / Task / Object / Field 差异展开为
// 「路径 · 变更类型 · 旧值 → 新值」的行，忽略未变化（None）的字段，便于人工核对。

export interface PlanDiffRow {
  path: string;
  type: 'Added' | 'Deleted' | 'Edited' | string;
  old: string;
  new: string;
}

export interface PlanGroupUpdate {
  group: string;
  updates: Record<string, number>;
}

function walkFields(prefix: string, node: any, out: PlanDiffRow[]) {
  for (const f of node?.Fields || []) {
    if (!f || f.Type === 'None') continue;
    out.push({ path: `${prefix}${f.Name}`, type: f.Type, old: f.Old ?? '', new: f.New ?? '' });
  }
  for (const o of node?.Objects || []) {
    if (!o || o.Type === 'None') continue;
    walkFields(`${prefix}${o.Name}.`, o, out);
  }
}

export function flattenPlanDiff(diff: any): { rows: PlanDiffRow[]; groups: PlanGroupUpdate[]; jobType: string } {
  const rows: PlanDiffRow[] = [];
  const groups: PlanGroupUpdate[] = [];
  if (!diff) return { rows, groups, jobType: '' };
  walkFields('', diff, rows);
  for (const tg of diff.TaskGroups || []) {
    if (tg?.Updates && Object.keys(tg.Updates).length > 0) groups.push({ group: tg.Name, updates: tg.Updates });
    if (!tg || tg.Type === 'None') continue;
    walkFields(`${tg.Name}.`, tg, rows);
    for (const t of tg.Tasks || []) {
      if (!t || t.Type === 'None') continue;
      walkFields(`${tg.Name}.${t.Name}.`, t, rows);
    }
  }
  return { rows, groups, jobType: diff.Type || '' };
}

export function planUpdateLabel(kind: string, tr: (zh: string, en: string) => string): string {
  switch (kind) {
    case 'create':
      return tr('新建', 'create');
    case 'destroy':
      return tr('销毁', 'destroy');
    case 'in-place update':
      return tr('原地更新', 'in-place update');
    case 'create/destroy update':
      return tr('替换（新建并销毁）', 'replace');
    case 'migrate':
      return tr('迁移', 'migrate');
    case 'canary':
      return tr('金丝雀', 'canary');
    case 'ignore':
      return tr('无需变更', 'unchanged');
    case 'stop':
      return tr('停止', 'stop');
    default:
      return kind;
  }
}
