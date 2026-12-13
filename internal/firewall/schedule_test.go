package firewall

import (
	"context"
	"errors"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

func TestScheduleValidationAndTimezoneConversion(t *testing.T) {
	cfg := Config{
		InputEnabled: true,
		Backend:      BackendAuto,
		IPv6Mode:     IPv6ModeOn,
		Timezone:     "Asia/Shanghai",
		InputSlots: []TimeSlot{
			{ID: "s2", Start: "21:00", End: "23:00", Label: "Night"},
			{ID: "s1", Start: "08:00", End: "21:00", Label: "Day"},
		},
		Rules: []Rule{
			{ID: "r-perm", Chain: ChainInput, Src: "", Proto: "tcp", Dport: "22", Enabled: true},
			{ID: "r-s1", Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "443", Enabled: true},
			{ID: "r-s2", Chain: ChainInput, SlotID: "s2", Src: "", Proto: "tcp", Dport: "8443", Enabled: true},
		},
	}
	norm, err := ValidateAndNormalizeConfig(cfg)
	if err != nil {
		t.Fatalf("expected valid schedule config, got: %v", err)
	}
	if len(norm.InputSlots) != 2 || norm.InputSlots[0].ID != "s1" || norm.InputSlots[1].ID != "s2" {
		t.Fatalf("expected sorted slots [s1, s2], got: %+v", norm.InputSlots)
	}

	// Overlapping slots rejected.
	overlap := cfg
	overlap.InputSlots = []TimeSlot{
		{ID: "s1", Start: "08:00", End: "21:00"},
		{ID: "s2", Start: "20:30", End: "23:00"},
	}
	if _, err := ValidateAndNormalizeConfig(overlap); err == nil {
		t.Fatalf("expected overlapping slots to fail validation")
	}

	// Overnight wrap-around valid, overlapping wrap-around rejected.
	overnight := Config{
		InputEnabled: true,
		InputSlots: []TimeSlot{
			{ID: "night", Start: "22:00", End: "06:00"},
			{ID: "day", Start: "08:00", End: "21:00"},
		},
	}
	if _, err := ValidateAndNormalizeConfig(overnight); err != nil {
		t.Fatalf("expected non-overlapping overnight + day to pass, got: %v", err)
	}
	overnightBad := Config{
		InputEnabled: true,
		InputSlots: []TimeSlot{
			{ID: "night", Start: "22:00", End: "06:00"},
			{ID: "early", Start: "05:30", End: "09:00"},
		},
	}
	if _, err := ValidateAndNormalizeConfig(overnightBad); err == nil {
		t.Fatalf("expected overnight overlap at 05:30-06:00 to fail")
	}

	// Rule referencing nonexistent or wrong-chain slot rejected.
	badSlotRef := cfg
	badSlotRef.Rules = append(append([]Rule{}, cfg.Rules...), Rule{
		Chain: ChainForward, SlotID: "s1", Src: "", Proto: "tcp", Dport: "80", Enabled: true,
	})
	if _, err := ValidateAndNormalizeConfig(badSlotRef); err == nil {
		t.Fatalf("expected cross-chain slot reference to fail")
	}

	// UTC conversion in Asia/Shanghai (+08:00).
	loc, _, err := ResolveScheduleLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load Asia/Shanghai: %v", err)
	}
	ref := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)

	w1, err := SlotToUTCWindows(TimeSlot{ID: "s1", Start: "08:00", End: "21:00"}, loc, ref)
	if err != nil || len(w1) != 1 || w1[0].StartStr != "00:00:00" || w1[0].EndStr != "12:59:59" {
		t.Fatalf("unexpected UTC windows for 08:00-21:00 CST: %+v err=%v", w1, err)
	}
	wSplit, err := SlotToUTCWindows(TimeSlot{ID: "s3", Start: "00:00", End: "12:00"}, loc, ref)
	if err != nil || len(wSplit) != 2 ||
		wSplit[0].StartStr != "16:00:00" || wSplit[0].EndStr != "23:59:59" ||
		wSplit[1].StartStr != "00:00:00" || wSplit[1].EndStr != "03:59:59" {
		t.Fatalf("unexpected split UTC windows for 00:00-12:00 CST: %+v err=%v", wSplit, err)
	}

	// Live schedule evaluation at 10:00 CST, 22:00 CST, and 02:00 CST (gap).
	tDay := time.Date(2026, 12, 13, 10, 0, 0, 0, loc)
	stDay := EvalChainScheduleAt(norm.InputSlots, loc, tDay)
	if !stDay.HasSlots || stDay.DefaultBlock || stDay.ActiveSlotID != "s1" || stDay.NextSwitchAt != "21:00" {
		t.Fatalf("unexpected day schedule state: %+v", stDay)
	}
	tGap := time.Date(2026, 12, 13, 2, 0, 0, 0, loc)
	stGap := EvalChainScheduleAt(norm.InputSlots, loc, tGap)
	if !stGap.HasSlots || !stGap.DefaultBlock || stGap.ActiveSlotID != "" || stGap.NextSwitchAt != "08:00" {
		t.Fatalf("unexpected gap schedule state: %+v", stGap)
	}
}

