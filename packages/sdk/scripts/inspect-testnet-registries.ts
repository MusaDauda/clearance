import { createHash } from 'node:crypto';
import { ContractAddress, ContractName, EntrypointName, displayTypeSchemaTemplate, getUpdateContractParameterSchema } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const expectedGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 15000 });
const { genesisBlock, lastFinalizedBlock } = await client.getConsensusStatus();
if (genesisBlock.toString() !== expectedGenesis) throw new Error('Unexpected Testnet genesis');

const registries = [];
for (const [standard, index] of [['CIS-8', 12801n], ['CIS-8004', 12802n]] as const) {
  const address = ContractAddress.create(index, 0n);
  const instance = await client.getInstanceInfo(address, lastFinalizedBlock);
  const schema = await client.getEmbeddedSchema(instance.sourceModule, lastFinalizedBlock);
  if (schema?.type !== 'versioned') throw new Error(`${standard} lacks a versioned embedded schema`);
  const parameterTemplates = Object.fromEntries(
    (standard === 'CIS-8' ? ['registerExternalKey', 'ownerOfKey'] : ['register', 'agentOf', 'agentByExternalReference']).map((entrypoint) => {
      const parameter = getUpdateContractParameterSchema(schema.buffer, ContractName.fromString(standard), EntrypointName.fromString(entrypoint));
      return [entrypoint, JSON.parse(displayTypeSchemaTemplate(Uint8Array.from(parameter).buffer))];
    }),
  );
  registries.push({
    standard,
    address: address.toString(),
    name: instance.name.toString(),
    moduleReference: instance.sourceModule.toString(),
    schemaSha256: schema ? createHash('sha256').update(Buffer.from(schema.buffer)).digest('hex') : null,
    entrypoints: instance.methods.map(method => method.toString()).sort(),
    parameterTemplates,
  });
}
console.log(JSON.stringify({ genesis: genesisBlock.toString(), block: lastFinalizedBlock.toString(), registries }, null, 2));
