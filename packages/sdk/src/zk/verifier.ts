import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import {
  ClearanceError,
  type ComplianceZkStatement,
  type ZkVerificationReceipt,
} from '../types.js';

export const DEFAULT_ALLOWED_COUNTRIES = ['CH', 'DE', 'FR', 'GB', 'NL'] as const;
export const DEFAULT_MAX_BLOCK_LAG = 15;

export interface BuildZkStatementOptions {
  readonly minimumAgeYears?: number;
  readonly referenceDate?: Date;
  readonly allowedCountries?: readonly string[];
  readonly issuers?: readonly number[];
}

function formatYyyymmddUtc(date: Date): string {
  const y = date.getUTCFullYear().toString().padStart(4, '0');
  const m = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = date.getUTCDate().toString().padStart(2, '0');
  return `${y}${m}${d}`;
}

export function buildComplianceZkStatement(
  options: BuildZkStatementOptions = {},
): ComplianceZkStatement {
  const minAge = options.minimumAgeYears ?? 18;
  const ref = options.referenceDate ?? new Date('2026-11-23T00:00:00Z');
  const cutoff = new Date(
    Date.UTC(ref.getUTCFullYear() - minAge, ref.getUTCMonth(), ref.getUTCDate()),
  );
  const countries = [...(options.allowedCountries ?? DEFAULT_ALLOWED_COUNTRIES)]
    .map((c) => c.trim().toUpperCase())
    .sort();

  return {
    idQualifier: {
      type: 'cred',
      issuers: options.issuers ?? [0, 1, 2, 3, 4, 5, 6, 7],
    },
    statement: [
      {
        type: 'AttributeInRange',
        attributeTag: 'dob',
        lower: '19000101',
        upper: formatYyyymmddUtc(cutoff),
      },
      {
        type: 'AttributeInSet',
        attributeTag: 'countryOfResidence',
        set: countries,
      },
    ],
  };
}

export function buildScopedZkChallenge(params: {
  readonly recentBlockHash: string;
  readonly sellerBadgeId: string;
  readonly orderId: string;
  readonly amountMinor: number | bigint;
}): string {
  const raw = `CLEARANCE_X402_ZK_V1||${params.recentBlockHash}||${params.sellerBadgeId}||${params.orderId}||${params.amountMinor.toString()}`;
  return sha256Hex(raw);
}

export interface LocalZkPresentation {
  readonly challengeHash: string;
  readonly challengeBlockHash: string;
  readonly challengeBlockHeight: number;
  readonly statement: ComplianceZkStatement;
  readonly proverClaimsDigest: string;
  readonly satisfiesAgeRange: boolean;
  readonly satisfiesCountrySet: boolean;
  readonly proverPublicKeyHex: string;
  readonly signatureHex: string;
  readonly hostedPayload?: Record<string, unknown>;
}

/**
 * Creates a deterministic local presentation for unit/offline testing without storing raw PII.
 */
export function createLocalZkPresentation(params: {
  readonly challengeHash: string;
  readonly challengeBlockHash: string;
  readonly challengeBlockHeight: number;
  readonly statement: ComplianceZkStatement;
  readonly dobYyyymmdd: string;
  readonly countryCode: string;
  readonly proverPrivateKeyPem: string;
  readonly proverPublicKeyHex: string;
}): LocalZkPresentation {
  const dobRule = params.statement.statement.find(
    (s) => s.type === 'AttributeInRange' && s.attributeTag === 'dob',
  );
  const countryRule = params.statement.statement.find(
    (s) => s.type === 'AttributeInSet' && s.attributeTag === 'countryOfResidence',
  );

  const satisfiesAgeRange =
    dobRule?.type === 'AttributeInRange' &&
    params.dobYyyymmdd >= dobRule.lower &&
    params.dobYyyymmdd <= dobRule.upper;
  const satisfiesCountrySet =
    countryRule?.type === 'AttributeInSet' &&
    countryRule.set.includes(params.countryCode.trim().toUpperCase());

  // Hash attributes locally with challenge so raw birth date / country leave no copy in presentation.
  const proverClaimsDigest = sha256Hex(
    `${params.challengeHash}||${params.dobYyyymmdd}||${params.countryCode.trim().toUpperCase()}`,
  );

  const unsigned = {
    challengeBlockHash: params.challengeBlockHash,
    challengeBlockHeight: params.challengeBlockHeight,
    challengeHash: params.challengeHash,
    proverClaimsDigest,
    proverPublicKeyHex: params.proverPublicKeyHex.toLowerCase(),
    satisfiesAgeRange,
    satisfiesCountrySet,
    statement: params.statement,
  };
  const signatureHex = sign(
    null,
    Buffer.from(canonicalizeJson(unsigned), 'utf8'),
    createPrivateKey(params.proverPrivateKeyPem),
  ).toString('hex');

  return {
    ...unsigned,
    signatureHex,
  };
}

export interface Web3IdVerifierOptions {
  readonly verifierUrl: string;
  readonly maxBlockLag?: number;
  readonly verifyOnline?: boolean;
  readonly fetchFn?: typeof fetch;
}

