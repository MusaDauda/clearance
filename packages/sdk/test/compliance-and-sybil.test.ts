import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DossierExporter,
  encodeConcordiumAccount,
  NullifierService,
  REGULATORY_CITATIONS,
  verifySignedDossier,
  type Article12Dossier,
} from '../src/index.js';

function makeKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

const BUYER_A = encodeConcordiumAccount(new Uint8Array(32).fill(0x11));
const BUYER_B = encodeConcordiumAccount(new Uint8Array(32).fill(0x22));

describe('NullifierService', () => {
  it('produces identical nullifiers across accounts of the same person and zeroizes PII buffer', async () => {
    const keys = makeKeys();
    const svc = new NullifierService({
      domainPepper: randomBytes(32),
      ed25519PrivateKeyPem: keys.privateKeyPem,
      ed25519PublicKeyHex: keys.publicKeyHex,
    });

    let zeroedSnapshot: Buffer | null = null;
    const presA = {
      presentationId: 'pres-1',
      challengeBlockHash: 'aa'.repeat(32),
      credentialRegistrationId: 'cred-1',
      identityProviderIndex: 0,
      revealedAttributes: { idDocIssuer: 'GB', nationalIdNo: 'AB123456C' },
    };
    const attA = await svc.issueAttestation({
      sellerBadgeId: '12802:0:104',
      buyerOwnerAccount: BUYER_A,
      orderId: 1,
      presentation: presA,
      onBufferZeroized: (buf) => {
        zeroedSnapshot = Buffer.from(buf);
      },
    });

    expect(attA.piiZeroized).toBe(true);
    expect(presA.revealedAttributes.nationalIdNo).toBe('[REDACTED]');
    expect(zeroedSnapshot).not.toBeNull();
    expect(zeroedSnapshot!.every((b) => b === 0)).toBe(true);
    expect(svc.verifyAttestationSignature(attA)).toBe(true);

    const attB = await svc.issueAttestation({
      sellerBadgeId: '12802:0:104',
      buyerOwnerAccount: BUYER_B,
      orderId: 2,
      presentation: {
        presentationId: 'pres-2',
        challengeBlockHash: 'bb'.repeat(32),
        credentialRegistrationId: 'cred-2',
        identityProviderIndex: 0,
        revealedAttributes: { idDocIssuer: 'gb', nationalIdNo: 'AB123456C' },
      },
    });

    expect(attB.identityNullifierHex).toBe(attA.identityNullifierHex);
    expect(svc.verifyAttestationSignature(attB)).toBe(true);
  });
});

describe('DossierExporter', () => {
  it('signs canonical Article 12 dossier JSON, renders valid PDF, and detects tampering', () => {
    const keys = makeKeys();
    const exporter = new DossierExporter(keys.privateKeyPem, keys.publicKeyHex);
    const dossier: Article12Dossier = {
      schemaVersion: 'CLEARANCE-EU-AI-ACT-ART12-V1',
      dossierId: 'dos_2026_001',
      generatedAtIso: '2026-11-23T15:00:00Z',
      swarmSessionId: 'ses_demo_01',
      regulationRefs: [
        REGULATORY_CITATIONS.euAiActArticle12,
        REGULATORY_CITATIONS.ukOnlineSafetyAct,
      ],
      principalIdentity: {
        principalBadgeId: '12802:0:100',
        principalDid: `did:ccd:testnet:acc:${BUYER_A}`,
        ownerAccount: BUYER_A,
        corporateLeiCode: '5493001KJTIIGC8Y1R12',
        leiCredentialHash: 'cc'.repeat(32),
        cis8004ContractIndex: '12802,0',
      },
      delegationTimeline: [],
      zkVerificationReceipts: [
        {
          receiptId: 'zk_001',
          verifierEndpoint: 'https://web3id-verifier.testnet.concordium.com/v0/verify',
          challengeBlockHash: 'dd'.repeat(32),
          statementHash: 'ee'.repeat(32),
          predicatesVerified: ['dob <= 20081123 (18+)', 'countryOfResidence in {GB,DE,FR,NL}'],
          rawPiiStored: false,
          verifiedAtIso: '2026-11-23T14:58:00Z',
        },
      ],
      humanConsentReceipts: [],
      escrowAndSybilAudit: [],
      privacyGuardianEscalation: {
        legalNotice:
          'Concordium identity disclosure requires a formal judicial court order and is never a self-serve API.',
        statutoryBasis: [
          REGULATORY_CITATIONS.euAiActArticle12,
          REGULATORY_CITATIONS.ukOnlineSafetyAct,
        ],
        subjectOwnerAccount: BUYER_A,
        subjectDid: `did:ccd:testnet:acc:${BUYER_A}`,
        credentialRegistrationId: 'cred_reg_01',
        identityProviderIndex: 0,
        requiredCourtOrderJurisdictions: 2,
        anonymityRevokerQuorum:
          '2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider',
        privacyGuardiansUrl: 'https://www.concordium.com/privacy-guardians',
      },
    };

    const signed = exporter.exportSigned(dossier);
    expect(signed.canonicalJson).toContain('£18 million');
    expect(signed.canonicalJson).not.toMatch(/\u20ac\s*18/i);
    expect(verifySignedDossier(signed).valid).toBe(true);

    const pdf = exporter.renderPdfBuffer(signed);
    expect(pdf.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(pdf.toString('ascii')).toContain('GBP 18 million');
    expect(pdf.toString('ascii')).toContain('%%EOF');

    const tampered = {
      ...signed,
      dossier: { ...signed.dossier, swarmSessionId: 'ses_tampered' },
    };
    expect(verifySignedDossier(tampered).valid).toBe(false);
  });
});
