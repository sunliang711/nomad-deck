package server

import (
	"strings"
	"testing"
	"time"
)

func TestVaultClusterAPI(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	var nodeIDs []string
	for _, n := range []string{"v1", "v2", "v3", "v4"} {
		code, b := root.do("POST", "/api/v1/nodes", map[string]any{"name": n, "host": "10.1.0." + n[1:], "ssh_user": "ops", "use_sudo": true}, nil)
		if code != 201 {
			t.Fatalf("create node: %d %v", code, b)
		}
		nodeIDs = append(nodeIDs, b["node"].(map[string]any)["id"].(string))
	}
	nodes := func(ids ...string) []map[string]any {
		var out []map[string]any
		for _, id := range ids {
			out = append(out, map[string]any{"node_id": id})
		}
		return out
	}
	if code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "vault", "name": "prod-vault", "mode": "cluster",
		"nodes": nodes(nodeIDs[0], nodeIDs[1])}, nil); code != 400 {
		t.Fatalf("cluster mode needs 3 nodes: %d %v", code, b)
	}
	code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "vault", "name": "prod-vault", "mode": "cluster",
		"public_api_url": "https://vault.example.com:8200", "nodes": nodes(nodeIDs[0], nodeIDs[1], nodeIDs[2])}, nil)
	if code != 201 {
		t.Fatalf("create cluster: %d %v", code, b)
	}
	c := b["cluster"].(map[string]any)
	id := c["id"].(string)
	if c["tls_enabled"] != true || c["init_state"] != "uninitialized" || c["ca_expires_at"] == nil {
		t.Fatalf("cluster defaults: %v", c)
	}
	// A host belongs to at most one Vault cluster.
	if code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "vault", "name": "other", "mode": "single",
		"nodes": nodes(nodeIDs[0])}, nil); code != 409 || errCode(b) != "node_in_cluster" {
		t.Fatalf("duplicate membership: %d %v", code, b)
	}
	_, got := root.do("GET", "/api/v1/clusters/"+id, nil, nil)
	if len(got["nodes"].([]any)) != 3 || got["custody"].(map[string]any)["key_shares"].(float64) != 5 {
		t.Fatalf("detail: %v", got)
	}
	m0 := got["nodes"].([]any)[0].(map[string]any)
	if m0["api_addr"] != "https://10.1.0.1:8200" || m0["cluster_addr"] != "https://10.1.0.1:8201" {
		t.Fatalf("member addresses: %v", m0)
	}
	// Unprobed hosts block deployment.
	_, pf := root.do("POST", "/api/v1/clusters/"+id+"/preflight", map[string]any{}, nil)
	if len(pf["issues"].([]any)) != 3 {
		t.Fatalf("preflight: %v", pf)
	}
	if code, b := root.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.18.0", "use_proxy": false}, nil); code != 409 ||
		errCode(b) != "preflight_failed" {
		t.Fatalf("deploy must be blocked: %d %v", code, b)
	}
	if code, _ := root.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.14.0"}, nil); code != 400 {
		t.Fatal("versions below the minimum must be rejected")
	}
	if code, _ := root.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.18.0+ent"}, nil); code != 400 {
		t.Fatal("enterprise versions must be rejected")
	}
	if code, b := root.do("POST", "/api/v1/vault/"+id+"/init", map[string]any{}, nil); code != 409 || errCode(b) != "not_deployed" {
		t.Fatalf("init before deploy: %d %v", code, b)
	}
	if code, _ := root.do("POST", "/api/v1/vault/"+id+"/rekey", map[string]any{"current_password": "wrong-password-x"}, nil); code != 403 {
		t.Fatal("rekey requires second verification")
	}
	if code, b := root.do("POST", "/api/v1/clusters/"+id+"/nodes", map[string]any{"nodes": nodes(nodeIDs[3])}, nil); code != 204 {
		t.Fatalf("add member before deploy: %d %v", code, b)
	}
	viewer := e.makeViewer(t, root)
	if code, _ := viewer.do("GET", "/api/v1/clusters/"+id, nil, nil); code != 200 {
		t.Fatal("viewer can read clusters")
	}
	if code, _ := viewer.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.18.0"}, nil); code != 403 {
		t.Fatal("viewer cannot deploy")
	}
	if code, _ := viewer.do("GET", "/api/v1/vault/"+id+"/kv/item?mount=secret&path=a", nil, nil); code != 403 {
		t.Fatal("viewer cannot read KV data")
	}
	if code, _ := viewer.do("POST", "/api/v1/vault/"+id+"/kv/mounts", map[string]any{"path": "secret"}, nil); code != 403 {
		t.Fatal("viewer cannot enable KV mounts")
	}
	if code, b := root.do("POST", "/api/v1/vault/"+id+"/kv/mounts", map[string]any{"path": "secret"}, nil); code != 409 || errCode(b) != "not_initialized" {
		t.Fatalf("mount before initialization: %d %v", code, b)
	}
	if code, _ := root.do("DELETE", "/api/v1/clusters/"+id, nil, nil); code != 204 {
		t.Fatal("an undeployed cluster can be deleted")
	}
}

