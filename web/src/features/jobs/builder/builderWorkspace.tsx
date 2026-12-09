import { Check, Copy } from 'lucide-react';
import { copyText } from '../../../lib/clipboard';
import { bodyAt, nodeAt, type BuilderDiagnostic, type HCLDocument, type NodePath } from '../../../lib/hclBuilder';
import { addGroupService, addServiceCheck, addTaskVolumeMount, declareAndBindTaskPort, declareAndMountTaskVolume, findChildBlock, getAttrExpr, getAttrNode, listChildBlocks, listGroupPorts, parseLiteralString, parseLiteralStringList } from '../../../lib/hclVisualModel';
import { Button, SectionTabs } from '../../../components/ui';
import { type QuickAddValue } from './BuilderQuickAddDialog';
import { samePath, type FormSection } from './builderConstants';
import { type ReadyBuilderState } from './builderContext';

/**
 * Helpers shared by the builder's form and tree views once the document is
 * loaded: selection and navigation, quick add, diagnostics and section tabs.
 */
export function createBuilderWorkspace(s: ReadyBuilderState) {
  const { document, setViewMode, groupSection, setGroupSection, taskSection, setTaskSection, quickAdd, setQuickAdd, selected, setSelected, error, setError, liveHcl, filter, options, toast, docRef, formPanelRef, treePanelRef, commit, jobPath, source, readOnly, tr } = s;
  const jumpToTreePath = (path: NodePath) => {
    setSelected(path);
    setViewMode('tree');
  };

  const selectInForm = (path: NodePath, section?: FormSection) => {
    if (section && nodeAt(document, path)?.name === 'group') setGroupSection(section);
    if (section && nodeAt(document, path)?.name === 'task') setTaskSection(section);
    setSelected(path);
    setViewMode('form');
    window.requestAnimationFrame(() => {
      const el = formPanelRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.top < 72 || rect.top > window.innerHeight - 120) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  // Determine the active form entity (Variable, Job, Group, or Task). If user had a deep AST node selected,
  // resolve its nearest Variable / Task -> Group -> Job ancestor for Form mode.
  const resolveFormTarget = (): { kind: 'job' | 'group' | 'task' | 'variable' | 'none'; path: NodePath; groupPath?: NodePath } => {
    if (!jobPath) return { kind: 'none', path: [] };
    for (let len = selected.length; len >= 1; len--) {
      const sub = selected.slice(0, len);
      const n = nodeAt(document, sub);
      if (n?.kind === 'block') {
        if (n.name === 'variable') return { kind: 'variable', path: sub };
        if (n.name === 'task') return { kind: 'task', path: sub, groupPath: sub.slice(0, -1) };
        if (n.name === 'group') return { kind: 'group', path: sub };
        if (n.name === 'job') return { kind: 'job', path: sub };
      }
    }
    return { kind: 'job', path: jobPath };
  };

  const formTarget = resolveFormTarget();
  const renderFormSections = (kind: 'group' | 'task') => {
    const options: Array<{ id: FormSection; label: string }> = [
      { id: 'base', label: tr('基础', 'Basics') },
      { id: 'network', label: tr('网络与服务', 'Networking & Services') },
      { id: 'storage', label: tr('存储', 'Storage') },
      ...(kind === 'task' ? [{ id: 'secrets' as const, label: tr('环境与模板', 'Environment & Templates') }] : []),
      { id: 'advanced', label: tr('高级设置', 'Advanced') },
    ];
    return (
      <SectionTabs
        variant="underline"
        tabs={options}
        active={kind === 'group' ? groupSection : taskSection}
        onChange={(id) => {
          const section = options.find((option) => option.id === id)?.id;
          if (section) (kind === 'group' ? setGroupSection : setTaskSection)(section);
        }}
      />
    );
  };

  const copyPreviewButton = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        void copyText(liveHcl)
          .then(() => toast.success(tr('已复制实时 HCL', 'Live HCL copied')))
          .catch((ex) => toast.error(ex.message))
      }
    >
      <Copy className="h-3.5 w-3.5" />
      <span>{tr('复制', 'Copy')}</span>
    </Button>
  );

  const openServiceForm = (path: NodePath, groupPath: NodePath, name: string) => {
    const tasks = listChildBlocks(document, groupPath, 'task');
    const candidate = samePath(path, groupPath) ? (tasks.length === 1 ? tasks[0].path : undefined) : path;
    const ports = listGroupPorts(document, groupPath).map((port) => port.label);
    let bindTaskPath: NodePath | undefined;
    if (candidate && parseLiteralString(getAttrExpr(document, candidate, 'driver')) === 'docker' && !ports.length) {
      const config = findChildBlock(document, candidate, 'config');
      const expression = getAttrNode(config?.node.body, 'ports')?.expression;
      if (expression === undefined || parseLiteralStringList(expression) !== undefined) bindTaskPath = candidate;
    }
    setQuickAdd({ form: { kind: 'service', name, ports, canDeclarePort: Boolean(bindTaskPath) }, path, groupPath, bindTaskPath });
  };

  const saveQuickAdd = (value: QuickAddValue) => {
    if (!quickAdd || readOnly || !docRef.current) return;
    const { path, groupPath, bindTaskPath } = quickAdd;
    const current = docRef.current;
    let next: HCLDocument;
    if (value.kind === 'port') {
      next = declareAndBindTaskPort(current, groupPath, path, value.label, value.destination);
    } else if (value.kind === 'volume') {
      next = value.source
        ? declareAndMountTaskVolume(current, groupPath, path, value, value.destination)
        : addTaskVolumeMount(current, path, { volume: value.name, destination: value.destination, readOnly: value.readOnly });
    } else {
      let draft = current;
      if (value.newPort && bindTaskPath) {
        draft = declareAndBindTaskPort(current, groupPath, bindTaskPath, value.newPort.label, value.newPort.destination);
        if (draft === current) {
          setError(tr('无法声明并绑定服务端口。请检查任务组端口配置。', 'Could not declare and bind the service port. Check the group port configuration.'));
          setQuickAdd(null);
          return;
        }
      }
      const serviceIndex = bodyAt(draft, path).nodes.length;
      next = addGroupService(draft, path, value);
      if (value.check) {
        next = addServiceCheck(next, [...path, serviceIndex], {
          type: value.check,
          path: value.path,
          addressMode: value.checkAddressMode,
        });
      }
    }
    setQuickAdd(null);
    if (next === current) {
      setError(tr('无法应用。请检查任务组中的名称冲突或 HCL 表达式。', 'Could not apply. Check for name conflicts or HCL expressions in the group.'));
      return;
    }
    commit(next, path);
  };

  const revealDiagnostic = (issue: BuilderDiagnostic) => {
    let path = issue.path || [];
    while (path.length && !nodeAt(document, path)) path = path.slice(0, -1);
    if (path.length === 1 && nodeAt(document, path)?.name === 'variable') {
      selectInForm(path);
      return;
    }
    const field = nodeAt(document, path)?.name;
    for (let depth = path.length - 1; depth > 0; depth--) {
      const owner = path.slice(0, depth);
      if (nodeAt(document, owner)?.name !== 'task') continue;
      const block = nodeAt(document, path.slice(0, depth + 1))?.name;
      if (block === 'config' && (field === 'image' || issue.message.endsWith(' image'))) {
        selectInForm(owner, 'base');
        window.requestAnimationFrame(() => formPanelRef.current?.querySelector<HTMLElement>('[data-builder-field="image"]')?.focus());
        return;
      }
      break;
    }
    jumpToTreePath(path);
    window.requestAnimationFrame(() => {
      const inspector = treePanelRef.current;
      const element = inspector?.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
      (element || inspector)?.focus();
    });
  };
  const topLevelExtras = document.nodes
    .map((n, i) => ({ n, path: [i] as NodePath }))
    .filter(({ n }) => !(n.kind === 'block' && (n.name === 'job' || n.name === 'variable')));

  return { jumpToTreePath, selectInForm, resolveFormTarget, formTarget, renderFormSections, copyPreviewButton, openServiceForm, saveQuickAdd, revealDiagnostic, topLevelExtras };
}

export type BuilderWorkspace = ReturnType<typeof createBuilderWorkspace>;
