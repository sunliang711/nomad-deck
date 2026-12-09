package cronjobs

import (
	"fmt"

	"nomad-deck/internal/auth"
)

func badRequest(format string, args ...any) error {
	return &auth.Error{Status: 400, Code: "invalid_argument", Message: fmt.Sprintf(format, args...)}
}
