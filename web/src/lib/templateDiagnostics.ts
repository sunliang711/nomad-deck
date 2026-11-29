import type { HCLDocument, NodePath } from './hclBuilder.ts';
import { findChildBlock, getAttrExpr, listChildBlocks, parseLiteralBool, parseLiteralString, parseLiteralStringList, unwrapHeredocOrString } from './hclVisualModel.ts';
import { trText } from './locale.ts';

interface FileInfo {
  path: NodePath;
  destination: string;
  targets: string[];
  entryTargets: string[];
  mounted: boolean;
  content: ReturnType<typeof unwrapHeredocOrString>;
}

export interface TemplateDiagnostic {
  code: 'mount' | 'unreferenced' | 'unknown';
  destination: string;
  detail: string;
}

const dynamic = (value: string) => /\$|%\{|\{\{|\}\}|\\/.test(value);
const normalize = (value: string) => {
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
};
const directory = (value: string) => value.slice(0, value.lastIndexOf('/'));

function filesAndMounts(doc: HCLDocument, taskPath: NodePath, volumes?: string[]) {
  const config = findChildBlock(doc, taskPath, 'config');
  const expression = config ? getAttrExpr(doc, config.path, 'volumes') : undefined;
  const values = volumes ?? (expression === undefined ? [] : parseLiteralStringList(expression));
  const known = values !== undefined && values.every((value) => {
    const parts = value.split(':');
    return parts.length >= 2 && parts.length <= 3 && Boolean(parts[0]) && parts[1].startsWith('/') && !dynamic(value);
  });
  const mounts = (values || []).filter((value) => !dynamic(value)).map((value) => value.split(':'));
  let unresolved = !known || Boolean(config && (listChildBlocks(doc, config.path, 'mount').length || getAttrExpr(doc, config.path, 'mounts')))
    || listChildBlocks(doc, taskPath, 'volume_mount').length > 0;
  const files: FileInfo[] = [];
  for (const template of listChildBlocks(doc, taskPath, 'template')) {
    const env = parseLiteralBool(getAttrExpr(doc, template.path, 'env'));
    if (env === true) continue;
    const destination = parseLiteralString(getAttrExpr(doc, template.path, 'destination'));
    if (!destination || dynamic(destination) || (env === undefined && getAttrExpr(doc, template.path, 'env') !== undefined)) {
      unresolved = true;
      continue;
    }
    const source = normalize(destination);
    const targets = mounts.flatMap(([from, to]) => {
      if (!from || !to?.startsWith('/')) return [];
      // 绝对宿主机路径与 Allocation 内的相对渲染路径不能混为一谈。
      if (from.startsWith('/')) return [];
      const prefix = normalize(from);
      return source === prefix ? [normalize(to)] : source.startsWith(`${prefix}/`) ? [normalize(to + source.slice(prefix.length))] : [];
    });
    // Docker 任务可直接读取 Nomad 自动提供的目录，不要求重复添加 volumes。
    const automatic = /^(local|secrets)\//.test(destination) ? [normalize(destination)] : [];
    files.push({ path: template.path, destination, targets: [...new Set([...targets, ...automatic])], entryTargets: targets.length ? targets : automatic, mounted: targets.length > 0,
      content: getAttrExpr(doc, template.path, 'source') !== undefined
        ? { text: '', editable: false, marker: 'EOT', indented: false }
        : unwrapHeredocOrString(getAttrExpr(doc, template.path, 'data')) });
  }
  return { files, unresolved };
}

export function templateMountRemovalImpact(doc: HCLDocument, taskPath: NodePath, nextVolumes: string[]) {
  const before = filesAndMounts(doc, taskPath).files;
  const after = filesAndMounts(doc, taskPath, nextVolumes).files;
  return before.flatMap((file, index) => {
    const lost = file.targets.filter((target) => !after[index]?.targets.includes(target));
    return lost.length ? [{ destination: file.destination, targets: lost }] : [];
  });
}

// 轻量词法扫描保留引号里的 # 与空格；注释中的 include/import 不构成引用。
function tokens(text: string): string[] {
  return (text.match(/#[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[\r\n;{}]|[^\s;{}#"'`]+/g) || [])
    .filter((token) => !token.startsWith('#'))
    .map((token) => /^['"`]/.test(token) ? token.slice(1, -1) : token);
}

function references(text: string, caddy: boolean) {
  const result: string[] = [];
  let statement: string[] = [];
  const flush = () => {
    const [name, argument] = statement;
    if (caddy ? name === 'import' : name === 'include' || /^\w+_by_lua_file$/.test(name)) {
      result.push(argument || '${unresolved}');
    }
    statement = [];
  };
  for (const token of tokens(text)) {
    if (token === ';' || token === '{' || token === '}' || (caddy && /[\r\n]/.test(token))) flush();
    else if (!/[\r\n]/.test(token)) statement.push(token);
  }
  flush();
  return result;
}

function matches(pattern: string, target: string) {
  // 仅支持静态路径及常见 glob，不把应用表达式当成正则执行。
  let expression = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '*') expression += '[^/]*';
    else if (char === '?') expression += '[^/]';
    else if (char === '[' && pattern.indexOf(']', i + 1) > i + 1) {
      const end = pattern.indexOf(']', i + 1);
      expression += pattern.slice(i, end + 1).replace(/^\[!/, '[^');
      i = end;
    } else expression += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  try { return new RegExp(`^${expression}$`).test(target); } catch { return false; }
}

export function templateDiagnostics(doc: HCLDocument, taskPath: NodePath): TemplateDiagnostic[] {
  if (parseLiteralString(getAttrExpr(doc, taskPath, 'driver')) !== 'docker') return [];
  if (listChildBlocks(doc, taskPath, 'template').every((template) => parseLiteralBool(getAttrExpr(doc, template.path, 'env')) === true)) return [];
  const { files, unresolved } = filesAndMounts(doc, taskPath);
  const diagnostics: TemplateDiagnostic[] = [];
  const roots = files.filter((file) => /(?:^|\/)(?:nginx\.conf|Caddyfile)$/.test(file.destination));
  const config = findChildBlock(doc, taskPath, 'config');
  const args = config ? parseLiteralStringList(getAttrExpr(doc, config.path, 'args')) || [] : [];
  // 主配置出现在 /local 不代表镜像默认会读取它，只有显式指定参数时才认可自动目录入口。
  const rootsWithoutMount = new Set(roots.filter((file) => !file.mounted && !file.targets.some((target) =>
    args.some((argument) => argument === target || argument.endsWith(`=${target}`)))));
  const reached = new Set<FileInfo>();
  let uncertain = unresolved;
  for (const root of roots) {
    const caddy = root.destination.endsWith('/Caddyfile') || root.destination === 'Caddyfile';
    // 同一文件可有多个映射；按容器路径遍历，循环引用只处理一次。
    const queue = root.entryTargets.map((target) => ({ file: root, target, prefix: directory(target) }));
    const seen = new Set<string>();
    while (queue.length) {
      const { file, target, prefix } = queue.shift()!;
      const key = `${file.path.join('.')}:${target}:${prefix}`;
      if (seen.has(key)) continue;
      seen.add(key);
      reached.add(file);
      if (!file.content.editable) { uncertain = true; continue; }
      for (const reference of references(file.content.text, caddy)) {
        if (dynamic(reference)) { uncertain = true; continue; }
        const pattern = normalize(reference.startsWith('/') ? reference : `${caddy ? directory(target) : prefix}/${reference}`);
        for (const dependency of files) {
          for (const path of dependency.targets) {
            if (matches(pattern, path)) queue.push({ file: dependency, target: path, prefix });
          }
        }
      }
    }
  }
  for (const file of files) {
    if (!unresolved && (rootsWithoutMount.has(file) || (!file.mounted && !reached.has(file) && !file.destination.startsWith('secrets/')))) {
      diagnostics.push({ code: 'mount', destination: file.destination, detail: trText('未配置额外挂载，也未发现从主配置通过 Nomad 默认目录读取此文件；请补充挂载或确认读取路径。', 'No explicit mount or reference from the main config through Nomad directories was found. Add a mount or verify the read path.') });
    } else if (roots.length && !reached.has(file) && /\.(conf|caddy|lua)$/.test(file.destination) && !uncertain) {
      diagnostics.push({ code: 'unreferenced', destination: file.destination, detail: trText('文件已挂载，但未发现从主配置到此文件的 include / import 或 Lua 文件引用；若为备用文件可忽略。', 'The file is mounted, but no include / import or Lua file reference from the main config was found. Ignore this warning for standby files.') });
    }
  }
  if (uncertain) diagnostics.push({ code: 'unknown', destination: '', detail: trText('存在动态路径、挂载表达式、其它挂载方式或无法解析的模板，部分挂载与引用关系需人工确认。', 'Dynamic paths, mount expressions, other mount types, or unparsed templates require manual review of some mount and reference relationships.') });
  return diagnostics;
}
