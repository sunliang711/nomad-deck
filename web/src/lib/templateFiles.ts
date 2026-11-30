import type { HCLDocument, NodePath } from './hclBuilder.ts';
import {
  addTaskTemplateBlock,
  findChildBlock,
  getAttrExpr,
  listChildBlocks,
  parseLiteralString,
  parseLiteralStringList,
  removeNodeAtPath,
  setTaskConfigAttr,
  updateTaskTemplateBlock,
} from './hclVisualModel.ts';
import { trText } from './locale.ts';

export interface TemplateFileEntry {
  path: NodePath;
  index: number;
  destination?: string;
}

interface TemplateFileGroup {
  directory: string | undefined;
  files: TemplateFileEntry[];
}

export interface TemplateFileDirectory extends TemplateFileGroup {
  children: TemplateFileDirectory[];
}

function compareDirectories(left: TemplateFileGroup, right: TemplateFileGroup): number {
  if (left.directory === right.directory) return 0;
  if (left.directory === undefined) return 1;
  if (right.directory === undefined) return -1;
  return left.directory.localeCompare(right.directory);
}

export function templateFileGroups(doc: HCLDocument, taskPath: NodePath): TemplateFileGroup[] {
  const groups = new Map<string | undefined, TemplateFileEntry[]>();
  listChildBlocks(doc, taskPath, 'template').forEach((tpl, index) => {
    const destination = parseLiteralString(getAttrExpr(doc, tpl.path, 'destination'));
    const directory = destination && !/\$\{|%\{/.test(destination)
      ? destination.includes('/') ? destination.slice(0, destination.lastIndexOf('/')) : '.'
      : undefined;
    const files = groups.get(directory) || [];
    files.push({ path: tpl.path, index, destination });
    groups.set(directory, files);
  });
  return [...groups].map(([directory, files]) => ({ directory, files }))
    .sort(compareDirectories);
}

export function templateFileTree(groups: TemplateFileGroup[]) {
  const roots: TemplateFileDirectory[] = [];
  const directories = new Map<string | undefined, TemplateFileDirectory>();
  const ensureDirectory = (path: string | undefined): TemplateFileDirectory => {
    const existing = directories.get(path);
    if (existing) return existing;

    const directory: TemplateFileDirectory = { directory: path, files: [], children: [] };
    const lastSlash = path?.lastIndexOf('/') ?? -1;
    const siblings = path !== undefined && lastSlash >= 0
      ? ensureDirectory(path.slice(0, lastSlash)).children
      : roots;
    siblings.push(directory);
    directories.set(path, directory);
    return directory;
  };
  for (const group of groups) {
    ensureDirectory(group.directory).files = group.files;
  }
  roots.sort(compareDirectories);
  for (const directory of directories.values()) directory.children.sort(compareDirectories);
  return { roots, directories };
}

export function addTemplateDirectory(doc: HCLDocument, taskPath: NodePath, parent: string, name: string, filename: string): HCLDocument {
  const folder = name.trim();
  if (!folder || folder === '.' || folder === '..' || /[\\/:\r\n]|\$\{|%\{/.test(folder)) {
    throw new Error(trText('请输入单个目录名，不能包含路径分隔符或路径表达式。', 'Enter a single folder name without path separators or expressions.'));
  }
  const directory = parent === '.' ? folder : `${parent}/${folder}`;
  const groups = templateFileGroups(doc, taskPath);
  if (templateFileTree(groups).directories.has(directory)) {
    throw new Error(trText('此目录已存在。', 'This directory already exists.'));
  }
  if (groups.some((group) => group.files.some((file) => file.destination === directory))) {
    throw new Error(trText('同一路径已有模板文件，请换一个目录名。', 'A template file already uses this path. Choose another folder name.'));
  }
  return addTemplateFileInDirectory(doc, taskPath, directory, filename);
}

export function addTemplateFileInDirectory(doc: HCLDocument, taskPath: NodePath, directory: string, filename: string): HCLDocument {
  const name = filename.trim();
  const parent = directory.trim();
  if (!parent || !name || /[\\/:\r\n]/.test(name) || name === '.' || name === '..' || /\$\{|%\{|\\/.test(parent + name)) {
    throw new Error(trText('请填写静态目录和单个文件名，文件名不能包含路径分隔符。', 'Enter a static directory and a single filename without path separators.'));
  }
  const destination = parent === '.' ? name : `${parent.replace(/\/$/, '')}/${name}`;
  const next = addTaskTemplateBlock(doc, taskPath, { destination });
  const template = listChildBlocks(next, taskPath, 'template').at(-1)!;
  // 复用路径与重名校验，目录中的新文件直接使用已有目录挂载。
  return saveTemplateFile(next, taskPath, template.path, { destination });
}

interface BindMount {
  index: number;
  source: string;
  target: string;
  options: string;
}

function taskMounts(doc: HCLDocument, taskPath: NodePath) {
  const config = findChildBlock(doc, taskPath, 'config');
  const expression = config ? getAttrExpr(doc, config.path, 'volumes') : undefined;
  const values = expression === undefined ? [] : parseLiteralStringList(expression);
  const mounts: BindMount[] = (values || []).map((value, index) => {
    const [source, target, options = ''] = value.split(':');
    return { index, source, target, options };
  });
  return { expression, values, mounts };
}

export function nomadTemplatePath(destination: string | undefined) {
  if (!destination || !/^(local|secrets|alloc)\//.test(destination) || /[$%{}\\:\r\n]/.test(destination)
    || destination.split('/').some((part) => !part || part === '.' || part === '..')) return '';
  return `/${destination}`;
}

function normalizeRelativePath(value: string) {
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function normalizeAbsolutePath(value: string) {
  const normalized = normalizeRelativePath(value);
  return `/${normalized}`;
}

export function templateFileMount(doc: HCLDocument, taskPath: NodePath, templatePath: NodePath) {
  const destination = parseLiteralString(getAttrExpr(doc, templatePath, 'destination'));
  const normalizedDest = destination && !destination.startsWith('/') ? normalizeRelativePath(destination) : '';
  const { values, mounts } = taskMounts(doc, taskPath);
  const direct = normalizedDest
    ? mounts.filter((mount) => mount.source && !mount.source.startsWith('/') && normalizeRelativePath(mount.source) === normalizedDest)
    : [];
  const inherited = normalizedDest
    ? mounts
        .filter((mount) => mount.source && !mount.source.startsWith('/') && mount.target?.startsWith('/'))
        .map((mount) => ({ mount, prefix: normalizeRelativePath(mount.source) }))
        .filter(({ prefix }) => prefix === '' || normalizedDest.startsWith(`${prefix}/`))
        .sort((a, b) => b.prefix.length - a.prefix.length)[0]
    : undefined;
  const mount = direct[0] || inherited?.mount;
  const shared = listChildBlocks(doc, taskPath, 'template').filter((tpl) => parseLiteralString(getAttrExpr(doc, tpl.path, 'destination')) === destination).length > 1;
  const target = mount && mount.target
    ? direct.length
      ? (mount.target.startsWith('/') ? normalizeAbsolutePath(mount.target) : mount.target)
      : normalizeAbsolutePath(`${mount.target}/${inherited!.prefix ? normalizedDest.slice(inherited!.prefix.length + 1) : normalizedDest}`)
    : '';
  return {
    editable: values !== undefined && values.every((value) => {
      const parts = value.split(':');
      return parts.length >= 2 && parts.length <= 3 && Boolean(parts[0]) && parts[1].startsWith('/') && !/\$\{|%\{/.test(value);
    }) && !shared && direct.length <= 1 && (!direct[0] || Boolean(direct[0].target)),
    inherited: direct.length === 0 && Boolean(inherited),
    target,
    // 自动目录与额外挂载分别记录，避免编辑路径时意外新增 volumes。
    automaticTarget: nomadTemplatePath(destination),
    readOnly: mount?.options.split(',').includes('ro') ?? true,
    mount,
  };
}

// 只替换挂载字符串及必要的逗号，保留列表内已有注释、换行和其它条目。
function editMountExpression(expression: string | undefined, index: number | undefined, value: string | null): string {
  if (expression === undefined) return value === null ? '[]' : JSON.stringify([value]);
  const tokens: { start: number; end: number }[] = [];
  const commas: number[] = [];
  let close = expression.length - 1;
  for (let offset = 0; offset < expression.length;) {
    if (expression[offset] === '#' || expression.startsWith('//', offset)) {
      const end = expression.indexOf('\n', offset);
      offset = end < 0 ? expression.length : end + 1;
    } else if (expression.startsWith('/*', offset)) {
      offset = expression.indexOf('*/', offset + 2) + 2;
    } else if (expression[offset] === '"') {
      const token = expression.slice(offset).match(/^"(?:[^"\\\r\n]|\\.)*"/)![0];
      tokens.push({ start: offset, end: offset + token.length });
      offset += token.length;
    } else {
      if (expression[offset] === ',') commas.push(offset);
      if (expression[offset] === ']') close = offset;
      offset++;
    }
  }
  const token = index === undefined ? undefined : tokens[index];
  if (token) {
    if (value !== null) return expression.slice(0, token.start) + JSON.stringify(value) + expression.slice(token.end);
    const comma = commas.find((position) => position >= token.end && position < (tokens[index! + 1]?.start ?? close))
      ?? commas.filter((position) => position < token.start).at(-1);
    const ranges = [{ start: token.start, end: token.end }, ...(comma === undefined ? [] : [{ start: comma, end: comma + 1 }])];
    return ranges.sort((a, b) => b.start - a.start).reduce((text, range) => text.slice(0, range.start) + text.slice(range.end), expression);
  }
  if (value === null) return expression;
  const trailingComma = tokens.length > 0 && commas.some((position) => position >= tokens.at(-1)!.end);
  // 逗号放在最后一个字符串后，避免被列表末尾的行注释吞掉。
  let prefix = expression.slice(0, close);
  if (tokens.length && !trailingComma) {
    const end = tokens.at(-1)!.end;
    prefix = prefix.slice(0, end) + ',' + prefix.slice(end);
  }
  return `${prefix} ${JSON.stringify(value)}${trailingComma ? ',' : ''}${expression.slice(close)}`;
}

function overlaps(left: string, right: string) {
  const a = left.replace(/\/$/, '');
  const b = right.replace(/\/$/, '');
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function saveTemplateFile(
  doc: HCLDocument,
  taskPath: NodePath,
  templatePath: NodePath,
  options: { destination: string; containerPath?: string; readOnly?: boolean },
): HCLDocument {
  const destination = options.destination.trim();
  if (!destination || destination.startsWith('/') || destination.split('/').some((part) => part === '..' || part === '.') || /[:\r\n]/.test(destination)) {
    throw new Error(trText('渲染路径必须是非空相对路径，且不能包含冒号或目录跳转。', 'Use a nonempty relative destination without colons or directory traversal.'));
  }
  if (listChildBlocks(doc, taskPath, 'template').some((tpl) => tpl.path.join('.') !== templatePath.join('.') && parseLiteralString(getAttrExpr(doc, tpl.path, 'destination')) === destination)) {
    throw new Error(trText('已有模板使用这个渲染路径，请换一个路径。', 'Another template already uses this destination.'));
  }
  const current = templateFileMount(doc, taskPath, templatePath);
  const target = options.containerPath?.trim();
  if (!current.editable && destination !== parseLiteralString(getAttrExpr(doc, templatePath, 'destination'))) {
    throw new Error(trText('挂载关系无法安全解析，请在结构树中同时调整模板路径与挂载。', 'Edit the template destination and unresolved mount together in the AST tree.'));
  }
  if (target !== undefined && (!current.editable || current.inherited)) {
    throw new Error(trText('该挂载由目录或原生表达式管理，请在存储中编辑。', 'Edit this directory or expression-based mount in Storage.'));
  }
  const inheritedPrefix = current.mount ? normalizeRelativePath(current.mount.source) : '';
  if (current.inherited && current.mount && inheritedPrefix && !normalizeRelativePath(destination).startsWith(`${inheritedPrefix}/`)) {
    throw new Error(trText('新路径必须保留在已挂载的目录内；更换目录请先修改存储挂载。', 'Keep the destination inside the mounted directory, or update Storage first.'));
  }
  let next = doc;
  if (target !== undefined) {
    if (parseLiteralString(getAttrExpr(doc, taskPath, 'driver')) !== 'docker') {
      throw new Error(trText('容器路径联动仅适用于 Docker Task。', 'Container mount linking requires a Docker task.'));
    }
    if (target && (!target.startsWith('/') || /[:\r\n]/.test(target) || target.split('/').some((part) => part === '..' || part === '.') || /\$\{|%\{/.test(destination + target))) {
      throw new Error(trText('容器路径必须是静态绝对路径，且不能包含冒号或目录跳转。', 'Use a static absolute container path without colons or directory traversal.'));
    }
    const { expression, mounts } = taskMounts(doc, taskPath);
    const config = findChildBlock(doc, taskPath, 'config');
    const otherTargets = [
      ...mounts.filter((mount) => mount.index !== current.mount?.index).map((mount) => mount.target),
      ...listChildBlocks(doc, taskPath, 'volume_mount').map((block) => parseLiteralString(getAttrExpr(doc, block.path, 'destination'))),
      ...(config ? listChildBlocks(doc, config.path, 'mount').map((block) => parseLiteralString(getAttrExpr(doc, block.path, 'target'))) : []),
    ];
    if (target && otherTargets.some((other) => other && overlaps(other, target))) {
      throw new Error(trText('容器路径与其它挂载重叠，请换一个路径。', 'This container path overlaps another mount.'));
    }
    const flags = (current.mount?.options.split(',') || []).filter((flag) => flag && flag !== 'ro' && flag !== 'rw');
    if (options.readOnly !== false) flags.unshift('ro');
    const value = target ? `${destination}:${target}${flags.length ? `:${flags.join(',')}` : ''}` : null;
    if (value !== null || current.mount) {
      next = setTaskConfigAttr(doc, taskPath, 'volumes', editMountExpression(expression, current.mount?.index, value));
    }
  }
  // 添加 config 可能改变节点位置，按模板序号重新定位目标，避免误改其它节点。
  const nextTemplate = listChildBlocks(next, taskPath, 'template')[listChildBlocks(doc, taskPath, 'template').findIndex((tpl) => tpl.path.join('.') === templatePath.join('.'))];
  return updateTaskTemplateBlock(next, nextTemplate.path, { destination });
}

export function removeTemplateFile(doc: HCLDocument, taskPath: NodePath, templatePath: NodePath): HCLDocument {
  const current = templateFileMount(doc, taskPath, templatePath);
  const destination = parseLiteralString(getAttrExpr(doc, templatePath, 'destination'));
  const shared = listChildBlocks(doc, taskPath, 'template').filter((tpl) => parseLiteralString(getAttrExpr(doc, tpl.path, 'destination')) === destination).length > 1;
  // 目录挂载可能被其它模板使用，只清理唯一文件的直接挂载。
  if (current.editable && !current.inherited && current.mount && !shared) {
    const { expression } = taskMounts(doc, taskPath);
    const next = setTaskConfigAttr(doc, taskPath, 'volumes', editMountExpression(expression, current.mount.index, null));
    return removeNodeAtPath(next, templatePath);
  }
  return removeNodeAtPath(doc, templatePath);
}
