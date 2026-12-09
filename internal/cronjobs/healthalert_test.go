package cronjobs

import (
	"strings"
	"testing"
	"time"
)

func TestHealthTracker(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	t0 := time.Date(2026, 12, 6, 13, 40, 0, 0, time.UTC)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	var tr healthTracker
	aliyun := healthProblem{Key: "cluster:a", Title: "集群 n-aliyun（Nomad）状态：degraded", Lines: []string{"就绪 Client 0/1，没有可用 Client，任务无法调度"}}
	host := healthProblem{Key: "node:h", Title: "主机 h1（10.0.0.1）不可达", Lines: []string{"dial tcp: i/o timeout"}}

	m := tr.observe(at(0), []healthProblem{aliyun}, time.Hour, loc)
	if m == nil || m.Recovery || !strings.Contains(m.Subject, "新增 1 项") ||
		!strings.Contains(m.Body, "就绪 Client 0/1") || !strings.Contains(m.Body, "21:40:00 CST") {
		t.Fatalf("first alert: %+v", m)
	}
	if m := tr.observe(at(5), []healthProblem{aliyun}, time.Hour, loc); m != nil {
		t.Fatalf("ongoing problem within cooldown must stay quiet: %+v", m)
	}
	// A second item alerts at once and lists the ongoing one.
	m = tr.observe(at(10), []healthProblem{aliyun, host}, time.Hour, loc)
	if m == nil || !strings.Contains(m.Subject, "新增 1 项（当前共 2 项异常）") || !strings.Contains(m.Body, "新增异常（1）\n- 主机 h1") ||
		!strings.Contains(m.Body, "持续异常（1）\n- 集群 n-aliyun（Nomad）状态：degraded（12-06 21:40 起，已持续 10 分钟）") {
		t.Fatalf("second item: %+v", m)
	}
	// One recovers: recovery mail that still lists the other.
	m = tr.observe(at(20), []healthProblem{host}, time.Hour, loc)
	if m == nil || m.Recovery || !strings.Contains(m.Subject, "1 项已恢复，仍有 1 项异常") ||
		!strings.Contains(m.Body, "已恢复（1）\n- 集群 n-aliyun（Nomad）状态：degraded（异常持续 20 分钟）") {
		t.Fatalf("partial recovery: %+v", m)
	}
	// Flapping: n-aliyun is back within an hour of recovering, no new alert.
	if m := tr.observe(at(25), []healthProblem{host, aliyun}, time.Hour, loc); m != nil {
		t.Fatalf("flapping item must not alert again: %+v", m)
	}
	// It recovers again before any mail mentioned it: no recovery mail.
	if m := tr.observe(at(30), []healthProblem{host}, time.Hour, loc); m != nil {
		t.Fatalf("unnotified recovery must stay quiet: %+v", m)
	}
	// Hourly reminder for the item that is still failing.
	if m := tr.observe(at(65), []healthProblem{host}, time.Hour, loc); m != nil {
		t.Fatalf("reminder waits a full hour after the last mail: %+v", m)
	}
	m = tr.observe(at(80), []healthProblem{host}, time.Hour, loc)
	if m == nil || !strings.Contains(m.Subject, "提醒：仍有 1 项异常") || !strings.Contains(m.Body, "已持续 1 小时 10 分钟）") {
		t.Fatalf("reminder: %+v", m)
	}
	// Full recovery.
	m = tr.observe(at(85), nil, time.Hour, loc)
	if m == nil || !m.Recovery || !strings.Contains(m.Subject, "已恢复：1 项恢复正常") || !strings.Contains(m.Body, "当前所有主机与集群均正常") {
		t.Fatalf("full recovery: %+v", m)
	}
	if m := tr.observe(at(90), nil, time.Hour, loc); m != nil {
		t.Fatalf("healthy runs send nothing: %+v", m)
	}
	// After the cooldown a returning item alerts again.
	if m := tr.observe(at(200), []healthProblem{aliyun}, time.Hour, loc); m == nil || !strings.Contains(m.Subject, "新增 1 项") {
		t.Fatalf("item returning after cooldown alerts: %+v", m)
	}
}

