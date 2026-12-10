import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  BlockHash, ContractAddress, ContractName, deserializeReceiveReturnValue, EntrypointName, ModuleReference,
  Parameter, ReceiveName, ReturnValue, serializeInitContractParameters, serializeUpdateContractParameters,
} from '@concordium/web-sdk';
import type { AccountAddress } from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { sha256, testnetGenesis } from './testnet-operator.js';

export interface ModulePin {
  name: string;
  moduleReference: string;
  schemaSha256: string;
  deployer?: string;
}

export interface InstancePin extends ModulePin {
  index: number;
  subindex: number;
}

interface SettlementInstanceReceipt {
  index: number;
  subindex: number;
  initTxHash: string;
  initFinalizedBlockHash: string;
  feeMicroCcd: string;
}

interface AgentPin {
  namespace: 'eip155:84532' | 'solana:devnet';
  publicKeyHex: string;
  owner: string;
  cis8004: { tokenIdHex: string };
}

export interface SettlementManifest {
  network: string;
  genesisHash: string;
  contracts: { cis8: InstancePin; cis8004: InstancePin; cis2Teurq: InstancePin };
  settlementModules: { swarmRegistry: ModulePin; escrow: ModulePin; reputation: ModulePin };
  settlementInstances?: Record<'swarmRegistry' | 'escrow' | 'reputation', SettlementInstanceReceipt>;
  settlementLinkVerification?: {
    operatorBadgeId: string;
    escrowLinkTxHash: string;
    escrowLinkFinalizedBlockHash: string;
    escrowLinkFeeMicroCcd: string;
    verifiedAtBlock: string;
  };
  operatorTestCredential: {
    issuerType: string;
    issuer: string;
    principalAccount: string;
    credentialDigest: string;
    expiresAt: string;
    nullifierVerifierPublicKeyHex: string;
  };
  verifiedAgentRegistrations: AgentPin[];
}

export async function readSettlementManifest() {
  const manifest = JSON.parse(await readFile(new URL('../../../../contracts/deploy/testnet-manifest.json', import.meta.url), 'utf8')) as SettlementManifest;
  assert.equal(manifest.network, 'concordium-testnet');
  assert.equal(manifest.genesisHash, testnetGenesis);
  return manifest;
}

export async function readModuleSchema(node: ConcordiumGRPCNodeClient, pin: ModulePin, block: BlockHash.Type) {
  const schema = await node.getEmbeddedSchema(ModuleReference.fromHexString(pin.moduleReference), block);
  assert.ok(schema?.type === 'versioned' && sha256(schema.buffer) === pin.schemaSha256, `Unexpected schema for ${pin.name}`);
  return schema.buffer;
}

export async function verifyInstance(node: ConcordiumGRPCNodeClient, address: ContractAddress.Type, pin: ModulePin, block: BlockHash.Type) {
  const instance = await node.getInstanceInfo(address, block);
  assert.equal(instance.name.toString(), pin.name);
  assert.equal(instance.sourceModule.toString(), pin.moduleReference);
  if (pin.deployer) assert.equal(instance.owner.toString(), pin.deployer);
  return instance;
}

export async function openInstance(node: ConcordiumGRPCNodeClient, pin: InstancePin, block: BlockHash.Type) {
  const address = ContractAddress.create(BigInt(pin.index), BigInt(pin.subindex));
  await verifyInstance(node, address, pin, block);
  const schema = await readModuleSchema(node, pin, block);
  return { address, name: ContractName.fromString(pin.name.slice('init_'.length)), schema };
}

export function initParameter(pin: ModulePin, schema: ArrayBuffer, value: unknown) {
  const name = ContractName.fromString(pin.name.slice('init_'.length));
  return { name, parameter: serializeInitContractParameters(name, value, schema) };
}

export function receiveParameter(instance: { name: ContractName.Type; schema: ArrayBuffer }, entrypoint: string, value: unknown) {
  const entrypointName = EntrypointName.fromString(entrypoint);
  return {
    entrypointName,
    method: ReceiveName.fromString(`${instance.name.toString()}.${entrypoint}`),
    parameter: serializeUpdateContractParameters(instance.name, entrypointName, value, instance.schema),
  };
}

export async function readView(node: ConcordiumGRPCNodeClient, instance: Awaited<ReturnType<typeof openInstance>>, entrypoint: string, value: unknown, block: BlockHash.Type) {
  const { entrypointName, method, parameter } = receiveParameter(instance, entrypoint, value);
  const result = await node.invokeContract({ contract: instance.address, method, parameter }, block);
  assert.ok(result.tag === 'success' && result.returnValue, `Read failed for ${method.toString()}`);
  return deserializeReceiveReturnValue(
    Uint8Array.from(ReturnValue.toBuffer(result.returnValue)).buffer, instance.schema, instance.name, entrypointName,
  ) as unknown;
}

