import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  Cis2EscrowRail,
  ClearanceError,
  ConsentRouter,
  encodeConcordiumAccount,
  LockProvider,
  PltDirectRail,
  sha256Hex,
  SponsorService,
  TransactionExpiryWindow,
} from '../src/index.js';

function makeKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

const BUYER = encodeConcordiumAccount(new Uint8Array(32).fill(0x10));
const SELLER = encodeConcordiumAccount(new Uint8Array(32).fill(0x20));
const SPONSOR = encodeConcordiumAccount(new Uint8Array(32).fill(0x30));

describe('ConsentRouter', () => {
  it('auto-approves orders <= €50 and escalates €500 orders for human consent', () => {
    const keys = makeKeys();
    const router = new ConsentRouter({
      signerPrivateKeyPem: keys.privateKeyPem,
      signerPublicKeyHex: keys.publicKeyHex,
    });
    const receipt = router.issueSessionReceipt({
      principalAccount: BUYER,
      agentId: 'sub-agent-base-01',
      perTxAutoCapMinor: 50_000_000,
      dailyCapMinor: 200_000_000,
      predicatesVerified: ['dob <= 20081123 (18+)', 'countryOfResidence in {GB,DE,FR,NL}'],
      challengeBlockHash: 'ab'.repeat(32),
      ttlSeconds: 900,
    });

    const low = router.evaluateOrder({ receipt, amountMinor: 15_000_000 });
    expect(low.decision).toBe('AUTO_APPROVED_ZK_SESSION');
    if (low.decision === 'AUTO_APPROVED_ZK_SESSION') {
      expect(low.remainingDailyMinor).toBe(185_000_000);
    }

    const high = router.evaluateOrder({ receipt, amountMinor: 500_000_000 });
    expect(high.decision).toBe('HUMAN_CONSENT_REQUIRED');

    const approved = router.evaluateOrder({
      receipt,
      amountMinor: 500_000_000,
      humanApproved: true,
    });
    expect(approved.decision).toBe('AUTO_APPROVED_ZK_SESSION');
  });
});

describe('SponsorService', () => {
  it('enforces expiry bounds, contract allowlist, hourly rate limit, and daily gas cap', () => {
    const keys = makeKeys();
    const sponsor = new SponsorService({
      sponsorAccount: SPONSOR,
      sponsorPrivateKeyPem: keys.privateKeyPem,
      allowedContractIndices: [12850n, 12851n, 12852n, 12853n],
      maxExpirySeconds: 60,
      maxTxPerHour: 30,
      dailyGasCapMicroCcd: 5_000_000n,
    });
    const now = new Date('2026-11-23T10:00:00Z');

    expect(() =>
      sponsor.cosignTransaction(
        {
          txType: 'updateContract',
          sender: BUYER,
          nonce: 1n,
          expiry: TransactionExpiryWindow.secondsFromNow(120, now),
          contract: { index: 12852n, subindex: 0n },
          entrypoint: 'clearance_escrow.lock_escrow',
          parameterHex: '00',
          energy: 20_000n,
        },
        now,
      ),
    ).toThrowError(expect.objectContaining({ code: 'SPONSOR_EXPIRY_TOO_LONG', status: 422 }));

    expect(() =>
      sponsor.cosignTransaction(
        {
          txType: 'updateContract',
          sender: BUYER,
          nonce: 1n,
          expiry: TransactionExpiryWindow.secondsFromNow(35, now),
          contract: { index: 99999n, subindex: 0n },
          entrypoint: 'evil.drain',
          parameterHex: '00',
          energy: 20_000n,
        },
        now,
      ),
    ).toThrowError(expect.objectContaining({ code: 'SPONSOR_CONTRACT_NOT_ALLOWED', status: 403 }));

    for (let i = 1; i <= 30; i++) {
      const tx = sponsor.cosignTransaction(
        {
          txType: 'updateContract',
          sender: BUYER,
          nonce: BigInt(i),
          expiry: TransactionExpiryWindow.secondsFromNow(35, now),
          contract: { index: 12852n, subindex: 0n },
          entrypoint: 'clearance_escrow.lock_escrow',
          parameterHex: '01',
          energy: 20_000n,
          estimatedFeeMicroCcd: 100_000n,
        },
        now,
      );
      expect(tx.userGasCostMicroCcd).toBe('0');
    }

    expect(() =>
      sponsor.cosignTransaction(
        {
          txType: 'updateContract',
          sender: BUYER,
          nonce: 31n,
          expiry: TransactionExpiryWindow.secondsFromNow(35, now),
          contract: { index: 12852n, subindex: 0n },
          entrypoint: 'clearance_escrow.lock_escrow',
          parameterHex: '01',
          energy: 20_000n,
          estimatedFeeMicroCcd: 100_000n,
        },
        now,
      ),
    ).toThrowError(expect.objectContaining({ code: 'SPONSOR_RATE_LIMIT_EXCEEDED', status: 429 }));

    expect(() =>
      sponsor.cosignTransaction(
        {
          txType: 'tokenUpdate',
          sender: SELLER,
          nonce: 1n,
          expiry: TransactionExpiryWindow.secondsFromNow(35, now),
          tokenId: 'EURQ',
          recipient: BUYER,
          amountMinor: 10_000_000n,
          estimatedFeeMicroCcd: 6_000_000n,
        },
        now,
      ),
    ).toThrowError(expect.objectContaining({ code: 'SPONSOR_GAS_CAP_REACHED', status: 402 }));
  });
});

