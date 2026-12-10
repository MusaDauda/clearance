import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountAddress, CcdAmount, ConcordiumHdWallet, createCredentialPayload, getAccountAddress,
  getCredentialDeploymentTransactionHash, isRpcError, serializeCredentialDeploymentPayload, signCredentialTransaction,
  Transaction, TransactionExpiry, TransactionHash, TransactionKindString, TransactionSummaryType,
  type ArInfo, type IdentityObjectV1, type IpInfo, type Versioned,
} from '@concordium/web-sdk';
import { connectTestnet, finalizeOperatorStep, loadTestnetSigner, readSavedFile } from './lib/testnet-operator.js';

const [directory, action] = process.argv.slice(2);
assert.ok(directory && action === '--broadcast', 'Usage: deploy-testnet-seller.ts <private-seller-state-dir> --broadcast');
const stateDir = resolve(directory);
const { node, consensus } = await connectTestnet();
const seedAsHex = (await readFile(join(stateDir, 'wallet-seed.hex'), 'utf8')).trim();
assert.match(seedAsHex, /^[0-9a-f]{128}$/i);
const idObject = JSON.parse(await readFile(join(stateDir, 'identity-object.json'), 'utf8')) as Versioned<IdentityObjectV1>;
const providerResponse = await fetch('https://wallet-proxy.testnet.concordium.com/v1/ip_info', {
  redirect: 'error', signal: AbortSignal.timeout(15_000),
});
assert.equal(providerResponse.status, 200);
const providers = await providerResponse.json() as { ipInfo: IpInfo; arsInfos: Record<string, ArInfo> }[];
const provider = providers.find(item => item.ipInfo.ipIdentity === 0 && item.ipInfo.ipDescription.name === 'Test IDP (Personal)');
assert.ok(provider);
let onChainProvider: IpInfo | undefined;
for await (const item of node.getIdentityProviders(consensus.lastFinalizedBlock)) {
  if (item.ipIdentity === 0) {
    onChainProvider = item;
    break;
  }
}
assert.ok(onChainProvider && onChainProvider.ipVerifyKey === provider.ipInfo.ipVerifyKey &&
  onChainProvider.ipCdiVerifyKey === provider.ipInfo.ipCdiVerifyKey);
const net = 'Testnet';
const wallet = ConcordiumHdWallet.fromHex(seedAsHex, net);
const signingKey = wallet.getAccountSigningKey(0, 0, 0).toString('hex');

interface Submission {
  address: string; rawPayloadHex: string; txHash: string; expiryEpochSeconds: string;
}
const file = join(stateDir, 'credential-submission.json');
const saved = await readSavedFile(file);
let submission: Submission;
if (saved) {
  submission = JSON.parse(saved) as Submission;
} else {
  const globalContext = await node.getCryptographicParameters(consensus.lastFinalizedBlock);
  assert.ok(globalContext);
  const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 600_000));
  const payload = createCredentialPayload({
    ...provider, globalContext, idObject: idObject.value, revealedAttributes: [],
    seedAsHex, net, identityIndex: 0, credNumber: 0,
  }, expiry);
  const signature = await signCredentialTransaction(payload, signingKey);
  submission = {
    address: getAccountAddress(payload.unsignedCdi.credId).toString(),
    txHash: getCredentialDeploymentTransactionHash(payload, [signature]),
    rawPayloadHex: serializeCredentialDeploymentPayload([signature], payload).toString('hex'),
    expiryEpochSeconds: expiry.expiryEpochSeconds.toString(),
  };
  await writeFile(file, JSON.stringify(submission), { flag: 'wx', mode: 0o600, flush: true });
}
const seller = AccountAddress.fromBase58(submission.address);
const buyer = loadTestnetSigner(process.env.CLEARANCE_OPERATOR_ACCOUNT, process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX);
assert.ok(!AccountAddress.equals(seller, buyer.address), 'The settlement seller must be a separate account');
const hash = TransactionHash.fromHexString(submission.txHash);
const lookup = () => node.getBlockItemStatus(hash).catch((error: unknown) => {
  if (isRpcError(error) && error.code === 'NOT_FOUND') return undefined;
  throw error;
});
let status = await lookup();
if (!status) {
  const expiry = TransactionExpiry.fromEpochSeconds(BigInt(submission.expiryEpochSeconds));
  assert.ok(TransactionExpiry.toDate(expiry).getTime() > Date.now(), 'The saved credential deployment has expired');
  const sent = await node.sendCredentialDeploymentTransaction(Buffer.from(submission.rawPayloadHex, 'hex'), expiry);
  assert.equal(sent.toString(), submission.txHash);
}
for (let attempt = 0; status?.status !== 'finalized' && attempt < 18; attempt++) {
  await delay(2500);
  status = await lookup();
}
assert.ok(status?.status === 'finalized', `Resume credential deployment ${submission.txHash}`);
const { summary, blockHash } = status.outcome;
assert.ok(summary?.type === TransactionSummaryType.AccountCreation && AccountAddress.equals(summary.address, seller));
console.log(JSON.stringify({ seller: seller.toString(), credentialTxHash: submission.txHash, finalizedBlock: blockHash.toString() }));

const amount = CcdAmount.fromMicroCcd(250_000_000n);
const funding = await finalizeOperatorStep(node, {
  label: 'fund-testnet-seller', stateDir, sender: buyer, feeLimitMicroCcd: 10_000_000n, debitMicroCcd: amount.microCcdAmount,
  build: metadata => Transaction.transfer({ toAddress: seller, amount }).addMetadata(metadata).build(),
});
assert.equal(funding.summary.transactionType, TransactionKindString.Transfer);
const sellerInfo = await node.getAccountInfo(seller, funding.blockHash);
assert.ok(sellerInfo.accountAvailableBalance.microCcdAmount >= amount.microCcdAmount);
assert.equal(AccountAddress.toBase58(sellerInfo.accountAddress), submission.address);
const envPath = join(stateDir, 'signer.env');
const env = `CLEARANCE_SELLER_ACCOUNT=${submission.address}\nCLEARANCE_SELLER_SIGNING_KEY_HEX=${signingKey}\n`;
const savedEnv = await readSavedFile(envPath);
if (savedEnv) {
  assert.ok(savedEnv === env, 'The saved seller signer corresponds to a different account');
} else {
  await writeFile(envPath, env, { flag: 'wx', mode: 0o600, flush: true });
}
console.log(JSON.stringify({
  seller: seller.toString(), fundingTxHash: funding.txHash, fundedAtBlock: funding.blockHash.toString(),
  sellerAvailableMicroCcd: sellerInfo.accountAvailableBalance.microCcdAmount.toString(),
}));
