package hosts

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"net/http"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
	"nomad-deck/internal/sshx"
)

// DialTerminal opens a dedicated connection using the node's configured SSH identity.
// The caller owns the connection and must close it when the terminal ends.
func (s *Service) DialTerminal(ctx context.Context, n *db.Node) (*sshx.Client, error) {
	target, err := s.target(ctx, n)
	if err != nil {
		return nil, &auth.Error{Status: http.StatusConflict, Code: "ssh_key_unavailable", Message: "无法读取节点配置的 SSH 密钥"}
	}
	client, err := sshx.Dial(ctx, target)
	if err != nil {
		var mismatch *sshx.ErrHostKeyMismatch
		var netErr *net.OpError
		switch {
		case errors.As(err, &mismatch):
			return nil, conflict("host_key_mismatch", "主机指纹与已信任的指纹不一致，请核对节点 SSH 指纹")
		case errors.As(err, &netErr):
			return nil, &auth.Error{Status: http.StatusBadGateway, Code: "ssh_unreachable", Message: "无法连接主机 SSH 端口，请检查节点网络和 SSH 服务"}
		default:
			return nil, &auth.Error{Status: http.StatusBadGateway, Code: "ssh_auth_failed", Message: "SSH 握手或认证失败，请检查节点配置的用户和密钥"}
		}
	}
	if n.HostKeyFingerprint == "" {
		if err := s.pinTerminalHostKey(ctx, n, client.HostKeyFingerprint); err != nil {
			_ = client.Close()
			return nil, err
		}
	}
	return client, nil
}

// pinTerminalHostKey records the first trusted key without overwriting a key
// pinned by a concurrent probe or applying it to a changed connection target.
func (s *Service) pinTerminalHostKey(ctx context.Context, node *db.Node, observed string) error {
	return s.DB.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := db.GetNode(ctx, tx, node.ID)
		if err != nil {
			return err
		}
		if current.Host != node.Host || current.SSHPort != node.SSHPort || current.SSHUser != node.SSHUser || current.SSHKeyID != node.SSHKeyID {
			return conflict("node_changed", "节点 SSH 配置已变更，请重新连接")
		}
		switch current.HostKeyFingerprint {
		case "":
			return db.UpdateNodeHostKey(ctx, tx, node.ID, observed, s.DB.Now())
		case observed:
			return nil
		default:
			return conflict("host_key_mismatch", "主机指纹与已信任的指纹不一致，请核对节点 SSH 指纹")
		}
	})
}
