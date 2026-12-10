import {
  AccountAddress,
  BlockHash,
  CcdAmount,
  ContractAddress,
  ContractEvent,
  Parameter,
  ReceiveName,
  RpcError,
  TransactionKindString,
  TransactionEventTag,
  TransactionSummaryType,
  RejectReasonTag,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { afterEach, expect, it, vi } from 'vitest';
import { ConcordiumLiveBridge } from '../src/chain/concordium-live.js';

afterEach(() => vi.restoreAllMocks());

function bridge() {
  return new ConcordiumLiveBridge({ host: 'unused', port: 20000, network: 'testnet' });
}

const ACCOUNT = '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY';

it('decodes sender, contract call and CIS-2 mint details from a finalized update', async () => {
  const blockHash = BlockHash.fromHexString('77'.repeat(32));
  const sender = AccountAddress.fromBase58(ACCOUNT);
  const sponsor = AccountAddress.fromBase58('3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93');
  const contract = ContractAddress.create(77n, 0n);
  const receiveName = ReceiveName.fromString('clearance_cis2_teurq.faucet_mint');
  const event = ContractEvent.fromHexString(
    `fe00c0843d00${Buffer.from(AccountAddress.toBuffer(sender)).toString('hex')}`,
  );
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus').mockResolvedValue({
    status: 'finalized',
    outcome: {
      blockHash,
      summary: {
        type: TransactionSummaryType.AccountTransaction,
        transactionType: TransactionKindString.Update,
        sender,
        cost: 0n,
        sponsor: { sponsor, cost: CcdAmount.fromMicroCcd(7_436_123n) },
        events: [{
          tag: TransactionEventTag.Updated,
          address: contract,
          receiveName,
          message: Parameter.fromHexString('40420f0000000000'),
          events: [event],
        }],
      },
    },
  } as unknown as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>);

  await expect(bridge().lookupTransaction('88'.repeat(32))).resolves.toMatchObject({
    transactionType: 'update',
    feePayerAccount: sponsor.toString(),
    sponsorFeeMicroCcd: '7436123',
    sender: ACCOUNT,
    target: '<77, 0>',
    entrypoint: 'clearance_cis2_teurq.faucet_mint',
    tokenEvents: [{
      standard: 'CIS-2',
      contract: '<77, 0>',
      eventType: 'Mint',
      tokenId: '',
      amount: '1000000',
      owner: ACCOUNT,
    }],
  });
});

it('reports an uninitialized account only for an explicit node NOT_FOUND', async () => {
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getAccountInfo')
    .mockRejectedValue(new RpcError('Account not found', 'NOT_FOUND'));
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getNextAccountNonce').mockResolvedValue({ nonce: { value: 1n } } as never);

  await expect(bridge().lookupAccount(ACCOUNT)).resolves.toMatchObject({
    validFormat: true,
    foundOnChain: false,
    totalMicroCcd: '0',
    note: expect.stringContaining('has not been initialized'),
  });
});

it('reports account RPC outages as 503 rather than an empty balance', async () => {
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getAccountInfo')
    .mockRejectedValue(new RpcError('Node unavailable', 'UNAVAILABLE'));
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getNextAccountNonce').mockResolvedValue({ nonce: { value: 1n } } as never);

  await expect(bridge().lookupAccount(ACCOUNT)).rejects.toMatchObject({
    code: 'TESTNET_NODE_UNAVAILABLE',
    status: 503,
  });
});

it('reports not found only when Concordium says the hash is unknown', async () => {
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus')
    .mockRejectedValue(new RpcError('Transaction not found', 'NOT_FOUND'));

  await expect(bridge().lookupTransaction('11'.repeat(32))).resolves.toMatchObject({
    foundOnChain: false,
    status: 'not_found',
    executionOutcome: null,
  });
});

it('reports an unavailable node instead of disguising it as not found', async () => {
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus')
    .mockRejectedValue(new RpcError('Node unavailable', 'UNAVAILABLE'));

  await expect(bridge().lookupTransaction('22'.repeat(32))).rejects.toMatchObject({
    code: 'TESTNET_NODE_UNAVAILABLE',
    status: 503,
  });
});

it('keeps the block hash from each committed outcome', async () => {
  const first = BlockHash.fromHexString('12'.repeat(32));
  const second = BlockHash.fromHexString('34'.repeat(32));
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus').mockResolvedValue({
    status: 'committed',
    outcomes: [{ blockHash: first }, { blockHash: second }],
  } as unknown as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>);

  await expect(bridge().lookupTransaction('23'.repeat(32))).resolves.toMatchObject({
    status: 'committed',
    blockHashes: [first.toString(), second.toString()],
  });
});

it('reports finalized contract rejection and its reason', async () => {
  const blockHash = BlockHash.fromHexString('33'.repeat(32));
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus').mockResolvedValue({
    status: 'finalized',
    outcome: {
      blockHash,
      summary: {
        type: TransactionSummaryType.AccountTransaction,
        transactionType: TransactionKindString.Failed,
        failedTransactionType: TransactionKindString.Update,
        sender: '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY',
        cost: 700n,
        rejectReason: { tag: RejectReasonTag.OutOfEnergy },
      },
    },
  } as unknown as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>);

  await expect(bridge().lookupTransaction('44'.repeat(32))).resolves.toMatchObject({
    foundOnChain: true,
    status: 'finalized',
    executionOutcome: 'rejected',
    failedTransactionType: 'update',
    rejectReason: RejectReasonTag.OutOfEnergy,
    costMicroCcd: '700',
  });
});

it('reports a known finalized non-rejected outcome as successful', async () => {
  const blockHash = BlockHash.fromHexString('55'.repeat(32));
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus').mockResolvedValue({
    status: 'finalized',
    outcome: {
      blockHash,
      summary: {
        type: TransactionSummaryType.AccountTransaction,
        transactionType: TransactionKindString.RegisterData,
        sender: '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY',
        cost: 100n,
      },
    },
  } as unknown as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>);

  await expect(bridge().lookupTransaction('66'.repeat(32))).resolves.toMatchObject({
    foundOnChain: true,
    status: 'finalized',
    executionOutcome: 'success',
    rejectReason: null,
  });
});
