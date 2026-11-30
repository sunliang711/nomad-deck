package workbench

import (
	"testing"
	"time"
)

// TestHostTerminalTicketBinding covers target, terminal type, and expiration checks.
func TestHostTerminalTicketBinding(t *testing.T) {
	for _, tc := range []struct {
		name   string
		ticket Ticket
		redeem func(*Service, string) error
	}{
		{"different node", Ticket{NodeID: "one"}, func(s *Service, id string) error {
			_, err := s.RedeemHostTicket(id, "session", "admin", "two")
			return err
		}},
		{"allocation ticket used at host", Ticket{ClusterID: "cluster", AllocID: "allocation"}, func(s *Service, id string) error {
			_, err := s.RedeemHostTicket(id, "session", "admin", "one")
			return err
		}},
		{"host ticket used at allocation", Ticket{NodeID: "one"}, func(s *Service, id string) error {
			_, err := s.RedeemTicket(id, "session", "admin", "cluster", "allocation")
			return err
		}},
		{"expired", Ticket{NodeID: "one"}, func(s *Service, id string) error {
			s.execs().tickets[id].ExpiresAt = time.Now().Add(-time.Second)
			_, err := s.RedeemHostTicket(id, "session", "admin", "one")
			return err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := &Service{}
			tc.ticket.SessionID, tc.ticket.AdminID = "session", "admin"
			ticket, err := service.issueTerminalTicket(&tc.ticket)
			if err != nil {
				t.Fatal(err)
			}
			if err := tc.redeem(service, ticket.ID); code(err) != "ticket_invalid" {
				t.Fatalf("expected invalid ticket, got %v", err)
			}
		})
	}
}
