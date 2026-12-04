import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { canonicalizeJson, sha256Hex } from '../crypto/jcs.js';
import { ClearanceError, REGULATORY_CITATIONS } from '../types.js';

export interface Article12Dossier {
  readonly schemaVersion: 'CLEARANCE-EU-AI-ACT-ART12-V1';
  readonly dossierId: string;
  readonly generatedAtIso: string;
  readonly swarmSessionId: string;
  readonly regulationRefs: readonly [string, string];
  readonly principalIdentity: {
    readonly principalBadgeId: string;
    readonly principalDid: string;
    readonly ownerAccount: string;
    readonly corporateLeiCode: string;
    readonly leiCredentialHash: string;
    readonly cis8004ContractIndex: string;
  };
  readonly delegationTimeline: ReadonlyArray<{
    readonly eventId: string;
    readonly eventType:
      | 'REGISTER_SUB_AGENT'
      | 'UPDATE_POLICY'
      | 'REVOKE_SUB_AGENT'
      | 'GLOBAL_KILL_SWITCH';
    readonly subAgentKeyHex: string;
    readonly chainType: 'evm-secp256k1' | 'solana-ed25519';
    readonly perTxCapMinor: number;
    readonly dailyCapMinor: number;
    readonly txHash: string;
    readonly explorerUrl: string;
    readonly finalizedAtIso: string;
  }>;
  readonly zkVerificationReceipts: ReadonlyArray<{
    readonly receiptId: string;
    readonly verifierEndpoint: string;
    readonly challengeBlockHash: string;
    readonly statementHash: string;
    readonly predicatesVerified: readonly string[];
    readonly rawPiiStored: false;
    readonly verifiedAtIso: string;
  }>;
  readonly humanConsentReceipts: ReadonlyArray<{
    readonly orderId: number;
    readonly consentTier: 'STANDING_SESSION' | 'ONCHAIN_HUMAN_COSIGN';
    readonly amountMinor: number;
    readonly thresholdMinor: number;
    readonly verifiedSellerDomain: string;
    readonly sellerBadgeId: string;
    readonly humanApproverAccount: string;
    readonly sponsoredTxHash: string;
    readonly explorerUrl: string;
    readonly approvedAtIso: string;
  }>;
  readonly escrowAndSybilAudit: ReadonlyArray<{
    readonly orderId: number;
    readonly escrowReceiptId: number;
    readonly settlementRail: 'cis2_teurq_escrow' | 'native_ccd_escrow' | 'plt_direct';
    readonly amountMinor: number;
    readonly expectedSchemaHash: string;
    readonly revealedPayloadSha256: string;
    readonly outcome: 'RELEASED' | 'REFUNDED_TIMEOUT' | 'BLOCKED_KILL_SWITCH' | 'DIRECT_SETTLED';
    readonly settlementTxHash: string;
    readonly identityNullifierHex?: string;
  }>;
  readonly privacyGuardianEscalation: {
    readonly legalNotice: 'Concordium identity disclosure requires a formal judicial court order and is never a self-serve API.';
    readonly statutoryBasis: readonly [string, string];
    readonly subjectOwnerAccount: string;
    readonly subjectDid: string;
    readonly credentialRegistrationId: string;
    readonly identityProviderIndex: number;
    readonly requiredCourtOrderJurisdictions: 2;
    readonly anonymityRevokerQuorum: '2-of-3 Independent Privacy Guardian Law Firms + Issuing Identity Provider';
    readonly privacyGuardiansUrl: 'https://www.concordium.com/privacy-guardians';
  };
}

export interface SignedArticle12Dossier {
  readonly dossier: Article12Dossier;
  readonly canonicalJson: string;
  readonly canonicalSha256Hex: string;
  readonly ed25519SignatureHex: string;
  readonly signerPublicKeyHex: string;
}

export class DossierExporter {
  private readonly privateKeyPem: string;
  private readonly publicKeyHex: string;

  constructor(privateKeyPem: string, publicKeyHex: string) {
    this.privateKeyPem = privateKeyPem;
    this.publicKeyHex = publicKeyHex.toLowerCase();
  }

  exportSigned(dossier: Article12Dossier): SignedArticle12Dossier {
    for (const receipt of dossier.zkVerificationReceipts) {
      if (receipt.rawPiiStored !== false) {
        throw new ClearanceError(
          'COMPLIANCE_PII_VIOLATION',
          'Article 12 ZK verification receipts must have rawPiiStored set to false',
          400,
        );
      }
    }

    const canonicalJson = canonicalizeJson(dossier);
    const canonicalSha256Hex = sha256Hex(canonicalJson);
    const sig = sign(
      null,
      Buffer.from(canonicalSha256Hex, 'utf8'),
      createPrivateKey(this.privateKeyPem),
    );

    return {
      dossier,
      canonicalJson,
      canonicalSha256Hex,
      ed25519SignatureHex: sig.toString('hex'),
      signerPublicKeyHex: this.publicKeyHex,
    };
  }