func TestScheduleShadowWarnings(t *testing.T) {
	rules := []Rule{
		// Slot s1 full-port does NOT shadow slot s2 port-scoped.
		{Chain: ChainInput, SlotID: "s1", Src: "203.0.113.10", Enabled: true},
		{Chain: ChainInput, SlotID: "s2", Src: "203.0.113.10", Proto: "tcp", Dport: "22", Enabled: true},
		// Permanent full-port DOES shadow slot s1 port-scoped.
		{Chain: ChainInput, SlotID: "", Src: "198.51.100.5", Enabled: true},
		{Chain: ChainInput, SlotID: "s1", Src: "198.51.100.5", Proto: "tcp", Dport: "443", Enabled: true},
	}
	warns := DetectShadowWarnings(rules)
	if len(warns) != 1 || warns[0].Src != "198.51.100.5" {
		t.Fatalf("expected only permanent rule shadow warning, got: %+v", warns)
	}
}

func TestScheduleRenderNFTAndIPTablesAndDetect(t *testing.T) {
	now := time.Date(2026, 12, 13, 2, 0, 0, 0, time.UTC)
	cfg := Config{
		InputEnabled:                  true,
		ForwardEnabled:                true,
		ForwardAllowContainerOutbound: BoolPtr(true),
		ForwardAllowSameBridge:        BoolPtr(true),
		Backend:                       BackendNFT,
		IPv6Mode:                      IPv6ModeOn,
		ICMPv6AcceptRA:                true,
		ICMPv6AcceptMLD:               true,
		Timezone:                      "Asia/Shanghai",
		InputSlots: []TimeSlot{
			{ID: "s1", Start: "08:00", End: "21:00", Label: "Day"},
			{ID: "s2", Start: "21:00", End: "23:00", Label: "Evening"},
		},
		ForwardSlots: []TimeSlot{
			{ID: "f1", Start: "09:00", End: "18:00", Label: "Work"},
		},
		Rules: []Rule{
			{Chain: ChainInput, SlotID: "", Src: "", Proto: "tcp", Dport: "22", Enabled: true},
			{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "443", Enabled: true},
			{Chain: ChainInput, SlotID: "s2", Src: "203.0.113.5", Proto: "tcp", Dport: "8443", Enabled: true},
			{Chain: ChainForward, SlotID: "f1", Src: "", Proto: "tcp", Dport: "80", Enabled: true},
		},
	}
	plan, _, err := ResolveConfig(context.Background(), cfg, nil, &stubResolver{}, now)
	if err != nil {
		t.Fatalf("ResolveConfig: %v", err)
	}
	BindContainerOutbound(plan, []ContainerBridge{{Interface: "docker0", SubnetsV4: []string{"172.17.0.0/16"}}}, []string{"eth0"})

	nftScript := RenderNFTApplyScript(plan)
	for _, want := range []string{
		"TZ=UTC nft -f -",
		"chain input_slot_0",
		"chain input_slot_1",
		"chain fwd_slot_0",
		`meta hour "00:00:00"-"12:59:59" goto input_slot_0`,
		`meta hour "13:00:00"-"14:59:59" goto input_slot_1`,
		`meta hour "01:00:00"-"09:59:59" goto fwd_slot_0`,
	} {
		if !strings.Contains(nftScript, want) {
			t.Fatalf("missing %q in nft script:\n%s", want, nftScript)
		}
	}
	// Verify FORWARD container rules stay BEFORE slot dispatch (active 24/7 even in gap).
	fwdBody := nftScript[strings.Index(nftScript, "chain forward_gate"):]
	ctrIdx := strings.Index(fwdBody, `ip daddr != @fwd_priv_v4 return`)
	sameBrIdx := strings.Index(fwdBody, `iifname "docker0" oifname "docker0"`)
	slotDispatchIdx := strings.Index(fwdBody, `goto fwd_slot_0`)
	if ctrIdx < 0 || sameBrIdx < 0 || slotDispatchIdx < 0 || ctrIdx > slotDispatchIdx || sameBrIdx > slotDispatchIdx {
		t.Fatalf("expected container outbound & same-bridge rules before slot dispatch:\n%s", fwdBody)
	}

	// iptables apply script & preview
	iptScript, err := RenderIPTablesApplyScript(plan, true)
	if err != nil {
		t.Fatalf("RenderIPTablesApplyScript: %v", err)
	}
	for _, want := range []string{
		"swap_ipset ndfw_in_s0_v4",
		"swap_ipset ndfw_fwd_s0_v4",
		":NDFW_IN_S0 - [0:0]",
		":NDFW_FWD_S0 - [0:0]",
		"-m time --timestart 00:00:00 --timestop 12:59:59 --utc -g NDFW_IN_S0",
		"-m time --timestart 13:00:00 --timestop 14:59:59 --utc -g NDFW_IN_S1",
		"-m time --timestart 01:00:00 --timestop 09:59:59 --utc -g NDFW_FWD_S0",
		"cleanup_slot_chains iptables NDFW_IN_S 2",
		"cleanup_slot_ipsets ndfw_in_s 2",
	} {
		if !strings.Contains(iptScript, want) {
			t.Fatalf("missing %q in iptables script:\n%s", want, iptScript)
		}
	}

	// Custom firewall detection must treat NDFW_IN_S* / NDFW_FWD_S* as NomadDeck-managed.
	inspectRaw := `===ND_FW_META===
has_nft=0
has_iptables=1
has_iptables-restore=1
has_ip6tables=1
has_ip6tables-restore=1
has_ipset=1
has_nft_time=0
has_iptables_time=1
===ND_FW_SSH===
ssh_connection=10.1.1.5 50000 10.1.1.29 22
===ND_FW_NFT_JSON===
===ND_FW_IPT4===
*filter
:INPUT ACCEPT [0:0]
:FORWARD ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
:NOMAD_DECK_FW - [0:0]
:NDFW_IN_S0 - [0:0]
:NOMAD_DECK_FW_FWD - [0:0]
:NDFW_FWD_S0 - [0:0]
-A INPUT -j NOMAD_DECK_FW
-A FORWARD -j NOMAD_DECK_FW_FWD
-A NDFW_IN_S0 -p tcp -m multiport --dports 443 -j RETURN
-A NDFW_IN_S0 -j DROP
-A NOMAD_DECK_FW -i lo -j RETURN
-A NOMAD_DECK_FW -m time --timestart 00:00:00 --timestop 12:59:59 --utc -g NDFW_IN_S0
-A NOMAD_DECK_FW -m comment --comment "ndfw:` + plan.Fingerprint + `" -j DROP
-A NDFW_FWD_S0 -p tcp -m multiport --dports 80 -j RETURN
-A NDFW_FWD_S0 -j DROP
-A NOMAD_DECK_FW_FWD -i lo -j RETURN
-A NOMAD_DECK_FW_FWD -m time --timestart 01:00:00 --timestop 09:59:59 --utc -g NDFW_FWD_S0
-A NOMAD_DECK_FW_FWD -m comment --comment "ndfw:` + plan.Fingerprint + `" -j DROP
COMMIT
===ND_FW_IPT6===
===ND_FW_END===
`
	parsed := ParseInspectOutput(inspectRaw, now)
	if parsed.CustomDetected {
		t.Fatalf("expected no custom firewall conflicts for NDFW slot chains, got: %+v", parsed.Conflicts)
	}
	if !parsed.RuntimeInput || !parsed.RuntimeForward || parsed.RuntimeFingerprint != plan.Fingerprint {
		t.Fatalf("unexpected runtime parsed state: %+v", parsed)
	}
}

