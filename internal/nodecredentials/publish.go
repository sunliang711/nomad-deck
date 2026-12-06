package nodecredentials

import (
	"context"
	"errors"
	"fmt"
	"time"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/sshx"
)

// Destination 返回每类产品固定的输出位置。
func Destination(product string) string {
	return "/opt/nomad-deck/" + product + "/recovery/" + Filename
}

// Members 只向已经安装的 Server（包含 Server+Client）下发，不写入纯 Client。
func Members(members []*db.ClusterNode, product string) []*db.ClusterNode {
	var out []*db.ClusterNode
	for _, m := range members {
		if m.InstallState == "installed" && (product == "vault" || m.Role == "server" || m.Role == "server_client") {
			out = append(out, m)
		}
	}
	return out
}

// WriteFunc 在一个节点上原子替换密文包。
type WriteFunc func(context.Context, *db.ClusterNode, []byte) error

// SSHWriter 只写应急目录，不创建产品操作标记或改动现有配置与服务。
func SSHWriter(remote *cluster.Remote, product string) WriteFunc {
	return func(ctx context.Context, m *db.ClusterNode, data []byte) error {
		_, c, err := remote.Connect(ctx, m.NodeID)
		if err != nil {
			return err
		}
		return sshx.PutFile(ctx, c, Destination(product), data, "0600", "root:root", "0700")
	}
}

// Publish 独立记录每个节点的结果；单个失败不阻止其余节点获得备用凭据。
func Publish(ctx context.Context, t *ops.Task, members []*db.ClusterNode, product string, data []byte, write WriteFunc) (int, error) {
	var failures []error
	written := 0
	for _, m := range members {
		step, err := t.Step("写入节点应急凭据包 "+m.NodeName, m.NodeID)
		if err != nil {
			return written, errors.Join(append(failures, err)...)
		}
		nodeCtx, cancel := context.WithTimeout(ctx, time.Minute)
		err = write(nodeCtx, m, data)
		cancel()
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", m.NodeName, err))
		} else {
			written++
			step.Logf("Encrypted emergency credentials written to %s (root:root, 0600)", Destination(product))
		}
		step.Finish(err, nil)
	}
	return written, errors.Join(failures...)
}
