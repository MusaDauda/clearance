import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { isIP } from 'node:net';
import { canonicalizeJson, computeAgentCardHash } from '../crypto/jcs.js';
import { ClearanceError, type DomainManifest } from '../types.js';
import type { AgentRegistryClient } from '../registry/client.js';

export const DOMAIN_BINDING_PREFIX = 'CLEARANCE_DOMAIN_BINDING_V1';

export function buildDomainBindingPreimage(
  manifest: Omit<DomainManifest, 'signatureHex'>,
): string {
  return `${DOMAIN_BINDING_PREFIX}||${canonicalizeJson({
    agentCardUrl: manifest.agentCardUrl,
    badgeId: manifest.badgeId,
    contractIndex: manifest.contractIndex,
    contractSubindex: manifest.contractSubindex,
    domain: manifest.domain.toLowerCase(),
    expiresAt: manifest.expiresAt,
    issuedAt: manifest.issuedAt,
    nonce: manifest.nonce,
    ownerAccount: manifest.ownerAccount,
    publicKeyHex: manifest.publicKeyHex.toLowerCase(),
    schemaVersion: manifest.schemaVersion,
  })}`;
}

export function signDomainManifest(
  unsigned: Omit<DomainManifest, 'signatureHex'>,
  ed25519PrivateKeyPem: string,
): DomainManifest {
  const preimage = Buffer.from(buildDomainBindingPreimage(unsigned), 'utf8');
  const privateKey = createPrivateKey(ed25519PrivateKeyPem);
  const sig = sign(null, preimage, privateKey);
  return {
    ...unsigned,
    domain: unsigned.domain.toLowerCase(),
    publicKeyHex: unsigned.publicKeyHex.toLowerCase(),
    signatureHex: sig.toString('hex'),
  };
}

function ed25519RawPublicKeyToSpki(rawHex: string) {
  const raw = Buffer.from(rawHex, 'hex');
  if (raw.length !== 32) {
    throw new ClearanceError('DOMAIN_SIGNATURE_INVALID', 'Invalid Ed25519 public key length', 403);
  }
  // ASN.1 DER prefix for OID 1.3.101.112 (Ed25519 SubjectPublicKeyInfo).
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  return createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });
}

export function verifyDomainManifestSignature(
  manifest: DomainManifest,
  expectedPublicKeyHex: string,
): boolean {
  try {
    if (manifest.publicKeyHex.toLowerCase() !== expectedPublicKeyHex.toLowerCase()) {
      return false;
    }
    const { signatureHex, ...unsigned } = manifest;
    const preimage = Buffer.from(buildDomainBindingPreimage(unsigned), 'utf8');
    const sig = Buffer.from(signatureHex, 'hex');
    if (sig.length !== 64) return false;
    const keyObj = ed25519RawPublicKeyToSpki(expectedPublicKeyHex);
    return verify(null, preimage, keyObj, sig);
  } catch {
    return false;
  }
}

export function isPrivateOrLinkLocalIp(host: string, allowLoopback = false): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost') return !allowLoopback;

  const ipVersion = isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = [parts[0]!, parts[1]!];
    if (a === 127) return !allowLoopback;
    if (a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (clean === '::1') return !allowLoopback;
    if (clean === '::') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrLinkLocalIp(clean.slice(7), allowLoopback);
    }
    return false;
  }

  return false;
}

export interface DomainVerificationInput {
  readonly expectedOrigin: string;
  readonly expectedBadgeId: string;
  readonly manifest?: DomainManifest;
  readonly agentCard?: Record<string, unknown>;
  readonly manifestUrl?: string;
  readonly now?: Date;
}

export interface DomainVerificationResult {
  readonly verified: true;
  readonly domain: string;
  readonly badgeId: string;
  readonly ownerAccount: string;
  readonly contractIndex: number;
  readonly manifestPreimageSha256: string;
  readonly agentCardSha256: string;
  readonly latencyMs: number;
  readonly provider: 'well-known-ed25519' | 'native-vcdc';
}

export interface DomainVerificationProvider {
  readonly name: 'well-known-ed25519' | 'native-vcdc';
  verifyMerchantDomain(input: DomainVerificationInput): Promise<DomainVerificationResult>;
}

export interface WellKnownVerifierOptions {
  readonly registry: AgentRegistryClient;
  readonly fetchFn?: typeof fetch;
  readonly allowLoopback?: boolean;
  readonly timeoutMs?: number;
}

export class WellKnownDomainVerifier implements DomainVerificationProvider {
  public readonly name = 'well-known-ed25519' as const;
  private readonly registry: AgentRegistryClient;
  private readonly fetchFn: typeof fetch;
  private readonly allowLoopback: boolean;
  private readonly timeoutMs: number;

  constructor(options: WellKnownVerifierOptions) {
    this.registry = options.registry;
    this.fetchFn = options.fetchFn ?? fetch;
    this.allowLoopback = options.allowLoopback ?? false;
    this.timeoutMs = options.timeoutMs ?? 2000;
  }