func TestScheduleLockoutGuardGlobalTZAndCronGapSkip(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer d.Close()

	// Set global cron.timezone to Asia/Shanghai; test at 02:00 CST (18:00 UTC prev day) = gap hour.
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 12, 13, 2, 0, 0, 0, loc)
	d.Now = func() time.Time { return now }
	if err := db.PutSettingJSON(ctx, d.Writer, "cron.timezone", "Asia/Shanghai", db.FormatTime(now)); err != nil {
		t.Fatalf("set cron.timezone: %v", err)
	}

	key := &db.SSHKey{
		ID: db.NewID(), Name: "k1", Algorithm: "ed25519",
		PublicKey: "ssh-ed25519 AAAA", PrivateKeyEncrypted: "enc", Fingerprint: "SHA256:abc", CreatedAt: now,
	}
	if err := db.InsertSSHKey(ctx, d.Writer, key); err != nil {
		t.Fatalf("insert key: %v", err)
	}
	node := &db.Node{
		ID: db.NewID(), Name: "sched-node", Host: "198.51.100.20", SSHPort: 22, SSHUser: "root",
		SSHKeyID: key.ID, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.InsertNode(ctx, d.Writer, node); err != nil {
		t.Fatalf("insert node: %v", err)
	}

	sshDown := false
	hasNFTTime := true
	remoteFP := ""
	svc := &Service{
		DB:       d,
		Resolver: &stubResolver{},
		Runner: func(_ context.Context, _ *db.Node, script string) (string, string, error) {
			if sshDown {
				return "", "", &auth.Error{Status: 502, Code: "ssh_failed", Message: "SSH 连接主机失败：timeout"}
			}
			if strings.Contains(script, "===ND_FW_META===") {
				nftTimeFlag := "1"
				if !hasNFTTime {
					nftTimeFlag = "0"
				}
				nftJSON := `{"nftables":[]}`
				if remoteFP != "" {
					nftJSON = `{"nftables":[{"table":{"family":"inet","name":"nomad_deck_firewall"}},{"chain":{"family":"inet","table":"nomad_deck_firewall","name":"input_gate"}},{"rule":{"family":"inet","table":"nomad_deck_firewall","chain":"input_gate","comment":"ndfw:` + remoteFP + `","expr":[{"drop":null}]}}]}`
				}
				return "===ND_FW_META===\nhas_nft=1\nhas_nft_time=" + nftTimeFlag + "\n===ND_FW_SSH===\nssh_connection=10.1.1.5 50000 198.51.100.20 22\n===ND_FW_NFT_JSON===\n" + nftJSON + "\n===ND_FW_IPT4===\n===ND_FW_IPT6===\n===ND_FW_END===\n", "", nil
			}
			if strings.Contains(script, "TZ=UTC nft -f -") {
				if m := reNDFWComment.FindStringSubmatch(script); len(m) == 2 {
					remoteFP = m[1]
				}
			}
			return "", "", nil
		},
	}

	actor := audit.Actor{Name: "admin"}

	// 1. Kernel lacking meta hour support rejects config with time slots.
	hasNFTTime = false
	_, err = svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			InputSlots:   []TimeSlot{{ID: "s1", Start: "08:00", End: "21:00"}},
			Rules:        []Rule{{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "22", Enabled: true}},
		},
	})
	if err == nil || !strings.Contains(err.Error(), "meta hour") {
		t.Fatalf("expected error when host nft lacks meta hour, got: %v", err)
	}
	hasNFTTime = true

	// 2. Neither permanent nor any slot permits SSH -> hard 400 lockout error.
	_, err = svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			InputSlots:   []TimeSlot{{ID: "s1", Start: "08:00", End: "21:00"}},
			Rules:        []Rule{{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "443", Enabled: true}},
		},
	})
	var aerr *auth.Error
	if !errors.As(err, &aerr) || aerr.Code != "ssh_lockout_risk" {
		t.Fatalf("expected ssh_lockout_risk when 24h all block SSH, got: %v", err)
	}

	// 3. SSH allowed only in slot s1 (08:00-21:00), empty timezone inherits cron.timezone (Asia/Shanghai).
	saved, err := svc.Save(ctx, actor, node.ID, SaveRequest{
		Config: Config{
			InputEnabled: true,
			InputSlots:   []TimeSlot{{ID: "s1", Start: "08:00", End: "21:00", Label: "Daytime"}},
			Rules: []Rule{
				{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "22", Enabled: true},
				{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "443", Enabled: true},
			},
		},
	})
	if err != nil {
		t.Fatalf("expected Save with slot-only SSH to succeed, got: %v", err)
	}
	if saved.EffectiveTimezone != "Asia/Shanghai" {
		t.Fatalf("expected EffectiveTimezone Asia/Shanghai, got %q", saved.EffectiveTimezone)
	}
	if saved.InputSchedule == nil || !saved.InputSchedule.HasSlots || !saved.InputSchedule.DefaultBlock || saved.InputSchedule.NextSwitchAt != "08:00" {
		t.Fatalf("expected gap DefaultBlock=true at 02:00 CST, got %+v", saved.InputSchedule)
	}
	if len(saved.ScheduleWarnings) == 0 {
		t.Fatalf("expected non-blocking schedule lockout warning when SSH is not permanent")
	}

	// Reload from DB preserves schedule_json and rule slot_id.
	reloaded, err := svc.Get(ctx, node.ID, "")
	if err != nil || len(reloaded.Config.InputSlots) != 1 || reloaded.Config.Rules[0].SlotID != "s1" {
		t.Fatalf("expected persisted schedule & slot_id on reload, got %+v err=%v", reloaded, err)
	}

	// 4. During 02:00 CST default-block gap, SyncNode skips ssh_failed gracefully without erroring.
	sshDown = true
	sr, err := svc.SyncNode(ctx, actor, node.ID, false)
	if err != nil {
		t.Fatalf("expected SyncNode during closed SSH gap to skip gracefully, got err: %v", err)
	}
	if !strings.Contains(sr.Summary, "跳过") {
		t.Fatalf("expected skip summary, got %q", sr.Summary)
	}

	// 5. A reload without inspect still warns about slot-only control-plane SSH, using the stored source IP.
	reloaded, err = svc.Get(ctx, node.ID, "")
	if err != nil || reloaded.LastSSHClientIP != "10.1.1.5" || !containsSubstr(reloaded.ScheduleWarnings, "控制面 SSH 管理") {
		t.Fatalf("expected stored SSH source and control-plane warning on reload, got %+v err=%v", reloaded, err)
	}

	// 6. Typical setup: office domain permanent (all ports), control plane SSH only in s1.
	//    Views must not query DNS; a gap-hour SSH failure is still an intentional block.
	sshDown = false
	counting := &countingResolver{inner: &stubResolver{v4: map[string][]string{"office.example.com": {"203.0.113.9"}}}}
	svc.Resolver = counting
	slotOnlyCP := Config{
		InputEnabled: true,
		InputSlots:   []TimeSlot{{ID: "s1", Start: "08:00", End: "21:00"}},
		Rules: []Rule{
			{Chain: ChainInput, Src: "office.example.com", Enabled: true},
			{Chain: ChainInput, SlotID: "s1", Src: "10.1.1.5", Proto: "tcp", Dport: "22", Enabled: true},
		},
	}
	if _, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: slotOnlyCP}); err != nil {
		t.Fatalf("save slot-only control-plane config: %v", err)
	}
	counting.calls = 0
	if _, err := svc.Get(ctx, node.ID, ""); err != nil {
		t.Fatalf("get: %v", err)
	}
	if counting.calls != 0 {
		t.Fatalf("expected Get to use cached resolutions only, got %d DNS lookups", counting.calls)
	}
	sshDown = true
	if sr, err := svc.SyncNode(ctx, actor, node.ID, false); err != nil || !strings.Contains(sr.Summary, "跳过") {
		t.Fatalf("expected gap-hour skip with permanent office rule present, got %+v err=%v", sr, err)
	}

	// 7. Inside s1 (10:00 CST) the slot permits the control plane, so an SSH failure is a real error.
	now = time.Date(2026, 12, 13, 10, 0, 0, 0, loc)
	if _, err := svc.SyncNode(ctx, actor, node.ID, false); err == nil {
		t.Fatalf("expected SSH failure inside a permitting slot to be reported")
	}
	now = time.Date(2026, 12, 13, 2, 0, 0, 0, loc)

	// 8. Control plane permitted by a permanent rule: a gap-hour SSH failure is a real error.
	sshDown = false
	permCP := slotOnlyCP
	permCP.Rules = []Rule{
		{Chain: ChainInput, Src: "10.1.1.5", Proto: "tcp", Dport: "22", Enabled: true},
		{Chain: ChainInput, SlotID: "s1", Src: "", Proto: "tcp", Dport: "443", Enabled: true},
	}
	if _, err := svc.Save(ctx, actor, node.ID, SaveRequest{Config: permCP}); err != nil {
		t.Fatalf("save permanent control-plane config: %v", err)
	}
	sshDown = true
	if _, err := svc.SyncNode(ctx, actor, node.ID, false); err == nil {
		t.Fatalf("expected SSH failure to be reported when control plane is permanently allowed")
	}
}

