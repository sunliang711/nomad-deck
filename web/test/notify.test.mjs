import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSMTPPayload,
  defaultSMTPConfigState,
  hydrateSMTPConfigState,
  parseRecipients,
  SMTP_RULE_GROUPS,
  tlsPortHint,
  validateSMTPForm,
} from '../src/lib/notify.ts';

describe('notify helpers', () => {
  it('parses and deduplicates recipient addresses across separators', () => {
    assert.deepEqual(
      parseRecipients('ops@example.com, sec@example.com；OPS@example.com\n sre@example.com '),
      ['ops@example.com', 'sec@example.com', 'sre@example.com'],
    );
  });

  it('hydrates API payload cleanly without leaking stored password', () => {
    const state = hydrateSMTPConfigState({
      enabled: true,
      host: 'smtp.example.com',
      port: 465,
      tls_mode: 'tls',
      username: 'bot',
      password_set: true,
      from: 'bot@example.com',
      to: ['a@example.com', 'b@example.com'],
      rules: { backup_control_plane: 'always', secret_access: true },
    });
    assert.equal(state.enabled, true);
    assert.equal(state.password, '');
    assert.equal(state.password_set, true);
    assert.equal(state.to_text, 'a@example.com, b@example.com');
    assert.equal(state.rules.backup_control_plane, 'always');
    assert.equal(state.rules.secret_access, true);
    assert.equal(state.rules.cron_health_alert, true);
    assert.equal(state.rules.job_health_alert, true);
    assert.equal(state.rules.disk_space_alert, true);
    assert.equal(state.rules.system_proxy_check, true);

    const legacyOff = hydrateSMTPConfigState({ rules: { system_proxy_check: 'off' } });
    assert.equal(legacyOff.rules.system_proxy_check, false);
    const legacyFail = hydrateSMTPConfigState({ rules: { system_proxy_check: 'failure' } });
    assert.equal(legacyFail.rules.system_proxy_check, true);
  });

  it('builds SMTP update payload respecting clear_password and untouched secrets', () => {
    const base = defaultSMTPConfigState();
    base.enabled = true;
    base.host = ' mail.internal ';
    base.from = ' nd@internal ';
    base.to_text = 'ops@internal';

    const untouched = buildSMTPPayload(base);
    assert.equal('password' in untouched, false);
    assert.equal(untouched.host, 'mail.internal');
    assert.deepEqual(untouched.to, ['ops@internal']);

    base.password = 'new-pass';
    const withNew = buildSMTPPayload(base);
    assert.equal(withNew.password, 'new-pass');

    base.clear_password = true;
    const cleared = buildSMTPPayload(base);
    assert.equal(cleared.clear_password, true);
    assert.equal('password' in cleared, false);
  });

  it('validates server fields and detects common TLS port mismatches', () => {
    const state = defaultSMTPConfigState();
    assert.equal(validateSMTPForm(state, false, false), '');
    assert.notEqual(validateSMTPForm(state, true, true), '');
    state.host = 'smtp.example.com';
    state.from = 'nd@example.com';
    state.to_text = 'ops@example.com';
    assert.equal(validateSMTPForm(state, true, true), '');

    assert.equal(tlsPortHint('tls', 587), 'tls_on_587');
    assert.equal(tlsPortHint('starttls', 465), 'starttls_on_465');
    assert.equal(tlsPortHint('starttls', 587), '');
    assert.ok(SMTP_RULE_GROUPS.length >= 4);
  });
});
