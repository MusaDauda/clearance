export interface AppConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl?: string;
  readonly walletOrigin?: string;
  readonly network: 'testnet' | 'mainnet';
  readonly offlineMode: boolean;
  readonly grpcHost: string;
  readonly grpcPort: number;
  readonly grpcTimeoutMs: number;
  readonly genesisHash: string;
  readonly teurqModuleReference?: string;
  readonly cis8ModuleReference?: string;
  readonly cis8004ModuleReference?: string;
  readonly swarmModuleReference?: string;
  readonly escrowModuleReference?: string;
  readonly dossierSigningKeyPem?: string;
  readonly operatorAccount?: string;
  readonly operatorSigningKeyHex?: string;
  readonly sellerAccount?: string;
  readonly sellerSigningKeyHex?: string;
  readonly hostedAgentMaxRunsPerHour: number;
  readonly agentRegistryMcpUrl: string;
  readonly web3IdVerifierUrl: string;
  readonly contracts: {
    readonly cis8: bigint;
    readonly cis8004: bigint;
    readonly swarmRegistry: bigint;
    readonly cis2Teurq: bigint;
    readonly escrow: bigint;
    readonly reputation: bigint;
  };
  readonly nullifierPepperHex: string;
  readonly sponsorMaxTxPerHour: number;
  readonly sponsorDailyGasCapMicroCcd: bigint;
  readonly sponsorMaxExpirySeconds: number;
  readonly defaultAutoSpendCapMinor: number;
  readonly defaultDailySwarmCapMinor: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    host: env.API_HOST ?? '127.0.0.1',
    port: Number(env.API_PORT ?? env.PORT ?? '8001'),
    databaseUrl: env.DATABASE_URL && env.USE_POSTGRES === 'true' ? env.DATABASE_URL : undefined,
    walletOrigin: env.CLEARANCE_WALLET_ORIGIN?.trim() || undefined,
    network: env.CLEARANCE_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
    offlineMode: env.CLEARANCE_OFFLINE_MODE !== 'false',
    grpcHost: env.CONCORDIUM_GRPC_HOST ?? 'grpc.testnet.concordium.com',
    grpcPort: Number(env.CONCORDIUM_GRPC_PORT ?? '20000'),
    grpcTimeoutMs: Number(env.CONCORDIUM_GRPC_TIMEOUT_MS ?? '10000'),
    genesisHash:
      env.CONCORDIUM_GENESIS_HASH ??
      '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796',
    teurqModuleReference: env.CIS2_TEURQ_MODULE_REFERENCE?.trim().toLowerCase(),
    cis8ModuleReference: env.CIS8_MODULE_REFERENCE?.trim().toLowerCase(),
    cis8004ModuleReference: env.CIS8004_MODULE_REFERENCE?.trim().toLowerCase(),
    swarmModuleReference:
      env.SWARM_REGISTRY_MODULE_REFERENCE?.trim().toLowerCase() ||
      'c0a25cbb02838048161f3515490af017f903942926ac759f870f70310028e3ea',
    escrowModuleReference: env.ESCROW_MODULE_REFERENCE?.trim().toLowerCase(),
    dossierSigningKeyPem: env.CLEARANCE_DOSSIER_SIGNING_KEY_PEM?.replace(/\\n/g, '\n').trim() || undefined,
    operatorAccount: env.CLEARANCE_OPERATOR_ACCOUNT?.trim() || undefined,
    operatorSigningKeyHex: env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX?.trim() || undefined,
    sellerAccount: env.CLEARANCE_SELLER_ACCOUNT?.trim() || undefined,
    sellerSigningKeyHex: env.CLEARANCE_SELLER_SIGNING_KEY_HEX?.trim() || undefined,
    hostedAgentMaxRunsPerHour: Number(env.CLEARANCE_HOSTED_MAX_RUNS_PER_HOUR ?? '20'),
    agentRegistryMcpUrl:
      env.AGENT_REGISTRY_MCP_URL ?? 'https://agent-registry-mcp.concordium.com',
    web3IdVerifierUrl:
      env.WEB3ID_VERIFIER_URL ?? 'https://web3id-verifier.testnet.concordium.com/v0/verify',
    contracts: {
      cis8: BigInt(env.CIS8_CONTRACT_INDEX ?? '12801'),
      cis8004: BigInt(env.CIS8004_CONTRACT_INDEX ?? '12802'),
      swarmRegistry: BigInt(env.SWARM_REGISTRY_CONTRACT_INDEX ?? '12850'),
      cis2Teurq: BigInt(env.CIS2_TEURQ_CONTRACT_INDEX ?? '12851'),
      escrow: BigInt(env.ESCROW_CONTRACT_INDEX ?? '12852'),
      reputation: BigInt(env.REPUTATION_CONTRACT_INDEX ?? '12853'),
    },
    nullifierPepperHex:
      env.CLEARANCE_NULLIFIER_PEPPER ??
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    sponsorMaxTxPerHour: Number(env.SPONSOR_MAX_TX_PER_HOUR ?? '30'),
    sponsorDailyGasCapMicroCcd: BigInt(env.SPONSOR_DAILY_GAS_CAP_MICRO_CCD ?? '5000000'),
    sponsorMaxExpirySeconds: Number(env.SPONSOR_MAX_EXPIRY_SECONDS ?? '60'),
    defaultAutoSpendCapMinor: Number(env.DEFAULT_AUTO_SPEND_CAP_MINOR ?? '50000000'),
    defaultDailySwarmCapMinor: Number(env.DEFAULT_DAILY_SWARM_CAP_MINOR ?? '200000000'),
  };
}
