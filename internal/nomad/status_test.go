package nomad

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
)

func TestStatusDetailHealthReasons(t *testing.T) {
	for _, tc := range []struct {
		name          string
		status        string
		clientError   string
		serverError   string
		failedPath    string
		missingNode   bool
		noLeader      bool
		wantHealth    string
		wantStatus    string
		wantReasons   []string
		absentReasons []string
	}{
		{name: "healthy", status: "ready", wantHealth: "healthy", wantStatus: "ready"},
		{name: "lost heartbeat", status: "down", clientError: "client has not heartbeated", wantHealth: "degraded", wantStatus: "down",
			wantReasons: []string{"n1：", "Client 健康检查失败：client has not heartbeated", "Client 已失联", "Node heartbeat missed", "就绪 Client 0/1，没有可用 Client"}},
		{name: "disconnected", status: "disconnected", wantHealth: "degraded", wantStatus: "disconnected", wantReasons: []string{"Client 已断开连接"}},
		{name: "initializing", status: "initializing", wantHealth: "degraded", wantStatus: "initializing", wantReasons: []string{"Client 正在初始化"}},
		{name: "unknown node status", status: "unknown", wantHealth: "degraded", wantStatus: "unknown", wantReasons: []string{"当前状态：unknown"}, absentReasons: []string{"尚未注册"}},
		{name: "both agent roles unhealthy", status: "ready", clientError: "client unhealthy", serverError: "server unhealthy", wantHealth: "degraded", wantStatus: "ready",
			wantReasons: []string{"Server 健康检查失败：server unhealthy", "Client 健康检查失败：client unhealthy"}},
		{name: "node list forbidden", status: "ready", failedPath: "/v1/nodes", wantHealth: "degraded", wantStatus: "unknown",
			wantReasons: []string{"无法读取 Client 节点列表", "Permission denied"}, absentReasons: []string{"尚未注册", "没有可用 Client"}},
		{name: "node not registered", status: "ready", missingNode: true, wantHealth: "degraded", wantStatus: "not_registered", wantReasons: []string{"尚未注册或已被移除"}},
		{name: "event query forbidden", status: "down", failedPath: "/v1/node/client1", wantHealth: "degraded", wantStatus: "down",
			wantReasons: []string{"Client 已失联", "无法读取 Client 节点事件", "Permission denied"}},
		{name: "raft query forbidden", status: "ready", failedPath: "/v1/operator/raft/configuration", wantHealth: "degraded", wantStatus: "ready", wantReasons: []string{"无法读取 Raft 仲裁状态"}, absentReasons: []string{"未发现 Raft Leader"}},
		{name: "autopilot query forbidden", status: "ready", failedPath: "/v1/operator/autopilot/health", wantHealth: "degraded", wantStatus: "ready", wantReasons: []string{"无法读取 Server 健康状态"}},
		{name: "no leader", status: "ready", noLeader: true, wantHealth: "degraded", wantStatus: "unknown", wantReasons: []string{"没有找到可访问且已选出 Leader"}},
		{name: "agent unreachable", status: "ready", failedPath: "/v1/agent/health", wantHealth: "unreachable", wantStatus: "ready", wantReasons: []string{"Nomad HTTP API 无法连接或健康探测失败"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			eventTime := time.Date(2026, 12, 6, 13, 37, 54, 0, time.UTC)
			eventRequests := 0
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/node/client1" {
					eventRequests++
				}
				if r.URL.Path == tc.failedPath {
					http.Error(w, "Permission denied", http.StatusForbidden)
					return
				}
				var body any
				switch r.URL.Path {
				case "/v1/status/leader":
					body = "127.0.0.1:4647"
					if tc.noLeader {
						body = ""
					}
				case "/v1/operator/raft/configuration":
					body = map[string]any{"Servers": []RaftServer{{ID: "server1", Node: "n1.global", Leader: true, Voter: true}}}
				case "/v1/operator/autopilot/health":
					body = AutopilotHealth{Healthy: true, Servers: []ServerHealth{{ID: "server1", Healthy: true, Voter: true}}}
				case "/v1/nodes":
					body = []NodeStub{{ID: "client1", Name: "n1", Status: tc.status}}
					if tc.missingNode {
						body = []NodeStub{}
					}
				case "/v1/node/client1":
					// 事件顺序不作为前提，状态详情应选取时间最新的一条。
					body = NodeDetail{StatusUpdatedAt: eventTime.Unix(), Events: []NodeEvent{
						{Message: "Node heartbeat missed", Timestamp: eventTime},
						{Message: "Node registered", Timestamp: eventTime.Add(-time.Hour)},
					}}
				case "/v1/agent/health":
					body = AgentHealth{Server: &HealthPart{OK: tc.serverError == "", Message: tc.serverError}, Client: &HealthPart{OK: tc.clientError == "", Message: tc.clientError}}
					if tc.clientError != "" || tc.serverError != "" {
						w.WriteHeader(http.StatusInternalServerError)
					}
				case "/v1/agent/self":
					body = map[string]any{}
				default:
					t.Errorf("unexpected API request: %s", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				if err := json.NewEncoder(w).Encode(body); err != nil {
					t.Error(err)
				}
			}))
			t.Cleanup(api.Close)
			d, err := db.Open(ctx, filepath.Join(t.TempDir(), "status.db"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = d.Close() })
			keys, err := crypto.NewKeyringForTest(bytes.Repeat([]byte{7}, 32))
			if err != nil {
				t.Fatal(err)
			}
			token, err := keys.EncryptString("test-token", db.ClusterAdminTokenAAD("c1"))
			if err != nil {
				t.Fatal(err)
			}
			now := d.Now()
			err = d.WithTx(ctx, func(tx *sql.Tx) error {
				if err := db.InsertCluster(ctx, tx, &db.Cluster{ID: "c1", Name: "test", Type: "nomad", Mode: "single", Region: "global", Datacenter: "dc1",
					InitState: db.InitInitialized, AdminTokenEncrypted: token, CreatedAt: now, UpdatedAt: now}); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO ssh_keys (id, name, algorithm, public_key, private_key_encrypted, fingerprint, is_default, created_at, updated_at)
					VALUES ('k1', 'test', 'ed25519', 'pub', 'priv', 'fp', 1, ?, ?)`, db.FormatTime(now), db.FormatTime(now)); err != nil {
					return err
				}
				if err := db.InsertNode(ctx, tx, &db.Node{ID: "n1", Name: "n1", Host: "127.0.0.1", SSHUser: "root", SSHKeyID: "k1", CreatedAt: now, UpdatedAt: now}); err != nil {
					return err
				}
				return db.InsertClusterNode(ctx, tx, &db.ClusterNode{ID: "m1", ClusterID: "c1", NodeID: "n1", Role: RoleServerClient,
					APIAddr: api.URL, AdvertiseAddr: "127.0.0.1", InstallState: "installed", NodeConfigJSON: `{"node_name":"n1"}`, CreatedAt: now, UpdatedAt: now})
			})
			if err != nil {
				t.Fatal(err)
			}
			s := &Service{DB: d, Keys: keys}
			rep, err := s.StatusDetail(ctx, "c1")
			if err != nil {
				t.Fatal(err)
			}
			if rep.Health != tc.wantHealth || len(rep.Nodes) != 1 || rep.Nodes[0].ClientStatus != tc.wantStatus {
				t.Fatalf("unexpected status: %+v nodes=%+v", rep, rep.Nodes)
			}
			reasons := strings.Join(rep.HealthReasons, "\n")
			for _, want := range tc.wantReasons {
				if !strings.Contains(reasons, want) {
					t.Errorf("missing reason %q: %s", want, reasons)
				}
			}
			for _, absent := range tc.absentReasons {
				if strings.Contains(reasons, absent) {
					t.Errorf("misleading reason %q: %s", absent, reasons)
				}
			}
			if tc.wantHealth == "healthy" && (len(rep.HealthReasons) != 0 || rep.Nodes[0].Error != "" || eventRequests != 0) {
				t.Fatalf("healthy node has errors or unnecessary detail requests: %+v", rep)
			}
			if tc.clientError != "" && (!rep.Nodes[0].Reachable || rep.Nodes[0].ServiceStatus != "active") {
				t.Fatal("unhealthy Client must not hide reachable agent")
			}
			if tc.status == "down" && tc.failedPath == "" {
				n := rep.Nodes[0]
				if n.ClientUpdatedAt == nil || !n.ClientUpdatedAt.Equal(eventTime) || n.ClientEvent == nil || n.ClientEvent.Message != "Node heartbeat missed" {
					t.Fatalf("missing heartbeat event or status time: %+v", n)
				}
			}
			stored, err := db.GetCluster(ctx, d.Reader, "c1")
			if err != nil || stored.HealthStatus != tc.wantHealth {
				t.Fatalf("cluster health not persisted: %+v err=%v", stored, err)
			}
		})
	}
}
