package api

import (
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"

	"nomad-deck/internal/volume"
)

const (
	maxGlobalVolumeTransfers = 8
	maxNodeVolumeTransfers   = 2
)

var reDownloadNonce = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

func (a *API) hasVolumeTransferCapacity(nodeID string) bool {
	a.volXferMu.Lock()
	defer a.volXferMu.Unlock()
	if a.volXferGlobal >= maxGlobalVolumeTransfers {
		return false
	}
	return a.volXferNode[nodeID] < maxNodeVolumeTransfers
}

func (a *API) acquireVolumeTransfer(nodeID string) (func(), bool) {
	a.volXferMu.Lock()
	defer a.volXferMu.Unlock()
	if a.volXferGlobal >= maxGlobalVolumeTransfers {
		return nil, false
	}
	if a.volXferNode == nil {
		a.volXferNode = map[string]int{}
	}
	if a.volXferNode[nodeID] >= maxNodeVolumeTransfers {
		return nil, false
	}
	a.volXferGlobal++
	a.volXferNode[nodeID]++
	var once sync.Once
	return func() {
		once.Do(func() {
			a.volXferMu.Lock()
			defer a.volXferMu.Unlock()
			a.volXferGlobal--
			if a.volXferNode[nodeID] <= 1 {
				delete(a.volXferNode, nodeID)
			} else {
				a.volXferNode[nodeID]--
			}
		})
	}, true
}

func (a *API) writeVolumeErr(w http.ResponseWriter, r *http.Request, err error) {
	var inUse *volume.InUseError
	if errors.As(err, &inUse) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": map[string]string{
				"code":    "volume_in_use",
				"message": inUse.Message,
			},
			"in_use": inUse.InUse,
		})
		return
	}
	a.writeErr(w, r, err)
}

func parseBoolFormField(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

type volumeExportDownloadReq struct {
	Ticket  string `json:"ticket"`
	DLNonce string `json:"dl_nonce"`
}

func decodeVolumeExportDownloadReq(w http.ResponseWriter, r *http.Request) (volumeExportDownloadReq, bool) {
	var req volumeExportDownloadReq
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	if strings.HasPrefix(ct, "application/x-www-form-urlencoded") {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8<<10))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "导出请求体无效")
			return req, false
		}
		vals, err := url.ParseQuery(string(raw))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "导出请求参数格式无效")
			return req, false
		}
		req.Ticket = strings.TrimSpace(vals.Get("ticket"))
		req.DLNonce = strings.TrimSpace(vals.Get("dl_nonce"))
		return req, true
	}
	if !decodeJSON(w, r, &req) {
		return req, false
	}
	req.Ticket = strings.TrimSpace(req.Ticket)
	req.DLNonce = strings.TrimSpace(req.DLNonce)
	return req, true
}

func (a *API) setDownloadStartedCookie(w http.ResponseWriter, nonce string) {
	if !reDownloadNonce.MatchString(nonce) {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "nd_vol_dl",
		Value:    nonce,
		Path:     "/",
		MaxAge:   30,
		Secure:   a.HTTPS,
		HttpOnly: false,
		SameSite: http.SameSiteStrictMode,
	})
}

