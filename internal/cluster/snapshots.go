package cluster

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"nomad-deck/internal/audit"
	"nomad-deck/internal/auth"
	"nomad-deck/internal/crypto"
	"nomad-deck/internal/db"
	"nomad-deck/internal/ops"
	"nomad-deck/internal/snapstore"
)

// SnapshotStore keeps the encrypted Raft snapshot files of one product and
// their records: where files live, verifying and registering new snapshots,
// lookups, deletion and portable archives.
type SnapshotStore struct {
	DB      *db.DB
	Keys    *crypto.Keyring
	Audit   *audit.Recorder
	Ops     *ops.Engine
	DataDir string
	// Product is the cluster type recorded with snapshots ("nomad", "vault").
	Product string
	// Label is the product name used in messages ("Nomad", "Vault").
	Label string
}

// Dir is the directory holding a cluster's snapshot files.
func (st *SnapshotStore) Dir(ctx context.Context, clusterID string) string {
	var dir string
	_ = db.GetSettingJSON(ctx, st.DB.Reader, "snapshot.dir", &dir)
	if dir == "" {
		dir = filepath.Join(st.DataDir, "snapshots")
	}
	return filepath.Join(dir, clusterID)
}

// NewFile allocates a snapshot ID and the path of its file.
func (st *SnapshotStore) NewFile(ctx context.Context, clusterID string) (id, path string) {
	id = db.NewID()
	return id, filepath.Join(st.Dir(ctx, clusterID), id+".snap")
}

// Seal finishes a freshly written snapshot file: it rejects an empty
// snapshot, closes the file and reads it back to verify it decrypts end to
// end. The file is removed when verification fails. It returns the SHA-256
// of the stored file.
func (st *SnapshotStore) Seal(w *snapstore.Writer, path, id string) (string, error) {
	if w.Size() == 0 {
		w.Abort()
		return "", errors.New("Raft 快照为空")
	}
	sha, err := w.Close()
	if err != nil {
		return "", err
	}
	r, err := snapstore.Open(st.Keys, path, id, sha)
	if err == nil {
		var n int64
		n, err = io.Copy(io.Discard, r)
		r.Close()
		if err == nil && n != w.Size() {
			err = errors.New("snapshot length mismatch")
		}
	}
	if err != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("快照回读校验失败：%w", err)
	}
	return sha, nil
}

// Register records a stored snapshot; the file is removed when that fails.
func (st *SnapshotStore) Register(ctx context.Context, snap *db.Snapshot) error {
	if err := db.InsertSnapshot(ctx, st.DB.Writer, snap); err != nil {
		_ = os.Remove(snap.FilePath)
		return err
	}
	return nil
}

// Get returns a snapshot of the cluster (404 when it does not exist or
// belongs to another cluster).
func (st *SnapshotStore) Get(ctx context.Context, clusterID, snapID string) (*db.Snapshot, error) {
	sn, err := db.GetSnapshot(ctx, st.DB.Reader, snapID)
	if err != nil || sn.ClusterID != clusterID {
		return nil, &auth.Error{Status: 404, Code: "not_found", Message: "快照不存在"}
	}
	return sn, nil
}

// Lock takes the cluster's snapshot lock, waiting at most 30 seconds.
func (st *SnapshotStore) Lock(ctx context.Context, clusterID string, mode ops.LockMode) (func(), error) {
	wctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	release, err := st.Ops.Locks.Acquire(wctx, []ops.LockReq{{Key: ops.SnapshotLock(clusterID), Mode: mode}})
	if err != nil {
		return nil, Conflict("snapshots_busy", "该集群的快照正在被轮转、下载或恢复，请稍后再试")
	}
	return release, nil
}

// Delete removes a snapshot record and file.
func (st *SnapshotStore) Delete(ctx context.Context, actor audit.Actor, clusterID, snapID string) error {
	sn, err := st.Get(ctx, clusterID, snapID)
	if err != nil {
		return err
	}
	release, err := st.Lock(ctx, clusterID, ops.Exclusive)
	if err != nil {
		return err
	}
	defer release()
	if err := db.DeleteSnapshot(ctx, st.DB.Writer, sn.ID); err != nil {
		return err
	}
	_ = os.Remove(sn.FilePath)
	return st.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.snapshot_delete", ResourceType: "cluster",
		ResourceID: clusterID, Summary: map[string]any{"snapshot_id": sn.ID}})
}

// WriteArchive streams a passphrase-encrypted portable archive of a snapshot.
func (st *SnapshotStore) WriteArchive(ctx context.Context, actor audit.Actor, clusterID, clusterName, snapID, passphrase string, w io.Writer) error {
	sn, err := st.Get(ctx, clusterID, snapID)
	if err != nil {
		return err
	}
	release, err := st.Lock(ctx, clusterID, ops.Shared)
	if err != nil {
		return err
	}
	defer release()
	r, err := snapstore.Open(st.Keys, sn.FilePath, sn.ID, sn.SHA256)
	if err != nil {
		return err
	}
	defer r.Close()
	_ = st.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.snapshot_download", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: clusterName, Summary: map[string]any{"snapshot_id": sn.ID}})
	return snapstore.WriteArchive(w, r, snapstore.ArchiveMeta{ClusterName: clusterName, ClusterType: st.Product,
		ProductVersion: sn.ProductVersion, SealGeneration: sn.SealGeneration, CreatedAt: sn.CreatedAt}, passphrase)
}

// ImportArchive registers an uploaded portable archive as a snapshot of the
// cluster. extra, when set, completes the record and the audit summary from
// the archive metadata before the record is stored.
func (st *SnapshotStore) ImportArchive(ctx context.Context, actor audit.Actor, clusterID, clusterName string, src io.ReadCloser,
	passphrase string, extra func(snap *db.Snapshot, meta *snapstore.ArchiveMeta, summary map[string]any)) (*db.Snapshot, error) {
	meta, r, err := snapstore.ReadArchive(src, passphrase)
	if err != nil {
		return nil, BadRequest("%v", err)
	}
	defer r.Close()
	if meta.ClusterType != st.Product {
		return nil, BadRequest("归档不是 %s 快照", st.Label)
	}
	id, path := st.NewFile(ctx, clusterID)
	w, err := snapstore.Create(st.Keys, path, id)
	if err != nil {
		return nil, err
	}
	if _, err := io.Copy(w, r); err != nil {
		w.Abort()
		return nil, BadRequest("归档解密失败（口令错误或文件损坏）：%v", err)
	}
	sha, err := w.Close()
	if err != nil {
		return nil, err
	}
	snap := &db.Snapshot{ID: id, ClusterID: clusterID, ClusterType: st.Product, ProductVersion: meta.ProductVersion,
		CredentialGeneration: "uploaded:" + meta.ArchiveID, FilePath: path, SizeBytes: w.Size(), SHA256: sha,
		TriggerType: "uploaded", TriggeredBy: actor.Name, CreatedAt: st.DB.Now()}
	summary := map[string]any{"snapshot_id": id, "source_cluster": meta.ClusterName}
	if extra != nil {
		extra(snap, meta, summary)
	}
	if err := st.Register(ctx, snap); err != nil {
		return nil, err
	}
	_ = st.Audit.Record(ctx, nil, audit.Event{Actor: actor, Action: "cluster.snapshot_upload", ResourceType: "cluster",
		ResourceID: clusterID, ResourceName: clusterName, Summary: summary})
	return snap, nil
}
