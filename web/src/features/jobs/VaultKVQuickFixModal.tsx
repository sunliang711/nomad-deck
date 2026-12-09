import { useEffect, useMemo, useState } from 'react';
import { Dices, Eye, EyeOff, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import { getKVMetadata, readKV, writeKV } from '../../api/vault.ts';
import { useI18n } from '../../lib/i18n';
import type { BlueprintSecretFieldHint } from '../../lib/jobBlueprints';
import { buildKVQuickFixPayload, type ExtraKVRow, findMissingRequiredKeys, hasNonEmptyKVValue, isFlatKVObject, parseKVQuickFixJSON, serializeKVQuickFixToJSON } from '../../lib/vaultKVQuickFix';
import { CodeEditor } from '../../components/CodeEditor';
import { useToast } from '../../components/Toast';
import { Badge, Button, ErrorAlert, Modal, SectionTabs } from '../../components/UI';
import type { PreflightFixAction } from './preflightTypes';

const PASSWORD_KEY_RE = /(pass|secret|token|key)/i;

function generateStrongSecret(length = 24): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function VaultKVQuickFixModal({
  open,
  action,
  secretHints,
  onClose,
  onFixed,
}: {
  open: boolean;
  action: PreflightFixAction | null;
  secretHints?: Record<string, BlueprintSecretFieldHint>;
  onClose: () => void;
  onFixed: () => Promise<void> | void;
}) {
  const { locale, tr } = useI18n();
  const toast = useToast();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [cas, setCas] = useState(0);
  const [editMode, setEditMode] = useState<'form' | 'json'>('form');
  const [existingData, setExistingData] = useState<Record<string, any>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [extraRows, setExtraRows] = useState<ExtraKVRow[]>([]);
  const [jsonText, setJsonText] = useState('{}');
  const [showOptional, setShowOptional] = useState(false);

  const requiredKeys = useMemo(() => action?.required_keys || [], [action]);
  const optionalKeys = useMemo(() => action?.optional_keys || [], [action]);

  const isSecretField = (key: string) => Boolean(secretHints?.[key]?.secret) || PASSWORD_KEY_RE.test(key);

  useEffect(() => {
    if (!open || !action?.vault_cluster_id || !action.mount || !action.secret_path) return;
    const { vault_cluster_id: vaultClusterId, mount, secret_path: secretPath } = action;
    let active = true;
    const reqKeys = action.required_keys || [];
    const optKeys = action.optional_keys || [];
    setLoading(true);
    setSaving(false);
    setErr('');
    setCas(0);
    setEditMode('form');
    setExistingData({});
    setRevealed({});
    setExtraRows([]);

    const initValues: Record<string, string> = {};
    for (const k of [...reqKeys, ...optKeys]) {
      const def = secretHints?.[k]?.defaultValue;
      initValues[k] = def ?? '';
    }
    setValues(initValues);
    setJsonText(
      serializeKVQuickFixToJSON({
        existingData: {},
        requiredKeys: reqKeys,
        optionalKeys: optKeys,
        values: initValues,
        extraRows: [],
      }),
    );
    const hasDnsAuthOptional = optKeys.some((k) =>
      ['ali_key', 'ali_secret', 'cf_token', 'cf_account_id', 'cf_zone_id'].includes(k),
    );
    setShowOptional(reqKeys.length === 0 || hasDnsAuthOptional);

    void readKV(vaultClusterId, mount, secretPath)
      .then((res) => {
        if (!active) return;
        const data = (res.secret && 'data' in res.secret ? res.secret.data : {}) || {};
        const version = Number(res.secret?.metadata?.version ?? 0);
        setExistingData(data);
        setCas(version);
        const merged = { ...initValues };
        for (const k of Object.keys(merged)) {
          if (data[k] !== undefined && data[k] !== null) {
            merged[k] = String(data[k]);
          }
        }
        setValues(merged);
        setJsonText(
          serializeKVQuickFixToJSON({
            existingData: data,
            requiredKeys: reqKeys,
            optionalKeys: optKeys,
            values: merged,
            extraRows: [],
          }),
        );
        if (!isFlatKVObject(data)) {
          setEditMode('json');
        }
      })
      .catch(async () => {
        if (!active) return;
        // Secret may not exist yet or may have been soft-deleted; check metadata version for CAS.
        try {
          const md = await getKVMetadata(vaultClusterId, mount, secretPath);
          if (!active) return;
          setCas(Number(md.metadata?.current_version ?? 0));
        } catch {
          if (active) setCas(0);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, action, secretHints]);

  const liveJsonParsed = useMemo(
    () => (editMode === 'json' ? parseKVQuickFixJSON(jsonText, requiredKeys, optionalKeys) : null),
    [editMode, jsonText, requiredKeys, optionalKeys],
  );

  const emptyPasswordKeys = useMemo(() => {
    if (editMode === 'json') {
      if (!liveJsonParsed?.ok) return [];
      return requiredKeys.filter((k) => isSecretField(k) && !hasNonEmptyKVValue(liveJsonParsed.data[k]));
    }
    return requiredKeys.filter((k) => isSecretField(k) && !(values[k] || '').trim());
  }, [editMode, liveJsonParsed, requiredKeys, values]);

  const fillMissingPasswords = () => {
    if (editMode === 'json') {
      const parsed = parseKVQuickFixJSON(jsonText, requiredKeys, optionalKeys);
      if (!parsed.ok) {
        setErr(tr('请先修正 JSON 语法后再自动生成密码', 'Fix JSON syntax before generating passwords'));
        return;
      }
      const next = { ...parsed.data };
      for (const k of emptyPasswordKeys) {
        next[k] = generateStrongSecret(24);
      }
      setJsonText(JSON.stringify(next, null, 2));
      return;
    }
    setValues((prev) => {
      const next = { ...prev };
      for (const k of emptyPasswordKeys) {
        next[k] = generateStrongSecret(24);
      }
      return next;
    });
    setRevealed((prev) => {
      const next = { ...prev };
      for (const k of emptyPasswordKeys) next[k] = true;
      return next;
    });
  };

  const handleModeChange = (nextMode: 'form' | 'json') => {
    if (nextMode === editMode) return;
    setErr('');
    if (nextMode === 'json') {
      setJsonText(
        serializeKVQuickFixToJSON({
          existingData,
          requiredKeys,
          optionalKeys,
          values,
          extraRows,
        }),
      );
      setEditMode('json');
      return;
    }

    const parsed = parseKVQuickFixJSON(jsonText, requiredKeys, optionalKeys, { requireFlatForForm: true });
    if (!parsed.ok) {
      if (parsed.errorCode === 'invalid_json') {
        setErr(tr('当前 JSON 语法不合法，请修正后再切换到表单模式', 'Invalid JSON syntax; fix errors before switching to Form mode'));
      } else if (parsed.errorCode === 'not_object') {
        setErr(tr('JSON 顶层必须是键值对对象才能切换到表单模式', 'Top-level JSON must be a key-value object to switch to Form mode'));
      } else {
        setErr(tr('包含嵌套对象或数组，请继续在 JSON 源码模式下编辑', 'Contains nested objects or arrays; edit in Raw JSON mode'));
      }
      return;
    }
    setExistingData({});
    setValues(parsed.values);
    setExtraRows(parsed.extraRows);
    if (parsed.hasFilledOptional) setShowOptional(true);
    setEditMode('form');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!action?.vault_cluster_id || !action.mount || !action.secret_path || saving) return;
    setErr('');

    let payloadData: Record<string, any>;
    if (editMode === 'json') {
      const parsed = parseKVQuickFixJSON(jsonText, requiredKeys, optionalKeys);
      if (!parsed.ok) {
        setErr(
          parsed.errorCode === 'not_object'
            ? tr('JSON 顶层必须是键值对对象，例如 {"key": "value"}', 'Top-level JSON must be a key-value object, e.g. {"key": "value"}')
            : tr('KV 数据必须是合法 JSON', 'KV data must be valid JSON'),
        );
        return;
      }
      const missingInputs = findMissingRequiredKeys(parsed.data, requiredKeys);
      if (missingInputs.length > 0) {
        setErr(
          tr(
            `请先填写必填字段：${missingInputs.join('、')}`,
            `Please fill required field(s): ${missingInputs.join(', ')}`,
          ),
        );
        return;
      }
      payloadData = parsed.data;
    } else {
      const missingInputs = findMissingRequiredKeys(values, requiredKeys);
      if (missingInputs.length > 0) {
        setErr(
          tr(
            `请先填写必填字段：${missingInputs.join('、')}`,
            `Please fill required field(s): ${missingInputs.join(', ')}`,
          ),
        );
        return;
      }
      payloadData = buildKVQuickFixPayload({
        existingData,
        requiredKeys,
        optionalKeys,
        values,
        extraRows,
      });
    }

    if (Object.keys(payloadData).length === 0) {
      setErr(tr('请至少填写一个密钥字段', 'Please provide at least one secret field'));
      return;
    }

    setSaving(true);
    try {
      await writeKV(action.vault_cluster_id, action.mount, action.secret_path, { data: payloadData, cas });
      await Promise.resolve(onFixed());
      toast.success(
        tr(
          `已写入 Vault 密钥 ${action.mount}/${action.secret_path}`,
          `Saved Vault secret ${action.mount}/${action.secret_path}`,
        ),
      );
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('写入 Vault 密钥失败', 'Failed to write Vault secret'));
    } finally {
      setSaving(false);
    }
  };

  const renderField = (key: string, required: boolean) => {
    const secret = isSecretField(key);
    const shown = Boolean(revealed[key]);
    const hintObj = secretHints?.[key];
    const placeholder =
      (locale === 'en' ? hintObj?.placeholderEn || hintObj?.placeholder : hintObj?.placeholder) ||
      (secret ? tr('输入密钥值', 'Enter secret value') : tr(`输入 ${key}`, `Enter ${key}`));
    const hintText = locale === 'en' ? hintObj?.hintEn || hintObj?.hint : hintObj?.hint;
    // 字段状态跟随当前输入，避免沿用打开弹窗前的缺失检查结果。
    const isFilled = hasNonEmptyKVValue(values[key]);
    const isMissing = required && !isFilled;

    return (
      <div key={key} className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <label className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">
            <span>{key}</span>
            {required && <span className="text-rose-500">*</span>}
            {isMissing && <Badge tone="red">{tr('缺失', 'Missing')}</Badge>}
            {isFilled && <Badge tone="green">{tr('已填', 'OK')}</Badge>}
          </label>
          {hintText && <span className="text-[11px] text-slate-400 dark:text-slate-500">{hintText}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type={secret && !shown ? 'password' : 'text'}
            value={values[key] ?? ''}
            disabled={saving}
            onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
            placeholder={placeholder}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          {secret && (
            <>
              <button
                type="button"
                title={shown ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                onClick={() => setRevealed((prev) => ({ ...prev, [key]: !prev[key] }))}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
              <Button
                type="button"
                size="sm"
                disabled={saving}
                title={tr('随机生成 24 位强密钥', 'Generate 24-char random secret')}
                onClick={() => {
                  setValues((prev) => ({ ...prev, [key]: generateStrongSecret(24) }));
                  setRevealed((prev) => ({ ...prev, [key]: true }));
                }}
              >
                <Dices className="h-3.5 w-3.5" />
                <span>{tr('随机生成', 'Generate')}</span>
              </Button>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      title={tr(
        `写入 Vault 密钥 · ${action?.mount || 'secret'}/${action?.secret_path || ''}`,
        `Write Vault Secret · ${action?.mount || 'secret'}/${action?.secret_path || ''}`,
      )}
      onClose={saving ? () => {} : onClose}
      wide
    >
      {!action ? null : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 text-xs">
          <ErrorAlert message={err} onClose={() => setErr('')} />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <KeyRound className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>
                {tr('Vault 集群：', 'Vault Cluster: ')}
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  {action.vault_cluster || action.vault_cluster_id}
                </strong>
              </span>
              <span>·</span>
              <code className="font-mono text-slate-800 dark:text-slate-200">
                {action.mount}/{action.secret_path}
              </code>
              {cas > 0 && <Badge tone="blue">{tr(`更新 v${cas}（保留已有字段）`, `Updating v${cas} (preserves existing keys)`)}</Badge>}
            </div>
            {emptyPasswordKeys.length > 0 && (
              <Button type="button" size="sm" onClick={fillMissingPasswords}>
                <Dices className="h-3.5 w-3.5" />
                <span>{tr('一键生成缺失密码', 'Generate Missing Passwords')}</span>
              </Button>
            )}
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr('正在读取当前密钥状态…', 'Loading current secret state...')}</span>
            </div>
          ) : (
            <div className="space-y-4">
              <SectionTabs
                variant="underline"
                tabs={[
                  { id: 'form', label: tr('键值对表单', 'Key-Value Form') },
                  { id: 'json', label: tr('JSON 源码', 'Raw JSON') },
                ]}
                active={editMode}
                onChange={(next) => handleModeChange(next as 'form' | 'json')}
              />

              {editMode === 'json' ? (
                <div className="space-y-3">
                  <CodeEditor
                    label={tr('Secret 数据（JSON）', 'Secret Data (JSON)')}
                    value={jsonText}
                    onChange={setJsonText}
                    height="260px"
                    readOnly={saving}
                  />
                  {requiredKeys.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/40">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        {tr('模板必填字段：', 'Required fields:')}
                      </span>
                      {requiredKeys.map((k) => {
                        const ok = liveJsonParsed?.ok && hasNonEmptyKVValue(liveJsonParsed.data[k]);
                        return (
                          <Badge key={k} tone={ok ? 'green' : 'red'}>
                            <span className="font-mono">{k}</span>
                            <span className="ml-1">{ok ? tr('已填', 'OK') : tr('缺失', 'Missing')}</span>
                          </Badge>
                        );
                      })}
                    </div>
                  )}
                  {liveJsonParsed && !liveJsonParsed.ok && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      {liveJsonParsed.errorCode === 'not_object'
                        ? tr('顶层必须是 JSON 对象（{ "key": "value" }）。', 'Top-level value must be a JSON object ({ "key": "value" }).')
                        : tr('当前 JSON 语法尚未闭合或有误，请检查括号与引号。', 'JSON syntax is incomplete or invalid; check braces and quotes.')}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  {requiredKeys.length > 0 && (
                    <div className="space-y-3">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">
                        {tr('模板必需字段', 'Required Fields')}
                      </div>
                      <div className="space-y-2.5">{requiredKeys.map((k) => renderField(k, true))}</div>
                    </div>
                  )}

                  {optionalKeys.length > 0 && (
                    <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-3 dark:border-slate-800 dark:bg-slate-950/30">
                      <button
                        type="button"
                        onClick={() => setShowOptional((v) => !v)}
                        className="flex w-full items-center justify-between text-left font-medium text-slate-700 dark:text-slate-200"
                      >
                        <span>
                          {tr(`可选字段（${optionalKeys.length} 项）`, `Optional Fields (${optionalKeys.length})`)}
                        </span>
                        <span className="text-[11px] text-indigo-600 dark:text-indigo-400">
                          {showOptional ? tr('收起', 'Hide') : tr('展开填写', 'Expand')}
                        </span>
                      </button>
                      {showOptional && <div className="mt-3 space-y-2.5">{optionalKeys.map((k) => renderField(k, false))}</div>}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-600 dark:text-slate-300">
                        {tr('附加自定义字段（可选）', 'Additional Custom Fields (Optional)')}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        disabled={saving}
                        onClick={() =>
                          setExtraRows((prev) => [...prev, { id: `${Date.now()}-${prev.length}`, key: '', value: '' }])
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{tr('添加字段', 'Add Field')}</span>
                      </Button>
                    </div>
                    {extraRows.map((row) => (
                      <div key={row.id} className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
                        <input
                          value={row.key}
                          disabled={saving}
                          onChange={(e) =>
                            setExtraRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)))
                          }
                          placeholder={tr('字段名', 'Key')}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <input
                          value={row.value}
                          disabled={saving}
                          onChange={(e) =>
                            setExtraRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)))
                          }
                          placeholder={tr('字段值', 'Value')}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => setExtraRows((prev) => prev.filter((r) => r.id !== row.id))}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" disabled={saving} onClick={onClose}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={saving} disabled={loading}>
              <KeyRound className="h-3.5 w-3.5" />
              <span>{tr('写入 Vault', 'Save to Vault')}</span>
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
