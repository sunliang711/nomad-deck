package auth

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/db"
)

const (
	// MinSessionTTLMinutes is the minimum allowed absolute session lifetime (1 hour).
	MinSessionTTLMinutes = 60
	// MaxSessionTTLMinutes is the maximum allowed absolute session lifetime (400 days, aligned with browser cookie limits).
	MaxSessionTTLMinutes = 400 * 24 * 60
	// MinSessionIdleMinutes is the minimum allowed idle timeout (5 minutes).
	MinSessionIdleMinutes = 5
)

var sessionDurationRE = regexp.MustCompile(`^([1-9][0-9]*)([mhd])$`)

// ParseSessionDuration parses a positive integer followed by m, h, or d into a
// normalized string and time.Duration (capped strictly below int64 overflow).
func ParseSessionDuration(raw string) (string, time.Duration, error) {
	s := strings.TrimSpace(raw)
	m := sessionDurationRE.FindStringSubmatch(s)
	if m == nil {
		return "", 0, fmt.Errorf("需为正整数加单位（m、h 或 d），例如 30d、24h、90m")
	}
	n, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || n <= 0 {
		return "", 0, fmt.Errorf("时长数值超出范围")
	}
	unit := m[2]
	var mult int64
	switch unit {
	case "m":
		mult = 1
	case "h":
		mult = 60
	case "d":
		mult = 24 * 60
	}
	if n > MaxSessionTTLMinutes/mult {
		return "", 0, fmt.Errorf("时长不能超过 400 天（9600 小时）")
	}
	minutes := n * mult
	return s, time.Duration(minutes) * time.Minute, nil
}

// SessionDurationSetting reads a duration setting string or falls back to def.
func SessionDurationSetting(ctx context.Context, q db.Querier, key, def string) time.Duration {
	var raw string
	if err := db.GetSettingJSON(ctx, q, key, &raw); err == nil {
		if _, d, perr := ParseSessionDuration(raw); perr == nil && d > 0 {
			return d
		}
	}
	_, d, err := ParseSessionDuration(def)
	if err != nil {
		panic("invalid default session duration: " + def)
	}
	return d
}
