# Clearance Architecture

Clearance enforces identity-anchored spending controls, pre-checkout merchant authentication, zero-PII regulatory verification, sponsored execution, commit-reveal settlement, and Sybil-resistant feedback on Concordium Protocol 10.

## System Flow

```mermaid
sequenceDiagram
  participant Agent as Sub-Agent (Base / Solana)
  participant API as x402 Gateway (Fastify)
  participant Domain as WellKnownDomainVerifier
  participant ZK as Web3IdVerifier & ConsentRouter
  participant Sponsor as SponsorService (P10)
  participant Chain as Concordium Contracts

  Agent->>API: POST /api/v1/x402/checkout (no proof)
  API-->>Agent: HTTP 402 PAYMENT_AND_ZK_REQUIRED + scoped challenge
  Agent->>API: POST /api/v1/x402/checkout (proof or standing session)
  API->>Domain: Verify origin, CIS-8004 badge, Ed25519 manifest, agent card
  Domain-->>API: Verified manifestPreimageSha256 (or 403 abort before ZK)
  API->>ZK: Check zero-PII predicates (<= 15 block lag) & consent tier
  alt Amount > auto-spend cap (default EUR 50.00)
    API-->>Agent: HTTP 402 HUMAN_CONSENT_REQUIRED
    API->>Sponsor: Principal approves via approve_high_value_order
  end
  API->>Sponsor: Co-sign lock_escrow or PLT tokenUpdate (EUR 0.00 user gas)
  Sponsor->>Chain: Verify live swarm clearance & settle order
  Chain-->>API: EscrowReceipt & tx hash
```

## Smart Contracts

The Cargo workspace (`Cargo.toml`) compiles four `no_std` WebAssembly contracts against `concordium-std` 11.0 and `concordium-cis2` 7.0 using the release profile `opt-level = "s"`, `lto = true`, `codegen-units = 1`, and `panic = "abort"`.

```mermaid
flowchart LR
  escrow["clearance_escrow (12852,0)"] -- "read-only verify_execution_clearance" --> swarm["clearance_swarm_registry (12850,0)"]
  escrow -- "transfer tEURQ" --> token["clearance_cis2_teurq (12851,0)"]
  rep["clearance_reputation (12853,0)"] -- "read-only get_escrow_receipt" --> escrow
```

Reference platform registries in `.env.example`: CIS-8 (`CIS8_CONTRACT_INDEX=12801`) and CIS-8004 (`CIS8004_CONTRACT_INDEX=12802`).

### 1. `clearance_swarm_registry`

- **Crate**: `contracts/swarm-registry` (`clearance-swarm-registry`)
- **Default testnet index**: `12850,0` (`SWARM_REGISTRY_CONTRACT_INDEX`)
- **Constants**: `MAX_AGENTS_PER_PRINCIPAL = 2_000`, `DAY_WINDOW_MS = 86_400_000` (24 hours)

| Entrypoint | Kind | Parameter / Return | Access & Behavior |
| --- | --- | --- | --- |
| `init_clearance_swarm_registry` | Init | `InitSwarmParams` (`cis8004_badge_id`, `lei_credential_hash`) | Sets `principal_owner = ctx.init_origin()`, `swarm_epoch = 1`, `global_kill_switch = false`, `active_agent_count = 0`. |
| `register_sub_agent` | Receive (mutable, logged) | `RegisterSubAgentParams` | Owner-only. Validates key length (20 or 33 bytes for `EvmSecp256k1`; 32 bytes for `SolanaEd25519`), cap bounds (`0 < per_tx_cap_minor <= daily_cap_minor`), non-zero category bitmask, future `expires_at`, kill switch inactive, and 2,000-agent capacity. Emits `SwarmEvent::SubAgentRegistered`. |
| `approve_high_value_order` | Receive (mutable) | `ApproveHighValueOrderParams` | Owner-only. Records a single-use `HighValueApproval` bound to `order_id`, `seller_account`, `seller_badge_hash`, `domain_hash`, `amount_minor`, and `expires_at`. |
| `revoke_sub_agent` | Receive (mutable, logged) | `RevokeSubAgentParams` (`sub_agent_key`) | Owner-only. Sets `SubAgentStatus::Revoked` and decrements `active_agent_count` if active in the current epoch. Emits `SwarmEvent::SubAgentRevoked`. |
| `revoke_all_swarm` | Receive (mutable, logged) | None | Owner-only. Increments `swarm_epoch` by 1, sets `global_kill_switch = true`, and resets `active_agent_count = 0` in constant O(1) gas. Emits `SwarmEvent::KillSwitchActivated`. |
| `verify_execution_clearance` | Receive (view) | `VerifyClearanceParams` -> `ClearanceVerificationResult` | Checks tx expiry, kill switch, principal match, epoch equality, active status, delegation expiry, category bitmask, rolling 24h daily spend window, or unconsumed `HighValueApproval`. |
| `consume_execution_clearance` | Receive (mutable) | `ConsumeClearanceParams` -> `ClearanceVerificationResult` | Runs full clearance check including exact `seller_account`, `seller_badge_hash`, and `domain_hash` match on high-value approvals. Marks `approval.consumed = true` or advances `current_day_spent_minor`. |
| `get_swarm_status` | Receive (view) | None -> `SwarmStatusView` | Returns `principal_owner`, `swarm_epoch`, `global_kill_switch`, and `active_agent_count`. |

