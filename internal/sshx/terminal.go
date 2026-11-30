package sshx

import (
	"io"

	"golang.org/x/crypto/ssh"
)

// Terminal is an interactive SSH shell with a remote pseudo-terminal.
type Terminal struct {
	session *ssh.Session
	stdin   io.Writer
}

// StartTerminal runs the account's login shell using the browser's terminal size.
func (c *Client) StartTerminal(rows, cols int, output io.Writer) (*Terminal, error) {
	session, err := c.ssh.NewSession()
	if err != nil {
		return nil, err
	}
	stdin, err := session.StdinPipe()
	if err == nil {
		session.Stdout, session.Stderr = output, output
		err = session.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{ssh.ECHO: 1})
	}
	if err == nil {
		err = session.Shell()
	}
	if err != nil {
		_ = session.Close()
		return nil, err
	}
	return &Terminal{session: session, stdin: stdin}, nil
}

// Write sends unmodified terminal input, including control characters.
func (t *Terminal) Write(p []byte) (int, error) { return t.stdin.Write(p) }

// Resize updates the dimensions of the remote pseudo-terminal.
func (t *Terminal) Resize(rows, cols int) error { return t.session.WindowChange(rows, cols) }

// Wait waits for the shell to exit and for its remaining output to be copied.
func (t *Terminal) Wait() error { return t.session.Wait() }