func TestNomadClusterAPI(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	var ids []string
	for i, n := range []string{"n1", "n2", "n3", "n4"} {
		code, b := root.do("POST", "/api/v1/nodes", map[string]any{"name": n, "host": "10.2.0." + string(rune('1'+i)), "ssh_user": "ops", "use_sudo": true}, nil)
		if code != 201 {
			t.Fatalf("create node: %d %v", code, b)
		}
		ids = append(ids, b["node"].(map[string]any)["id"].(string))
	}
	member := func(id, role string) map[string]any { return map[string]any{"node_id": id, "role": role} }
	if code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "prod-nomad", "mode": "cluster",
		"nodes": []any{member(ids[0], "server"), member(ids[1], "server"), member(ids[2], "client")}}, nil); code != 400 {
		t.Fatalf("an even number of servers must be rejected: %d %v", code, b)
	}
	code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "prod-nomad", "mode": "cluster",
		"public_api_url": "https://nomad.example.com", "client_defaults": map[string]any{"raw_exec": true, "meta": map[string]any{"rack": "r1"}},
		"nodes": []any{member(ids[0], "server"), member(ids[1], "server"), member(ids[2], "server_client"), member(ids[3], "client")}}, nil)
	if code != 201 {
		t.Fatalf("create nomad cluster: %d %v", code, b)
	}
	c := b["cluster"].(map[string]any)
	id := c["id"].(string)
	settings := c["settings"].(map[string]any)
	if c["tls_enabled"] != true || c["type"] != "nomad" || settings["http_port"].(float64) != 4646 || settings["verify_https_client"] != false {
		t.Fatalf("nomad defaults: %v", c)
	}
	_, got := root.do("GET", "/api/v1/clusters/"+id, nil, nil)
	ms := got["nodes"].([]any)
	if len(ms) != 4 {
		t.Fatalf("members: %v", got)
	}
	for _, x := range ms {
		m := x.(map[string]any)
		cfg := m["config"].(map[string]any)
		if m["api_addr"] != "https://"+m["host"].(string)+":4646" {
			t.Fatalf("api addr: %v", m)
		}
		eff, _ := m["effective_client"].(map[string]any)
		if (m["role"] == "server") == (eff["raw_exec"] == true) {
			t.Fatalf("client defaults apply to clients only: %v", m)
		}
		if ov, ok := cfg["overrides"].([]any); ok && len(ov) != 0 {
			t.Fatalf("new members inherit every group: %v", m)
		}
	}
	// A host can be in one Nomad and one Vault cluster, but not two Nomad clusters.
	if code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "other", "mode": "single",
		"nodes": []any{member(ids[0], "")}}, nil); code != 409 || errCode(b) != "node_in_cluster" {
		t.Fatalf("duplicate nomad membership: %d %v", code, b)
	}
	if code, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "vault", "name": "v", "mode": "single",
		"nodes": []any{map[string]any{"node_id": ids[0]}}}, nil); code != 201 {
		t.Fatalf("vault on a nomad host: %d %v", code, b)
	}
	_, pf := root.do("POST", "/api/v1/clusters/"+id+"/preflight", map[string]any{}, nil)
	if len(pf["issues"].([]any)) != 4 {
		t.Fatalf("preflight: %v", pf)
	}
	if code, b := root.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.10.0", "use_proxy": false}, nil); code != 409 ||
		errCode(b) != "preflight_failed" {
		t.Fatalf("deploy must be blocked: %d %v", code, b)
	}
	if code, _ := root.do("POST", "/api/v1/clusters/"+id+"/deploy", map[string]any{"version": "1.8.0"}, nil); code != 400 {
		t.Fatal("versions below the minimum must be rejected")
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+id+"/credentials", map[string]any{"mode": "retry", "current_password": adminPass}, nil); code != 409 || errCode(b) != "not_in_doubt" {
		t.Fatalf("credentials retry outside init_in_doubt: %d %v", code, b)
	}
	if code, b := root.do("GET", "/api/v1/clusters/"+id+"/status", nil, nil); code != 200 || b["status"].(map[string]any)["health_status"] != "unreachable" {
		t.Fatalf("status: %d %v", code, b)
	}
	if code, _ := root.do("DELETE", "/api/v1/clusters/"+id, nil, nil); code != 204 {
		t.Fatal("an undeployed nomad cluster can be deleted")
	}
}

