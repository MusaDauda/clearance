import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountAddress, type BlockHash, CcdAmount, CIS2Contract, ContractAddress, ContractEvent, deserializeCIS2Event,
  Energy, Parameter, RejectReasonTag, Transaction, TransactionEventTag, TransactionKindString,
} from '@concordium/web-sdk';
import { verifyMessage } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import nacl from 'tweetnacl';
import { compressSecp256k1PublicKey } from '../src/crypto/cis8.js';
import { canonicalizeJson } from '../src/crypto/jcs.js';
import { connectTestnet, finalizeOperatorStep, loadTestnetSigner, readSavedFile, sha256 } from './lib/testnet-operator.js';
import {
  addressValue, openInstance, readSettlementManifest, readView, receiveParameter, verifyAgentBinding, verifySettlementLinks,
} from './lib/testnet-settlement.js';

const [directory, agentDirectory, action] = process.argv.slice(2);
assert.ok(directory && agentDirectory && action === '--broadcast',
  'Usage: smoke-testnet-settlement.ts <private-state-dir> <agent-state-dir> --broadcast');
const stateDir = resolve(directory);
const buyer = loadTestnetSigner(process.env.CLEARANCE_OPERATOR_ACCOUNT, process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX);
const seller = loadTestnetSigner(process.env.CLEARANCE_SELLER_ACCOUNT, process.env.CLEARANCE_SELLER_SIGNING_KEY_HEX);
assert.ok(!AccountAddress.equals(buyer.address, seller.address), 'Use different buyer and seller accounts');
const manifest = await readSettlementManifest();
const config = manifest.settlementInstances;
const links = manifest.settlementLinkVerification;
assert.ok(config && links);
assert.equal(buyer.address.toString(), manifest.operatorTestCredential.principalAccount);
const { node, consensus } = await connectTestnet();
const startBlock = consensus.lastFinalizedBlock;
const [token, swarm, vault, rep, badges] = await Promise.all([
  openInstance(node, manifest.contracts.cis2Teurq, startBlock),
  openInstance(node, { ...manifest.settlementModules.swarmRegistry, ...config.swarmRegistry }, startBlock),
  openInstance(node, { ...manifest.settlementModules.escrow, ...config.escrow }, startBlock),
  openInstance(node, { ...manifest.settlementModules.reputation, ...config.reputation }, startBlock),
  openInstance(node, manifest.contracts.cis8004, startBlock),
]);
await verifySettlementLinks(node, {
  swarm: swarm.address, escrow: vault.address, reputation: rep.address, teurq: token.address,
  owner: buyer.address, badgeId: links.operatorBadgeId,
}, manifest, startBlock);
type Instance = Awaited<ReturnType<typeof openInstance>>;
const state = join(stateDir, 'settlement-smoke.json');
const saved = await readSavedFile(state);
function newOrderId() {
  return randomBytes(8).readBigUInt64LE().toString();
}
const run = saved ? JSON.parse(saved) as { buyer: string; seller: string; expiresAt: string; orderIds: string[] } : {
  buyer: buyer.address.toString(), seller: seller.address.toString(),
  expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  orderIds: [newOrderId(), newOrderId(), newOrderId()],
};
assert.equal(run.buyer, buyer.address.toString());
assert.equal(run.seller, seller.address.toString());
if (!saved) await writeFile(state, JSON.stringify(run), { flag: 'wx', mode: 0o600, flush: true });

