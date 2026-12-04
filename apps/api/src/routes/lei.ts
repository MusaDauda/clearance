import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { canonicalizeJson, sha256Hex } from '@clearance/sdk';
import type { ApiContext } from '../context.js';
import type { CorporateLeiVcCore, CorporateLeiVcRecord } from '../db/store.js';

export interface IssueCorporateLeiParams {
  readonly principalAccount: string;
  readonly corporateLei: string;
  readonly entityName: string;
  readonly jurisdiction: string;
  readonly network: 'testnet' | 'mainnet';
  readonly maxAutoSpendMinor: number;
  readonly issuerPrivateKeyPem: string;
  readonly issuerPublicKeyHex: string;
  readonly credentialId?: string;
  readonly issuedAt?: Date;
}

export function issueSignedCorporateLeiVc(params: IssueCorporateLeiParams): CorporateLeiVcRecord {
  const now = params.issuedAt ?? new Date();
  const issuedAtIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + 365 * 86_400_000).toISOString();
  const credentialId = params.credentialId ?? `urn:uuid:${randomUUID()}`;
  const issuerPublicKeyHex = params.issuerPublicKeyHex.toLowerCase();
  const issuerDid = `did:ccd:${params.network}:issuer:${issuerPublicKeyHex.slice(0, 16)}`;
  const subjectDid = `did:ccd:${params.network}:acc:${params.principalAccount}`;

  const vcCore: CorporateLeiVcCore = {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    id: credentialId,
    type: ['VerifiableCredential', 'CorporateLeiCredential'],
    issuer: issuerDid,
    issuanceDate: issuedAtIso,
    expirationDate: expiresAtIso,
    credentialSubject: {
      id: subjectDid,
      principalAccount: params.principalAccount,
      corporateLei: params.corporateLei,
      entityName: params.entityName,
      jurisdiction: params.jurisdiction,
      maxAutoSpendMinor: params.maxAutoSpendMinor,
    },
  };

  const canonical = canonicalizeJson(vcCore);
  const payloadSha256 = sha256Hex(canonical);
  const signatureHex = sign(
    null,
    Buffer.from(canonical, 'utf8'),
    createPrivateKey(params.issuerPrivateKeyPem),
  ).toString('hex');

  return {
    credentialId,
    principalAccount: params.principalAccount,
    corporateLei: params.corporateLei,
    entityName: params.entityName,
    jurisdiction: params.jurisdiction,
    issuedAtIso,
    expiresAtIso,
    payloadSha256,
    signatureHex,
    issuerPublicKeyHex,
    verifiableCredential: {
      ...vcCore,
      proof: {
        type: 'Ed25519Signature2020',
        created: issuedAtIso,
        verificationMethod: `${issuerDid}#key-1`,
        proofPurpose: 'assertionMethod',
        payloadSha256Hex: payloadSha256,
        ed25519SignatureHex: signatureHex,
        issuerPublicKeyHex,
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function verifyCorporateLeiVc(input: unknown): {
  valid: boolean;
  recomputedSha256Hex: string;
  reason?: string;
} {
  try {
    if (!isRecord(input)) {
      return { valid: false, recomputedSha256Hex: '', reason: 'Credential payload must be an object' };
    }

    const candidate = isRecord(input.credential) ? input.credential : input;
    const rawVc = isRecord(candidate.verifiableCredential)
      ? candidate.verifiableCredential
      : isRecord(candidate.credentialSubject)
        ? candidate
        : null;

    if (!rawVc || !isRecord(rawVc.credentialSubject)) {
      return { valid: false, recomputedSha256Hex: '', reason: 'Missing W3C credentialSubject block' };
    }

    const proof = isRecord(rawVc.proof) ? rawVc.proof : null;
    const { proof: _omittedProof, ...baseCore } = rawVc;
    void _omittedProof;

    const subject = rawVc.credentialSubject;
    const topLei = typeof candidate.corporateLei === 'string' ? candidate.corporateLei : undefined;
    const topEntity = typeof candidate.entityName === 'string' ? candidate.entityName : undefined;
    const topJurisdiction = typeof candidate.jurisdiction === 'string' ? candidate.jurisdiction : undefined;
    const topPrincipal = typeof candidate.principalAccount === 'string' ? candidate.principalAccount : undefined;
    const topId = typeof candidate.credentialId === 'string' ? candidate.credentialId : undefined;
    const topIssued = typeof candidate.issuedAtIso === 'string' ? candidate.issuedAtIso : undefined;
    const topExpires = typeof candidate.expiresAtIso === 'string' ? candidate.expiresAtIso : undefined;

    const topLevelTampered =
      (topLei !== undefined && topLei !== subject.corporateLei) ||
      (topEntity !== undefined && topEntity !== subject.entityName) ||
      (topJurisdiction !== undefined && topJurisdiction !== subject.jurisdiction) ||
      (topPrincipal !== undefined && topPrincipal !== subject.principalAccount) ||
      (topId !== undefined && topId !== baseCore.id) ||
      (topIssued !== undefined && topIssued !== baseCore.issuanceDate) ||
      (topExpires !== undefined && topExpires !== baseCore.expirationDate);

    const effectiveCore: Record<string, unknown> = topLevelTampered
      ? {
          ...baseCore,
          ...(topId !== undefined ? { id: topId } : {}),
          ...(topIssued !== undefined ? { issuanceDate: topIssued } : {}),
          ...(topExpires !== undefined ? { expirationDate: topExpires } : {}),
          credentialSubject: {
            ...subject,
            ...(topPrincipal !== undefined ? { principalAccount: topPrincipal } : {}),
            ...(topLei !== undefined ? { corporateLei: topLei } : {}),
            ...(topEntity !== undefined ? { entityName: topEntity } : {}),
            ...(topJurisdiction !== undefined ? { jurisdiction: topJurisdiction } : {}),
          },
        }
      : baseCore;

    const canonical = canonicalizeJson(effectiveCore);
    const recomputedSha256Hex = sha256Hex(canonical);

    const expectedSha =
      (typeof candidate.payloadSha256 === 'string' ? candidate.payloadSha256 : undefined) ??
      (proof && typeof proof.payloadSha256Hex === 'string' ? proof.payloadSha256Hex : undefined);
    const signatureHex =
      (typeof candidate.signatureHex === 'string' ? candidate.signatureHex : undefined) ??
      (proof && typeof proof.ed25519SignatureHex === 'string' ? proof.ed25519SignatureHex : undefined);
    const issuerPublicKeyHex =
      (typeof candidate.issuerPublicKeyHex === 'string' ? candidate.issuerPublicKeyHex : undefined) ??
      (proof && typeof proof.issuerPublicKeyHex === 'string' ? proof.issuerPublicKeyHex : undefined);

    if (topLevelTampered || !expectedSha || recomputedSha256Hex !== expectedSha.toLowerCase()) {
      return {
        valid: false,
        recomputedSha256Hex,
        reason: 'Canonical SHA-256 digest mismatch (credential body was modified)',
      };
    }

    if (!signatureHex || !issuerPublicKeyHex) {
      return {
        valid: false,
        recomputedSha256Hex,
        reason: 'Missing Ed25519 signature or issuer public key',
      };
    }

    const cleanPub = issuerPublicKeyHex.replace(/^0x/i, '');
    const cleanSig = signatureHex.replace(/^0x/i, '');
    if (!/^[0-9a-f]{64}$/i.test(cleanPub) || !/^[0-9a-f]{128}$/i.test(cleanSig)) {
      return {
        valid: false,
        recomputedSha256Hex,
        reason: 'Malformed Ed25519 key or signature encoding',
      };
    }

    const pub = Buffer.from(cleanPub, 'hex');
    const sig = Buffer.from(cleanSig, 'hex');
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]);
    const valid = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      createPublicKey({ key: spki, format: 'der', type: 'spki' }),
      sig,
    );

    return valid
      ? { valid: true, recomputedSha256Hex }
      : { valid: false, recomputedSha256Hex, reason: 'Ed25519 signature verification failed' };
  } catch (err) {
    return {
      valid: false,
      recomputedSha256Hex: '',
      reason: err instanceof Error ? err.message : 'Verification failed',
    };
  }
}

