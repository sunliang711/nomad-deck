# 节点应急凭据

节点应急凭据用于在 NomadDeck 控制面不可用时，通过原生 CLI 独立管理 Nomad 或 Vault 集群。该功能仅由管理员手动触发，不参与集群初始化、部署、扩容、证书轮换或定时任务。

## 生成与覆盖

在 Nomad 或 Vault 集群的「集群运维」页面点击「生成节点应急凭据」，填写当前管理员密码，并设置、确认至少 12 个字符的独立加密密码。为兼容 OpenSSL 交互输入，密码不得超过 511 字节，不得包含换行或空字符。密码仅用于本次任务，不持久化。

Nomad 将应急包写入所有已安装的 Server 节点，包括 Server+Client 节点，纯 Client 不保存应急包。Vault 将应急包写入所有已安装的集群节点。

固定输出位置为：

- Nomad：`/opt/nomad-deck/nomad/recovery/emergency-credentials.tar.gz`
- Vault：`/opt/nomad-deck/vault/recovery/emergency-credentials.tar.gz`

目录权限为 `0700`，文件归属为 `root:root`，权限为 `0600`。同一集群的一次导出向各目标节点写入相同的包。每个节点通过临时文件和原子替换覆盖前一次输出。单个节点失败不阻止其余节点写入，后台运维任务逐节点记录结果；部分失败时任务整体标记失败。

重复生成不吊销已有 Token。已经解压的文件和复制到其他位置的包不会自动更新。发生 Token 替换、Vault Rekey 或相关 TLS 材料更新后，应重新手动生成。

## 包内内容

外层压缩包包含可直接阅读的 `README.md` 和加密文件 `credentials-v1.tar.enc`。说明文档包含 OpenSSL 解密命令、CLI 连接命令，以及 Vault 解封步骤。

解密后的归档包含：

- `metadata.json`：集群标识、名称、类型、导出时间及 API 地址列表。
- `token`：完整的最高权限 Token。
- `env.sh`：在凭据目录执行的 CLI 环境变量脚本。
- `ca.pem`：启用 TLS 时的 CA 证书链。
- `client.pem` 与 `client-key.pem`：Nomad 启用客户端证书认证时所需的证书与私钥。
- `unseal-keys.json`：仅 Vault 包含，记录导出时生效的解封密钥代际、分片总数、解封阈值与全部分片。

Nomad 使用现有 Management Token，生成前在线验证其类型与有效性。Vault 为每次导出独立生成无过期时间的 Root Token，既有日常运维 Token、初始化 Root Token 吊销流程和 Token 续期任务保持原样。若新签发的 Token 未成功写入任何节点，任务尝试吊销该 Token；至少一个节点成功写入时保留该 Token。

## 固定加密格式

格式 v1 使用 AES-256-CBC、PBKDF2-HMAC-SHA256、600000 次迭代、8 字节随机盐及 PKCS#7 填充。文件为标准 OpenSSL `enc` 的 `Salted__` 格式。算法与参数固定，随机盐每次重新生成。不附加 HMAC、签名或其他篡改校验。

解密需要 OpenSSL 1.1.1 或更高版本。以 root 登录节点，进入应急包所在目录执行：

```sh
umask 077
mkdir -p emergency-recovery
tar -xzf emergency-credentials.tar.gz -C emergency-recovery
cd emergency-recovery
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \
  -in credentials-v1.tar.enc -out credentials.tar && \
  tar -xf credentials.tar
```

在交互提示中输入导出密码。OpenSSL 3.2 或更高版本也可显式添加 `-saltlen 8`；旧版本不支持此参数，默认使用 8 字节盐。解密失败时不执行解包，删除未完成的 `credentials.tar` 后重新核对密码。

## 独立使用

在解密后的目录执行 `. ./env.sh`。该脚本加载 Token、API 地址和适用的 TLS 材料。目标 API 不可达时，可从 `metadata.json` 中选择其他节点地址，调整 `NOMAD_ADDR` 或 `VAULT_ADDR`。

Nomad 可通过 `nomad acl token self`、`nomad server members` 和 `nomad job status` 验证访问。Vault 可通过 `vault token lookup` 和 `vault status` 验证访问。

Vault 封存时，针对每个待解封节点设置 `VAULT_ADDR`，执行 `vault operator unseal`，在交互提示中依次输入 `unseal-keys.json` 中不同的有效分片，直到达到阈值。Root Token 本身不能替代解封分片。Rekey 后仅新代际分片可用于解封，发生变化后需要重新导出。
