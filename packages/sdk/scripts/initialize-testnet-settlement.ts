import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  AccountAddress, CcdAmount, ContractAddress, Energy, ModuleReference, Parameter,
  Transaction, TransactionEventTag, TransactionKindString,
} from '@concordium/web-sdk';
import { encodeBase58 } from '../src/crypto/cis8.js';
import { verifyCorporateLeiCredential, type SignedCorporateLeiCredential } from '../src/lei/issuer.js';
import { connectTestnet, finalizeOperatorStep, loadTestnetSigner } from './lib/testnet-operator.js';
import {
  addressValue, initParameter, openInstance, readModuleSchema, readSettlementManifest,
  receiveParameter, verifyAgentBinding, verifyInstance, verifySettlementLinks, type ModulePin,
} from './lib/testnet-settlement.js';

const [directory, action] = process.argv.slice(2);
assert.ok(directory && (action === '--broadcast' || action === '--verify'),
  'Usage: initialize-testnet-settlement.ts <private-state-dir> --broadcast|--verify');
const stateDir = resolve(directory);
const manifest = await readSettlementManifest();
const credentialPin = manifest.operatorTestCredential;
const verifyOnly = action === '--verify';
const sender = verifyOnly
  ? { address: AccountAddress.fromBase58(credentialPin.principalAccount) }
  : loadTestnetSigner(process.env.CLEARANCE_OPERATOR_ACCOUNT, process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX);
const owner = sender.address.toString();
assert.equal(owner, credentialPin.principalAccount);
assert.equal(credentialPin.issuerType, 'clearance-test-issuer');
assert.match(credentialPin.credentialDigest, /^[0-9a-f]{64}$/);
assert.match(credentialPin.nullifierVerifierPublicKeyHex, /^(?!0{64}$)[0-9a-f]{64}$/);

const { node, consensus } = await connectTestnet();
const startBlock = consensus.lastFinalizedBlock;
if (!verifyOnly) {
  const credential = JSON.parse(await readFile(join(stateDir, 'operator-test-lei.json'), 'utf8')) as SignedCorporateLeiCredential;
  const issuerPublicKey = credential.proof.issuerPublicKeyHex;
  const did = 'did:key:z' + encodeBase58(Buffer.concat([Buffer.of(0xed, 0x01), Buffer.from(issuerPublicKey, 'hex')]));
  const verified = verifyCorporateLeiCredential(credential, issuerPublicKey);
  const { blockSlotTime } = await node.getBlockInfo(startBlock);
  assert.ok(verified.valid && verified.recomputedSha256Hex === credentialPin.credentialDigest &&
    credential.issuer === credentialPin.issuer && did === credentialPin.issuer &&
    credential.credentialSubject.principalAccount === owner && credential.credentialSubject.id === `did:ccd:testnet:acc:${owner}` &&
    Date.parse(credential.issuanceDate) <= blockSlotTime.getTime() && Date.parse(credential.expirationDate) > blockSlotTime.getTime() &&
    credential.expirationDate === credentialPin.expiresAt, 'The signed Testnet credential must match the manifest and operator');
  const verifier = createPublicKey(await readFile(join(stateDir, 'test-reputation-verifier.pem'), 'utf8'));
  assert.equal(verifier.asymmetricKeyType, 'ed25519');
  assert.equal(verifier.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), credentialPin.nullifierVerifierPublicKeyHex);
}

const principalBadge = manifest.verifiedAgentRegistrations.find(agent => agent.namespace === 'eip155:84532' && agent.owner === owner);
assert.ok(principalBadge, 'Expected the operator’s finalized CIS-8004 badge');
const [token, badgeId] = await Promise.all([
  openInstance(node, manifest.contracts.cis2Teurq, startBlock),
  verifyAgentBinding(node, manifest, principalBadge, startBlock),
]);

const { swarmRegistry, escrow, reputation } = manifest.settlementModules;
const maxInitExecutionEnergy = Energy.create(6000n);
const feeLimitMicroCcd = 100_000_000n;

