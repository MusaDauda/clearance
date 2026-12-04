import type { FastifyInstance } from 'fastify';
import { TransactionExpiryWindow } from '@clearance/sdk';
import type { ApiContext } from '../context.js';

export async function registerSponsorRoutes(app: FastifyInstance, ctx: ApiContext): Promise<void> {
  app.get('/api/v1/sponsor/status', async () => ctx.sponsor.getTankStatus());

  app.post<{
    Body: {
      txType?: 'updateContract' | 'tokenUpdate';
      sender?: string;
      contractIndex?: number;
      entrypoint?: string;
      parameterHex?: string;
      expirySeconds?: number;
      tokenId?: string;
      recipient?: string;
      amountMinor?: number;
      estimatedFeeMicroCcd?: number;
    };
  }>('/api/v1/sponsor/cosign', async (req) => {
    const sender = ctx.getPrincipalOrDefault(req.body.sender);
    const expiry = TransactionExpiryWindow.secondsFromNow(req.body.expirySeconds ?? 35);
    const nonce = ctx.simulator.nextAccountNonce(sender);
    const fee = req.body.estimatedFeeMicroCcd ? BigInt(req.body.estimatedFeeMicroCcd) : undefined;

    if (req.body.txType === 'tokenUpdate') {
      const receipt = ctx.sponsor.cosignTransaction({
        txType: 'tokenUpdate',
        sender,
        nonce,
        expiry,
        tokenId: req.body.tokenId ?? 'EURQ',
        recipient: req.body.recipient ?? sender,
        amountMinor: BigInt(req.body.amountMinor ?? 1_000_000),
        estimatedFeeMicroCcd: fee,
      });
      return { receipt, tank: ctx.sponsor.getTankStatus() };
    }

    const receipt = ctx.sponsor.cosignTransaction({
      txType: 'updateContract',
      sender,
      nonce,
      expiry,
      contract: {
        index: BigInt(req.body.contractIndex ?? Number(ctx.config.contracts.escrow)),
        subindex: 0n,
      },
      entrypoint: req.body.entrypoint ?? 'clearance_escrow.lock_escrow',
      parameterHex: req.body.parameterHex ?? '00',
      energy: 25_000n,
      estimatedFeeMicroCcd: fee,
    });
    return { receipt, tank: ctx.sponsor.getTankStatus() };
  });
}