func TestNomadGovernanceDockerIntegrationAPI(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	var ids []string
	for i, n := range []string{"g1", "g2"} {
		code, b := root.do("POST", "/api/v1/nodes", map[string]any{"name": n, "host": "10.3.0." + string(rune('1'+i)), "ssh_user": "ops", "use_sudo": true}, nil)
		if code != 201 {
			t.Fatalf("create node: %d %v", code, b)
		}
		ids = append(ids, b["node"].(map[string]any)["id"].(string))
	}
	_, b := root.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "n", "mode": "single",
		"nodes": []any{map[string]any{"node_id": ids[0]}}}, nil)
	nid := b["cluster"].(map[string]any)["id"].(string)
	_, b = root.do("POST", "/api/v1/clusters", map[string]any{"type": "vault", "name": "v", "mode": "single",
		"nodes": []any{map[string]any{"node_id": ids[1]}}}, nil)
	vid := b["cluster"].(map[string]any)["id"].(string)

	// Governance needs a deployed cluster; Vault clusters are rejected.
	if code, b := root.do("GET", "/api/v1/nomad/"+nid+"/namespaces", nil, nil); code != 409 || errCode(b) != "not_initialized" {
		t.Fatalf("namespaces before deploy: %d %v", code, b)
	}
	if code, _ := root.do("GET", "/api/v1/nomad/"+vid+"/namespaces", nil, nil); code != 400 {
		t.Fatal("governance on a Vault cluster must be rejected")
	}
	if code, b := root.do("POST", "/api/v1/clusters/"+vid+"/gossip/rotate", map[string]any{"current_password": adminPass}, nil); code != 400 ||
		errCode(b) != "wrong_cluster_type" {
		t.Fatalf("gossip rotation on Vault: %d %v", code, b)
	}

	// Docker state of an unprobed host.
	if code, b := root.do("GET", "/api/v1/nodes/"+ids[0]+"/docker", nil, nil); code != 200 || b["docker"].(map[string]any)["mode"] != "absent" {
		t.Fatalf("docker view: %d %v", code, b)
	}
	if code, b := root.do("POST", "/api/v1/nodes/"+ids[0]+"/docker/install", map[string]any{"version": "27.3.1", "use_proxy": false}, nil); code != 409 ||
		errCode(b) != "node_not_probed" {
		t.Fatalf("docker install on an unprobed host: %d %v", code, b)
	}
	// Auto install without a version installs the newest version.
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid+"/docker/defaults", map[string]any{"auto_install": true, "version": "latest"}, nil); code != 204 {
		t.Fatalf("auto install with latest: %d %v", code, b)
	}
	// Cluster Docker templates no longer carry a pull proxy: the cluster proxy replaces it.
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid+"/docker/defaults", map[string]any{"version": "27.3.1", "auto_install": true,
		"pull_proxy": map[string]any{"mode": "custom", "url": "http://proxy:3128", "username": "u"}, "pull_proxy_password": "p"}, nil); code != 400 {
		t.Fatalf("docker defaults with a pull proxy must be rejected: %d %v", code, b)
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid+"/docker/defaults", map[string]any{"version": "27.3.1", "auto_install": true}, nil); code != 204 {
		t.Fatalf("docker defaults: %d %v", code, b)
	}

	// Cluster proxy: password must be stored encrypted and never returned.
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid, map[string]any{
		"proxy":          map[string]any{"mode": "custom", "url": "http://proxy:3128", "username": "u", "no_proxy": []string{"10.10.0.0/16"}},
		"proxy_password": "secret",
	}, nil); code != 204 {
		t.Fatalf("cluster proxy: %d %v", code, b)
	}
	_, b = root.do("GET", "/api/v1/clusters/"+nid, nil, nil)
	ap := b["cluster"].(map[string]any)["settings"].(map[string]any)["proxy"].(map[string]any)
	if ap["password_set"] != true || ap["password_encrypted"] != nil {
		t.Fatalf("cluster proxy password must be redacted: %v", ap)
	}
	if code, b := root.do("POST", "/api/v1/clusters/"+nid+"/proxy/reveal", map[string]any{}, nil); code != 200 || b["password"] != "secret" {
		t.Fatalf("reveal cluster proxy password: %d %v", code, b)
	}
	// Partial cluster settings update without proxy must preserve the proxy and its encrypted password.
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid, map[string]any{"job_gc_threshold": "6h"}, nil); code != 204 {
		t.Fatalf("partial cluster update: %d %v", code, b)
	}
	_, b = root.do("GET", "/api/v1/clusters/"+nid, nil, nil)
	ap = b["cluster"].(map[string]any)["settings"].(map[string]any)["proxy"].(map[string]any)
	if ap["mode"] != "custom" || ap["password_set"] != true {
		t.Fatalf("partial cluster update clobbered proxy: %v", ap)
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid+"/nodes/"+ids[0]+"/config", map[string]any{
		"raw_exec":                true,
		"artifact_proxy":          map[string]any{"mode": "custom", "url": "http://node-proxy:3128", "username": "nu"},
		"artifact_proxy_password": "npw",
	}, nil); code != 204 {
		t.Fatalf("node artifact proxy: %d %v", code, b)
	}
	_, b = root.do("GET", "/api/v1/clusters/"+nid, nil, nil)
	nodeAP := b["nodes"].([]any)[0].(map[string]any)["config"].(map[string]any)["artifact_proxy"].(map[string]any)
	if nodeAP["password_set"] != true || nodeAP["password_encrypted"] != nil {
		t.Fatalf("node artifact proxy password must be redacted: %v", nodeAP)
	}
	// Clearing password via empty string removes password_set.
	if code, b := root.do("PUT", "/api/v1/clusters/"+nid+"/nodes/"+ids[0]+"/config", map[string]any{
		"raw_exec":                true,
		"artifact_proxy":          map[string]any{"mode": "custom", "url": "http://node-proxy:3128", "username": "nu"},
		"artifact_proxy_password": "",
	}, nil); code != 204 {
		t.Fatalf("clear node artifact proxy password: %d %v", code, b)
	}
	_, b = root.do("GET", "/api/v1/clusters/"+nid, nil, nil)
	nodeAP = b["nodes"].([]any)[0].(map[string]any)["config"].(map[string]any)["artifact_proxy"].(map[string]any)
	if nodeAP["password_set"] != nil {
		t.Fatalf("node artifact proxy password should be cleared: %v", nodeAP)
	}
	// Pure server cluster rejects artifact proxy test with 400.
	if code, _ := root.do("POST", "/api/v1/clusters/"+vid+"/nodes/"+ids[1]+"/artifact-proxy/test", map[string]any{}, nil); code != 400 {
		t.Fatalf("non-nomad cluster artifact proxy test must return 400, got %d", code)
	}

	// Integrations: type checks, defaults and the uninstall guard.
	if code, _ := root.do("POST", "/api/v1/integrations", map[string]any{"name": "x", "source_cluster_id": vid, "target_cluster_id": nid}, nil); code != 400 {
		t.Fatal("source must be Nomad and target Vault")
	}
	code, b := root.do("POST", "/api/v1/integrations", map[string]any{"name": "prod", "source_cluster_id": nid, "target_cluster_id": vid}, nil)
	if code != 201 || b["integration"].(map[string]any)["auth_path"] != "jwt-nomad-n" {
		t.Fatalf("create integration: %d %v", code, b)
	}
	iid := b["integration"].(map[string]any)["id"].(string)
	if code, _ := root.do("POST", "/api/v1/integrations", map[string]any{"name": "second", "source_cluster_id": nid, "target_cluster_id": vid}, nil); code != 409 {
		t.Fatal("one Vault target per Nomad cluster")
	}
	if code, _ := root.do("POST", "/api/v1/integrations/"+iid+"/roles", map[string]any{"role_name": "web", "secret_paths": []string{"secret/a"}}, nil); code != 400 {
		t.Fatal("roles need a nomad_namespace bound claim")
	}
	if code, b := root.do("POST", "/api/v1/integrations/"+iid+"/roles", map[string]any{"role_name": "web", "secret_paths": []string{"secret/a"},
		"bound_claims": map[string]string{"nomad_namespace": "default"}}, nil); code != 200 {
		t.Fatalf("add role: %d %v", code, b)
	}
	if code, b := root.do("POST", "/api/v1/integrations/"+iid+"/job-example", map[string]any{"role": "web"}, nil); code != 200 ||
		!strings.Contains(b["hcl"].(string), `role = "web"`) {
		t.Fatalf("job example: %d %v", code, b)
	}
	if code, b := root.do("DELETE", "/api/v1/clusters/"+nid, nil, nil); code != 409 || errCode(b) != "cluster_in_use" {
		t.Fatalf("a cluster used by an integration must not be deleted: %d %v", code, b)
	}
	viewer := e.makeViewer(t, root)
	if code, _ := viewer.do("GET", "/api/v1/integrations", nil, nil); code != 200 {
		t.Fatal("viewer can list integrations")
	}
	if code, _ := viewer.do("POST", "/api/v1/integrations/"+iid+"/apply", map[string]any{}, nil); code != 403 {
		t.Fatal("viewer cannot apply")
	}
	if code, _ := viewer.do("POST", "/api/v1/nomad/"+nid+"/acl/tokens", map[string]any{"name": "x"}, nil); code != 403 {
		t.Fatal("viewer cannot issue tokens")
	}
	if code, _ := viewer.do("POST", "/api/v1/nomad/"+nid+"/acl/tokens/acc-1/reveal", map[string]any{"current_password": adminPass}, nil); code != 403 {
		t.Fatal("viewer cannot reveal ACL token secret")
	}
	if code, _ := root.do("POST", "/api/v1/nomad/"+nid+"/acl/tokens/acc-1/reveal", map[string]any{"current_password": "wrong-password"}, nil); code != 401 && code != 403 {
		t.Fatalf("reveal token with wrong password: %d", code)
	}
	if code, b := root.do("POST", "/api/v1/nomad/"+nid+"/acl/tokens/acc-1/reveal", map[string]any{"current_password": adminPass}, nil); code != 409 || errCode(b) != "not_initialized" {
		t.Fatalf("reveal token on undeployed cluster: %d %v", code, b)
	}
	if code, b := root.do("POST", "/api/v1/nomad/"+vid+"/acl/tokens/acc-1/reveal", map[string]any{"current_password": adminPass}, nil); code != 400 || errCode(b) != "wrong_cluster_type" {
		t.Fatalf("reveal token on vault cluster: %d %v", code, b)
	}
	if code, _ := root.do("DELETE", "/api/v1/integrations/"+iid, nil, nil); code != 204 {
		t.Fatal("a draft integration is deleted at once")
	}
	if code, _ := root.do("DELETE", "/api/v1/clusters/"+nid, nil, nil); code != 204 {
		t.Fatal("cluster can be deleted once the integration is gone")
	}
}

