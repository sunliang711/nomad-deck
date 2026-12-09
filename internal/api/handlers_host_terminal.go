package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"

	"nomad-deck/internal/auth"
	"nomad-deck/internal/db"
)

// hostTerminalTicket issues a one-time WebSocket ticket for a managed host.
func (a *API) hostTerminalTicket(w http.ResponseWriter, r *http.Request) {
	p := principalFrom(r.Context())
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		CurrentPassword string `json:"current_password"`
	}
	if r.Body != nil && !decodeJSONBody(w, r, &req, true) {
		return
	}
	if err := a.Auth.VerifyHostTerminalPassword(r.Context(), p, req.CurrentPassword); err != nil {
		a.writeErr(w, r, err)
		return
	}
	ticket, err := a.Workbench.IssueHostTicket(r.Context(), p.Session.ID, p.Admin.ID, chi.URLParam(r, "id"))
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ticket": ticket.ID, "expires_at": ticket.ExpiresAt})
}

// hostTerminal upgrades an authenticated, same-origin host terminal request.
func (a *API) hostTerminal(w http.ResponseWriter, r *http.Request) {
	p := principalFrom(r.Context())
	if !p.IsAdmin() {
		a.writeErr(w, r, auth.ErrForbidden)
		return
	}
	if !a.originAllowed(r.Header.Get("Origin")) {
		writeError(w, http.StatusForbidden, "origin_rejected", "终端连接的来源不受信任")
		return
	}
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	node, err := db.GetNode(ctx, a.DB.Reader, id)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "主机不存在")
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}

	revoked, unsubscribe := a.Auth.Revocations.Subscribe(p.Session.ID)
	defer unsubscribe()
	// Recheck after subscribing so a concurrent logout cannot be missed.
	session, err := db.GetSession(ctx, a.DB.Reader, p.Session.ID)
	if errors.Is(err, db.ErrNotFound) || (err == nil && !session.ExpiresAt.After(a.DB.Now())) {
		a.writeErr(w, r, auth.ErrUnauthenticated)
		return
	}
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	if err := a.Auth.RequireHostTerminalVerification(ctx, session); err != nil {
		a.writeErr(w, r, err)
		return
	}
	ticket, err := a.Workbench.RedeemHostTicket(r.URL.Query().Get("ticket"), p.Session.ID, p.Admin.ID, id)
	if err != nil {
		a.writeErr(w, r, err)
		return
	}
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool {
		return a.originAllowed(r.Header.Get("Origin"))
	}, ReadBufferSize: 16 << 10, WriteBufferSize: 16 << 10}
	browser, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		a.Workbench.ReleaseTerminal(p.Session.ID)
		return
	}
	terminalCtx, cancel := context.WithDeadline(ctx, session.ExpiresAt)
	defer cancel()
	a.Workbench.RelayHost(terminalCtx, a.actor(r), ticket, node, browser, revoked, a.Hosts.DialTerminal)
}

// mountHostTerminal registers the host terminal routes: session routes need a signed-in
// user, admin routes an administrator.
func (a *API) mountHostTerminal(_, admin chi.Router) {
	admin.Post("/nodes/{id}/terminal-ticket", a.hostTerminalTicket)
	admin.Get("/nodes/{id}/terminal", a.hostTerminal)
}
