import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountAddress, AccountTransactionType, buildBasicAccountSigner, calculateModuleReference,
  convertEnergyToMicroCcd, isRpcError, Transaction, TransactionExpiry, TransactionHash,
  TransactionKindString, TransactionSummaryType, versionedModuleSourceFromBuffer,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const [stateDirArgument, action] = process.argv.slice(2);
assert.ok(stateDirArgument && (action === '--estimate' || action === '--broadcast'),
  'Usage: deploy-testnet-modules.ts <private-state-dir> --estimate|--broadcast');
const names = ['clearance_swarm_registry', 'clearance_escrow', 'clearance_reputation'];
const account = process.env.CLEARANCE_OPERATOR_ACCOUNT?.trim();
const secret = process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX?.trim();
assert.ok(account && secret && /^[0-9a-f]{64}$/i.test(secret), 'Configure the funded Testnet operator locally');
const sender = AccountAddress.fromBase58(account);
const stateDir = resolve(stateDirArgument);
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 15_000 });
const genesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
assert.equal((await node.getConsensusStatus()).genesisBlock.toString(), genesis);
const feeLimit = 650_000_000n;

function digest(data: Uint8Array | ArrayBuffer) {
  return createHash('sha256').update(data instanceof Uint8Array ? data : new Uint8Array(data)).digest('hex');
}

async function missing<T>(query: Promise<T>) {
  try {
    return await query;
  } catch (error) {
    if (isRpcError(error) && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
}

async function savedSubmission(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

for (const name of names) {
  const bytes = await readFile(new URL(`../../../contracts/dist/${name}.wasm.v1`, import.meta.url));
  const schemaBytes = await readFile(new URL(`../../../contracts/dist/${name}.schema.bin`, import.meta.url));
  const source = Uint8Array.from(bytes);
  const module = versionedModuleSourceFromBuffer(source.buffer);
  assert.equal(module.version, 1);
  const ref = calculateModuleReference(module);
  assert.equal(ref.toString(), digest(source), 'Expected the canonical versioned Wasm file');
  const schemaSha256 = digest(schemaBytes);
  const statePath = join(stateDir, `${ref.toString()}.signed.json`);
  const saved = await savedSubmission(statePath);
  const chainModule = await missing(node.getModuleSource(ref));

  if (chainModule && !saved) {
    const schema = await node.getEmbeddedSchema(ref);
    assert.ok(schema && digest(schema.buffer) === schemaSha256, `Unexpected schema for ${name}`);
    console.log(JSON.stringify({ name, moduleReference: ref.toString(), schemaSha256, status: 'already_deployed' }));
    continue;
  }

  const { nonce, allFinal } = await node.getNextAccountNonce(sender);
  const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 180_000));
  const unsigned = Transaction.deployModule({ source }).addMetadata({ sender, nonce, expiry }).build();
  const params = await node.getBlockChainParameters();
  const maxFee = convertEnergyToMicroCcd(Transaction.getEnergyCost(unsigned), params).microCcdAmount;
  const accountInfo = await node.getAccountInfo(sender);
  if (action === '--estimate') {
    console.log(JSON.stringify({
      name, moduleReference: ref.toString(), schemaSha256, maxFeeMicroCcd: String(maxFee),
      availableMicroCcd: accountInfo.accountAvailableBalance.microCcdAmount.toString(),
    }));
    continue;
  }

  let signable: Transaction.Signable;
  if (saved) {
    signable = Transaction.fromJSONString(saved, Transaction.signableFromJSON);
  } else {
    assert.ok(allFinal, 'Resolve the operator’s pending transaction before preparing a deploy');
    signable = await Transaction.sign(unsigned, buildBasicAccountSigner(secret));
    assert.ok(signable.version === 0 && await Transaction.verifySignature(signable, signable.signature, accountInfo));
    await mkdir(stateDir, { recursive: true });
    await writeFile(statePath, Transaction.toJSONString(signable), { flag: 'wx', mode: 0o600, flush: true });
  }
  assert.ok(signable.version === 0 && signable.payload.type === AccountTransactionType.DeployModule);
  assert.equal(signable.header.sender.toString(), account);
  assert.equal(digest(signable.payload.source), ref.toString());
  const transaction = Transaction.finalize(signable);
  const txHash = digest(Transaction.serializeBlockItem(transaction));
  const hash = TransactionHash.fromHexString(txHash);
  let status = await missing(node.getBlockItemStatus(hash));
  if (!status) {
    const fee = convertEnergyToMicroCcd(Transaction.getEnergyCost(signable), params).microCcdAmount;
    assert.ok(fee <= feeLimit && fee <= accountInfo.accountAvailableBalance.microCcdAmount,
      `Fee limit or available Testnet CCD exceeded for ${name}: ${fee} microCCD`);
    assert.ok(!chainModule && allFinal && signable.header.nonce.value === nonce.value
      && TransactionExpiry.toDate(signable.header.expiry).getTime() > Date.now(), `Resolve saved deployment ${txHash}`);
    assert.equal((await node.sendTransaction(transaction)).toString(), txHash);
    console.log(JSON.stringify({ name, submitted: txHash }));
  }
  for (let attempt = 0; status?.status !== 'finalized' && attempt < 16; attempt++) {
    await delay(2500);
    status = await missing(node.getBlockItemStatus(hash));
  }
  assert.ok(status?.status === 'finalized', `Resume saved deployment ${txHash}`);
  const { summary, blockHash } = status.outcome;
  assert.ok(summary?.type === TransactionSummaryType.AccountTransaction && summary.sender.toString() === account);
  assert.ok(summary.transactionType === TransactionKindString.DeployModule,
    `Deployment ${txHash} finalized with outcome ${summary.transactionType}`);
  assert.equal(summary.moduleDeployed.contents.toString(), ref.toString());
  assert.equal(calculateModuleReference(await node.getModuleSource(ref, blockHash)).toString(), ref.toString());
  const schema = await node.getEmbeddedSchema(ref, blockHash);
  assert.ok(schema && digest(schema.buffer) === schemaSha256, `Unexpected schema for ${name}`);
  console.log(JSON.stringify({
    name, moduleReference: ref.toString(), schemaSha256, deployer: account,
    deployTxHash: txHash, deployFinalizedBlockHash: blockHash.toString(), senderFeeMicroCcd: summary.cost.toString(),
  }));
}
