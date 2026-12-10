package cronjobs

import (
	"encoding/json"
	"fmt"
	"nomad-deck/internal/db"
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

// healthMailCopy customizes the subject prefix and all-clear copy of a
// healthTracker so cluster health and job health checks share the same
// alert/reminder/recovery state machine.
type healthMailCopy struct {
	Prefix   string // e.g. "集群健康巡检"
	AllClear string // e.g. "当前所有主机与集群均正常。"
}

var (
	clusterHealthMailCopy = healthMailCopy{
		Prefix:   "集群健康巡检",
		AllClear: "当前所有主机与集群均正常。",
	}
	jobHealthMailCopy = healthMailCopy{
		Prefix:   "Job 中心健康巡检",
		AllClear: "当前巡检范围内所有 Job 均正常。",
	}
)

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
// (nil for none), using cooldown for both ongoing reminders and anti-flapping.
func (t *healthTracker) observe(now time.Time, current []healthProblem, cooldown time.Duration, loc *time.Location) *healthMail {
	return t.observeWithReminder(now, current, cooldown, cooldown, loc, clusterHealthMailCopy, nil)
}

// observeWithOptions records the problems of one run using custom mail copy
// and cooldown for both ongoing reminders and anti-flapping.
func (t *healthTracker) observeWithOptions(now time.Time, current []healthProblem, cooldown time.Duration, loc *time.Location, copyCfg healthMailCopy, skipKey func(string) bool) *healthMail {
	return t.observeWithReminder(now, current, cooldown, cooldown, loc, copyCfg, skipKey)
}

// observeWithReminder records the problems of one run using custom mail copy.
// reminderInterval <= 0 disables periodic ongoing reminders (alert once on
// failure, notify again on recovery). flapCooldown suppresses immediate
// re-alerts when an item relapses shortly after recovering; if it stays
// failing past flapCooldown without having been notified, it is promoted and
// alerted once. When skipKey returns true for an already-active key (for
// example a job belonging to a currently unreachable cluster), that key is
// kept in active state without emitting a false recovery or redundant reminder.
func (t *healthTracker) observeWithReminder(now time.Time, current []healthProblem, reminderInterval, flapCooldown time.Duration, loc *time.Location, copyCfg healthMailCopy, skipKey func(string) bool) *healthMail {
	if copyCfg.Prefix == "" {
		copyCfg = clusterHealthMailCopy
	}
	if flapCooldown <= 0 {
		flapCooldown = time.Hour
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.active == nil {
		t.active = map[string]*trackedProblem{}
		t.recovered = map[string]time.Time{}
	}
	for k, at := range t.recovered {
		if now.Sub(at) >= flapCooldown {
			delete(t.recovered, k)
		}
	}
	seen := map[string]bool{}
	var fresh []*trackedProblem
	for _, p := range current {
		seen[p.Key] = true
		if tp, ok := t.active[p.Key]; ok {
			tp.healthProblem = p
			// A flapping item suppressed during flapCooldown that is still
			// failing after flapCooldown expires must still alert once.
			if !tp.notified {
				if _, cooling := t.recovered[p.Key]; !cooling {
					fresh = append(fresh, tp)
				}
			}
			continue
		}
		tp := &trackedProblem{healthProblem: p, since: now}
		t.active[p.Key] = tp
		if at, ok := t.recovered[p.Key]; ok && now.Sub(at) < flapCooldown {
			continue // flapping: suppress until it persists past flapCooldown
		}
		fresh = append(fresh, tp)
	}
	var back []*trackedProblem
	for k, tp := range t.active {
		if seen[k] {
			continue
		}
		if skipKey != nil && skipKey(k) {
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
	visibleActive := 0
	for k, tp := range t.active {
		if skipKey != nil && skipKey(k) {
			continue
		}
		visibleActive++
		if !freshSet[tp.Key] {
			ongoing = append(ongoing, tp)
		}
	}
	sortTracked(fresh)
	sortTracked(back)
	sortTracked(ongoing)

	remind := reminderInterval > 0 && len(fresh) == 0 && len(back) == 0 && visibleActive > 0 && now.Sub(t.lastMail) >= reminderInterval
	if len(fresh) == 0 && len(back) == 0 && !remind {
		return nil
	}
	m := &healthMail{}
	switch {
	case len(fresh) > 0:
		m.Subject = fmt.Sprintf("%s异常：新增 %d 项（当前共 %d 项异常）", copyCfg.Prefix, len(fresh), visibleActive)
	case remind:
		m.Subject = fmt.Sprintf("%s提醒：仍有 %d 项异常", copyCfg.Prefix, visibleActive)
	case visibleActive > 0:
		m.Subject = fmt.Sprintf("%s：%d 项已恢复，仍有 %d 项异常", copyCfg.Prefix, len(back), visibleActive)
	default:
		m.Subject = fmt.Sprintf("%s已恢复：%d 项恢复正常", copyCfg.Prefix, len(back))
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
	if visibleActive == 0 {
		b.WriteString(copyCfg.AllClear + "\n\n")
	}
	fmt.Fprintf(&b, "巡检时间：%s\n", now.In(loc).Format("2006-01-02 15:04:05 MST"))
	if reminderInterval <= 0 {
		b.WriteString("同一项异常持续期间不再重复提醒，恢复时另行通知。\n")
	} else {
		fmt.Fprintf(&b, "同一项异常持续期间最多每%s提醒一次，恢复时另行通知。\n", spaced(humanDuration(reminderInterval)))
	}
	m.Body = b.String()
	t.lastMail = now
	for k, tp := range t.active {
		if skipKey != nil && skipKey(k) {
			continue
		}
		tp.notified = true
	}
	return m
}

// sinceOf returns when key was first observed failing (zero if not active).
func (t *healthTracker) sinceOf(key string) time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	if tp, ok := t.active[key]; ok {
		return tp.since
	}
	return time.Time{}
}

// activeCount reports how many unresolved problems are currently tracked.
func (t *healthTracker) activeCount() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.active)
}

// forgetMatching silently removes tracked keys for which drop(key) is true
// without emitting a recovery email (used when a cluster enters maintenance
// mode or is removed).
func (t *healthTracker) forgetMatching(drop func(string) bool) {
	if drop == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for k := range t.active {
		if drop(k) {
			delete(t.active, k)
		}
	}
	for k := range t.recovered {
		if drop(k) {
			delete(t.recovered, k)
		}
	}
}

// reset clears all tracked state (used when the scheduled check is disabled).
func (t *healthTracker) reset() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.active = nil
	t.recovered = nil
	t.lastMail = time.Time{}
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
	if m%(24*60) == 0 {
		return fmt.Sprintf("%d 天", m/(24*60))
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

// parseReminderInterval reads config.reminder_interval from a health check
// cron job. Defaults to 0 (no repeated reminders; alert once and on recovery).
func parseReminderInterval(j *db.CronJob) time.Duration {
	if j == nil || strings.TrimSpace(j.ConfigJSON) == "" || j.ConfigJSON == "{}" {
		return 0
	}
	var cfg struct {
		ReminderInterval string `json:"reminder_interval"`
	}
	if json.Unmarshal([]byte(j.ConfigJSON), &cfg) != nil {
		return 0
	}
	switch strings.ToLower(strings.TrimSpace(cfg.ReminderInterval)) {
	case "hourly":
		return time.Hour
	case "daily":
		return 24 * time.Hour
	default:
		return 0
	}
}
