package vault

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// TestKVArchiveCodec covers both formats and rejects unauthenticated encrypted data.
func TestKVArchiveCodec(t *testing.T) {
	archive := kvArchive{Format: kvArchiveFormat, Entries: []kvArchiveEntry{{
		Path: "apps/nested/sample",
		Data: map[string]json.RawMessage{"text": json.RawMessage(`"sample-value"`), "number": json.RawMessage(`9007199254740993`)},
	}}}
	for _, passphrase := range []string{"", "test backup password"} {
		encoded, err := encodeKVArchive(archive, passphrase)
		if err != nil {
			t.Fatal(err)
		}
		if contains := bytes.Contains(encoded, []byte("sample-value")); contains != (passphrase == "") {
			t.Fatalf("unexpected plaintext visibility for encrypted=%t", passphrase != "")
		}
		decoded, err := decodeKVArchive(encoded, passphrase)
		if err != nil || !reflect.DeepEqual(decoded, archive) {
			t.Fatalf("round trip did not preserve the archive: %v", err)
		}
		if passphrase == "" {
			continue
		}
		for _, wrongPassword := range []string{"", "wrong"} {
			if _, err := decodeKVArchive(encoded, wrongPassword); err == nil {
				t.Fatal("accepted an encrypted archive without its password")
			}
		}
		encoded[len(encoded)-1] ^= 1
		if _, err := decodeKVArchive(encoded, passphrase); err == nil {
			t.Fatal("accepted a modified ciphertext")
		}
	}
}

// TestDecodeKVArchiveValidation rejects invalid paths and archive schemas before writes are attempted.
func TestDecodeKVArchiveValidation(t *testing.T) {
	cases := map[string]string{
		"parent segment": `[{"path":"apps/../escape","data":{}}]`,
		"absolute path":  `[{"path":"/apps/escape","data":{}}]`,
		"empty segment":  `[{"path":"apps//escape","data":{}}]`,
		"control rune":   `[{"path":"apps/\u0000","data":{}}]`,
		"duplicate":      `[{"path":"apps/test","data":{}},{"path":"apps/test","data":{}}]`,
		"missing data":   `[{"path":"apps/test"}]`,
		"invalid data":   `[{"path":"apps/test","data":[]}]`,
		"empty archive":  `[]`,
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			data := []byte(`{"format":"` + kvArchiveFormat + `","entries":` + entries + `}`)
			if _, err := decodeKVArchive(data, ""); err == nil {
				t.Fatal("accepted an invalid archive")
			}
		})
	}
}

// TestKVArchiveTransfer exercises recursive export and create-only restore against the Vault HTTP contract.
func TestKVArchiveTransfer(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "LIST /v1/secret/metadata/source/":
			_, _ = io.WriteString(w, `{"data":{"keys":["own","sub/","deleted"]}}`)
		case "LIST /v1/secret/metadata/source/sub/":
			_, _ = io.WriteString(w, `{"data":{"keys":["nested"]}}`)
		case "GET /v1/secret/data/source/own":
			_, _ = io.WriteString(w, `{"data":{"data":{"precision":9007199254740993,"nested":{"keep":[false,null,"x"]}}}}`)
		case "GET /v1/secret/data/source/sub/nested":
			_, _ = io.WriteString(w, `{"data":{"data":{"key":"value"}}}`)
		case "GET /v1/secret/data/source/deleted":
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"data":{"data":null}}`)
		case "POST /v1/secret/data/destination/own", "POST /v1/secret/data/destination/sub/nested", "POST /v1/secret/data/destination/failed":
			var request struct {
				Data    map[string]json.RawMessage `json:"data"`
				Options struct {
					CAS *int `json:"cas"`
				} `json:"options"`
			}
			if json.NewDecoder(r.Body).Decode(&request) != nil || request.Options.CAS == nil || *request.Options.CAS != 0 {
				t.Errorf("write did not use CAS=0 for %s", r.URL.Path)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			switch {
			case strings.HasSuffix(r.URL.Path, "/own"):
				if string(request.Data["precision"]) != "9007199254740993" || string(request.Data["nested"]) != `{"keep":[false,null,"x"]}` {
					t.Errorf("JSON values changed during transfer")
				}
				_, _ = io.WriteString(w, `{"data":{"version":1}}`)
			case strings.HasSuffix(r.URL.Path, "/sub/nested"):
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"errors":["check-and-set parameter did not match the current version"]}`)
			default:
				w.WriteHeader(http.StatusForbidden)
				_, _ = io.WriteString(w, `{"errors":["permission denied"]}`)
			}
		default:
			t.Errorf("unexpected Vault request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer server.Close()
	client := &Client{Addr: server.URL, HTTP: server.Client()}
	archive, err := collectKVArchive(t.Context(), client, "secret", "source")
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.Entries) != 2 || archive.Entries[0].Path != "own" || archive.Entries[1].Path != "sub/nested" {
		t.Fatal("export did not preserve relative paths or skip deleted secrets")
	}
	archive.Entries = append(archive.Entries, kvArchiveEntry{Path: "failed", Data: map[string]json.RawMessage{}})
	result, err := restoreKVArchive(t.Context(), client, "secret", "destination", archive)
	if err != nil || result.Imported != 1 || result.Skipped != 1 || !reflect.DeepEqual(result.Failed, []string{"failed"}) {
		t.Fatalf("unexpected restore result: %+v (%v)", result, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	result, err = restoreKVArchive(ctx, client, "secret", "destination", archive)
	if err != context.Canceled || result.Imported != 0 {
		t.Fatalf("canceled restore attempted writes: %+v (%v)", result, err)
	}
}

// TestKVArchiveService restores an encrypted archive through the service against an isolated Vault process.
func TestKVArchiveService(t *testing.T) {
	e := newSvcEnv(t, 1)
	ctx := t.Context()
	s, id := e.s, e.cluster.ID
	e.mustSucceed(s.Init(ctx, testActor, id, InitInput{KeyShares: 1, KeyThreshold: 1}))
	const mount = "test/kv"
	if err := s.EnableKVMount(ctx, testActor, id, mount, "archive test mount"); err != nil {
		t.Fatal(err)
	}
	zero := 0
	for path, value := range map[string]string{
		"source/direct": "original", "source/sub/config": "nested", "destination/direct": "existing",
	} {
		if _, err := s.KVWrite(ctx, testActor, id, mount, path, map[string]any{"value": value}, &zero); err != nil {
			t.Fatal(err)
		}
	}
	const passphrase = "fixture-password"
	data, err := s.KVExport(ctx, testActor, id, mount, "source", passphrase)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.KVImport(ctx, testActor, id, mount, "destination", "wrong-password", data); err == nil {
		t.Fatal("expected incorrect password to fail before writes")
	}
	result, err := s.KVImport(ctx, testActor, id, mount, "destination", passphrase, data)
	if err != nil || result.Imported != 1 || result.Skipped != 1 || len(result.Failed) != 0 {
		t.Fatalf("unexpected import result: %+v (%v)", result, err)
	}
	for path, expected := range map[string]string{"destination/direct": "existing", "destination/sub/config": "nested"} {
		secret, err := s.KVRead(ctx, testActor, id, mount, path, 0)
		if err != nil || secret.Data["value"] != expected {
			t.Fatalf("unexpected value at %s: %v", path, err)
		}
	}
}