const executionEnergy = Energy.create(12_000n);
const feeLimitMicroCcd = 145_000_000n;
async function update(label: string, instance: Instance, entrypoint: string, value: unknown, signer = buyer) {
  const { method, parameter } = receiveParameter(instance, entrypoint, value);
  const receipt = await finalizeOperatorStep(node, {
    label, stateDir, sender: signer, feeLimitMicroCcd,
    preflight: async () => {
      const simulation = await node.invokeContract({ contract: instance.address, invoker: signer.address, method, parameter });
      if (simulation.tag === 'failure') {
        const reason = simulation.reason;
        const detail = reason?.tag === RejectReasonTag.RejectedReceive ? reason.rejectReason : reason?.tag;
        throw new Error(`Testnet preflight rejected ${label} (${detail})`);
      }
      assert.ok(simulation.usedEnergy.value < executionEnergy.value, `Energy ceiling exceeded for ${label}`);
    },
    build: metadata => Transaction.updateContract({
      amount: CcdAmount.zero(), address: instance.address, receiveName: method, message: parameter,
    }, executionEnergy).addMetadata(metadata).build(),
  });
  assert.ok(receipt.summary.transactionType === TransactionKindString.Update);
  const entry = receipt.summary.events.find(event => event?.tag === TransactionEventTag.Updated &&
    ContractAddress.equals(event.address, instance.address) && event.receiveName.toString() === method.toString() &&
    Parameter.toHexString(event.message) === Parameter.toHexString(parameter) && event.amount.microCcdAmount === 0n);
  assert.ok(entry?.tag === TransactionEventTag.Updated, `Finalized effect differs from ${label}`);
  const confirmed = { txHash: receipt.txHash, blockHash: receipt.blockHash, feeMicroCcd: receipt.summary.cost.toString() };
  console.log(JSON.stringify({ step: label, txHash: confirmed.txHash, finalizedBlock: confirmed.blockHash.toString(), feeMicroCcd: confirmed.feeMicroCcd }));
  return { ...confirmed, events: entry.events };
}

const sellerBadge = await update('register-smoke-seller-badge', badges, 'register', {
  agent_uri: { None: [] }, metadata_hash: { None: [] }, external_reference: { None: [] },
  initial_metadata: [{ key: 'clearance-test-role', value: [...Buffer.from('Escrow smoke test seller')] }],
}, seller);
const mint = sellerBadge.events.find(log => {
  const c = deserializeCIS2Event(log);
  return c.type === 1 && c.tokenAmount === 1n && AccountAddress.instanceOf(c.owner) && AccountAddress.equals(c.owner, seller.address);
});
assert.ok(mint);
const mintBytes = Buffer.from(ContractEvent.toBuffer(mint));
assert.equal(mintBytes[1], 8);
const sellerTokenId = mintBytes.subarray(2, 10).toString('hex');
const badgeId = `${badges.address.index}:${badges.address.subindex}:${sellerTokenId}`;
const sellerRecord = await readView(node, badges, 'agentOf', sellerTokenId, sellerBadge.blockHash) as {
  Some?: [{ owner_account: string; token_id: string; status: { Active?: unknown } }];
  owner_account?: string; token_id?: string; status?: { Active?: unknown };
};
const badge = sellerRecord.Some?.[0] ?? sellerRecord;
assert.ok(badge.owner_account === run.seller && badge.token_id === sellerTokenId && badge.status?.Active !== undefined);

const agents = await Promise.all((['base', 'solana'] as const).map(async kind => {
  const namespace = kind === 'base' ? 'eip155:84532' : 'solana:devnet';
  const agent = manifest.verifiedAgentRegistrations.find(a => a.namespace === namespace && a.owner === run.buyer);
  assert.ok(agent);
  const binding = await verifyAgentBinding(node, manifest, agent, startBlock);
  const local = JSON.parse(await readFile(join(agentDirectory, `${kind}-testnet.json`), 'utf8')) as { agentSeed: string; account: string };
  assert.match(local.agentSeed, /^[0-9a-f]{64}$/);
  assert.equal(local.account, run.buyer);
  return { kind, namespace, binding, publicKey: [...Buffer.from(agent.publicKeyHex, 'hex')], seed: local.agentSeed };
}));
for (const agent of agents) {
  await update(`authorize-${agent.kind}-agent`, swarm, 'register_sub_agent', {
    sub_agent_key: agent.publicKey, chain_type: agent.kind === 'base' ? { EvmSecp256k1: [] } : { SolanaEd25519: [] },
    per_tx_cap_minor: 100_000n, daily_cap_minor: 400_000n, allowed_categories: 1, expires_at: run.expiresAt,
  });
}
await update('approve-escrow-token-operator', token, 'updateOperator', [
  { operator: { Contract: [addressValue(vault.address)] }, update: { Add: [] } },
]);

