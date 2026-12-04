# Clearance

Clearance is an identity-anchored clearinghouse and autonomous agent swarm firewall built on Concordium Protocol 10. It binds cross-chain delegated sub-agents on Base (`evm-secp256k1`) and Solana (`solana-ed25519`) to verified Concordium principal accounts, enforces pre-ZK merchant domain validation and zero-PII Web3ID eligibility proofs, sponsors transaction fees so operators spend zero gas, settles orders across dual payment rails, blocks Sybil review farms, and exports signed EU AI Act Article 12 compliance dossiers.

## Architecture

```mermaid
flowchart LR
  swarm["Sub-Agent Swarm (Base / Solana)"] --> gw["x402 Gateway"]
  gw --> ver["Domain & Web3ID Verifier"]
  ver --> sponsor["Protocol 10 Sponsor"]
  sponsor --> rails["Dual Settlement Rails (CIS-2 Escrow / PLT Direct)"]
  rails --> contracts["Smart Contracts (Concordium Wasm)"]
  contracts --> dossier["Article 12 Dossier (RFC 8785 + PDF)"]
```

Key capabilities:

- **Cross-chain delegation and kill switch**: Cryptographically verified CIS-8 canonical key binding (`CIS-8/v1/canonical` via `POST /api/v1/swarm/cis8/sign-demo` and `POST /api/v1/swarm/agents`) with 3-step sequential Concordium finality hashes (`cis8TxHash`, `cis8004TxHash`, `policyTxHash`) for up to 2,000 sub-agents per principal, live freeze/resume and cap editing via `PATCH /api/v1/swarm/agents/:id`, and an O(1) epoch-bump kill switch (`clearance_swarm_registry.revoke_all_swarm`).
- **Autonomous x402 buyer SDK**: `ClearanceAgentClient` in `@clearance/sdk` automates HTTP `402` challenge discovery, origin manifest verification, standing-session settlement (`SETTLED`, `HUMAN_CONSENT_REQUIRED`, or `BLOCKED`), and verified buyer feedback submission, demonstrated end-to-end by `pnpm demo:agent` (`scripts/run-agent-demo.ts`).
- **Pre-ZK merchant domain verification**: `WellKnownDomainVerifier` checks `/.well-known/concordium-domain.json` origin equality, Ed25519 account-key signatures, hosted agent-card SHA-256 hashes, and private/link-local SSRF rules before transmitting any proof or funds.
- **Zero-PII Web3ID eligibility and tiered consent**: Predicate-only `AttributeInRange` (18+ age) and `AttributeInSet` (jurisdiction) proofs under the UK Online Safety Act 2023 (`£18 million or 10% of qualifying worldwide revenue`). Requests containing `RevealAttribute` are rejected for autonomous checkout. Orders `<= €50.00` auto-settle via standing session; orders `> €50.00` pause with HTTP `402 HUMAN_CONSENT_REQUIRED` for on-chain principal co-sign.
- **Protocol 10 gas sponsorship**: Co-signs allowlisted `updateContract` and `tokenUpdate` transactions with `<= 60s` expiry (35s default), 30 tx/hr rate limiting, and a 5.00 CCD daily gas cap per sender.
- **Dual settlement rails and SLA timeout reaper**: `Cis2EscrowRail` provides commit-reveal SLA escrow with permissionless timeout refunds for CIS-2 `tEURQ` and native `CCD`, paired with `SlaWatcher` (`/api/v1/escrow/reap-expired` and `/api/v1/escrow/watcher`) for automated expired-order reclamation; `PltDirectRail` handles direct account-to-account Protocol-Level Token (`EURQ`) transfers with memo binding.
- **Two-tier Sybil defense**: Deduplicates merchant feedback by `(seller_badge_id, buyer_principal)` across delegated sub-agents and by `(seller_badge_id, identity_nullifier)` across sibling accounts using HMAC-SHA256 + Ed25519 attestations with immediate `Buffer.fill(0)` memory zeroization.
- **Corporate LEI credentials, compliance, and transactional outbox**: W3C `CorporateLeiCredential` issuance and Ed25519 verification (`/api/v1/lei/issue`, `/api/v1/lei/verify`), PostgreSQL 18 `FORCE ROW LEVEL SECURITY` across 14 tables in the `cl` schema (`001_clearance_schema.sql` and `002_operational_outbox_and_lei.sql`), transactional webhook outbox receipts (`/api/v1/webhooks/outbox`), and Ed25519-signed RFC 8785 JSON + PDF dossiers for EU AI Act Article 12 (`Regulation (EU) 2024/1689`) with a judicial Privacy Guardian escalation packet.

