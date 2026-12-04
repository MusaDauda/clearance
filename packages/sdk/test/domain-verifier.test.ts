import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AgentRegistryClient,
  buildAgentCard,
  ClearanceError,
  DeterministicChainSimulator,
  encodeConcordiumAccount,
  isPrivateOrLinkLocalIp,
  signDomainManifest,
  WellKnownDomainVerifier,
} from '../src/index.js';

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const SELLER = encodeConcordiumAccount(new Uint8Array(32).fill(0x33));

function makeEd25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const rawPubHex = spki.subarray(spki.length - 32).toString('hex');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { rawPubHex, privPem };
}

function setupMerchant() {
  const keys = makeEd25519Keypair();
  const { card, metadataHashHex } = buildAgentCard({
    name: 'Acme Data Merchant',
    description: 'Verified market telemetry provider',
    badge: '12802:0:104',
    genesisHash: GENESIS,
    cis8004Index: 12802,
    cis8Index: 12801,
    swarmIndex: 12850,
    namespace: 'eip155:8453',
    keyType: 'secp256k1-compressed',
    publicKeyHex: '02'.padEnd(66, '5'),
    principalAccount: SELLER,
    corporateLei: '5493001KJTIIGC8Y1R12',
    perTxCapMinor: 50_000_000,
    dailyCapMinor: 200_000_000,
    allowedCategoriesMask: 3,
  });

  const sim = new DeterministicChainSimulator();
  sim.registerBadge({
    badgeId: '12802:0:104',
    tokenId: 104n,
    ownerAccount: SELLER,
    ownerPublicKeyHex: keys.rawPubHex,
    agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
    metadataHashHex,
    active: true,
    cis8004Contract: { index: 12802n, subindex: 0n },
    cis8Contract: { index: 12801n, subindex: 0n },
  });

  const registry = new AgentRegistryClient({
    mcpBaseUrl: 'https://agent-registry-mcp.concordium.com',
    grpcHost: 'grpc.testnet.concordium.com',
    grpcPort: 20000,
    forceGrpc: true,
    simulator: sim,
  });

  const manifest = signDomainManifest(
    {
      schemaVersion: 1,
      domain: 'acme-data.io',
      badgeId: '12802:0:104',
      ownerAccount: SELLER,
      contractIndex: 12852,
      contractSubindex: 0,
      agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
      issuedAt: '2026-01-01T00:00:00Z',
      expiresAt: '2027-12-31T23:59:59Z',
      nonce: '01'.repeat(32),
      publicKeyHex: keys.rawPubHex,
    },
    keys.privPem,
  );

  const verifier = new WellKnownDomainVerifier({ registry });
  return { verifier, manifest, card: card as unknown as Record<string, unknown>, keys };
}

describe('WellKnownDomainVerifier and SSRF guard', () => {
  it('blocks private and link-local IP addresses', () => {
    expect(isPrivateOrLinkLocalIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrLinkLocalIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrLinkLocalIp('172.16.4.2')).toBe(true);
    expect(isPrivateOrLinkLocalIp('192.168.1.5')).toBe(true);
    expect(isPrivateOrLinkLocalIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrLinkLocalIp('127.0.0.1', true)).toBe(false);
    expect(isPrivateOrLinkLocalIp('::1')).toBe(true);
    expect(isPrivateOrLinkLocalIp('acme-data.io')).toBe(false);
  });

  it('verifies legitimate 3-way domain binding in under 50ms', async () => {
    const { verifier, manifest, card } = setupMerchant();
    const res = await verifier.verifyMerchantDomain({
      expectedOrigin: 'https://acme-data.io',
      expectedBadgeId: '12802:0:104',
      manifest,
      agentCard: card,
      now: new Date('2026-11-23T12:00:00Z'),
    });
    expect(res.verified).toBe(true);
    expect(res.domain).toBe('acme-data.io');
    expect(res.latencyMs).toBeLessThan(50);
  });

  it('rejects cloned manifest served from phishing twin host', async () => {
    const { verifier, manifest, card } = setupMerchant();
    await expect(
      verifier.verifyMerchantDomain({
        expectedOrigin: 'https://evil-merchant.test',
        expectedBadgeId: '12802:0:104',
        manifest,
        agentCard: card,
        now: new Date('2026-11-23T12:00:00Z'),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'DOMAIN_IDENTITY_MISMATCH',
      status: 403,
    });
  });

  it('rejects rewritten manifest with attacker signature or tampered contract index', async () => {
    const { verifier, manifest } = setupMerchant();
    const attacker = makeEd25519Keypair();
    const forged = signDomainManifest(
      {
        ...manifest,
        domain: 'evil-merchant.test',
        publicKeyHex: attacker.rawPubHex,
      },
      attacker.privPem,
    );

    await expect(
      verifier.verifyMerchantDomain({
        expectedOrigin: 'https://evil-merchant.test',
        expectedBadgeId: '12802:0:104',
        manifest: forged,
        now: new Date('2026-11-23T12:00:00Z'),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'DOMAIN_SIGNATURE_INVALID',
      status: 403,
    });

    await expect(
      verifier.verifyMerchantDomain({
        expectedOrigin: 'https://acme-data.io',
        expectedBadgeId: '12802:0:104',
        manifest: { ...manifest, contractIndex: 99999 },
        now: new Date('2026-11-23T12:00:00Z'),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'DOMAIN_SIGNATURE_INVALID',
      status: 403,
    });
  });

  it('rejects expired manifest and tampered agent card JSON', async () => {
    const { verifier, manifest, card } = setupMerchant();
    await expect(
      verifier.verifyMerchantDomain({
        expectedOrigin: 'https://acme-data.io',
        expectedBadgeId: '12802:0:104',
        manifest,
        now: new Date('2028-01-02T00:00:00Z'),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'DOMAIN_MANIFEST_EXPIRED',
      status: 403,
    });

    await expect(
      verifier.verifyMerchantDomain({
        expectedOrigin: 'https://acme-data.io',
        expectedBadgeId: '12802:0:104',
        manifest,
        agentCard: { ...card, name: 'Tampered Merchant' },
        now: new Date('2026-11-23T12:00:00Z'),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'AGENT_CARD_HASH_MISMATCH',
      status: 403,
    });
  });
});