const cis2 = await CIS2Contract.create(node, token.address);
const digestBytes = (value: Uint8Array) => [...Buffer.from(sha256(value), 'hex')];
const domain = 'clearance.cv';
const domainHash = digestBytes(Buffer.from(domain));
const required = Buffer.from('"telemetry"');
const schemaHash = digestBytes(Buffer.from('{"type":"object","required":["telemetry"]}'));

async function balances(block: BlockHash.Type) {
  const [buyerBalance, escrow, sellerBalance] = await Promise.all([
    cis2.balanceOf({ address: buyer.address, tokenId: '' }, block),
    cis2.balanceOf({ address: vault.address, tokenId: '' }, block),
    cis2.balanceOf({ address: seller.address, tokenId: '' }, block),
  ]);
  return { buyer: BigInt(buyerBalance), escrow: BigInt(escrow), seller: BigInt(sellerBalance) };
}

async function lockExpiry(label: string) {
  const previous = await readSavedFile(join(stateDir, `${label}.signed.json`));
  if (previous) {
    const tx = Transaction.fromJSONString(previous, Transaction.signableFromJSON);
    assert.ok('message' in tx.payload);
    // LockEscrowParams stores its Timestamp as its last eight bytes.
    const bytes = Buffer.from(Parameter.toHexString(tx.payload.message), 'hex');
    return new Date(Number(bytes.readBigUInt64LE(bytes.length - 8))).toISOString();
  }
  const { blockSlotTime } = await node.getBlockInfo((await node.getConsensusStatus()).lastFinalizedBlock);
  return new Date(blockSlotTime.getTime() + 32_000).toISOString();
}

