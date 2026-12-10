import { ClearanceError, type ConcordiumLiveBridge } from '@clearance/sdk';
import type { RefundSubmitter } from './live-sla-watcher.js';

export function createOperatorRefundRelayer(config: {
  liveChain: ConcordiumLiveBridge;
  escrowContractIndex: bigint;
  operatorAccount: string;
  operatorSigningKeyHex: string;
}): RefundSubmitter {
  return async ({ contractIndex, receiveName, parameterHex, expiry }) => {
    if (contractIndex !== config.escrowContractIndex.toString() || receiveName !== 'clearance_escrow.claim_timeout_refund') {
      throw new ClearanceError('REFUND_RELAYER_SCOPE_VIOLATION', 'Relayer only signs claim_timeout_refund for the pinned escrow', 403);
    }
    return config.liveChain.submitTimeoutRefund({
      escrowContractIndex: config.escrowContractIndex,
      operatorAccount: config.operatorAccount,
      operatorSigningKeyHex: config.operatorSigningKeyHex,
      parameterHex,
      expiry,
    });
  };
}
