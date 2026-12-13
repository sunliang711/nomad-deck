package firewall

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"nomad-deck/internal/db"
)

const secondsPerDay = 86400

// ParseTimeOfDay parses "HH:MM" into minutes since 00:00 and canonical "HH:MM".
// When allow24 is true, "24:00" is accepted and returns 1440.
func ParseTimeOfDay(raw string, allow24 bool) (int, string, error) {
	s := strings.TrimSpace(raw)
	hhStr, mmStr, ok := strings.Cut(s, ":")
	if !ok || len(hhStr) == 0 || len(mmStr) != 2 {
		return 0, "", badRequest("时间格式无效：%q（应为 HH:MM）", raw)
	}
	hh, err := strconv.Atoi(hhStr)
	if err != nil {
		return 0, "", badRequest("时间格式无效：%q（小时必须为数字）", raw)
	}
	mm, err := strconv.Atoi(mmStr)
	if err != nil {
		return 0, "", badRequest("时间格式无效：%q（分钟必须为数字）", raw)
	}
	if hh == 24 && mm == 0 {
		if !allow24 {
			return 0, "", badRequest("开始时间不能为 24:00")
		}
		return 1440, "24:00", nil
	}
	if hh < 0 || hh > 23 || mm < 0 || mm > 59 {
		return 0, "", badRequest("时间超出范围：%q（有效范围 00:00～%s）", raw, ternaryStr(allow24, "24:00", "23:59"))
	}
	return hh*60 + mm, fmt.Sprintf("%02d:%02d", hh, mm), nil
}

func ternaryStr(cond bool, a, b string) string {
	if cond {
		return a
	}
	return b
}

// ResolveScheduleLocation loads timezone (defaulting to UTC when empty) and validates it.
func ResolveScheduleLocation(tz string) (*time.Location, string, error) {
	name := strings.TrimSpace(tz)
	if name == "" {
		return time.UTC, "UTC", nil
	}
	if strings.EqualFold(name, "local") {
		return nil, "", badRequest("防火墙时区不能使用 Local，请填写标准 IANA 时区（如 Asia/Shanghai 或 UTC）")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, "", badRequest("无效的时区名称：%q", tz)
	}
	return loc, name, nil
}

// ValidateAndNormalizeSlots validates and sorts daily 24h slots on one chain, rejecting overlaps.
func ValidateAndNormalizeSlots(in []TimeSlot, chainLabel string) ([]TimeSlot, error) {
	if len(in) == 0 {
		return nil, nil
	}
	if len(in) > MaxSlotsPerChain {
		return nil, badRequest("%s 链最多允许配置 %d 个时间段", chainLabel, MaxSlotsPerChain)
	}

	type piece struct {
		start int
		end   int
		slot  TimeSlot
	}
	var pieces []piece
	seenIDs := make(map[string]bool, len(in))
	out := make([]TimeSlot, 0, len(in))

	for i, raw := range in {
		id := strings.TrimSpace(raw.ID)
		if id == "" || seenIDs[id] {
			id = db.NewID()
		}
		seenIDs[id] = true

		sMin, sCanon, err := ParseTimeOfDay(raw.Start, false)
		if err != nil {
			return nil, badRequest("%s 链第 %d 个时间段开始时间无效：%s", chainLabel, i+1, err.Error())
		}
		eMin, eCanon, err := ParseTimeOfDay(raw.End, true)
		if err != nil {
			return nil, badRequest("%s 链第 %d 个时间段结束时间无效：%s", chainLabel, i+1, err.Error())
		}
		if sMin == eMin {
			return nil, badRequest("%s 链第 %d 个时间段（%s-%s）开始与结束时间不能相同", chainLabel, i+1, sCanon, eCanon)
		}
		if sMin > eMin && eMin == 0 {
			return nil, badRequest("%s 链第 %d 个时间段（%s-00:00）请改为 %s-24:00", chainLabel, i+1, sCanon, sCanon)
		}

		label := strings.TrimSpace(raw.Label)
		if r := []rune(label); len(r) > MaxSlotLabelRunes {
			label = string(r[:MaxSlotLabelRunes])
		}
		ns := TimeSlot{ID: id, Start: sCanon, End: eCanon, Label: label}
		out = append(out, ns)

		for _, iv := range splitDailySlot(sMin, eMin) {
			pieces = append(pieces, piece{start: iv[0], end: iv[1], slot: ns})
		}
	}

	sort.Slice(pieces, func(i, j int) bool {
		if pieces[i].start != pieces[j].start {
			return pieces[i].start < pieces[j].start
		}
		return pieces[i].end < pieces[j].end
	})
	for i := 1; i < len(pieces); i++ {
		prev, cur := pieces[i-1], pieces[i]
		if cur.start < prev.end {
			return nil, badRequest("%s 链时间段存在重叠：%s-%s 与 %s-%s",
				chainLabel, prev.slot.Start, prev.slot.End, cur.slot.Start, cur.slot.End)
		}
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Start != out[j].Start {
			return out[i].Start < out[j].Start
		}
		return out[i].End < out[j].End
	})
	return out, nil
}

