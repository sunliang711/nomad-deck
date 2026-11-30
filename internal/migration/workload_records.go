package migration

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"

	"nomad-deck/internal/db"
)

const workloadHistoryPrefix = "migration.workload_history."

type workloadAccount struct {
	Username     string `json:"username"`
	PasswordHash string `json:"password_hash"`
	Role         string `json:"role"`
	Disabled     bool   `json:"disabled"`
}

type workloadRecords struct {
	Accounts []workloadAccount `json:"accounts,omitempty"`
	History  *workloadHistory  `json:"history,omitempty"`
}

type workloadHistory struct {
	Audit []map[string]any  `json:"audit_logs,omitempty"`
	Tasks []map[string]any  `json:"operation_tasks,omitempty"`
	Steps []map[string]any  `json:"operation_task_steps,omitempty"`
	Logs  map[string][]byte `json:"step_logs,omitempty"`
	Cron  []map[string]any  `json:"cron_job_runs,omitempty"`
}

// validate checks account identities without touching active accounts.
func (r workloadRecords) validate() error {
	seen := map[string]bool{}
	for _, a := range r.Accounts {
		key := strings.ToLower(a.Username)
		if a.Username == "" || len(a.Username) > 128 || strings.TrimSpace(a.Username) != a.Username || seen[key] ||
			(a.Role != db.RoleAdmin && a.Role != db.RoleViewer) || !validWorkloadPasswordHash(a.PasswordHash) {
			return badRequest("工作负载迁移包包含无效或重复的管理端账号")
		}
		seen[key] = true
	}
	return nil
}

// validWorkloadPasswordHash bounds the costs and lengths of imported login hashes.
func validWorkloadPasswordHash(encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return false
	}
	var memory, iterations uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &iterations, &threads); err != nil ||
		memory < 8*uint32(threads) || memory > 128<<10 || iterations == 0 || iterations > 6 || threads == 0 || threads > 8 ||
		parts[3] != fmt.Sprintf("m=%d,t=%d,p=%d", memory, iterations, threads) {
		return false
	}
	salt, saltErr := base64.RawStdEncoding.DecodeString(parts[4])
	hash, hashErr := base64.RawStdEncoding.DecodeString(parts[5])
	return saltErr == nil && hashErr == nil && len(salt) >= 8 && len(salt) <= 64 && len(hash) >= 16 && len(hash) <= 64
}

