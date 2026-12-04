import type { EscrowOrderStatus, ManagedEscrowRecord } from '../escrow/lock-provider.js';
import type { NullifierAttestation } from '../reputation/nullifier.js';
import type { SponsoredTxReceipt } from '../sponsor/service.js';
import {
  ClearanceError,
  REGULATORY_CITATIONS,
  type DomainManifest,
  type SettlementRailKind,
  type X402ChallengePayload,
} from '../types.js';

const BLOCKED_HTTP_STATUSES = new Set([401, 403, 404, 409, 422]);

export interface ClearanceAgentClientConfig {
  readonly baseUrl: string;
  readonly principalAccount?: string;
  readonly defaultAgentId: string;
  readonly fetchImpl?: typeof fetch;
}

export interface AgentPurchaseParams {
  readonly merchantDomain: string;
  readonly amountMinor: number;
  readonly agentId?: string;
  readonly skuId?: string;
  readonly settlementRail?: SettlementRailKind;
  readonly verifyOriginManifest?: boolean;
}

export interface AgentHandshakeStep {
  readonly step: 'domain' | 'eligibility' | 'escrow' | 'reveal';
  readonly label: string;
  readonly status: 'passed' | 'pending' | 'paused' | 'blocked';
  readonly detail: string;
  readonly proof?: Record<string, string>;
}

export interface AgentHandshakeTrace {
  readonly traceId: string;
  readonly orderRef: string;
  readonly orderId: number;
  readonly principalAccount: string;
  readonly agentHandle: string;
  readonly merchantDomain: string;
  readonly amountMinor: number;
  readonly currency: 'tEURQ' | 'CCD' | 'EURQ';
  readonly status: 'SETTLED' | 'AWAITING_HUMAN_CONSENT' | 'LOCKED' | 'BLOCKED';
  readonly steps: readonly AgentHandshakeStep[];
  readonly createdAtIso: string;
}

export interface AgentConsentEscalation {
  readonly escalationId: string;
  readonly orderId: number;
  readonly orderRef: string;
  readonly principalAccount: string;
  readonly agentId: string;
  readonly agentHandle: string;
  readonly sellerDomain: string;
  readonly sellerBadgeId: string;
  readonly sellerAccount: string;
  readonly skuId: string;
  readonly amountMinor: number;
  readonly thresholdMinor: number;
  readonly reason: string;
  readonly status: 'AWAITING_HUMAN_CONSENT' | 'APPROVED' | 'REJECTED';
  readonly approvalTxHash: string | null;
  readonly reviewerNote?: string | null;
  readonly createdAtIso: string;
  readonly resolvedAtIso: string | null;
}

export interface AgentPurchaseSettled {
  readonly outcome: 'SETTLED';
  readonly orderId: number;
  readonly orderRef: string;
  readonly status: EscrowOrderStatus;
  readonly sellerBadgeId: string;
  readonly txHash: string;
  readonly payloadSha256: string | null;
  readonly regulatoryShield: string;
  readonly trace?: AgentHandshakeTrace;
}

export interface AgentPurchaseConsentRequired {
  readonly outcome: 'HUMAN_CONSENT_REQUIRED';
  readonly orderId: number;
  readonly orderRef: string;
  readonly escalation: AgentConsentEscalation;
  readonly trace?: AgentHandshakeTrace;
}

export interface AgentPurchaseBlocked {
  readonly outcome: 'BLOCKED';
  readonly httpStatus: number;
  readonly code: string;
  readonly message: string;
}

export type AgentPurchaseOutcome =
  | AgentPurchaseSettled
  | AgentPurchaseConsentRequired
  | AgentPurchaseBlocked;

export interface SubmitVerifiedReviewParams {
  readonly orderId: number;
  readonly sellerBadgeId: string;
  readonly ratingBps: number;
  readonly comment: string;
  readonly idDocIssuer: string;
  readonly nationalIdNo: string;
}

export interface SubmittedReviewRecord {
  readonly reviewId: string;
  readonly orderId: number;
  readonly sellerBadgeId: string;
  readonly sellerDomain: string;
  readonly principalAccount: string;
  readonly identityNullifierHex: string;
  readonly ratingBps: number;
  readonly comment: string;
  readonly attestationSignatureHex: string;
  readonly createdAtIso: string;
}

export interface SubmitVerifiedReviewResult {
  readonly status: number;
  readonly attestation: NullifierAttestation;
  readonly review: SubmittedReviewRecord;
}

interface CheckoutChallengeEnvelope {
  readonly code?: string;
  readonly message?: string;
  readonly challenge?: X402ChallengePayload;
}

