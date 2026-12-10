# Concordium Testnet Deployment Guide

## Public Treasury pilot

The repository root `render.yaml` defines a single Node web service for the built console and the live Testnet API. In Render, create a Blueprint from the repository branch containing that file. The blueprint uses the deployed tEURQ contract at `13358,0` and requires a user wallet signature for top-ups.

After Render provides a URL, check `/health/live`, `/health/ready`, and `/treasury`. Open Treasury with a funded Concordium Testnet wallet, approve a top-up, and compare its finalized receipt with the CCDScan link. Then add `clearance.cv` to the service's custom domains and apply the records Render provides at ola.cv. Verify HTTPS and repeat the wallet check from the custom domain.

Run `node scripts/smoke-treasury-pilot.mjs https://<render-service-host>` from the pilot branch after deployment. The command checks the public page, verifies live Testnet readiness, and matches the recorded 1 tEURQ mint. Repeat it with `https://clearance.cv` after DNS and TLS are active.

The pilot exposes Treasury chain capabilities. The remaining settlement and hosted agent deployment is tracked separately in the migration plan.

For authenticated wallet operations, apply the migrations in `apps/api/migrations/` in order from `001_clearance_schema.sql` through `010_live_operations_portal.sql`. Set `USE_POSTGRES=true`, `DATABASE_URL` for the live API role, and `CLEARANCE_WALLET_ORIGIN` to the exact origin. To enable signed Article 12 compliance dossier exports and automated SLA timeout refund relayer execution, also configure `CLEARANCE_DOSSIER_SIGNING_KEY_PEM`, `CLEARANCE_OPERATOR_ACCOUNT`, and `CLEARANCE_OPERATOR_SIGNING_KEY_HEX` as environment secrets. The API issues a 90-second challenge at `POST /api/v1/wallet/challenge` and exchanges a valid wallet signature at `POST /api/v1/wallet/session` for a 15-minute token.

## Hosted Protocol 10 fee sponsorship

On the Render Testnet service, set `CONCORDIUM_SPONSOR_ACCOUNT` to a funded Testnet account and `CONCORDIUM_SPONSOR_PRIVATE_KEY` to its 64-hex Ed25519 signing key. Set both as Render environment variables. The sponsor must be separate from the hosted operator. The Testnet seller can sponsor the operator's contract calls and pay directly for the seller's own calls. Hosted actions use the configured account only after testing its signature against the current on-chain credentials. Inspect `feePayerAccount` and `sponsorFeeMicroCcd` from `GET /api/v1/chain/tx/:txHash` after finalization.

The service deploys from GitHub `main` while `CLEARANCE_NETWORK=testnet`. On an existing Render service, set the linked branch in Settings and add the two sponsor variables in Environment. Render requires values to be entered separately from a Blueprint's `sync: false` declarations.

## Register a Testnet agent key and badge

The registry API requires the wallet settings above and both module pins. The current Concordium Testnet instances are:

| Environment variables | Verified Testnet value |
| --- | --- |
| `CIS8_CONTRACT_INDEX` | `12801` |
| `CIS8_MODULE_REFERENCE` | `3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd` |
| `CIS8004_CONTRACT_INDEX` | `12802` |
| `CIS8004_MODULE_REFERENCE` | `0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb` |

For a local smoke run, start the live API at `http://127.0.0.1:18001` with `CLEARANCE_WALLET_ORIGIN` set to that origin. The CLI reads its funded Testnet operator credentials from a private env file and saves the new agent key and idempotency key in the supplied state file. Keep both files outside the release branch. The API receives only signed proof and transaction data. It saves the signed transaction and reserves the wallet nonce before broadcasting.

```powershell
$operatorFile = (Resolve-Path .env.testnet-operator).Path
$stateDir = Join-Path $env:LOCALAPPDATA 'Clearance\registry-testnet'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/register-testnet-agent.ts base base-demo (Join-Path $stateDir 'base-demo.json') --broadcast
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/register-testnet-agent.ts solana solana-demo (Join-Path $stateDir 'solana-demo.json') --broadcast
```

