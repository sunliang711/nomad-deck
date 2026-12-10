package nomad

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

// HostVolumeAllocRef identifies a running/pending Nomad allocation using a host volume.
type HostVolumeAllocRef struct {
	AllocID      string `json:"alloc_id"`
	JobID        string `json:"job_id"`
	Namespace    string `json:"namespace"`
	TaskGroup    string `json:"task_group"`
	ClientStatus string `json:"client_status"`
}

func (a HostVolumeAllocRef) Label() string {
	shortID := a.AllocID
	if len(shortID) > 8 {
		shortID = shortID[:8]
	}
	if a.Namespace != "" && a.Namespace != "default" {
		return fmt.Sprintf("%s/%s:%s (%s)", a.Namespace, a.JobID, a.TaskGroup, shortID)
	}
	return fmt.Sprintf("%s:%s (%s)", a.JobID, a.TaskGroup, shortID)
}

func (s *Service) ResolveClusterNodeHostVolumes(ctx context.Context, clusterID, nodeID string) (*Cluster, *db.ClusterNode, MemberConfig, []HostVolume, map[string]bool, error) {
	cl, err := s.loadCluster(ctx, s.DB.Reader, clusterID)
	if err != nil {
		return nil, nil, MemberConfig{}, nil, nil, err
	}
	members, err := db.ListClusterNodes(ctx, s.DB.Reader, cl.ID)
	if err != nil {
		return nil, nil, MemberConfig{}, nil, nil, err
	}
	var m *db.ClusterNode
	for _, item := range members {
		if item.NodeID == nodeID {
			m = item
			break
		}
	}
	if m == nil {
		return nil, nil, MemberConfig{}, nil, nil, &auth.Error{Status: 404, Code: "not_found", Message: "集群中不存在该节点"}
	}
	if !IsClient(m.Role) {
		return nil, nil, MemberConfig{}, nil, nil, badRequest("纯 Server 节点不挂载 Host Volume")
	}
	mc := memberConfig(m)
	eff := EffectiveClient(cl.Settings, mc)
	ownNames := map[string]bool{}
	for _, v := range mc.HostVolumes {
		ownNames[v.Name] = true
	}
	inherited := map[string]bool{}
	for _, v := range eff.HostVolumes {
		if !ownNames[v.Name] {
			inherited[v.Name] = true
		}
	}
	return cl, m, mc, eff.HostVolumes, inherited, nil
}

type nomadNodeAlloc struct {
	ID           string `json:"ID"`
	Namespace    string `json:"Namespace"`
	JobID        string `json:"JobID"`
	TaskGroup    string `json:"TaskGroup"`
	ClientStatus string `json:"ClientStatus"`
	Job          *struct {
		TaskGroups []struct {
			Name    string `json:"Name"`
			Volumes map[string]struct {
				Name   string `json:"Name"`
				Type   string `json:"Type"`
				Source string `json:"Source"`
			} `json:"Volumes"`
		} `json:"TaskGroups"`
	} `json:"Job"`
}

func extractHostVolumeAllocs(allocs []nomadNodeAlloc) map[string][]HostVolumeAllocRef {
	usage := map[string][]HostVolumeAllocRef{}
	for _, a := range allocs {
		st := strings.ToLower(strings.TrimSpace(a.ClientStatus))
		if st != "running" && st != "pending" {
			continue
		}
		if a.Job == nil {
			continue
		}
		seenVols := map[string]bool{}
		for _, tg := range a.Job.TaskGroups {
			if tg.Name != a.TaskGroup {
				continue
			}
			for key, vol := range tg.Volumes {
				if !strings.EqualFold(vol.Type, "host") {
					continue
				}
				src := strings.TrimSpace(vol.Source)
				if src == "" {
					src = strings.TrimSpace(vol.Name)
				}
				if src == "" {
					src = strings.TrimSpace(key)
				}
				if src == "" || seenVols[src] {
					continue
				}
				seenVols[src] = true
				usage[src] = append(usage[src], HostVolumeAllocRef{
					AllocID:      a.ID,
					JobID:        a.JobID,
					Namespace:    a.Namespace,
					TaskGroup:    a.TaskGroup,
					ClientStatus: a.ClientStatus,
				})
			}
		}
	}
	for k := range usage {
		sort.Slice(usage[k], func(i, j int) bool {
			if usage[k][i].JobID != usage[k][j].JobID {
				return usage[k][i].JobID < usage[k][j].JobID
			}
			return usage[k][i].AllocID < usage[k][j].AllocID
		})
	}
	return usage
}