const scenarios = [
  { label: 'base-under-cap', agent: agents[0]!, amount: 90_000n, approval: false, refund: false },
  { label: 'solana-over-cap', agent: agents[1]!, amount: 150_000n, approval: true, refund: false },
  { label: 'base-timeout', agent: agents[0]!, amount: 75_000n, approval: false, refund: true },
];
for (const [slot, scenario] of scenarios.entries()) {
  const { label, agent, amount } = scenario;
  const orderId = run.orderIds[slot]!;
  const order_id = BigInt(orderId);
  const sellerAccount = run.seller;
  if (scenario.approval) {
    await update(`approve-${label}`, swarm, 'approve_high_value_order', {
      order_id, seller_account: sellerAccount, seller_badge_hash: digestBytes(Buffer.from(badgeId)),
      domain_hash: domainHash, amount_minor: amount, expires_at: run.expiresAt,
    });
  }

  const sla = scenario.refund ? 10n : 240n;
  const expiresAt = await lockExpiry(`lock-${label}`);
  const order = {
    domain, namespace: agent.namespace, buyer: run.buyer, seller: sellerAccount, sellerBadge: badgeId,
    funds: token.address.toString(), escrow: vault.address.toString(), amountMinor: amount.toString(),
    orderId, expiresAt, slaSeconds: sla.toString(), deliverySchemaSha256: Buffer.from(schemaHash).toString('hex'),
  };
  const message = canonicalizeJson(order);
  let signatureHex: string;
  if (agent.kind === 'base') {
    const account = privateKeyToAccount(`0x${agent.seed}`);
    assert.equal(compressSecp256k1PublicKey(account.publicKey), Buffer.from(agent.publicKey).toString('hex'));
    const signature = await account.signMessage({ message });
    assert.ok(await verifyMessage({ address: account.address, message, signature }));
    signatureHex = signature;
  } else {
    const key = nacl.sign.keyPair.fromSeed(Buffer.from(agent.seed, 'hex'));
    assert.deepEqual(Buffer.from(key.publicKey), Buffer.from(agent.publicKey));
    const signature = nacl.sign.detached(Buffer.from(message), key.secretKey);
    assert.ok(nacl.sign.detached.verify(Buffer.from(message), signature, key.publicKey));
    signatureHex = Buffer.from(signature).toString('hex');
  }
  const lock = await update(`lock-${label}`, vault, 'lock_escrow', {
    order_id, sub_agent_key: agent.publicKey, seller_account: sellerAccount, seller_badge_id: badgeId,
    domain_hash: domainHash, amount_minor: amount, category_bit: 1, expected_schema_hash: schemaHash,
    required_field_marker: [...required], sla_duration_secs: sla, tx_expiry_timestamp: expiresAt,
  });
  const lockBlock = await node.getBlockInfo(lock.blockHash);
  const [opening, locked] = await Promise.all([balances(lockBlock.blockParent), balances(lock.blockHash)]);
  assert.deepEqual(locked, { buyer: opening.buyer - amount, escrow: opening.escrow + amount, seller: opening.seller });
  const delivery = Buffer.from(JSON.stringify({ telemetry: `Clearance test order ${orderId}` }));
  let commit: Awaited<ReturnType<typeof update>> | undefined;
  let terminal: Awaited<ReturnType<typeof update>>;
  if (scenario.refund) {
    const deadline = lockBlock.blockSlotTime.getTime() + Number(sla) * 1_000;
    for (;;) {
      const current = await node.getBlockInfo((await node.getConsensusStatus()).lastFinalizedBlock);
      if (current.blockSlotTime.getTime() > deadline) break;
      assert.ok(Date.now() < deadline + 90_000, 'Testnet did not reach the refund deadline');
      await delay(2500);
    }
    terminal = await update(`refund-${label}`, vault, 'claim_timeout_refund', { order_id });
  } else {
    commit = await update(`commit-${label}`, vault, 'commit_delivery', {
      order_id, committed_payload_sha256: digestBytes(delivery),
    }, seller);
    terminal = await update(`release-${label}`, vault, 'reveal_delivery', {
      order_id, committed_payload_sha256: { None: [] }, payload_preimage_bytes: [...delivery], schema_hash: schemaHash,
    }, seller);
  }
  const settled = await balances(terminal.blockHash);
  assert.deepEqual(settled, scenario.refund ? opening
    : { buyer: opening.buyer - amount, escrow: opening.escrow, seller: opening.seller + amount });
  const receipt = await readView(node, vault, 'get_escrow_receipt', { order_id }, terminal.blockHash) as {
    buyer_principal: string; seller_account: string; seller_badge_id: string; order_id: bigint; amount_minor: bigint;
    outcome: { Released?: unknown; SlashedTimeout?: unknown };
  };
  assert.equal(receipt.buyer_principal, run.buyer);
  assert.equal(receipt.seller_account, sellerAccount);
  assert.equal(receipt.seller_badge_id, badgeId);
  assert.equal(receipt.order_id.toString(), orderId);
  assert.equal(receipt.amount_minor.toString(), amount.toString());
  assert.ok(scenario.refund ? receipt.outcome.SlashedTimeout !== undefined : receipt.outcome.Released !== undefined);
  const duplicate = receiveParameter(vault, 'claim_timeout_refund', { order_id });
  const denied = await node.invokeContract({
    contract: vault.address, invoker: buyer.address, method: duplicate.method, parameter: duplicate.parameter,
  }, terminal.blockHash);
  assert.equal(denied.tag, 'failure', 'A completed order cannot be refunded again');
  console.log(JSON.stringify({
    scenario: label, order, agentBadge: agent.binding, publicKeyHex: Buffer.from(agent.publicKey).toString('hex'), signatureHex,
    sellerBadgeTx: sellerBadge.txHash, lock: lock.txHash, deliveryCommit: commit?.txHash, terminal: terminal.txHash,
    finalizedBlock: terminal.blockHash.toString(), opening, locked, settled,
  }, (_key, value) => typeof value === 'bigint' ? value.toString() : value));
}
