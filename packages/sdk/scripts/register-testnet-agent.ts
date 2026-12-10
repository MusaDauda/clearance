import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountAddress, AccountTransactionType, buildBasicAccountSigner, convertEnergyToMicroCcd,
  ContractAddress, signMessage, Transaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import nacl from 'tweetnacl';
import { signCis8WithEvmKey, signCis8WithSolanaKey } from '../src/crypto/cis8.js';

const [chain, alias, stateFile, confirm] = process.argv.slice(2);
if ((chain !== 'base' && chain !== 'solana') || !alias || !stateFile || confirm !== '--broadcast') {
  throw new Error('Usage: register-testnet-agent.ts <base|solana> <alias> <local-state-file> --broadcast');
}

const api = new URL(process.env.CLEARANCE_TESTNET_API_URL ?? 'http://127.0.0.1:18001');
assert.ok(api.protocol === 'http:' && api.hostname === '127.0.0.1' && !api.username && !api.password, 'Use the local live Testnet API');
const account = process.env.CLEARANCE_OPERATOR_ACCOUNT?.trim();
const operatorSecret = process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX?.trim();
assert.ok(account && operatorSecret && /^[0-9a-f]{64}$/i.test(operatorSecret), 'Set the local Testnet operator account and key');

const localStatePath = resolve(stateFile);
const namespace = chain === 'base' ? 'eip155:84532' : 'solana:devnet';
const genesisHashHex = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const cis8Contract = { index: 12801n, subindex: 0n };
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 15000 });
const { genesisBlock } = await node.getConsensusStatus();
assert.equal(genesisBlock.toString(), genesisHashHex, 'Expected the Concordium Testnet genesis');
const feeLimit = BigInt(process.env.CLEARANCE_REGISTRY_TEST_FEE_MAX_MICROCCD ?? '75000000');
assert.ok(feeLimit > 0n && feeLimit <= 150_000_000n, 'Expected a fee limit of up to 150 test CCD per transaction');

interface LocalState {
  account: string;
  alias: string;
  namespace: string;
  idempotencyKey: string;
  agentSeed: string;
}

async function loadState(): Promise<LocalState> {
  try {
    return JSON.parse(await readFile(localStatePath, 'utf8')) as LocalState;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    const state = { account: account!, alias: alias!, namespace, idempotencyKey: randomUUID(), agentSeed: randomBytes(32).toString('hex') };
    await writeFile(localStatePath, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    return state;
  }
}

const state = await loadState();
assert.ok(state.account === account && state.alias === alias && state.namespace === namespace && /^[0-9a-f]{64}$/.test(state.agentSeed), 'The saved state belongs to a different agent or wallet');
const common = { principalAccount: account, namespace, genesisHashHex, cis8Contract };
const proof = chain === 'base' ? await signCis8WithEvmKey(`0x${state.agentSeed}`, common)
  : signCis8WithSolanaKey(nacl.sign.keyPair.fromSeed(Buffer.from(state.agentSeed, 'hex')).secretKey, common);
const publicKeyHex = 'publicKeyCompressedHex' in proof ? proof.publicKeyCompressedHex : proof.publicKeyHex;

type StepState = 'prepared' | 'submitted' | 'finalized_success' | 'finalized_rejected' | 'expired';
interface Step {
  stepNumber: number;
  state: StepState;
  txHash: string | null;
  finalizedBlock: string | null;
  receipt?: { tokenId?: string; costMicroCcd?: string };
}

async function request<T>(path: string, body: object, session?: string, key?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: api.origin };
  if (session) headers.Authorization = `Bearer ${session}`;
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(new URL(path, api), {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(95_000),
  });
  const result = await response.json() as T & { code?: string; message?: string; errorCode?: string };
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${result.code ?? result.errorCode ?? ''} ${result.message ?? ''}`);
  return result;
}

const signer = buildBasicAccountSigner(operatorSecret);
const { challengeId, message } = await request<{ challengeId: string; message: string }>('/api/v1/wallet/challenge', { address: account });
const sender = AccountAddress.fromBase58(account);
const signature = await signMessage(sender, message, signer);
const session = await request<{ token: string; account: string }>('/api/v1/wallet/session', { challengeId, signature });
assert.equal(session.account, account);
const path = '/api/v1/wallet/registry-operations';
const { operationId, steps } = await request<{ operationId: string; steps: Step[] }>(path, {
  alias, namespace, publicKeyHex, signatureHex: proof.signatureHex,
}, session.token, state.idempotencyKey);
console.log(JSON.stringify({ operationId, agentAddress: proof.derivedAddress, publicKeyHex, namespace, alias }));

for (const initial of steps) {
  const stepPath = `${path}/${operationId}/steps/${initial.stepNumber}`;
  let step = initial;
  if (step.state === 'prepared') {
    const prepared = await request<Step & { signableJson?: string }>(`${stepPath}/prepare`, {}, session.token);
    step = prepared;
    if (step.state === 'prepared' && prepared.signableJson) {
      const signable = Transaction.fromJSONString(prepared.signableJson, Transaction.signableFromJSON);
      const expected = initial.stepNumber === 1 ? { index: 12801n, method: 'CIS-8.registerExternalKey' }
        : { index: 12802n, method: 'CIS-8004.register' };
      assert.ok(signable.version === 0 && signable.payload.type === AccountTransactionType.Update);
      assert.ok(AccountAddress.equals(signable.header.sender, sender));
      assert.ok(ContractAddress.equals(signable.payload.address, ContractAddress.create(expected.index, 0n)));
      assert.equal(signable.payload.receiveName.toString(), expected.method);
      assert.equal(signable.payload.amount.microCcdAmount, 0n);
      const params = await node.getBlockChainParameters();
      const maxFee = convertEnergyToMicroCcd(Transaction.getEnergyCost(signable), params).microCcdAmount;
      assert.ok(maxFee <= feeLimit, `Maximum fee ${maxFee} microCCD exceeds the configured limit`);
      const signed = await Transaction.sign(signable, signer);
      step = await request<Step>(`${stepPath}/submit`, { signedJson: Transaction.toJSONString(signed) }, session.token);
      console.log(JSON.stringify({ step: step.stepNumber, submitted: step.txHash }));
    }
  }
  for (let poll = 0; step.state === 'submitted' && poll < 15; poll++) {
    await delay(2500);
    try {
      step = await request<Step>(`${stepPath}/submit`, {}, session.token);
    } catch (error) {
      if (poll === 14 || !(error instanceof Error && error.message.includes('HTTP 503 TESTNET_NODE_UNAVAILABLE'))) throw error;
      console.warn('Concordium node temporarily unavailable. The saved transaction will be checked again.');
    }
  }
  if (step.state !== 'finalized_success') throw new Error(`Step ${step.stepNumber} is ${step.state}. Rerun with the same state file to reconcile it.`);
  console.log(JSON.stringify({
    step: step.stepNumber, finalized: step.txHash, finalizedBlock: step.finalizedBlock, ...step.receipt,
  }));
}
