import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createPublicClient, createWalletClient, getAddress, http, keccak256, parseEther, parseTransaction,
  recoverTransactionAddress, toHex, TransactionNotFoundError, type Address, type Hex, type TransactionSerializedEIP1559,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { publicActionsL2 } from 'viem/op-stack';
import { compressSecp256k1PublicKey } from '../src/crypto/cis8.js';
import { readSavedFile } from './lib/testnet-operator.js';
import { readSettlementManifest } from './lib/testnet-settlement.js';

const [directory, agentStateFile, action] = process.argv.slice(2);
assert.ok(directory && agentStateFile && action === '--broadcast',
  'Usage: prove-base-testnet-agent.ts <private-state-dir> <base-agent-state-file> --broadcast');
const stateDir = resolve(directory);
const manifest = await readSettlementManifest();
const pin = manifest.verifiedAgentRegistrations.find(item => item.namespace === 'eip155:84532');
assert.ok(pin);
const state = JSON.parse(await readFile(agentStateFile, 'utf8')) as { agentSeed: string; account: string };
assert.match(state.agentSeed, /^[0-9a-f]{64}$/);
assert.equal(state.account, pin.owner);
const agent = privateKeyToAccount(`0x${state.agentSeed}`);
assert.equal(compressSecp256k1PublicKey(agent.publicKey), pin.publicKeyHex);
const sponsorKey = process.env.CLEARANCE_BASE_TEST_SPONSOR_KEY_HEX?.trim().replace(/^0x/i, '');
const sponsorAddress = process.env.CLEARANCE_BASE_TEST_SPONSOR_ADDRESS;
assert.ok(sponsorKey && /^[0-9a-f]{64}$/i.test(sponsorKey) && sponsorAddress);
const sponsor = privateKeyToAccount(`0x${sponsorKey}`);
assert.equal(sponsor.address, getAddress(sponsorAddress));
assert.ok(agent.address !== sponsor.address);

const run = JSON.parse(await readFile(join(stateDir, 'settlement-smoke.json'), 'utf8')) as { buyer: string; orderIds: string[] };
const orderId = run.orderIds[0];
assert.equal(run.buyer, pin.owner);
assert.ok(orderId && /^\d+$/.test(orderId));
const badge = `${manifest.contracts.cis8004.index}:${manifest.contracts.cis8004.subindex}:${pin.cis8004.tokenIdHex}`;
const transport = http('https://sepolia.base.org', { timeout: 12_000 });
const client = createPublicClient({ chain: baseSepolia, transport }).extend(publicActionsL2());
const submit = createWalletClient({ chain: baseSepolia, transport: http('https://sepolia-sequencer.base.org', { timeout: 12_000 }) });
assert.equal(await client.getChainId(), baseSepolia.id);
const maximumFee = parseEther('0.000005');

async function transfer(label: string, account: ReturnType<typeof privateKeyToAccount>, to: Address, value: bigint, data: Hex) {
  const path = join(stateDir, `base-${label}.signed.hex`);
  const saved = await readSavedFile(path);
  let raw: TransactionSerializedEIP1559;
  if (saved) {
    assert.match(saved, /^0x02[0-9a-f]+$/);
    raw = saved as TransactionSerializedEIP1559;
  } else {
    const estimatedFee = await client.estimateTotalFee({ account: account.address, to, value, data });
    assert.ok(estimatedFee <= maximumFee && await client.getBalance({ address: account.address }) >= value + estimatedFee,
      'Base Sepolia fee or wallet balance check failed');
    const wallet = createWalletClient({ account, chain: baseSepolia, transport });
    const prepared = await wallet.prepareTransactionRequest({ account, to, value, data, type: 'eip1559' });
    assert.ok(prepared.maxFeePerGas * prepared.gas <= maximumFee);
    const signed = await wallet.signTransaction(prepared);
    assert.ok(signed.startsWith('0x02'), 'Expected an EIP-1559 transaction');
    raw = signed as TransactionSerializedEIP1559;
    await writeFile(path, raw, { flag: 'wx', mode: 0o600, flush: true });
  }
  const parsed = parseTransaction(raw);
  assert.equal(parsed.chainId, baseSepolia.id);
  assert.ok(parsed.to && getAddress(parsed.to) === to && (parsed.value ?? 0n) === value && (parsed.data ?? '0x') === data);
  assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), account.address);
  const hash = keccak256(raw);
  const known = await client.getTransaction({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionNotFoundError) return undefined;
    throw error;
  });
  if (!known) {
    assert.equal(await client.getTransactionCount({ address: account.address, blockTag: 'pending' }), parsed.nonce);
    assert.equal(await submit.sendRawTransaction({ serializedTransaction: raw }), hash);
  }
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
  assert.equal(receipt.transactionHash, hash);
  assert.equal(receipt.status, 'success');
  assert.equal(getAddress(receipt.from), account.address);
  assert.ok(receipt.to && getAddress(receipt.to) === to);
  return { txHash: hash, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber.toString() };
}

const funding = await transfer('fund-agent', sponsor, agent.address, parseEther('0.00001'), '0x');
const proof = await transfer('agent-proof', agent, agent.address, 0n, toHex(`Clearance|${badge}|${orderId}`));
console.log(JSON.stringify({ chainId: baseSepolia.id, agent: agent.address, badge, orderId, sponsor: sponsor.address, funding, proof }));
