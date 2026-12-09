import type { FastifyInstance } from 'fastify';
import { ClearanceError, sha256Hex, TransactionExpiryWindow } from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export async function registerOnboardingRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get<{ Querystring: { principal?: string } }>('/api/v1/onboarding/state', async (req) => {
    const account = ctx.getPrincipalOrDefault(req.query.principal);
    const principal = ctx.store.principals.get(account)!;
    const sessions = [...ctx.store.sessions.values()].filter(
      (s) => s.principalAccount === account,
    );
    return {
      principal,
      sponsorTank: ctx.sponsor.getTankStatus(),
      activeSessions: sessions.length,
      latestSession: sessions[0] ?? null,
    };
  });

  app.post<{ Body: { principalAccount?: string; amountMinor?: number } }>(
    '/api/v1/onboarding/faucet',
    async (req) => {
      if (!ctx.config.offlineMode || ctx.config.teurqModuleReference) {
        throw new ClearanceError('LIVE_FAUCET_UNAVAILABLE', 'Use a signed tEURQ contract update for Testnet minting', 503);
      }
      const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
      const principal = ctx.store.principals.get(account)!;
      const requested = req.body?.amountMinor ?? 10_000_000_000;
      const mintAmount = Math.min(Math.max(1, Math.floor(requested)), 10_000_000_000);

      const sponsored = ctx.sponsor.cosignTransaction({
        txType: 'updateContract',
        sender: account,
        nonce: ctx.simulator.nextAccountNonce(account),
        expiry: TransactionExpiryWindow.secondsFromNow(35),
        contract: { index: ctx.config.contracts.cis2Teurq, subindex: 0n },
        entrypoint: 'clearance_cis2_teurq.faucet_mint',
        parameterHex: Buffer.from(JSON.stringify({ amount: mintAmount })).toString('hex'),
        energy: 15_000n,
      });

      principal.teurqBalanceMinor += mintAmount;
      ctx.logAudit({
        principalAccount: account,
        category: 'SPONSOR',
        summary: `Minted €${(mintAmount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2 })} tEURQ via sponsored faucet (€0.00 user gas)`,
        txHash: sponsored.transactionHash,
        payload: { mintAmount, newBalanceMinor: principal.teurqBalanceMinor },
      });
      ctx.emitSse('faucet.minted', {
        principalAccount: account,
        mintAmount,
        txHash: sponsored.transactionHash,
      });

      return {
        mintedMinor: mintAmount,
        balanceMinor: principal.teurqBalanceMinor,
        txHash: sponsored.transactionHash,
        userGasMicroCcd: '0',
        sponsorTank: ctx.sponsor.getTankStatus(),
      };
    },
  );

  app.post<{
    Body: {
      principalAccount?: string;
      corporateLei: string;
      entityName?: string;
      jurisdiction?: string;
    };
  }>('/api/v1/onboarding/lei-badge', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const lei = (req.body?.corporateLei ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{20}$/.test(lei)) {
      return reply.status(400).send({
        code: 'INVALID_CORPORATE_LEI',
        message: 'ISO 17442 Legal Entity Identifier must be exactly 20 alphanumeric characters',
        status: 400,
      });
    }

    const leiHash = sha256Hex(`LEI:${lei}:${req.body?.jurisdiction ?? principal.jurisdiction}`);
    const sponsored = ctx.sponsor.cosignTransaction({
      txType: 'updateContract',
      sender: account,
      nonce: ctx.simulator.nextAccountNonce(account),
      expiry: TransactionExpiryWindow.secondsFromNow(35),
      contract: { index: ctx.config.contracts.cis8004, subindex: 0n },
      entrypoint: 'cis8004.register',
      parameterHex: leiHash,
      energy: 25_000n,
    });

    principal.corporateLei = lei;
    principal.leiCredentialHash = leiHash;
    if (req.body?.entityName?.trim()) principal.entityName = req.body.entityName.trim();
    if (req.body?.jurisdiction?.trim()) {
      principal.jurisdiction = req.body.jurisdiction.trim().toUpperCase();
    }

    ctx.logAudit({
      principalAccount: account,
      category: 'DELEGATION',
      summary: `Anchored Corporate LEI ${lei} to Principal badge ${principal.badgeId}`,
      txHash: sponsored.transactionHash,
      payload: { corporateLei: lei, leiCredentialHash: leiHash, badgeId: principal.badgeId },
    });

    return {
      badgeId: principal.badgeId,
      corporateLei: lei,
      leiCredentialHash: leiHash,
      contractIndex: `${ctx.config.contracts.cis8004},0`,
      txHash: sponsored.transactionHash,
    };
  });

  app.post<{
    Body: {
      principalAccount?: string;
      autoSpendCapMinor: number;
      dailySwarmCapMinor: number;
      allowedCountries?: string[];
      minimumAgeYears?: number;
      ttlSeconds?: number;
    };
  }>('/api/v1/onboarding/house-rules', async (req, reply) => {
    const account = ctx.getPrincipalOrDefault(req.body?.principalAccount);
    const principal = ctx.store.principals.get(account)!;
    const autoCap = Math.floor(req.body?.autoSpendCapMinor ?? principal.autoSpendCapMinor);
    const dailyCap = Math.floor(req.body?.dailySwarmCapMinor ?? principal.dailySwarmCapMinor);

    if (autoCap <= 0 || dailyCap < autoCap) {
      return reply.status(400).send({
        code: 'INVALID_POLICY_CAPS',
        message: 'Daily swarm cap must be greater than or equal to the per-transaction auto-spend cap',
        status: 400,
      });
    }

    principal.autoSpendCapMinor = autoCap;
    principal.dailySwarmCapMinor = dailyCap;
    const tier1Rule = ctx.store.spendPolicyRules.get('pol_tier1_auto');
    if (tier1Rule && tier1Rule.principalAccount === account) {
      tier1Rule.maxAmountMinor = autoCap;
      tier1Rule.updatedAtIso = new Date().toISOString();
    }
    const tier2Rule = ctx.store.spendPolicyRules.get('pol_tier2_cosign');
    if (tier2Rule && tier2Rule.principalAccount === account) {
      tier2Rule.minAmountMinor = autoCap + 1;
      tier2Rule.updatedAtIso = new Date().toISOString();
    }
    if (req.body?.allowedCountries?.length) {
      principal.allowedCountries = req.body.allowedCountries.map((c) => c.toUpperCase()).sort();
    }
    if (req.body?.minimumAgeYears) {
      principal.minimumAgeYears = req.body.minimumAgeYears;
    }
    principal.onboardingCompleted = true;

    const block = ctx.simulator.getLatestBlock();
    const predicates = [
      `dob <= 20081123 (${principal.minimumAgeYears}+)`,
      `countryOfResidence in {${principal.allowedCountries.join(',')}}`,
    ];

    const agents = ctx.store.getSubAgentsByPrincipal(account);
    const issued = [];
    for (const agent of agents) {
      agent.perTxCapMinor = autoCap;
      agent.dailyCapMinor = dailyCap;
      const receipt = ctx.consentRouter.issueSessionReceipt({
        principalAccount: account,
        agentId: agent.agentId,
        perTxAutoCapMinor: autoCap,
        dailyCapMinor: dailyCap,
        allowedCategoriesMask: agent.allowedCategories,
        predicatesVerified: predicates,
        challengeBlockHash: block.blockHash,
        ttlSeconds: req.body?.ttlSeconds ?? 86_400,
      });
      ctx.store.sessions.set(agent.agentId, receipt);
      issued.push(receipt);
    }

    const proofHash = sha256Hex(`${account}:${block.blockHash}:${autoCap}:${dailyCap}`);
    ctx.store.zkReceipts.unshift({
      receiptId: `zk_${proofHash.slice(0, 10)}`,
      verifierEndpoint: ctx.config.web3IdVerifierUrl,
      verificationMode: 'local_fallback',
      challengeHash: proofHash,
      challengeBlockHash: block.blockHash,
      challengeBlockHeight: block.blockHeight,
      statementHash: sha256Hex(predicates.join('|')),
      presentationSha256: sha256Hex(`pres:${proofHash}`),
      predicatesVerified: predicates,
      rawPiiStored: false,
      verifiedAtIso: new Date().toISOString(),
    });

    ctx.logAudit({
      principalAccount: account,
      category: 'ZK_PROOF',
      summary: `Signed standing ZK session (auto-spend €${(autoCap / 1_000_000).toFixed(2)}, daily €${(dailyCap / 1_000_000).toFixed(2)}, zero PII stored)`,
      txHash: null,
      payload: { proofHash, predicates, rawPiiStored: false, sessionsIssued: issued.length },
    });

    return {
      principal,
      sessionReceipt: issued[0] ?? null,
      sessionsIssued: issued.length,
      proofHash,
      rawPiiStored: false,
    };
  });
}