## Workspace Layout

| Path | Package / Artifact | Description |
| --- | --- | --- |
| `contracts/` | `clearance-swarm-registry`, `clearance-cis2-teurq`, `clearance-escrow`, `clearance-reputation` | Four Rust smart contracts targeting `wasm32-unknown-unknown` (`concordium-std` 11.0, `concordium-cis2` 7.0) and `deploy/init_params/*.json` files. |
| `packages/sdk` | `@clearance/sdk` | Shared TypeScript library: `ClearanceAgentClient`, `CorporateLeiIssuer` / ISO 17442 validator, RFC 8785 JCS canonicalizer, CIS-8 signing/verification, registry client with gRPC fallback, domain verifier, Web3ID verifier, consent router, sponsor service, settlement lock provider, nullifier service, and dossier exporter. |
| `apps/api` | `@clearance/api` | Fastify 5 API server exposing x402 checkout, verified CIS-8 swarm delegation, `SlaWatcher` escrow timeout reaper, W3C `CorporateLeiCredential` routes, reputation, red-team scenarios, compliance export, transactional webhook outbox (`/api/v1/webhooks/outbox`), SSE stream (`/api/v1/events/stream`), and PostgreSQL 18 migrations `001_clearance_schema.sql` and `002_operational_outbox_and_lei.sql`. |
| `apps/web` | `@clearance/web` | React 19, Vite 6, Base UI, and Tailwind CSS v4 operator console covering `/onboarding` (Concordium Browser Wallet detection + W3C LEI credential preview), `/command` (signed CIS-8 delegation), `/escrow` (batch expired-escrow reaper), `/reputation`, `/red-team`, and `/compliance` (webhook outbox telemetry). |
| `infra/` | `compose.yaml` | Local Docker Compose definition for PostgreSQL 18 (`postgres:18-alpine`) and Redis 7 (`redis:7-alpine`). |
| `tests/` | Vitest + Playwright | End-to-end integration (`tests/integration/`), adversarial security (`tests/security/`), and browser UI/WCAG 2.2 AA (`tests/e2e/console.spec.ts`) test suites. |
| `scripts/` | `run-agent-demo.ts`, `build-contracts.ps1` | Standalone `ClearanceAgentClient` CLI workflow (`pnpm demo:agent`) and PowerShell helper for compiling `.wasm` / `.wasm.v1` contract artifacts. |

## Prerequisites

