import type { FastifyInstance } from 'fastify';
import { ClearanceError, type PrepareConcordiumTxInput } from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export async function registerChainRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/chain/consensus', async () => {
    const simBlock = ctx.simulator.getLatestBlock();
    return ctx.liveChain.getConsensusSnapshot({
      blockHash: simBlock.blockHash,
      blockHeight: simBlock.blockHeight,
      genesisHash: ctx.config.genesisHash,
    });
  });

  app.get<{ Params: { address: string } }>('/api/v1/chain/account/:address', async (req) => {
    return ctx.liveChain.lookupAccount(req.params.address);
  });

  app.get<{ Params: { txHash: string } }>('/api/v1/chain/tx/:txHash', async (req) => {
    return ctx.liveChain.lookupTransaction(req.params.txHash);
  });

  app.post<{ Body: PrepareConcordiumTxInput & { useServerSponsor?: boolean } }>(
    '/api/v1/chain/prepare-tx',
    async (req) => {
      const envSponsorAccount = process.env.CONCORDIUM_SPONSOR_ACCOUNT?.trim();
      const envSponsorKey = process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY?.trim();
      const canUseServerSponsor = Boolean(
        req.body.useServerSponsor && envSponsorAccount && envSponsorKey,
      );

      const prepared = await ctx.liveChain.prepareTransaction({
        ...req.body,
        sponsorAddress:
          req.body.sponsorAddress ?? (canUseServerSponsor ? envSponsorAccount : undefined),
        sponsorPrivateKeyHex:
          req.body.sponsorPrivateKeyHex ?? (canUseServerSponsor ? envSponsorKey : undefined),
      });
      return { prepared };
    },
  );

  app.post<{
    Body: {
      principalAccount?: string;
      signableJson: string;
      senderPrivateKeyHex?: string;
      summary?: string;
    };
  }>('/api/v1/chain/broadcast', async (req, reply) => {
    const key = req.body.senderPrivateKeyHex?.trim() || process.env.CONCORDIUM_SIGNER_PRIVATE_KEY?.trim();
    try {
      const result = await ctx.liveChain.broadcastWithSignerKey({
        signableJson: req.body.signableJson,
        senderPrivateKeyHex: key,
      });
      const principalAcc = ctx.getPrincipalOrDefault(req.body.principalAccount);
      ctx.logAudit({
        principalAccount: principalAcc,
        category: 'SPONSOR',
        summary: req.body.summary?.trim() || `Broadcast live Concordium Protocol 10 transaction ${result.txHash.slice(0, 14)}...`,
        txHash: result.txHash,
        payload: { txHash: result.txHash, ccdscanUrl: result.ccdscanUrl, liveChain: true },
      });
      ctx.emitSse('chain.tx.broadcast', result);
      return result;
    } catch (err) {
      if (err instanceof ClearanceError) {
        return reply.status(err.status).send({
          code: err.code,
          message: err.message,
          status: err.status,
        });
      }
      return reply.status(422).send({
        code: 'CHAIN_BROADCAST_REJECTED',
        message: err instanceof Error ? err.message : 'Concordium node rejected transaction broadcast',
        status: 422,
      });
    }
  });

  app.post<{
    Body: {
      principalAccount?: string;
      walletAddress: string;
      txHash: string;
      actionLabel: string;
      txType?: 'RegisterData' | 'Update';
      contractAddress?: string;
    };
  }>('/api/v1/chain/record-wallet-tx', async (req, reply) => {
    const cleanHash = (req.body?.txHash ?? '').trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      return reply.status(400).send({
        code: 'INVALID_TRANSACTION_HASH',
        message: 'Expected a 64-character hex transaction hash from Concordium Browser Wallet',
        status: 400,
      });
    }
    const principalAcc = ctx.getPrincipalOrDefault(req.body.principalAccount);
    const ccdscanUrl = `${ctx.liveChain.ccdscanBaseUrl}/?dcount=1&dentity=transaction&dhash=${cleanHash}`;
    const audit = ctx.logAudit({
      principalAccount: principalAcc,
      category: 'DELEGATION',
      actor: req.body.walletAddress,
      resource: req.body.contractAddress ?? undefined,
      summary: `${req.body.actionLabel} (Browser Wallet ${req.body.txType ?? 'RegisterData'} tx ${cleanHash.slice(0, 12)}...)`,
      txHash: cleanHash,
      payload: {
        walletAddress: req.body.walletAddress,
        txHash: cleanHash,
        txType: req.body.txType ?? 'RegisterData',
        contractAddress: req.body.contractAddress ?? null,
        ccdscanUrl,
        liveBrowserWallet: true,
      },
    });
    ctx.emitSse('chain.wallet_tx.recorded', { txHash: cleanHash, ccdscanUrl });
    return reply.status(201).send({ audit, ccdscanUrl });
  });
}
