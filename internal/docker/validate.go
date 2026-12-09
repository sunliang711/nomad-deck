package docker

import (
	"regexp"

	"nomad-deck/internal/cluster"
	"nomad-deck/internal/netx"
)

var (
	badRequest = cluster.BadRequest
	reHostPath = regexp.MustCompile(`^/[A-Za-z0-9._/@+-]*$`)
)

// validateProxySetting checks a pull proxy and reports problems as bad
// requests.
func validateProxySetting(p *PullProxy, label string) error {
	err := netx.ValidateProxySetting(p, label)
	if msg, ok := netx.ProxyValidationMessage(err); ok {
		return badRequest("%s", msg)
	}
	return err
}