  renderPdfBuffer(bundle: SignedArticle12Dossier): Buffer {
    const d = bundle.dossier;
    const lines: string[] = [
      'CLEARANCE - EU AI ACT ARTICLE 12 COMPLIANCE DOSSIER',
      `Dossier ID: ${d.dossierId}`,
      `Generated: ${d.generatedAtIso}`,
      `Schema: ${d.schemaVersion}`,
      `Regulations: ${REGULATORY_CITATIONS.euAiActArticle12}`,
      `Age Assurance: ${REGULATORY_CITATIONS.ukOnlineSafetyAct}`,
      '',
      '1. PRINCIPAL IDENTITY & CORPORATE ANCHOR',
      `   Owner Account: ${d.principalIdentity.ownerAccount}`,
      `   DID: ${d.principalIdentity.principalDid}`,
      `   Corporate LEI: ${d.principalIdentity.corporateLeiCode}`,
      `   CIS-8004 Badge: ${d.principalIdentity.principalBadgeId} (${d.principalIdentity.cis8004ContractIndex})`,
      '',
      `2. DELEGATION & KILL-SWITCH TIMELINE (${d.delegationTimeline.length} events)`,
      ...d.delegationTimeline.slice(0, 8).map(
        (ev) => `   - ${ev.eventType} | ${ev.chainType} | tx ${ev.txHash.slice(0, 16)}... | ${ev.finalizedAtIso}`,
      ),
      '',
      `3. ZERO-PII WEB3ID ZK RECEIPTS (${d.zkVerificationReceipts.length} receipts, rawPiiStored=false)`,
      ...d.zkVerificationReceipts.slice(0, 6).map(
        (r) => `   - ${r.receiptId} | ${r.predicatesVerified.join('; ')} | block ${r.challengeBlockHash.slice(0, 16)}...`,
      ),
      '',
      `4. HUMAN CONSENT RECEIPTS (${d.humanConsentReceipts.length} records)`,
      ...d.humanConsentReceipts.slice(0, 6).map(
        (c) => `   - Order #${c.orderId} | ${c.consentTier} | EUR ${(c.amountMinor / 1_000_000).toFixed(2)} | ${c.verifiedSellerDomain}`,
      ),
      '',
      `5. COMMIT-REVEAL ESCROW & SYBIL AUDIT (${d.escrowAndSybilAudit.length} settlements)`,
      ...d.escrowAndSybilAudit.slice(0, 6).map(
        (e) => `   - Order #${e.orderId} | ${e.settlementRail} | ${e.outcome} | sha256 ${e.revealedPayloadSha256.slice(0, 16)}...`,
      ),
      '',
      '6. PRIVACY GUARDIAN JUDICIAL ESCALATION PACKET',
      `   Notice: ${d.privacyGuardianEscalation.legalNotice}`,
      `   Subject Account: ${d.privacyGuardianEscalation.subjectOwnerAccount}`,
      `   Credential Reg ID: ${d.privacyGuardianEscalation.credentialRegistrationId}`,
      `   Identity Provider Index: ${d.privacyGuardianEscalation.identityProviderIndex}`,
      `   Quorum: ${d.privacyGuardianEscalation.anonymityRevokerQuorum}`,
      `   Jurisdictions Required: ${d.privacyGuardianEscalation.requiredCourtOrderJurisdictions}`,
      '',
      'CRYPTOGRAPHIC ATTESTATION (RFC 8785 JCS + ED25519)',
      `   SHA-256: ${bundle.canonicalSha256Hex}`,
      `   Signer PubKey: ${bundle.signerPublicKeyHex}`,
      `   Ed25519 Sig: ${bundle.ed25519SignatureHex.slice(0, 64)}...`,
    ];

    return buildMinimalPdf(lines);
  }
}

export function verifySignedDossier(bundle: SignedArticle12Dossier): {
  valid: boolean;
  recomputedSha256Hex: string;
  reason?: string;
} {
  try {
    const recomputedCanonical = canonicalizeJson(bundle.dossier);
    const recomputedSha256Hex = sha256Hex(recomputedCanonical);
    if (recomputedSha256Hex !== bundle.canonicalSha256Hex) {
      return {
        valid: false,
        recomputedSha256Hex,
        reason: 'Canonical SHA-256 digest mismatch (dossier body was modified)',
      };
    }

    const pub = Buffer.from(bundle.signerPublicKeyHex, 'hex');
    const sig = Buffer.from(bundle.ed25519SignatureHex, 'hex');
    if (pub.length !== 32 || sig.length !== 64) {
      return { valid: false, recomputedSha256Hex, reason: 'Malformed Ed25519 key or signature' };
    }
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]);
    const ok = verify(
      null,
      Buffer.from(recomputedSha256Hex, 'utf8'),
      createPublicKey({ key: spki, format: 'der', type: 'spki' }),
      sig,
    );
    return ok
      ? { valid: true, recomputedSha256Hex }
      : { valid: false, recomputedSha256Hex, reason: 'Ed25519 signature invalid' };
  } catch (err) {
    return {
      valid: false,
      recomputedSha256Hex: '',
      reason: err instanceof Error ? err.message : 'Verification failed',
    };
  }
}

function escapePdfText(line: string): string {
  // Strip non-ASCII pound sign safely for WinAnsi/Helvetica compatibility.
  const normalized = line.replaceAll('£', 'GBP ').replaceAll('€', 'EUR ').replace(/[^\x20-\x7e]/g, ' ');
  return normalized.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function buildMinimalPdf(lines: readonly string[]): Buffer {
  const contentLines = ['BT', '/F1 8.5 Tf', '36 760 Td', '11 TL'];
  for (const line of lines) {
    contentLines.push(`(${escapePdfText(line)}) Tj T*`);
  }
  contentLines.push('ET');
  const stream = contentLines.join('\n');
  const streamBuf = Buffer.from(stream, 'ascii');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamBuf.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'ascii'));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, 'ascii');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]!).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'ascii');
}
