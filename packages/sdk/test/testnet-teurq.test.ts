import {
  AccountAddress,
  BlockHash,
  CIS2Contract,
  ContractAddress,
  ContractEvent,
  InitName,
  ModuleReference,
  Parameter,
  ReceiveName,
  TransactionEventTag,
  TransactionKindString,
  TransactionSummaryType,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { afterEach, expect, it, vi } from 'vitest';
import { ConcordiumLiveBridge, encodeTeurqMintAmount } from '../src/chain/concordium-live.js';

afterEach(() => vi.restoreAllMocks());

it('pins the finalized mint to its module, sender, event, and historical balances', async () => {
  const genesis = BlockHash.fromHexString('11'.repeat(32));
  const block = BlockHash.fromHexString('22'.repeat(32));
  const parent = BlockHash.fromHexString('33'.repeat(32));
  const moduleReference = ModuleReference.fromHexString('44'.repeat(32));
  const address = '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY';
  const sender = AccountAddress.fromBase58(address);
  const receiveName = ReceiveName.fromString('clearance_cis2_teurq.faucet_mint');
  const contract = ContractAddress.create(42n, 0n);
  const balanceOf = vi.fn()
    .mockResolvedValueOnce(5_000_000n)
    .mockResolvedValueOnce(6_000_000n);
  vi.spyOn(CIS2Contract, 'create').mockResolvedValue({ balanceOf } as unknown as CIS2Contract);
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getConsensusStatus').mockResolvedValue({
    genesisBlock: genesis, lastFinalizedBlock: block,
  } as Awaited<ReturnType<ConcordiumGRPCNodeClient['getConsensusStatus']>>);
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getInstanceInfo').mockResolvedValue({
    name: InitName.fromString('init_clearance_cis2_teurq'),
    sourceModule: moduleReference,
    methods: [receiveName],
  } as Awaited<ReturnType<ConcordiumGRPCNodeClient['getInstanceInfo']>>);
  vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockInfo').mockResolvedValue({
    blockParent: parent, blockSlotTime: new Date('2026-12-09T00:00:00Z'),
  } as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockInfo']>>);

  const parameter = encodeTeurqMintAmount(1_000_000n);
  expect(parameter).toBe('40420f0000000000');
  // CIS-2 mint tag, zero-length token ID, ULEB128 amount, account address tag.
  const log = ContractEvent.fromHexString(`fe00c0843d00${Buffer.from(AccountAddress.toBuffer(sender)).toString('hex')}`);
  const status = vi.spyOn(ConcordiumGRPCNodeClient.prototype, 'getBlockItemStatus');
  status.mockResolvedValue({
    status: 'finalized', outcome: {
      blockHash: block,
      summary: {
        type: TransactionSummaryType.AccountTransaction,
        transactionType: TransactionKindString.Update,
        sender,
        cost: 800n,
        events: [{
          tag: TransactionEventTag.Updated,
          address: contract,
          receiveName,
          message: Parameter.fromHexString(parameter),
          events: [log],
        }],
      },
    },
  } as Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>);
  const bridge = new ConcordiumLiveBridge({ host: 'unused', port: 20000, network: 'testnet' });
  const deployment = { genesisHash: genesis.toString(), moduleReference: moduleReference.toString(), index: 42n };
  const expected = { txHash: '55'.repeat(32), address, amountMinor: 1_000_000n };

  await expect(bridge.verifyTeurqMint(deployment, expected)).resolves.toMatchObject({
    address,
    mintedMinor: '1000000',
    balanceBeforeMinor: '5000000',
    balanceAfterMinor: '6000000',
    blockBalanceDeltaMinor: '1000000',
    userGasMicroCcd: '800',
  });
  expect(balanceOf).toHaveBeenNthCalledWith(1, { address: sender, tokenId: '' }, parent);
  expect(balanceOf).toHaveBeenNthCalledWith(2, { address: sender, tokenId: '' }, block);
  await expect(bridge.verifyTeurqMint(deployment, { ...expected, amountMinor: 2n }))
    .rejects.toMatchObject({ code: 'INVALID_MINT_RECEIPT' });

  status.mockResolvedValue({ status: 'received' });
  await expect(bridge.verifyTeurqMint(deployment, expected)).rejects.toMatchObject({ code: 'MINT_AWAITING_FINALITY' });
  await expect(bridge.verifyTeurqMint({ ...deployment, moduleReference: '66'.repeat(32) }, expected))
    .rejects.toMatchObject({ code: 'WRONG_TOKEN_INSTANCE' });
});
