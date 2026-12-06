// Package nodecredentials 生成可使用 OpenSSL 独立解密的节点应急凭据包。
package nodecredentials

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/pbkdf2"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/sshx"
)

const (
	Filename          = "emergency-credentials.tar.gz"
	EncryptedFilename = "credentials-v1.tar.enc"
	Iterations        = 600000
	MinPassphrase     = 12
	// OpenSSL 交互输入使用有限缓冲区，预留末尾空字符。
	MaxPassphraseBytes = 511
	saltSize           = 8
)

// UnsealKeys 保存导出时生效的解封密钥代际。
type UnsealKeys struct {
	Generation   int      `json:"generation"`
	KeyShares    int      `json:"key_shares"`
	KeyThreshold int      `json:"key_threshold"`
	Keys         []string `json:"unseal_keys"`
}

// Payload 仅在生成任务的内存中使用，不进入任务参数或审计记录。
type Payload struct {
	ClusterID     string      `json:"cluster_id"`
	ClusterName   string      `json:"cluster_name"`
	Product       string      `json:"product"`
	CreatedAt     time.Time   `json:"created_at"`
	APIEndpoints  []string    `json:"api_endpoints"`
	Token         string      `json:"-"`
	CACertPEM     string      `json:"-"`
	ClientCertPEM string      `json:"-"`
	ClientKeyPEM  string      `json:"-"`
	Unseal        *UnsealKeys `json:"-"`
}

// ValidatePassphrase 保证口令可被 OpenSSL 交互式输入完整表达。
func ValidatePassphrase(passphrase string) error {
	if !utf8.ValidString(passphrase) || utf8.RuneCountInString(passphrase) < MinPassphrase || len(passphrase) > MaxPassphraseBytes {
		return cluster.BadRequest("加密密码至少 12 个字符，且不超过 511 字节")
	}
	if strings.ContainsAny(passphrase, "\x00\r\n") {
		return cluster.BadRequest("加密密码不能包含换行或空字符")
	}
	return nil
}

type archiveFile struct {
	name string
	data []byte
}