export class Web3IdVerifier {
  private readonly verifierUrl: string;
  private readonly maxBlockLag: number;
  private readonly verifyOnline: boolean;
  private readonly fetchFn: typeof fetch;
  private readonly usedChallenges = new Set<string>();

  constructor(options: Web3IdVerifierOptions) {
    this.verifierUrl = options.verifierUrl;
    this.maxBlockLag = options.maxBlockLag ?? DEFAULT_MAX_BLOCK_LAG;
    this.verifyOnline = options.verifyOnline ?? false;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async verifyPresentation(params: {
    readonly presentation: LocalZkPresentation;
    readonly expectedChallengeHash: string;
    readonly currentBlockHeight: number;
  }): Promise<ZkVerificationReceipt> {
    const { presentation, expectedChallengeHash, currentBlockHeight } = params;

    for (const item of presentation.statement.statement) {
      if (item.type === 'RevealAttribute') {
        throw new ClearanceError(
          'ZK_PII_REVEAL_FORBIDDEN',
          `Checkout statements must not request RevealAttribute(${item.attributeTag})`,
          400,
        );
      }
    }

    if (presentation.challengeHash !== expectedChallengeHash) {
      throw new ClearanceError(
        'ZK_PROOF_STALE_OR_REPLAYED',
        'Presentation challenge does not match the scoped checkout challenge',
        401,
      );
    }

    const blockLag = currentBlockHeight - presentation.challengeBlockHeight;
    if (blockLag < 0 || blockLag > this.maxBlockLag) {
      throw new ClearanceError(
        'ZK_PROOF_STALE_OR_REPLAYED',
        `Challenge block height lag (${blockLag}) exceeds max allowed (${this.maxBlockLag} blocks)`,
        401,
      );
    }

    const presentationSha256 = sha256Hex(canonicalizeJson(presentation));
    const replayKey = `${presentation.challengeHash}:${presentationSha256}`;
    if (this.usedChallenges.has(presentation.challengeHash) || this.usedChallenges.has(replayKey)) {
      throw new ClearanceError(
        'ZK_PROOF_STALE_OR_REPLAYED',
        'ZK presentation challenge has already been consumed',
        401,
      );
    }

    let mode: 'hosted_testnet' | 'local_fallback' = 'local_fallback';
    if (this.verifyOnline && presentation.hostedPayload) {
      try {
        const res = await this.fetchFn(this.verifierUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(presentation.hostedPayload),
        });
        if (!res.ok) {
          throw new ClearanceError(
            'ZK_POLICY_VIOLATION',
            `Hosted Web3ID verifier returned HTTP ${res.status}`,
            403,
          );
        }
        mode = 'hosted_testnet';
      } catch (err) {
        if (err instanceof ClearanceError) throw err;
        mode = 'local_fallback';
      }
    }

    if (mode === 'local_fallback') {
      const { signatureHex, hostedPayload: _hosted, ...unsigned } = presentation;
      const sigOk = verifyEd25519Hex(
        canonicalizeJson(unsigned),
        signatureHex,
        presentation.proverPublicKeyHex,
      );
      if (!sigOk) {
        throw new ClearanceError(
          'ZK_PROOF_INVALID',
          'Zero-knowledge presentation signature verification failed',
          403,
        );
      }
      if (!presentation.satisfiesAgeRange || !presentation.satisfiesCountrySet) {
        throw new ClearanceError(
          'ZK_POLICY_VIOLATION',
          'Wallet credential does not satisfy age (18+) or permitted jurisdiction rules',
          403,
          'Verify eligibility under UK Online Safety Act (£18M / 10% turnover) age assurance rules.',
        );
      }
    }

    this.usedChallenges.add(presentation.challengeHash);
    this.usedChallenges.add(replayKey);

    const predicatesVerified = presentation.statement.statement.map((s) => {
      if (s.type === 'AttributeInRange') return `dob <= ${s.upper} (18+)`;
      if (s.type === 'AttributeInSet') return `countryOfResidence in {${s.set.join(',')}}`;
      return s.attributeTag;
    });

    return {
      receiptId: `zk_${randomUUID().slice(0, 12)}`,
      verifierEndpoint: this.verifierUrl,
      verificationMode: mode,
      challengeHash: presentation.challengeHash,
      challengeBlockHash: presentation.challengeBlockHash,
      challengeBlockHeight: presentation.challengeBlockHeight,
      statementHash: sha256Hex(canonicalizeJson(presentation.statement)),
      presentationSha256,
      predicatesVerified,
      rawPiiStored: false,
      verifiedAtIso: new Date().toISOString(),
    };
  }
}

function verifyEd25519Hex(message: string, signatureHex: string, rawPubKeyHex: string): boolean {
  try {
    const pub = Buffer.from(rawPubKeyHex, 'hex');
    const sig = Buffer.from(signatureHex, 'hex');
    if (pub.length !== 32 || sig.length !== 64) return false;
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]);
    return verify(
      null,
      Buffer.from(message, 'utf8'),
      createPublicKey({ key: spki, format: 'der', type: 'spki' }),
      sig,
    );
  } catch {
    return false;
  }
}
