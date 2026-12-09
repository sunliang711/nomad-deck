import {
  Button,
  ErrorAlert,
  Input,
  Modal,
  Select,
} from '../../../components/UI';
import { isDomainLiteral } from './rules';
import type { HostFirewallState } from './useHostFirewall';

/** Add or edit one allowlist rule. */
export function FirewallRuleModal({ v }: { v: HostFirewallState }) {
  const { tr, ruleModalOpen, setRuleModalOpen, editingRuleId, ruleForm, setRuleForm, ruleFormErr, setRuleFormErr, submitRuleForm } = v;
  return (
    <>
      {/* Add / Edit Rule Modal */}
      <Modal
        open={ruleModalOpen}
        onClose={() => setRuleModalOpen(false)}
        title={
          editingRuleId
            ? tr(`编辑 ${ruleForm.chain.toUpperCase()} 规则`, `Edit ${ruleForm.chain.toUpperCase()} Rule`)
            : tr(`添加 ${ruleForm.chain.toUpperCase()} 规则`, `Add ${ruleForm.chain.toUpperCase()} Rule`)
        }
      >
        <form onSubmit={submitRuleForm} className="space-y-4 text-xs">
          <ErrorAlert message={ruleFormErr} onClose={() => setRuleFormErr('')} />
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('来源（域名 / IPv4 / IPv6 / CIDR，留空表示任意来源的公开端口）', 'Source (Domain / IP / CIDR; leave blank for public port)')}
            </label>
            <Input
              value={ruleForm.src}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, src: e.target.value }))}
              placeholder={tr('例：office.example.com / 203.0.113.10 / 172.17.0.0/16', 'e.g. office.example.com / 203.0.113.10 / 172.17.0.0/16')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {tr('协议（留空表示全部端口）', 'Protocol (blank = all ports)')}
              </label>
              <Select
                value={ruleForm.proto}
                onChange={(e) =>
                  setRuleForm((prev) => ({
                    ...prev,
                    proto: e.target.value as '' | 'tcp' | 'udp',
                    dport: e.target.value ? prev.dport : '',
                  }))
                }
              >
                <option value="">{tr('全部端口（不限协议）', 'All Ports (Any Protocol)')}</option>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </Select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {ruleForm.chain === 'forward'
                  ? tr('目的端口（Docker 场景填容器内端口）', 'Dest Port (Container port for Docker)')
                  : tr('目的端口（支持逗号和区间）', 'Dest Port (comma / range supported)')}
              </label>
              <Input
                disabled={!ruleForm.proto}
                value={ruleForm.dport}
                onChange={(e) => setRuleForm((prev) => ({ ...prev, dport: e.target.value }))}
                placeholder={tr('例：22,443 或 8000-8100', 'e.g. 22,443 or 8000-8100')}
              />
            </div>
          </div>

          {ruleForm.src.trim() !== '' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('地址家族限定', 'Address Family')}
                </label>
                <Select
                  value={ruleForm.family}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      family: e.target.value as 'both' | 'v4only' | 'v6only',
                      v6_prefix: e.target.value === 'v4only' ? '' : prev.v6_prefix,
                    }))
                  }
                >
                  <option value="both">{tr('双栈（IPv4 + IPv6）', 'Dual Stack (IPv4 + IPv6)')}</option>
                  <option value="v4only">{tr('仅 IPv4（v4only）', 'IPv4 Only (v4only)')}</option>
                  <option value="v6only">{tr('仅 IPv6（v6only）', 'IPv6 Only (v6only)')}</option>
                </Select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('动态 IPv6 前缀收敛（仅域名，如 64）', 'Dynamic IPv6 Prefix (domain only, e.g. 64)')}
                </label>
                <Input
                  disabled={!isDomainLiteral(ruleForm.src) || ruleForm.family === 'v4only'}
                  value={ruleForm.v6_prefix}
                  onChange={(e) => setRuleForm((prev) => ({ ...prev, v6_prefix: e.target.value }))}
                  placeholder={tr('默认：/128 精确匹配', 'Default: /128 exact match')}
                />
              </div>
            </div>
          )}

          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('备注（可选）', 'Comment (optional)')}
            </label>
            <Input
              value={ruleForm.comment}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, comment: e.target.value }))}
              placeholder={tr('例：办公网出口 / Docker 容器出网', 'e.g. Office egress / Docker bridge')}
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button size="sm" onClick={() => setRuleModalOpen(false)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button size="sm" variant="primary" type="submit">
              {editingRuleId ? tr('更新规则', 'Update Rule') : tr('添加到列表', 'Add Rule')}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
