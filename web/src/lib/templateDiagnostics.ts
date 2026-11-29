import type { HCLDocument, NodePath } from './hclBuilder.ts';
import { findChildBlock, getAttrExpr, listChildBlocks, parseLiteralBool, parseLiteralString, parseLiteralStringList, unwrapHeredocOrString } from './hclVisualModel.ts';
import { trText } from './locale.ts';
import { nomadTemplatePath } from './templateFiles.ts';

interface FileInfo {
  path: NodePath;
  destination: string;
  targets: string[];
  mountedTargets: string[];
  automaticTargets: string[];
  mounted: boolean;
  content: ReturnType<typeof unwrapHeredocOrString>;
}

export interface TemplateDiagnostic {
  code: 'mount' | 'unreferenced' | 'unknown';
  destination: string;
  detail: string;
}

const dynamic = (value: string, caddy = false) =>
  /\$|%\{|\{\{|\}\}|\\/.test(value) || (caddy && /\{[^}\s]+\}/.test(value));

const normalize = (value: string) => {
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
};

const directory = (value: string) => value.slice(0, value.lastIndexOf('/'));
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function filesAndMounts(doc: HCLDocument, taskPath: NodePath, volumes?: string[]) {
  const config = findChildBlock(doc, taskPath, 'config');
  const expression = config ? getAttrExpr(doc, config.path, 'volumes') : undefined;
  const values = volumes ?? (expression === undefined ? [] : parseLiteralStringList(expression));
  const known = values !== undefined && values.every((value) => {
    const parts = value.split(':');
    return parts.length >= 2 && parts.length <= 3 && Boolean(parts[0]) && parts[1].startsWith('/') && !dynamic(value);
  });
  const mounts: [string, string][] = (values || [])
    .filter((value) => !dynamic(value))
    .map((value) => {
      const [from = '', to = ''] = value.split(':');
      return [from, to];
    });
  // volume_mount 挂载的是外部 Host/CSI 持久卷，不承载任务内 template 文件，不标记为未解析。
  let unresolved = !known || Boolean(config && getAttrExpr(doc, config.path, 'mounts') !== undefined);
  if (config) {
    for (const block of listChildBlocks(doc, config.path, 'mount')) {
      const typeExpr = getAttrExpr(doc, block.path, 'type');
      const type = parseLiteralString(typeExpr);
      if (typeExpr !== undefined && type === undefined) {
        unresolved = true;
        continue;
      }
      if (type === 'volume' || type === 'tmpfs') continue;
      if (type === 'bind' || (type === undefined && getAttrExpr(doc, block.path, 'source') !== undefined)) {
        const source = parseLiteralString(getAttrExpr(doc, block.path, 'source'));
        const target = parseLiteralString(getAttrExpr(doc, block.path, 'target'));
        if (!source || !target || !target.startsWith('/') || dynamic(source) || dynamic(target)) {
          unresolved = true;
        } else if (!source.startsWith('/')) {
          mounts.push([source, target]);
        }
      } else {
        unresolved = true;
      }
    }
  }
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
    const mountedTargets = mounts.flatMap(([from, to]) => {
      if (!from || !to?.startsWith('/')) return [];
      // 绝对宿主机路径与 Allocation 内的相对渲染路径不能混为一谈。
      if (from.startsWith('/')) return [];
      const prefix = normalize(from);
      if (source === prefix) return [normalize(to)];
      if (prefix === '/') return [normalize(`${to}/${source.slice(1)}`)];
      return source.startsWith(`${prefix}/`) ? [normalize(to + source.slice(prefix.length))] : [];
    });
    // Docker 任务可直接读取 Nomad 自动提供的目录（/local、/secrets、/alloc），不要求重复添加 volumes。
    const automaticTarget = nomadTemplatePath(destination);
    const automaticTargets = automaticTarget ? [automaticTarget] : [];
    files.push({
      path: template.path,
      destination,
      targets: [...new Set([...mountedTargets, ...automaticTargets])],
      mountedTargets: [...new Set(mountedTargets)],
      automaticTargets,
      mounted: mountedTargets.length > 0,
      content: getAttrExpr(doc, template.path, 'source') !== undefined
        ? { text: '', editable: false, marker: 'EOT', indented: false }
        : unwrapHeredocOrString(getAttrExpr(doc, template.path, 'data')),
    });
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

function parseStartup(doc: HCLDocument, configPath: NodePath | undefined) {
  if (!configPath) return { args: [] as string[], command: '', unresolved: false };
  const argsExpr = getAttrExpr(doc, configPath, 'args');
  const commandExpr = getAttrExpr(doc, configPath, 'command');
  const args = argsExpr === undefined ? [] : parseLiteralStringList(argsExpr);
  const command = commandExpr === undefined ? '' : parseLiteralString(commandExpr);
  const unresolved = (argsExpr !== undefined && (args === undefined || args.some((item) => dynamic(item))))
    || (commandExpr !== undefined && (command === undefined || dynamic(command)));
  return { args: args || [], command: command || '', unresolved };
}

function startupReferencesTarget(args: string[], command: string, target: string) {
  const escaped = escapeRegex(target);
  const pattern = new RegExp(`(?:^|[\\s="'\`]|-[A-Za-z])${escaped}(?:$|[\\s;"'\`&|])`);
  return args.some((arg) => arg === target || arg.endsWith(`=${target}`) || pattern.test(arg))
    || (Boolean(command) && pattern.test(command));
}

function nginxPrefixArg(args: string[], command: string) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-p' && args[i + 1]?.startsWith('/')) return normalize(args[i + 1]);
    if (arg.startsWith('-p/') && arg.length > 2) return normalize(arg.slice(2));
    const inline = arg.match(/(?:^|\s)-p\s*(\/[^\s;"'`]+)/);
    if (inline) return normalize(inline[1]);
  }
  const cmdMatch = command.match(/(?:^|\s)-p\s*(\/[^\s;"'`]+)/);
  return cmdMatch ? normalize(cmdMatch[1]) : '';
}

function luaLongBracketEnd(text: string, start: number): number {
  if (text[start] !== '[') return -1;
  let i = start + 1;
  while (text[i] === '=') i++;
  if (text[i] !== '[') return -1;
  const close = `]${'='.repeat(i - start - 1)}]`;
  const end = text.indexOf(close, i + 1);
  return end < 0 ? text.length : end + close.length;
}

// 提取并剥离 OpenResty *_by_lua_block { ... }，防止 Lua 语法（如 #table）干扰 Nginx 指令解析。
function stripLuaBlocks(text: string): { cleaned: string; luaBlocks: string[] } {
  const luaBlocks: string[] = [];
  let cleaned = '';
  let i = 0;
  let atBoundary = true;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '#' && atBoundary) {
      const end = text.indexOf('\n', i);
      const next = end < 0 ? text.length : end;
      cleaned += text.slice(i, next);
      i = next;
      atBoundary = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      i++;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === '\\' && i + 1 < text.length) i += 2;
        else i++;
      }
      if (i < text.length) i++;
      cleaned += text.slice(start, i);
      atBoundary = false;
      continue;
    }
    if (atBoundary) {
      const match = text.slice(i).match(/^\w+_by_lua_block\b[ \t\r\n]*\{/);
      if (match) {
        let j = i + match[0].length;
        const bodyStart = j;
        let depth = 1;
        while (j < text.length && depth > 0) {
          if (text.startsWith('--', j)) {
            const longEnd = luaLongBracketEnd(text, j + 2);
            if (longEnd >= 0) {
              j = longEnd;
            } else {
              const nl = text.indexOf('\n', j + 2);
              j = nl < 0 ? text.length : nl + 1;
            }
            continue;
          }
          if (text[j] === '[') {
            const longEnd = luaLongBracketEnd(text, j);
            if (longEnd >= 0) { j = longEnd; continue; }
          }
          if (text[j] === '"' || text[j] === "'") {
            const q = text[j++];
            while (j < text.length && text[j] !== q) {
              if (text[j] === '\\' && j + 1 < text.length) j += 2;
              else j++;
            }
            if (j < text.length) j++;
            continue;
          }
          if (text[j] === '{') depth++;
          else if (text[j] === '}') depth--;
          j++;
        }
        const bodyEnd = depth === 0 ? j - 1 : j;
        luaBlocks.push(text.slice(bodyStart, bodyEnd));
        cleaned += ';';
        i = j;
        atBoundary = true;
        continue;
      }
    }
    cleaned += ch;
    atBoundary = /[\s;{}]/.test(ch);
    i++;
  }
  return { cleaned, luaBlocks };
}

function extractLuaRefs(luaCode: string) {
  let stripped = '';
  let i = 0;
  while (i < luaCode.length) {
    if (luaCode.startsWith('--', i)) {
      const longEnd = luaLongBracketEnd(luaCode, i + 2);
      if (longEnd >= 0) {
        stripped += ' ';
        i = longEnd;
      } else {
        const nl = luaCode.indexOf('\n', i + 2);
        stripped += '\n';
        i = nl < 0 ? luaCode.length : nl + 1;
      }
      continue;
    }
    if (luaCode[i] === '[') {
      const longEnd = luaLongBracketEnd(luaCode, i);
      if (longEnd >= 0) {
        stripped += luaCode.slice(i, longEnd);
        i = longEnd;
        continue;
      }
    }
    if (luaCode[i] === '"' || luaCode[i] === "'") {
      const start = i;
      const q = luaCode[i++];
      while (i < luaCode.length && luaCode[i] !== q) {
        if (luaCode[i] === '\\' && i + 1 < luaCode.length) i += 2;
        else i++;
      }
      if (i < luaCode.length) i++;
      stripped += luaCode.slice(start, i);
      continue;
    }
    stripped += luaCode[i++];
  }
  const modules: string[] = [];
  const files: string[] = [];
  let hasDynamic = false;
  const pattern = /\b(require|dofile|loadfile)\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stripped)) !== null) {
    const prev = match.index > 0 ? stripped[match.index - 1] : '';
    if (prev === '.' || prev === ':') continue;
    const kind = match[1];
    const rest = stripped.slice(match.index + match[0].length);
    const literal = rest.match(/^[ \t]*(?:\([ \t]*(?:(['"])([^'"\\\r\n]+)\1|\[\[([^\]\r\n]+)\]\])[ \t]*\)|(['"])([^'"\\\r\n]+)\4|\[\[([^\]\r\n]+)\]\])/);
    if (literal) {
      const value = literal[2] || literal[3] || literal[5] || literal[6];
      if (kind === 'require') modules.push(value);
      else files.push(value);
    } else if (/^[ \t]*\(/.test(rest)) {
      hasDynamic = true;
    }
  }
  return { modules, files, hasDynamic };
}

type Token = { kind: 'word' | 'delimiter' | 'newline'; value: string };

function readBalanced(text: string, start: number, open: string, close: string): number {
  let i = start + open.length;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\' && i + 1 < text.length) i += 2;
        else i++;
      }
      if (i < text.length) i++;
    } else if (text.startsWith(close, i)) {
      return i + close.length;
    } else {
      i++;
    }
  }
  return text.length;
}

// 词法扫描区分引号词与语法分隔符：注释仅在词法边界生效，动态模板/占位符不被 { 截断。
function tokenize(text: string, caddy: boolean): Token[] {
  const result: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      i++;
    } else if (ch === '\r' || ch === '\n') {
      result.push({ kind: 'newline', value: '\n' });
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\r' && text[i] !== '\n') i++;
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = '';
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\' && i + 1 < text.length) {
          value += text[i] + text[i + 1];
          i += 2;
        } else {
          value += text[i];
          i++;
        }
      }
      if (i < text.length) i++;
      result.push({ kind: 'word', value });
    } else if (caddy && ch === '`') {
      let value = '';
      i++;
      while (i < text.length && text[i] !== '`') {
        value += text[i];
        i++;
      }
      if (i < text.length) i++;
      result.push({ kind: 'word', value });
    } else if (
      ch === ';' || ch === '}'
      || (ch === '{' && !text.startsWith('{{', i) && !(caddy && i + 1 < text.length && !/[\s}]/.test(text[i + 1])))
    ) {
      result.push({ kind: 'delimiter', value: ch });
      i++;
    } else {
      let word = '';
      while (i < text.length) {
        const c = text[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ';') break;
        if (text.startsWith('{{', i)) {
          const end = readBalanced(text, i, '{{', '}}');
          word += text.slice(i, end);
          i = end;
          continue;
        }
        if (text.startsWith('${', i) || text.startsWith('%{', i)) {
          const end = readBalanced(text, i, text.slice(i, i + 2), '}');
          word += text.slice(i, end);
          i = end;
          continue;
        }
        if (caddy && c === '{' && i + 1 < text.length && !/[\s}]/.test(text[i + 1])) {
          const lineEnd = text.indexOf('\n', i);
          const close = text.indexOf('}', i + 1);
          if (close > i + 1 && (lineEnd < 0 || close < lineEnd)) {
            word += text.slice(i, close + 1);
            i = close + 1;
            continue;
          }
        }
        if (c === '{' || c === '}') break;
        word += c;
        i++;
      }
      if (!word) {
        result.push({ kind: 'delimiter', value: text[i] });
        i++;
        continue;
      }
      if (
        (word.startsWith('{{') && word.endsWith('}}') && /^\{\{-?\s*(?:if|else|end|range|with|block|define|template|\/\*)\b/.test(word))
        || (word.startsWith('%{') && word.endsWith('}') && /^%\{\s*~?\s*(?:if|else|endif|for|endfor)\b/.test(word))
      ) {
        result.push({ kind: 'delimiter', value: word });
      } else {
        result.push({ kind: 'word', value: word });
      }
    }
  }
  return result;
}

