import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  buildAgentCard,
  buildCis8CanonicalPayload,
  CIS8_DOMAIN_TAG,
  TransactionExpiryWindow,
  type ChainType,
} from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export async function registerSwarmRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.post<{
    Body: {
      principalAccount?: string;
      chainNamespace: string;
      keyType: 'secp256k1-compressed' | 'ed25519';
      publicKeyHex: string;
    };
  }>('/api/v1/swarm/cis8/canonical-payload', async (req) => {
    const principalAccount = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const payload = buildCis8CanonicalPayload({
      principalAccount,
      namespace: req.body.chainNamespace,
      keyType: req.body.keyType,
      publicKeyHex: req.body.publicKeyHex,
      cis8Contract: { index: ctx.config.contracts.cis8, subindex: 0n },
      genesisHashHex: ctx.config.genesisHash,
    });
    return {
      domainTag: CIS8_DOMAIN_TAG,
      canonicalMessageHex: Buffer.from(payload).toString('hex'),
      byteLength: payload.byteLength,
      cis8ContractUri: `ccd:${ctx.config.genesisHash}:contract:${ctx.config.contracts.cis8},0`,
    };
  });

  app.get<{ Querystring: { principal?: string } }>('/api/v1/swarm/topology', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const principal = ctx.store.principals.get(account)!;
    const agents = ctx.store.getSubAgentsByPrincipal(account);
    return {
      principal,
      agents,
      activeCount: agents.filter((a) => a.status === 'Active' && !principal.globalKillSwitch).length,
      maxCapacity: 2000,
      recentHandshakes: ctx.store.handshakes
        .filter((h) => h.principalAccount === account)
        .slice(0, 15),
    };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      handle: string;
      label?: string;
      chainType: ChainType;
      chainNamespace?: string;
      publicKeyHex: string;
      derivedAddress?: string;
      perTxCapMinor?: number;
      dailyCapMinor?: number;
      allowedCategories?: number;
      categories?: string[];
    };
  }>('/api/v1/swarm/agents', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const principal = ctx.store.principals.get(account)!;

    if (principal.globalKillSwitch) {
      return reply.status(403).send({
        code: 'SWARM_KILL_SWITCH_ACTIVE',
        message: 'Cannot register sub-agents while emergency kill switch is active',
        status: 403,
      });
    }

    const cleanKey = req.body.publicKeyHex.replace(/^0x/i, '').toLowerCase();
    const expectedLen = req.body.chainType === 'solana-ed25519' ? [64] : [40, 66];
    if (!expectedLen.includes(cleanKey.length) || !/^[0-9a-f]+$/.test(cleanKey)) {
      return reply.status(400).send({
        code: 'INVALID_EXTERNAL_KEY',
        message: `Invalid ${req.body.chainType} public key hex length`,
        status: 400,
      });
    }

    const existingConflict = [...ctx.store.subAgents.values()].find(
      (a) => a.publicKeyHex === cleanKey && a.principalAccount !== account,
    );
    if (existingConflict) {
      return reply.status(409).send({
        code: 'EXTERNAL_KEY_ALREADY_BOUND',
        message: `Key is already bound to principal ${existingConflict.principalAccount}`,
        status: 409,
      });
    }

    const perTxCapMinor = req.body.perTxCapMinor ?? principal.autoSpendCapMinor;
    const dailyCapMinor = req.body.dailyCapMinor ?? principal.dailySwarmCapMinor;
    if (perTxCapMinor <= 0 || dailyCapMinor < perTxCapMinor) {
      return reply.status(400).send({
        code: 'INVALID_CAP_CONFIGURATION',
        message: 'dailyCapMinor must be >= perTxCapMinor and > 0',
        status: 400,
      });
    }

    const slug = req.body.handle.replace(/^@/, '').trim() || `sub-agent-${randomUUID().slice(0, 6)}`;
    const badgeNum = 300 + ctx.store.subAgents.size;
    const badgeId = `${ctx.config.contracts.cis8004}:0:${badgeNum}`;
    const namespace =
      req.body.chainNamespace ??
      (req.body.chainType === 'solana-ed25519' ? 'solana:devnet' : 'eip155:8453');
    const keyType =
      req.body.chainType === 'solana-ed25519' ? 'ed25519' : 'secp256k1-compressed';

    const { metadataHashHex } = buildAgentCard({
      name: slug,
      description: req.body.label ?? `Delegated agent ${slug}`,
      badge: badgeId,
      genesisHash: ctx.config.genesisHash,
      cis8004Index: Number(ctx.config.contracts.cis8004),
      cis8Index: Number(ctx.config.contracts.cis8),
      swarmIndex: Number(ctx.config.contracts.swarmRegistry),
      namespace,
      keyType,
      publicKeyHex: cleanKey,
      principalAccount: account,
      corporateLei: principal.corporateLei,
      perTxCapMinor,
      dailyCapMinor,
      allowedCategoriesMask: req.body.allowedCategories ?? 3,
    });

    const sponsored = ctx.sponsor.cosignTransaction({
      txType: 'updateContract',
      sender: account,
      nonce: ctx.simulator.nextAccountNonce(account),
      expiry: TransactionExpiryWindow.secondsFromNow(35),
      contract: { index: ctx.config.contracts.swarmRegistry, subindex: 0n },
      entrypoint: 'clearance_swarm_registry.register_sub_agent',
      parameterHex: metadataHashHex,
      energy: 24_000n,
    });

    const record = {
      agentId: slug,
      principalAccount: account,
      handle: `@${slug}`,
      label: req.body.label ?? `Sub-Agent (${namespace})`,
      badgeId,
      chainType: req.body.chainType,
      chainNamespace: namespace,
      publicKeyHex: cleanKey,
      derivedAddress:
        req.body.derivedAddress ??
        (req.body.chainType === 'evm-secp256k1'
          ? `0x${cleanKey.slice(-40)}`
          : cleanKey.slice(0, 44)),
      agentCardUrl: `https://acme-capital.example/.well-known/${slug}.json`,
      agentCardHash: metadataHashHex,
      perTxCapMinor,
      dailyCapMinor,
      spentTodayMinor: 0,
      allowedCategories: req.body.allowedCategories ?? 3,
      categories: req.body.categories ?? ['Market Data', 'Cloud Compute'],
      status: 'Active' as const,
      swarmEpoch: principal.swarmEpoch,
      expiresAtIso: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    };
    ctx.store.subAgents.set(slug, record);

    const ses = ctx.consentRouter.issueSessionReceipt({
      principalAccount: account,
      agentId: slug,
      perTxAutoCapMinor: perTxCapMinor,
      dailyCapMinor,
      allowedCategoriesMask: record.allowedCategories,
      predicatesVerified: [
        `dob <= 20081123 (${principal.minimumAgeYears}+)`,
        `countryOfResidence in {${principal.allowedCountries.join(',')}}`,
      ],
      challengeBlockHash: ctx.simulator.getLatestBlock().blockHash,
      ttlSeconds: 86_400,
    });
    ctx.store.sessions.set(slug, ses);

    ctx.logAudit({
      principalAccount: account,
      category: 'DELEGATION',
      summary: `Registered ${record.handle} (${namespace}) with €${(perTxCapMinor / 1_000_000).toFixed(2)} auto-spend cap`,
      txHash: sponsored.transactionHash,
      payload: { agentId: slug, badgeId, metadataHashHex },
    });

    return reply.status(201).send({ agent: record, sessionReceipt: ses, txHash: sponsored.transactionHash });
  });

  app.post<{
    Body: { principalAccount?: string; agentId: string; amountMinor: number; categoryBit?: number };
  }>('/api/v1/swarm/verify', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const agent = ctx.store.subAgents.get(req.body.agentId.replace(/^@/, ''));

    if (principal.globalKillSwitch) {
      return { active: false, rejectionCode: 'SWARM_KILL_SWITCH_ACTIVE', swarmEpoch: principal.swarmEpoch };
    }
    if (!agent || agent.principalAccount !== account) {
      return { active: false, rejectionCode: 'SUB_AGENT_NOT_FOUND', swarmEpoch: principal.swarmEpoch };
    }
    if (agent.status === 'Paused') {
      return { active: false, rejectionCode: 'SUB_AGENT_PAUSED', swarmEpoch: principal.swarmEpoch };
    }
    if (agent.status !== 'Active' || agent.swarmEpoch < principal.swarmEpoch) {
      return { active: false, rejectionCode: 'SUB_AGENT_REVOKED', swarmEpoch: principal.swarmEpoch };
    }
    if (req.body.amountMinor > agent.perTxCapMinor) {
      return {
        active: true,
        requiresHumanConsent: true,
        rejectionCode: 'EXCEEDS_PER_TX_CAP',
        swarmEpoch: principal.swarmEpoch,
      };
    }
    if (agent.spentTodayMinor + req.body.amountMinor > agent.dailyCapMinor) {
      return { active: false, rejectionCode: 'DAILY_CAP_EXCEEDED', swarmEpoch: principal.swarmEpoch };
    }
    return {
      active: true,
      requiresHumanConsent: false,
      remainingDailyMinor: agent.dailyCapMinor - agent.spentTodayMinor,
      swarmEpoch: principal.swarmEpoch,
    };
  });

  interface PolicyPatchBody {
    principalAccount?: string;
    status?: 'Active' | 'Paused';
    perTxCapMinor?: number;
    dailyCapMinor?: number;
    allowedCategories?: number;
    categories?: string[];
    label?: string;
    reason?: string;
  }

  const handlePolicyUpdate = async (
    idParam: string,
    body: PolicyPatchBody | undefined,
    reply: import('fastify').FastifyReply,
  ) => {
    const account = ctx.getPrincipalOrDefault(body?.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const agent = ctx.store.subAgents.get(idParam.replace(/^@/, ''));
    if (!agent || agent.principalAccount !== account) {
      return reply.status(404).send({
        code: 'SUB_AGENT_NOT_FOUND',
        message: `Sub-agent ${idParam} not found`,
        status: 404,
      });
    }
    if (agent.status === 'Revoked') {
      return reply.status(409).send({
        code: 'SUB_AGENT_ALREADY_REVOKED',
        message: `Sub-agent ${agent.handle} is permanently revoked and cannot be edited`,
        status: 409,
      });
    }
    if (principal.globalKillSwitch && body?.status === 'Active') {
      return reply.status(403).send({
        code: 'SWARM_KILL_SWITCH_ACTIVE',
        message: 'Cannot resume a sub-agent while the global kill switch is active',
        status: 403,
      });
    }

    const nextPerTx = body?.perTxCapMinor !== undefined ? Math.floor(body.perTxCapMinor) : agent.perTxCapMinor;
    const nextDaily = body?.dailyCapMinor !== undefined ? Math.floor(body.dailyCapMinor) : agent.dailyCapMinor;
    if (nextPerTx <= 0 || nextDaily < nextPerTx) {
      return reply.status(400).send({
        code: 'INVALID_CAP_CONFIGURATION',
        message: 'dailyCapMinor must be >= perTxCapMinor and > 0',
        status: 400,
      });
    }

    const previousStatus = agent.status;
    const capsChanged =
      nextPerTx !== agent.perTxCapMinor ||
      nextDaily !== agent.dailyCapMinor ||
      (body?.allowedCategories !== undefined && body.allowedCategories !== agent.allowedCategories);

    agent.perTxCapMinor = nextPerTx;
    agent.dailyCapMinor = nextDaily;
    if (body?.allowedCategories !== undefined) agent.allowedCategories = body.allowedCategories;
    if (body?.categories !== undefined) agent.categories = body.categories;
    if (body?.label?.trim()) agent.label = body.label.trim();
    if (body?.status === 'Paused' || body?.status === 'Active') {
      agent.status = body.status;
    }

    let sessionReceipt = ctx.store.sessions.get(agent.agentId);
    if (capsChanged || (previousStatus === 'Paused' && agent.status === 'Active')) {
      sessionReceipt = ctx.consentRouter.issueSessionReceipt({
        principalAccount: account,
        agentId: agent.agentId,
        perTxAutoCapMinor: agent.perTxCapMinor,
        dailyCapMinor: agent.dailyCapMinor,
        allowedCategoriesMask: agent.allowedCategories,
        predicatesVerified: [
          `dob <= 20081123 (${principal.minimumAgeYears}+)`,
          `countryOfResidence in {${principal.allowedCountries.join(',')}}`,
        ],
        challengeBlockHash: ctx.simulator.getLatestBlock().blockHash,
        ttlSeconds: 86_400,
      });
      ctx.store.sessions.set(agent.agentId, sessionReceipt);
    }

    const sponsored = ctx.sponsor.cosignTransaction({
      txType: 'updateContract',
      sender: account,
      nonce: ctx.simulator.nextAccountNonce(account),
      expiry: TransactionExpiryWindow.secondsFromNow(35),
      contract: { index: ctx.config.contracts.swarmRegistry, subindex: 0n },
      entrypoint: 'clearance_swarm_registry.register_sub_agent',
      parameterHex: Buffer.from(
        JSON.stringify({
          agentId: agent.agentId,
          status: agent.status,
          perTxCapMinor: agent.perTxCapMinor,
          dailyCapMinor: agent.dailyCapMinor,
        }),
      ).toString('hex'),
      energy: 18_000n,
    });

    const summary =
      body?.status && body.status !== previousStatus
        ? `${body.status === 'Paused' ? 'Frozen' : 'Resumed'} ${agent.handle} (per-tx €${(agent.perTxCapMinor / 1_000_000).toFixed(2)}, daily €${(agent.dailyCapMinor / 1_000_000).toFixed(2)})`
        : `Updated spending policy for ${agent.handle} (per-tx €${(agent.perTxCapMinor / 1_000_000).toFixed(2)}, daily €${(agent.dailyCapMinor / 1_000_000).toFixed(2)})`;

    ctx.logAudit({
      principalAccount: account,
      category: 'DELEGATION',
      summary,
      txHash: sponsored.transactionHash,
      actor: account,
      resource: `agent:${agent.handle}`,
      payload: {
        agentId: agent.agentId,
        previousStatus,
        status: agent.status,
        perTxCapMinor: agent.perTxCapMinor,
        dailyCapMinor: agent.dailyCapMinor,
        reason: body?.reason ?? null,
      },
    });
    ctx.emitSse('swarm.agent.updated', { agent, txHash: sponsored.transactionHash });

    return { agent, sessionReceipt, txHash: sponsored.transactionHash };
  };

  app.patch<{ Params: { id: string }; Body: PolicyPatchBody }>(
    '/api/v1/swarm/agents/:id',
    async (req, reply) => handlePolicyUpdate(req.params.id, req.body, reply),
  );

  app.post<{ Params: { id: string }; Body: PolicyPatchBody }>(
    '/api/v1/swarm/agents/:id/policy',
    async (req, reply) => handlePolicyUpdate(req.params.id, req.body, reply),
  );

  app.post<{ Params: { id: string }; Body: { principalAccount?: string; reason?: string } }>(
    '/api/v1/swarm/agents/:id/revoke',
    async (req, reply) => {
      const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
      const agent = ctx.store.subAgents.get(req.params.id.replace(/^@/, ''));
      if (!agent || agent.principalAccount !== account) {
        return reply.status(404).send({
          code: 'SUB_AGENT_NOT_FOUND',
          message: `Sub-agent ${req.params.id} not found`,
          status: 404,
        });
      }

      agent.status = 'Revoked';
      agent.revocationReason = req.body?.reason ?? 'Revoked by operator';
      const session = ctx.store.sessions.get(agent.agentId);
      if (session) ctx.consentRouter.revokeSession(session.sessionId);

      const sponsored = ctx.sponsor.cosignTransaction({
        txType: 'updateContract',
        sender: account,
        nonce: ctx.simulator.nextAccountNonce(account),
        expiry: TransactionExpiryWindow.secondsFromNow(35),
        contract: { index: ctx.config.contracts.swarmRegistry, subindex: 0n },
        entrypoint: 'clearance_swarm_registry.revoke_sub_agent',
        parameterHex: agent.publicKeyHex,
        energy: 14_000n,
      });

      ctx.logAudit({
        principalAccount: account,
        category: 'KILL_SWITCH',
        summary: `Revoked ${agent.handle}: ${agent.revocationReason}`,
        txHash: sponsored.transactionHash,
        payload: { agentId: agent.agentId, reason: agent.revocationReason },
      });
      ctx.emitSse('swarm.agent.revoked', { agentId: agent.agentId, txHash: sponsored.transactionHash });

      return { agent, txHash: sponsored.transactionHash };
    },
  );

  app.post<{ Body: { principalAccount?: string; reason?: string } }>(
    '/api/v1/swarm/kill-switch',
    async (req) => {
      const started = performance.now();
      const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
      const principal = ctx.store.principals.get(account)!;
      const reason = req.body?.reason?.trim() || 'Emergency operator swarm revocation';

      const previousEpoch = principal.swarmEpoch;
      principal.swarmEpoch += 1;
      principal.globalKillSwitch = true;
      principal.lastKillSwitchAtIso = new Date().toISOString();

      const agents = ctx.store.getSubAgentsByPrincipal(account);
      let revokedCount = 0;
      const affectedSessions = [];
      for (const a of agents) {
        if (a.status === 'Active') {
          a.status = 'Revoked';
          a.revocationReason = reason;
          revokedCount += 1;
        }
        const ses = ctx.store.sessions.get(a.agentId);
        if (ses) affectedSessions.push(ses);
      }
      ctx.consentRouter.revokeAllForPrincipal(affectedSessions);

      const sponsored = ctx.sponsor.cosignTransaction({
        txType: 'updateContract',
        sender: account,
        nonce: ctx.simulator.nextAccountNonce(account),
        expiry: TransactionExpiryWindow.secondsFromNow(35),
        contract: { index: ctx.config.contracts.swarmRegistry, subindex: 0n },
        entrypoint: 'clearance_swarm_registry.revoke_all_swarm',
        parameterHex: Buffer.from(reason, 'utf8').toString('hex'),
        energy: 12_000n,
      });

      const block = ctx.simulator.advanceBlocks(1);
      const localInvalidationMs = Math.round((performance.now() - started) * 100) / 100;

      ctx.logAudit({
        principalAccount: account,
        category: 'KILL_SWITCH',
        summary: `Emergency kill switch revoked ${revokedCount} active sub-agent(s) (epoch ${previousEpoch} -> ${principal.swarmEpoch})`,
        txHash: sponsored.transactionHash,
        payload: {
          previousEpoch,
          newEpoch: principal.swarmEpoch,
          revokedCount,
          reason,
          blockHash: block.blockHash,
          localInvalidationMs,
        },
      });
      ctx.emitSse('swarm.kill_switch.triggered', {
        principalAccount: account,
        previousEpoch,
        newEpoch: principal.swarmEpoch,
        revokedCount,
        txHash: sponsored.transactionHash,
        blockHash: block.blockHash,
      });

      return {
        status: 'REVOKED',
        previousEpoch,
        newEpoch: principal.swarmEpoch,
        revokedCount,
        reason,
        txHash: sponsored.transactionHash,
        blockHash: block.blockHash,
        localInvalidationMs,
        estimatedChainFinalityMs: 2200,
      };
    },
  );

  app.post('/api/v1/swarm/reset-demo', async () => {
    ctx.resetDemoState();
    ctx.emitSse('demo.reset', {});
    return { status: 'reset', timestamp: new Date().toISOString() };
  });
}
