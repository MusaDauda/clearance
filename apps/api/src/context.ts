import { EventEmitter } from 'node:events';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  AgentRegistryClient,
  buildAgentCard,
  canonicalizeJson,
  Cis2EscrowRail,
  ConcordiumLiveBridge,
  ConsentRouter,
  DeterministicChainSimulator,
  DossierExporter,
  encodeConcordiumAccount,
  LockProvider,
  NullifierService,
  PltDirectRail,
  sha256Hex,
  signDomainManifest,
  SponsorService,
  Web3IdVerifier,
  WellKnownDomainVerifier,
  type AgentCardDocument,
  type DomainManifest,
  type ManagedEscrowRecord,
} from '@clearance/sdk';
import type { AppConfig } from './config.js';
import {
  InMemoryStore,
  PostgresMirror,
  type AuditEventRecord,
  type WebhookOutboxRecord,
} from './db/store.js';
import { issueSignedCorporateLeiVc } from './routes/lei.js';
import { SlaWatcher } from './services/sla-watcher.js';

export interface Ed25519KeyMaterial {
  readonly publicKeyHex: string;
  readonly privateKeyPem: string;
}

export interface MerchantFixture {
  readonly domain: string;
  readonly badgeId: string;
  readonly account: string;
  readonly displayName: string;
  readonly manifest: DomainManifest;
  readonly agentCard: AgentCardDocument;
  readonly legitimate: boolean;
  readonly defaultSchemaHash: string;
  readonly defaultFieldMarker: string;
}

export interface SseEvent {
  readonly type: string;
  readonly timestamp: string;
  readonly data: Record<string, unknown>;
}

function generateEd25519(): Ed25519KeyMaterial {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export const DEFAULT_PRINCIPAL_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x2a));
export const SECONDARY_PRINCIPAL_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x4b));
export const LEGIT_MERCHANT_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x7c));
export const BAD_MERCHANT_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x8d));
export const SPONSOR_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x5e));

export interface ApiContext {
  readonly config: AppConfig;
  readonly store: InMemoryStore;
  readonly pgMirror: PostgresMirror | null;
  readonly simulator: DeterministicChainSimulator;
  readonly registry: AgentRegistryClient;
  readonly domainVerifier: WellKnownDomainVerifier;
  readonly zkVerifier: Web3IdVerifier;
  readonly consentRouter: ConsentRouter;
  readonly sponsor: SponsorService;
  readonly lockProvider: LockProvider;
  readonly nullifierService: NullifierService;
  readonly dossierExporter: DossierExporter;
  readonly slaWatcher: SlaWatcher;
  readonly liveChain: ConcordiumLiveBridge;
  readonly merchants: Map<string, MerchantFixture>;
  readonly keys: {
    readonly sponsor: Ed25519KeyMaterial;
    readonly merchant: Ed25519KeyMaterial;
    readonly prover: Ed25519KeyMaterial;
    readonly nullifier: Ed25519KeyMaterial;
    readonly dossier: Ed25519KeyMaterial;
    readonly consent: Ed25519KeyMaterial;
  };
  readonly events: EventEmitter;
  emitSse(type: string, data: Record<string, unknown>): void;
  logAudit(entry: Omit<AuditEventRecord, 'eventId' | 'createdAtIso'>): AuditEventRecord;
  resetDemoState(): void;
  getPrincipalOrDefault(account?: string): string;
}

