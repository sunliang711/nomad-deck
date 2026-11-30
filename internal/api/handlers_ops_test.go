package api

import (
	"testing"

	"nomad-deck/internal/db"
)

// TestTaskOfScheduledUpgradeTime covers both persisted booking times and legacy schedule IDs.
func TestTaskOfScheduledUpgradeTime(t *testing.T) {
	const scheduleID = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
	for _, tc := range []struct {
		name   string
		action string
		params string
		want   any
	}{
		{"booked", "system.self_update", `{"schedule_id":"` + scheduleID + `","scheduled_at":"2026-11-30T01:00:00.123Z"}`, "2026-11-30T01:00:00Z"},
		{"legacy", "system.self_update", `{"schedule_id":"` + scheduleID + `"}`, "2016-07-30T23:54:10Z"},
		{"immediate", "system.self_update", `{"schedule_id":""}`, nil},
		{"invalid", "system.self_update", `{"schedule_id":"invalid"}`, nil},
		{"unrelated", "cluster.upgrade", `{"schedule_id":"` + scheduleID + `"}`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := taskOf(&db.OperationTask{Action: tc.action, ParamsRedactedJSON: tc.params}).ScheduledAt
			if got != tc.want {
				t.Errorf("ScheduledAt = %v, want %v", got, tc.want)
			}
		})
	}
}
