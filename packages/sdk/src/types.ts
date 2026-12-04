export type ChainType = 'evm-secp256k1' | 'solana-ed25519';

export type ResolutionSource = 'mcp_primary' | 'grpc_direct_fallback' | 'offline_simulator';

export type SettlementRailKind = 'cis2_teurq_escrow' | 'native_ccd_escrow' | 'plt_direct';

export interface ContractAddressRef {
  readonly index: bigint;
  readonly subindex: bigint;
}

export interface ApiErrorEnvelope {
  readonly code: string;
  readonly message: string;
  readonly status: number;
  readonly requestId?: string;
  readonly remediation?: string;
  readonly details?: Record<string, unknown>;
}

export class ClearanceError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly remediation?: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status: number,
    remediation?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ClearanceError';
    this.code = code;
    this.status = status;
    this.remediation = remediation;
    this.details = details;
  }

  toEnvelope(requestId?: string): ApiErrorEnvelope {
    return {
      code: this.code,
      message: this.message,
      status: this.status,
      ...(requestId ? { requestId } : {}),
      ...(this.remediation ? { remediation: this.remediation } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export interface ExternalKeyRef {
  readonly namespace: string;
  readonly keyType: 'secp256k1-compressed' | 'ed25519';
  readonly publicKeyHex: string;
  readonly derivedAddress: string;
}

export interface AgentCardDocument {
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly badge: string;
  readonly registry: string;
  readonly externalReference: {
    readonly contractAddress: string;
    readonly namespace: string;
    readonly keyType: 'secp256k1-compressed' | 'ed25519';
    readonly publicKey: string;
  };
  readonly supportedTrust: readonly string[];
  readonly policy: {
    readonly swarmContract: string;
    readonly principalAccount: string;
    readonly corporateLei: string;
    readonly perTxCapMinor: string;
    readonly dailyCapMinor: string;
    readonly currency: string;
    readonly allowedCategoriesMask: number;
  };
}

export interface DomainManifest {
  readonly schemaVersion: 1;
  readonly domain: string;
  readonly badgeId: string;
  readonly ownerAccount: string;
  readonly contractIndex: number;
  readonly contractSubindex: number;
  readonly agentCardUrl: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly nonce: string;
  readonly publicKeyHex: string;
  readonly signatureHex: string;
}

export interface ZkAtomicRangeStatement {
  readonly type: 'AttributeInRange';
  readonly attributeTag: 'dob';
  readonly lower: string;
  readonly upper: string;
}

export interface ZkAtomicSetStatement {
  readonly type: 'AttributeInSet';
  readonly attributeTag: 'countryOfResidence';
  readonly set: readonly string[];
}

export interface ZkRevealStatement {
  readonly type: 'RevealAttribute';
  readonly attributeTag: string;
}

export type ZkStatementItem = ZkAtomicRangeStatement | ZkAtomicSetStatement | ZkRevealStatement;

export interface ComplianceZkStatement {
  readonly idQualifier: {
    readonly type: 'cred';
    readonly issuers: readonly number[];
  };
  readonly statement: readonly ZkStatementItem[];
}

export interface ZkVerificationReceipt {
  readonly receiptId: string;
  readonly verifierEndpoint: string;
  readonly verificationMode: 'hosted_testnet' | 'local_fallback';
  readonly challengeHash: string;
  readonly challengeBlockHash: string;
  readonly challengeBlockHeight: number;
  readonly statementHash: string;
  readonly presentationSha256: string;
  readonly predicatesVerified: readonly string[];
  readonly rawPiiStored: false;
  readonly verifiedAtIso: string;
}

export interface StandingSessionReceipt {
  readonly sessionId: string;
  readonly principalAccount: string;
  readonly agentId: string;
  readonly perTxAutoCapMinor: number;
  readonly dailyCapMinor: number;
  readonly allowedCategoriesMask: number;
  readonly predicatesVerified: readonly string[];
  readonly challengeBlockHash: string;
  readonly issuedAtIso: string;
  readonly expiresAtIso: string;
  readonly signerPublicKeyHex: string;
  readonly signatureHex: string;
}

export interface X402ChallengePayload {
  readonly x402Version: '1.0';
  readonly orderId: string;
  readonly numericOrderId: number;
  readonly skuId: string;
  readonly amountMinor: number;
  readonly currency: 'tEURQ' | 'CCD' | 'EURQ';
  readonly settlementRail: SettlementRailKind;
  readonly sellerDomain: string;
  readonly sellerBadgeId: string;
  readonly sellerAccount: string;
  readonly escrowContract: string;
  readonly tokenContract: string;
  readonly domainManifestUrl: string;
  readonly agentCardUrl: string;
  readonly recentBlockHash: string;
  readonly recentBlockHeight: number;
  readonly zkChallengeHash: string;
  readonly requiredZkStatements: ComplianceZkStatement;
  readonly expiresAtIso: string;
}

export const REGULATORY_CITATIONS = {
  euAiActArticle12: 'EU AI Act Article 12 (Regulation (EU) 2024/1689)',
  ukOnlineSafetyAct:
    'UK Online Safety Act 2023 (£18 million or 10% of qualifying worldwide revenue)',
} as const;