export function createApiContext(config: AppConfig): ApiContext {
  const keys = {
    sponsor: generateEd25519(),
    merchant: generateEd25519(),
    prover: generateEd25519(),
    nullifier: generateEd25519(),
    dossier: generateEd25519(),
    consent: generateEd25519(),
  };

  const store = new InMemoryStore();
  const pgMirror = config.databaseUrl ? new PostgresMirror(config.databaseUrl) : null;
  const simulator = new DeterministicChainSimulator();
  const events = new EventEmitter();
  events.setMaxListeners(100);

  const registry = new AgentRegistryClient({
    mcpBaseUrl: config.agentRegistryMcpUrl,
    grpcHost: config.grpcHost,
    grpcPort: config.grpcPort,
    timeoutMs: 1500,
    forceGrpc: config.offlineMode,
    simulator,
  });

  const domainVerifier = new WellKnownDomainVerifier({
    registry,
    allowLoopback: true,
  });

  const zkVerifier = new Web3IdVerifier({
    verifierUrl: config.web3IdVerifierUrl,
    verifyOnline: !config.offlineMode,
    maxBlockLag: 15,
  });

  const consentRouter = new ConsentRouter({
    signerPrivateKeyPem: keys.consent.privateKeyPem,
    signerPublicKeyHex: keys.consent.publicKeyHex,
  });

  const sponsor = new SponsorService({
    sponsorAccount: SPONSOR_ACCOUNT,
    sponsorPrivateKeyPem: keys.sponsor.privateKeyPem,
    allowedContractIndices: [
      config.contracts.cis8,
      config.contracts.cis8004,
      config.contracts.swarmRegistry,
      config.contracts.cis2Teurq,
      config.contracts.escrow,
      config.contracts.reputation,
    ],
    maxExpirySeconds: config.sponsorMaxExpirySeconds,
    maxTxPerHour: config.sponsorMaxTxPerHour,
    dailyGasCapMicroCcd: config.sponsorDailyGasCapMicroCcd,
  });

  const cis2Escrow = new Cis2EscrowRail({
    escrowContract: { index: config.contracts.escrow, subindex: 0n },
    sponsor,
    store: store.escrows,
  });
  const pltDirect = new PltDirectRail({ tokenId: 'EURQ', sponsor });
  const lockProvider = new LockProvider(cis2Escrow, pltDirect);

  const nullifierService = new NullifierService({
    domainPepper: Buffer.from(config.nullifierPepperHex, 'hex'),
    ed25519PrivateKeyPem: keys.nullifier.privateKeyPem,
    ed25519PublicKeyHex: keys.nullifier.publicKeyHex,
    web3IdVerifierUrl: config.web3IdVerifierUrl,
  });

  const dossierExporter = new DossierExporter(
    keys.dossier.privateKeyPem,
    keys.dossier.publicKeyHex,
  );

  const liveChain = new ConcordiumLiveBridge({
    host: config.grpcHost,
    port: config.grpcPort,
    network: config.network,
    timeoutMs: config.grpcTimeoutMs,
  });

  const merchants = new Map<string, MerchantFixture>();

  const emitSse = (type: string, data: Record<string, unknown>) => {
    const evt: SseEvent = { type, timestamp: new Date().toISOString(), data };
    events.emit('event', evt);
  };

  const logAudit = (entry: Omit<AuditEventRecord, 'eventId' | 'createdAtIso'>): AuditEventRecord => {
    const inferredResource =
      entry.resource ??
      (entry.category === 'ESCROW'
        ? `contract:${config.contracts.escrow},0`
        : entry.category === 'REPUTATION'
          ? `contract:${config.contracts.reputation},0`
          : entry.category === 'DOMAIN'
            ? String(entry.payload.merchantHost ?? 'domain-manifest')
            : `contract:${config.contracts.swarmRegistry},0`);
    const full: AuditEventRecord = {
      ...entry,
      actor: entry.actor ?? entry.principalAccount,
      resource: inferredResource,
      network: entry.network ?? `concordium:${config.network}`,
      eventId: `evt_${randomUUID().slice(0, 10)}`,
      createdAtIso: new Date().toISOString(),
    };
    const outboxEntry: WebhookOutboxRecord = {
      outboxId: `out_${full.eventId.replace(/^evt_/, '')}`,
      principalAccount: full.principalAccount,
      eventType: full.category,
      deliveryStatus: 'DELIVERED',
      payloadSha256: sha256Hex(canonicalizeJson(entry.payload)),
      summary: full.summary,
      createdAtIso: full.createdAtIso,
    };
    store.recordAudit(full);
    store.recordOutbox(outboxEntry);
    if (pgMirror) {
      void pgMirror.appendAuditEvent(full, outboxEntry);
    }
    return full;
  };

  const slaWatcher = new SlaWatcher({
    store,
    lockProvider,
    simulator,
    logAudit,
    emitSse,
  });

  const seed = () => {
    slaWatcher.resetStats();
    store.principals.clear();
    store.subAgents.clear();
    store.sessions.clear();
    store.zkReceipts.length = 0;
    store.escalations.clear();
    store.escrows.clear();
    store.reviews.length = 0;
    store.reviewedByAccount.clear();
    store.reviewedByNullifier.clear();
    store.blockedSybilByBadge.clear();
    store.auditEvents.length = 0;
    store.handshakes.length = 0;
    store.leiCredentials.clear();
    store.webhookOutbox.length = 0;
    store.spendInstruments.clear();
    store.sweepPolicies.clear();
    store.spendPolicyRules.clear();
    store.firewallRules.clear();
    store.merchantProfiles.clear();
    store.apiKeys.clear();
    store.webhookEndpoints.clear();
    store.requestLogs.length = 0;
    store.supportCases.length = 0;
    store.contactInquiries.length = 0;
    store.orgSettings.clear();
    store.teamMembers.clear();
    store.billingInvoices.length = 0;
    store.nextOrderId = 4100;
    merchants.clear();

    const now = new Date();
    const block = simulator.getLatestBlock();
    const defaultSchemaHash = sha256Hex('{"type":"object","required":["telemetry_records"]}');

    const acmeCard = buildAgentCard({
      name: 'Acme Data Feed Merchant',
      description: 'Regulated EU/UK financial and aviation telemetry API',
      badge: `${config.contracts.cis8004}:0:104`,
      genesisHash: config.genesisHash,
      cis8004Index: Number(config.contracts.cis8004),
      cis8Index: Number(config.contracts.cis8),
      swarmIndex: Number(config.contracts.swarmRegistry),
      namespace: 'eip155:8453',
      keyType: 'secp256k1-compressed',
      publicKeyHex: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      principalAccount: LEGIT_MERCHANT_ACCOUNT,
      corporateLei: '5493008812ACMEDATA09',
      perTxCapMinor: 500_000_000,
      dailyCapMinor: 5_000_000_000,
      allowedCategoriesMask: 7,
    });

    simulator.registerBadge({
      badgeId: `${config.contracts.cis8004}:0:104`,
      tokenId: 104n,
      ownerAccount: LEGIT_MERCHANT_ACCOUNT,
      ownerPublicKeyHex: keys.merchant.publicKeyHex,
      agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
      metadataHashHex: acmeCard.metadataHashHex,
      active: true,
      cis8004Contract: { index: config.contracts.cis8004, subindex: 0n },
      cis8Contract: { index: config.contracts.cis8, subindex: 0n },
    });

    const acmeManifest = signDomainManifest(
      {
        schemaVersion: 1,
        domain: 'acme-data.io',
        badgeId: `${config.contracts.cis8004}:0:104`,
        ownerAccount: LEGIT_MERCHANT_ACCOUNT,
        contractIndex: Number(config.contracts.escrow),
        contractSubindex: 0,
        agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
        issuedAt: new Date(now.getTime() - 3_600_000).toISOString(),
        expiresAt: new Date(now.getTime() + 180 * 86_400_000).toISOString(),
        nonce: sha256Hex('acme-data.io-nonce-v1'),
        publicKeyHex: keys.merchant.publicKeyHex,
      },
      keys.merchant.privateKeyPem,
    );

    merchants.set('acme-data.io', {
      domain: 'acme-data.io',
      badgeId: `${config.contracts.cis8004}:0:104`,
      account: LEGIT_MERCHANT_ACCOUNT,
      displayName: 'Acme Data Feeds',
      manifest: acmeManifest,
      agentCard: acmeCard.card,
      legitimate: true,
      defaultSchemaHash,
      defaultFieldMarker: '"telemetry_records":',
    });

    // Cloned manifest served from a lookalike host to demonstrate domain spoofing protection.
    merchants.set('acme-data-verify.io', {
      domain: 'acme-data-verify.io',
      badgeId: `${config.contracts.cis8004}:0:104`,
      account: BAD_MERCHANT_ACCOUNT,
      displayName: 'Acme Verify Twin (Spoofed)',
      manifest: acmeManifest,
      agentCard: acmeCard.card,
      legitimate: false,
      defaultSchemaHash,
      defaultFieldMarker: '"telemetry_records":',
    });

    merchants.set('evil-merchant.test', {
      domain: 'evil-merchant.test',
      badgeId: `${config.contracts.cis8004}:0:104`,
      account: BAD_MERCHANT_ACCOUNT,
      displayName: 'Evil Merchant Twin (Spoofed)',
      manifest: acmeManifest,
      agentCard: acmeCard.card,
      legitimate: false,
      defaultSchemaHash,
      defaultFieldMarker: '"telemetry_records":',
    });

    const extraCounterparties: ReadonlyArray<{
      domain: string;
      tokenNum: number;
      displayName: string;
      category: 'Market Data' | 'Cloud Compute' | 'Energy Grid';
      jurisdiction: string;
      corporateLei: string;
      uptime90dPct: number;
      medianRevealMs: number;
      settled30dMinor: number;
      skus: Array<{
        skuId: string;
        title: string;
        unitPriceMinor: number;
        currency: 'tEURQ' | 'EURQ';
        settlementRail: 'cis2_teurq_escrow' | 'plt_direct';
        slaSeconds: number;
        schemaMarker: string;
      }>;
    }> = [
      {
        domain: 'bloomberg-feed.io',
        tokenNum: 105,
        displayName: 'Bloomberg Quantitative Feeds',
        category: 'Market Data',
        jurisdiction: 'GB',
        corporateLei: '5493001BLOOMFEED8819',
        uptime90dPct: 99.98,
        medianRevealMs: 310,
        settled30dMinor: 184_500_000_000,
        skus: [
          {
            skuId: 'sku_fx_depth_tick',
            title: 'G10 FX Orderbook Depth Snapshot',
            unitPriceMinor: 42_500_000,
            currency: 'tEURQ',
            settlementRail: 'cis2_teurq_escrow',
            slaSeconds: 60,
            schemaMarker: '"telemetry_records":',
          },
          {
            skuId: 'sku_eur_rates_curve',
            title: 'EUR Swap Curve Real-Time Strip',
            unitPriceMinor: 380_000_000,
            currency: 'tEURQ',
            settlementRail: 'cis2_teurq_escrow',
            slaSeconds: 90,
            schemaMarker: '"telemetry_records":',
          },
        ],
      },
      {
        domain: 'anthropic-compute.eu',
        tokenNum: 106,
        displayName: 'Anthropic Frankfurt Inference Cluster',
        category: 'Cloud Compute',
        jurisdiction: 'DE',
        corporateLei: '5493006ANTHROPEU4421',
        uptime90dPct: 99.96,
        medianRevealMs: 480,
        settled30dMinor: 312_000_000_000,
        skus: [
          {
            skuId: 'sku_h200_batch_10m',
            title: 'Dedicated H200 Inference Batch (10M Tokens)',
            unitPriceMinor: 500_000_000,
            currency: 'tEURQ',
            settlementRail: 'cis2_teurq_escrow',
            slaSeconds: 90,
            schemaMarker: '"telemetry_records":',
          },
          {
            skuId: 'sku_eval_micro_run',
            title: 'Deterministic Policy Verification Slice',
            unitPriceMinor: 18_000_000,
            currency: 'tEURQ',
            settlementRail: 'cis2_teurq_escrow',
            slaSeconds: 60,
            schemaMarker: '"telemetry_records":',
          },
        ],
      },
      {
        domain: 'nordpool-energy.se',
        tokenNum: 107,
        displayName: 'Nord Pool Intraday Grid Telemetry',
        category: 'Energy Grid',
        jurisdiction: 'SE',
        corporateLei: '5493008NORDPOOLSE712',
        uptime90dPct: 99.99,
        medianRevealMs: 240,
        settled30dMinor: 96_400_000_000,
        skus: [
          {
            skuId: 'sku_se3_dispatch_feed',
            title: 'SE3 Balancing Frequency Telemetry',
            unitPriceMinor: 28_000_000,
            currency: 'EURQ',
            settlementRail: 'plt_direct',
            slaSeconds: 45,
            schemaMarker: '"telemetry_records":',
          },
        ],
      },
    ];

    for (const cp of extraCounterparties) {
      const cpBadgeId = `${config.contracts.cis8004}:0:${cp.tokenNum}`;
      const cpCard = buildAgentCard({
        name: cp.displayName,
        description: `${cp.category} clearing endpoint (${cp.jurisdiction})`,
        badge: cpBadgeId,
        genesisHash: config.genesisHash,
        cis8004Index: Number(config.contracts.cis8004),
        cis8Index: Number(config.contracts.cis8),
        swarmIndex: Number(config.contracts.swarmRegistry),
        namespace: 'eip155:8453',
        keyType: 'secp256k1-compressed',
        publicKeyHex: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        principalAccount: LEGIT_MERCHANT_ACCOUNT,
        corporateLei: cp.corporateLei,
        perTxCapMinor: 1_000_000_000,
        dailyCapMinor: 10_000_000_000,
        allowedCategoriesMask: 7,
      });
      simulator.registerBadge({
        badgeId: cpBadgeId,
        tokenId: BigInt(cp.tokenNum),
        ownerAccount: LEGIT_MERCHANT_ACCOUNT,
        ownerPublicKeyHex: keys.merchant.publicKeyHex,
        agentCardUrl: `https://${cp.domain}/.well-known/agent-card.json`,
        metadataHashHex: cpCard.metadataHashHex,
        active: true,
        cis8004Contract: { index: config.contracts.cis8004, subindex: 0n },
        cis8Contract: { index: config.contracts.cis8, subindex: 0n },
      });
      const cpManifest = signDomainManifest(
        {
          schemaVersion: 1,
          domain: cp.domain,
          badgeId: cpBadgeId,
          ownerAccount: LEGIT_MERCHANT_ACCOUNT,
          contractIndex: Number(config.contracts.escrow),
          contractSubindex: 0,
          agentCardUrl: `https://${cp.domain}/.well-known/agent-card.json`,
          issuedAt: new Date(now.getTime() - 3_600_000).toISOString(),
          expiresAt: new Date(now.getTime() + 180 * 86_400_000).toISOString(),
          nonce: sha256Hex(`${cp.domain}-nonce-v1`),
          publicKeyHex: keys.merchant.publicKeyHex,
        },
        keys.merchant.privateKeyPem,
      );
      merchants.set(cp.domain, {
        domain: cp.domain,
        badgeId: cpBadgeId,
        account: LEGIT_MERCHANT_ACCOUNT,
        displayName: cp.displayName,
        manifest: cpManifest,
        agentCard: cpCard.card,
        legitimate: true,
        defaultSchemaHash,
        defaultFieldMarker: '"telemetry_records":',
      });
      store.merchantProfiles.set(cp.domain, {
        domain: cp.domain,
        displayName: cp.displayName,
        category: cp.category,
        jurisdiction: cp.jurisdiction,
        corporateLei: cp.corporateLei,
        badgeId: cpBadgeId,
        verified: true,
        uptime90dPct: cp.uptime90dPct,
        medianRevealMs: cp.medianRevealMs,
        settled30dMinor: cp.settled30dMinor,
        skus: cp.skus,
      });
    }

    store.merchantProfiles.set('acme-data.io', {
      domain: 'acme-data.io',
      displayName: 'Acme Data Feeds',
      category: 'Telemetry API',
      jurisdiction: 'GB',
      corporateLei: '5493008812ACMEDATA09',
      badgeId: `${config.contracts.cis8004}:0:104`,
      verified: true,
      uptime90dPct: 99.97,
      medianRevealMs: 285,
      settled30dMinor: 245_800_000_000,
      skus: [
        {
          skuId: 'sku_market_telemetry_feed',
          title: 'Regulated EU/UK Aviation & Market Telemetry Feed',
          unitPriceMinor: 25_000_000,
          currency: 'tEURQ',
          settlementRail: 'cis2_teurq_escrow',
          slaSeconds: 60,
          schemaMarker: '"telemetry_records":',
        },
        {
          skuId: 'sku_quarterly_enterprise_archive',
          title: 'Quarterly Regulated Tick Archive Bundle',
          unitPriceMinor: 500_000_000,
          currency: 'tEURQ',
          settlementRail: 'cis2_teurq_escrow',
          slaSeconds: 90,
          schemaMarker: '"telemetry_records":',
        },
      ],
    });
    store.merchantProfiles.set('acme-data-verify.io', {
      domain: 'acme-data-verify.io',
      displayName: 'Acme Verify Twin (Spoofed)',
      category: 'Quarantined',
      jurisdiction: 'UNVERIFIED',
      corporateLei: 'UNBOUND_SPOOF_ATTEMPT',
      badgeId: `${config.contracts.cis8004}:0:104`,
      verified: false,
      uptime90dPct: 0,
      medianRevealMs: 0,
      settled30dMinor: 0,
      skus: [],
    });

    const leiHash = sha256Hex('LEI:5493001KJTIIGC8Y1R12:GB');
    store.principals.set(DEFAULT_PRINCIPAL_ACCOUNT, {
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      entityName: 'Acme Quantitative Capital Ltd',
      jurisdiction: 'GB',
      network: config.network,
      corporateLei: '5493001KJTIIGC8Y1R12',
      leiCredentialHash: leiHash,
      badgeId: `${config.contracts.cis8004}:0:100`,
      credentialRegistrationId: 'cred_9a41f0c82e7b4109',
      identityProviderIndex: 0,
      teurqBalanceMinor: 10_000_000_000, // 10,000.00 tEURQ
      autoSpendCapMinor: config.defaultAutoSpendCapMinor,
      dailySwarmCapMinor: config.defaultDailySwarmCapMinor,
      allowedCountries: ['CH', 'DE', 'FR', 'GB', 'NL'],
      minimumAgeYears: 18,
      swarmEpoch: 1,
      globalKillSwitch: false,
      lastKillSwitchAtIso: null,
      onboardingCompleted: true,
    });

    store.principals.set(SECONDARY_PRINCIPAL_ACCOUNT, {
      principalAccount: SECONDARY_PRINCIPAL_ACCOUNT,
      entityName: 'Nordic Compute Treasury AB',
      jurisdiction: 'DE',
      network: config.network,
      corporateLei: '5493009NORDICTREAS22',
      leiCredentialHash: sha256Hex('LEI:5493009NORDICTREAS22:DE'),
      badgeId: `${config.contracts.cis8004}:0:200`,
      credentialRegistrationId: 'cred_7b12c39e01aa5400',
      identityProviderIndex: 1,
      teurqBalanceMinor: 4_500_000_000,
      autoSpendCapMinor: 25_000_000,
      dailySwarmCapMinor: 150_000_000,
      allowedCountries: ['DE', 'FR', 'NL'],
      minimumAgeYears: 18,
      swarmEpoch: 1,
      globalKillSwitch: false,
      lastKillSwitchAtIso: null,
      onboardingCompleted: false,
    });

    const baseCard = buildAgentCard({
      name: 'sub-agent-base-01',
      description: 'Market feed buyer on Base',
      badge: `${config.contracts.cis8004}:0:101`,
      genesisHash: config.genesisHash,
      cis8004Index: Number(config.contracts.cis8004),
      cis8Index: Number(config.contracts.cis8),
      swarmIndex: Number(config.contracts.swarmRegistry),
      namespace: 'eip155:8453',
      keyType: 'secp256k1-compressed',
      publicKeyHex: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      corporateLei: '5493001KJTIIGC8Y1R12',
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      allowedCategoriesMask: 3,
    });

    const solCard = buildAgentCard({
      name: 'sub-agent-sol-02',
      description: 'GPU compute buyer on Solana',
      badge: `${config.contracts.cis8004}:0:102`,
      genesisHash: config.genesisHash,
      cis8004Index: Number(config.contracts.cis8004),
      cis8Index: Number(config.contracts.cis8),
      swarmIndex: Number(config.contracts.swarmRegistry),
      namespace: 'solana:devnet',
      keyType: 'ed25519',
      publicKeyHex: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      corporateLei: '5493001KJTIIGC8Y1R12',
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      allowedCategoriesMask: 3,
    });

    const expiryIso = new Date(now.getTime() + 30 * 86_400_000).toISOString();
    store.subAgents.set('sub-agent-base-01', {
      agentId: 'sub-agent-base-01',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      handle: '@sub-agent-base-01',
      label: 'Market Data Buyer (Base)',
      badgeId: `${config.contracts.cis8004}:0:101`,
      chainType: 'evm-secp256k1',
      chainNamespace: 'eip155:8453',
      publicKeyHex: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      derivedAddress: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf',
      agentCardUrl: 'https://acme-capital.example/.well-known/sub-agent-base-01.json',
      agentCardHash: baseCard.metadataHashHex,
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      spentTodayMinor: 25_000_000,
      allowedCategories: 3,
      categories: ['Market Data', 'Cloud Compute'],
      status: 'Active',
      swarmEpoch: 1,
      expiresAtIso: expiryIso,
      cis8TxHash: sha256Hex('seed-cis8-sub-agent-base-01'),
      cis8004TxHash: sha256Hex('seed-cis8004-sub-agent-base-01'),
      policyTxHash: sha256Hex('seed-reg-base-01'),
    });

    store.subAgents.set('sub-agent-sol-02', {
      agentId: 'sub-agent-sol-02',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      handle: '@sub-agent-sol-02',
      label: 'Compute Procurement (Solana)',
      badgeId: `${config.contracts.cis8004}:0:102`,
      chainType: 'solana-ed25519',
      chainNamespace: 'solana:devnet',
      publicKeyHex: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      derivedAddress: 'FU6a9c8p3xV3x8K9w7Q4m2N5b1P8r6T9y2W4k3M7s9Lp',
      agentCardUrl: 'https://acme-capital.example/.well-known/sub-agent-sol-02.json',
      agentCardHash: solCard.metadataHashHex,
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      spentTodayMinor: 40_000_000,
      allowedCategories: 3,
      categories: ['Cloud Compute', 'Telemetry API'],
      status: 'Active',
      swarmEpoch: 1,
      expiresAtIso: expiryIso,
      cis8TxHash: sha256Hex('seed-cis8-sub-agent-sol-02'),
      cis8004TxHash: sha256Hex('seed-cis8004-sub-agent-sol-02'),
      policyTxHash: sha256Hex('seed-reg-sol-02'),
    });

    store.subAgents.set('sub-agent-nordic-01', {
      agentId: 'sub-agent-nordic-01',
      principalAccount: SECONDARY_PRINCIPAL_ACCOUNT,
      handle: '@sub-agent-nordic-01',
      label: 'Treasury Router (Base)',
      badgeId: `${config.contracts.cis8004}:0:201`,
      chainType: 'evm-secp256k1',
      chainNamespace: 'eip155:8453',
      publicKeyHex: '03f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      derivedAddress: '0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF',
      agentCardUrl: 'https://nordic-treasury.example/.well-known/agent-card.json',
      agentCardHash: sha256Hex('nordic-agent-card-v1'),
      perTxCapMinor: 25_000_000,
      dailyCapMinor: 150_000_000,
      spentTodayMinor: 0,
      allowedCategories: 1,
      categories: ['Market Data'],
      status: 'Active',
      swarmEpoch: 1,
      expiresAtIso: expiryIso,
      cis8TxHash: sha256Hex('seed-cis8-sub-agent-nordic-01'),
      cis8004TxHash: sha256Hex('seed-cis8004-sub-agent-nordic-01'),
      policyTxHash: sha256Hex('seed-reg-nordic-01'),
    });

    const predicates = [
      'dob <= 20081123 (18+)',
      'countryOfResidence in {CH,DE,FR,GB,NL}',
    ];
    for (const agent of store.subAgents.values()) {
      const ses = consentRouter.issueSessionReceipt({
        principalAccount: agent.principalAccount,
        agentId: agent.agentId,
        perTxAutoCapMinor: agent.perTxCapMinor,
        dailyCapMinor: agent.dailyCapMinor,
        allowedCategoriesMask: agent.allowedCategories,
        predicatesVerified: predicates,
        challengeBlockHash: block.blockHash,
        ttlSeconds: 86_400,
      });
      store.sessions.set(agent.agentId, ses);
    }

    const settledPayload = '{"telemetry_records":[{"station":"EGLL","visibilityM":9800}]}';
    const settledSha = sha256Hex(settledPayload);
    const seedSettled: ManagedEscrowRecord = {
      orderId: 4091,
      receiptId: 1,
      buyerPrincipal: DEFAULT_PRINCIPAL_ACCOUNT,
      subAgentKeyHex: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      sellerAccount: LEGIT_MERCHANT_ACCOUNT,
      sellerBadgeId: `${config.contracts.cis8004}:0:104`,
      sellerDomain: 'acme-data.io',
      amountMinor: 25_000_000,
      rail: 'cis2_teurq_escrow',
      expectedSchemaHash: defaultSchemaHash,
      requiredFieldMarker: '"telemetry_records":',
      committedPayloadSha256: settledSha,
      revealedPayloadSha256: settledSha,
      lockedAtIso: new Date(now.getTime() - 120_000).toISOString(),
      deadlineIso: new Date(now.getTime() - 60_000).toISOString(),
      status: 'Released',
      lockTxHash: sha256Hex('seed-lock-4091'),
      settleTxHash: sha256Hex('seed-settle-4091'),
      settledAtIso: new Date(now.getTime() - 114_000).toISOString(),
    };
    const seedExpired: ManagedEscrowRecord = {
      orderId: 4092,
      receiptId: 2,
      buyerPrincipal: DEFAULT_PRINCIPAL_ACCOUNT,
      subAgentKeyHex: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      sellerAccount: BAD_MERCHANT_ACCOUNT,
      sellerBadgeId: `${config.contracts.cis8004}:0:108`,
      sellerDomain: 'bad-feed.io',
      amountMinor: 40_000_000,
      rail: 'cis2_teurq_escrow',
      expectedSchemaHash: defaultSchemaHash,
      requiredFieldMarker: '"telemetry_records":',
      committedPayloadSha256: sha256Hex('expected-good-payload'),
      revealedPayloadSha256: null,
      lockedAtIso: new Date(now.getTime() - 90_000).toISOString(),
      deadlineIso: new Date(now.getTime() - 10_000).toISOString(),
      status: 'Locked',
      lockTxHash: sha256Hex('seed-lock-4092'),
      settleTxHash: null,
      settledAtIso: null,
    };
    const seedActive: ManagedEscrowRecord = {
      orderId: 4093,
      receiptId: 3,
      buyerPrincipal: DEFAULT_PRINCIPAL_ACCOUNT,
      subAgentKeyHex: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      sellerAccount: LEGIT_MERCHANT_ACCOUNT,
      sellerBadgeId: `${config.contracts.cis8004}:0:104`,
      sellerDomain: 'acme-data.io',
      amountMinor: 18_000_000,
      rail: 'cis2_teurq_escrow',
      expectedSchemaHash: defaultSchemaHash,
      requiredFieldMarker: '"telemetry_records":',
      committedPayloadSha256: null,
      revealedPayloadSha256: null,
      lockedAtIso: now.toISOString(),
      deadlineIso: new Date(now.getTime() + 120_000).toISOString(),
      status: 'Locked',
      lockTxHash: sha256Hex('seed-lock-4093'),
      settleTxHash: null,
      settledAtIso: null,
    };
    store.escrows.set(seedSettled.orderId, seedSettled);
    store.escrows.set(seedExpired.orderId, seedExpired);
    store.escrows.set(seedActive.orderId, seedActive);

    store.zkReceipts.push({
      receiptId: 'zk_seed_4091',
      verifierEndpoint: config.web3IdVerifierUrl,
      verificationMode: 'local_fallback',
      challengeHash: sha256Hex('seed-challenge-4091'),
      challengeBlockHash: block.blockHash,
      challengeBlockHeight: block.blockHeight,
      statementHash: sha256Hex('seed-statement-v1'),
      presentationSha256: sha256Hex('seed-presentation-4091'),
      predicatesVerified: predicates,
      rawPiiStored: false,
      verifiedAtIso: new Date(now.getTime() - 122_000).toISOString(),
    });

    store.blockedSybilByBadge.set(`${config.contracts.cis8004}:0:104`, 0);

    const seededLeiVc = issueSignedCorporateLeiVc({
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      corporateLei: '5493001KJTIIGC8Y1R12',
      entityName: 'Acme Quantitative Capital Ltd',
      jurisdiction: 'GB',
      network: config.network,
      maxAutoSpendMinor: config.defaultAutoSpendCapMinor,
      issuerPrivateKeyPem: keys.dossier.privateKeyPem,
      issuerPublicKeyHex: keys.dossier.publicKeyHex,
      credentialId: 'urn:uuid:5493001k-0000-4000-8000-acmecapital01',
      issuedAt: new Date(now.getTime() - 360_000),
    });
    store.leiCredentials.set(DEFAULT_PRINCIPAL_ACCOUNT, seededLeiVc);

    const seedAudit01Payload = {
      agentId: 'sub-agent-base-01',
      perTxCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
    };
    const seedAudit01Iso = new Date(now.getTime() - 300_000).toISOString();
    store.recordAudit({
      eventId: 'evt_seed_01',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      category: 'DELEGATION',
      summary: 'Registered @sub-agent-base-01 (Base secp256k1) with €50.00 auto-spend cap',
      txHash: sha256Hex('seed-reg-base-01'),
      actor: DEFAULT_PRINCIPAL_ACCOUNT,
      resource: `contract:${config.contracts.swarmRegistry},0`,
      network: `concordium:${config.network}`,
      payload: seedAudit01Payload,
      createdAtIso: seedAudit01Iso,
    });
    store.recordOutbox({
      outboxId: 'out_seed_01',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      eventType: 'DELEGATION',
      deliveryStatus: 'DELIVERED',
      payloadSha256: sha256Hex(canonicalizeJson(seedAudit01Payload)),
      summary: 'Registered @sub-agent-base-01 (Base secp256k1) with €50.00 auto-spend cap',
      createdAtIso: seedAudit01Iso,
    });

    const seedAudit02Payload = {
      orderId: 4091,
      amountMinor: 25_000_000,
      payloadSha256: settledSha,
    };
    const seedAudit02Iso = new Date(now.getTime() - 114_000).toISOString();
    store.recordAudit({
      eventId: 'evt_seed_02',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      category: 'ESCROW',
      summary: 'Settled Order #4091 (€25.00 tEURQ) to acme-data.io after on-chain SHA-256 reveal',
      txHash: seedSettled.settleTxHash,
      actor: '@sub-agent-base-01',
      resource: `contract:${config.contracts.escrow},0#4091`,
      network: `concordium:${config.network}`,
      payload: seedAudit02Payload,
      createdAtIso: seedAudit02Iso,
    });
    store.recordOutbox({
      outboxId: 'out_seed_02',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      eventType: 'ESCROW',
      deliveryStatus: 'DELIVERED',
      payloadSha256: sha256Hex(canonicalizeJson(seedAudit02Payload)),
      summary: 'Settled Order #4091 (€25.00 tEURQ) to acme-data.io after on-chain SHA-256 reveal',
      createdAtIso: seedAudit02Iso,
    });

    store.handshakes.push({
      traceId: 'tr_4091',
      orderRef: 'ord_4091',
      orderId: 4091,
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      agentHandle: '@sub-agent-base-01',
      merchantDomain: 'acme-data.io',
      amountMinor: 25_000_000,
      currency: 'tEURQ',
      status: 'SETTLED',
      steps: [
        {
          step: 'domain',
          label: 'Merchant Domain Verified',
          status: 'passed',
          detail: 'acme-data.io matched signed /.well-known/concordium-domain.json and CIS-8004 #104',
          proof: { badgeId: `${config.contracts.cis8004}:0:104`, preimageSha256: sha256Hex('acme-manifest') },
        },
        {
          step: 'eligibility',
          label: 'Eligibility Checked (Zero PII)',
          status: 'passed',
          detail: 'Verified Adult 18+ · UK/EU Resident via Standing ZK Session Receipt',
          proof: { blockHash: block.blockHash, rawPiiStored: 'false' },
        },
        {
          step: 'escrow',
          label: 'Safe-Deposit Locked',
          status: 'passed',
          detail: 'Locked €25.00 tEURQ in clearance_escrow (60s SLA window, €0.00 user gas)',
          proof: { lockTxHash: seedSettled.lockTxHash },
        },
        {
          step: 'reveal',
          label: 'Payload Revealed & Settled',
          status: 'passed',
          detail: 'On-chain SHA-256 verified and €25.00 tEURQ released to acme-data.io',
          proof: { payloadSha256: settledSha, settleTxHash: seedSettled.settleTxHash! },
        },
      ],
      createdAtIso: new Date(now.getTime() - 114_000).toISOString(),
    });

    store.spendInstruments.set('inst_base_market', {
      instrumentId: 'inst_base_market',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      label: 'Base Market Data Desk Allocation',
      assignedAgentHandle: '@sub-agent-base-01',
      rail: 'cis2_teurq_escrow',
      perTxLimitMinor: 50_000_000,
      monthlyLimitMinor: 2_500_000_000,
      spentMonthMinor: 412_500_000,
      allowedCategories: ['Market Data', 'Telemetry API'],
      status: 'Active',
      createdAtIso: new Date(now.getTime() - 7 * 86_400_000).toISOString(),
    });
    store.spendInstruments.set('inst_sol_compute', {
      instrumentId: 'inst_sol_compute',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      label: 'Solana H200 Inference Pool',
      assignedAgentHandle: '@sub-agent-sol-02',
      rail: 'cis2_teurq_escrow',
      perTxLimitMinor: 50_000_000,
      monthlyLimitMinor: 3_000_000_000,
      spentMonthMinor: 1_500_000_000,
      allowedCategories: ['Cloud Compute', 'Telemetry API'],
      status: 'Active',
      createdAtIso: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
    });
    store.spendInstruments.set('inst_plt_grid', {
      instrumentId: 'inst_plt_grid',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      label: 'Direct EURQ PLT Grid Reserve',
      assignedAgentHandle: '@sub-agent-base-01',
      rail: 'plt_direct',
      perTxLimitMinor: 35_000_000,
      monthlyLimitMinor: 1_200_000_000,
      spentMonthMinor: 140_000_000,
      allowedCategories: ['Energy Grid'],
      status: 'Active',
      createdAtIso: new Date(now.getTime() - 3 * 86_400_000).toISOString(),
    });

    for (const acc of [DEFAULT_PRINCIPAL_ACCOUNT, SECONDARY_PRINCIPAL_ACCOUNT]) {
      const p = store.principals.get(acc)!;
      store.sweepPolicies.set(acc, {
        principalAccount: acc,
        enabled: true,
        targetReserveMinor: 10_000_000_000,
        sweepThresholdMinor: 25_000_000_000,
        custodianName: 'SEB Institutional Custody Frankfurt',
        custodianIbanMasked: 'DE89 •••• •••• •••• 4410',
        settlementRail: 'EURQ_PLT',
        schedule: 'EOD_1700_CET',
        lastSweepAtIso: new Date(now.getTime() - 14 * 3_600_000).toISOString(),
      });
      store.orgSettings.set(acc, {
        principalAccount: acc,
        legalEntityName: p.entityName,
        corporateLei: p.corporateLei,
        jurisdiction: p.jurisdiction,
        samlSsoEnabled: true,
        samlIdpEntityId: 'urn:okta:enterprise:clearance-treasury',
        scimDirectorySync: true,
        hardwarePasskeyRequired: true,
        dualControlThresholdMinor: p.autoSpendCapMinor,
        dossierRetentionYears: 10,
        updatedAtIso: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
      });
    }

    store.spendPolicyRules.set('pol_tier1_auto', {
      ruleId: 'pol_tier1_auto',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      name: 'Tier 1 Standing ZK Micro-Clearing',
      priority: 1,
      minAmountMinor: 0,
      maxAmountMinor: 50_000_000,
      categories: ['Market Data', 'Cloud Compute', 'Telemetry API', 'Energy Grid'],
      action: 'AUTO_APPROVE_ZK',
      approverRole: 'Standing Web3ID Session',
      enabled: true,
      updatedAtIso: new Date(now.getTime() - 4 * 86_400_000).toISOString(),
    });
    store.spendPolicyRules.set('pol_tier2_cosign', {
      ruleId: 'pol_tier2_cosign',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      name: 'Tier 2 Principal Hardware Co-Sign',
      priority: 2,
      minAmountMinor: 50_000_001,
      maxAmountMinor: 5_000_000_000,
      categories: ['Market Data', 'Cloud Compute', 'Telemetry API'],
      action: 'REQUIRE_HUMAN_402',
      approverRole: 'Treasury Principal',
      enabled: true,
      updatedAtIso: new Date(now.getTime() - 4 * 86_400_000).toISOString(),
    });
    store.spendPolicyRules.set('pol_tier3_ceiling', {
      ruleId: 'pol_tier3_ceiling',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      name: 'Tier 3 Autonomous Treasury Ceiling',
      priority: 3,
      minAmountMinor: 5_000_000_001,
      maxAmountMinor: null,
      categories: ['ALL'],
      action: 'HARD_BLOCK',
      approverRole: 'Board Dual-Custody Required',
      enabled: true,
      updatedAtIso: new Date(now.getTime() - 4 * 86_400_000).toISOString(),
    });

    const seededFirewallRules = [
      {
        ruleId: 'FW-ORIGIN-01',
        title: 'Strict .well-known Origin & Ed25519 Manifest Binding',
        category: 'ORIGIN' as const,
        expression: 'request.origin == manifest.domain && ed25519.verify(manifest, cis8004.owner_key)',
        httpRejectionCode: 'HTTP 403 DOMAIN_IDENTITY_MISMATCH',
        enforcement: 'ENFORCED' as const,
        hits30d: 142,
        lastTriggeredIso: new Date(now.getTime() - 180_000).toISOString(),
      },
      {
        ruleId: 'FW-ZK-02',
        title: 'Block-Hash Freshness & 18+ UK/EU Eligibility Gate',
        category: 'ZK_SESSION' as const,
        expression: 'chain.head - proof.block_height <= 15 && zk.age >= 18 && zk.country in principal.allowed',
        httpRejectionCode: 'HTTP 401 ZK_PROOF_STALE_OR_REPLAYED',
        enforcement: 'ENFORCED' as const,
        hits30d: 39,
        lastTriggeredIso: new Date(now.getTime() - 920_000).toISOString(),
      },
      {
        ruleId: 'FW-EPOCH-03',
        title: 'O(1) Swarm Epoch Barrier & 60s Sponsor Expiry Clamp',
        category: 'EPOCH' as const,
        expression: 'agent.swarm_epoch == principal.swarm_epoch && tx.expiry_secs <= 60',
        httpRejectionCode: 'HTTP 403 SWARM_KILL_SWITCH_ACTIVE',
        enforcement: 'ENFORCED' as const,
        hits30d: 18,
        lastTriggeredIso: new Date(now.getTime() - 3_400_000).toISOString(),
      },
      {
        ruleId: 'FW-SCHEMA-04',
        title: 'Commit-Reveal SHA-256 Preimage & JSON Schema Guard',
        category: 'ESCROW_SCHEMA' as const,
        expression: 'sha256(reveal.payload) == lock.commit_hash && bytes(reveal.payload) >= 16',
        httpRejectionCode: 'HTTP 422 ESCROW_PREIMAGE_MISMATCH',
        enforcement: 'ENFORCED' as const,
        hits30d: 24,
        lastTriggeredIso: new Date(now.getTime() - 5_100_000).toISOString(),
      },
      {
        ruleId: 'FW-SYBIL-05',
        title: 'Two-Tier Owner Account + HMAC Identity Nullifier Dedup',
        category: 'SYBIL' as const,
        expression: '!seen(badge, buyer.owner_account) && !seen(badge, hmac_nullifier(credential))',
        httpRejectionCode: 'HTTP 409 DUPLICATE_OWNER_OR_NULLIFIER',
        enforcement: 'ENFORCED' as const,
        hits30d: 2024,
        lastTriggeredIso: new Date(now.getTime() - 7_200_000).toISOString(),
      },
    ];
    for (const rule of seededFirewallRules) {
      store.firewallRules.set(rule.ruleId, rule);
    }

    store.apiKeys.set('key_prod_swarm', {
      keyId: 'key_prod_swarm',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      name: 'Production Swarm Gateway',
      prefix: 'clr_live_9f84c2...e1a4',
      environment: 'live',
      scopes: ['x402:checkout', 'swarm:read', 'escrow:write'],
      status: 'Active',
      lastUsedIso: new Date(now.getTime() - 42_000).toISOString(),
      createdAtIso: new Date(now.getTime() - 21 * 86_400_000).toISOString(),
    });
    store.apiKeys.set('key_ci_sandbox', {
      keyId: 'key_ci_sandbox',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      name: 'CI Firewall Regression Runner',
      prefix: 'clr_test_3a12b8...77c0',
      environment: 'test',
      scopes: ['red-team:execute', 'domain:verify', 'compliance:read'],
      status: 'Active',
      lastUsedIso: new Date(now.getTime() - 640_000).toISOString(),
      createdAtIso: new Date(now.getTime() - 12 * 86_400_000).toISOString(),
    });

    store.webhookEndpoints.set('wh_treasury_siem', {
      endpointId: 'wh_treasury_siem',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      url: 'https://treasury-hooks.acme-capital.example/v1/clearance-events',
      signingSecretMasked: 'whsec_ed25519_••••••••••••9c2a',
      subscribedEvents: ['ESCROW', 'CONSENT', 'KILL_SWITCH', 'DOMAIN', 'DELEGATION'],
      status: 'Active',
      successRatePct: 99.94,
      createdAtIso: new Date(now.getTime() - 30 * 86_400_000).toISOString(),
    });

    store.requestLogs.push(
      {
        logId: 'req_4091_settle',
        method: 'POST',
        path: '/api/v1/x402/checkout',
        statusCode: 200,
        latencyMs: 18.4,
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        traceRef: 'tr_4091',
        summary: 'Settled Order #4091 (25.00 tEURQ) to acme-data.io',
        createdAtIso: new Date(now.getTime() - 114_000).toISOString(),
      },
      {
        logId: 'req_spoof_block',
        method: 'POST',
        path: '/api/v1/domain/verify',
        statusCode: 403,
        latencyMs: 5.8,
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        traceRef: 'tr_spoof_01',
        summary: 'DOMAIN_IDENTITY_MISMATCH on acme-data-verify.io',
        createdAtIso: new Date(now.getTime() - 210_000).toISOString(),
      },
      {
        logId: 'req_dossier_verify',
        method: 'POST',
        path: '/api/v1/compliance/verify',
        statusCode: 200,
        latencyMs: 4.1,
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        traceRef: 'dos_verify_01',
        summary: 'Verified RFC 8785 Ed25519 dossier signature',
        createdAtIso: new Date(now.getTime() - 480_000).toISOString(),
      },
    );

    store.supportCases.push({
      caseId: 'CASE-2041',
      principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
      severity: 'P3',
      category: 'Domain Verification',
      subject: 'Pre-production manifest key rotation window for bloomberg-feed.io',
      description: 'Coordinating dual-key overlap in /.well-known/concordium-domain.json ahead of Q1 certificate renewal.',
      requesterEmail: 'm.lindqvist@acme-capital.example',
      diagnosticRef: 'evt_seed_02',
      status: 'Resolved',
      slaTargetMinutes: 60,
      createdAtIso: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    });

    const seededMembers = [
      {
        memberId: 'mem_01',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        fullName: 'Maja Lindqvist',
        email: 'm.lindqvist@acme-capital.example',
        role: 'Treasury Principal' as const,
        mfaMethod: 'YubiKey WebAuthn' as const,
        status: 'Active' as const,
        joinedAtIso: new Date(now.getTime() - 90 * 86_400_000).toISOString(),
      },
      {
        memberId: 'mem_02',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        fullName: 'Henrik Lindholm',
        email: 'h.lindholm@acme-capital.example',
        role: 'Policy Architect' as const,
        mfaMethod: 'Passkey Enclave' as const,
        status: 'Active' as const,
        joinedAtIso: new Date(now.getTime() - 64 * 86_400_000).toISOString(),
      },
      {
        memberId: 'mem_03',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        fullName: 'Sofia Bergstrom',
        email: 's.bergstrom@acme-capital.example',
        role: 'Security Auditor' as const,
        mfaMethod: 'SAML Hardware MFA' as const,
        status: 'Active' as const,
        joinedAtIso: new Date(now.getTime() - 45 * 86_400_000).toISOString(),
      },
      {
        memberId: 'mem_04',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        fullName: 'Erik Sundqvist',
        email: 'e.sundqvist@acme-capital.example',
        role: 'Developer' as const,
        mfaMethod: 'Passkey Enclave' as const,
        status: 'Invited' as const,
        joinedAtIso: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
      },
    ];
    for (const mem of seededMembers) {
      store.teamMembers.set(mem.memberId, mem);
    }

    store.billingInvoices.push(
      {
        invoiceId: 'INV-2026-11',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        periodLabel: 'Nov 2026',
        planName: 'Clearing Desk Institutional',
        baseFeeMinor: 950_000_000,
        meteredClearingFeeMinor: 247_140_000,
        sponsoredGasCreditMinor: 50_000_000,
        totalMinor: 1_197_140_000,
        status: 'Paid',
        issuedAtIso: new Date(now.getTime() - 9 * 86_400_000).toISOString(),
      },
      {
        invoiceId: 'INV-2026-10',
        principalAccount: DEFAULT_PRINCIPAL_ACCOUNT,
        periodLabel: 'Oct 2026',
        planName: 'Clearing Desk Institutional',
        baseFeeMinor: 950_000_000,
        meteredClearingFeeMinor: 214_800_000,
        sponsoredGasCreditMinor: 50_000_000,
        totalMinor: 1_164_800_000,
        status: 'Paid',
        issuedAtIso: new Date(now.getTime() - 39 * 86_400_000).toISOString(),
      },
    );
  };

  seed();

  return {
    config,
    store,
    pgMirror,
    simulator,
    registry,
    domainVerifier,
    zkVerifier,
    consentRouter,
    sponsor,
    lockProvider,
    nullifierService,
    dossierExporter,
    slaWatcher,
    liveChain,
    merchants,
    keys,
    events,
    emitSse,
    logAudit,
    resetDemoState: seed,
    getPrincipalOrDefault(account?: string) {
      if (account && store.principals.has(account)) return account;
      return DEFAULT_PRINCIPAL_ACCOUNT;
    },
  };
}
