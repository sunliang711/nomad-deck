package nodecredentials

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
)

func TestPublishContinuesAfterNodeFailure(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	d, err := db.Open(ctx, filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	engine := ops.NewEngine(d, slog.New(slog.NewTextHandler(io.Discard, nil)), dir)
	members := []*db.ClusterNode{{NodeID: "one", NodeName: "one"}, {NodeID: "two", NodeName: "two"}, {NodeID: "three", NodeName: "three"}}
	var visited []string
	written := 0
	task, err := engine.Submit(ctx, ops.Spec{Action: "cluster.credentials_export", Run: func(ctx context.Context, task *ops.Task) error {
		var err error
		written, err = Publish(ctx, task, members, "nomad", []byte("ciphertext"), func(ctx context.Context, member *db.ClusterNode, data []byte) error {
			visited = append(visited, member.NodeID)
			if member.NodeID == "two" {
				return errors.New("host unavailable")
			}
			return nil
		})
		return err
	}})
	if err != nil {
		t.Fatal(err)
	}
	engine.Wait()
	if written != 2 || len(visited) != 3 {
		t.Fatal("node failure prevented other backups")
	}
	record, err := db.GetTask(ctx, d.Reader, task.ID)
	if err != nil || record.Status != db.TaskFailed || record.ParamsRedactedJSON != "{}" {
		t.Fatal("partial export must be visible as failed without persisting credentials")
	}
	steps, err := db.ListSteps(ctx, d.Reader, task.ID)
	if err != nil || len(steps) != 3 || steps[0].Status != db.TaskSuccess || steps[1].Status != db.TaskFailed || steps[2].Status != db.TaskSuccess {
		t.Fatal("individual node results were not recorded")
	}
}