// SlotToUTCWindows converts one daily TimeSlot in loc at reference instant now into
// inclusive UTC second-of-day windows [StartSec, EndSec] within [0, 86399].
func SlotToUTCWindows(slot TimeSlot, loc *time.Location, now time.Time) ([]UTCTimeWindow, error) {
	if loc == nil {
		loc = time.UTC
	}
	sMin, _, err := ParseTimeOfDay(slot.Start, false)
	if err != nil {
		return nil, err
	}
	eMin, _, err := ParseTimeOfDay(slot.End, true)
	if err != nil {
		return nil, err
	}
	spanMin := eMin - sMin
	if spanMin < 0 {
		spanMin += 1440
	}
	if spanMin == 0 || spanMin == 1440 {
		return []UTCTimeWindow{makeUTCWindow(0, secondsPerDay-1)}, nil
	}

	_, offsetSec := now.In(loc).Zone()
	utcStart := modDay(sMin*60 - offsetSec)
	utcEnd := modDay(eMin*60 - 1 - offsetSec)
	if utcStart <= utcEnd {
		return []UTCTimeWindow{makeUTCWindow(utcStart, utcEnd)}, nil
	}
	return []UTCTimeWindow{
		makeUTCWindow(utcStart, secondsPerDay-1),
		makeUTCWindow(0, utcEnd),
	}, nil
}

func modDay(sec int) int {
	r := sec % secondsPerDay
	if r < 0 {
		r += secondsPerDay
	}
	return r
}

func makeUTCWindow(startSec, endSec int) UTCTimeWindow {
	return UTCTimeWindow{
		StartSec: startSec,
		EndSec:   endSec,
		StartStr: formatSecOfDay(startSec),
		EndStr:   formatSecOfDay(endSec),
	}
}

// splitDailySlot splits a daily slot [sMin, eMin) in minutes into non-wrapping
// intervals; a slot past midnight (sMin > eMin) yields two intervals.
func splitDailySlot(sMin, eMin int) [][2]int {
	if sMin < eMin {
		return [][2]int{{sMin, eMin}}
	}
	return [][2]int{{sMin, 1440}, {0, eMin}}
}

func formatSecOfDay(sec int) string {
	h := sec / 3600
	m := (sec % 3600) / 60
	s := sec % 60
	return fmt.Sprintf("%02d:%02d:%02d", h, m, s)
}

func formatMinOfDay(min int) string {
	if min == 1440 {
		return "24:00"
	}
	return fmt.Sprintf("%02d:%02d", min/60, min%60)
}

type coveredInterval struct {
	start int
	end   int
	slot  *TimeSlot
}

