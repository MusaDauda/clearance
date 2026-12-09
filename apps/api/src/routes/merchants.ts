import type { FastifyInstance } from 'fastify';
import {
  buildAgentCard,
  ClearanceError,
  sha256Hex,
  signDomainManifest,
} from '@clearance/sdk';
import { LEGIT_MERCHANT_ACCOUNT, type ApiContext } from '../context.js';

export async function registerMerchantRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/merchants', async () => {
    const items = [...ctx.store.merchantProfiles.values()].map((profile) => {
      const fixture = ctx.merchants.get(profile.domain);
      return {
        ...profile,
        manifestExpiresAt: fixture?.manifest.expiresAt ?? null,
        publicKeyHex: fixture?.manifest.publicKeyHex ?? null,
      };
    });
    return { merchants: items };
  });

  app.get<{ Params: { domain: string } }>('/api/v1/merchants/:domain', async (req, reply) => {
    const host = req.params.domain.toLowerCase();
    const profile = ctx.store.merchantProfiles.get(host);
    const fixture = ctx.merchants.get(host);
    if (!profile || !fixture) {
      return reply.status(404).send({
        code: 'MERCHANT_NOT_FOUND',
        message: `Merchant ${host} is not registered in the directory`,
        status: 404,
      });
    }
    return {
      profile,
      manifest: fixture.manifest,
      agentCard: fixture.agentCard,
    };
  });

  app.post<{
    Body: {
      domain: string;
      displayName: string;
      category?: 'Market Data' | 'Cloud Compute' | 'Energy Grid' | 'Telemetry API';
      jurisdiction?: string;
      corporateLei: string;
      defaultSkuTitle?: string;
      defaultSkuPriceMinor?: number;
    };
  }>('/api/v1/merchants/register', async (req, reply) => {
    const host = (req.body?.domain ?? '')
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .trim()
      .toLowerCase();
    const displayName = (req.body?.displayName ?? '').trim();
    const lei = (req.body?.corporateLei ?? '').trim().toUpperCase();

    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
      return reply.status(400).send({
        code: 'INVALID_MERCHANT_DOMAIN',
        message: 'Provide a valid DNS hostname (for example data-provider.eu)',
        status: 400,
      });
    }
    if (!displayName) {
      return reply.status(400).send({
        code: 'INVALID_DISPLAY_NAME',
        message: 'Merchant displayName is required',
        status: 400,
      });
    }
    if (!/^[A-Z0-9]{20}$/.test(lei)) {
      return reply.status(400).send({
        code: 'INVALID_CORPORATE_LEI',
        message: 'Corporate LEI must be 20 uppercase alphanumeric characters',
        status: 400,
      });
    }
    if (ctx.merchants.has(host)) {
      return reply.status(409).send({
        code: 'MERCHANT_ALREADY_REGISTERED',
        message: `Domain ${host} is already registered`,
        status: 409,
      });
    }

    const tokenNum = 500 + ctx.merchants.size;
    const badgeId = `${ctx.config.contracts.cis8004}:0:${tokenNum}`;
    const now = new Date();
    const cardBuilt = buildAgentCard({
      name: displayName,
      description: `Verified counterparty ${host}`,
      badge: badgeId,
      genesisHash: ctx.config.genesisHash,
      cis8004Index: Number(ctx.config.contracts.cis8004),
      cis8Index: Number(ctx.config.contracts.cis8),
      swarmIndex: Number(ctx.config.contracts.swarmRegistry),
      namespace: 'eip155:8453',
      keyType: 'secp256k1-compressed',
      publicKeyHex: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      principalAccount: LEGIT_MERCHANT_ACCOUNT,
      corporateLei: lei,
      perTxCapMinor: 500_000_000,
      dailyCapMinor: 5_000_000_000,
      allowedCategoriesMask: 7,
    });

    ctx.simulator.registerBadge({
      badgeId,
      tokenId: BigInt(tokenNum),
      ownerAccount: LEGIT_MERCHANT_ACCOUNT,
      ownerPublicKeyHex: ctx.keys.merchant.publicKeyHex,
      agentCardUrl: `https://${host}/.well-known/agent-card.json`,
      metadataHashHex: cardBuilt.metadataHashHex,
      active: true,
      cis8004Contract: { index: ctx.config.contracts.cis8004, subindex: 0n },
      cis8Contract: { index: ctx.config.contracts.cis8, subindex: 0n },
    });

    const manifest = signDomainManifest(
      {
        schemaVersion: 1,
        domain: host,
        badgeId,
        ownerAccount: LEGIT_MERCHANT_ACCOUNT,
        contractIndex: Number(ctx.config.contracts.escrow),
        contractSubindex: 0,
        agentCardUrl: `https://${host}/.well-known/agent-card.json`,
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 180 * 86_400_000).toISOString(),
        nonce: sha256Hex(`${host}-nonce`),
        publicKeyHex: ctx.keys.merchant.publicKeyHex,
      },
      ctx.keys.merchant.privateKeyPem,
    );

    const defaultSchemaHash = sha256Hex('{"type":"object","required":["telemetry_records"]}');
    ctx.merchants.set(host, {
      domain: host,
      badgeId,
      account: LEGIT_MERCHANT_ACCOUNT,
      displayName,
      manifest,
      agentCard: cardBuilt.card,
      legitimate: true,
      defaultSchemaHash,
      defaultFieldMarker: '"telemetry_records":',
    });

    const profile = {
      domain: host,
      displayName,
      category: req.body.category ?? 'Telemetry API',
      jurisdiction: (req.body.jurisdiction ?? 'DE').toUpperCase(),
      corporateLei: lei,
      badgeId,
      verified: true,
      uptime90dPct: 100,
      medianRevealMs: 260,
      settled30dMinor: 0,
      skus: [
        {
          skuId: `sku_${host.replace(/[^a-z0-9]/g, '_')}_default`,
          title: req.body.defaultSkuTitle?.trim() || `${displayName} Primary Feed`,
          unitPriceMinor: Math.max(1_000_000, Math.floor(req.body.defaultSkuPriceMinor ?? 20_000_000)),
          currency: 'tEURQ' as const,
          settlementRail: 'cis2_teurq_escrow' as const,
          slaSeconds: 60,
          schemaMarker: '"telemetry_records":',
        },
      ],
    };
    ctx.store.merchantProfiles.set(host, profile);

    return reply.status(201).send({ profile, manifest, agentCard: cardBuilt.card });
  });

  app.post<{
    Body: {
      domain: string;
      manifestJson?: string;
    };
  }>('/api/v1/merchants/validate-manifest', async (req) => {
    const started = performance.now();
    const host = (req.body?.domain ?? 'acme-data.io')
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .trim()
      .toLowerCase();
    const fixture = ctx.merchants.get(host);

    let parsedManifest: unknown = fixture?.manifest;
    if (req.body?.manifestJson?.trim()) {
      try {
        parsedManifest = JSON.parse(req.body.manifestJson);
      } catch (err) {
        return {
          valid: false,
          domain: host,
          code: 'INVALID_MANIFEST_JSON',
          latencyMs: Math.round((performance.now() - started) * 100) / 100,
          checks: [
            {
              id: 'json-syntax',
              label: 'RFC 8259 JSON Syntax',
              passed: false,
              detail: err instanceof Error ? err.message : 'Malformed JSON document',
            },
          ],
        };
      }
    }

    if (!parsedManifest && !ctx.config.offlineMode && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        const res = await fetch(`https://${host}/.well-known/concordium-domain.json`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          parsedManifest = await res.json();
        }
      } catch {
        // Fall through to MANIFEST_UNREACHABLE check below
      } finally {
        clearTimeout(timer);
      }
    }

    if (!parsedManifest) {
      return {
        valid: false,
        domain: host,
        code: 'MANIFEST_UNREACHABLE',
        latencyMs: Math.round((performance.now() - started) * 100) / 100,
        checks: [
          {
            id: 'origin-fetch',
            label: 'HTTPS /.well-known/concordium-domain.json Discovery',
            passed: false,
            detail: `No signed manifest found for ${host}. Paste a concordium-domain.json payload to validate offline.`,
          },
        ],
      };
    }

    if (
      typeof parsedManifest !== 'object' ||
      Array.isArray(parsedManifest) ||
      typeof (parsedManifest as Record<string, unknown>).domain !== 'string' ||
      typeof (parsedManifest as Record<string, unknown>).badgeId !== 'string' ||
      typeof (parsedManifest as Record<string, unknown>).expiresAt !== 'string' ||
      typeof (parsedManifest as Record<string, unknown>).publicKeyHex !== 'string' ||
      typeof (parsedManifest as Record<string, unknown>).signatureHex !== 'string'
    ) {
      return {
        valid: false,
        domain: host,
        code: 'INVALID_MANIFEST_SCHEMA',
        latencyMs: Math.round((performance.now() - started) * 100) / 100,
        checks: [
          {
            id: 'manifest-schema',
            label: 'Concordium Domain Manifest Schema (v1)',
            passed: false,
            detail: 'Required string fields: domain, badgeId, expiresAt, publicKeyHex, signatureHex',
          },
        ],
      };
    }

    const typedManifest = parsedManifest as NonNullable<typeof fixture>['manifest'];
    const originMatch = typedManifest.domain.toLowerCase() === host;
    const notExpired = Date.parse(typedManifest.expiresAt) > Date.now();
    try {
      const proof = await ctx.domainVerifier.verifyMerchantDomain({
        expectedOrigin: `https://${host}`,
        expectedBadgeId: typedManifest.badgeId,
        manifest: typedManifest,
        agentCard: fixture?.agentCard as unknown as Record<string, unknown> | undefined,
      });
      return {
        valid: true,
        domain: host,
        code: 'DOMAIN_BINDING_VERIFIED',
        latencyMs: proof.latencyMs,
        manifestPreimageSha256: proof.manifestPreimageSha256,
        checks: [
          {
            id: 'origin-match',
            label: 'Origin Hostname Binding',
            passed: originMatch,
            detail: `https://${host} === manifest.domain (${typedManifest.domain})`,
          },
          {
            id: 'expiry-window',
            label: 'Manifest Validity Window',
            passed: notExpired,
            detail: `Expires ${typedManifest.expiresAt}`,
          },
          {
            id: 'ed25519-sig',
            label: 'Ed25519 Signature & CIS-8004 Owner Key Match',
            passed: true,
            detail: `Verified against badge ${typedManifest.badgeId} (${typedManifest.publicKeyHex.slice(0, 16)}...)`,
          },
        ],
      };
    } catch (err) {
      const code = err instanceof ClearanceError ? err.code : 'DOMAIN_VERIFICATION_FAILED';
      const detail = err instanceof Error ? err.message : 'Verification failed';
      return {
        valid: false,
        domain: host,
        code,
        latencyMs: Math.round((performance.now() - started) * 100) / 100,
        checks: [
          {
            id: 'origin-match',
            label: 'Origin Hostname Binding',
            passed: originMatch,
            detail: originMatch
              ? `https://${host} matched manifest.domain`
              : `Expected ${host} but manifest declared ${typedManifest.domain}`,
          },
          {
            id: 'expiry-window',
            label: 'Manifest Validity Window',
            passed: notExpired,
            detail: `Expires ${typedManifest.expiresAt}`,
          },
          {
            id: 'ed25519-sig',
            label: 'Ed25519 Signature & CIS-8004 Owner Key Match',
            passed: false,
            detail,
          },
        ],
      };
    }
  });
}