export async function verifyAgentBinding(node: ConcordiumGRPCNodeClient, manifest: SettlementManifest, agent: AgentPin, block: BlockHash.Type) {
  const [keys, badges] = await Promise.all([
    openInstance(node, manifest.contracts.cis8, block), openInstance(node, manifest.contracts.cis8004, block),
  ]);
  const key = {
    namespace: agent.namespace,
    key_type: agent.namespace === 'eip155:84532' ? 'secp256k1-compressed' : 'ed25519',
    public_key: [...Buffer.from(agent.publicKeyHex, 'hex')],
  };
  const reference = {
    contract_address: { index: manifest.contracts.cis8.index, subindex: manifest.contracts.cis8.subindex },
    kind: { Cis8: [key] },
  };
  const [keyView, badgeView] = await Promise.all([
    readView(node, keys, 'ownerOfKey', { external_key: key }, block),
    readView(node, badges, 'agentByExternalReference', reference, block),
  ]) as [
    { Some?: [{ owner: string; status: { Active?: unknown } }] },
    { Some?: [{ owner_account: string; token_id: string; status: { Active?: unknown } }] },
  ];
  const registered = keyView.Some?.[0];
  const badge = badgeView.Some?.[0];
  assert.ok(registered?.owner === agent.owner && registered.status.Active !== undefined, 'External key ownership could not be verified');
  assert.ok(badge?.owner_account === agent.owner && badge.status.Active !== undefined && badge.token_id === agent.cis8004.tokenIdHex,
    'Agent badge ownership could not be verified');
  const { index, subindex } = manifest.contracts.cis8004;
  return `${index}:${subindex}:${badge.token_id}`;
}

export function addressValue(address: ContractAddress.Type) {
  return { index: address.index, subindex: address.subindex };
}

export async function verifySettlementLinks(node: ConcordiumGRPCNodeClient, links: {
  swarm: ContractAddress.Type; escrow: ContractAddress.Type; reputation: ContractAddress.Type;
  teurq: ContractAddress.Type; owner: AccountAddress.Type; badgeId: string;
}, manifest: SettlementManifest, block: BlockHash.Type) {
  const { swarmRegistry, escrow, reputation } = manifest.settlementModules;
  const encodedRoot = async (address: ContractAddress.Type, pin: ModulePin) => {
    await verifyInstance(node, address, pin, block);
    for await (const entry of node.getInstanceState(address, block)) {
      assert.equal(entry.key, '', `Expected the root entry for ${pin.name}`);
      return Buffer.from(entry.value, 'hex');
    }
    throw new Error(`Missing root state for ${pin.name}`);
  };
  const [swarmRoot, escrowRoot, repRoot, swarmSchema, escrowSchema, repSchema] = await Promise.all([
    encodedRoot(links.swarm, swarmRegistry), encodedRoot(links.escrow, escrow), encodedRoot(links.reputation, reputation),
    readModuleSchema(node, swarmRegistry, block), readModuleSchema(node, escrow, block), readModuleSchema(node, reputation, block),
  ]);
  // Each pinned Rust state starts with these fields, in the init-parameter order.
  const pinPrefix = (root: Buffer, data: Buffer, label: string) => {
    assert.ok(root.subarray(0, data.length).equals(data), `Unexpected ${label} configuration in finalized state`);
  };
  const asBuffer = (parameter: Parameter.Type) => Buffer.from(Parameter.toHexString(parameter), 'hex');
  const swarmInit = initParameter(swarmRegistry, swarmSchema, {
    cis8004_badge_id: links.badgeId,
    lei_credential_hash: [...Buffer.from(manifest.operatorTestCredential.credentialDigest, 'hex')],
  });
  const link = receiveParameter({ name: swarmInit.name, schema: swarmSchema }, 'link_escrow', addressValue(links.escrow));
  const escrowInit = initParameter(escrow, escrowSchema, {
    swarm_registry_address: addressValue(links.swarm), teurq_token_address: addressValue(links.teurq),
  });
  const reputationInit = initParameter(reputation, repSchema, {
    escrow_contract_address: addressValue(links.escrow),
    nullifier_verifier_pubkey: manifest.operatorTestCredential.nullifierVerifierPublicKeyHex,
  });
  pinPrefix(swarmRoot, Buffer.concat([links.owner.decodedAddress, Buffer.of(1), asBuffer(link.parameter), asBuffer(swarmInit.parameter)]), 'swarm owner and escrow link');
  pinPrefix(escrowRoot, asBuffer(escrowInit.parameter), 'escrow swarm and token links');
  pinPrefix(repRoot, asBuffer(reputationInit.parameter), 'reputation escrow link and verifier key');
}
