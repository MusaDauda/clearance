import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ClearanceAgentClient,
  computeIso17442Mod97,
  CorporateLeiIssuer,
  encodeConcordiumAccount,
  REGULATORY_CITATIONS,
  validateIso17442Lei,
  type X402ChallengePayload,
} from '../src/index.js';

function makeEd25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

const PRINCIPAL_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x2a));
const SELLER_ACCOUNT = encodeConcordiumAccount(new Uint8Array(32).fill(0x7c));

function makeChallenge(overrides: Partial<X402ChallengePayload> = {}): X402ChallengePayload {
  return {
    x402Version: '1.0',
    orderId: 'ord_4100',
    numericOrderId: 4100,
    skuId: 'sku_market_telemetry_feed',
    amountMinor: 15_000_000,
    currency: 'tEURQ',
    settlementRail: 'cis2_teurq_escrow',
    sellerDomain: 'acme-data.io',
    sellerBadgeId: '12802:0:104',
    sellerAccount: SELLER_ACCOUNT,
    escrowContract: '12805,0',
    tokenContract: '12804,0',
    domainManifestUrl: 'https://acme-data.io/.well-known/concordium-domain.json',
    agentCardUrl: 'https://acme-data.io/.well-known/agent-card.json',
    recentBlockHash: 'aa'.repeat(32),
    recentBlockHeight: 19_450_100,
    zkChallengeHash: 'bb'.repeat(32),
    requiredZkStatements: {
      idQualifier: { type: 'cred', issuers: [0, 1] },
      statement: [
        { type: 'AttributeInRange', attributeTag: 'dob', lower: '19000101', upper: '20080101' },
      ],
    },
    expiresAtIso: new Date(Date.now() + 180_000).toISOString(),
    ...overrides,
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

describe('ISO 17442 LEI validation and CorporateLeiIssuer', () => {
  it('validates 20-character structure and enforces ISO 7064 Mod 97-10 when strictChecksum is enabled', () => {
    expect(validateIso17442Lei('5493001KJTIIGC8Y1R12')).toBe(true);
    expect(validateIso17442Lei('5493008812ACMEDATA09')).toBe(true);

    expect(validateIso17442Lei('5493001kjtiigc8y1r12')).toBe(false);
    expect(validateIso17442Lei('5493001KJTIIGC8Y1R1')).toBe(false);
    expect(validateIso17442Lei('5493001KJTIIGC8Y1R120')).toBe(false);
    expect(validateIso17442Lei('5493001KJTIIGC8Y1RAA')).toBe(false);

    expect(computeIso17442Mod97('5493001KJTIIGC8Y1R12')).toBe(1);
    expect(validateIso17442Lei('5493001KJTIIGC8Y1R12', { strictChecksum: true })).toBe(true);
    expect(validateIso17442Lei('5493001KJTIIGC8Y1R13', { strictChecksum: true })).toBe(false);
    expect(validateIso17442Lei('5493008812ACMEDATA09', { strictChecksum: true })).toBe(false);
  });

  it('issues W3C CorporateLeiCredential, verifies Ed25519 signature, and detects tampering', () => {
    const keys = makeEd25519Keypair();
    const issuer = new CorporateLeiIssuer({
      privateKeyPem: keys.privateKeyPem,
      publicKeyHex: keys.publicKeyHex,
    });

    const signed = issuer.issueCredential({
      principalAccount: PRINCIPAL_ACCOUNT,
      corporateLei: '5493001KJTIIGC8Y1R12',
      entityName: 'Acme Quantitative Capital Ltd',
      jurisdiction: 'gb',
      maxAutoSpendMinor: 50_000_000,
      strictChecksum: true,
    });

    expect(signed['@context']).toEqual(['https://www.w3.org/2018/credentials/v1']);
    expect(signed.type).toEqual(['VerifiableCredential', 'CorporateLeiCredential']);
    expect(signed.credentialSubject.jurisdiction).toBe('GB');
    expect(signed.credentialSubject.corporateLei).toBe('5493001KJTIIGC8Y1R12');
    expect(signed.proof.ed25519SignatureHex).toHaveLength(128);

    const verifiedInstance = issuer.verifyCredential(signed);
    expect(verifiedInstance.valid).toBe(true);
    expect(verifiedInstance.recomputedSha256Hex).toBe(signed.proof.payloadSha256Hex);

    const verifiedStatic = CorporateLeiIssuer.verifyCredential(signed);
    expect(verifiedStatic.valid).toBe(true);

    const tamperedEntity = {
      ...signed,
      credentialSubject: {
        ...signed.credentialSubject,
        entityName: 'Spoofed Shell Entity Ltd',
      },
    };
    const tamperedCheck = CorporateLeiIssuer.verifyCredential(tamperedEntity);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.reason).toContain('SHA-256');

    const tamperedSig = {
      ...signed,
      proof: {
        ...signed.proof,
        ed25519SignatureHex: '00'.repeat(64),
      },
    };
    expect(issuer.verifyCredential(tamperedSig).valid).toBe(false);

    expect(() =>
      issuer.issueCredential({
        principalAccount: PRINCIPAL_ACCOUNT,
        corporateLei: 'bad-lei',
        entityName: 'Invalid Corp',
        jurisdiction: 'GB',
      }),
    ).toThrow(/ISO 17442/);
  });
});

describe('ClearanceAgentClient', () => {
  it('completes autonomous x402 challenge-settle handshake and returns SETTLED on HTTP 200', async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, body });

      if (url.endsWith('/.well-known/concordium-domain.json')) {
        return jsonResponse(200, {
          schemaVersion: 1,
          domain: 'acme-data.io',
          signatureHex: 'ab'.repeat(64),
        });
      }

      if (!body?.useStandingSession) {
        return jsonResponse(
          402,
          {
            code: 'PAYMENT_AND_ZK_REQUIRED',
            challenge: makeChallenge(),
          },
          { 'WWW-Authenticate': 'X402-Concordium' },
        );
      }

      return jsonResponse(
        200,
        {
          status: 'Released',
          orderId: 4100,
          orderRef: 'ord_4100',
          escrow: {
            orderId: 4100,
            sellerBadgeId: '12802:0:104',
            status: 'Released',
            lockTxHash: '11'.repeat(32),
            settleTxHash: '22'.repeat(32),
            revealedPayloadSha256: '33'.repeat(32),
          },
          regulatoryShield: REGULATORY_CITATIONS.ukOnlineSafetyAct,
        },
        { 'X-Payment-Response': '22'.repeat(32) },
      );
    };

    const client = new ClearanceAgentClient({
      baseUrl: 'http://127.0.0.1:4400/',
      principalAccount: PRINCIPAL_ACCOUNT,
      defaultAgentId: '@sub-agent-base-01',
      fetchImpl: mockFetch,
    });

    const result = await client.purchase({
      merchantDomain: 'https://acme-data.io/feed',
      amountMinor: 15_000_000,
      verifyOriginManifest: true,
    });

    expect(calls).toHaveLength(3);
    expect(calls[0]?.body?.useStandingSession).toBeUndefined();
    expect(calls[2]?.body?.orderId).toBe('ord_4100');
    expect(calls[2]?.body?.useStandingSession).toBe(true);
    expect(calls[2]?.body?.autoCompleteReveal).toBe(true);

    expect(result.outcome).toBe('SETTLED');
    if (result.outcome === 'SETTLED') {
      expect(result.orderId).toBe(4100);
      expect(result.status).toBe('Released');
      expect(result.txHash).toBe('22'.repeat(32));
      expect(result.payloadSha256).toBe('33'.repeat(32));
      expect(result.regulatoryShield).toContain('£18 million');
    }
  });

  it('returns HUMAN_CONSENT_REQUIRED when order exceeds autonomous session threshold', async () => {
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      if (!body?.useStandingSession) {
        return jsonResponse(
          402,
          {
            code: 'PAYMENT_AND_ZK_REQUIRED',
            challenge: makeChallenge({
              orderId: 'ord_4101',
              numericOrderId: 4101,
              amountMinor: 500_000_000,
            }),
          },
          { 'WWW-Authenticate': 'X402-Concordium' },
        );
      }
      return jsonResponse(
        402,
        {
          code: 'HUMAN_CONSENT_REQUIRED',
          message: 'Order amount exceeds per-transaction auto-spend threshold',
          status: 402,
          escalation: {
            escalationId: 'esc_demo4101',
            orderId: 4101,
            orderRef: 'ord_4101',
            principalAccount: PRINCIPAL_ACCOUNT,
            agentId: 'sub-agent-base-01',
            agentHandle: '@sub-agent-base-01',
            sellerDomain: 'acme-data.io',
            sellerBadgeId: '12802:0:104',
            sellerAccount: SELLER_ACCOUNT,
            skuId: 'sku_market_telemetry_feed',
            amountMinor: 500_000_000,
            thresholdMinor: 50_000_000,
            reason: 'Order amount exceeds per-transaction auto-spend threshold',
            status: 'AWAITING_HUMAN_CONSENT',
            approvalTxHash: null,
            createdAtIso: new Date().toISOString(),
            resolvedAtIso: null,
          },
        },
        { 'WWW-Authenticate': 'X402-Concordium' },
      );
    };

    const client = new ClearanceAgentClient({
      baseUrl: 'http://127.0.0.1:4400',
      principalAccount: PRINCIPAL_ACCOUNT,
      defaultAgentId: 'sub-agent-base-01',
      fetchImpl: mockFetch,
    });

    const result = await client.purchase({
      merchantDomain: 'acme-data.io',
      amountMinor: 500_000_000,
    });

    expect(result.outcome).toBe('HUMAN_CONSENT_REQUIRED');
    if (result.outcome === 'HUMAN_CONSENT_REQUIRED') {
      expect(result.orderId).toBe(4101);
      expect(result.orderRef).toBe('ord_4101');
      expect(result.escalation.status).toBe('AWAITING_HUMAN_CONSENT');
    }
  });

  it('returns BLOCKED on HTTP 403 DOMAIN_IDENTITY_MISMATCH for spoofed merchant twins', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/reputation/nullifier')) {
        return jsonResponse(200, {
          schemaVersion: 1,
          sellerBadgeId: '12802:0:104',
          buyerOwnerAccount: PRINCIPAL_ACCOUNT,
          orderId: 4100,
          epoch: 1,
          identityNullifierHex: '44'.repeat(32),
          issuedAtUnixSecs: 1_700_000_000,
          expiresAtUnixSecs: 1_700_003_600,
          ed25519SignatureHex: '55'.repeat(64),
          signerPublicKeyHex: '66'.repeat(32),
          piiZeroized: true,
        });
      }
      if (url.endsWith('/api/v1/reputation/feedback')) {
        return jsonResponse(201, {
          review: {
            reviewId: 'rev_demo_01',
            orderId: 4100,
            sellerBadgeId: '12802:0:104',
            sellerDomain: 'acme-data.io',
            principalAccount: PRINCIPAL_ACCOUNT,
            identityNullifierHex: '44'.repeat(32),
            ratingBps: 9_800,
            comment: 'Verified delivery',
            attestationSignatureHex: '55'.repeat(64),
            createdAtIso: new Date().toISOString(),
          },
        });
      }

      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      if (!body?.useStandingSession) {
        return jsonResponse(
          402,
          {
            code: 'PAYMENT_AND_ZK_REQUIRED',
            challenge: makeChallenge({
              orderId: 'ord_4102',
              numericOrderId: 4102,
              sellerDomain: 'acme-data-verify.io',
            }),
          },
          { 'WWW-Authenticate': 'X402-Concordium' },
        );
      }

      return jsonResponse(403, {
        code: 'DOMAIN_IDENTITY_MISMATCH',
        message: 'Manifest domain "acme-data.io" does not match request host "acme-data-verify.io"',
        status: 403,
      });
    };

    const client = new ClearanceAgentClient({
      baseUrl: 'http://127.0.0.1:4400',
      principalAccount: PRINCIPAL_ACCOUNT,
      defaultAgentId: 'sub-agent-base-01',
      fetchImpl: mockFetch,
    });

    const blocked = await client.purchase({
      merchantDomain: 'acme-data-verify.io',
      amountMinor: 25_000_000,
    });

    expect(blocked).toEqual({
      outcome: 'BLOCKED',
      httpStatus: 403,
      code: 'DOMAIN_IDENTITY_MISMATCH',
      message: 'Manifest domain "acme-data.io" does not match request host "acme-data-verify.io"',
    });

    const reviewRes = await client.submitVerifiedReview({
      orderId: 4100,
      sellerBadgeId: '12802:0:104',
      ratingBps: 9_800,
      comment: 'Verified delivery',
      idDocIssuer: 'GB',
      nationalIdNo: 'DOC-UNIT-01',
    });
    expect(reviewRes.status).toBe(201);
    expect(reviewRes.attestation.piiZeroized).toBe(true);
    expect(reviewRes.review.reviewId).toBe('rev_demo_01');
  });
});
