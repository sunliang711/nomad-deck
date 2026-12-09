package api

import (
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

var updateRoutes = flag.Bool("update-routes", false, "rewrite testdata/routes.golden from the current router")

// routeGuards are the access-control middlewares a route's entry records.
// Other middlewares (logging, headers, origin checks) apply to every API route
// and are left out so the snapshot stays focused on who may call what.
var routeGuards = map[string]string{
	"requireSession": "session",
	"requireAdmin":   "admin",
}

// funcName returns the short name of fn. Closures are reported under the
// function that creates them (e.g. a handler factory), because the compiler's
// closure numbering (func1, func1.2, ...) differs between build modes.
func funcName(fn any) string {
	name := runtime.FuncForPC(reflect.ValueOf(fn).Pointer()).Name()
	name = strings.TrimSuffix(name, "-fm")
	parts := strings.Split(name, ".")
	for len(parts) > 1 {
		last := parts[len(parts)-1]
		if strings.HasPrefix(last, "func") || strings.Trim(last, "0123456789") == "" {
			parts = parts[:len(parts)-1]
			continue
		}
		break
	}
	return parts[len(parts)-1]
}

func routeTable(t *testing.T) string {
	t.Helper()
	router, ok := (&API{}).Handler().(chi.Routes)
	if !ok {
		t.Fatal("API handler is not a chi router")
	}
	var lines []string
	err := chi.Walk(router, func(method, route string, handler http.Handler, middlewares ...func(http.Handler) http.Handler) error {
		var guards []string
		for _, mw := range middlewares {
			if g, ok := routeGuards[funcName(mw)]; ok {
				guards = append(guards, g)
			}
		}
		access := "public"
		if len(guards) > 0 {
			access = strings.Join(guards, "+")
		}
		target := "-"
		if hf, ok := handler.(http.HandlerFunc); ok {
			target = funcName(hf)
		}
		lines = append(lines, fmt.Sprintf("%-6s %-72s %-14s %s", method, route, access, target))
		return nil
	})
	if err != nil {
		t.Fatalf("walk routes: %v", err)
	}
	sort.Strings(lines)
	return strings.Join(lines, "\n") + "\n"
}

// TestRouteTable pins every API route together with its access level and
// handler. A refactor that moves routes between files or groups must leave
// this table unchanged; an intentional API change regenerates it with
//
//	go test ./internal/api -run TestRouteTable -update-routes
func TestRouteTable(t *testing.T) {
	got := routeTable(t)
	golden := filepath.Join("testdata", "routes.golden")
	if *updateRoutes {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(golden, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatalf("read %s: %v (run with -update-routes to create it)", golden, err)
	}
	if got == string(want) {
		return
	}
	wantSet := map[string]bool{}
	for _, l := range strings.Split(strings.TrimSpace(string(want)), "\n") {
		wantSet[l] = true
	}
	gotSet := map[string]bool{}
	for _, l := range strings.Split(strings.TrimSpace(got), "\n") {
		gotSet[l] = true
	}
	var diff []string
	for l := range wantSet {
		if !gotSet[l] {
			diff = append(diff, "- "+l)
		}
	}
	for l := range gotSet {
		if !wantSet[l] {
			diff = append(diff, "+ "+l)
		}
	}
	sort.Strings(diff)
	t.Fatalf("API route table changed (- golden, + current); if intended, rerun with -update-routes:\n%s", strings.Join(diff, "\n"))
}
