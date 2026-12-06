package server

import "testing"

func TestNodeCredentialsExportAuthorizationAndValidation(t *testing.T) {
	e := newEnv(t)
	admin := e.setup(t)
	_, node := admin.do("POST", "/api/v1/nodes", map[string]any{"name": "recovery-node", "host": "10.0.0.1", "ssh_user": "root"}, nil)
	nodeID := node["node"].(map[string]any)["id"].(string)
	_, created := admin.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "recovery-test", "mode": "single",
		"nodes": []any{map[string]any{"node_id": nodeID}}}, nil)
	id := created["cluster"].(map[string]any)["id"].(string)
	path := "/api/v1/clusters/" + id + "/credentials/export"
	viewer := e.makeViewer(t, admin)
	if code, _ := viewer.do("POST", path, map[string]any{"passphrase": "encrypted-password-123"}, nil); code != 403 {
		t.Fatal("viewer was allowed to export highest-privilege credentials")
	}
	if code, _ := admin.do("POST", path, map[string]any{"current_password": "incorrect", "passphrase": "encrypted-password-123"}, nil); code != 403 {
		t.Fatal("export did not require the current administrator password")
	}
	if code, _ := admin.do("POST", path, map[string]any{"current_password": adminPass, "passphrase": "short"}, nil); code != 400 {
		t.Fatal("weak export password was accepted")
	}
	if code, _ := admin.do("POST", path, map[string]any{"current_password": adminPass, "passphrase": "encrypted-password-123"}, nil); code != 409 {
		t.Fatal("undeployed cluster was accepted")
	}
}