### 2. `clearance_cis2_teurq`

- **Crate**: `contracts/cis2-teurq` (`clearance-cis2-teurq`)
- **Default testnet index**: `12851,0` (`CIS2_TEURQ_CONTRACT_INDEX`)
- **Token model**: CIS-0 / CIS-2 fungible 6-decimal test Euro (`tEURQ`), `TokenIdUnit`, `TokenAmountU64`.
- **Constants**: `MAX_FAUCET_MINT_MINOR = 10_000_000_000` (`10,000.00 tEURQ` per call).

| Entrypoint | Kind | Parameter / Return | Behavior |
| --- | --- | --- | --- |
| `init_clearance_cis2_teurq` | Init (logged) | Optional `InitTeurqParams` (`metadata_url`, `metadata_hash`) | Mints initial `10,000.00 tEURQ` to deployer and logs `MintEvent` and `TokenMetadataEvent`. |
| `faucet_mint` | Receive (mutable, logged) | `FaucetMintParams` (`amount`) | Self-serve testnet faucet; requires `0 < amount <= 10_000_000_000` minor units. |
| `transfer` | Receive (mutable, logged) | `TransferParams` | Checks sender ownership or operator approval, updates balances, logs `TransferEvent`, and invokes `OnReceivingCis2Params` hook when receiver contract specifies a non-empty entrypoint. |
| `updateOperator` | Receive (mutable, logged) | `UpdateOperatorParams` | Adds or removes `(owner, operator)` entries and logs `UpdateOperatorEvent`. |
| `balanceOf` | Receive (view) | `BalanceOfQueryParams` -> `BalanceOfQueryResponse` | Batch balance lookup. |
| `operatorOf` | Receive (view) | `OperatorOfQueryParams` -> `OperatorOfQueryResponse` | Batch operator approval lookup. |
| `tokenMetadata` | Receive (view) | `TokenMetadataQueryParams` -> `TokenMetadataQueryResponse` | Returns stored `MetadataUrl` (`url` and optional SHA-256 `hash`). |
| `supports` | Receive (view) | `SupportsQueryParams` -> `SupportsQueryResponse` | Advertises support for `CIS-0` and `CIS-2`. |

### 3. `clearance_escrow`

- **Crate**: `contracts/commit-reveal-escrow` (`clearance-escrow`)
- **Default testnet index**: `12852,0` (`ESCROW_CONTRACT_INDEX`)
- **Constants**: `MAX_TX_EXPIRY_WINDOW_MS = 35_000`, `MIN_SLA_DURATION_SECS = 10`, `MAX_SLA_DURATION_SECS = 86_400`, `MIN_PAYLOAD_BYTES = 16`.

| Entrypoint | Kind | Parameter / Return | Behavior |
| --- | --- | --- | --- |
| `init_clearance_escrow` | Init | `InitEscrowParams` (`swarm_registry_address`, `teurq_token_address`) | Stores cross-contract references and sets `next_receipt_id = 1`. |
| `lock_escrow` | Receive (payable, mutable) | `LockEscrowParams` | Account-only sender. Rejects `tx_expiry_timestamp` beyond `now + 35s`, invalid SLA duration, or duplicate `order_id`. Calls `clearance_swarm_registry.verify_execution_clearance` read-only before transferring funds. Uses `NativeCcd` if attached `micro_ccd == amount_minor`, otherwise pulls `Cis2Teurq` via `clearance_cis2_teurq.transfer`. |
| `commit_delivery` | Receive (mutable) | `CommitDeliveryParams` (`order_id`, `committed_payload_sha256`) | Seller-only while `Locked` and `now <= deadline`. Stores pre-reveal SHA-256 commitment. |
| `reveal_delivery` | Receive (mutable, `crypto_primitives`) | `RevealDeliveryParams` -> `EscrowReceipt` | Seller-only while `Locked` and `now <= deadline`. Validates `len >= 16`, `schema_hash == expected_schema_hash`, presence of `required_field_marker` subslice, and on-chain `hash_sha2_256` match against stored and parameter commitments. Transfers funds to seller and records `EscrowOutcome::Released`. |
| `claim_timeout_refund` | Receive (mutable) | `OrderIdParam` -> `EscrowReceipt` | Permissionless once `now > deadline` while `Locked`. Refunds 100% directly to `buyer_principal` and records `EscrowOutcome::SlashedTimeout`. |
| `get_escrow_receipt` | Receive (view) | `OrderIdParam` -> `EscrowReceipt` | Returns finalized `EscrowReceipt` for `order_id`. |

### 4. `clearance_reputation`

