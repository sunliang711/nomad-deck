package ops

import (
	"context"
	"errors"
	"testing"
	"time"

	"nomad-deck/internal/db"
)

func TestRuntimeBlockedByAndSafeCancel(t *testing.T) {
	e := newEngine(t)
	ctx := context.Background()
	lock := []LockReq{{Key: "cluster:x", Mode: Exclusive}}
	release := make(chan struct{})
	inStep := make(chan struct{})
	first, err := e.Submit(ctx, Spec{Action: "cluster.deploy", Locks: lock, Run: func(ctx context.Context, t *Task) error {
		close(inStep)
		<-release
		return nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	<-inStep
	second, err := e.Submit(ctx, Spec{Action: "docker.install", Locks: lock, Run: func(ctx context.Context, t *Task) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	rt := e.Runtime(second.ID)
	if rt == nil || !rt.Cancelable || len(rt.BlockedBy) != 1 || rt.BlockedBy[0].TaskID != first.ID || rt.BlockedBy[0].Action != "cluster.deploy" {
		t.Fatalf("runtime of queued task: %+v", rt)
	}
	if rt := e.Runtime(first.ID); rt == nil || rt.Cancelable {
		t.Fatalf("running non-interruptible task reported cancelable: %+v", rt)
	}
	if _, err := e.CancelSafely(first.ID); !errors.Is(err, ErrNotCancelable) {
		t.Fatalf("cancel of running step: %v", err)
	}
	if ok, err := e.CancelSafely(second.ID); !ok || err != nil {
		t.Fatalf("cancel queued: %v %v", ok, err)
	}
	close(release)
	e.Wait()
	got, _ := db.GetTask(ctx, e.DB.Reader, second.ID)
	if got.Status != db.TaskCancelled {
		t.Fatalf("queued task status %s", got.Status)
	}
}

func TestInterruptibleStepCanBeCancelled(t *testing.T) {
	e := newEngine(t)
	ctx := context.Background()
	started := make(chan struct{})
	task, err := e.Submit(ctx, Spec{Action: "cluster.deploy", Locks: []LockReq{{Key: "k", Mode: Exclusive}}, Run: func(ctx context.Context, t *Task) error {
		done := t.Interruptible()
		defer done()
		close(started)
		<-ctx.Done()
		return ctx.Err()
	}})
	if err != nil {
		t.Fatal(err)
	}
	<-started
	if ok, err := e.CancelSafely(task.ID); !ok || err != nil {
		t.Fatalf("cancel interruptible: %v %v", ok, err)
	}
	e.Wait()
	got, _ := db.GetTask(ctx, e.DB.Reader, task.ID)
	if got.Status != db.TaskCancelled {
		t.Fatalf("status %s", got.Status)
	}
}
