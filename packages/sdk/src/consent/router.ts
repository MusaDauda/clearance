import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { canonicalizeJson } from '../crypto/jcs.js';
import { ClearanceError, type StandingSessionReceipt } from '../types.js';

export const DEFAULT_AUTO_SPEND_CAP_MINOR = 50_000_000; // €50.00 (6 decimals)
export const DEFAULT_DAILY_CAP_MINOR = 200_000_000; // €200.00
export const MAX_SESSION_TTL_SECONDS = 86_400; // 24 hours

export type ConsentDecision =
  | {
      readonly decision: 'AUTO_APPROVED_ZK_SESSION';
      readonly tier: 1;
      readonly sessionId: string;
      readonly remainingDailyMinor: number;
    }
  | {
      readonly decision: 'HUMAN_CONSENT_REQUIRED';
      readonly tier: 2;
      readonly escalationId: string;
      readonly reason: string;
      readonly requiredEntrypoint: 'approve_high_value_order';
      readonly amountMinor: number;
      readonly thresholdMinor: number;
    };

export interface ConsentRouterConfig {
  readonly signerPrivateKeyPem: string;
  readonly signerPublicKeyHex: string;
}

export class ConsentRouter {
  private readonly privateKeyPem: string;
  private readonly publicKeyHex: string;
  private readonly revokedSessions = new Set<string>();
  private readonly dailySpendByAgent = new Map<string, number>();

  constructor(config: ConsentRouterConfig) {
    this.privateKeyPem = config.signerPrivateKeyPem;
    this.publicKeyHex = config.signerPublicKeyHex.toLowerCase();
  }

  issueSessionReceipt(params: {
    readonly principalAccount: string;
    readonly agentId: string;
    readonly perTxAutoCapMinor?: number;
    readonly dailyCapMinor?: number;
    readonly allowedCategoriesMask?: number;
    readonly predicatesVerified: readonly string[];
    readonly challengeBlockHash: string;
    readonly ttlSeconds?: number;
    readonly now?: Date;
  }): StandingSessionReceipt {
    const ttl = Math.min(Math.max(params.ttlSeconds ?? 900, 60), MAX_SESSION_TTL_SECONDS);
    const now = params.now ?? new Date();
    const expires = new Date(now.getTime() + ttl * 1000);

    const unsigned = {
      agentId: params.agentId,
      allowedCategoriesMask: params.allowedCategoriesMask ?? 0b111,
      challengeBlockHash: params.challengeBlockHash,
      dailyCapMinor: params.dailyCapMinor ?? DEFAULT_DAILY_CAP_MINOR,
      expiresAtIso: expires.toISOString(),
      issuedAtIso: now.toISOString(),
      perTxAutoCapMinor: params.perTxAutoCapMinor ?? DEFAULT_AUTO_SPEND_CAP_MINOR,
      predicatesVerified: [...params.predicatesVerified],
      principalAccount: params.principalAccount,
      sessionId: `ses_${randomUUID().slice(0, 12)}`,
      signerPublicKeyHex: this.publicKeyHex,
    };

    const signatureHex = sign(
      null,
      Buffer.from(canonicalizeJson(unsigned), 'utf8'),
      createPrivateKey(this.privateKeyPem),
    ).toString('hex');

    return { ...unsigned, signatureHex };
  }

  verifyReceiptSignature(receipt: StandingSessionReceipt): boolean {
    try {
      const { signatureHex, ...unsigned } = receipt;
      const pub = Buffer.from(this.publicKeyHex, 'hex');
      const sig = Buffer.from(signatureHex, 'hex');
      if (pub.length !== 32 || sig.length !== 64) return false;
      const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]);
      return verify(
        null,
        Buffer.from(canonicalizeJson(unsigned), 'utf8'),
        createPublicKey({ key: spki, format: 'der', type: 'spki' }),
        sig,
      );
    } catch {
      return false;
    }
  }

  revokeSession(sessionId: string): void {
    this.revokedSessions.add(sessionId);
  }

  revokeAllForPrincipal(receipts: readonly StandingSessionReceipt[]): number {
    let count = 0;
    for (const r of receipts) {
      if (!this.revokedSessions.has(r.sessionId)) {
        this.revokedSessions.add(r.sessionId);
        count += 1;
      }
    }
    return count;
  }

  evaluateOrder(params: {
    readonly receipt: StandingSessionReceipt;
    readonly amountMinor: number;
    readonly categoryBit?: number;
    readonly humanApproved?: boolean;
    readonly commitSpend?: boolean;
    readonly now?: Date;
  }): ConsentDecision {
    const { receipt, amountMinor, categoryBit = 1, humanApproved = false, commitSpend = true } = params;
    if (this.revokedSessions.has(receipt.sessionId)) {
      throw new ClearanceError('SESSION_REVOKED', 'Standing eligibility session was revoked', 403);
    }
    if (!this.verifyReceiptSignature(receipt)) {
      throw new ClearanceError('INVALID_SESSION_RECEIPT', 'Standing session signature is invalid', 401);
    }
    const nowMs = (params.now ?? new Date()).getTime();
    if (nowMs > Date.parse(receipt.expiresAtIso)) {
      throw new ClearanceError('SESSION_EXPIRED', 'Standing eligibility session has expired', 401);
    }

    if (categoryBit !== 0 && (receipt.allowedCategoriesMask & categoryBit) === 0 && !humanApproved) {
      return {
        decision: 'HUMAN_CONSENT_REQUIRED',
        tier: 2,
        escalationId: `esc_${randomUUID().slice(0, 10)}`,
        reason: 'Merchant category outside autonomous standing session policy',
        requiredEntrypoint: 'approve_high_value_order',
        amountMinor,
        thresholdMinor: receipt.perTxAutoCapMinor,
      };
    }

    const spent = this.dailySpendByAgent.get(receipt.agentId) ?? 0;

    if (!humanApproved && amountMinor > receipt.perTxAutoCapMinor) {
      return {
        decision: 'HUMAN_CONSENT_REQUIRED',
        tier: 2,
        escalationId: `esc_${randomUUID().slice(0, 10)}`,
        reason: `Order amount exceeds per-transaction auto-spend threshold (€${(receipt.perTxAutoCapMinor / 1_000_000).toFixed(2)})`,
        requiredEntrypoint: 'approve_high_value_order',
        amountMinor,
        thresholdMinor: receipt.perTxAutoCapMinor,
      };
    }

    if (!humanApproved && spent + amountMinor > receipt.dailyCapMinor) {
      return {
        decision: 'HUMAN_CONSENT_REQUIRED',
        tier: 2,
        escalationId: `esc_${randomUUID().slice(0, 10)}`,
        reason: 'Order would exceed daily autonomous swarm spending allowance',
        requiredEntrypoint: 'approve_high_value_order',
        amountMinor,
        thresholdMinor: receipt.dailyCapMinor - spent,
      };
    }

    const nextSpent = humanApproved ? spent : spent + amountMinor;
    if (commitSpend && !humanApproved) {
      this.dailySpendByAgent.set(receipt.agentId, nextSpent);
    }

    return {
      decision: 'AUTO_APPROVED_ZK_SESSION',
      tier: 1,
      sessionId: receipt.sessionId,
      remainingDailyMinor: Math.max(0, receipt.dailyCapMinor - nextSpent),
    };
  }
}