- **Rust** (2021 edition) with the WebAssembly target installed:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```
- **Node.js 22+** (`>=22.0.0`)
- **pnpm** (`pnpm@11.8.0`)
- **Optional — Docker / Docker Compose**: Required only if you want local PostgreSQL 18 and Redis 7 instead of the default standalone in-memory store.
- **Optional — `cargo-concordium` and `concordium-client`**: Required for packaging `.wasm.v1` modules and deploying to Concordium Testnet.
- **Optional (Windows) — Visual Studio C++ Build Tools**: Required for native `msvc` host execution of `cargo test --workspace`. Without MSVC `link.exe`, contracts can still be checked and compiled to Wasm with the `stable-x86_64-pc-windows-gnu` toolchain via `scripts/build-contracts.ps1`.

## Quickstart

1. Create a local environment file from the template:
   ```bash
   cp .env.example .env
   ```
   On Windows PowerShell:
   ```powershell
   Copy-Item .env.example .env
   ```

2. Install dependencies and build all workspace packages:
   ```bash
   pnpm install
   pnpm build
   ```

3. *(Optional)* Start local PostgreSQL 18 and Redis 7:
   ```bash
   docker compose -f infra/compose.yaml up -d
   ```
   PostgreSQL initializes `apps/api/migrations/001_clearance_schema.sql` and `apps/api/migrations/002_operational_outbox_and_lei.sql` in lexical order on first boot. To mirror API audit events into PostgreSQL, set `USE_POSTGRES=true` alongside `DATABASE_URL` in your environment.

4. Start the Fastify API server and web console in separate terminals:
   ```bash
   pnpm dev:api
   pnpm dev:web
   ```

5. Open `http://127.0.0.1:5173` in a browser. By default `CLEARANCE_OFFLINE_MODE=true` runs against the deterministic local chain simulator with seeded principals, sub-agents, merchants, and escrow orders.

## Local Ports

| Service | Host Binding | Container Port | Notes |
| --- | --- | --- | --- |
| Web Console (`@clearance/web`) | `127.0.0.1:5173` | — | Vite dev server and preview |
| Fastify API (`@clearance/api`) | `127.0.0.1:8001` | — | REST API, x402 gateway, `.well-known`, SSE |
| PostgreSQL 18 | `127.0.0.1:55001` | `5432` | `postgres:18-alpine`, database `clearance`, schema `cl` |
| Redis 7 | `127.0.0.1:10179` | `6379` | `redis:7-alpine`, in-memory (`--save "" --appendonly no`) |

## Verification Commands

```bash
# Type-check all TypeScript workspaces
pnpm typecheck

# Build @clearance/sdk, @clearance/api, and @clearance/web
pnpm build

# Run all Vitest suites (unit, api, integration, security)
pnpm test

# Run the standalone autonomous x402 buyer CLI workflow against an ephemeral API server
pnpm demo:agent

# Run Playwright E2E and WCAG 2.2 AA accessibility tests
pnpm test:e2e

# Compile all four Concordium smart contracts to WebAssembly
cargo build --workspace --target wasm32-unknown-unknown --release
```

Additional root scripts defined in `package.json`:

- `pnpm demo:agent` — Boots Fastify on `127.0.0.1:0` and runs `ClearanceAgentClient` across autonomous `€15.00 tEURQ` settlement, `acme-data-verify.io` phishing rejection (`403 DOMAIN_IDENTITY_MISMATCH`), `€500.00 tEURQ` human co-sign + SHA-256 reveal, verified buyer feedback, and Article 12 dossier verification
- `pnpm test:unit` — SDK unit tests (`packages/sdk/test`)
- `pnpm test:api` — API route tests (`apps/api/test`)
- `pnpm test:integration` — Cross-package and compiled Wasm export checks (`tests/integration`)
- `pnpm test:security` — Adversarial security suite (`tests/security`)
- `pnpm contracts:check` — `cargo check --workspace --tests`
- `pnpm contracts:test` — `cargo test --workspace` (requires a native C/C++ linker on Windows)
- `pnpm contracts:wasm` — `cargo build --workspace --target wasm32-unknown-unknown --release`

## Documentation

- [Architecture Reference](docs/architecture.md) — Smart contract entrypoints, CIS-8 delegation, pre-ZK domain verification, Web3ID proofs, Protocol 10 sponsor guardrails, dual settlement rails, Sybil defense, PostgreSQL 18 RLS, and Article 12 dossier specification.
- [Testnet Deployment Guide](docs/testnet-deployment.md) — Building `.wasm.v1` modules, deploying and initializing against `grpc.testnet.concordium.com:20000`, updating `.env`, and verifying readiness endpoints.

## License

Apache-2.0