  async verifyMerchantDomain(input: DomainVerificationInput): Promise<DomainVerificationResult> {
    const started = performance.now();
    const expectedUrl = parseOrigin(input.expectedOrigin);
    if (isPrivateOrLinkLocalIp(expectedUrl.hostname, this.allowLoopback)) {
      throw new ClearanceError(
        'SSRF_BLOCKED_HOST',
        `Refused domain verification against private or link-local host ${expectedUrl.hostname}`,
        403,
      );
    }

    const expectedHost = expectedUrl.host.toLowerCase();
    const manifest =
      input.manifest ??
      (await this.fetchJson<DomainManifest>(
        input.manifestUrl ?? `${expectedUrl.origin}/.well-known/concordium-domain.json`,
      ));

    if (manifest.domain.toLowerCase() !== expectedHost) {
      throw new ClearanceError(
        'DOMAIN_IDENTITY_MISMATCH',
        `Manifest domain "${manifest.domain}" does not match request host "${expectedHost}"`,
        403,
        'Abort checkout before presenting Web3ID proofs or locking escrow funds.',
        { manifestDomain: manifest.domain, requestHost: expectedHost },
      );
    }

    if (manifest.badgeId !== input.expectedBadgeId) {
      throw new ClearanceError(
        'DOMAIN_IDENTITY_MISMATCH',
        `Manifest badge "${manifest.badgeId}" does not match claimed badge "${input.expectedBadgeId}"`,
        403,
      );
    }

    const nowMs = (input.now ?? new Date()).getTime();
    const issuedMs = Date.parse(manifest.issuedAt);
    const expiresMs = Date.parse(manifest.expiresAt);
    if (Number.isNaN(issuedMs) || Number.isNaN(expiresMs) || nowMs > expiresMs || nowMs < issuedMs - 60_000) {
      throw new ClearanceError(
        'DOMAIN_MANIFEST_EXPIRED',
        `Domain manifest for ${expectedHost} is expired or not yet valid`,
        403,
      );
    }

    const badgeRecord = await this.registry.resolveBadge(input.expectedBadgeId);
    if (!badgeRecord.active) {
      throw new ClearanceError('MERCHANT_BADGE_REVOKED', `Merchant badge ${input.expectedBadgeId} is inactive`, 403);
    }
    if (badgeRecord.ownerAccount !== manifest.ownerAccount) {
      throw new ClearanceError(
        'DOMAIN_IDENTITY_MISMATCH',
        'Manifest ownerAccount does not match CIS-8004 badge owner',
        403,
      );
    }

    const onChainPubKey = await this.registry.getAccountPublicKey(badgeRecord.ownerAccount);
    if (!onChainPubKey || !verifyDomainManifestSignature(manifest, onChainPubKey)) {
      throw new ClearanceError(
        'DOMAIN_SIGNATURE_INVALID',
        `Ed25519 signature check failed for ${expectedHost}`,
        403,
        'Verify the manifest was signed by the on-chain merchant account key.',
      );
    }

    let agentCardSha256 = badgeRecord.metadataHashHex;
    if (input.agentCard) {
      agentCardSha256 = computeAgentCardHash(input.agentCard);
      if (agentCardSha256 !== badgeRecord.metadataHashHex) {
        throw new ClearanceError(
          'AGENT_CARD_HASH_MISMATCH',
          'Hosted agent card digest does not match on-chain CIS-8004 metadata hash',
          403,
          'Re-anchor agent card via setAgentURI or reject the checkout.',
          { computed: agentCardSha256, expected: badgeRecord.metadataHashHex },
        );
      }
    }

    const { signatureHex: _sig, ...unsigned } = manifest;
    const preimage = buildDomainBindingPreimage(unsigned);
    const { createHash } = await import('node:crypto');
    const manifestPreimageSha256 = createHash('sha256').update(preimage).digest('hex');

    return {
      verified: true,
      domain: expectedHost,
      badgeId: manifest.badgeId,
      ownerAccount: manifest.ownerAccount,
      contractIndex: manifest.contractIndex,
      manifestPreimageSha256,
      agentCardSha256,
      latencyMs: Math.round((performance.now() - started) * 100) / 100,
      provider: this.name,
    };
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const parsed = new URL(url);
    if (isPrivateOrLinkLocalIp(parsed.hostname, this.allowLoopback)) {
      throw new ClearanceError('SSRF_BLOCKED_HOST', `Blocked fetch to ${parsed.hostname}`, 403);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, { redirect: 'error', signal: controller.signal });
      if (!res.ok) {
        throw new ClearanceError(
          'DOMAIN_MANIFEST_UNAVAILABLE',
          `Domain manifest returned HTTP ${res.status}`,
          403,
        );
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Adapter stub reserved for native Concordium VCDC domain verification once released on testnet.
 */
export class VcdcDomainVerifier implements DomainVerificationProvider {
  public readonly name = 'native-vcdc' as const;

  async verifyMerchantDomain(): Promise<DomainVerificationResult> {
    throw new ClearanceError(
      'VCDC_NOT_ENABLED',
      'Native VCDC domain verification is not enabled on this network; use WellKnownDomainVerifier.',
      501,
    );
  }
}

function parseOrigin(raw: string): URL {
  const normalized = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
  return new URL(normalized);
}