type countingResolver struct {
	inner Resolver
	calls int
}

func (r *countingResolver) LookupIP(ctx context.Context, network, host string) ([]net.IP, error) {
	r.calls++
	return r.inner.LookupIP(ctx, network, host)
}

func containsSubstr(items []string, sub string) bool {
	for _, it := range items {
		if strings.Contains(it, sub) {
			return true
		}
	}
	return false
}

func TestScheduleWarningsDSTAndLabelTruncation(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	plan := func(tz string) *ResolvedPlan {
		return &ResolvedPlan{
			Config:            Config{ForwardEnabled: true, ForwardSlots: []TimeSlot{{ID: "f", Start: "08:00", End: "18:00"}}},
			EffectiveTimezone: tz,
		}
	}
	if w := ScheduleWarnings(plan("America/New_York"), "", 22, false, "", 0, now); !containsSubstr(w, "夏令时") {
		t.Fatalf("expected DST warning for America/New_York, got %v", w)
	}
	if w := ScheduleWarnings(plan("Asia/Shanghai"), "", 22, false, "", 0, now); containsSubstr(w, "夏令时") {
		t.Fatalf("expected no DST warning for Asia/Shanghai, got %v", w)
	}

	long := strings.Repeat("时", 100)
	slots, err := ValidateAndNormalizeSlots([]TimeSlot{{ID: "a", Start: "01:00", End: "02:00", Label: long}}, "INPUT")
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if got := slots[0].Label; !utf8.ValidString(got) || utf8.RuneCountInString(got) != MaxSlotLabelRunes {
		t.Fatalf("expected label truncated to %d valid runes, got %d runes valid=%v", MaxSlotLabelRunes, utf8.RuneCountInString(got), utf8.ValidString(got))
	}
}
