package cron

import (
	"time"
)

// JobAlert is one unhealthy Nomad job recorded by the latest job health check,
// surfaced on the dashboard summary.
type JobAlert struct {
	ClusterID   string    `json:"cluster_id"`
	ClusterName string    `json:"cluster_name"`
	Namespace   string    `json:"namespace"`
	JobID       string    `json:"job_id"`
	JobType     string    `json:"job_type"`
	Status      string    `json:"status"`
	Severity    string    `json:"severity"` // "critical" | "warning"
	Summary     string    `json:"summary"`
	Reasons     []string  `json:"reasons"`
	Since       time.Time `json:"since"`
}
