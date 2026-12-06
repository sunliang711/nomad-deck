package nodecredentials

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/db"
)

func archiveContents(t *testing.T, data []byte) map[string][]byte {
	t.Helper()
	r := tar.NewReader(bytes.NewReader(data))
	files := map[string][]byte{}
	for {
		h, err := r.Next()
		if err == io.EOF {
			return files
		}
		if err != nil {
			t.Fatal(err)
		}
		if h.Mode != 0600 || h.Typeflag != tar.TypeReg {
			t.Fatalf("unexpected archive file mode: %s", h.Name)
		}
		files[h.Name], err = io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
	}
}

func opensslBinary(t *testing.T) string {
	t.Helper()
	for _, candidate := range []string{os.Getenv("ND_OPENSSL_BIN"), "/opt/homebrew/opt/openssl@3/bin/openssl", "openssl"} {
		if candidate == "" {
			continue
		}
		path, err := exec.LookPath(candidate)
		if err != nil {
			continue
		}
		out, err := exec.Command(path, "version").Output()
		if err == nil && strings.HasPrefix(string(out), "OpenSSL ") {
			return path
		}
	}
	t.Skip("OpenSSL 1.1.1+ not installed")
	return ""
}

func TestBuildOpenSSLInteroperability(t *testing.T) {
	bin := opensslBinary(t)
	for _, product := range []string{"nomad", "vault"} {
		t.Run(product, func(t *testing.T) {
			passphrase := []byte("中'文123")
			p := Payload{ClusterID: "cluster-id", ClusterName: "生产集群", Product: product, CreatedAt: time.Now().UTC(),
				APIEndpoints: []string{"https://127.0.0.1:8200"}, Token: "secret-token-not-public", CACertPEM: "public-ca"}
			if product == "nomad" {
				p.ClientCertPEM, p.ClientKeyPEM = "client-cert", "private-client-key"
			} else {
				p.Unseal = &UnsealKeys{Generation: 2, KeyShares: 3, KeyThreshold: 2, Keys: []string{"share-one", "share-two", "share-three"}}
			}
			data, err := Build(p, passphrase)
			if err != nil {
				t.Fatal(err)
			}
			gz, err := gzip.NewReader(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			outer, err := io.ReadAll(gz)
			if err != nil {
				t.Fatal(err)
			}
			if err := gz.Close(); err != nil {
				t.Fatal(err)
			}
			for _, secret := range []string{p.Token, p.ClientKeyPEM, "share-one", string(passphrase)} {
				if secret != "" && bytes.Contains(outer, []byte(secret)) {
					t.Fatal("secret leaked into the outer archive")
				}
			}
			files := archiveContents(t, outer)
			if len(files) != 2 || !bytes.Contains(files["README.md"], []byte("openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256")) {
				t.Fatal("outer archive must contain the decryption instructions and encrypted payload")
			}
			if !bytes.HasPrefix(files[EncryptedFilename], []byte("Salted__")) {
				t.Fatal("missing standard OpenSSL header")
			}
			path := filepath.Join(t.TempDir(), EncryptedFilename)
			if err := os.WriteFile(path, files[EncryptedFilename], 0600); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(bin, "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-md", "sha256", "-in", path, "-pass", "stdin")
			cmd.Stdin = strings.NewReader(string(passphrase) + "\n")
			plain, err := cmd.Output()
			if err != nil {
				t.Fatalf("OpenSSL could not decrypt the exported archive: %v", err)
			}
			inner := archiveContents(t, plain)
			if string(inner["token"]) != p.Token+"\n" || string(inner["ca.pem"]) != p.CACertPEM {
				t.Fatal("decrypted credentials do not match")
			}
			var metadata Payload
			if err := json.Unmarshal(inner["metadata.json"], &metadata); err != nil || metadata.ClusterID != p.ClusterID {
				t.Fatal("invalid metadata")
			}
			if product == "nomad" && (string(inner["client-key.pem"]) != p.ClientKeyPEM || !bytes.Contains(inner["env.sh"], []byte("NOMAD_CLIENT_CERT"))) {
				t.Fatal("missing Nomad mTLS material")
			}
			if product == "vault" {
				var keys UnsealKeys
				if err := json.Unmarshal(inner["unseal-keys.json"], &keys); err != nil || keys.Generation != 2 || keys.KeyThreshold != 2 || len(keys.Keys) != 3 {
					t.Fatal("missing active Vault unseal generation")
				}
			}
			// 独立运行环境脚本，确认 Token 文件与 CLI 变量可直接配合使用。
			dir := t.TempDir()
			for name, content := range inner {
				if err := os.WriteFile(filepath.Join(dir, name), content, 0600); err != nil {
					t.Fatal(err)
				}
			}
			prefix := strings.ToUpper(product)
			env := exec.Command("/bin/sh", "-c", ". ./env.sh; printf '%s' \"$"+prefix+"_TOKEN\"")
			env.Dir = dir
			actual, err := env.Output()
			if err != nil || string(actual) != p.Token {
				t.Fatal("CLI environment script did not load the exported token")
			}
		})
	}
}

func TestEncryptionUsesFreshSalt(t *testing.T) {
	a, err := encrypt([]byte("same credentials"), []byte("same password"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := encrypt([]byte("same credentials"), []byte("same password"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(a[8:16], b[8:16]) || bytes.Equal(a, b) {
		t.Fatal("each export must use a fresh salt")
	}
}

func TestValidatePassphrase(t *testing.T) {
	for _, input := range []string{"", "short", "五个中文字", "long-password\n", "long-password\r", "long-password\x00", strings.Repeat("x", 512), strings.Repeat("密", 171)} {
		if ValidatePassphrase(input) == nil {
			t.Fatal("invalid passphrase was accepted")
		}
	}
	for _, input := range []string{"123456", "六个中文字符"} {
		if err := ValidatePassphrase(input); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOpenSSLInteractivePassphraseBoundary(t *testing.T) {
	bin := opensslBinary(t)
	for _, passphrase := range []string{strings.Repeat("x", 511), strings.Repeat("密", 170)} {
		if err := ValidatePassphrase(passphrase); err != nil {
			t.Fatal(err)
		}
		plain := []byte("emergency credentials at the interactive password boundary")
		encrypted, err := encrypt(plain, []byte(passphrase))
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), EncryptedFilename)
		if err := os.WriteFile(path, encrypted, 0600); err != nil {
			t.Fatal(err)
		}
		// 不指定 -pass，验证包内文档的默认交互输入方式。
		cmd := exec.Command(bin, "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-md", "sha256", "-in", path)
		cmd.Stdin = strings.NewReader(passphrase + "\n")
		got, err := cmd.Output()
		if err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("OpenSSL interactive decryption failed for %d-byte password: %v", len(passphrase), err)
		}
	}
}

func TestMembersExcludeUninstalledAndPureClients(t *testing.T) {
	members := []*db.ClusterNode{
		{NodeID: "server", Role: "server", InstallState: "installed"},
		{NodeID: "both", Role: "server_client", InstallState: "installed"},
		{NodeID: "client", Role: "client", InstallState: "installed"},
		{NodeID: "pending", Role: "server", InstallState: "pending"},
	}
	got := Members(members, "nomad")
	if len(got) != 2 || got[0].NodeID != "server" || got[1].NodeID != "both" {
		t.Fatal("unexpected Nomad credential destinations")
	}
	if got := Members([]*db.ClusterNode{{Role: "raft_node", InstallState: "installed"}}, "vault"); len(got) != 1 {
		t.Fatal("Vault Raft nodes must receive credentials")
	}
}
