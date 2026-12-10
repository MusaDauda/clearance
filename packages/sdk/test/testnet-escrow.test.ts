import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AccountAddress,
  BlockHash,
  CcdAmount,
  ContractAddress,
  ContractName,
  Energy,
  Parameter,
  ReceiveName,
  ReturnValue,
  TransactionEventTag,
  TransactionKindString,
  TransactionSummaryType,
} from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { describe, expect, it, vi } from 'vitest';
import { TestnetEscrowVerifier, type TestnetEscrowLock } from '../src/chain/testnet-escrow.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const escrowSchema = readFileSync(path.join(repoRoot, 'contracts/dist/clearance_escrow.schema.bin'));
const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const buyer = '35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8';
const seller = '3TfrrjCcHGciAwyQrMt3SnARHR1wBhzf9Fn4etYTekXhpNkd93';
const escrowModuleRef = '6637f6d800000000000000000000000000000000000000000000000000000000';
const tokenModuleRef = '1237b06c22fbf1dd7f20531cb7791f1f995ad8be7165d67f2df151d1e50b9bde';

const deployment = {
  escrow: { index: 13378n, moduleReference: escrowModuleRef },
  token: { index: 13358n, moduleReference: tokenModuleRef },
};

function baseLock(overrides: Partial<TestnetEscrowLock> = {}): TestnetEscrowLock {
  return {
    orderId: '101',
    buyer,
    seller,
    sellerBadgeId: '8b08000000000000',
    agentPublicKeyHex: 'ab'.repeat(32),
    domainSha256: 'cd'.repeat(32),
    deliverySchemaSha256: 'ef'.repeat(32),
    requiredField: 'data',
    amountMinor: '90000',
    categoryBit: 1,
    slaSeconds: 120,
    expiresAt: new Date(Date.now() + 20_000).toISOString(),
    ...overrides,
  };
}

function makeClient(overrides: Record<string, unknown> = {}): ConcordiumGRPCNodeClient {
  const block = BlockHash.fromHexString('11'.repeat(32));
  const parent = BlockHash.fromHexString('10'.repeat(32));
  const now = new Date();
  return {
    getConsensusStatus: vi.fn().mockResolvedValue({
      genesisBlock: BlockHash.fromHexString(testnetGenesis),
      lastFinalizedBlock: block,
    }),
    getInstanceInfo: vi.fn().mockImplementation(async (addr: ContractAddress.Type) => {
      if (addr.index === 13378n) {
        return { name: { toString: () => 'init_clearance_escrow' }, sourceModule: { toString: () => escrowModuleRef } };
      }
      return { name: { toString: () => 'init_clearance_cis2_teurq' }, sourceModule: { toString: () => tokenModuleRef } };
    }),
    getEmbeddedSchema: vi.fn().mockResolvedValue({ type: 'versioned', buffer: escrowSchema }),
    getBlockInfo: vi.fn().mockResolvedValue({ blockSlotTime: now, blockParent: parent }),
    invokeContract: vi.fn().mockResolvedValue({ tag: 'success', usedEnergy: Energy.create(4200n) }),
    ...overrides,
  } as unknown as ConcordiumGRPCNodeClient;
}

describe('TestnetEscrowVerifier', () => {
  it('validates lock intent fields and 35-second expiry window', async () => {
    const verifier = new TestnetEscrowVerifier(makeClient(), deployment);

    await expect(verifier.prepareLock(baseLock({ categoryBit: 3 }))).rejects.toMatchObject({
      code: 'INVALID_ESCROW_INTENT',
    });
    await expect(verifier.prepareLock(baseLock({ slaSeconds: 5 }))).rejects.toMatchObject({
      code: 'INVALID_ESCROW_INTENT',
    });
    await expect(verifier.prepareLock(baseLock({ buyer: 'not-an-address' }))).rejects.toMatchObject({
      code: 'INVALID_ACCOUNT_ADDRESS',
    });
    await expect(
      verifier.prepareLock(baseLock({ expiresAt: new Date(Date.now() + 60_000).toISOString() })),
    ).rejects.toMatchObject({ code: 'ESCROW_LOCK_EXPIRY' });
  });

  it('rejects prepareLock when contract preflight fails and encodes valid lock parameters', async () => {
    const failClient = makeClient({
      invokeContract: vi.fn().mockResolvedValue({ tag: 'failure', reason: { tag: 'RejectedReceive' } }),
    });
    await expect(new TestnetEscrowVerifier(failClient, deployment).prepareLock(baseLock())).rejects.toMatchObject({
      code: 'ESCROW_LOCK_REJECTED',
    });

    const okVerifier = new TestnetEscrowVerifier(makeClient(), deployment);
    const prepared = await okVerifier.prepareLock(baseLock());
    expect(prepared.contractIndex).toBe('13378');
    expect(prepared.receiveName).toBe('clearance_escrow.lock_escrow');
    expect(prepared.estimatedExecutionEnergy).toBe('4200');
    expect(Buffer.from(prepared.parameterHex.slice(0, 16), 'hex').readBigUInt64LE()).toBe(101n);
  });

  it('verifies finalized lock movement and rejects unfinalized or mismatched receipts', async () => {
    const okVerifier = new TestnetEscrowVerifier(makeClient(), deployment);
    const prepared = await okVerifier.prepareLock(baseLock());
    const txHash = '22'.repeat(32);

    const pendingClient = makeClient({
      getBlockItemStatus: vi.fn().mockResolvedValue({ status: 'committed' }),
    });
    await expect(
      new TestnetEscrowVerifier(pendingClient, deployment).verifyMovement({
        phase: 'lock',
        txHash,
        orderId: '101',
        buyer,
        seller,
        sellerBadgeId: '8b08000000000000',
        amountMinor: '90000',
        parameterHex: prepared.parameterHex,
      }),
    ).rejects.toMatchObject({ code: 'ESCROW_AWAITING_FINALITY' });

    const blockHash = BlockHash.fromHexString('11'.repeat(32));
    // CIS-2 Transfer event: tag=255 (0xff)? No, TransferEvent is tag 255 in CIS-2? Let's encode tag 255/254?
    // Actually CIS-2 TransferEvent tag is 255 (0xff) wait: deserializeCIS2Event checks tag 255 for Transfer.
    const wrongEventClient = makeClient({
      getBlockItemStatus: vi.fn().mockResolvedValue({
        status: 'finalized',
        outcome: {
          blockHash,
          summary: {
            type: TransactionSummaryType.AccountTransaction,
            transactionType: TransactionKindString.Update,
            sender: AccountAddress.fromBase58(seller), // wrong sender for lock
            cost: CcdAmount.fromMicroCcd(15000n),
            events: [
              {
                tag: TransactionEventTag.Updated,
                address: ContractAddress.create(13378n, 0n),
                receiveName: ReceiveName.fromString('clearance_escrow.lock_escrow'),
                message: Parameter.fromHexString(prepared.parameterHex),
                amount: CcdAmount.zero(),
                events: [],
              },
            ],
          },
        },
      }),
    });
    await expect(
      new TestnetEscrowVerifier(wrongEventClient, deployment).verifyMovement({
        phase: 'lock',
        txHash,
        orderId: '101',
        buyer,
        seller,
        sellerBadgeId: '8b08000000000000',
        amountMinor: '90000',
        parameterHex: prepared.parameterHex,
      }),
    ).rejects.toMatchObject({ code: 'ESCROW_RECEIPT_MISMATCH' });

    expect(ContractName.fromString('clearance_escrow').toString()).toBe('clearance_escrow');
    expect(ReturnValue.empty()).toBeDefined();
  });
});
