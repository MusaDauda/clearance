import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountAddress, buildBasicAccountSigner, convertEnergyToMicroCcd, isRpcError,
  Transaction, TransactionExpiry, TransactionHash, TransactionKindString, TransactionSummaryType,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export const testnetGenesis = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

export async function connectTestnet() {
  const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 15_000 });
  const consensus = await node.getConsensusStatus();
  assert.equal(consensus.genesisBlock.toString(), testnetGenesis, 'Expected Concordium Testnet');
  return { node, consensus };
}

export function loadTestnetSigner(account: string | undefined, secret: string | undefined) {
  assert.ok(account && secret && /^[0-9a-f]{64}$/i.test(secret.trim()), 'Configure the local Testnet signer and account');
  return { address: AccountAddress.fromBase58(account.trim()), signer: buildBasicAccountSigner(secret.trim()) };
}

export function sha256(bytes: Uint8Array | ArrayBuffer) {
  return createHash('sha256').update(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).digest('hex');
}

export async function readSavedFile(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

interface OperatorStep {
  label: string;
  stateDir: string;
  sender: { address: AccountAddress.Type; signer?: ReturnType<typeof buildBasicAccountSigner> };
  build: (metadata: Transaction.Metadata) => Transaction.Signable;
  feeLimitMicroCcd: bigint;
  debitMicroCcd?: bigint;
  verifyOnly?: boolean;
  preflight?: () => Promise<void>;
}

export async function finalizeOperatorStep(node: ConcordiumGRPCNodeClient, step: OperatorStep) {
  assert.match(step.label, /^[a-z0-9-]+$/);
  const { address, signer } = step.sender;
  const file = join(step.stateDir, `${step.label}.signed.json`);
  const saved = await readSavedFile(file);
  let signed: Transaction.Signable;
  if (saved) {
    signed = Transaction.fromJSONString(saved, Transaction.signableFromJSON);
    assert.equal(signed.header.sender.toString(), address.toString());
    assert.deepEqual(Transaction.toJSON(signed).payload, Transaction.toJSON(step.build(signed.header)).payload,
      `Saved transaction differs from intended action ${step.label}`);
  } else {
    assert.ok(!step.verifyOnly && signer, `Missing saved transaction or signer for ${step.label}`);
    const { nonce, allFinal } = await node.getNextAccountNonce(address);
    assert.ok(allFinal, 'Wait for the signer’s pending transaction to finalize');
    const unsigned = step.build({ sender: address, nonce, expiry: TransactionExpiry.fromDate(new Date(Date.now() + 180_000)) });
    signed = await Transaction.sign(unsigned, signer);
  }
  assert.ok(signed.version === 0);
  const finalized = Transaction.finalize(signed);
  const txHash = sha256(Transaction.serializeBlockItem(finalized));
  const hash = TransactionHash.fromHexString(txHash);
  const lookup = () => node.getBlockItemStatus(hash).catch((error: unknown) => {
    if (isRpcError(error) && error.code === 'NOT_FOUND') return undefined;
    throw error;
  });
  let status = await lookup();
  if (!status) {
    assert.ok(!step.verifyOnly, `The node has no record of ${txHash}`);
    await step.preflight?.();
    const [nonce, chainParams, account] = await Promise.all([
      node.getNextAccountNonce(address), node.getBlockChainParameters(), node.getAccountInfo(address),
    ]);
    assert.ok(nonce.allFinal && nonce.nonce.value === signed.header.nonce.value, `Resolve the saved nonce for ${step.label}`);
    assert.ok(TransactionExpiry.toDate(signed.header.expiry).getTime() > Date.now(), `Saved transaction expired: ${txHash}`);
    const fee = convertEnergyToMicroCcd(Transaction.getEnergyCost(signed), chainParams).microCcdAmount;
    assert.ok(fee <= step.feeLimitMicroCcd && fee + (step.debitMicroCcd ?? 0n) <= account.accountAvailableBalance.microCcdAmount,
      `Fee or available test CCD check failed for ${step.label}: ${fee} microCCD`);
    assert.ok(await Transaction.verifySignature(signed, signed.signature, account), `Unexpected signer for ${step.label}`);
    if (!saved) {
      await mkdir(step.stateDir, { recursive: true });
      await writeFile(file, Transaction.toJSONString(signed), { flag: 'wx', mode: 0o600, flush: true });
    }
    assert.equal((await node.sendTransaction(finalized)).toString(), txHash);
    console.log(JSON.stringify({ step: step.label, submitted: txHash }));
  }
  for (let attempt = 0; status?.status !== 'finalized' && attempt < 18 && !step.verifyOnly; attempt++) {
    await delay(2500);
    status = await lookup();
  }
  assert.ok(status?.status === 'finalized', `Resume ${step.label} with the saved transaction ${txHash}`);
  const { blockHash, summary } = status.outcome;
  assert.ok(summary?.type === TransactionSummaryType.AccountTransaction && summary.sender.toString() === address.toString());
  if (summary.transactionType === TransactionKindString.Failed) {
    throw new Error(`${step.label} rejected in ${txHash} (${summary.rejectReason?.tag ?? 'unknown reason'})`);
  }
  return { txHash, blockHash, summary };
}
