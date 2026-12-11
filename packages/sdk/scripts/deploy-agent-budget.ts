import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CcdAmount, ContractName, Energy, ModuleReference, serializeInitContractParameters, Transaction, TransactionKindString } from '@concordium/web-sdk';
import assert from 'node:assert/strict';
import { connectTestnet, finalizeOperatorStep, loadTestnetSigner, sha256 } from './lib/testnet-operator.js';

const {node} = await connectTestnet();
const sender = loadTestnetSigner(process.env.CLEARANCE_OPERATOR_ACCOUNT, process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX);
const source = await readFile(new URL('../../../contracts/dist/agent_budget.wasm.v1', import.meta.url));
const schema = Uint8Array.from(await readFile(new URL('../../../contracts/dist/agent_budget.schema.bin', import.meta.url))).buffer;
const reference = sha256(source);
const common = {sender, stateDir:join(process.env.LOCALAPPDATA!, 'Clearance','agent-budget',reference),feeLimitMicroCcd:650_000_000n};
const deployed = await finalizeOperatorStep(node,{...common,label:'deploy',build:m=>Transaction.deployModule({source}).addMetadata(m).build()});
const name = ContractName.fromString('agent_budget');
const initialized = await finalizeOperatorStep(node,{...common,label:'init',build:m=>Transaction.initContract({amount:CcdAmount.zero(),moduleRef:ModuleReference.fromHexString(reference),initName:name,param:serializeInitContractParameters(name,{index:13358,subindex:0},schema)},Energy.create(10000n)).addMetadata(m).build()});
assert.equal(initialized.summary.transactionType,TransactionKindString.InitContract);
console.log({reference,index:initialized.summary.contractInitialized.address.index.toString(),deploy:deployed.txHash,init:initialized.txHash});