Retry with the same alias and state file after an interruption. The API checks the recorded hash before attempting to send, and it only prepares the badge after checking `CIS-8.ownerOfKey` at the finalized registration block. After the badge transaction, it checks `CIS-8004.agentByExternalReference` and records the returned token ID. This registers the external identities on Concordium Testnet. Native Base and Solana transactions, agent card publication, and swarm delegation are separate steps.

This guide covers compiling the four Clearance smart contracts, deploying and initializing them on Concordium Testnet (`grpc.testnet.concordium.com:20000`), configuring `.env` for live mode, and verifying API readiness.

## Deploy settlement modules with the funded Testnet operator

From the repository root, build the packaged Wasm and schemas. Use the same private state directory for the fee estimate, the broadcast and any resume. The CLI checks Testnet genesis, available test CCD and a 650 test CCD ceiling per module. It writes the signed deployment before submission and looks up that transaction on resume.

```powershell
./scripts/build-contracts.ps1
$operatorFile = (Resolve-Path .env.testnet-operator).Path
$stateDir = Join-Path $env:LOCALAPPDATA 'Clearance\settlement-testnet-deploy'
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/deploy-testnet-modules.ts $stateDir --estimate
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/deploy-testnet-modules.ts $stateDir --broadcast
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/issue-testnet-operator-credential.ts $stateDir
pnpm --filter @clearance/sdk exec node "--env-file=$operatorFile" --import tsx scripts/initialize-testnet-settlement.ts $stateDir --broadcast
pnpm --filter @clearance/sdk exec node --import tsx scripts/verify-testnet-settlement.ts
```

Keep the state directory outside the repository. The operator credential uses a Clearance test issuer and a separate reputation verifier key. The initialization script checks the credential and active badge, saves the three signed initializations and the link transaction, and verifies the instance state after finality. The standalone verifier uses the public deployment manifest to match the finalized receipts and stored links without operator credentials.

The verified instance indices are `13377,0` for swarm, `13378,0` for escrow, `13379,0` for reputation and `13358,0` for tEURQ. Use these when configuring the settlement backend against this manifest.

To enable wallet-directed locks, configure live wallet sessions and PostgreSQL, then set `ESCROW_CONTRACT_INDEX=13378` and `ESCROW_MODULE_REFERENCE=6637f6d8b3b86bbe55b1bf55a37510b502d3e36326879efbfb848add810bd2ca`. The authenticated `POST /api/v1/wallet/escrow-locks` accepts typed order terms and a UUID v4 idempotency key. It returns an immutable prepared lock for the buyer's wallet to sign and submit. The receipt endpoint at `POST /api/v1/wallet/escrow-locks/:operationId/receipt` verifies the finalized hash against those terms before recording success. The x402 checkout integration still needs verified merchant and agent inputs.

## Prerequisites

- **Rust toolchain** with the Wasm target:
  ```bash
  rustup target add wasm32v1-none
  ```
