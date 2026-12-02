package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/db"
)

// MigrationJob carries a current definition and its portable submission source.
type MigrationJob struct {
	ID             string            `json:"id"`
	Namespace      string            `json:"namespace"`
	ParentID       string            `json:"parent_id,omitempty"`
	Status         string            `json:"status"`
	Stopped        bool              `json:"stopped"`
	HCL            string            `json:"hcl,omitempty"`
	Variables      map[string]string `json:"variables,omitempty"`
	VariableSource string            `json:"variable_source,omitempty"`
	Job            Job               `json:"job"`
}

// MigrationJobs exports the current definition of every Job listed by Nomad.
func (s *Service) MigrationJobs(ctx context.Context, clusterID, namespace string) ([]MigrationJob, error) {
	stubs, err := s.List(ctx, clusterID, ListFilter{Namespace: namespace})
	if err != nil {
		return nil, err
	}
	c, err := s.api(ctx, clusterID)
	if err != nil {
		return nil, err
	}
	out := make([]MigrationJob, 0, len(stubs))
	for _, st := range stubs {
		d, err := s.DefinitionOf(ctx, clusterID, st.Namespace, st.ID, nil)
		if err != nil || d == nil || d.Job == nil {
			return nil, badRequest("无法读取 Job %s/%s 的当前定义，请刷新后重新导出", st.Namespace, st.ID)
		}
		j := MigrationJob{ID: st.ID, Namespace: st.Namespace, ParentID: st.ParentID, Status: st.Status, Stopped: st.Stop || st.Status == "dead", Job: d.Job}
		if d.Editable && d.HCL != "" {
			if d.HCLSource == "nomad_submission" {
				var sub struct {
					Source        string
					Format        string
					Variables     string
					VariableFlags map[string]string
				}
				p := fmt.Sprintf("%s/submission%s&version=%d", jobPath(st.ID), q(st.Namespace), d.Version)
				if err := c.Request(ctx, http.MethodGet, p, nil, &sub); err != nil {
					return nil, badRequest("无法读取 Job %s/%s 的提交源码，请重试", st.Namespace, st.ID)
				}
				if sub.Format == "hcl2" || sub.Format == "" {
					j.HCL, j.Variables, j.VariableSource = sub.Source, sub.VariableFlags, sub.Variables
				}
			} else {
				j.HCL = d.HCL
			}
			if rev := s.revisionForVersion(ctx, clusterID, st.Namespace, st.ID, d.Version); j.HCL != "" && rev != nil && rev.VariablesEncrypted != "" {
				vars, err := s.Keys.Decrypt(rev.VariablesEncrypted, db.JobVariablesAAD(rev.ID))
				if err != nil || json.Unmarshal(vars, &j.Variables) != nil {
					return nil, badRequest("无法读取 Job %s/%s 的提交变量", st.Namespace, st.ID)
				}
			}
		}
		out = append(out, j)
	}
	return out, nil
}

// ValidateMigrationJob verifies that the archive identity matches the job body.
func ValidateMigrationJob(j MigrationJob) error {
	if err := validRef(j.Namespace, j.ID); err != nil {
		return err
	}
	if str(j.Job["ID"]) != j.ID || str(j.Job["Namespace"]) != j.Namespace || str(j.Job["ParentID"]) != j.ParentID {
		return badRequest("Job 元数据与定义不一致")
	}
	return nil
}

// RestoreMigrationJob submits a root job using the previewed target index.
// When forceStop is true, the job is always registered in a stopped state.
func (s *Service) RestoreMigrationJob(ctx context.Context, actor audit.Actor, clusterID string, j MigrationJob, index uint64, forceStop bool) error {
	if err := ValidateMigrationJob(j); err != nil {
		return err
	}
	if j.ParentID != "" {
		return badRequest("派生子 Job 由父 Job 调度")
	}
	body := make(Job, len(j.Job))
	for k, v := range j.Job {
		body[k] = v
	}
	for _, k := range []string{"Status", "StatusDescription", "Stable", "Version", "SubmitTime", "CreateIndex", "ModifyIndex", "JobModifyIndex"} {
		delete(body, k)
	}
	body["Stop"] = j.Stopped || forceStop
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	mode := "json"
	if j.HCL != "" {
		mode = "hcl"
	}
	_, err = s.submit(ctx, actor, &planRecord{ClusterID: clusterID, Namespace: j.Namespace, JobID: j.ID, JobJSON: data,
		HCL: j.HCL, Variables: j.Variables, VariableSource: j.VariableSource, JobModifyIndex: index, Source: "workbench", EditMode: mode, InputType: mode})
	return err
}
