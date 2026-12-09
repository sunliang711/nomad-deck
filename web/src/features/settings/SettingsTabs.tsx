import { type SettingsTabId } from '../../lib/settingsCatalog';
import { SectionTabs } from '../../components/UI';
import type { SettingsPageState } from './useSettingsPage';

/** Settings section tabs. */
export function SettingsTabs({ v }: { v: SettingsPageState }) {
  const { smtp, proxy, tab, setTab, tabBadge, isAdmin, tr } = v;
  return (
    <SectionTabs
      tabs={[
        { id: 'general', label: tr('基础与调度', 'General'), badge: tabBadge('general') },
        { id: 'releases', label: tr('版本与分发源', 'Releases'), title: tr('控制 Nomad / Vault / Docker 默认版本、镜像源与下载限速', 'Configure default Nomad / Vault / Docker versions, mirrors, and rate limits'), badge: tabBadge('releases') },
        {
          id: 'cache',
          label: tr('安装包缓存', 'Release Cache'),
          title: tr('查看控制面缓存的 Nomad / Vault / CNI / Docker 安装包、占用空间与清理规则', 'View cached Nomad / Vault / CNI / Docker packages, disk usage, and cleanup rules'),
          badge: tabBadge('cache'),
        },
        { id: 'clusters', label: tr('集群与快照', 'Clusters & Snapshots'), title: tr('管理 Raft 快照目录与保留数、证书告警阈值及终端超时', 'Configure Raft snapshot storage, cert expiry alerts, and terminal timeouts'), badge: tabBadge('clusters') },
        {
          id: 'proxy',
          label: tr('下载代理', 'Download Proxy'),
          title: tr('配置控制面访问 HashiCorp / GitHub / Release 下载时使用的代理与默认生效范围', 'Configure outbound proxy for HashiCorp, GitHub, and release downloads'),
          badge: tabBadge('proxy', proxy.configured ? tr('已启用', 'Enabled') : tr('直连', 'Direct')),
        },
        {
          id: 'notifications',
          label: tr('消息通知', 'Notifications'),
          title: tr('配置 SMTP 邮件通知服务器并选择需要推送告警的集群、巡检与安全事件', 'Configure SMTP relay and subscribe to cluster, cron, backup, and security events'),
          badge: tabBadge('notifications', smtp.enabled ? tr('已启用', 'Enabled') : tr('未启用', 'Off')),
        },
        {
          id: 'editor',
          label: tr('编辑器偏好', 'Editor Preferences'),
          title: tr('配置多行文本框的 Vim 模式与 Tab 缩进方式（仅保存在当前浏览器）', 'Configure Vim mode and Tab indentation for multiline editors (browser-local only)'),
          badge: tabBadge('editor'),
        },
        ...(isAdmin
          ? [
              {
                id: 'security',
                label: tr('主密钥与安全', 'Master Key & Security'),
                title: tr('用于加密数据库中 SSH 私钥、Vault 解封密钥和灾备凭据的主密钥状态与轮换', 'Status and rotation for the master key encrypting SSH keys, Vault unseal keys, and backup secrets'),
                badge: tabBadge('security'),
              },
            ]
          : []),
      ]}
      active={tab}
      onChange={(id) => setTab(id as SettingsTabId)}
    />
  );
}
