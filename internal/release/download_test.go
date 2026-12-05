package release

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDownloadStallAndProgress(t *testing.T) {
	oldStall, oldEvery := DownloadStallTimeout, DownloadProgressEvery
	DownloadStallTimeout, DownloadProgressEvery = 2*time.Second, time.Second
	defer func() { DownloadStallTimeout, DownloadProgressEvery = oldStall, oldEvery }()

	payload := bytes.Repeat([]byte("x"), 64<<10)
	sum := sha256.Sum256(payload)
	want := hex.EncodeToString(sum[:])
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "65536")
		if r.URL.Path == "/stall" {
			_, _ = w.Write(payload[:1024])
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			return
		}
		for i := 0; i < 4; i++ {
			_, _ = w.Write(payload[i*16<<10 : (i+1)*16<<10])
			w.(http.Flusher).Flush()
			time.Sleep(700 * time.Millisecond)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()

	var log bytes.Buffer
	if err := download(context.Background(), srv.Client(), srv.URL+"/ok", filepath.Join(dir, "ok.bin"), want, &log); err != nil {
		t.Fatalf("download: %v", err)
	}
	if !strings.Contains(log.String(), "已下载") {
		t.Fatalf("no progress logged: %q", log.String())
	}

	start := time.Now()
	err := download(context.Background(), srv.Client(), srv.URL+"/stall", filepath.Join(dir, "stall.bin"), want, &log)
	if !errors.Is(err, ErrDownloadStalled) || !strings.Contains(err.Error(), "停滞") {
		t.Fatalf("want stall error, got %v", err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("stall detection too slow: %s", time.Since(start))
	}
}