async function initialize(label: string, pin: ModulePin, input: unknown) {
  assert.equal(pin.deployer, owner);
  const schema = await readModuleSchema(node, pin, startBlock);
  const { name, parameter } = initParameter(pin, schema, input);
  const moduleRef = ModuleReference.fromHexString(pin.moduleReference);
  const { summary, txHash, blockHash } = await finalizeOperatorStep(node, {
    label, stateDir, sender, feeLimitMicroCcd, verifyOnly,
    build: metadata => Transaction.initContract({
      amount: CcdAmount.zero(), moduleRef, initName: name, param: parameter,
    }, maxInitExecutionEnergy).addMetadata(metadata).build(),
  });
  assert.ok(summary.transactionType === TransactionKindString.InitContract);
  const { address, initName, ref, amount } = summary.contractInitialized;
  assert.equal(initName.toString(), pin.name);
  assert.equal(ref.toString(), pin.moduleReference);
  assert.equal(amount.microCcdAmount, 0n);
  await verifyInstance(node, address, pin, blockHash);
  const receipt = {
    ...pin, index: Number(address.index), subindex: Number(address.subindex),
    initTxHash: txHash, initFinalizedBlockHash: blockHash.toString(), feeMicroCcd: summary.cost.toString(),
  };
  console.log(JSON.stringify({ step: label, ...receipt }));
  return { address, name, schema, receipt };
}

const swarm = await initialize('init-swarm-registry', swarmRegistry, {
  cis8004_badge_id: badgeId, lei_credential_hash: [...Buffer.from(credentialPin.credentialDigest, 'hex')],
});
const vault = await initialize('init-escrow', escrow, {
  swarm_registry_address: addressValue(swarm.address), teurq_token_address: addressValue(token.address),
});
const { method, parameter } = receiveParameter(swarm, 'link_escrow', addressValue(vault.address));
const link = await finalizeOperatorStep(node, {
  label: 'link-swarm-escrow', stateDir, sender, feeLimitMicroCcd, verifyOnly,
  preflight: async () => {
    const result = await node.invokeContract({ contract: swarm.address, invoker: sender.address, method, parameter });
    assert.equal(result.tag, 'success', 'Swarm rejected the intended escrow link in preflight');
  },
  build: metadata => Transaction.updateContract({
    amount: CcdAmount.zero(), address: swarm.address, receiveName: method, message: parameter,
  }, Energy.create(3500n)).addMetadata(metadata).build(),
});
assert.ok(link.summary.transactionType === TransactionKindString.Update && link.summary.events.some(event =>
  event?.tag === TransactionEventTag.Updated && ContractAddress.equals(event.address, swarm.address) &&
  event.receiveName.toString() === method.toString() && Parameter.toHexString(event.message) === Parameter.toHexString(parameter)
  && event.amount.microCcdAmount === 0n));
const escrowLink = { txHash: link.txHash, finalizedBlockHash: link.blockHash.toString(), feeMicroCcd: link.summary.cost.toString() };
console.log(JSON.stringify({ step: 'link-swarm-escrow', ...escrowLink }));

const reputationInstance = await initialize('init-reputation', reputation, {
  escrow_contract_address: addressValue(vault.address), nullifier_verifier_pubkey: credentialPin.nullifierVerifierPublicKeyHex,
});
const { lastFinalizedBlock } = await node.getConsensusStatus();
await verifySettlementLinks(node, {
  swarm: swarm.address, escrow: vault.address, reputation: reputationInstance.address, teurq: token.address,
  owner: sender.address, badgeId,
}, manifest, lastFinalizedBlock);
console.log(JSON.stringify({
  settlementInstances: {
    swarmRegistry: swarm.receipt, escrow: vault.receipt, reputation: reputationInstance.receipt,
  },
  escrowLink, operatorBadgeId: badgeId, verifiedAtBlock: lastFinalizedBlock.toString(),
}));