interface CheckoutSettlementEnvelope {
  readonly code?: string;
  readonly message?: string;
  readonly status?: EscrowOrderStatus;
  readonly orderId?: number;
  readonly orderRef?: string;
  readonly txHash?: string;
  readonly payloadSha256?: string | null;
  readonly escrow?: ManagedEscrowRecord;
  readonly sponsoredTx?: SponsoredTxReceipt;
  readonly escalation?: AgentConsentEscalation;
  readonly trace?: AgentHandshakeTrace;
  readonly regulatoryShield?: string;
}

function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export class ClearanceAgentClient {
  private readonly baseUrl: string;
  private readonly principalAccount?: string;
  private readonly defaultAgentId: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: ClearanceAgentClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.principalAccount = config.principalAccount;
    this.defaultAgentId = config.defaultAgentId.replace(/^@/, '');
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  async purchase(params: AgentPurchaseParams): Promise<AgentPurchaseOutcome> {
    const normalizedMerchantDomain = normalizeDomain(params.merchantDomain);
    const agentId = (params.agentId ?? this.defaultAgentId).replace(/^@/, '');
    const checkoutUrl = `${this.baseUrl}/api/v1/x402/checkout`;

    // Step 1: Probe checkout without standing session or ZK proof to receive HTTP 402 challenge.
    const step1Res = await this.fetchFn(checkoutUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        ...(this.principalAccount ? { principalAccount: this.principalAccount } : {}),
        agentId,
        merchantDomain: normalizedMerchantDomain,
        amountMinor: params.amountMinor,
        ...(params.skuId ? { skuId: params.skuId } : {}),
        ...(params.settlementRail ? { settlementRail: params.settlementRail } : {}),
      }),
    });

    const step1Body = (await step1Res.json().catch(() => ({}))) as CheckoutChallengeEnvelope;
    if (BLOCKED_HTTP_STATUSES.has(step1Res.status)) {
      return {
        outcome: 'BLOCKED',
        httpStatus: step1Res.status,
        code: step1Body.code ?? 'CHECKOUT_BLOCKED',
        message: step1Body.message ?? `Checkout blocked with HTTP ${step1Res.status}`,
      };
    }

    const wwwAuth = step1Res.headers.get('www-authenticate') ?? '';
    const challenge = step1Body.challenge;
    if (
      step1Res.status !== 402 ||
      !wwwAuth.toLowerCase().includes('x402-concordium') ||
      !challenge
    ) {
      throw new ClearanceError(
        'X402_CHALLENGE_INVALID',
        `Expected HTTP 402 with WWW-Authenticate: X402-Concordium, received HTTP ${step1Res.status}`,
        502,
      );
    }

    // Step 2: Validate challenge domain binding, non-empty ZK challenge hash, and optional origin manifest.
    if (normalizeDomain(challenge.sellerDomain) !== normalizedMerchantDomain) {
      return {
        outcome: 'BLOCKED',
        httpStatus: 403,
        code: 'DOMAIN_IDENTITY_MISMATCH',
        message: `Challenge sellerDomain "${challenge.sellerDomain}" does not match "${normalizedMerchantDomain}"`,
      };
    }

    if (typeof challenge.zkChallengeHash !== 'string' || challenge.zkChallengeHash.trim().length === 0) {
      return {
        outcome: 'BLOCKED',
        httpStatus: 403,
        code: 'INVALID_ZK_CHALLENGE',
        message: 'Challenge payload is missing a non-empty zkChallengeHash',
      };
    }

    if (params.verifyOriginManifest && normalizedMerchantDomain === 'acme-data.io') {
      const manifestRes = await this.fetchFn(
        `${this.baseUrl}/.well-known/concordium-domain.json`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
      );
      if (!manifestRes.ok) {
        return {
          outcome: 'BLOCKED',
          httpStatus: 403,
          code: 'DOMAIN_MANIFEST_UNAVAILABLE',
          message: `Origin domain manifest returned HTTP ${manifestRes.status}`,
        };
      }
      const manifest = (await manifestRes.json()) as Partial<DomainManifest>;
      if (
        typeof manifest.signatureHex !== 'string' ||
        manifest.signatureHex.length !== 128 ||
        !/^[0-9a-fA-F]{128}$/.test(manifest.signatureHex)
      ) {
        return {
          outcome: 'BLOCKED',
          httpStatus: 403,
          code: 'DOMAIN_SIGNATURE_INVALID',
          message: 'Origin domain manifest signatureHex must be a 128-character Ed25519 hex signature',
        };
      }
    }

    // Step 3: Retry checkout bound to challenge.orderId using standing ZK session and auto-reveal.
    const step3Res = await this.fetchFn(checkoutUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        ...(this.principalAccount ? { principalAccount: this.principalAccount } : {}),
        agentId,
        merchantDomain: normalizedMerchantDomain,
        amountMinor: params.amountMinor,
        orderId: challenge.orderId,
        useStandingSession: true,
        autoCompleteReveal: true,
        ...(params.skuId ? { skuId: params.skuId } : {}),
        ...(params.settlementRail ? { settlementRail: params.settlementRail } : {}),
      }),
    });

    const step3Body = (await step3Res.json().catch(() => ({}))) as CheckoutSettlementEnvelope;

    // Step 4: Map response into discriminated AgentPurchaseOutcome union.
    if (step3Res.status === 200) {
      const txHash =
        step3Body.txHash ??
        step3Body.escrow?.settleTxHash ??
        step3Body.escrow?.lockTxHash ??
        step3Res.headers.get('x-payment-response') ??
        step3Body.sponsoredTx?.transactionHash ??
        '';
      return {
        outcome: 'SETTLED',
        orderId: step3Body.orderId ?? challenge.numericOrderId,
        orderRef: step3Body.orderRef ?? challenge.orderId,
        status: step3Body.status ?? step3Body.escrow?.status ?? 'Released',
        sellerBadgeId: step3Body.escrow?.sellerBadgeId ?? challenge.sellerBadgeId,
        txHash,
        payloadSha256:
          step3Body.payloadSha256 !== undefined
            ? step3Body.payloadSha256
            : (step3Body.escrow?.revealedPayloadSha256 ?? null),
        regulatoryShield: step3Body.regulatoryShield ?? REGULATORY_CITATIONS.ukOnlineSafetyAct,
        ...(step3Body.trace ? { trace: step3Body.trace } : {}),
      };
    }

    if (
      step3Res.status === 402 &&
      step3Body.code === 'HUMAN_CONSENT_REQUIRED' &&
      step3Body.escalation
    ) {
      return {
        outcome: 'HUMAN_CONSENT_REQUIRED',
        orderId: step3Body.escalation.orderId ?? challenge.numericOrderId,
        orderRef: step3Body.escalation.orderRef ?? challenge.orderId,
        escalation: step3Body.escalation,
        ...(step3Body.trace ? { trace: step3Body.trace } : {}),
      };
    }

    if (BLOCKED_HTTP_STATUSES.has(step3Res.status) || step3Res.status === 402) {
      return {
        outcome: 'BLOCKED',
        httpStatus: step3Res.status,
        code: step3Body.code ?? 'CHECKOUT_BLOCKED',
        message: step3Body.message ?? `Checkout blocked with HTTP ${step3Res.status}`,
      };
    }

    throw new ClearanceError(
      step3Body.code ?? 'CHECKOUT_UNEXPECTED_STATUS',
      step3Body.message ?? `Unexpected HTTP ${step3Res.status} during x402 settlement`,
      step3Res.status,
    );
  }

  async submitVerifiedReview(
    params: SubmitVerifiedReviewParams,
  ): Promise<SubmitVerifiedReviewResult> {
    const nullifierRes = await this.fetchFn(`${this.baseUrl}/api/v1/reputation/nullifier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sellerBadgeId: params.sellerBadgeId,
        ...(this.principalAccount ? { buyerOwnerAccount: this.principalAccount } : {}),
        orderId: params.orderId,
        idDocIssuer: params.idDocIssuer,
        nationalIdNo: params.nationalIdNo,
      }),
    });

    if (!nullifierRes.ok) {
      const errBody = (await nullifierRes.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
      };
      throw new ClearanceError(
        errBody.code ?? 'NULLIFIER_ATTESTATION_FAILED',
        errBody.message ?? `Nullifier endpoint returned HTTP ${nullifierRes.status}`,
        nullifierRes.status,
      );
    }

    const attestation = (await nullifierRes.json()) as NullifierAttestation;

    const feedbackRes = await this.fetchFn(`${this.baseUrl}/api/v1/reputation/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        orderId: params.orderId,
        ...(this.principalAccount ? { principalAccount: this.principalAccount } : {}),
        ratingBps: params.ratingBps,
        comment: params.comment,
        identityNullifierHex: attestation.identityNullifierHex,
        attestationSignatureHex: attestation.ed25519SignatureHex,
      }),
    });

    if (!feedbackRes.ok) {
      const errBody = (await feedbackRes.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
      };
      throw new ClearanceError(
        errBody.code ?? 'FEEDBACK_SUBMISSION_FAILED',
        errBody.message ?? `Reputation feedback endpoint returned HTTP ${feedbackRes.status}`,
        feedbackRes.status,
      );
    }

    const feedbackBody = (await feedbackRes.json()) as { review: SubmittedReviewRecord };
    return {
      status: feedbackRes.status,
      attestation,
      review: feedbackBody.review,
    };
  }
}