func (a *API) browseNodeFS(w http.ResponseWriter, r *http.Request) {
	res, err := a.Volumes.BrowseNodeFS(r.Context(), chi.URLParam(r, "id"), r.URL.Query().Get("path"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// ---- Docker Local Volume Export / Import ----

func (a *API) dockerVolumeExportTicket(w http.ResponseWriter, r *http.Request) {
	nodeID := chi.URLParam(r, "id")
	if !a.hasVolumeTransferCapacity(nodeID) {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	var in volume.DockerVolumeExportInput
	if !decodeJSONBody(w, r, &in, true) {
		return
	}
	p := principalFrom(r.Context())
	ticket, err := a.Volumes.PrepareDockerVolumeExport(
		r.Context(), p.Session.ID, p.Admin.ID,
		nodeID, chi.URLParam(r, "name"), in,
	)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, ticket)
}

func (a *API) dockerVolumeExport(w http.ResponseWriter, r *http.Request) {
	// Allow same-origin hidden iframe in VolumeExportModal to read JSON error responses cleanly.
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	nodeID := chi.URLParam(r, "id")
	volName := chi.URLParam(r, "name")
	req, ok := decodeVolumeExportDownloadReq(w, r)
	if !ok {
		return
	}
	release, acquired := a.acquireVolumeTransfer(nodeID)
	if !acquired {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	defer release()

	p := principalFrom(r.Context())
	dw := &deferredDownloadWriter{w: w, contentType: "application/gzip", filename: volName + ".tar.gz"}
	err := a.Volumes.ExportDockerVolume(
		r.Context(), a.actor(r), p.Session.ID, p.Admin.ID,
		nodeID, volName, req.Ticket,
		func(filename, contentType string) {
			dw.filename = filename
			dw.contentType = contentType
			a.setDownloadStartedCookie(w, req.DLNonce)
		},
		dw,
	)
	if err != nil {
		if !dw.wrote {
			a.writeVolumeErr(w, r, err)
			return
		}
		if a.Log != nil {
			a.Log.Error("docker volume export stream failed", "node", nodeID, "volume", volName, "err", err)
		}
		panic(http.ErrAbortHandler)
	}
}

func (a *API) dockerVolumeImport(w http.ResponseWriter, r *http.Request) {
	nodeID := chi.URLParam(r, "id")
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))

	if strings.HasPrefix(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, volume.MaxUploadBytes+(2<<20))
		mr, err := r.MultipartReader()
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "无法解析 multipart/form-data 请求")
			return
		}
		var (
			in              volume.DockerVolumeImportInput
			currentPassword string
		)
		for {
			part, err := mr.NextPart()
			if err == io.EOF {
				writeError(w, http.StatusBadRequest, "invalid_argument", "缺少上传文件 file 字段")
				return
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					writeError(w, http.StatusRequestEntityTooLarge, "archive_too_large", "上传归档体积超过上限（10 GiB）")
					return
				}
				writeError(w, http.StatusBadRequest, "invalid_argument", "上传内容无法解析")
				return
			}
			switch part.FormName() {
			case "volume_name":
				b, _ := io.ReadAll(io.LimitReader(part, 512))
				in.VolumeName = strings.TrimSpace(string(b))
			case "mode":
				b, _ := io.ReadAll(io.LimitReader(part, 64))
				in.Mode = strings.TrimSpace(string(b))
			case "create_if_missing":
				b, _ := io.ReadAll(io.LimitReader(part, 32))
				in.CreateIfMissing = parseBoolFormField(string(b))
			case "passphrase":
				b, _ := io.ReadAll(io.LimitReader(part, 1024))
				in.Passphrase = string(b)
			case "current_password":
				b, _ := io.ReadAll(io.LimitReader(part, 1024))
				currentPassword = string(b)
			case "file":
				needPass, checkErr := a.Volumes.DockerVolumeImportRequiresPassword(r.Context(), nodeID, in.VolumeName, in.Mode)
				if checkErr != nil {
					a.writeVolumeErr(w, r, checkErr)
					return
				}
				if needPass || currentPassword != "" {
					if !a.verifyPassword(w, r, currentPassword) {
						return
					}
					in.PasswordVerified = true
				}
				release, ok := a.acquireVolumeTransfer(nodeID)
				if !ok {
					writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
					return
				}
				handedOff := false
				defer func() {
					if !handedOff {
						release()
					}
				}()
				in.OnCleanup = release
				task, impErr := a.Volumes.ImportDockerVolume(r.Context(), a.actor(r), nodeID, in, part)
				if impErr != nil {
					var maxErr *http.MaxBytesError
					if errors.As(impErr, &maxErr) {
						writeError(w, http.StatusRequestEntityTooLarge, "archive_too_large", "上传归档体积超过上限（10 GiB）")
						return
					}
					a.writeVolumeErr(w, r, impErr)
					return
				}
				handedOff = true
				taskResponse(w, task)
				return
			}
		}
	}

	// JSON mode: import from an archive file already located on the target node.
	var body struct {
		volume.DockerVolumeImportInput
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.LocalPath) == "" {
		writeError(w, http.StatusBadRequest, "invalid_argument", "请指定节点本地归档路径或通过表单上传归档文件")
		return
	}
	needPass, err := a.Volumes.DockerVolumeImportRequiresPassword(r.Context(), nodeID, body.VolumeName, body.Mode)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	if needPass || body.CurrentPassword != "" {
		if !a.verifyPassword(w, r, body.CurrentPassword) {
			return
		}
		body.DockerVolumeImportInput.PasswordVerified = true
	}
	release, ok := a.acquireVolumeTransfer(nodeID)
	if !ok {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	handedOff := false
	defer func() {
		if !handedOff {
			release()
		}
	}()
	body.DockerVolumeImportInput.OnCleanup = release
	task, err := a.Volumes.ImportDockerVolume(r.Context(), a.actor(r), nodeID, body.DockerVolumeImportInput, nil)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	handedOff = true
	taskResponse(w, task)
}

