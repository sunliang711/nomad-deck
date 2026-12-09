# NomadDeck

NomadDeck is a self-hosted management platform for HashiCorp infrastructure. It ships as a single Go binary with an embedded React web console for managing hosts, operating Vault PKI and secrets, administering Nomad clusters and workloads, and handling control plane availability, backups, migration, and self-updates.

## Key Features

- **Infrastructure Management (Hosts / SSH Keys)**: Connect Linux hosts using native Ed25519 SSH keys, inspect nodes and system service status, and install and manage container runtimes and networking components (Docker / Containerd / CNI).
- **Vault Cluster Management**: Download Vault binaries, verify SHA-256 checksums, and initialize clusters. Manage Auto-Unseal, controlled seal/unseal and leader step-down operations, Raft snapshots, PKI engine setup, AppRole, KV v2, and tokens.
- **Nomad Clusters and Workbench**: Deploy and manage the full Server/Client lifecycle, scale clusters, configure gossip encryption, renew mTLS certificates automatically, and integrate Vault Workload Identity. Built-in tools cover jobs, allocation log streaming, interactive WebSocket terminals, volumes, and ACLs.
- **Security and High Availability**: Configure control plane outbound proxies with sensitive value masking and connectivity tests; schedule health checks, certificate maintenance, and backups with cron; export encrypted data and import migration bundles; automate disaster recovery snapshots to Local / SFTP / S3 storage; review audit logs; and self-update through GitHub Releases with Ed25519 signature verification and two layers of rollback protection.
- **Single-Binary Deployment**: React 18 + Vite build assets are bundled directly into a single static Go executable using `go:embed`, with no external runtime dependencies.

## Quick Install (Linux with systemd, Recommended)

The control plane runs under the unprivileged system user `nomad-deck` in `/opt/nomad-deck-control`. The installer downloads the binary for your architecture from GitHub Releases, verifies its SHA-256 checksum, and installs and configures `nomad-deck.service` and the automatic rollback service, `nomad-deck-rollback.service`:

```bash
# Install the latest version
curl -fsSL https://raw.githubusercontent.com/sunliang711/nomad-deck/main/scripts/install.sh | sudo bash
```

```bash
# Install a specific version
curl -fsSL https://raw.githubusercontent.com/sunliang711/nomad-deck/main/scripts/install.sh | sudo bash -s -- --version v0.1.0
```

```bash
# Uninstall the service (preserves the etc and data directories under /opt/nomad-deck-control)
curl -fsSL https://raw.githubusercontent.com/sunliang711/nomad-deck/main/scripts/install.sh | sudo bash -s -- --uninstall

# Completely uninstall the service and remove all configuration, data, and the nomad-deck system user (irreversible; Nomad/Vault clusters running on managed hosts are unaffected)
curl -fsSL https://raw.githubusercontent.com/sunliang711/nomad-deck/main/scripts/install.sh | sudo bash -s -- --uninstall --purge
```

Common management commands after installation:

```bash
# View the setup_token generated on first startup for administrator initialization
sudo journalctl -u nomad-deck -n 50 --no-pager

# Check service status and restart the service
sudo systemctl status nomad-deck
sudo systemctl restart nomad-deck
```

If an older installation encounters `start-limit-hit` after repeated normal restarts, use the current project installer to repair the standard systemd unit and restart the service while preserving the existing binary, configuration, and data:

```bash
sudo bash scripts/install.sh --repair-service
```

Once the service is ready, its startup rate-limit counter is cleared. Exit code `75` indicates a normal restart to hand over to another version and does not trigger failure rollback. Failures before readiness remain protected by startup rate limiting and automatic rollback.

Default directory layout:

- Binary symlink: `/opt/nomad-deck-control/bin/nomad-deck` (points to `bin/versions/nomad-deck-<version>`)
- Configuration file: `/opt/nomad-deck-control/etc/nomad-deck.toml` (automatically preserved during upgrades)
- Data directory: `/opt/nomad-deck-control/data`

## Build from Source

Requirements: Go 1.26+ and Node.js 22+.

```bash
# Build the frontend and the Go binary (output: bin/nomad-deck)
make build

# Build each component separately
make web
make build-go
```

## GitHub Release Signing Setup

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds a release when a `v*` tag is pushed. It signs `SHA256SUMS` with Ed25519 and embeds the public key in the binary to verify signatures during control plane self-updates.

Before your first release, generate a key pair locally and configure it in your GitHub repository under **Settings → Secrets and variables → Actions**:

```bash
go run ./scripts/sign-release -keygen
```

- Add `RELEASE_PUBLIC_KEY` under **Variables**.
- Add `RELEASE_SIGNING_PRIVATE_KEY` under **Secrets**.

## Running and Configuration

```bash
# Start the control plane (listens on 0.0.0.0:8555 by default; generates a self-signed TLS certificate on first startup)
./bin/nomad-deck serve

# Specify a configuration file or override settings with command-line flags
./bin/nomad-deck serve --config /opt/nomad-deck-control/etc/nomad-deck.toml
```

Common operational subcommands:

```bash
./bin/nomad-deck version
./bin/nomad-deck admin reset-password --username <name>
./bin/nomad-deck offline-backup decrypt <backup-file>
./bin/nomad-deck rollback --check
./bin/nomad-deck rollback --auto
```

See [deploy/nomad-deck.toml.example](deploy/nomad-deck.toml.example) for a sample configuration, and [deploy/nomad-deck.service](deploy/nomad-deck.service) and [deploy/nomad-deck-rollback.service](deploy/nomad-deck-rollback.service) for the systemd service units.

## Docker Deployment

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

Container mode automatically sets the `NOMAD_DECK_CONTAINER=1` environment variable and persists data in `/data` by default.

## Development and Testing

```bash
# Start the frontend development server (proxies API and WebSocket requests to https://127.0.0.1:8555)
cd web && npm run dev

# Run backend unit tests and static checks
make vet
make test

# Run linters (golangci-lint must be installed, e.g. brew install golangci-lint)
make lint

# Run every check that CI runs: go vet, golangci-lint, race tests,
# frontend typecheck, ESLint and frontend unit tests
make check
```

CI runs the same checks on every push to `main` and `dev` and on every pull request.

- The API route table (method, path, access level and handler of every route) is pinned in `internal/api/testdata/routes.golden`. After an intentional API change, regenerate it with `go test ./internal/api -run TestRouteTable -update-routes`.
- `npm run lint` allows at most the current number of ESLint warnings. When a change removes warnings, lower `--max-warnings` in `web/package.json` to the new count.