// workRows reads a fixed SELECT with a cumulative size budget.
func workRows(ctx context.Context, tx *sql.Tx, query string, budget *int) ([]map[string]any, error) {
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for rows.Next() {
		values := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range values {
			ptrs[i] = &values[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		r := make(map[string]any, len(cols))
		for i, c := range cols {
			r[c] = encodeValue(values[i])
		}
		data, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		*budget -= len(data) + 1
		if *budget < 0 {
			return nil, badRequest("所选历史记录超出工作负载迁移包大小上限")
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// exportWorkloadRecords captures selected control-plane history in one read transaction.
func (s *Workloads) exportWorkloadRecords(ctx context.Context, include []string) (workloadRecords, error) {
	var out workloadRecords
	options := map[string]bool{}
	for _, option := range include {
		switch option {
		case "admins", "audit_logs", "operation_tasks", "cron_job_runs":
			options[option] = true
		default:
			return out, badRequest("不支持的工作负载迁移选项")
		}
	}
	if len(options) == 0 {
		return out, nil
	}
	tx, err := s.DB.Reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if options["admins"] {
		rows, err := tx.QueryContext(ctx, `SELECT username, password_hash, role, is_disabled FROM admins ORDER BY username`)
		if err != nil {
			return out, err
		}
		defer rows.Close()
		for rows.Next() {
			var a workloadAccount
			if err := rows.Scan(&a.Username, &a.PasswordHash, &a.Role, &a.Disabled); err != nil {
				return out, err
			}
			out.Accounts = append(out.Accounts, a)
		}
		if err := rows.Err(); err != nil {
			return out, err
		}
	}
	h := &workloadHistory{}
	budget := MaxWorkloadBundle / 2
	if options["audit_logs"] {
		h.Audit, err = workRows(ctx, tx, `SELECT * FROM audit_logs ORDER BY id`, &budget)
		if err != nil {
			return out, err
		}
	}
	if options["operation_tasks"] {
		h.Tasks, err = workRows(ctx, tx, `SELECT * FROM operation_tasks ORDER BY id`, &budget)
		if err != nil {
			return out, err
		}
		h.Steps, err = workRows(ctx, tx, `SELECT * FROM operation_task_steps ORDER BY id`, &budget)
		if err != nil {
			return out, err
		}
		h.Logs = map[string][]byte{}
		dataRoot, err := filepath.EvalSymlinks(s.DataDir)
		if err != nil {
			return out, err
		}
		root := &Service{DataDir: dataRoot}
		for _, step := range h.Steps {
			path := db.RowString(step, "log_path")
			delete(step, "log_path")
			if path == "" {
				continue
			}
			if !filepath.IsAbs(path) {
				path = filepath.Join(dataRoot, path)
			}
			real, err := filepath.EvalSymlinks(path)
			if errors.Is(err, os.ErrNotExist) {
				step["log_missing"] = true
				continue
			}
			if err != nil {
				return out, err
			}
			if _, ok := root.relLog(real); !ok {
				step["log_missing"] = true
				continue
			}
			f, err := os.Open(real)
			if err != nil {
				return out, err
			}
			st, err := f.Stat()
			if err != nil || !st.Mode().IsRegular() {
				f.Close()
				return out, badRequest("无法读取运维步骤日志")
			}
			log, err := io.ReadAll(io.LimitReader(f, int64(budget)+1))
			f.Close()
			if err != nil {
				return out, err
			}
			budget -= (len(log)*4 + 2) / 3
			if budget < 0 {
				return out, badRequest("运维步骤日志超出工作负载迁移包大小上限")
			}
			h.Logs[db.RowString(step, "id")] = log
		}
	}
	if options["cron_job_runs"] {
		h.Cron, err = workRows(ctx, tx, `SELECT r.*, c.job_key AS source_job_key, c.name AS source_job_name
			FROM cron_job_runs r JOIN cron_jobs c ON r.cron_job_id = c.id ORDER BY r.id`, &budget)
		if err != nil {
			return out, err
		}
	}
	if options["audit_logs"] || options["operation_tasks"] || options["cron_job_runs"] {
		out.History = h
	}
	return out, nil
}

// applyWorkloadRecords restores accounts and associates cron history with existing schedules.
func (s *Workloads) applyWorkloadRecords(ctx context.Context, records workloadRecords, selected map[string]bool) (string, error) {
	archiveID := ""
	err := s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		now := s.DB.Now()
		for _, a := range records.Accounts {
			if !selected["account:"+a.Username] {
				continue
			}
			var count int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM admins WHERE lower(username) = lower(?)`, a.Username).Scan(&count); err != nil {
				return err
			}
			if count != 0 {
				return conflict("preview_stale", "目标账号已变化")
			}
			if err := db.InsertAdmin(ctx, tx, &db.Admin{ID: db.NewID(), Username: a.Username, PasswordHash: a.PasswordHash,
				Role: a.Role, Disabled: a.Disabled, CreatedAt: now}); err != nil {
				return err
			}
		}
		if records.History == nil {
			return nil
		}
		history := *records.History
		history.Cron = nil
		for _, run := range records.History.Cron {
			job, err := db.GetCronJobByKey(ctx, tx, db.RowString(run, "source_job_key"))
			if errors.Is(err, db.ErrNotFound) || job == nil && err == nil {
				history.Cron = append(history.Cron, run)
				continue
			}
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO cron_job_runs (id, cron_job_id, run_key, scheduled_for, operation_task_id,
				trigger_type, status, summary, detail_log, duration_ms, started_at, finished_at) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(run_key) DO NOTHING`, db.NewID(), job.ID, "migration:"+workloadFingerprint([]string{job.ID, db.RowString(run, "run_key")}),
				run["scheduled_for"], run["trigger_type"], archivedCronStatus(db.RowString(run, "status")), run["summary"], run["detail_log"],
				run["duration_ms"], run["started_at"], run["finished_at"])
			if err != nil {
				return err
			}
		}
		if len(history.Audit)+len(history.Tasks)+len(history.Steps)+len(history.Cron) == 0 {
			return nil
		}
		data, err := json.Marshal(history)
		if err != nil {
			return err
		}
		archiveID = db.NewID()
		key := workloadHistoryPrefix + archiveID
		ciphertext, err := s.Keys.Encrypt(data, db.SettingAAD(key))
		if err != nil {
			return err
		}
		return db.PutSetting(ctx, tx, key, ciphertext, true, db.FormatTime(now))
	})
	return archiveID, err
}

// archivedCronStatus ensures imported executions are historical.
func archivedCronStatus(status string) string {
	if status == "running" {
		return "skipped"
	}
	return status
}

// WorkloadHistoryRef is a downloadable imported history archive.
type WorkloadHistoryRef struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"created_at"`
}

// History lists stored history archives without reading their contents.
func (s *Workloads) History(ctx context.Context) ([]WorkloadHistoryRef, error) {
	rows, err := s.DB.Reader.QueryContext(ctx, `SELECT key, updated_at FROM system_settings WHERE key GLOB ? AND is_secret = 1 ORDER BY key DESC`, workloadHistoryPrefix+"*")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WorkloadHistoryRef{}
	for rows.Next() {
		var key, created string
		if err := rows.Scan(&key, &created); err != nil {
			return nil, err
		}
		out = append(out, WorkloadHistoryRef{ID: strings.TrimPrefix(key, workloadHistoryPrefix), CreatedAt: db.ParseTime(created)})
	}
	return out, rows.Err()
}

// HistoryData decrypts a stored history archive for an authorized download.
func (s *Workloads) HistoryData(ctx context.Context, id string) ([]byte, error) {
	if !workloadName.MatchString(id) {
		return nil, badRequest("历史归档 ID 无效")
	}
	key := workloadHistoryPrefix + id
	value, secret, err := db.GetSetting(ctx, s.DB.Reader, key)
	if err != nil || !secret {
		return nil, badRequest("历史归档不存在")
	}
	return s.Keys.Decrypt(value, db.SettingAAD(key))
}
