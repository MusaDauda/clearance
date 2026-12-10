import { createHash } from 'node:crypto';
import {
  AccountAddress, buildBasicAccountSigner, CcdAmount, ContractAddress, Energy, Parameter,
  ReceiveName, SequenceNumber, Transaction, TransactionExpiry,
} from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { describe, expect, it } from 'vitest';
import { TestnetAgentRegistry, type RegistryUpdate } from '../src/chain/testnet-agent-registry.js';

const sender = AccountAddress.fromBase58('35nnquBEbCYFkadqA1PkY4XHgsReWB89CMa7dnPcXcdqWYyZi8');
const moduleReference = '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd';
const update: RegistryUpdate = {
  contractIndex: '12801', receiveName: 'CIS-8.registerExternalKey', parameterHex: '00', moduleReference,
};
const registry = new TestnetAgentRegistry({} as ConcordiumGRPCNodeClient, {
  genesisHash: '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796',
  cis8: { index: 12801n, moduleReference },
  cis8004: { index: 12802n, moduleReference: '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb' },
});

async function signUpdate(amount: bigint) {
  const signable = Transaction.updateContract({
    amount: CcdAmount.fromMicroCcd(amount),
    address: ContractAddress.create(12801n, 0n),
    receiveName: ReceiveName.fromString(update.receiveName),
    message: Parameter.fromHexString(update.parameterHex),
  }, Energy.create(3000n)).addMetadata({
    sender, nonce: SequenceNumber.create(2n), expiry: TransactionExpiry.fromDate(new Date('2026-12-10T05:00:00Z')),
  }).build();
  return Transaction.sign(signable, buildBasicAccountSigner('07'.repeat(32)));
}

describe('registry relay transaction binding', () => {
  it('hashes the block item including its kind prefix before broadcast', async () => {
    const signed = await signUpdate(0n);
    const finalized = Transaction.finalize(signed);
    const expected = createHash('sha256').update(Transaction.serializeBlockItem(finalized)).digest('hex');
    const normalized = registry.decodeSignedUpdate(sender.toString(), update, Transaction.toJSONString(signed));
    expect(normalized.txHash).toBe(expected);
    expect(normalized.nonce).toBe('2');
    expect(normalized.txHash).not.toBe(Buffer.from(Transaction.getAccountTransactionHash(finalized)).toString('hex'));
  });

  it('rejects an update changed to transfer CCD or use a different parameter', async () => {
    const payable = Transaction.toJSONString(await signUpdate(1n));
    const nonPayable = Transaction.toJSONString(await signUpdate(0n));
    expect(() => registry.decodeSignedUpdate(sender.toString(), update, payable)).toThrow(/does not match/);
    expect(() => registry.decodeSignedUpdate(sender.toString(), { ...update, parameterHex: '01' }, nonPayable)).toThrow(/does not match/);
  });
});
