import assert from 'node:assert/strict';
import {
  AccountAddress, ContractAddress, Parameter, TransactionEventTag, TransactionHash,
  TransactionKindString, TransactionSummaryType,
} from '@concordium/web-sdk';
import { connectTestnet } from './lib/testnet-operator.js';
import {
  addressValue, openInstance, readSettlementManifest, receiveParameter, verifyAgentBinding, verifySettlementLinks,
} from './lib/testnet-settlement.js';

const manifest = await readSettlementManifest();
const instances = manifest.settlementInstances;
const link = manifest.settlementLinkVerification;
assert.ok(instances && link, 'Expected the finalized settlement configuration in the manifest');
const { node, consensus } = await connectTestnet();
const block = consensus.lastFinalizedBlock;
const owner = AccountAddress.fromBase58(manifest.operatorTestCredential.principalAccount);
const agent = manifest.verifiedAgentRegistrations.find(item => item.owner === owner.toString() && item.namespace === 'eip155:84532');
assert.ok(agent, 'Expected the operator’s agent badge');
const badgeId = await verifyAgentBinding(node, manifest, agent, block);
assert.equal(badgeId, link.operatorBadgeId);

const { address: teurq } = await openInstance(node, manifest.contracts.cis2Teurq, block);
const [swarm, escrow, reputation] = await Promise.all(
  (['swarmRegistry', 'escrow', 'reputation'] as const).map(async key => {
    const evidence = instances[key];
    const pin = manifest.settlementModules[key];
    const status = await node.getBlockItemStatus(TransactionHash.fromHexString(evidence.initTxHash));
    assert.ok(status.status === 'finalized');
    const { summary, blockHash } = status.outcome;
    assert.equal(blockHash.toString(), evidence.initFinalizedBlockHash);
    assert.ok(summary?.type === TransactionSummaryType.AccountTransaction &&
      summary.transactionType === TransactionKindString.InitContract);
    assert.equal(summary.sender.toString(), owner.toString());
    assert.equal(summary.cost.toString(), evidence.feeMicroCcd);
    const initialized = summary.contractInitialized;
    assert.equal(initialized.initName.toString(), pin.name);
    assert.equal(initialized.ref.toString(), pin.moduleReference);
    assert.equal(initialized.address.index, BigInt(evidence.index));
    assert.equal(initialized.address.subindex, BigInt(evidence.subindex));
    return openInstance(node, { ...pin, ...evidence }, block);
  }),
);
assert.ok(swarm && escrow && reputation);
const linkStatus = await node.getBlockItemStatus(TransactionHash.fromHexString(link.escrowLinkTxHash));
assert.ok(linkStatus.status === 'finalized');
assert.equal(linkStatus.outcome.blockHash.toString(), link.escrowLinkFinalizedBlockHash);
const { summary } = linkStatus.outcome;
assert.ok(summary?.type === TransactionSummaryType.AccountTransaction && summary.transactionType === TransactionKindString.Update);
assert.equal(summary.sender.toString(), owner.toString());
assert.equal(summary.cost.toString(), link.escrowLinkFeeMicroCcd);
const { method, parameter } = receiveParameter(swarm, 'link_escrow', addressValue(escrow.address));
assert.ok(summary.events.some(event => event?.tag === TransactionEventTag.Updated && ContractAddress.equals(event.address, swarm.address) &&
  event.receiveName.toString() === method.toString() && Parameter.toHexString(event.message) === Parameter.toHexString(parameter)));
await verifySettlementLinks(node, { swarm: swarm.address, escrow: escrow.address, reputation: reputation.address, teurq, owner, badgeId }, manifest, block);
console.log(JSON.stringify({
  swarm: swarm.address.toString(), escrow: escrow.address.toString(), reputation: reputation.address.toString(),
  teurq: teurq.toString(), escrowLink: link.escrowLinkTxHash, verifiedAtBlock: block.toString(),
}));