describe('LockProvider dual settlement rails', () => {
  it('supports CIS-2 commit-reveal settlement, garbage reveal rejection, refund, and PLT direct rail', async () => {
    const keys = makeKeys();
    const sponsor = new SponsorService({
      sponsorAccount: SPONSOR,
      sponsorPrivateKeyPem: keys.privateKeyPem,
      allowedContractIndices: [12852n],
    });
    const provider = new LockProvider(
      new Cis2EscrowRail({ escrowContract: { index: 12852n, subindex: 0n }, sponsor }),
      new PltDirectRail({ tokenId: 'EURQ', sponsor }),
    );
    const schemaHash = sha256Hex('{"type":"object","required":["telemetry"]}');
    const now = new Date('2026-11-23T12:00:00Z');

    const { record } = await provider.cis2Escrow.executeLock({
      orderId: 501,
      buyerPrincipal: BUYER,
      subAgentKeyHex: '42'.repeat(32),
      sellerAccount: SELLER,
      sellerBadgeId: '12802:0:104',
      sellerDomain: 'acme-data.io',
      amountMinor: 25_000_000,
      rail: 'cis2_teurq_escrow',
      expectedSchemaHash: schemaHash,
      requiredFieldMarker: '"telemetry":',
      slaDurationSecs: 60,
      nonce: 1n,
      now,
    });
    expect(record.status).toBe('Locked');

    const payload = '{"telemetry":[{"station":"EGLL","tempC":11}]}';
    const digest = sha256Hex(payload);
    provider.cis2Escrow.commitDelivery(501, digest, now);

    const released = await provider.cis2Escrow.revealAndSettle({
      orderId: 501,
      payloadPreimage: payload,
      schemaHash,
      nonce: 2n,
      now: new Date(now.getTime() + 5_000),
    });
    expect(released.record.status).toBe('Released');
    expect(released.record.revealedPayloadSha256).toBe(digest);

    await provider.cis2Escrow.executeLock({
      orderId: 502,
      buyerPrincipal: BUYER,
      subAgentKeyHex: '42'.repeat(32),
      sellerAccount: SELLER,
      sellerBadgeId: '12802:0:104',
      sellerDomain: 'bad-feed.io',
      amountMinor: 40_000_000,
      rail: 'cis2_teurq_escrow',
      expectedSchemaHash: schemaHash,
      requiredFieldMarker: '"telemetry":',
      slaDurationSecs: 30,
      nonce: 3n,
      now,
    });

    await expect(
      provider.cis2Escrow.revealAndSettle({
        orderId: 502,
        payloadPreimage: '{}',
        schemaHash,
        nonce: 4n,
        now: new Date(now.getTime() + 5_000),
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ESCROW_PREIMAGE_MISMATCH',
      status: 422,
    });

    const refunded = await provider.cis2Escrow.claimTimeoutRefund({
      orderId: 502,
      nonce: 5n,
      now: new Date(now.getTime() + 35_000),
    });
    expect(refunded.record.status).toBe('Refunded');

    const plt = await provider.select('plt_direct').executeLock({
      orderId: 503,
      buyerPrincipal: BUYER,
      subAgentKeyHex: '42'.repeat(32),
      sellerAccount: SELLER,
      sellerBadgeId: '12802:0:104',
      sellerDomain: 'acme-data.io',
      amountMinor: 12_000_000,
      rail: 'plt_direct',
      expectedSchemaHash: schemaHash,
      slaDurationSecs: 0,
      nonce: 6n,
      now,
    });
    expect(plt.record.status).toBe('DirectSettled');
    expect(plt.sponsoredTx.txType).toBe('tokenUpdate');
  });
});
