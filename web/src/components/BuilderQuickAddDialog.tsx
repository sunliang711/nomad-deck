import React, { useEffect, useState } from 'react';
import { apiGet } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Button, ErrorAlert, Input, Modal, Select } from './UI';

export type QuickAddForm =
  | { kind: 'port'; label: string; labels: string[] }
  | { kind: 'volume'; volumes: string[] }
  | { kind: 'service'; name: string; ports: string[]; canDeclarePort: boolean };

export type QuickAddValue =
  | { kind: 'port'; label: string; destination: number }
  | { kind: 'volume'; name: string; type: 'host' | 'csi'; source: string; destination: string; readOnly: boolean }
  | { kind: 'service'; name: string; port: string; provider: string; addressMode: string; check: string; path: string; checkAddressMode: string; newPort?: { label: string; destination: number } };

export function BuilderQuickAddDialog({ clusterId, form, onHostVolumesLoaded, onClose, onSave }: {
  clusterId: string;
  form: QuickAddForm;
  onHostVolumesLoaded: (volumes: Record<string, string[]>) => void;
  onClose: () => void;
  onSave: (value: QuickAddValue) => void;
}) {
  const { tr } = useI18n();
  const [error, setError] = useState('');
  const [volume, setVolume] = useState(form.kind === 'volume' ? form.volumes[0] || '' : '');
  const [volumeType, setVolumeType] = useState<'host' | 'csi'>('host');
  const [source, setSource] = useState('');
  const [manualSource, setManualSource] = useState(false);
  const [hostVolumes, setHostVolumes] = useState<string[]>([]);
  const [volumesLoading, setVolumesLoading] = useState(false);
  const [volumesError, setVolumesError] = useState('');
  const [volumeRefresh, setVolumeRefresh] = useState(0);
  const [port, setPort] = useState(form.kind === 'service' ? form.ports[0] || '' : '');
  const [provider, setProvider] = useState('nomad');
  const [addressMode, setAddressMode] = useState('');
  const [addPort, setAddPort] = useState(form.kind === 'service' && form.canDeclarePort && form.ports.length === 0);
  const hasServicePort = Boolean(port || addPort);
  const [check, setCheck] = useState('');
  const [checkAddressMode, setCheckAddressMode] = useState('');
  const title = form.kind === 'port' ? tr('声明并绑定端口', 'Declare and Bind Port')
    : form.kind === 'volume' ? tr('挂载持久卷', 'Mount Persistent Volume')
    : tr('注册服务', 'Register Service');

  useEffect(() => {
    if (form.kind !== 'volume') return;
    let active = true;
    setVolumesLoading(true);
    setVolumesError('');
    // 每次打开弹窗重新查询，避免沿用页面加载时的卷列表快照。
    void apiGet<{ options?: { host_volumes?: Record<string, string[]> } }>(`/api/v1/nomad/${clusterId}/builder-options`)
      .then((res) => {
        if (!active) return;
        const volumes = res.options?.host_volumes || {};
        setHostVolumes(Object.keys(volumes).sort());
        onHostVolumesLoaded(volumes);
      })
      .catch((ex) => {
        if (active) setVolumesError(ex.message || tr('加载存储卷失败，请刷新重试。', 'Failed to load volumes. Refresh to retry.'));
      })
      .finally(() => {
        if (active) setVolumesLoading(false);
      });
    return () => { active = false; };
  }, [clusterId, form.kind, volumeRefresh, onHostVolumesLoaded]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (key: string) => String(data.get(key) || '').trim();
    if (form.kind === 'port') {
      const label = text('label');
      if (!/^[A-Za-z0-9_-]+$/.test(label)) {
        setError(tr('请输入有效的端口标签。', 'Enter a valid port label.'));
        return;
      }
      if (form.labels.includes(label)) {
        setError(tr('任务组已声明此端口，请在表单里直接选择它。', 'This port is declared in the group. Select it in the form.'));
        return;
      }
      onSave({ kind: 'port', label, destination: Number(text('destination')) });
      return;
    }
    if (form.kind === 'volume') {
      const name = volume || text('label');
      if (!volume && (!name || !source.trim() || form.volumes.includes(name))) {
        setError(tr('请填写存储卷来源和未使用的卷声明名称。', 'Enter a volume source and an unused declaration name.'));
        return;
      }
      const destination = text('destination');
      if (!destination.startsWith('/')) {
        setError(tr('挂载路径必须以 / 开头。', 'The mount path must begin with /.'));
        return;
      }
      onSave({ kind: 'volume', name, type: volumeType, source: volume ? '' : source.trim(), destination, readOnly: data.has('readOnly') });
      return;
    }
    const name = text('label');
    const path = text('path');
    if (!name || (hasServicePort && check === 'http' && !path.startsWith('/'))) {
      setError(tr('请填写服务名称，HTTP 检查路径须以 / 开头。', 'Enter a service name and an HTTP check path beginning with /.'));
      return;
    }
    const label = text('portLabel');
    if (addPort && !/^[A-Za-z0-9_-]+$/.test(label)) {
      setError(tr('请输入有效的端口标签。', 'Enter a valid port label.'));
      return;
    }
    const newPort = addPort ? { label, destination: Number(text('portDestination')) } : undefined;
    onSave({
      kind: 'service',
      name,
      port: newPort?.label || port,
      provider,
      addressMode,
      check: hasServicePort ? check : '',
      path,
      checkAddressMode: hasServicePort && check ? checkAddressMode : '',
      newPort,
    });
  };

  return (
    <Modal open title={title} onClose={onClose} size="md">
      <form className="space-y-4" onSubmit={submit}>
        <ErrorAlert message={error} onClose={() => setError('')} />
        {form.kind === 'port' && (
          <>
            <Input label={tr('端口标签', 'Port Label')} name="label" defaultValue={form.label} required />
            <Input label={tr('容器端口', 'Container Port')} type="number" name="destination" min={1} max={65535} defaultValue={80} required />
          </>
        )}
        {form.kind === 'volume' && (
          <>
            {form.volumes.length > 0 && (
              <Select label={tr('任务组已声明的卷', 'Declared Group Volumes')} value={volume} onChange={(e) => setVolume(e.target.value)}>
                <option value="">{tr('声明并挂载卷', 'Declare and Mount Volume')}</option>
                {form.volumes.map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
            )}
            {!volume && (
              <>
                <Input label={tr('卷声明名称', 'Volume Declaration Name')} name="label" defaultValue="data" required />
                <Select label={tr('卷类型', 'Volume Type')} value={volumeType} onChange={(e) => {
                  const type = e.target.value === 'csi' ? 'csi' : 'host';
                  setVolumeType(type);
                  setSource('');
                  setManualSource(false);
                }}>
                  <option value="host">Host Volume</option>
                  <option value="csi">CSI</option>
                </Select>
                {volumeType === 'host' ? (
                  <div className="space-y-2">
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <Select label={tr('已有存储卷来源', 'Existing Volume Source')} value={manualSource ? '__manual__' : source} disabled={volumesLoading} required onChange={(e) => {
                          const manual = e.target.value === '__manual__';
                          setManualSource(manual);
                          setSource(manual ? '' : e.target.value);
                        }}>
                          <option value="">{volumesLoading ? tr('正在加载存储卷…', 'Loading volumes…') : tr('请选择存储卷', 'Select a volume')}</option>
                          {Array.from(new Set([...hostVolumes, ...(!manualSource && source ? [source] : [])])).map((name) => <option key={name} value={name}>{name}</option>)}
                          <option value="__manual__">{tr('手动输入来源名称', 'Enter source name manually')}</option>
                        </Select>
                      </div>
                      <Button type="button" loading={volumesLoading} onClick={() => setVolumeRefresh((value) => value + 1)}>{tr('刷新存储卷', 'Refresh Volumes')}</Button>
                    </div>
                    <ErrorAlert message={volumesError} onClose={() => setVolumesError('')} />
                    {!volumesLoading && !volumesError && hostVolumes.length === 0 && <p className="text-xs text-slate-500">{tr('当前集群没有已发现的 Host Volume，可手动输入来源名称。', 'No Host Volumes discovered in this cluster. You can enter a source name manually.')}</p>}
                    {manualSource && <Input label={tr('存储卷来源名称', 'Volume Source Name')} value={source} onChange={(e) => setSource(e.target.value)} required />}
                  </div>
                ) : <Input label={tr('已有存储卷来源', 'Existing Volume Source')} value={source} onChange={(e) => setSource(e.target.value)} required />}
              </>
            )}
            <Input label={tr('容器挂载路径', 'Container Mount Path')} name="destination" defaultValue="/data" required />
            <label className="flex items-center gap-2 text-xs"><input name="readOnly" type="checkbox" />{tr('只读挂载', 'Read-Only Mount')}</label>
          </>
        )}
        {form.kind === 'service' && (
          <>
            <Input label={tr('服务名称', 'Service Name')} name="label" defaultValue={form.name} required />
            <div className="grid grid-cols-2 gap-3">
              <Select label={tr('注册到', 'Register With')} value={provider} onChange={(e) => setProvider(e.target.value)}>
                <option value="nomad">Nomad</option>
                <option value="consul">Consul</option>
              </Select>
              <Select label={tr('地址模式 (address_mode)', 'Address Mode')} value={addressMode} onChange={(e) => setAddressMode(e.target.value)}>
                <option value="">{tr('默认 (auto)', 'Default (auto)')}</option>
                <option value="auto">auto</option>
                <option value="host">host</option>
                <option value="driver">driver</option>
                <option value="alloc">alloc</option>
                <option value="alloc_ipv6">alloc_ipv6</option>
              </Select>
            </div>
            <Select label={tr('任务组端口', 'Group Port')} value={port} onChange={(e) => setPort(e.target.value)}>
              <option value="">{tr('暂不选择端口', 'No Port Selected')}</option>
              {form.ports.map((label) => <option key={label} value={label}>{label}</option>)}
            </Select>
            {form.canDeclarePort && form.ports.length === 0 && (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={addPort} onChange={(e) => setAddPort(e.target.checked)} />
                {tr('同时声明并绑定容器端口', 'Also Declare and Bind a Container Port')}
              </label>
            )}
            {addPort && (
              <div className="grid grid-cols-2 gap-3">
                <Input label={tr('端口标签', 'Port Label')} name="portLabel" defaultValue="http" required />
                <Input label={tr('容器端口', 'Container Port')} type="number" name="portDestination" min={1} max={65535} defaultValue={80} required />
              </div>
            )}
            {hasServicePort && (
              <Select label={tr('健康检查', 'Health Check')} value={check} onChange={(e) => setCheck(e.target.value)}>
                <option value="">{tr('不启用', 'Disabled')}</option>
                <option value="http">HTTP</option>
                <option value="tcp">TCP</option>
              </Select>
            )}
            {hasServicePort && check === 'http' && <Input label={tr('HTTP 路径', 'HTTP Path')} name="path" defaultValue="/" required />}
            {hasServicePort && check && (
              <Select label={tr('检查地址模式 (address_mode)', 'Check Address Mode')} value={checkAddressMode} onChange={(e) => setCheckAddressMode(e.target.value)}>
                <option value="">{tr('默认 (host)', 'Default (host)')}</option>
                <option value="host">host</option>
                <option value="driver">driver</option>
                <option value="alloc">alloc</option>
                <option value="alloc_ipv6">alloc_ipv6</option>
              </Select>
            )}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary">{tr('确认', 'Confirm')}</Button>
        </div>
      </form>
    </Modal>
  );
}