export async function registerLeiRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.post<{
    Body: {
      principalAccount?: string;
      corporateLei: string;
      entityName?: string;
      jurisdiction?: string;
    };
  }>('/api/v1/lei/issue', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const lei = (req.body?.corporateLei ?? '').trim();

    if (!/^[A-Z0-9]{20}$/.test(lei)) {
      return reply.status(400).send({
        code: 'INVALID_LEI_FORMAT',
        message: 'Corporate LEI must match ISO 17442 20-character uppercase alphanumeric format',
        status: 400,
      });
    }

    const entityName = req.body?.entityName?.trim() || principal.entityName;
    const jurisdiction = req.body?.jurisdiction?.trim().toUpperCase() || principal.jurisdiction;

    const credential = issueSignedCorporateLeiVc({
      principalAccount: account,
      corporateLei: lei,
      entityName,
      jurisdiction,
      network: principal.network,
      maxAutoSpendMinor: principal.autoSpendCapMinor,
      issuerPrivateKeyPem: ctx.keys.dossier.privateKeyPem,
      issuerPublicKeyHex: ctx.keys.dossier.publicKeyHex,
    });

    ctx.store.leiCredentials.set(account, credential);
    principal.corporateLei = lei;
    principal.entityName = entityName;
    principal.jurisdiction = jurisdiction;
    principal.leiCredentialHash = credential.payloadSha256;

    ctx.logAudit({
      principalAccount: account,
      category: 'DELEGATION',
      summary: `Issued signed W3C CorporateLeiCredential for ${lei} (${entityName})`,
      txHash: null,
      payload: {
        credentialId: credential.credentialId,
        corporateLei: lei,
        entityName,
        jurisdiction,
        payloadSha256: credential.payloadSha256,
      },
    });

    return { credential };
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/lei/credentials', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    return {
      credential: ctx.store.leiCredentials.get(account) ?? null,
    };
  });

  app.post('/api/v1/lei/verify', async (req) => {
    return verifyCorporateLeiVc(req.body);
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/webhooks/outbox', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const items = ctx.store.getWebhookOutbox(account);
    const deliveredCount = items.filter((item) => item.deliveryStatus === 'DELIVERED').length;
    return {
      outbox: items,
      deliveredCount,
    };
  });
}
