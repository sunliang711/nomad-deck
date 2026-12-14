package api

import (
	"context"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/backup"
	"nomad-deck/internal/consul"
	"nomad-deck/internal/cron"
	"nomad-deck/internal/db"
	"nomad-deck/internal/dockerhub"
	"nomad-deck/internal/firewall"
	"nomad-deck/internal/hosts"
	"nomad-deck/internal/integration"
	"nomad-deck/internal/jobs"
	"nomad-deck/internal/migration"
	"nomad-deck/internal/netx"
	"nomad-deck/internal/nomad"
	"nomad-deck/internal/notify"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/release"
	"nomad-deck/internal/rotation"
	"nomad-deck/internal/selfupdate"
	"nomad-deck/internal/vault"
	"nomad-deck/internal/version"
	"nomad-deck/internal/volume"
	"nomad-deck/internal/workbench"
)

// API holds handler dependencies.
type API struct {
	DB                *db.DB
	Auth              *auth.Service
	Hosts             *hosts.Service
	Firewall          *firewall.Service
	Proxy             *netx.Manager
	Notify            *notify.Manager
	Ops               *ops.Engine
	Releases          *release.Provider
	DockerHub         *dockerhub.Client
	Vault             *vault.Service
	Nomad             *nomad.Service
	Consul            *consul.Service
	Volumes           *volume.Service
	Integrations      *integration.Service
	Jobs              *jobs.Service
	Workbench         *workbench.Service
	Cron              *cron.Scheduler
	Migration         *migration.Service
	WorkloadMigration *migration.Workloads
	Backup            *backup.Service
	Rotation          *rotation.Service
	SelfUpdate        *selfupdate.Service
	UI                http.Handler
	Log               *slog.Logger
	AllowedOrigins    map[string]bool
	IsAllowedOrigin   func(origin string) bool
	ReloadOrigins     func(ctx context.Context) error
	StartupPublicURL  string
	TrustedProxies    []netip.Prefix
	HTTPS             bool // cookies and HSTS assume the browser uses HTTPS
	Ready             *atomic.Bool

	logStreamMu       sync.Mutex
	logStreamsGlobal  int
	logStreamsSession map[string]int
	logStreamsNode    map[string]int

	volXferMu     sync.Mutex
	volXferGlobal int
	volXferNode   map[string]int

	dockerHubOnce sync.Once
	dockerHubDef  *dockerhub.Client
}

func (a *API) acquireLogStream(sessionID, nodeID string) (func(), bool) {
	const (
		maxGlobalLogStreams  = 32
		maxSessionLogStreams = 4
		maxNodeLogStreams    = 4
	)
	a.logStreamMu.Lock()
	defer a.logStreamMu.Unlock()
	if a.logStreamsGlobal >= maxGlobalLogStreams {
		return nil, false
	}
	if a.logStreamsSession == nil {
		a.logStreamsSession = map[string]int{}
	}
	if a.logStreamsNode == nil {
		a.logStreamsNode = map[string]int{}
	}
	if a.logStreamsSession[sessionID] >= maxSessionLogStreams {
		return nil, false
	}
	if a.logStreamsNode[nodeID] >= maxNodeLogStreams {
		return nil, false
	}
	a.logStreamsGlobal++
	a.logStreamsSession[sessionID]++
	a.logStreamsNode[nodeID]++
	var once sync.Once
	return func() {
		once.Do(func() {
			a.logStreamMu.Lock()
			defer a.logStreamMu.Unlock()
			a.logStreamsGlobal--
			if a.logStreamsSession[sessionID] <= 1 {
				delete(a.logStreamsSession, sessionID)
			} else {
				a.logStreamsSession[sessionID]--
			}
			if a.logStreamsNode[nodeID] <= 1 {
				delete(a.logStreamsNode, nodeID)
			} else {
				a.logStreamsNode[nodeID]--
			}
		})
	}, true
}

// Handler builds the HTTP handler tree.
func (a *API) Handler() http.Handler {
	r := chi.NewRouter()
	r.Use(a.recoverer, a.securityHeaders, a.clientIP, a.accessLog)

	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": version.Version})
	})
	r.Get("/readyz", a.readyz)

	r.Route("/api/v1", func(r chi.Router) {
		r.Use(a.sameOrigin, a.authenticate, a.barrierGuard)
		r.NotFound(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusNotFound, "not_found", "接口不存在")
		})
		r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "请求方法不被允许")
		})

		r.Get("/auth/status", a.authStatus)
		r.Post("/auth/setup", a.authSetup)
		r.Post("/auth/login", a.authLogin)

		r.Group(func(session chi.Router) {
			session.Use(a.requireSession)
			admin := session.With(a.requireAdmin)
			a.mountAdmins(session, admin)
			a.mountAudit(session, admin)
			a.mountAuth(session, admin)
			a.mountBackup(session, admin)
			a.mountClusters(session, admin)
			a.mountConsul(session, admin)
			a.mountCron(session, admin)
			a.mountDashboard(session, admin)
			a.mountDocker(session, admin)
			a.mountFirewall(session, admin)
			a.mountHostTerminal(session, admin)
			a.mountInfra(session, admin)
			a.mountIntegrations(session, admin)
			a.mountJobs(session, admin)
			a.mountMigration(session, admin)
			a.mountNodeCredentials(session, admin)
			a.mountNomad(session, admin)
			a.mountNotifications(session, admin)
			a.mountOps(session, admin)
			a.mountReleaseCache(session, admin)
			a.mountSelfUpdate(session, admin)
			a.mountSettings(session, admin)
			a.mountSMTP(session, admin)
			a.mountTerminal(session, admin)
			a.mountVaultKVArchive(session, admin)
			a.mountVolumeTransfer(session, admin)
			a.mountWorkbench(session, admin)
			a.mountWorkloadMigration(session, admin)
		})
	})
	r.NotFound(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/api" || strings.HasPrefix(req.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "not_found", "API 接口不存在")
			return
		}
		if a.UI != nil {
			a.UI.ServeHTTP(w, req)
			return
		}
		http.NotFound(w, req)
	})
	return r
}

func (a *API) readyz(w http.ResponseWriter, r *http.Request) {
	if a.Ready == nil || !a.Ready.Load() {
		writeError(w, http.StatusServiceUnavailable, "not_ready", "服务尚未就绪")
		return
	}
	if err := a.DB.Ping(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "db_unavailable", "数据库不可用")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func fmtTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339)
}