func (s *Service) NodeHostVolumeAllocs(ctx context.Context, cl *Cluster, mc MemberConfig) (map[string][]HostVolumeAllocRef, bool, string) {
	if cl.InitState != db.InitInitialized {
		return map[string][]HostVolumeAllocRef{}, false, "集群尚未完成部署，暂无法查询 Nomad 运行实例占用"
	}
	api, _, err := s.apiClient(ctx, cl, "")
	if err != nil {
		return map[string][]HostVolumeAllocRef{}, false, "无法连接 Nomad API 查询运行实例占用：" + err.Error()
	}
	clientID := strings.TrimSpace(mc.ClientNodeID)
	if clientID == "" {
		nodes, nerr := api.Nodes(ctx)
		if nerr != nil {
			return map[string][]HostVolumeAllocRef{}, false, "查询 Nomad Client 列表失败：" + nerr.Error()
		}
		for _, n := range nodes {
			if n.Name == mc.NodeName {
				clientID = n.ID
				break
			}
		}
	}
	if clientID == "" {
		return map[string][]HostVolumeAllocRef{}, false, "该节点尚未在 Nomad 中注册为 Client"
	}
	var allocs []nomadNodeAlloc
	if err := api.Request(ctx, http.MethodGet, "node/"+url.PathEscape(clientID)+"/allocations", nil, &allocs); err != nil {
		return map[string][]HostVolumeAllocRef{}, false, "查询节点运行实例失败：" + err.Error()
	}
	return extractHostVolumeAllocs(allocs), true, ""
}

// scriptRunner runs a shell script on a host as root and returns its stdout;
// *cluster.NodeCtx satisfies it.
type scriptRunner interface {
	Run(ctx context.Context, script string) (string, error)
}

// prepareHostVolumeDirs creates the directories of volumes marked Create and
// checks that every other volume's directory exists. It runs before the
// configuration that references them is written: Nomad will not start when a
// static host volume path is missing, so the change stops here, while the
// running agent is still untouched, instead of failing after the restart.
func prepareHostVolumeDirs(ctx context.Context, nc scriptRunner, vols []HostVolume) error {
	if len(vols) == 0 {
		return nil
	}
	var staticVols []HostVolume
	for _, v := range vols {
		if !v.Create {
			staticVols = append(staticVols, v)
		}
	}
	if len(staticVols) < len(vols) {
		if _, err := nc.Run(ctx, HostVolumeScript(vols)); err != nil {
			return fmt.Errorf("创建 Host Volume 目录失败：%w", err)
		}
	}
	if len(staticVols) == 0 {
		return nil
	}
	out, err := nc.Run(ctx, buildHostVolumeDirCheckScript(staticVols))
	if err != nil {
		return fmt.Errorf("检查静态 Host Volume 目录失败：%w", err)
	}
	states := parseHostVolumeDirCheckOutput(out)
	var problems []string
	for _, v := range staticVols {
		if msg := hostVolumeDirProblem(v, states[v.Name]); msg != "" {
			problems = append(problems, msg)
		}
	}
	if len(problems) > 0 {
		return errors.New(strings.Join(problems, "；") + "。未改动节点配置，Nomad 未重启")
	}
	return nil
}