// ---- Nomad Cluster Node Host Volume Inspect / Export / Import ----

func (a *API) inspectNodeHostVolumes(w http.ResponseWriter, r *http.Request) {
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	rep, err := a.Volumes.InspectNodeHostVolumes(r.Context(), c.ID, chi.URLParam(r, "node_id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

func (a *API) hostVolumeExportTicket(w http.ResponseWriter, r *http.Request) {
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	nodeID := chi.URLParam(r, "node_id")
	if !a.hasVolumeTransferCapacity(nodeID) {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	var in volume.HostVolumeExportInput
	if !decodeJSONBody(w, r, &in, true) {
		return
	}
	p := principalFrom(r.Context())
	ticket, err := a.Volumes.PrepareHostVolumeExport(
		r.Context(), p.Session.ID, p.Admin.ID,
		c.ID, nodeID, chi.URLParam(r, "name"), in,
	)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, ticket)
}

func (a *API) hostVolumeExport(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	nodeID := chi.URLParam(r, "node_id")
	volName := chi.URLParam(r, "name")
	req, reqOK := decodeVolumeExportDownloadReq(w, r)
	if !reqOK {
		return
	}
	release, acquired := a.acquireVolumeTransfer(nodeID)
	if !acquired {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	defer release()

	p := principalFrom(r.Context())
	dw := &deferredDownloadWriter{w: w, contentType: "application/gzip", filename: c.Name + "-" + volName + ".tar.gz"}
	err := a.Volumes.ExportHostVolume(
		r.Context(), a.actor(r), p.Session.ID, p.Admin.ID,
		c.ID, nodeID, volName, req.Ticket,
		func(filename, contentType string) {
			dw.filename = filename
			dw.contentType = contentType
			a.setDownloadStartedCookie(w, req.DLNonce)
		},
		dw,
	)
	if err != nil {
		if !dw.wrote {
			a.writeVolumeErr(w, r, err)
			return
		}
		if a.Log != nil {
			a.Log.Error("host volume export stream failed", "cluster", c.ID, "node", nodeID, "volume", volName, "err", err)
		}
		panic(http.ErrAbortHandler)
	}
}

func (a *API) hostVolumeImport(w http.ResponseWriter, r *http.Request) {
	c, ok := a.nomadCluster(w, r)
	if !ok {
		return
	}
	nodeID := chi.URLParam(r, "node_id")
	volName := chi.URLParam(r, "name")
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))

	if strings.HasPrefix(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, volume.MaxUploadBytes+(2<<20))
		mr, err := r.MultipartReader()
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_argument", "无法解析 multipart/form-data 请求")
			return
		}
		var (
			in              volume.HostVolumeImportInput
			currentPassword string
		)
		for {
			part, err := mr.NextPart()
			if err == io.EOF {
				writeError(w, http.StatusBadRequest, "invalid_argument", "缺少上传文件 file 字段")
				return
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					writeError(w, http.StatusRequestEntityTooLarge, "archive_too_large", "上传归档体积超过上限（10 GiB）")
					return
				}
				writeError(w, http.StatusBadRequest, "invalid_argument", "上传内容无法解析")
				return
			}
			switch part.FormName() {
			case "mode":
				b, _ := io.ReadAll(io.LimitReader(part, 64))
				in.Mode = strings.TrimSpace(string(b))
			case "create_dir":
				b, _ := io.ReadAll(io.LimitReader(part, 32))
				in.CreateDir = parseBoolFormField(string(b))
			case "allow_unverified_allocs":
				b, _ := io.ReadAll(io.LimitReader(part, 32))
				in.AllowUnverifiedAllocs = parseBoolFormField(string(b))
			case "passphrase":
				b, _ := io.ReadAll(io.LimitReader(part, 1024))
				in.Passphrase = string(b)
			case "current_password":
				b, _ := io.ReadAll(io.LimitReader(part, 1024))
				currentPassword = string(b)
			case "file":
				needPass, checkErr := a.Volumes.HostVolumeImportRequiresPassword(r.Context(), c.ID, nodeID, volName, in.Mode)
				if checkErr != nil {
					a.writeVolumeErr(w, r, checkErr)
					return
				}
				if needPass || currentPassword != "" {
					if !a.verifyPassword(w, r, currentPassword) {
						return
					}
					in.PasswordVerified = true
				}
				release, ok := a.acquireVolumeTransfer(nodeID)
				if !ok {
					writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
					return
				}
				handedOff := false
				defer func() {
					if !handedOff {
						release()
					}
				}()
				in.OnCleanup = release
				task, impErr := a.Volumes.ImportHostVolume(r.Context(), a.actor(r), c.ID, nodeID, volName, in, part)
				if impErr != nil {
					var maxErr *http.MaxBytesError
					if errors.As(impErr, &maxErr) {
						writeError(w, http.StatusRequestEntityTooLarge, "archive_too_large", "上传归档体积超过上限（10 GiB）")
						return
					}
					a.writeVolumeErr(w, r, impErr)
					return
				}
				handedOff = true
				taskResponse(w, task)
				return
			}
		}
	}

	var body struct {
		volume.HostVolumeImportInput
		CurrentPassword string `json:"current_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.LocalPath) == "" {
		writeError(w, http.StatusBadRequest, "invalid_argument", "请指定节点本地归档路径或通过表单上传归档文件")
		return
	}
	needPass, err := a.Volumes.HostVolumeImportRequiresPassword(r.Context(), c.ID, nodeID, volName, body.Mode)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	if needPass || body.CurrentPassword != "" {
		if !a.verifyPassword(w, r, body.CurrentPassword) {
			return
		}
		body.HostVolumeImportInput.PasswordVerified = true
	}
	release, ok := a.acquireVolumeTransfer(nodeID)
	if !ok {
		writeError(w, http.StatusTooManyRequests, "transfer_limit", "当前宿主机或系统卷传输并发已达上限，请稍后重试")
		return
	}
	handedOff := false
	defer func() {
		if !handedOff {
			release()
		}
	}()
	body.HostVolumeImportInput.OnCleanup = release
	task, err := a.Volumes.ImportHostVolume(r.Context(), a.actor(r), c.ID, nodeID, volName, body.HostVolumeImportInput, nil)
	if err != nil {
		a.writeVolumeErr(w, r, err)
		return
	}
	handedOff = true
	taskResponse(w, task)
}

// mountVolumeTransfer registers the volume transfer routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountVolumeTransfer(session, admin chi.Router) {
	session.Get("/clusters/{id}/nodes/{node_id}/host-volumes", a.inspectNodeHostVolumes)
	admin.Post("/nodes/{id}/docker/volumes/{name}/export-ticket", a.dockerVolumeExportTicket)
	admin.Post("/nodes/{id}/docker/volumes/{name}/export", a.dockerVolumeExport)
	admin.Post("/nodes/{id}/docker/volumes/import", a.dockerVolumeImport)
	admin.Get("/nodes/{id}/fs/browse", a.browseNodeFS)
	admin.Post("/clusters/{id}/nodes/{node_id}/host-volumes/{name}/export-ticket", a.hostVolumeExportTicket)
	admin.Post("/clusters/{id}/nodes/{node_id}/host-volumes/{name}/export", a.hostVolumeExport)
	admin.Post("/clusters/{id}/nodes/{node_id}/host-volumes/{name}/import", a.hostVolumeImport)
}