- **`cargo-concordium`** (required to package `.wasm.v1` modules and `.schema.bin` schemas). Windows x64 users can download `cargo-concordium-x86_64-pc-windows-msvc.exe` from the [official 5.0.0 release](https://github.com/Concordium/concordium-smart-contract-tools/releases/tag/releases%2Fcargo-concordium%2F5.0.0), verify its SHA-256 against the release asset, rename it `cargo-concordium.exe`, and put it on `PATH`. Check the installation with `cargo concordium --version`.
- **`concordium-client`** (CLI for gRPC v2 `module deploy` and `contract init` against Testnet).
- **Funded Concordium Testnet account** imported into `concordium-client` (referred to below as `<DEPLOYER_ACCOUNT>`) with sufficient CCD for module deployment, initialization energy, and funding the Protocol 10 sponsor account.
- **Existing Testnet genesis hash**:
  ```text
  4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796
  ```

## Contract Artifacts

| Crate Path | Package Name | Contract Name | Default Index | Init Params File |
| --- | --- | --- | --- | --- |
| `contracts/swarm-registry` | `clearance-swarm-registry` | `clearance_swarm_registry` | `12850,0` | `contracts/deploy/init_params/swarm-registry.json` |
| `contracts/cis2-teurq` | `clearance-cis2-teurq` | `clearance_cis2_teurq` | `12851,0` | `contracts/deploy/init_params/cis2-teurq.json` |
| `contracts/commit-reveal-escrow` | `clearance-escrow` | `clearance_escrow` | `12852,0` | `contracts/deploy/init_params/commit-reveal-escrow.json` |
| `contracts/sybil-reputation` | `clearance-reputation` | `clearance_reputation` | `12853,0` | `contracts/deploy/init_params/sybil-reputation.json` |

## 1. Compile the Four Contracts

For a token-only deployment with cargo-concordium 5, run the build from `contracts/cis2-teurq`:

```powershell
New-Item -ItemType Directory -Force ../dist | Out-Null
cargo concordium build --out ../dist/clearance_cis2_teurq.wasm.v1 --schema-out ../dist/clearance_cis2_teurq.schema.bin
```

Use the [Concordium deploy tool](https://sctools.mainnet.concordium.software/) in Chrome with the Testnet wallet. Upload the packaged module and approve deployment. Initialize `clearance_cis2_teurq` with zero CCD and schema-shaped parameters containing the public metadata URL and `"metadata_hash": {"None":[]}` if using an unhashed test metadata file. Record the deploy and init hashes and the assigned index. An initialization already mints the initial supply to the deployer. Record a separate `faucet_mint` update to verify the top-up path.

Set `CIS2_TEURQ_CONTRACT_INDEX` and `CIS2_TEURQ_MODULE_REFERENCE` to the finalized instance and its module hash. Check `GET /api/v1/chain/teurq/<address>` before signing. In the existing Developer Workbench prepare an **Update** for that index, subindex zero, `clearance_cis2_teurq.faucet_mint`, zero CCD and parameter hex `40420f0000000000` for 1.000000 tEURQ. Submit and approve it in the Chrome Testnet wallet. Retrieve the full hash and check `GET /api/v1/chain/teurq/mint/<hash>?address=<address>&amountMinor=1000000`. Record its block, actual wallet fee, and balances at the block and its parent. Repeat the smoke run if other movements for that wallet occur in the same block and the balance delta differs from the mint.

With the verified token index and module reference configured, Treasury shows **Testnet Top-Up (+1 tEURQ)**. Connect the Chrome Testnet wallet, verify the selected wallet and contract in the prompt, and approve the update. Treasury waits for a successful finalized mint receipt, links to the transaction and refreshes that wallet's on-chain tEURQ balance. If the transaction is still pending, click Top Up again in the same tab to resume checking the saved hash. The earlier sandbox faucet routes reject writes when the deployment is configured.

### Option A: Package `.wasm.v1` Modules with `cargo-concordium` (Required for Testnet Deploy)

Run `cargo concordium build` for each crate to emit versioned modules and binary schemas under `contracts/dist/`:

```bash
mkdir -p contracts/dist

(cd contracts/swarm-registry && cargo concordium build \
  --out ../dist/clearance_swarm_registry.wasm.v1 \
  --schema-out ../dist/clearance_swarm_registry.schema.bin)

(cd contracts/cis2-teurq && cargo concordium build \
  --out ../dist/clearance_cis2_teurq.wasm.v1 \
  --schema-out ../dist/clearance_cis2_teurq.schema.bin)

(cd contracts/commit-reveal-escrow && cargo concordium build \
  --out ../dist/clearance_escrow.wasm.v1 \
  --schema-out ../dist/clearance_escrow.schema.bin)

(cd contracts/sybil-reputation && cargo concordium build \
  --out ../dist/clearance_reputation.wasm.v1 \
  --schema-out ../dist/clearance_reputation.schema.bin)
```

On Windows PowerShell, `scripts/build-contracts.ps1` runs the commands above when `cargo-concordium` is on `PATH`. It stops if the packager is missing:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-contracts.ps1
```

After packaging, run `cargo test -p clearance-escrow --test cross_contract` with the host Rust toolchain set up for native tests. The integration harness loads the packaged token, swarm, and escrow modules from `contracts/dist/`.

### Option B: Raw `wasm32-unknown-unknown` Release Build

To build raw `.wasm` binaries for local verification (`tests/integration/wasm-contracts.test.ts`):

```bash
cargo build --workspace --target wasm32-unknown-unknown --release
```

Outputs are written to `target/wasm32-unknown-unknown/release/`:

- `clearance_swarm_registry.wasm`
- `clearance_cis2_teurq.wasm`
- `clearance_escrow.wasm`
- `clearance_reputation.wasm`

Note: `*.wasm.v1` is ignored by `.gitignore` and should not be committed.

## 2. Review Initialization Parameters

The four parameter templates live in `contracts/deploy/init_params/`:

1. **`swarm-registry.json`** — Replace with your principal CIS-8004 badge ID and SHA-256 `lei_credential_hash`:
   ```json
   {
     "cis8004_badge_id": "12802:0:104",
     "lei_credential_hash": "8f4e2a1c9b7d6053412890abcdef1234567890abcdef1234567890abcdef1234"
   }
   ```

2. **`cis2-teurq.json`** — Set the token metadata URL (and optional 32-byte hex `metadata_hash`):
   ```json
   {
     "metadata_url": "https://clearance.concordium.testnet/.well-known/teurq-metadata.json",
     "metadata_hash": null
   }
   ```

3. **`commit-reveal-escrow.json`** — Update `index` values after initializing `clearance_swarm_registry` and `clearance_cis2_teurq`:
   ```json
   {
     "swarm_registry_address": { "index": 12850, "subindex": 0 },
     "teurq_token_address": { "index": 12851, "subindex": 0 }
   }
   ```

4. **`sybil-reputation.json`** — Update `escrow_contract_address.index` after initializing `clearance_escrow`, and replace the zero placeholder in `nullifier_verifier_pubkey` with the 32-byte (64-hex) Ed25519 public key used by your API's `NullifierService`:
   ```json
   {
     "escrow_contract_address": { "index": 12852, "subindex": 0 },
     "nullifier_verifier_pubkey": "0000000000000000000000000000000000000000000000000000000000000000"
   }
   ```

## 3. Deploy and Initialize on Concordium Testnet

Deploy in dependency order against `grpc.testnet.concordium.com:20000` over TLS (`--secure`). Record each returned module reference (`<MOD_REF>`) and initialized contract index.

### Step 3.1: `clearance_swarm_registry`

```bash
concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  module deploy contracts/dist/clearance_swarm_registry.wasm.v1 \
  --sender <DEPLOYER_ACCOUNT> \
  --name clearance_swarm_registry_mod

concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  contract init clearance_swarm_registry_mod \
  --contract clearance_swarm_registry \
  --schema contracts/dist/clearance_swarm_registry.schema.bin \
  --parameter-json contracts/deploy/init_params/swarm-registry.json \
  --sender <DEPLOYER_ACCOUNT> \
  --energy 30000 \
  --name clearance_swarm_registry
```

Record the output index as `<SWARM_INDEX>`.

### Step 3.2: `clearance_cis2_teurq`

```bash
concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  module deploy contracts/dist/clearance_cis2_teurq.wasm.v1 \
  --sender <DEPLOYER_ACCOUNT> \
  --name clearance_cis2_teurq_mod

concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  contract init clearance_cis2_teurq_mod \
  --contract clearance_cis2_teurq \
  --schema contracts/dist/clearance_cis2_teurq.schema.bin \
  --parameter-json contracts/deploy/init_params/cis2-teurq.json \
  --sender <DEPLOYER_ACCOUNT> \
  --energy 30000 \
  --name clearance_cis2_teurq
```

Record the output index as `<TEURQ_INDEX>`. Initialization automatically mints `10,000.00 tEURQ` (`10_000_000_000` minor units) to `<DEPLOYER_ACCOUNT>`. Additional accounts can call `clearance_cis2_teurq.faucet_mint` for up to `10,000.00 tEURQ` per call.

### Step 3.3: `clearance_escrow`

Update `contracts/deploy/init_params/commit-reveal-escrow.json` with `<SWARM_INDEX>` and `<TEURQ_INDEX>`, then run:

```bash
concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  module deploy contracts/dist/clearance_escrow.wasm.v1 \
  --sender <DEPLOYER_ACCOUNT> \
  --name clearance_escrow_mod

concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  contract init clearance_escrow_mod \
  --contract clearance_escrow \
  --schema contracts/dist/clearance_escrow.schema.bin \
  --parameter-json contracts/deploy/init_params/commit-reveal-escrow.json \
  --sender <DEPLOYER_ACCOUNT> \
  --energy 30000 \
  --name clearance_escrow
```

Record the output index as `<ESCROW_INDEX>`. Before locking CIS-2 `tEURQ` funds on-chain, each buyer principal must grant operator approval to `<ESCROW_INDEX>,0` via `clearance_cis2_teurq.updateOperator`.

### Step 3.4: `clearance_reputation`

Update `contracts/deploy/init_params/sybil-reputation.json` with `<ESCROW_INDEX>` and your real 32-byte Ed25519 `nullifier_verifier_pubkey`, then run:

```bash
concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  module deploy contracts/dist/clearance_reputation.wasm.v1 \
  --sender <DEPLOYER_ACCOUNT> \
  --name clearance_reputation_mod

concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
  contract init clearance_reputation_mod \
  --contract clearance_reputation \
  --schema contracts/dist/clearance_reputation.schema.bin \
  --parameter-json contracts/deploy/init_params/sybil-reputation.json \
  --sender <DEPLOYER_ACCOUNT> \
  --energy 30000 \
  --name clearance_reputation
```

Record the output index as `<REPUTATION_INDEX>`.

## 4. Configure `.env` for Live Testnet Mode

Copy `.env.example` to `.env` if you have not already done so, then populate the deployed contract indices, switch `CLEARANCE_OFFLINE_MODE=false`, and replace the development `CLEARANCE_NULLIFIER_PEPPER` (minimum 32 random bytes as 64 hex characters):

```dotenv
API_HOST=127.0.0.1
API_PORT=8001
WEB_PORT=5173

# Optional PostgreSQL 18 audit mirror (set USE_POSTGRES=true to enable)
USE_POSTGRES=true
DATABASE_URL=postgresql://cl_api:<STRONG_PASSWORD>@127.0.0.1:55001/clearance
REDIS_URL=redis://127.0.0.1:10179

# Live Concordium Testnet configuration
CLEARANCE_NETWORK=testnet
CLEARANCE_OFFLINE_MODE=false
CONCORDIUM_GRPC_HOST=grpc.testnet.concordium.com
CONCORDIUM_GRPC_PORT=20000
CONCORDIUM_GENESIS_HASH=4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796
AGENT_REGISTRY_MCP_URL=https://agent-registry-mcp.concordium.com
WEB3ID_VERIFIER_URL=https://web3id-verifier.testnet.concordium.com/v0/verify

# Platform registry indices
CIS8_CONTRACT_INDEX=12801
CIS8004_CONTRACT_INDEX=12802

# Deployed Clearance contract indices
SWARM_REGISTRY_CONTRACT_INDEX=<SWARM_INDEX>
CIS2_TEURQ_CONTRACT_INDEX=<TEURQ_INDEX>
ESCROW_CONTRACT_INDEX=<ESCROW_INDEX>
REPUTATION_CONTRACT_INDEX=<REPUTATION_INDEX>

# Security & Protocol 10 sponsor guardrails
CLEARANCE_NULLIFIER_PEPPER=<64_HEX_CHAR_RANDOM_SECRET>
SPONSOR_ACCOUNT=<FUNDED_TESTNET_SPONSOR_ACCOUNT>
SPONSOR_MAX_TX_PER_HOUR=30
SPONSOR_DAILY_GAS_CAP_MICRO_CCD=5000000
SPONSOR_MAX_EXPIRY_SECONDS=60
DEFAULT_AUTO_SPEND_CAP_MINOR=50000000
DEFAULT_DAILY_SWARM_CAP_MINOR=200000000
```

Keep `.env` out of version control (`.env` is excluded by `.gitignore`). Rotate the default `cl_api` PostgreSQL password in `apps/api/migrations/001_clearance_schema.sql` before any non-local deployment.

## 5. Verify Deployment and Endpoints

1. Build and start the API server (Node.js 22 supports `--env-file=.env` directly, or export the variables from `.env` into your shell before calling `pnpm --filter @clearance/api start`):
   ```bash
   pnpm build
   node --env-file=.env apps/api/dist/index.js
   ```

2. Verify liveness and readiness on `127.0.0.1:8001`:
   ```bash
   curl -s http://127.0.0.1:8001/health/live
   curl -s http://127.0.0.1:8001/health/ready
   ```
   Expected `/health/ready` payload structure:
   ```json
   {
     "status": "ready",
     "network": "testnet",
     "offlineMode": false,
     "storage": "postgresql",
     "grpcEndpoint": "grpc.testnet.concordium.com:20000",
     "resolverMode": "mcp_primary",
     "latestBlockHeight": 9412100,
     "latestBlockHash": "<64-char hex block hash>"
   }
   ```
   If `USE_POSTGRES` is not set to `true` (or PostgreSQL is unreachable), `storage` reports `"in_memory"`.

3. Verify the signed merchant domain manifest:
   ```bash
   curl -s http://127.0.0.1:8001/.well-known/concordium-domain.json
   ```
   Confirm that `schemaVersion` is `1`, `contractIndex` matches `<ESCROW_INDEX>`, `badgeId` matches your CIS-8004 merchant badge, `expiresAt` is in the future, and `signatureHex` is a 128-character (64-byte) Ed25519 signature. You can also inspect `GET /.well-known/agent-card.json`.

4. Confirm loaded contract indices via telemetry:
   ```bash
   curl -s http://127.0.0.1:8001/api/v1/telemetry
   ```
   Check that `contracts.swarmRegistry`, `contracts.cis2Teurq`, `contracts.escrow`, and `contracts.reputation` match `<SWARM_INDEX>,0` through `<REPUTATION_INDEX>,0`.

5. Optionally invoke a read-only on-chain status check on `clearance_swarm_registry`:
   ```bash
   concordium-client --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure \
     contract invoke <SWARM_INDEX> \
     --entrypoint get_swarm_status \
     --schema contracts/dist/clearance_swarm_registry.schema.bin
   ```
   Transactions and initialized contracts can also be inspected on CCDScan Testnet (`https://testnet.ccdscan.io/`).

## Troubleshooting

- **`resolverMode` shows `grpc_direct_fallback`**: Either `CLEARANCE_OFFLINE_MODE` is not set to `false`, or `AGENT_REGISTRY_MCP_URL` returned an error/timeout and tripped the 15-second circuit breaker.
- **`SPONSOR_CONTRACT_NOT_ALLOWED` (HTTP 403)**: Ensure all four `*_CONTRACT_INDEX` variables in `.env` match the deployed indices; `SponsorService` builds its allowlist exclusively from those values plus `CIS8_CONTRACT_INDEX` and `CIS8004_CONTRACT_INDEX`.
- **`Cis2TransferFailed` during `lock_escrow`**: The buyer principal has not approved `<ESCROW_INDEX>,0` as an operator on `clearance_cis2_teurq` via `updateOperator`, or lacks sufficient `tEURQ` balance.
- **`InvalidNullifierSignature` during `submit_verified_feedback`**: The `nullifier_verifier_pubkey` passed in `sybil-reputation.json` does not match the Ed25519 keypair signing attestations in `NullifierService`.
