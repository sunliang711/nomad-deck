// 批量添加主机的输入解析：每行一台，格式「名称 地址[:端口] [SSH 用户]」或只写「地址[:端口]」。
// 字段之间可用空格、制表符或逗号分隔；# 开头为注释。

export interface HostBatchItem {
  line: number;
  name: string;
  host: string;
  ssh_port: number;
  ssh_user: string;
}

export interface HostBatchError {
  line: number;
  message: string;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const HOST_RE = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)$/;

function splitHostPort(raw: string): { host: string; port: number } | null {
  let host = raw;
  let port = 22;
  const v6 = raw.match(/^\[([0-9a-fA-F:]+)\](?::(\d+))?$/);
  if (v6) {
    host = v6[1];
    if (v6[2]) port = Number(v6[2]);
  } else if ((raw.match(/:/g) || []).length === 1) {
    const [h, p] = raw.split(':');
    host = h;
    port = Number(p);
  } else if (raw.includes(':')) {
    host = raw; // bare IPv6
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!raw.includes(':') && !HOST_RE.test(host)) return null;
  return { host, port };
}

export function parseHostBatch(text: string, defaultUser = 'root'): { items: HostBatchItem[]; errors: HostBatchError[] } {
  const items: HostBatchItem[] = [];
  const errors: HostBatchError[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, idx) => {
    const line = idx + 1;
    const trimmed = raw.replace(/#.*$/, '').trim();
    if (!trimmed) return;
    const parts = trimmed.split(/[\s,]+/).filter(Boolean);
    let name = '';
    let addr = '';
    let user = defaultUser;
    if (parts.length === 1) {
      addr = parts[0];
    } else {
      [name, addr] = parts;
      if (parts[2]) user = parts[2];
      if (parts.length > 3) {
        errors.push({ line, message: 'too_many_fields' });
        return;
      }
    }
    const hp = splitHostPort(addr);
    if (!hp) {
      errors.push({ line, message: 'invalid_address' });
      return;
    }
    if (!name) name = hp.host.replace(/[^A-Za-z0-9._-]/g, '-');
    if (!NAME_RE.test(name)) {
      errors.push({ line, message: 'invalid_name' });
      return;
    }
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) {
      errors.push({ line, message: 'invalid_user' });
      return;
    }
    const key = `${hp.host}:${hp.port}`;
    if (seen.has(key) || seen.has(`name:${name}`)) {
      errors.push({ line, message: 'duplicate' });
      return;
    }
    seen.add(key);
    seen.add(`name:${name}`);
    items.push({ line, name, host: hp.host, ssh_port: hp.port, ssh_user: user });
  });
  return { items, errors };
}

export function hostBatchErrorText(code: string, tr: (zh: string, en: string) => string): string {
  switch (code) {
    case 'too_many_fields':
      return tr('字段过多（格式：名称 地址[:端口] [用户]）', 'Too many fields (name address[:port] [user])');
    case 'invalid_address':
      return tr('地址或端口不合法', 'Invalid address or port');
    case 'invalid_name':
      return tr('名称只能包含字母、数字、点、下划线或连字符', 'Invalid name');
    case 'invalid_user':
      return tr('SSH 用户名不合法', 'Invalid SSH user');
    case 'duplicate':
      return tr('与前面的行重复', 'Duplicate of an earlier line');
    default:
      return code;
  }
}