interface ParsedRef {
  path: string;
  traverse: boolean;
  base: 'conf' | 'lua' | 'current';
}

function references(text: string, caddy: boolean) {
  const { cleaned, luaBlocks } = caddy ? { cleaned: text, luaBlocks: [] as string[] } : stripLuaBlocks(text);
  const refs: ParsedRef[] = [];
  const luaPackagePaths: string[] = [];
  let statement: string[] = [];
  const flush = () => {
    const [name, arg1, arg2] = statement;
    if (caddy) {
      if (name === 'import') {
        refs.push({ path: arg1 || '${unresolved}', traverse: true, base: 'current' });
      }
    } else if (name === 'include') {
      refs.push({ path: arg1 || '${unresolved}', traverse: true, base: 'conf' });
    } else if (name === 'set_by_lua_file') {
      // set_by_lua_file $var /path/to/file.lua [args...];
      refs.push({ path: arg2 || '${unresolved}', traverse: false, base: 'lua' });
    } else if (name && /^\w+_by_lua_file$/.test(name)) {
      refs.push({ path: arg1 || '${unresolved}', traverse: false, base: 'lua' });
    } else if (name === 'lua_package_path') {
      if (arg1) luaPackagePaths.push(arg1);
      else luaPackagePaths.push('${unresolved}');
    } else if (name && /^(?:ssl_(?:certificate|certificate_key|client_certificate|trusted_certificate|dhparam)|proxy_ssl_(?:certificate|certificate_key|trusted_certificate))$/.test(name)) {
      // 证书与密钥是文件依赖，不继续当作配置正文解析。
      refs.push({ path: arg1 || '${unresolved}', traverse: false, base: 'conf' });
    }
    statement = [];
  };
  for (const token of tokenize(cleaned, caddy)) {
    if (token.kind === 'delimiter' || (caddy && token.kind === 'newline')) flush();
    else if (token.kind === 'word') statement.push(token.value);
  }
  flush();
  return { refs, luaPackagePaths, luaBlocks };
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
      const body = pattern.slice(i + 1, end).replace(/\\/g, '\\\\');
      const negated = body.startsWith('!') || body.startsWith('^');
      const inner = negated ? body.slice(1) : body;
      // 字符类不跨目录匹配 '/'。
      expression += negated ? `[^/${inner}]` : `(?!/)[${inner}]`;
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
  const startup = parseStartup(doc, config?.path);
  const explicitLuaPrefix = nginxPrefixArg(startup.args, startup.command);

  const rootArgTargets = new Map<FileInfo, string[]>();
  for (const root of roots) {
    rootArgTargets.set(
      root,
      root.targets.filter((target) => startupReferencesTarget(startup.args, startup.command, target)),
    );
  }

  // 主配置出现在 /local 等自动目录不代表镜像默认会读取它，只有显式挂载或启动参数指定时才确认生效。
  const confirmedRoots = roots.filter((file) => file.mounted || (rootArgTargets.get(file)?.length || 0) > 0);
  const unconfirmedRoots = new Set(roots.filter((file) => !file.mounted && (rootArgTargets.get(file)?.length || 0) === 0));
  // 若已有明确生效的主配置，则不把其它未挂载的备用 nginx.conf/Caddyfile 当作入口，避免掩盖漏引用。
  const activeRoots = confirmedRoots.length > 0 ? confirmedRoots : roots.filter((file) => file.targets.length > 0);
  const rootsWithoutMount = confirmedRoots.length > 0
    ? new Set<FileInfo>()
    : new Set([...unconfirmedRoots].filter((file) => file.targets.length > 0));

  const reached = new Set<FileInfo>();
  let uncertain = unresolved || (rootsWithoutMount.size > 0 && startup.unresolved);
  const luaSearchTemplates = new Set<string>();
  const luaQueue: { code: string; luaPrefix: string }[] = [];
  const seenLuaFiles = new Set<FileInfo>();

  const enqueueLuaFile = (file: FileInfo, luaPrefix: string) => {
    if (!file.destination.endsWith('.lua') || seenLuaFiles.has(file)) return;
    seenLuaFiles.add(file);
    if (!file.content.editable) {
      uncertain = true;
      return;
    }
    luaQueue.push({ code: file.content.text, luaPrefix });
  };

  for (const root of activeRoots) {
    const caddy = root.destination.endsWith('/Caddyfile') || root.destination === 'Caddyfile';
    const argTargets = rootArgTargets.get(root) || [];
    const entryTargets = argTargets.length ? argTargets : root.mountedTargets.length ? root.mountedTargets : root.automaticTargets;
    // 同一文件可有多个映射；按容器路径遍历，循环引用只处理一次。
    const queue = entryTargets.map((target) => {
      const confPrefix = directory(target);
      const luaPrefix = explicitLuaPrefix || (confPrefix.endsWith('/conf') ? (directory(confPrefix) || '/') : confPrefix);
      return { file: root, target, prefix: confPrefix, luaPrefix };
    });
    const seen = new Set<string>();
    while (queue.length) {
      const { file, target, prefix, luaPrefix } = queue.shift()!;
      const key = `${file.path.join('.')}:${target}:${prefix}`;
      if (seen.has(key)) continue;
      seen.add(key);
      reached.add(file);
      if (!file.content.editable) { uncertain = true; continue; }
      const parsed = references(file.content.text, caddy);
      for (const block of parsed.luaBlocks) luaQueue.push({ code: block, luaPrefix });
      for (const rawPath of parsed.luaPackagePaths) {
        if (dynamic(rawPath, false)) { uncertain = true; continue; }
        for (const segment of rawPath.split(';')) {
          const trimmed = segment.trim();
          if (!trimmed) continue;
          luaSearchTemplates.add(normalize(trimmed.startsWith('/') ? trimmed : `${luaPrefix}/${trimmed}`));
        }
      }
      for (const reference of parsed.refs) {
        if (dynamic(reference.path, caddy)) { uncertain = true; continue; }
        const baseDir = reference.base === 'current' ? directory(target) : reference.base === 'lua' ? luaPrefix : prefix;
        const pattern = normalize(reference.path.startsWith('/') ? reference.path : `${baseDir}/${reference.path}`);
        for (const dependency of files) {
          for (const path of dependency.targets) {
            if (matches(pattern, path)) {
              if (reference.traverse) queue.push({ file: dependency, target: path, prefix, luaPrefix });
              else {
                reached.add(dependency);
                enqueueLuaFile(dependency, luaPrefix);
              }
            }
          }
        }
      }
    }
  }

  let dynamicLuaRequire = false;
  while (luaQueue.length) {
    const { code, luaPrefix } = luaQueue.shift()!;
    const luaRefs = extractLuaRefs(code);
    if (luaRefs.hasDynamic) dynamicLuaRequire = true;
    for (const filePath of luaRefs.files) {
      if (dynamic(filePath, false)) { dynamicLuaRequire = true; continue; }
      const targetPath = normalize(filePath.startsWith('/') ? filePath : `${luaPrefix}/${filePath}`);
      for (const dependency of files) {
        if (dependency.targets.includes(targetPath)) {
          reached.add(dependency);
          enqueueLuaFile(dependency, luaPrefix);
        }
      }
    }
    for (const mod of luaRefs.modules) {
      const modPath = mod.replace(/\./g, '/');
      for (const tpl of luaSearchTemplates) {
        const candidate = normalize(tpl.replace(/\?/g, modPath));
        for (const dependency of files) {
          if (dependency.targets.includes(candidate)) {
            reached.add(dependency);
            enqueueLuaFile(dependency, luaPrefix);
          }
        }
      }
    }
  }
  if (dynamicLuaRequire && files.some((file) => file.destination.endsWith('.lua') && !reached.has(file))) {
    uncertain = true;
  }

  const checkUnreferenced = activeRoots.length > 0 && !uncertain;
  for (const file of files) {
    if (!unresolved && !file.targets.length) {
      diagnostics.push({ code: 'mount', destination: file.destination, detail: trText('未识别到额外挂载或 Nomad 自动目录路径，请确认容器内的读取路径。', 'No explicit mount or Nomad automatic directory path was identified. Verify the container read path.') });
    } else if (!unresolved && !startup.unresolved && rootsWithoutMount.has(file)) {
      diagnostics.push({ code: 'unknown', destination: file.destination, detail: trText(`主配置可通过 ${file.targets.join('、')} 访问，但未确认应用从此路径读取；请检查启动参数或额外挂载。`, `The main config is available at ${file.targets.join(', ')}, but its use by the application is unconfirmed. Check startup arguments or explicit mounts.`) });
    } else if (checkUnreferenced && !reached.has(file) && /(?:(?:^|\/)Caddyfile|\.(?:conf|caddy|lua))$/.test(file.destination)) {
      diagnostics.push({ code: 'unreferenced', destination: file.destination, detail: trText(`文件可通过 ${file.targets.join('、')} 访问，但未发现主配置引用；请检查引用路径或额外挂载，备用文件可忽略。`, `The file is available at ${file.targets.join(', ')}, but no reference from the main config was found. Check reference paths or explicit mounts; ignore for standby files.`) });
    }
  }
  if (uncertain) diagnostics.push({ code: 'unknown', destination: '', detail: trText('存在动态路径、挂载表达式、其它挂载方式或无法解析的模板，部分挂载与引用关系需人工确认。', 'Dynamic paths, mount expressions, other mount types, or unparsed templates require manual review of some mount and reference relationships.') });
  return diagnostics;
}