func TestSpaced(t *testing.T) {
	if got := "已持续" + spaced("25 分钟"); got != "已持续 25 分钟" {
		t.Fatal(got)
	}
	if got := "已持续" + spaced("不到 1 分钟"); got != "已持续不到 1 分钟" {
		t.Fatal(got)
	}
}

func TestHumanDuration(t *testing.T) {
	for d, want := range map[time.Duration]string{
		20 * time.Second: "不到 1 分钟", 25 * time.Minute: "25 分钟", time.Hour: "1 小时", 95 * time.Minute: "1 小时 35 分钟", 24 * time.Hour: "1 天",
	} {
		if got := humanDuration(d); got != want {
			t.Errorf("humanDuration(%v) = %q, want %q", d, got, want)
		}
	}
}

func TestHealthTrackerReminderModes(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	t0 := time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
	at := func(d time.Duration) time.Time { return t0.Add(d) }
	item := healthProblem{Key: "job:c1:default:gw", Title: "集群 n-aliyun · Job gw（running）异常", Lines: []string{"健康检查失败"}}

	// 1. reminderInterval = 0 (default: never remind; alert once + recovery).
	var trOnce healthTracker
	m := trOnce.observeWithReminder(at(0), []healthProblem{item}, 0, time.Hour, loc, jobHealthMailCopy, nil)
	if m == nil || !strings.Contains(m.Body, "不再重复提醒，恢复时另行通知") {
		t.Fatalf("initial alert mismatch: %+v", m)
	}
	// Stays quiet even after 3 days of ongoing failure.
	for _, after := range []time.Duration{time.Hour, 24 * time.Hour, 72 * time.Hour} {
		if m := trOnce.observeWithReminder(at(after), []healthProblem{item}, 0, time.Hour, loc, jobHealthMailCopy, nil); m != nil {
			t.Fatalf("reminder=0 must stay quiet after %v, got %+v", after, m)
		}
	}
	// Recovers after 73h -> sends recovery mail.
	m = trOnce.observeWithReminder(at(73*time.Hour), nil, 0, time.Hour, loc, jobHealthMailCopy, nil)
	if m == nil || !m.Recovery || !strings.Contains(m.Subject, "已恢复") {
		t.Fatalf("recovery mail mismatch: %+v", m)
	}
	// Flaps back 10m after recovery -> suppressed during 1h flap cooldown.
	if m := trOnce.observeWithReminder(at(73*time.Hour+10*time.Minute), []healthProblem{item}, 0, time.Hour, loc, jobHealthMailCopy, nil); m != nil {
		t.Fatalf("flap within cooldown should be suppressed, got %+v", m)
	}
	// Still failing after flap cooldown expires (74h+10m) -> promoted and alerts once so it is never lost.
	m = trOnce.observeWithReminder(at(74*time.Hour+10*time.Minute), []healthProblem{item}, 0, time.Hour, loc, jobHealthMailCopy, nil)
	if m == nil || m.Recovery || !strings.Contains(m.Subject, "新增 1 项") {
		t.Fatalf("persisting flap after cooldown must alert once, got %+v", m)
	}
	// Then stays quiet again until recovery.
	if m := trOnce.observeWithReminder(at(100*time.Hour), []healthProblem{item}, 0, time.Hour, loc, jobHealthMailCopy, nil); m != nil {
		t.Fatalf("promoted flap must stay quiet once notified, got %+v", m)
	}

	// 2. reminderInterval = 24h (daily).
	var trDaily healthTracker
	m = trDaily.observeWithReminder(at(0), []healthProblem{item}, 24*time.Hour, time.Hour, loc, clusterHealthMailCopy, nil)
	if m == nil || !strings.Contains(m.Body, "最多每 1 天提醒一次") {
		t.Fatalf("daily initial alert mismatch: %+v", m)
	}
	if m := trDaily.observeWithReminder(at(23*time.Hour), []healthProblem{item}, 24*time.Hour, time.Hour, loc, clusterHealthMailCopy, nil); m != nil {
		t.Fatalf("daily reminder fired too early: %+v", m)
	}
	m = trDaily.observeWithReminder(at(24*time.Hour), []healthProblem{item}, 24*time.Hour, time.Hour, loc, clusterHealthMailCopy, nil)
	if m == nil || !strings.Contains(m.Subject, "提醒：仍有 1 项异常") {
		t.Fatalf("daily reminder did not fire at 24h: %+v", m)
	}
}
