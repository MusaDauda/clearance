import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildComplianceZkStatement,
  buildScopedZkChallenge,
  ClearanceError,
  createLocalZkPresentation,
  Web3IdVerifier,
} from '../src/index.js';

function makeProverKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

describe('Web3IdVerifier', () => {
  const blockHash = '9a'.repeat(32);
  const blockHeight = 9_412_100;
  const statement = buildComplianceZkStatement({
    minimumAgeYears: 18,
    referenceDate: new Date('2026-11-23T00:00:00Z'),
    allowedCountries: ['GB', 'DE', 'FR', 'NL'],
  });

  it('builds compound age-range and country-set statements', () => {
    expect(statement.statement).toEqual([
      {
        type: 'AttributeInRange',
        attributeTag: 'dob',
        lower: '19000101',
        upper: '20081123',
      },
      {
        type: 'AttributeInSet',
        attributeTag: 'countryOfResidence',
        set: ['DE', 'FR', 'GB', 'NL'],
      },
    ]);
  });

  it('accepts valid adult UK resident proof with rawPiiStored=false and blocks replay', async () => {
    const keys = makeProverKeys();
    const verifier = new Web3IdVerifier({
      verifierUrl: 'https://web3id-verifier.testnet.concordium.com/v0/verify',
    });
    const challengeHash = buildScopedZkChallenge({
      recentBlockHash: blockHash,
      sellerBadgeId: '12802:0:104',
      orderId: 'ord_101',
      amountMinor: 25_000_000,
    });
    const presentation = createLocalZkPresentation({
      challengeHash,
      challengeBlockHash: blockHash,
      challengeBlockHeight: blockHeight - 2,
      statement,
      dobYyyymmdd: '19950615',
      countryCode: 'GB',
      proverPrivateKeyPem: keys.privateKeyPem,
      proverPublicKeyHex: keys.publicKeyHex,
    });

    const receipt = await verifier.verifyPresentation({
      presentation,
      expectedChallengeHash: challengeHash,
      currentBlockHeight: blockHeight,
    });
    expect(receipt.rawPiiStored).toBe(false);
    expect(JSON.stringify(receipt)).not.toContain('19950615');

    await expect(
      verifier.verifyPresentation({
        presentation,
        expectedChallengeHash: challengeHash,
        currentBlockHeight: blockHeight,
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ZK_PROOF_STALE_OR_REPLAYED',
      status: 401,
    });
  });

  it('rejects underage, non-permitted country, stale block, and RevealAttribute', async () => {
    const keys = makeProverKeys();
    const verifier = new Web3IdVerifier({
      verifierUrl: 'https://web3id-verifier.testnet.concordium.com/v0/verify',
      maxBlockLag: 15,
    });

    const c1 = buildScopedZkChallenge({
      recentBlockHash: blockHash,
      sellerBadgeId: '12802:0:104',
      orderId: 'ord_underage',
      amountMinor: 10_000_000,
    });
    const underage = createLocalZkPresentation({
      challengeHash: c1,
      challengeBlockHash: blockHash,
      challengeBlockHeight: blockHeight,
      statement,
      dobYyyymmdd: '20120514',
      countryCode: 'GB',
      proverPrivateKeyPem: keys.privateKeyPem,
      proverPublicKeyHex: keys.publicKeyHex,
    });
    await expect(
      verifier.verifyPresentation({
        presentation: underage,
        expectedChallengeHash: c1,
        currentBlockHeight: blockHeight,
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ZK_POLICY_VIOLATION',
      status: 403,
    });

    const c2 = buildScopedZkChallenge({
      recentBlockHash: blockHash,
      sellerBadgeId: '12802:0:104',
      orderId: 'ord_us',
      amountMinor: 10_000_000,
    });
    const restricted = createLocalZkPresentation({
      challengeHash: c2,
      challengeBlockHash: blockHash,
      challengeBlockHeight: blockHeight,
      statement,
      dobYyyymmdd: '19900101',
      countryCode: 'US',
      proverPrivateKeyPem: keys.privateKeyPem,
      proverPublicKeyHex: keys.publicKeyHex,
    });
    await expect(
      verifier.verifyPresentation({
        presentation: restricted,
        expectedChallengeHash: c2,
        currentBlockHeight: blockHeight,
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ZK_POLICY_VIOLATION',
      status: 403,
    });

    const c3 = buildScopedZkChallenge({
      recentBlockHash: blockHash,
      sellerBadgeId: '12802:0:104',
      orderId: 'ord_stale',
      amountMinor: 10_000_000,
    });
    const stale = createLocalZkPresentation({
      challengeHash: c3,
      challengeBlockHash: blockHash,
      challengeBlockHeight: blockHeight - 20,
      statement,
      dobYyyymmdd: '19900101',
      countryCode: 'GB',
      proverPrivateKeyPem: keys.privateKeyPem,
      proverPublicKeyHex: keys.publicKeyHex,
    });
    await expect(
      verifier.verifyPresentation({
        presentation: stale,
        expectedChallengeHash: c3,
        currentBlockHeight: blockHeight,
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ZK_PROOF_STALE_OR_REPLAYED',
      status: 401,
    });

    const revealStmt = {
      ...statement,
      statement: [...statement.statement, { type: 'RevealAttribute' as const, attributeTag: 'dob' }],
    };
    const revealPres = createLocalZkPresentation({
      challengeHash: c3,
      challengeBlockHash: blockHash,
      challengeBlockHeight: blockHeight,
      statement: revealStmt,
      dobYyyymmdd: '19900101',
      countryCode: 'GB',
      proverPrivateKeyPem: keys.privateKeyPem,
      proverPublicKeyHex: keys.publicKeyHex,
    });
    await expect(
      verifier.verifyPresentation({
        presentation: revealPres,
        expectedChallengeHash: c3,
        currentBlockHeight: blockHeight,
      }),
    ).rejects.toMatchObject<Partial<ClearanceError>>({
      code: 'ZK_PII_REVEAL_FORBIDDEN',
      status: 400,
    });
  });
});
