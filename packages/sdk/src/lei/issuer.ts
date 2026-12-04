import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import { ClearanceError } from '../types.js';

const ISO_17442_STRUCTURE_RE = /^[A-Z0-9]{18}[0-9]{2}$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface ValidateIso17442Options {
  readonly strictChecksum?: boolean;
}

/**
 * Computes the ISO 7064 Mod 97-10 remainder over an uppercase alphanumeric LEI string.
 * Letters A-Z map to two-digit integers 10-35; valid strict ISO 17442 LEIs yield remainder 1.
 */
export function computeIso17442Mod97(lei: string): number {
  if (!/^[A-Z0-9]+$/.test(lei)) {
    return -1;
  }
  let remainder = 0;
  for (let i = 0; i < lei.length; i++) {
    const code = lei.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      remainder = (remainder * 100 + (code - 55)) % 97;
    }
  }
  return remainder;
}

export function validateIso17442Lei(lei: string, options?: ValidateIso17442Options): boolean {
  if (!ISO_17442_STRUCTURE_RE.test(lei)) {
    return false;
  }
  if (options?.strictChecksum) {
    return computeIso17442Mod97(lei) === 1;
  }
  return true;
}

export interface CorporateLeiCredentialSubject {
  readonly id: string;
  readonly principalAccount: string;
  readonly corporateLei: string;
  readonly entityName: string;
  readonly jurisdiction: string;
  readonly maxAutoSpendMinor: number;
}

export interface CorporateLeiCredential {
  readonly '@context': readonly ['https://www.w3.org/2018/credentials/v1'];
  readonly id: string;
  readonly type: readonly ['VerifiableCredential', 'CorporateLeiCredential'];
  readonly issuer: string;
  readonly issuanceDate: string;
  readonly expirationDate: string;
  readonly credentialSubject: CorporateLeiCredentialSubject;
}

export interface CorporateLeiCredentialProof {
  readonly type: 'Ed25519Signature2020';
  readonly created: string;
  readonly verificationMethod: string;
  readonly proofPurpose: 'assertionMethod';
  readonly canonicalization: 'RFC8785-JCS';
  readonly payloadSha256Hex: string;
  readonly ed25519SignatureHex: string;
  readonly issuerPublicKeyHex: string;
}

export interface SignedCorporateLeiCredential extends CorporateLeiCredential {
  readonly proof: CorporateLeiCredentialProof;
}

export interface CorporateLeiIssuerConfig {
  readonly privateKeyPem: string;
  readonly publicKeyHex: string;
  readonly issuerDid?: string;
  readonly network?: 'testnet' | 'mainnet';
}

export interface IssueCorporateLeiCredentialInput {
  readonly credentialId?: string;
  readonly principalAccount: string;
  readonly corporateLei: string;
  readonly entityName: string;
  readonly jurisdiction: string;
  readonly maxAutoSpendMinor?: number;
  readonly strictChecksum?: boolean;
  readonly ttlSeconds?: number;
  readonly issuedAt?: Date;
  readonly network?: 'testnet' | 'mainnet';
}

export interface CorporateLeiVerificationResult {
  readonly valid: boolean;
  readonly recomputedSha256Hex: string;
  readonly reason?: string;
}

export class CorporateLeiIssuer {
  private readonly privateKeyPem: string;
  private readonly publicKeyHex: string;
  private readonly issuerDid: string;
  private readonly network: 'testnet' | 'mainnet';

  constructor(config: CorporateLeiIssuerConfig) {
    this.privateKeyPem = config.privateKeyPem;
    this.publicKeyHex = config.publicKeyHex.toLowerCase();
    this.issuerDid = config.issuerDid ?? 'did:web:clearance.concordium.network:lei-issuer';
    this.network = config.network ?? 'testnet';
  }