- **Crate**: `contracts/sybil-reputation` (`clearance-reputation`)
- **Default testnet index**: `12853,0` (`REPUTATION_CONTRACT_INDEX`)
- **Constants**: `NULLIFIER_ATTESTATION_DOMAIN = b"CLEARANCE_NULLIFIER_ATTEST1:"` (28 bytes).

| Entrypoint | Kind | Parameter / Return | Behavior |
| --- | --- | --- | --- |
| `init_clearance_reputation` | Init | `InitReputationParams` (`escrow_contract_address`, `nullifier_verifier_pubkey`) | Stores escrow contract reference and Ed25519 attestation verifier public key. |
| `submit_verified_feedback` | Receive (mutable, `crypto_primitives`) | `SubmitFeedbackParams` -> `SellerReputationSummary` | Account-only caller. Validates `rating_bps <= 10_000`, unreviewed `order_id`, cross-contract read of `clearance_escrow.get_escrow_receipt`, caller == `buyer_principal`, unique `(seller_badge_id, buyer_principal)`, unique `(seller_badge_id, identity_nullifier)`, and on-chain `verify_ed25519_signature`. Updates summary counters and stores `VerifiedFeedbackRecord`. |
| `get_seller_reputation` | Receive (view) | `SellerBadgeQuery` -> `SellerReputationSummary` | Returns aggregate unique principals, settled volume, cumulative and average rating in basis points, released count, and slashed timeout count. |

## Cross-Chain CIS-8 Key Delegation & Swarm Controls

`packages/sdk/src/crypto/cis8.ts` constructs the deterministic CIS-8 ownership proof payload prefixed with the 18-byte ASCII domain tag `CIS-8/v1/canonical` (exposed at `POST /api/v1/swarm/cis8/canonical-payload`):

```text
"CIS-8/v1/canonical"
  || principal_account_raw (32 bytes, decoded from Base58Check with double-SHA256 checksum)
  || u16le(len(namespace)) || utf8(namespace)      # e.g. "eip155:8453" or "solana:devnet"
  || u16le(len(keyType))   || utf8(keyType)        # "secp256k1-compressed" or "ed25519"
  || u16le(len(publicKey)) || raw(publicKey)
  || u64le(cis8_contract_index) || u64le(cis8_contract_subindex)
  || concordium_genesis_hash (32 bytes)
```

Supported delegated key types:

- **`evm-secp256k1`** (Base / `eip155:8453`): 33-byte compressed secp256k1 public keys (or 20-byte addresses on-chain); signed and verified with `viem`.
- **`solana-ed25519`** (Solana / `solana:devnet`): 32-byte Ed25519 public keys; signed and verified with `tweetnacl` detached signatures.

### Cryptographic CIS-8 Verification & 3-Step Sequential Finality

- **Signed demo keypair endpoint**: `POST /api/v1/swarm/cis8/sign-demo` generates a fresh `evm-secp256k1` or `solana-ed25519` keypair and signs the exact `buildCis8CanonicalPayload` message via `signCis8EvmSecp256k1` or `signCis8SolanaEd25519`, returning `{ publicKeyHex, derivedAddress, cis8SignatureHex, canonicalMessageHex, domainTag }`.
- **Server-side ownership verification**: When `cis8SignatureHex` is supplied to `POST /api/v1/swarm/agents`, the API verifies the signature over `CIS-8/v1/canonical` via `verifyCis8ExternalSignature` and rejects invalid or tampered proofs fail-closed with HTTP `403 INVALID_CIS8_SIGNATURE`.
- **Sequential Concordium registration hashes**: Each delegated `SubAgentRecord` records three sequential finality hashes (`cis8TxHash` for CIS-8 external key binding, `cis8004TxHash` for CIS-8004 agent badge anchoring, and `policyTxHash` for the sponsored `clearance_swarm_registry` policy overlay), persisted in `cl.sub_agents` and surfaced in the `/command` delegation workflow.

Agent metadata cards (`buildAgentCard` in `packages/sdk/src/crypto/jcs.ts`) follow `https://eips.ethereum.org/EIPS/eip-8004#registration-v1` and are canonicalized via RFC 8785 (JCS) prior to SHA-256 hashing (`metadataHashHex`). Binding an external public key already owned by another principal fails with HTTP `409 EXTERNAL_KEY_ALREADY_BOUND`.

### Sub-Agent Freeze/Resume and Live Cap Editing

`PATCH /api/v1/swarm/agents/:id` (aliased at `POST /api/v1/swarm/agents/:id/policy`) lets an operator adjust policy without revoking the delegation:

- Toggle `status` between `Active` and `Paused`. Checkouts from a paused sub-agent are rejected with HTTP `403 SUB_AGENT_PAUSED`.
- Update `perTxCapMinor`, `dailyCapMinor`, `allowedCategories`, `categories`, or `label`.
- Rejects edits on permanently `Revoked` agents with HTTP `409 SUB_AGENT_ALREADY_REVOKED`, and rejects resuming while the global kill switch is active with HTTP `403 SWARM_KILL_SWITCH_ACTIVE`.
- Automatically re-issues an Ed25519-signed standing session receipt whenever caps change or a paused agent resumes, co-signs a sponsored `clearance_swarm_registry.register_sub_agent` update, appends an audit record, and broadcasts SSE `swarm.agent.updated`.

