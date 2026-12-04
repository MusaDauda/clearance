import { createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { decodeConcordiumAccount } from '../crypto/cis8.js';
import { ClearanceError } from '../types.js';

export const NULLIFIER_ATTESTATION_PREFIX = 'CLEARANCE_NULLIFIER_ATTEST1:';

export interface IdentityRevealPresentation {
  readonly presentationId: string;
  readonly challengeBlockHash: string;
  readonly credentialRegistrationId: string;
  readonly identityProviderIndex: number;
  revealedAttributes: {
    idDocIssuer: string;
    nationalIdNo: string;
  };
  readonly proofPayload?: Record<string, unknown>;
}

export interface NullifierAttestation {
  readonly schemaVersion: 1;
  readonly sellerBadgeId: string;
  readonly buyerOwnerAccount: string;
  readonly orderId: number;
  readonly epoch: number;
  readonly identityNullifierHex: string;
  readonly issuedAtUnixSecs: number;
  readonly expiresAtUnixSecs: number;
  readonly ed25519SignatureHex: string;
  readonly signerPublicKeyHex: string;
  readonly piiZeroized: true;
}

export interface NullifierServiceConfig {
  readonly domainPepper: Buffer;
  readonly ed25519PrivateKeyPem: string;
  readonly ed25519PublicKeyHex: string;
  readonly web3IdVerifierUrl?: string;
  readonly fetchFn?: typeof fetch;
}

/**
 * Builds the exact binary layout verified by `clearance_reputation::submit_verified_feedback`.
 */
export function buildNullifierAttestationBytes(params: {
  readonly buyerOwnerAccount: string;
  readonly sellerBadgeId: string;
  readonly orderId: number;
  readonly identityNullifier: Uint8Array;
}): Buffer {
  const prefix = Buffer.from(NULLIFIER_ATTESTATION_PREFIX, 'ascii');
  const accountRaw = Buffer.from(decodeConcordiumAccount(params.buyerOwnerAccount));
  const badgeBytes = Buffer.from(params.sellerBadgeId, 'utf8');
  const badgeLen = Buffer.alloc(4);
  badgeLen.writeUInt32LE(badgeBytes.length, 0);
  const orderBuf = Buffer.alloc(8);
  orderBuf.writeBigUInt64LE(BigInt(params.orderId), 0);
  const nullifierBuf = Buffer.from(params.identityNullifier);
  if (nullifierBuf.length !== 32) {
    throw new ClearanceError('INVALID_NULLIFIER', 'Identity nullifier must be 32 bytes', 400);
  }
  return Buffer.concat([prefix, accountRaw, badgeLen, badgeBytes, orderBuf, nullifierBuf]);
}

export class NullifierService {
  private readonly pepper: Buffer;
  private readonly privateKeyPem: string;
  private readonly publicKeyHex: string;
  private readonly verifierUrl?: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: NullifierServiceConfig) {
    if (config.domainPepper.byteLength < 32) {
      throw new Error('Nullifier HMAC pepper must be at least 32 bytes');
    }
    this.pepper = Buffer.from(config.domainPepper);
    this.privateKeyPem = config.ed25519PrivateKeyPem;
    this.publicKeyHex = config.ed25519PublicKeyHex.toLowerCase();
    this.verifierUrl = config.web3IdVerifierUrl;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  /**
   * Derives a deterministic 32-byte HMAC-SHA256 nullifier from a one-time revealed
   * identity attribute and wipes the mutable PII buffer immediately in `finally`.
   */
  async issueAttestation(params: {
    readonly sellerBadgeId: string;
    readonly buyerOwnerAccount: string;
    readonly orderId: number;
    readonly epoch?: number;
    readonly presentation: IdentityRevealPresentation;
    readonly verifyOnline?: boolean;
    readonly onBufferZeroized?: (bufferSnapshot: Buffer) => void;
  }): Promise<NullifierAttestation> {
    const epoch = params.epoch ?? 1;
    const issuer = params.presentation.revealedAttributes?.idDocIssuer?.trim().toUpperCase();
    const nationalId = params.presentation.revealedAttributes?.nationalIdNo?.trim();

    if (!issuer || !nationalId) {
      throw new ClearanceError(
        'MISSING_REVEALED_ATTRIBUTES',
        'Both idDocIssuer and nationalIdNo are required for nullifier derivation',
        400,
      );
    }

    if (params.verifyOnline && this.verifierUrl && params.presentation.proofPayload) {
      const res = await this.fetchFn(this.verifierUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params.presentation.proofPayload),
      });
      if (!res.ok) {
        throw new ClearanceError(
          'WEB3ID_VERIFIER_REJECTED',
          `Hosted Web3ID verifier returned HTTP ${res.status}`,
          403,
        );
      }
    }

    const sensitiveBuffer = Buffer.from(
      `CLEARANCE_SYBIL_V1||${issuer}||${nationalId}||${params.sellerBadgeId}||${epoch}`,
      'utf8',
    );
    params.presentation.revealedAttributes.idDocIssuer = '[REDACTED]';
    params.presentation.revealedAttributes.nationalIdNo = '[REDACTED]';

    let nullifierBytes: Buffer;
    try {
      nullifierBytes = createHmac('sha256', this.pepper).update(sensitiveBuffer).digest();
    } finally {
      sensitiveBuffer.fill(0);
      params.onBufferZeroized?.(sensitiveBuffer);
    }

    const attestationBytes = buildNullifierAttestationBytes({
      buyerOwnerAccount: params.buyerOwnerAccount,
      sellerBadgeId: params.sellerBadgeId,
      orderId: params.orderId,
      identityNullifier: nullifierBytes,
    });
    const signature = sign(null, attestationBytes, createPrivateKey(this.privateKeyPem));

    const issuedAt = Math.floor(Date.now() / 1000);
    return {
      schemaVersion: 1,
      sellerBadgeId: params.sellerBadgeId,
      buyerOwnerAccount: params.buyerOwnerAccount,
      orderId: params.orderId,
      epoch,
      identityNullifierHex: nullifierBytes.toString('hex'),
      issuedAtUnixSecs: issuedAt,
      expiresAtUnixSecs: issuedAt + 3600,
      ed25519SignatureHex: signature.toString('hex'),
      signerPublicKeyHex: this.publicKeyHex,
      piiZeroized: true,
    };
  }

  verifyAttestationSignature(attestation: NullifierAttestation): boolean {
    try {
      const preimage = buildNullifierAttestationBytes({
        buyerOwnerAccount: attestation.buyerOwnerAccount,
        sellerBadgeId: attestation.sellerBadgeId,
        orderId: attestation.orderId,
        identityNullifier: Buffer.from(attestation.identityNullifierHex, 'hex'),
      });
      const pub = Buffer.from(attestation.signerPublicKeyHex, 'hex');
      const sig = Buffer.from(attestation.ed25519SignatureHex, 'hex');
      if (pub.length !== 32 || sig.length !== 64) return false;
      const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]);
      return verify(
        null,
        preimage,
        createPublicKey({ key: spki, format: 'der', type: 'spki' }),
        sig,
      );
    } catch {
      return false;
    }
  }
}
