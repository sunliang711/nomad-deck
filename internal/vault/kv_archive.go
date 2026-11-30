package vault

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/crypto/argon2"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
)

const (
	// KVArchiveMaxBytes bounds the downloaded and uploaded archive.
	KVArchiveMaxBytes = 16 << 20
	kvArchiveMaxPaths = 10000
	kvArchiveFormat   = "nomad-deck-vault-kv-v2/1"
	kvArchiveMagic    = "NDKV1\x00"
	kvArchiveSaltSize = 16
)

type kvArchiveEntry struct {
	Path string                     `json:"path"`
	Data map[string]json.RawMessage `json:"data"`
}

type kvArchive struct {
	Format  string           `json:"format"`
	Entries []kvArchiveEntry `json:"entries"`
}

// KVReadMigrationData preserves JSON numeric precision in portable workload archives.
func (c *Client) KVReadMigrationData(ctx context.Context, mount, path string) (map[string]any, error) {
	var response struct {
		Data struct {
			Data map[string]json.RawMessage `json:"data"`
		} `json:"data"`
	}
	err := c.Request(ctx, http.MethodGet, escapePath(mount)+"/data/"+escapePath(path), nil, &response)
	if err != nil || response.Data.Data == nil {
		return nil, err
	}
	data := make(map[string]any, len(response.Data.Data))
	for key, value := range response.Data.Data {
		data[key] = value
	}
	return data, nil
}

// KVImportResult reports which writes succeeded or need attention. Paths are relative to the target directory.
type KVImportResult struct {
	Imported int      `json:"imported"`
	Skipped  int      `json:"skipped"`
	Failed   []string `json:"failed"`
}