### Single Revocation & O(1) Epoch-Bump Kill Switch

- **Single sub-agent revocation**: `POST /api/v1/swarm/agents/:id/revoke` permanently marks the agent `Revoked`, invalidates its standing session, and calls `clearance_swarm_registry.revoke_sub_agent`.
- **Global swarm kill switch**: `POST /api/v1/swarm/kill-switch` calls `clearance_swarm_registry.revoke_all_swarm`, advancing `swarm_epoch` by 1 and latching `global_kill_switch = true` in a single constant-gas storage write. All active sub-agents (up to 2,000 per principal) whose `registered_epoch != swarm_epoch` immediately fail clearance verification without iterating over the `StateMap`. All standing sessions for the principal are revoked simultaneously.

### Registry Resolution & Failover

`AgentRegistryClient` (`packages/sdk/src/registry/client.ts`) queries `AGENT_REGISTRY_MCP_URL` (`mcp_primary`) with a 1,500 ms request timeout. On timeout, HTTP `429`, or `5xx`, a circuit breaker opens for 15,000 ms and fails over automatically to direct TLS gRPC (`grpc_direct_fallback` via `@concordium/web-sdk/nodejs`) or the local deterministic simulator (`offline_simulator` when `CLEARANCE_OFFLINE_MODE=true`).

## Pre-ZK Merchant Domain Verification

`WellKnownDomainVerifier` (`packages/sdk/src/domain/verifier.ts`) implements `DomainVerificationProvider` (with `VcdcDomainVerifier` reserved as a `501 VCDC_NOT_ENABLED` stub for native Concordium VCDC support). It runs as Step 1 of `POST /api/v1/x402/checkout` strictly **before** any Web3ID presentation is transmitted or any escrow lock occurs.

Checks executed in order:

