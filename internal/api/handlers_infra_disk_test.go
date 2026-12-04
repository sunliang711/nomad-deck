package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"nomad-deck/internal/db"
	"nomad-deck/internal/hosts"
)

func TestNodeDiskDefaultPathResolutionAndSettings(t *testing.T) {
	a := newTestSMTPAPI(t)
	a.Hosts = &hosts.Service{DB: a.DB}
	ctx := context.Background()

	now := a.DB.NowString()
	_, err := a.DB.Writer.Exec(
		`INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
		 VALUES ('k1', 'default-key', 'ed25519', 'ssh-ed25519 AAAA', 'enc', 'SHA256:test', 1, ?, ?)`,
		now, now,
	)
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.DB.Writer.Exec(
		`INSERT INTO nodes (id, name, host, ssh_port, ssh_user, ssh_key_id, disk_mount, disk_total_bytes, disk_used_bytes, disk_avail_bytes, disk_percent, disk_mounts_json, created_at, updated_at)
		 VALUES ('n1', 'node-1', '10.1.1.10', 22, 'eagle', 'k1', '/', 100000000000, 40000000000, 60000000000, 40.0,
		 '[{"device":"/dev/sda1","fs_type":"ext4","mount_point":"/","total_bytes":100000000000,"used_bytes":40000000000,"avail_bytes":60000000000,"percent":40},{"device":"/dev/nvme0n1","fs_type":"xfs","mount_point":"/data","total_bytes":500000000000,"used_bytes":100000000000,"avail_bytes":400000000000,"percent":20}]', ?, ?)`,
		now, now,
	)
	if err != nil {
		t.Fatal(err)
	}

	n, err := db.GetNode(ctx, a.DB.Reader, "n1")
	if err != nil {
		t.Fatal(err)
	}
	vRoot := a.nodeOf(ctx, n)
	if vRoot.DiskMount != "/" || vRoot.DiskAvailBytes != 60000000000 || vRoot.DiskDefaultPath != "/" {
		t.Fatalf("expected root mount by default, got %+v", vRoot)
	}

	if err := db.PutSettingJSON(ctx, a.DB.Writer, "node.disk_default_path", "/data/nomad", now); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	a.listNodes(rec, httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("listNodes status=%d body=%s", rec.Code, rec.Body.String())
	}
	var out struct {
		Nodes []nodeView `json:"nodes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Nodes) != 1 || out.Nodes[0].DiskMount != "/data" || out.Nodes[0].DiskDefaultPath != "/data/nomad" || out.Nodes[0].DiskAvailBytes != 400000000000 {
		t.Fatalf("expected /data mount selected via node.disk_default_path, got %+v", out.Nodes)
	}
}