// EvalChainScheduleAt computes the active slot (or default-block gap) at instant now in loc.
func EvalChainScheduleAt(slots []TimeSlot, loc *time.Location, now time.Time) *ChainScheduleState {
	if len(slots) == 0 {
		return &ChainScheduleState{HasSlots: false}
	}
	if loc == nil {
		loc = time.UTC
	}
	localNow := now.In(loc)
	nowMin := localNow.Hour()*60 + localNow.Minute()

	var covered []coveredInterval
	for i := range slots {
		sMin, err1 := parseMinMust(slots[i].Start, false)
		eMin, err2 := parseMinMust(slots[i].End, true)
		if err1 != nil || err2 != nil {
			continue
		}
		for _, iv := range splitDailySlot(sMin, eMin) {
			covered = append(covered, coveredInterval{start: iv[0], end: iv[1], slot: &slots[i]})
		}
	}
	sort.Slice(covered, func(i, j int) bool { return covered[i].start < covered[j].start })

	var active *TimeSlot
	for _, iv := range covered {
		if nowMin >= iv.start && nowMin < iv.end {
			active = iv.slot
			break
		}
	}

	// Build boundary minutes across the full 24h circle to find next transition.
	boundaries := make([]int, 0, len(covered)*2)
	seenB := map[int]bool{}
	for _, iv := range covered {
		if !seenB[iv.start] {
			seenB[iv.start] = true
			boundaries = append(boundaries, iv.start)
		}
		bEnd := iv.end % 1440
		if !seenB[bEnd] {
			seenB[bEnd] = true
			boundaries = append(boundaries, bEnd)
		}
	}
	sort.Ints(boundaries)
	nextSwitch := ""
	for _, b := range boundaries {
		if b > nowMin && boundaryChangesState(covered, nowMin, b) {
			nextSwitch = formatMinOfDay(b)
			break
		}
	}
	if nextSwitch == "" {
		for _, b := range boundaries {
			if boundaryChangesState(covered, nowMin, b) {
				nextSwitch = "次日 " + formatMinOfDay(b)
				break
			}
		}
	}

	st := &ChainScheduleState{
		HasSlots:     true,
		DefaultBlock: active == nil,
		NextSwitchAt: nextSwitch,
	}
	if active != nil {
		st.ActiveSlotID = active.ID
		if active.Label != "" {
			st.ActiveLabel = fmt.Sprintf("%s (%s-%s)", active.Label, active.Start, active.End)
		} else {
			st.ActiveLabel = fmt.Sprintf("%s-%s", active.Start, active.End)
		}
	}
	return st
}

func boundaryChangesState(covered []coveredInterval, nowMin, candidateMin int) bool {
	slotAt := func(m int) string {
		for _, iv := range covered {
			if m >= iv.start && m < iv.end {
				return iv.slot.ID
			}
		}
		return ""
	}
	return slotAt(nowMin) != slotAt(candidateMin)
}

func parseMinMust(raw string, allow24 bool) (int, error) {
	m, _, err := ParseTimeOfDay(raw, allow24)
	return m, err
}

// TimezoneObservesDST reports whether loc uses different UTC offsets within the
// calendar year of now (daylight saving time).
func TimezoneObservesDST(loc *time.Location, now time.Time) bool {
	if loc == nil {
		return false
	}
	year := now.In(loc).Year()
	_, jan := time.Date(year, time.January, 1, 12, 0, 0, 0, loc).Zone()
	_, jul := time.Date(year, time.July, 1, 12, 0, 0, 0, loc).Zone()
	return jan != jul
}

// ScheduleWarnings returns all non-blocking schedule warnings for plan: control-plane
// access permitted only in some slots, and a schedule timezone that observes DST.
func ScheduleWarnings(plan *ResolvedPlan, sshClientIP string, sshPort int, isCP bool, webClientIP string, cpPort int, now time.Time) []string {
	if plan == nil || !plan.Config.HasTimeSlots() {
		return nil
	}
	out := ScheduleLockoutWarnings(plan, sshClientIP, sshPort, isCP, webClientIP, cpPort)
	if loc, name, err := ResolveScheduleLocation(plan.EffectiveTimezone); err == nil && TimezoneObservesDST(loc, now) {
		out = append(out, fmt.Sprintf("时区 %s 实行夏令时：时间段按当前 UTC 偏移编译进内核，夏令时切换后由定时同步重新下发校正；若切换时控制面 SSH 不可达，校正会顺延到恢复连通之后。如需精确对齐，请改用无夏令时的时区", name))
	}
	return out
}