1. **SSRF guard (`isPrivateOrLinkLocalIp`)**: Blocks requests to IPv4 loopback (`127.0.0.0/8`), private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), unspecified (`0.0.0.0/8`), link-local (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), IPv6 loopback (`::1`), unspecified (`::`), ULA (`fc00::/7`), link-local (`fe80::/10`), IPv4-mapped IPv6 (`::ffff:...`), and `localhost` unless `allowLoopback` is explicitly set for local testing. Outbound fetches enforce `redirect: 'error'` and a 2,000 ms timeout (`403 SSRF_BLOCKED_HOST`).
2. **Exact origin binding**: Requires `manifest.domain.toLowerCase() === requestUrl.host.toLowerCase()`. Cloned manifests served from lookalike phishing domains (for example, `acme-data-verify.io` or `evil-merchant.test` replaying `acme-data.io`'s manifest) fail immediately with HTTP `403 DOMAIN_IDENTITY_MISMATCH`.
3. **Badge match and validity window**: Verifies `manifest.badgeId === expectedBadgeId` and `issuedAt - 60s <= now <= expiresAt` (`403 DOMAIN_MANIFEST_EXPIRED`).
4. **On-chain badge ownership**: Resolves the CIS-8004 badge and confirms `active === true` (`403 MERCHANT_BADGE_REVOKED`) and `badgeRecord.ownerAccount === manifest.ownerAccount`.
5. **Ed25519 signature check**: Fetches the merchant's on-chain account public key and verifies the 64-byte signature over `CLEARANCE_DOMAIN_BINDING_V1||<RFC 8785 canonical unsigned manifest>` (`403 DOMAIN_SIGNATURE_INVALID`).
6. **Agent card integrity**: When an agent card is present, confirms `SHA-256(JCS(agentCard)) === badgeRecord.metadataHashHex` (`403 AGENT_CARD_HASH_MISMATCH`).

Local merchant discovery fixtures are served at `GET /.well-known/concordium-domain.json`, `GET /.well-known/agent-card.json`, and `GET /api/v1/merchants/:domain/manifest`, with direct verification available at `POST /api/v1/domain/verify`.

## Zero-PII Web3ID Eligibility Proofs & Tiered Consent

### Zero-PII Predicate Proofs

`buildComplianceZkStatement` (`packages/sdk/src/zk/verifier.ts`) issues statements containing only zero-knowledge predicates:

- `AttributeInRange` on `dob` (`19000101` through the 18-year UTC cutoff) for adult age assurance under the UK Online Safety Act 2023 (`£18 million or 10% of qualifying worldwide revenue`).
- `AttributeInSet` on `countryOfResidence` (default sorted set: `['CH', 'DE', 'FR', 'GB', 'NL']`).

`Web3IdVerifier.verifyPresentation` enforces:

- **No PII disclosure during checkout**: Any statement item with `type === 'RevealAttribute'` is rejected with HTTP `400 ZK_PII_REVEAL_FORBIDDEN`.
- **Scoped challenge binding**: `SHA-256("CLEARANCE_X402_ZK_V1||<recentBlockHash>||<sellerBadgeId>||<orderId>||<amountMinor>")`.
- **Staleness bound**: Rejects proofs where `currentBlockHeight - challengeBlockHeight` is `< 0` or `> 15` blocks (`DEFAULT_MAX_BLOCK_LAG = 15`) with HTTP `401 ZK_PROOF_STALE_OR_REPLAYED`.
- **Single-use replay protection**: Tracks both `challengeHash` and `challengeHash:presentationSha256` to block replay attacks with HTTP `401 ZK_PROOF_STALE_OR_REPLAYED`.
- **Verification mode**: Calls `WEB3ID_VERIFIER_URL` (`hosted_testnet`) when `CLEARANCE_OFFLINE_MODE=false` and `hostedPayload` is provided, falling back to `local_fallback` Ed25519 signature and predicate verification. Every emitted `ZkVerificationReceipt` sets `rawPiiStored: false`.

### Tiered Standing Consent Router

`ConsentRouter` (`packages/sdk/src/consent/router.ts`) issues Ed25519-signed RFC 8785 standing session receipts (TTL bounded to 60–86,400 seconds) and classifies each order:

- **Tier 1 (`AUTO_APPROVED_ZK_SESSION`)**: Orders `<= €50.00` (`50_000_000` minor units default `perTxAutoCapMinor`), within the daily cap (`200_000_000` minor units = `€200.00` default), and matching `allowedCategoriesMask` proceed directly to settlement.
- **Tier 2 (`HUMAN_CONSENT_REQUIRED`)**: Orders `> €50.00` (or exceeding remaining daily allowance / outside allowed categories) pause without moving funds and return HTTP `402` with headers `X-Clearance-Escalation: HUMAN_CONSENT_REQUIRED` and `WWW-Authenticate: X402-Concordium`. An SSE `consent.required` event alerts the operator console.
- **Operator co-sign and rejection**:
  - `POST /api/v1/x402/consent/:orderId/approve` accepts `{ principalAccount?, reviewerNote? }`, co-signs a sponsored `clearance_swarm_registry.approve_high_value_order` transaction, locks escrow with a 90-second SLA window, and stores `reviewerNote` on both the escalation record and audit event payload.
  - `POST /api/v1/x402/consent/:orderId/reject` accepts `{ reviewerNote? }`, marks the escalation `REJECTED` with zero funds moved, and records the justification note in the audit trail.

An initial `POST /api/v1/x402/checkout` without a proof header or session flag returns HTTP `402 PAYMENT_AND_ZK_REQUIRED` containing the scoped `X402ChallengePayload`.

### Autonomous Buyer SDK (`ClearanceAgentClient`) & CLI Workflow

`ClearanceAgentClient` (`packages/sdk/src/agent/client.ts`) wraps the x402 handshake and Sybil-resistant review lifecycle for autonomous buyer runtimes:

1. **Challenge discovery**: Sends an initial `POST /api/v1/x402/checkout` without credentials, expecting HTTP `402` + `WWW-Authenticate: X402-Concordium` and extracting `challenge`.
2. **Origin & challenge binding check**: Confirms `challenge.sellerDomain` matches the normalized target `merchantDomain` and `challenge.zkChallengeHash` is non-empty (plus optional `/.well-known/concordium-domain.json` 128-hex signature verification when `verifyOriginManifest` is enabled).
3. **Standing-session execution**: Retries `POST /api/v1/x402/checkout` with `orderId: challenge.orderId`, `useStandingSession: true`, and `autoCompleteReveal: true`, returning a discriminated `AgentPurchaseOutcome`:
   - `SETTLED` (`HTTP 200`) with `orderId`, `txHash`, `payloadSha256`, `regulatoryShield`, and `trace`.
   - `HUMAN_CONSENT_REQUIRED` (`HTTP 402`) with `escalation` and `trace`.
   - `BLOCKED` (`HTTP 401`/`403`/`404`/`409`/`422`) with `httpStatus`, `code`, and `message`.
4. **Verified review submission**: `submitVerifiedReview` requests a zeroized nullifier attestation from `POST /api/v1/reputation/nullifier` and posts the signed review to `POST /api/v1/reputation/feedback`.

`scripts/run-agent-demo.ts` (`pnpm demo:agent`) boots Fastify on `127.0.0.1:0` and runs `ClearanceAgentClient` end-to-end across an autonomous `€15.00 tEURQ` purchase (`Released`), a blocked `acme-data-verify.io` phishing attempt (`403 DOMAIN_IDENTITY_MISMATCH`, `€0.00` lost), a `€500.00 tEURQ` principal co-sign approval + SHA-256 delivery reveal, a verified buyer review (`201`), and Article 12 dossier signature verification (`valid: true`).

## Corporate LEI Verifiable Credentials & Browser Wallet Detection

- **ISO 17442 validation & W3C credential signing**: `packages/sdk/src/lei/issuer.ts` provides `validateIso17442Lei` (20-character `[A-Z0-9]{18}[0-9]{2}` structure check plus optional ISO 7064 Mod 97-10 checksum via `computeIso17442Mod97`) and `CorporateLeiIssuer` for issuing and verifying W3C `CorporateLeiCredential` documents (`@context: ['https://www.w3.org/2018/credentials/v1']`, `type: ['VerifiableCredential', 'CorporateLeiCredential']`) signed with Ed25519 over RFC 8785 canonical JSON SHA-256 digests.
- **API routes (`apps/api/src/routes/lei.ts`)**:
  - `POST /api/v1/lei/issue` — Validates `^[A-Z0-9]{20}$` (`400 INVALID_LEI_FORMAT`), signs and stores a W3C `CorporateLeiCredential`, updates principal LEI metadata, and logs a `DELEGATION` audit event.
  - `GET /api/v1/lei/credentials` — Returns the active `CorporateLeiVcRecord` for a principal.
  - `POST /api/v1/lei/verify` — Recomputes the RFC 8785 SHA-256 digest and verifies the Ed25519 signature (`{ valid, recomputedSha256Hex, reason? }`).
- **Concordium Browser Wallet detection (`apps/web/src/lib/wallet.ts`)**: `hasBrowserWalletExtension()` and `connectBrowserWallet()` inspect `window.concordium` without untyped casts, connecting to the injected extension when present (`mode: 'browser_extension'`) or falling back cleanly to `mode: 'sponsored_demo_signer'` during `/onboarding`.

## Protocol 10 Gas Sponsorship Guardrails

`SponsorService` (`packages/sdk/src/sponsor/service.ts`) co-signs `updateContract` and `tokenUpdate` transactions over `CONCORDIUM_P10_SPONSOR:<sha256(JCS(canonicalPayload))>`, producing `userGasCostMicroCcd: '0'` receipts (default estimated contract tx fee: `120_000` microCCD; default local tank capacity: `20,000 CCD`).

| Guardrail | Default | Rejection Code |
| --- | --- | --- |
| Contract allowlist (`updateContract`) | `CIS8`, `CIS8004`, `SWARM_REGISTRY`, `CIS2_TEURQ`, `ESCROW`, `REPUTATION` | `403 SPONSOR_CONTRACT_NOT_ALLOWED` |
| Transaction expiry window | Default `35s`, max `60s` (`SPONSOR_MAX_EXPIRY_SECONDS`) | `422 SPONSOR_EXPIRY_PAST` / `422 SPONSOR_EXPIRY_TOO_LONG` |
| Sliding hourly rate limit per sender | `30` tx/hr (`SPONSOR_MAX_TX_PER_HOUR`) | `429 SPONSOR_RATE_LIMIT_EXCEEDED` |
| Daily UTC gas quota per sender & tank check | `5_000_000` microCCD = `5.00 CCD` (`SPONSOR_DAILY_GAS_CAP_MICRO_CCD`) | `402 SPONSOR_GAS_CAP_REACHED` |

Endpoints: `GET /api/v1/sponsor/status` and `POST /api/v1/sponsor/cosign`.

## Dual Settlement Rails

`LockProvider` (`packages/sdk/src/escrow/lock-provider.ts`) selects a `SettlementAdapter` per order:

| Adapter | Rail Identifier(s) | Transaction Type | Custody & Lifecycle |
| --- | --- | --- | --- |
| `Cis2EscrowRail` | `cis2_teurq_escrow`, `native_ccd_escrow` | Sponsored `updateContract` (`clearance_escrow`) | Smart-contract commit-reveal SLA escrow (`Locked -> Committed -> Released`, or permissionless `Refunded` after deadline). Used because Protocol-Level Tokens cannot yet be held in smart contracts. |
| `PltDirectRail` | `plt_direct` | Sponsored `tokenUpdate` (`EURQ`) | Direct account-to-account PLT transfer carrying memo `CLEARANCE:<orderId>:<expectedSchemaHash>`. Finalizes directly as `DirectSettled` without contract lock. |

### Automated SLA Timeout Reaper (`SlaWatcher`)

`SlaWatcher` (`apps/api/src/services/sla-watcher.ts`) reclaims expired escrows where `Date.now() > Date.parse(deadlineIso)` while in `Locked` or `Committed` status:

- `reapExpired(principalAccount?)` invokes `Cis2EscrowRail.claimTimeoutRefund`, returns 100% of locked principal funds to `principal.teurqBalanceMinor`, appends an `ESCROW` audit record (with matching webhook outbox receipt), and broadcasts SSE `escrow.auto_refunded`, returning `{ refundedCount, refundedMinor, refundedOrderIds }`.
- Background polling defaults to disabled (`enabled: false`) so seeded expired orders remain inspectable until explicitly reaped, and stops cleanly via Fastify's `onClose` hook.
- Endpoints: `POST /api/v1/escrow/reap-expired` (on-demand batch sweep, wired to `Reap Expired` in `/escrow`) and `GET` / `POST /api/v1/escrow/watcher` (inspect or toggle background polling).

## Two-Tier Sybil Defense & In-Memory Zeroization

Reputation integrity requires three checks across `NullifierService` (`packages/sdk/src/reputation/nullifier.ts`), the API (`/api/v1/reputation/nullifier`, `/api/v1/reputation/feedback`), PostgreSQL unique constraints, and `clearance_reputation.submit_verified_feedback`:

1. **Settled receipt ownership**: Only the `buyer_principal` recorded on a settled `clearance_escrow` receipt may submit one review per `order_id`.
2. **Tier 1 — `(seller_badge_id, buyer_principal)`**: Collapses up to 2,000 delegated sub-agents under a single Concordium principal account to a maximum review weight of 1 (`DuplicateAccountReview` / HTTP `409 DUPLICATE_OWNER_OR_NULLIFIER`).
3. **Tier 2 — `(seller_badge_id, identity_nullifier)`**: Collapses multiple sibling Concordium accounts owned by the same human identity (for example, 26 accounts sharing one identity credential) to weight 1 (`DuplicateIdentityNullifier` / HTTP `409 DUPLICATE_OWNER_OR_NULLIFIER`).

### Nullifier Derivation & Zeroization

For review submission, `NullifierService.issueAttestation` accepts a one-time revealed identity presentation (`idDocIssuer`, `nationalIdNo`), optionally verifies it against `WEB3ID_VERIFIER_URL`, and computes:

```text
sensitiveBuffer = Buffer.from(
  "CLEARANCE_SYBIL_V1||" + UPPER(idDocIssuer) + "||" + nationalIdNo + "||" + sellerBadgeId + "||" + epoch,
  "utf8"
)
identity_nullifier = HMAC-SHA256(CLEARANCE_NULLIFIER_PEPPER, sensitiveBuffer)  # 32 bytes
```

Before hashing, the presentation's `idDocIssuer` and `nationalIdNo` fields are overwritten with `"[REDACTED]"`. Inside a `finally` block, `sensitiveBuffer.fill(0)` wipes the mutable plaintext byte buffer unconditionally so raw national ID values do not remain in heap memory.

The attestation signature covers the exact binary layout verified on-chain by `clearance_reputation`:

```text
"CLEARANCE_NULLIFIER_ATTEST1:" (28 bytes)
  || buyer_principal_raw (32 bytes)
  || u32le(len(seller_badge_id)) || utf8(seller_badge_id)
  || u64le(order_id)
  || identity_nullifier (32 bytes)
```

`POST /api/v1/reputation/simulate-sybil` executes both tiers in-process (default 2,000 sub-agents and 26 sibling accounts, confirming `0%` rating inflation).

## PostgreSQL 18 Row-Level Security (`cl` Schema)

`apps/api/migrations/001_clearance_schema.sql` defines 11 core tenant-scoped tables under schema `cl`, and `apps/api/migrations/002_operational_outbox_and_lei.sql` adds operational columns (`consent_escalations.reviewer_note`, `audit_events.{actor,resource,network}`, `sub_agents.{cis8_tx_hash,cis8004_tx_hash,policy_tx_hash}`) plus 3 additional tenant-scoped tables (`corporate_lei_credentials`, `idempotency_keys`, `webhook_outbox`) for 14 RLS-protected tables in total:

- `principals`, `sub_agents`, `kill_switch_events`, `domain_verifications`, `zk_compliance_receipts`, `standing_sessions`, `consent_escalations`, `escrow_orders`, `reputation_reviews`, `sponsor_ledger`, `audit_events`, `corporate_lei_credentials`, `idempotency_keys`, `webhook_outbox`.

Every table executes both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with policy `<table_name>_tenant_isolation`:

```sql
USING (principal_account = current_setting('clearance.principal_account', true))
WITH CHECK (principal_account = current_setting('clearance.principal_account', true))
```

When `USE_POSTGRES=true`, `PostgresMirror` (`apps/api/src/db/store.ts`) wraps writes in a transaction setting the transaction-local tenant variable via `SELECT set_config('clearance.principal_account', $1, true)`.

### Non-Superuser Roles

All five roles are non-superusers without `BYPASSRLS` (declared explicitly as `NOBYPASSRLS` on the four runtime roles; PostgreSQL defaults non-superuser `cl_migrator` to `NOBYPASSRLS` as well):

| Role | Attributes | Grants on Schema `cl` |
| --- | --- | --- |
| `cl_migrator` | `NOLOGIN` | `ALL ON SCHEMA cl` (DDL migrations) |
| `cl_api` | `LOGIN`, `NOBYPASSRLS` | `SELECT, INSERT, UPDATE` on all tables (no `DELETE`) |
| `cl_watcher` | `NOLOGIN`, `NOBYPASSRLS` | `SELECT, UPDATE` on `cl.escrow_orders`; `INSERT` on `cl.audit_events` |
| `cl_indexer` | `NOLOGIN`, `NOBYPASSRLS` | `INSERT` on `cl.audit_events` |
| `cl_auditor_ro` | `NOLOGIN`, `NOBYPASSRLS` | `SELECT` on all tables (read-only audit) |

### Key Database Invariants

- **Zero-PII proof storage**: `cl.zk_compliance_receipts` enforces `raw_pii_stored BOOLEAN NOT NULL DEFAULT FALSE CHECK (raw_pii_stored = FALSE)`.
- **Sybil uniqueness**: `cl.reputation_reviews` enforces `UNIQUE (seller_badge_id, principal_account)` and `UNIQUE (seller_badge_id, identity_nullifier_hex)`.
- **Corporate LEI format**: `cl.principals` enforces `corporate_lei ~ '^[A-Z0-9]{20}$'`.

## Article 12 Dossier Export & Privacy Guardian Escalation

`DossierExporter` (`packages/sdk/src/compliance/dossier.ts`) generates tamper-evident compliance packets referencing:

- **EU AI Act Article 12** (`Regulation (EU) 2024/1689`) — automatic event logging and operational traceability.
- **UK Online Safety Act 2023** (`£18 million or 10% of qualifying worldwide revenue`) — age-assurance gate verification.

Each `Article12Dossier` (`schemaVersion: "CLEARANCE-EU-AI-ACT-ART12-V1"`) contains:

1. `principalIdentity` — CIS-8004 badge ID, `did:ccd:<network>:acc:<account>`, owner account, 20-character ISO 17442 Corporate LEI, and `leiCredentialHash`.
2. `delegationTimeline` — Sub-agent registration, policy update, individual revocation, and global kill-switch transactions with CCDScan testnet URLs.
3. `zkVerificationReceipts` — Verified predicates and block hashes; export rejects any receipt where `rawPiiStored !== false` (`400 COMPLIANCE_PII_VIOLATION`).
4. `humanConsentReceipts` — Tier 2 on-chain co-sign approvals linked to sponsored transaction hashes.
5. `escrowAndSybilAudit` — Order settlement rails, schema hashes, revealed payload SHA-256 digests, outcomes, and optional `identityNullifierHex`.
6. `privacyGuardianEscalation` — Formal judicial escalation packet.

### RFC 8785 Signing & PDF Output

- The dossier object is canonicalized with RFC 8785 JCS (`canonicalizeJson`), hashed with SHA-256 (`canonicalSha256Hex`), and signed with Ed25519 over the UTF-8 hex digest.
- `renderPdfBuffer` produces a self-contained PDF-1.4 document embedding all six sections and the RFC 8785 / Ed25519 attestation fields.
- Endpoints:
  - `GET /api/v1/compliance/events` — Audit log and ZK receipt query (optional `category` filter).
  - `POST /api/v1/compliance/export` — Returns `{ bundle, pdfBase64, pdfByteLength }`.
  - `GET /api/v1/compliance/export.pdf` — Binary `application/pdf` attachment download.
  - `POST /api/v1/compliance/verify` — Recomputes canonical SHA-256 and checks the Ed25519 signature via `verifySignedDossier`.
  - `GET /api/v1/webhooks/outbox` — Returns transactional `WebhookOutboxRecord` receipts (`payloadSha256: sha256Hex(canonicalizeJson(payload))`, `deliveryStatus`, `deliveredCount`) emitted alongside every `ctx.logAudit` write and surfaced in `/compliance`.

### Judicial Privacy Guardian Escalation Quorum

Concordium identity disclosure is never a self-serve API. The `privacyGuardianEscalation` section exports only the public identifiers required for lawful revocation proceedings (`subjectOwnerAccount`, `subjectDid`, `credentialRegistrationId`, `identityProviderIndex`) and specifies:

- **Required court orders**: `2` separate jurisdictions (`requiredCourtOrderJurisdictions: 2`).
- **Anonymity revoker quorum**: `2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider` (`https://www.concordium.com/privacy-guardians`).

## Red-Team Verification Matrix

`GET /api/v1/red-team/scenarios` and `POST /api/v1/red-team/attack/:attackId` exercise six deterministic exploit scenarios against the same SDK guards used in production routes:

| Scenario ID | Threat Vector | Expected Response |
| --- | --- | --- |
| `phishing-domain` | Cloned merchant manifest served on `acme-data-verify.io` | `HTTP 403 DOMAIN_IDENTITY_MISMATCH` |
| `stale-zk-replay` | Underage birth date and 24-block-old proof challenge | `HTTP 401 ZK_PROOF_STALE_OR_REPLAYED` |
| `rogue-overspend` | Sub-agent requesting `€500.00 tEURQ` against `€50.00` cap | `HTTP 402 HUMAN_CONSENT_REQUIRED` |
| `kill-switch-zombie` | 50 post-epoch-bump checkouts and a `+120s` sponsor expiry | `HTTP 403 SWARM_KILL_SWITCH_ACTIVE` (`SPONSOR_EXPIRY_TOO_LONG`) |
| `garbage-delivery` | Empty `{}` payload reveal followed by timeout refund | `HTTP 422 ESCROW_PREIMAGE_MISMATCH` (100% refund) |
| `sybil-brigade` | 2,000 sub-agents on 1 account + 26 sibling accounts on 1 ID | `HTTP 409 DUPLICATE_OWNER_OR_NULLIFIER` |
