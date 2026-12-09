import React, { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { Button } from './Button';
import { ErrorAlert } from './Feedback';
import { Modal } from './Modal';
import { SecretInput } from './SecretInput';

export function PasswordConfirmModal({
  open,
  title,
  description,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  onConfirm: (password: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setPw('');
      setErr('');
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await onConfirm(pw);
      setPw('');
      onClose();
    } catch (ex: any) {
      setErr(ex?.message || tr('操作失败', 'Operation failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title={title} onClose={onClose} size="md" busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        {description && <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">{description}</p>}
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <SecretInput
          label={tr('当前管理员密码（二次验证）', 'Current Admin Password (Verification)')}
          required
          data-autofocus
          value={pw}
          onChangeValue={setPw}
          resetKey={open}
        />
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? tr('验证中...', 'Verifying...') : tr('确认执行', 'Confirm')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