// kvArchiveCipher derives the version 1 archive key from a fixed-cost Argon2id setup.
func kvArchiveCipher(passphrase string, salt []byte) (cipher.AEAD, error) {
	key := argon2.IDKey([]byte(passphrase), salt, 3, 64*1024, 4, 32)
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// encodeKVArchive serializes the archive, optionally authenticating its header and encrypting its payload.
func encodeKVArchive(archive kvArchive, passphrase string) ([]byte, error) {
	plain, err := json.Marshal(archive)
	if err != nil {
		return nil, err
	}
	if passphrase == "" {
		return plain, nil
	}
	salt := make([]byte, kvArchiveSaltSize)
	rand.Read(salt)
	gcm, err := kvArchiveCipher(passphrase, salt)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	rand.Read(nonce)
	header := append([]byte(kvArchiveMagic), salt...)
	header = append(header, nonce...)
	return gcm.Seal(header, nonce, plain, header), nil
}

// decodeKVArchive authenticates encrypted input before parsing any secret values.
func decodeKVArchive(data []byte, passphrase string) (kvArchive, error) {
	var archive kvArchive
	if len(data) > KVArchiveMaxBytes {
		return archive, kvArchiveTooLarge()
	}
	if bytes.HasPrefix(data, []byte(kvArchiveMagic)) {
		const saltEnd = len(kvArchiveMagic) + kvArchiveSaltSize
		const headerEnd = saltEnd + 12
		if len(data) < headerEnd+16 {
			return archive, badRequest("加密的 KV 备份文件不完整")
		}
		if passphrase == "" {
			return archive, badRequest("此 KV 备份已加密，请输入导出时设置的密码")
		}
		gcm, err := kvArchiveCipher(passphrase, data[len(kvArchiveMagic):saltEnd])
		if err != nil {
			return archive, err
		}
		data, err = gcm.Open(nil, data[saltEnd:headerEnd], data[headerEnd:], data[:headerEnd])
		if err != nil {
			return archive, badRequest("KV 备份密码不正确，或文件已损坏")
		}
	}
	if err := json.Unmarshal(data, &archive); err != nil || archive.Format != kvArchiveFormat || len(archive.Entries) == 0 {
		return archive, badRequest("请选择有效的 NomadDeck KV 备份文件")
	}
	if len(archive.Entries) > kvArchiveMaxPaths {
		return archive, kvArchiveTooLarge()
	}
	seen := make(map[string]struct{}, len(archive.Entries))
	for _, entry := range archive.Entries {
		if !validKVArchivePath(entry.Path) || entry.Data == nil {
			return archive, badRequest("KV 备份含有无效的密钥路径或数据")
		}
		if _, exists := seen[entry.Path]; exists {
			return archive, badRequest("KV 备份含有重复的密钥路径")
		}
		seen[entry.Path] = struct{}{}
	}
	return archive, nil
}

// validKVArchivePath accepts exact relative paths and rejects control characters and traversal.
func validKVArchivePath(path string) bool {
	normalized, err := cleanPath(path)
	return err == nil && path != "" && normalized == path && len(path) <= 4096 && strings.IndexFunc(path, unicode.IsControl) < 0
}

// joinKVArchivePath keeps a validated relative archive path inside the selected directory.
func joinKVArchivePath(directory, path string) string {
	if directory == "" {
		return path
	}
	return directory + "/" + path
}

// kvArchiveTooLarge returns a common error for archives exceeding the transfer limits.
func kvArchiveTooLarge() error {
	return &auth.Error{Status: http.StatusRequestEntityTooLarge, Code: "kv_archive_too_large", Message: "KV 备份超过 16 MiB 或路径数量超过上限，请按子目录分批操作"}
}

// kvArchiveTarget validates the target directory, passphrase length and KV engine version.
func (s *Service) kvArchiveTarget(ctx context.Context, clusterID, mount, dir, passphrase string) (*Client, *cluster, string, string, error) {
	if len(passphrase) > 1024 {
		return nil, nil, "", "", badRequest("KV 备份密码过长")
	}
	c, cl, m, p, v2, err := s.kvTarget(ctx, clusterID, mount, dir, false)
	if err != nil {
		return nil, nil, "", "", err
	}
	if !v2 {
		return nil, nil, "", "", badRequest("请选择 KV v2 挂载")
	}
	if p != "" && !validKVArchivePath(p) {
		return nil, nil, "", "", badRequest("KV 目录路径不合法")
	}
	return c, cl, m, p, nil
}

// collectKVArchive traverses the directory and captures each currently readable secret without changing JSON number precision.
func collectKVArchive(ctx context.Context, c *Client, mount, directory string) (kvArchive, error) {
	archive := kvArchive{Format: kvArchiveFormat}
	dirs := []string{""}
	var size, paths int
	for len(dirs) > 0 {
		rel := dirs[len(dirs)-1]
		dirs = dirs[:len(dirs)-1]
		keys, err := c.KVList(ctx, mount, joinKVArchivePath(directory, rel), true)
		if err != nil {
			return archive, &auth.Error{Status: http.StatusBadGateway, Code: "kv_archive_list_failed", Message: "无法读取 Vault KV 目录"}
		}
		paths += len(keys)
		if paths > kvArchiveMaxPaths {
			return archive, kvArchiveTooLarge()
		}
		for _, key := range keys {
			name := strings.TrimSuffix(key, "/")
			path := joinKVArchivePath(rel, name)
			if strings.Contains(name, "/") || name == "" || !validKVArchivePath(path) {
				return archive, badRequest("Vault KV 目录包含无效路径")
			}
			if strings.HasSuffix(key, "/") {
				dirs = append(dirs, path)
				continue
			}
			var response struct {
				Data struct {
					Data map[string]json.RawMessage `json:"data"`
				} `json:"data"`
			}
			p := escapePath(mount) + "/data/" + escapePath(joinKVArchivePath(directory, path))
			err := c.Request(ctx, http.MethodGet, p, nil, &response)
			// Vault lists metadata for deleted or destroyed secrets without readable current values.
			if StatusOf(err) == http.StatusNotFound {
				continue
			}
			if err != nil || response.Data.Data == nil {
				return archive, &auth.Error{Status: http.StatusBadGateway, Code: "kv_archive_read_failed", Message: "无法读取 Vault KV 密钥内容"}
			}
			entry := kvArchiveEntry{Path: path, Data: response.Data.Data}
			encoded, err := json.Marshal(entry)
			if err != nil {
				return archive, err
			}
			size += len(encoded) + 1
			if size > KVArchiveMaxBytes {
				return archive, kvArchiveTooLarge()
			}
			archive.Entries = append(archive.Entries, entry)
		}
	}
	if len(archive.Entries) == 0 {
		return archive, badRequest("当前目录没有可导出的 KV 密钥")
	}
	sort.Slice(archive.Entries, func(i, j int) bool { return archive.Entries[i].Path < archive.Entries[j].Path })
	return archive, nil
}

// KVExport returns a portable archive of the selected KV v2 directory and its subdirectories.
func (s *Service) KVExport(ctx context.Context, actor audit.Actor, clusterID, mount, dir, passphrase string) (data []byte, err error) {
	c, cl, m, p, err := s.kvArchiveTarget(ctx, clusterID, mount, dir, passphrase)
	if err != nil {
		return nil, err
	}
	var archive kvArchive
	defer func() {
		_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "vault.kv_export", ResourceType: "cluster", ResourceID: clusterID,
			ResourceName: cl.Name, Summary: map[string]any{"mount": m, "path": p, "count": len(archive.Entries), "encrypted": passphrase != ""}, Err: err})
	}()
	archive, err = collectKVArchive(ctx, c, m, p)
	if err != nil {
		return nil, err
	}
	data, err = encodeKVArchive(archive, passphrase)
	if len(data) > KVArchiveMaxBytes {
		return nil, kvArchiveTooLarge()
	}
	return data, err
}