  issueCredential(input: IssueCorporateLeiCredentialInput): SignedCorporateLeiCredential {
    if (!validateIso17442Lei(input.corporateLei, { strictChecksum: input.strictChecksum })) {
      throw new ClearanceError(
        'INVALID_LEI_FORMAT',
        `Corporate LEI "${input.corporateLei}" failed ISO 17442 validation`,
        400,
      );
    }

    const now = input.issuedAt ?? new Date();
    const ttlSeconds = Math.max(60, input.ttlSeconds ?? 365 * 86_400);
    const network = input.network ?? this.network;
    const issuedIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

    const unsigned: CorporateLeiCredential = {
      '@context': ['https://www.w3.org/2018/credentials/v1'],
      id: input.credentialId ?? `urn:uuid:${randomUUID()}`,
      type: ['VerifiableCredential', 'CorporateLeiCredential'],
      issuer: this.issuerDid,
      issuanceDate: issuedIso,
      expirationDate: expiresIso,
      credentialSubject: {
        id: `did:ccd:${network}:acc:${input.principalAccount}`,
        principalAccount: input.principalAccount,
        corporateLei: input.corporateLei,
        entityName: input.entityName,
        jurisdiction: input.jurisdiction.toUpperCase(),
        maxAutoSpendMinor: input.maxAutoSpendMinor ?? 50_000_000,
      },
    };

    const canonicalPayload = canonicalizeJson(unsigned);
    const payloadSha256Hex = sha256Hex(canonicalPayload);
    const signature = sign(
      null,
      Buffer.from(payloadSha256Hex, 'utf8'),
      createPrivateKey(this.privateKeyPem),
    );

    return {
      ...unsigned,
      proof: {
        type: 'Ed25519Signature2020',
        created: issuedIso,
        verificationMethod: `${this.issuerDid}#ed25519-1`,
        proofPurpose: 'assertionMethod',
        canonicalization: 'RFC8785-JCS',
        payloadSha256Hex,
        ed25519SignatureHex: signature.toString('hex'),
        issuerPublicKeyHex: this.publicKeyHex,
      },
    };
  }

  verifyCredential(credential: SignedCorporateLeiCredential): CorporateLeiVerificationResult {
    return CorporateLeiIssuer.verifyCredential(credential, this.publicKeyHex);
  }

  static verifyCredential(
    credential: SignedCorporateLeiCredential,
    expectedIssuerPublicKeyHex?: string,
  ): CorporateLeiVerificationResult {
    try {
      const { proof, ...unsigned } = credential;
      const recomputedSha256Hex = sha256Hex(canonicalizeJson(unsigned));

      if (!proof || recomputedSha256Hex !== proof.payloadSha256Hex) {
        return {
          valid: false,
          recomputedSha256Hex,
          reason: 'Canonical SHA-256 digest mismatch (credential payload was modified)',
        };
      }

      if (!validateIso17442Lei(credential.credentialSubject.corporateLei)) {
        return {
          valid: false,
          recomputedSha256Hex,
          reason: 'Corporate LEI in credentialSubject is structurally invalid',
        };
      }

      if (
        expectedIssuerPublicKeyHex &&
        proof.issuerPublicKeyHex.toLowerCase() !== expectedIssuerPublicKeyHex.toLowerCase()
      ) {
        return {
          valid: false,
          recomputedSha256Hex,
          reason: 'Credential issuer public key does not match expected key',
        };
      }

      const pub = Buffer.from(proof.issuerPublicKeyHex, 'hex');
      const sig = Buffer.from(proof.ed25519SignatureHex, 'hex');
      if (pub.length !== 32 || sig.length !== 64) {
        return {
          valid: false,
          recomputedSha256Hex,
          reason: 'Malformed Ed25519 key or signature length',
        };
      }

      const spki = Buffer.concat([ED25519_SPKI_PREFIX, pub]);
      const verified = verify(
        null,
        Buffer.from(recomputedSha256Hex, 'utf8'),
        createPublicKey({ key: spki, format: 'der', type: 'spki' }),
        sig,
      );

      return verified
        ? { valid: true, recomputedSha256Hex }
        : { valid: false, recomputedSha256Hex, reason: 'Ed25519 signature verification failed' };
    } catch (err) {
      return {
        valid: false,
        recomputedSha256Hex: '',
        reason: err instanceof Error ? err.message : 'Credential verification error',
      };
    }
  }
}

export function verifyCorporateLeiCredential(
  credential: SignedCorporateLeiCredential,
  expectedIssuerPublicKeyHex?: string,
): CorporateLeiVerificationResult {
  return CorporateLeiIssuer.verifyCredential(credential, expectedIssuerPublicKeyHex);
}