func TestJobRoutes(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	code, b := root.do("POST", "/api/v1/nodes", map[string]any{"name": "j1", "host": "10.4.0.1", "ssh_user": "ops", "use_sudo": true}, nil)
	if code != 201 {
		t.Fatalf("node: %d %v", code, b)
	}
	nid := b["node"].(map[string]any)["id"].(string)
	_, b = root.do("POST", "/api/v1/clusters", map[string]any{"type": "nomad", "name": "jc", "mode": "single",
		"nodes": []any{map[string]any{"node_id": nid}}}, nil)
	cid := b["cluster"].(map[string]any)["id"].(string)
	base := "/api/v1/nomad/" + cid + "/namespaces/default/jobs/"
	// Child job IDs contain "/" and are URL-encoded as a whole: the route
	// matches and reaches the service (which reports the undeployed cluster).
	for _, p := range []string{base + "backup%2Fperiodic-1700000000", base + "backup%2Fperiodic-1700000000/versions"} {
		if code, b := root.do("GET", p, nil, nil); code != 409 || errCode(b) != "not_initialized" {
			t.Fatalf("%s: %d %v", p, code, b)
		}
	}
	viewer := e.makeViewer(t, root)
	for _, p := range []string{base + "web/definition", base + "web/edit-source"} {
		if code, _ := viewer.do("GET", p, nil, nil); code != 403 {
			t.Fatalf("viewer must not read %s", p)
		}
	}
	if code, _ := viewer.do("POST", "/api/v1/nomad/"+cid+"/job-ops/plan", map[string]any{"input_type": "hcl", "hcl": "x"}, nil); code != 403 {
		t.Fatal("viewer cannot plan")
	}
	if code, _ := viewer.do("GET", "/api/v1/job-templates", nil, nil); code != 403 {
		t.Fatal("templates hold definitions: admin only")
	}
	if code, b := root.do("POST", "/api/v1/job-templates", map[string]any{"name": "t1", "edit_mode": "hcl", "hcl": "job \"x\" {}"}, nil); code != 200 {
		t.Fatalf("template: %d %v", code, b)
	}
	if code, b := root.do("POST", "/api/v1/nomad/"+cid+"/job-ops/apply", map[string]any{"plan_id": "nope"}, nil); code != 409 || errCode(b) != "plan_not_found" {
		t.Fatalf("unknown plan: %d %v", code, b)
	}
	// Runtime workbench permissions.
	for _, p := range []string{"/variables/item/reveal?path=a&namespace=default", "/allocs/00000000-0000-0000-0000-000000000000/restart",
		"/clients/00000000-0000-0000-0000-000000000000/drain", "/deployments/00000000-0000-0000-0000-000000000000/promote"} {
		if code, _ := viewer.do("POST", "/api/v1/nomad/"+cid+p, map[string]any{}, nil); code != 403 {
			t.Fatalf("viewer must not call %s", p)
		}
	}
	// Files, logs and terminals.
	alloc := "/api/v1/nomad/" + cid + "/allocs/00000000-0000-0000-0000-000000000000"
	if code, b := viewer.do("GET", alloc+"/fs/ls?path=/", nil, nil); code != 409 || errCode(b) != "not_initialized" {
		t.Fatalf("viewer may list files: %d %v", code, b)
	}
	for _, p := range []string{"/fs/content/readat?path=/alloc/logs/x", "/fs/content/download?path=/x", "/exec?ticket=x"} {
		if code, _ := viewer.do("GET", alloc+p, nil, nil); code != 403 {
			t.Fatalf("viewer must not call %s", p)
		}
	}
	if code, _ := viewer.do("POST", alloc+"/exec-ticket", map[string]any{"task": "t"}, nil); code != 403 {
		t.Fatal("viewer cannot open terminals")
	}
	if code, b := root.do("GET", alloc+"/exec?ticket=x", nil, map[string]string{"Origin": "https://evil.example"}); code != 403 || errCode(b) != "origin_rejected" {
		t.Fatalf("foreign origin: %d %v", code, b)
	}
	if code, b := root.do("GET", alloc+"/exec?ticket=x", nil, map[string]string{"Origin": origin}); code != 403 || errCode(b) != "ticket_invalid" {
		t.Fatalf("unknown ticket: %d %v", code, b)
	}
	if code, b := root.do("GET", "/api/v1/nomad/"+cid+"/watch?topics=bogus", nil, nil); code != 400 {
		t.Fatalf("unknown topic: %d %v", code, b)
	}
	if code, b := viewer.do("GET", "/api/v1/nomad/"+cid+"/watch?topics=jobs", nil, nil); code != 409 || errCode(b) != "not_initialized" {
		t.Fatalf("watch on an undeployed cluster: %d %v", code, b)
	}
	if code, _ := viewer.do("PUT", "/api/v1/clusters/"+cid+"/proxy", map[string]any{"use_proxy": true}, nil); code != 403 {
		t.Fatalf("viewer cannot update cluster proxy: %d", code)
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+cid+"/proxy", map[string]any{"use_proxy": true}, nil); code != 400 || errCode(b) != "proxy_not_configured" {
		t.Fatalf("enabling cluster proxy without system proxy must fail: %d %v", code, b)
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+cid, map[string]any{"use_proxy": true}, nil); code != 400 {
		t.Fatalf("updating cluster settings with use_proxy=true without system proxy must fail: %d %v", code, b)
	}
	if code, b := root.do("PUT", "/api/v1/settings/proxy", map[string]any{"enabled": true, "type": "http", "host": "10.0.0.1", "port": 3128}, nil); code != 200 {
		t.Fatalf("configure proxy: %d %v", code, b)
	}
	if code, b := root.do("PUT", "/api/v1/clusters/"+cid+"/proxy", map[string]any{"use_proxy": true}, nil); code != 200 {
		t.Fatalf("put cluster proxy: %d %v", code, b)
	}
	if code, b := root.do("GET", "/api/v1/clusters/"+cid, nil, nil); code != 200 {
		t.Fatalf("get cluster: %d %v", code, b)
	} else if cl, _ := b["cluster"].(map[string]any); cl != nil {
		if st, _ := cl["settings"].(map[string]any); st["use_proxy"] != true {
			t.Fatalf("expected persisted settings.use_proxy=true, got %+v", cl["settings"])
		}
	}
	root.do("PUT", "/api/v1/settings/proxy", map[string]any{"enabled": false}, nil)
	if code, _ := viewer.do("POST", "/api/v1/nomad/"+cid+"/management-token/reveal", map[string]any{"current_password": adminPass}, nil); code != 403 {
		t.Fatalf("viewer cannot reveal management token: %d", code)
	}
	if code, _ := root.do("POST", "/api/v1/nomad/"+cid+"/management-token/reveal", map[string]any{"current_password": "wrong-password"}, nil); code != 403 {
		t.Fatalf("wrong password must be rejected: %d", code)
	}
	if code, b := root.do("POST", "/api/v1/nomad/"+cid+"/management-token/reveal", map[string]any{"current_password": adminPass}, nil); code != 409 || errCode(b) != "no_admin_token" {
		t.Fatalf("expected 409 no_admin_token on undeployed cluster, got %d %v", code, b)
	}
}

