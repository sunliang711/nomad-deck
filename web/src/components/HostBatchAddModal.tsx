import React, { useMemo, useState } from 'react';
import { apiPost } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { hostBatchErrorText, parseHostBatch } from '../lib/hostBatch';
import { Badge, Button, ErrorAlert, Modal, Select } from './UI';

type RowResult = { line: number; name: string; status: 'pending' | 'saving' | 'online' | 'saved' | 'failed'; message?: string };

// HostBatchAddModal 一次登记多台主机：逐台保存，并可选在保存后测试连接与探测环境。
export function HostBatchAddModal({
  open,
  keys,
  onClose,
  onDone,
}: {
  open: boolean;
  keys: Array<{ id: string; name: string; is_default?: boolean }>;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const [text, setText] = useState('');
  const [keyId, setKeyId] = useState('');
  const [test, setTest] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [results, setResults] = useState<RowResult[]>([]);
  const parsed = useMemo(() => parseHostBatch(text), [text]);
  const effectiveKey = keyId || keys.find((k) => k.is_default)?.id || keys[0]?.id || '';

  const run = async () => {
    if (busy || parsed.items.length === 0 || parsed.errors.length > 0) return;
    setBusy(true);
    setErr('');
    const rows: RowResult[] = parsed.items.map((i) => ({ line: i.line, name: i.name, status: 'pending' }));
    setResults([...rows]);
    for (let idx = 0; idx < parsed.items.length; idx++) {
      const it = parsed.items[idx];
      rows[idx] = { ...rows[idx], status: 'saving' };
      setResults([...rows]);
      try {
        const res = await apiPost('/api/v1/nodes', {
          name: it.name,
          host: it.host,
          ssh_port: it.ssh_port,
          ssh_user: it.ssh_user,
          ssh_key_id: effectiveKey,
          use_sudo: it.ssh_user !== 'root',
          notes: '',
        });
        if (test && res?.node?.id) {
          try {
            await apiPost(`/api/v1/nodes/${res.node.id}/test`);
            rows[idx] = { ...rows[idx], status: 'online' };
          } catch (ex: any) {
            rows[idx] = { ...rows[idx], status: 'saved', message: ex?.message || tr('连接测试未通过', 'Connection test failed') };
          }
        } else {
          rows[idx] = { ...rows[idx], status: 'saved' };
        }
      } catch (ex: any) {
        rows[idx] = { ...rows[idx], status: 'failed', message: ex?.message || tr('保存失败', 'Save failed') };
      }
      setResults([...rows]);
    }
    setBusy(false);
    await onDone();
  };

  const finished = results.length > 0 && !busy;
  const close = () => {
    if (busy) return;
    setText('');
    setResults([]);
    setErr('');
    onClose();
  };

  return (
    <Modal
      open={open}
      title={tr('批量添加主机', 'Add Hosts in Bulk')}
      onClose={close}
      busy={busy}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            {parsed.items.length > 0 && tr(`识别到 ${parsed.items.length} 台主机`, `${parsed.items.length} host(s) recognized`)}
          </span>
          <div className="flex gap-2">
            <Button type="button" disabled={busy} onClick={close}>
              {finished ? tr('关闭', 'Close') : tr('取消', 'Cancel')}
            </Button>
            {!finished && (
              <Button
                type="button"
                variant="primary"
                loading={busy}
                disabled={parsed.items.length === 0 || parsed.errors.length > 0 || !effectiveKey}
                onClick={() => void run()}
              >
                {test ? tr('保存并逐台测试连接', 'Save & Test Each') : tr('保存全部', 'Save All')}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-3 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <p className="leading-5 text-slate-500 dark:text-slate-400">
          {tr(
            '每行一台主机，格式「名称 地址[:端口] [SSH 用户]」，也可只写地址（名称取地址）。字段可用空格或逗号分隔，# 开头为注释。请先在目标主机授权所选密钥的公钥。',
            'One host per line: "name address[:port] [ssh-user]", or just an address. Separate fields with spaces or commas; lines starting with # are comments. Authorize the selected key on each host first.',
          )}
        </p>
        <label className="block space-y-1.5">
          <span className="block font-medium text-slate-700 dark:text-slate-300">{tr('主机列表', 'Hosts')}</span>
          <textarea
            aria-label={tr('主机列表', 'Hosts')}
            className="h-36 w-full rounded-lg border border-[#dce3ee] bg-white p-2.5 font-mono text-xs text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            placeholder={'node-1 10.0.1.11\nnode-2 10.0.1.12\nnode-3 10.0.1.13:2222 admin'}
            disabled={busy || finished}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {parsed.errors.length > 0 && (
          <ul role="alert" className="space-y-0.5 rounded-lg bg-rose-50 px-3 py-2 text-rose-700 dark:bg-rose-500/10 dark:text-rose-200">
            {parsed.errors.map((e) => (
              <li key={e.line}>{tr(`第 ${e.line} 行：`, `Line ${e.line}: `)}{hostBatchErrorText(e.message, tr)}</li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label={tr('SSH 密钥', 'SSH Key')} value={effectiveKey} disabled={busy || finished} onChange={(e) => setKeyId(e.target.value)}>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </Select>
          <label className="flex items-center gap-2 self-end pb-2 text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={test} disabled={busy || finished} onChange={(e) => setTest(e.target.checked)} />
            <span>{tr('保存后测试 SSH 连接并探测环境', 'Test SSH and probe after saving')}</span>
          </label>
        </div>
        {results.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
            {results.map((r) => (
              <li key={r.line} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                <span className="font-medium">{r.name}</span>
                <span className="flex items-center gap-2">
                  {r.message && <span className="text-[11px] text-slate-500">{r.message}</span>}
                  <Badge tone={r.status === 'online' ? 'green' : r.status === 'failed' ? 'red' : r.status === 'saved' ? 'amber' : 'neutral'}>
                    {{
                      pending: tr('等待', 'Waiting'),
                      saving: tr('处理中', 'Working'),
                      online: tr('已保存 · 在线', 'Saved · online'),
                      saved: tr('已保存', 'Saved'),
                      failed: tr('失败', 'Failed'),
                    }[r.status]}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