func tarFiles(files []archiveFile, createdAt time.Time) ([]byte, error) {
	var buf bytes.Buffer
	w := tar.NewWriter(&buf)
	for _, file := range files {
		if err := w.WriteHeader(&tar.Header{Name: file.name, Mode: 0600, Size: int64(len(file.data)), ModTime: createdAt}); err != nil {
			return nil, err
		}
		if _, err := w.Write(file.data); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// encrypt 固定使用 OpenSSL enc 的 Salted__ + 8 字节盐格式。
// 仅此手动应急导出使用 CBC，以兼容用户要求的原生 openssl 命令。
func encrypt(plain, passphrase []byte) ([]byte, error) {
	salt := make([]byte, saltSize)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	derived := pbkdf2.Key(passphrase, salt, Iterations, 48, sha256.New)
	defer clear(derived)
	block, err := aes.NewCipher(derived[:32])
	if err != nil {
		return nil, err
	}
	padding := aes.BlockSize - len(plain)%aes.BlockSize
	padded := make([]byte, len(plain)+padding)
	copy(padded, plain)
	for i := len(plain); i < len(padded); i++ {
		padded[i] = byte(padding)
	}
	defer clear(padded)
	out := make([]byte, 16+len(padded))
	copy(out, "Salted__")
	copy(out[8:16], salt)
	cipher.NewCBCEncrypter(block, derived[32:]).CryptBlocks(out[16:], padded)
	return out, nil
}

// Build 外层仅包含说明和密文，Token、分片和客户端私钥全部位于密文中。
func Build(p Payload, passphrase []byte) ([]byte, error) {
	if err := ValidatePassphrase(string(passphrase)); err != nil {
		return nil, err
	}
	if (p.Product != "nomad" && p.Product != "vault") || p.Token == "" || len(p.APIEndpoints) == 0 {
		return nil, fmt.Errorf("incomplete emergency credentials")
	}
	metadata, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return nil, err
	}
	files := []archiveFile{{"metadata.json", metadata}, {"token", []byte(p.Token + "\n")}}
	prefix := "NOMAD"
	if p.Product == "vault" {
		prefix = "VAULT"
	}
	env := "# 请在解密后的凭据目录中执行 . ./env.sh\nexport " + prefix + "_ADDR=" + sshx.Quote(p.APIEndpoints[0]) + "\nexport " + prefix + "_TOKEN=\"$(cat ./token)\"\n"
	if p.CACertPEM != "" {
		files = append(files, archiveFile{"ca.pem", []byte(p.CACertPEM)})
		env += "export " + prefix + "_CACERT=\"$PWD/ca.pem\"\n"
	}
	if p.ClientCertPEM != "" && p.ClientKeyPEM != "" {
		files = append(files, archiveFile{"client.pem", []byte(p.ClientCertPEM)}, archiveFile{"client-key.pem", []byte(p.ClientKeyPEM)})
		env += "export NOMAD_CLIENT_CERT=\"$PWD/client.pem\"\nexport NOMAD_CLIENT_KEY=\"$PWD/client-key.pem\"\n"
	}
	if p.Unseal != nil {
		keys, err := json.MarshalIndent(p.Unseal, "", "  ")
		if err != nil {
			return nil, err
		}
		files = append(files, archiveFile{"unseal-keys.json", keys})
	}
	files = append(files, archiveFile{"env.sh", []byte(env)})
	plain, err := tarFiles(files, p.CreatedAt)
	for _, file := range files {
		clear(file.data)
	}
	if err != nil {
		return nil, err
	}
	defer clear(plain)
	encrypted, err := encrypt(plain, passphrase)
	if err != nil {
		return nil, err
	}
	outer, err := tarFiles([]archiveFile{{"README.md", []byte(readme(p.Product))}, {EncryptedFilename, encrypted}}, p.CreatedAt)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write(outer); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func readme(product string) string {
	text := `# 节点应急凭据使用说明

本包为手动生成的导出快照。解密仅需要生成时设置的密码与 OpenSSL，无需 NomadDeck、控制面数据库或控制面主密钥。
同一节点上的后续导出覆盖 emergency-credentials.tar.gz；已经解压的文件及另行复制的包不会随之更新。密码、Token、解封分片或证书发生变化后，按需重新手动导出。

## 1. 解压外层包

以 root 登录节点并进入包所在目录，然后执行：

` + "```sh\numask 077\nmkdir -p emergency-recovery\ntar -xzf emergency-credentials.tar.gz -C emergency-recovery\ncd emergency-recovery\n```" + `

外层包含本说明 README.md 和密文 credentials-v1.tar.enc。

## 2. 使用 OpenSSL 解密

固定格式 v1：AES-256-CBC、PBKDF2-HMAC-SHA256、600000 次迭代、8 字节随机盐、PKCS#7 填充。密文使用 OpenSSL enc 的 Salted__ 文件头。每次生成使用不同的随机盐。
需要支持 -pbkdf2 的 OpenSSL 1.1.1 或更高版本；系统自带的旧 LibreSSL 不适用。

` + "```sh\nopenssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 \\\n  -in credentials-v1.tar.enc -out credentials.tar && \\\n  tar -xf credentials.tar\n```" + `

命令交互提示时输入生成本包时设置的加密密码。不要将密码直接写入命令参数。
对于 OpenSSL 3.2 或更高版本，也可显式添加 -saltlen 8；旧版本默认使用 8 字节盐，不支持该参数。
解密失败时删除未完成的 credentials.tar，核对密码后重试，不执行后续解包。

解密后 token 保存完整的最高权限 Token，metadata.json 保存集群信息与 API 地址列表，env.sh 提供 CLI 环境变量。启用 TLS 时还包含 ca.pem；Nomad 启用客户端证书认证时另含 client.pem 和 client-key.pem。

## 3. 使用最高权限 Token

在解密后的目录执行以下命令。API 地址不可达时，可从 metadata.json 的 api_endpoints 中选择另一个地址并调整环境变量。

`
	if product == "nomad" {
		return text + "```sh\n. ./env.sh\nnomad acl token self\nnomad server members\nnomad job status\n```\n\ntoken 为 Nomad Management Token。命令使用当前目录中的 CA 和客户端证书；证书到期后需要更新证书。\n"
	}
	return text + "```sh\n. ./env.sh\nvault token lookup\nvault status\n```\n\ntoken 为本次独立签发的无过期时间 Root Token，不依赖控制面续期。重复导出不会吊销旧 Token，也不会替换控制面的日常运维 Token。Root Token 仍可被管理员主动吊销。\n\n## 4. 解封 Vault\n\nunseal-keys.json 保存导出时生效的密钥代际、分片总数、解封阈值和全部分片。Root Token 本身不能代替解封分片。\n\n```sh\ncat unseal-keys.json\nvault operator unseal\n```\n\n对每个需要解封的节点设置 VAULT_ADDR，然后重复执行 vault operator unseal，在交互提示中依次输入不同分片，直到达到 key_threshold。解封命令不需要 Root Token。发生 Rekey 后需使用新代际分片；旧包无法解封已切换代际的集群。\n"
}