// restoreKVArchive creates missing paths using CAS=0 to protect existing and soft-deleted secrets.
func restoreKVArchive(ctx context.Context, c *Client, mount, dir string, archive kvArchive) (KVImportResult, error) {
	result := KVImportResult{Failed: []string{}}
	for _, entry := range archive.Entries {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		data := make(map[string]any, len(entry.Data))
		for key, value := range entry.Data {
			data[key] = value
		}
		_, err := c.KVWrite(ctx, mount, joinKVArchivePath(dir, entry.Path), true, data, 0)
		var vaultError *APIError
		switch {
		case err == nil:
			result.Imported++
		case errors.As(err, &vaultError) && vaultError.HasMessage("check-and-set parameter did not match"):
			result.Skipped++
		default:
			result.Failed = append(result.Failed, entry.Path)
		}
	}
	return result, nil
}

// KVImport validates the entire archive before attempting any writes to the target directory.
func (s *Service) KVImport(ctx context.Context, actor audit.Actor, clusterID, mount, dir, passphrase string, data []byte) (result KVImportResult, err error) {
	c, cl, m, p, err := s.kvArchiveTarget(ctx, clusterID, mount, dir, passphrase)
	if err != nil {
		return result, err
	}
	defer func() {
		auditErr := err
		if auditErr == nil && len(result.Failed) > 0 {
			auditErr = errors.New("one or more KV writes failed")
		}
		_ = s.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "vault.kv_import", ResourceType: "cluster", ResourceID: clusterID,
			ResourceName: cl.Name, Summary: map[string]any{"mount": m, "path": p, "imported": result.Imported, "skipped": result.Skipped, "failed": len(result.Failed)}, Err: auditErr})
	}()
	archive, err := decodeKVArchive(data, passphrase)
	if err != nil {
		return result, err
	}
	for _, entry := range archive.Entries {
		if !validKVArchivePath(joinKVArchivePath(p, entry.Path)) {
			return result, badRequest("导入后的 KV 密钥路径过长或不合法")
		}
	}
	return restoreKVArchive(ctx, c, m, p, archive)
}