func TestForceRemoveUninstallAndDeleteNodeAPI(t *testing.T) {
	e := newEnv(t)
	root := e.setup(t)
	var ids []string
	for i, name := range []string{"dead-1", "dead-2", "dead-3", "dead-4"} {
		code, b := root.do("POST", "/api/v1/nodes", map[string]any{
			"name": name, "host": "127.0.0.1", "ssh_port": 1 + i, "ssh_user": "ops", "use_sudo": true,
		}, nil)
		if code != 201 {
			t.Fatalf("create node: %d %v", code, b)
		}
		ids = append(ids, b["node"].(map[string]any)["id"].(string))
	}
	code, b := root.do("POST", "/api/v1/clusters", map[string]any{
		"type": "nomad", "name": "dead-cluster", "mode": "cluster",
		"nodes": []any{
			map[string]any{"node_id": ids[0], "role": "server"},
			map[string]any{"node_id": ids[1], "role": "server"},
			map[string]any{"node_id": ids[2], "role": "server"},
			map[string]any{"node_id": ids[3], "role": "client"},
		},
	}, nil)
	if code != 201 {
		t.Fatalf("create cluster: %d %v", code, b)
	}
	cid := b["cluster"].(map[string]any)["id"].(string)
	// Mark members installed and offline to simulate an installed cluster whose VMs vanished.
	if _, err := e.app.DB.Writer.Exec(`UPDATE cluster_nodes SET install_state = 'installed', service_status = 'unreachable' WHERE cluster_id = ?`, cid); err != nil {
		t.Fatal(err)
	}
	if _, err := e.app.DB.Writer.Exec(`UPDATE nodes SET status = 'offline' WHERE id IN (?, ?, ?, ?)`, ids[0], ids[1], ids[2], ids[3]); err != nil {
		t.Fatal(err)
	}

	// Deleting a host that still belongs to a cluster must return 409 node_in_cluster (not 500).
	if code, b := root.do("DELETE", "/api/v1/nodes/"+ids[3], nil, nil); code != 409 || errCode(b) != "node_in_cluster" {
		t.Fatalf("delete node in cluster: %d %v", code, b)
	}

	// PlanUninstall must report unreachable_nodes.
	if code, b := root.do("POST", "/api/v1/clusters/"+cid+"/uninstall/plan", map[string]any{}, nil); code != 200 {
		t.Fatalf("uninstall plan: %d %v", code, b)
	} else if plan := b["plan"].(map[string]any); len(plan["unreachable_nodes"].([]any)) != 4 {
		t.Fatalf("expected 4 unreachable_nodes, got %+v", plan)
	}

	waitOp := func(taskID string) string {
		t.Helper()
		deadline := time.Now().Add(15 * time.Second)
		for time.Now().Before(deadline) {
			_, res := root.do("GET", "/api/v1/operations/"+taskID, nil, nil)
			st := res["operation"].(map[string]any)["status"].(string)
			if st != "pending" && st != "running" {
				return st
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("task %s timed out", taskID)
		return ""
	}

	// Non-force remove fails when SSH is unreachable; force remove succeeds and allows deleting the host.
	code, b = root.do("POST", "/api/v1/clusters/"+cid+"/nodes/"+ids[3]+"/remove", map[string]any{}, nil)
	if code != 202 {
		t.Fatalf("submit remove: %d %v", code, b)
	}
	if st := waitOp(b["task"].(map[string]any)["id"].(string)); st != "failed" {
		t.Fatalf("expected non-force remove to fail, got %s", st)
	}
	code, b = root.do("POST", "/api/v1/clusters/"+cid+"/nodes/"+ids[3]+"/remove", map[string]any{"force": true}, nil)
	if code != 202 {
		t.Fatalf("submit force remove: %d %v", code, b)
	}
	if st := waitOp(b["task"].(map[string]any)["id"].(string)); st != "success" {
		t.Fatalf("expected force remove to succeed, got %s", st)
	}
	if code, _ := root.do("DELETE", "/api/v1/nodes/"+ids[3], nil, nil); code != 204 {
		t.Fatalf("expected host deletion after force remove to succeed, got %d", code)
	}

	// Non-force uninstall fails when SSH is unreachable; force uninstall succeeds and allows deleting remaining hosts.
	code, b = root.do("POST", "/api/v1/clusters/"+cid+"/uninstall", map[string]any{
		"confirm_name": "dead-cluster", "current_password": adminPass,
	}, nil)
	if code != 202 {
		t.Fatalf("submit uninstall: %d %v", code, b)
	}
	if st := waitOp(b["task"].(map[string]any)["id"].(string)); st != "failed" {
		t.Fatalf("expected non-force uninstall to fail, got %s", st)
	}
	code, b = root.do("POST", "/api/v1/clusters/"+cid+"/uninstall", map[string]any{
		"confirm_name": "dead-cluster", "current_password": adminPass, "force": true,
	}, nil)
	if code != 202 {
		t.Fatalf("submit force uninstall: %d %v", code, b)
	}
	if st := waitOp(b["task"].(map[string]any)["id"].(string)); st != "success" {
		t.Fatalf("expected force uninstall to succeed, got %s", st)
	}
	if code, _ := root.do("GET", "/api/v1/clusters/"+cid, nil, nil); code != 404 {
		t.Fatalf("cluster must be gone after force uninstall, got %d", code)
	}
	for _, id := range ids[:3] {
		if code, _ := root.do("DELETE", "/api/v1/nodes/"+id, nil, nil); code != 204 {
			t.Fatalf("expected host deletion after force uninstall to succeed, got %d", code)
		}
	}
}
