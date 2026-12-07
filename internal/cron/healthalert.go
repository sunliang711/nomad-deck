package cron

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// healthProblem is one failing item found by the health check: an
// unreachable host or a cluster that is not healthy.
type healthProblem struct {
	Key   string   // stable identity, e.g. "node:<id>" or "cluster:<id>"
	Title string   // one-line description
	Lines []string // details (cluster health reasons)
}

type trackedProblem struct {
	healthProblem
	since    time.Time
	notified bool
}

// healthMail is an email the health check decided to send.
type healthMail struct {
	Subject string
	Body    string
	// Recovery is true when the mail only reports recovered items.
	Recovery bool
}

// healthTracker remembers failing items between health check runs so that
// each item alerts once when it appears, ongoing items are reminded at most
// once per cooldown, and recovered items are reported.
type healthTracker struct {
	mu        sync.Mutex
	active    map[string]*trackedProblem
	recovered map[string]time.Time
	lastMail  time.Time
}

// observe records the problems of one run and returns the email to send
// (nil for none). An item that comes back within cooldown of its recovery
// does not alert again on its own; it shows up in the next reminder.
func (t *healthTracker) observe(now time.Time, current []healthProblem, cooldown time.Duration, loc *time.Location) *healthMail {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.active == nil {
		t.active = map[string]*trackedProblem{}
		t.recovered = map[string]time.Time{}
	}
	for k, at := range t.recovered {
		if now.Sub(at) >= cooldown {
			delete(t.recovered, k)
		}
	}
	seen := map[string]bool{}
	var fresh []*trackedProblem
	for _, p := range current {
		seen[p.Key] = true
		if tp, ok := t.active[p.Key]; ok {
			tp.healthProblem = p
			continue
		}
		tp := &trackedProblem{healthProblem: p, since: now}
		t.active[p.Key] = tp
		if at, ok := t.recovered[p.Key]; ok && now.Sub(at) < cooldown {
			continue // flapping: wait for the reminder
		}
		fresh = append(fresh, tp)
	}
	var back []*trackedProblem
	for k, tp := range t.active {
		if seen[k] {
			continue
		}
		delete(t.active, k)
		t.recovered[k] = now
		if tp.notified {
			back = append(back, tp)
		}
	}
	freshSet := map[string]bool{}
	for _, tp := range fresh {
		freshSet[tp.Key] = true
	}
	var ongoing []*trackedProblem
	for _, tp := range t.active {
		if !freshSet[tp.Key] {
			ongoing = append(ongoing, tp)
		}
	}
	sortTracked(fresh)
	sortTracked(back)
	sortTracked(ongoing)

	remind := len(fresh) == 0 && len(back) == 0 && len(t.active) > 0 && now.Sub(t.lastMail) >= cooldown
	if len(fresh) == 0 && len(back) == 0 && !remind {
		return nil
	}
	m := &healthMail{}
	switch {
	case len(fresh) > 0:
		m.Subject = fmt.Sprintf("集群健康巡检异常：新增 %d 项（当前共 %d 项异常）", len(fresh), len(t.active))
	case remind:
		m.Subject = fmt.Sprintf("集群健康巡检提醒：仍有 %d 项异常", len(t.active))
	case len(t.active) > 0:
		m.Subject = fmt.Sprintf("集群健康巡检：%d 项已恢复，仍有 %d 项异常", len(back), len(t.active))
	default:
		m.Subject = fmt.Sprintf("集群健康巡检已恢复：%d 项恢复正常", len(back))
		m.Recovery = true
	}
	var b strings.Builder
	section := func(title string, items []*trackedProblem, withSince bool) {
		if len(items) == 0 {
			return
		}
		fmt.Fprintf(&b, "%s（%d）\n", title, len(items))
		for _, tp := range items {
			fmt.Fprintf(&b, "- %s", tp.Title)
			if withSince {
				fmt.Fprintf(&b, "（%s 起，已持续%s）", tp.since.In(loc).Format("01-02 15:04"), spaced(humanDuration(now.Sub(tp.since))))
			}
			b.WriteString("\n")
			for _, l := range tp.Lines {
				fmt.Fprintf(&b, "    · %s\n", l)
			}
		}
		b.WriteString("\n")
	}
	section("新增异常", fresh, false)
	section("持续异常", ongoing, true)
	if len(back) > 0 {
		fmt.Fprintf(&b, "已恢复（%d）\n", len(back))
		for _, tp := range back {
			fmt.Fprintf(&b, "- %s（异常持续%s）\n", tp.Title, spaced(humanDuration(now.Sub(tp.since))))
		}
		b.WriteString("\n")
	}
	if len(t.active) == 0 {
		b.WriteString("当前所有主机与集群均正常。\n\n")
	}
	fmt.Fprintf(&b, "巡检时间：%s\n", now.In(loc).Format("2006-01-02 15:04:05 MST"))
	fmt.Fprintf(&b, "同一项异常持续期间最多每%s提醒一次，恢复时另行通知。\n", spaced(humanDuration(cooldown)))
	m.Body = b.String()
	t.lastMail = now
	for _, tp := range t.active {
		tp.notified = true
	}
	return m
}

func sortTracked(xs []*trackedProblem) {
	sort.Slice(xs, func(i, j int) bool { return xs[i].Title < xs[j].Title })
}

// spaced puts a space before a duration that starts with a digit, so it
// reads naturally after Chinese text ("已持续 25 分钟" / "已持续不到 1 分钟").
func spaced(d string) string {
	if d != "" && d[0] >= '0' && d[0] <= '9' {
		return " " + d
	}
	return d
}

func humanDuration(d time.Duration) string {
	if d < time.Minute {
		return "不到 1 分钟"
	}
	m := int(d.Round(time.Minute) / time.Minute)
	if m < 60 {
		return fmt.Sprintf("%d 分钟", m)
	}
	if m%60 == 0 {
		return fmt.Sprintf("%d 小时", m/60)
	}
	return fmt.Sprintf("%d 小时 %d 分钟", m/60, m%60)
}

func productName(clusterType string) string {
	switch clusterType {
	case "nomad":
		return "Nomad"
	case "vault":
		return "Vault"
	case "consul":
		return "Consul"
	}
	return clusterType
}
