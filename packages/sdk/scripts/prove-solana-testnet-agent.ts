import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { encodeBase58 } from '../src/crypto/cis8.js';
import { readSavedFile } from './lib/testnet-operator.js';
import { readSettlementManifest } from './lib/testnet-settlement.js';

const [directory, agentStateFile, action] = process.argv.slice(2);
assert.ok(directory && agentStateFile && action === '--broadcast',
  'Usage: prove-solana-testnet-agent.ts <private-state-dir> <solana-agent-state-file> --broadcast');
const stateDir = resolve(directory);
const manifest = await readSettlementManifest();
const pin = manifest.verifiedAgentRegistrations.find(item => item.namespace === 'solana:devnet');
assert.ok(pin);
const state = JSON.parse(await readFile(agentStateFile, 'utf8')) as { agentSeed: string; account: string };
assert.match(state.agentSeed, /^[0-9a-f]{64}$/);
assert.equal(state.account, pin.owner);
const agent = Keypair.fromSeed(Buffer.from(state.agentSeed, 'hex'));
assert.equal(agent.publicKey.toBuffer().toString('hex'), pin.publicKeyHex);
const sponsorSecret = process.env.CLEARANCE_SOLANA_TEST_SPONSOR_KEY_BASE64;
const sponsorAddress = process.env.CLEARANCE_SOLANA_TEST_SPONSOR_ADDRESS;
assert.ok(sponsorSecret && sponsorAddress && /^[a-zA-Z0-9+/]+={0,2}$/.test(sponsorSecret));
const sponsorBytes = Buffer.from(sponsorSecret, 'base64');
assert.ok(sponsorBytes.length === 32 || sponsorBytes.length === 64);
const sponsor = sponsorBytes.length === 32 ? Keypair.fromSeed(sponsorBytes) : Keypair.fromSecretKey(sponsorBytes);
assert.ok(sponsor.publicKey.equals(new PublicKey(sponsorAddress)) && !sponsor.publicKey.equals(agent.publicKey));

const run = JSON.parse(await readFile(join(stateDir, 'settlement-smoke.json'), 'utf8')) as { buyer: string; orderIds: string[] };
const orderId = run.orderIds[1];
assert.equal(run.buyer, pin.owner);
assert.ok(orderId && /^\d+$/.test(orderId));
const badge = `${manifest.contracts.cis8004.index}:${manifest.contracts.cis8004.subindex}:${pin.cis8004.tokenIdHex}`;
const connection = new Connection('https://api.devnet.solana.com', 'finalized');
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
assert.equal(await connection.getGenesisHash(), genesis);
const memo = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const payload = Buffer.from(`Clearance|${badge}|${orderId}`);
const path = join(stateDir, 'solana-agent-proof.signed.json');
const saved = await readSavedFile(path);
let signed: { rawBase64: string; lastValidBlockHeight: number };
if (saved) {
  signed = JSON.parse(saved) as typeof signed;
} else {
  const latest = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({ feePayer: sponsor.publicKey, ...latest }).add(new TransactionInstruction({
    programId: memo, keys: [{ pubkey: agent.publicKey, isSigner: true, isWritable: false }], data: payload,
  }));
  const fee = (await connection.getFeeForMessage(transaction.compileMessage(), 'confirmed')).value;
  assert.ok(fee !== null && fee <= 20_000 && await connection.getBalance(sponsor.publicKey, 'confirmed') >= fee,
    'Solana Devnet fee or sponsor balance check failed');
  transaction.sign(sponsor, agent);
  signed = { rawBase64: transaction.serialize().toString('base64'), lastValidBlockHeight: latest.lastValidBlockHeight };
  await writeFile(path, JSON.stringify(signed), { flag: 'wx', mode: 0o600, flush: true });
}
const raw = Buffer.from(signed.rawBase64, 'base64');
const transaction = Transaction.from(raw);
const [instruction] = transaction.instructions;
assert.ok(transaction.feePayer?.equals(sponsor.publicKey) && transaction.verifySignatures() && transaction.signature);
assert.ok(transaction.instructions.length === 1 && instruction?.programId.equals(memo) && instruction.data.equals(payload));
assert.ok(instruction.keys.length === 1 && instruction.keys[0]?.pubkey.equals(agent.publicKey) && instruction.keys[0].isSigner);
const signature = encodeBase58(transaction.signature);
const lookup = async () => (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
let status = await lookup();
if (!status) {
  assert.ok(await connection.getBlockHeight('confirmed') <= signed.lastValidBlockHeight, 'Saved Devnet transaction expired');
  assert.equal(await connection.sendRawTransaction(raw, { preflightCommitment: 'confirmed', maxRetries: 2 }), signature);
}
for (let attempt = 0; status?.confirmationStatus !== 'finalized' && attempt < 30; attempt++) {
  await delay(2500);
  status = await lookup();
}
assert.ok(status?.confirmationStatus === 'finalized' && !status.err, `Check saved Solana Devnet receipt ${signature}`);
const receipt = await connection.getTransaction(signature, { commitment: 'finalized' });
assert.ok(receipt?.meta && !receipt.meta.err && receipt.meta.fee <= 20_000);
const signers = receipt.transaction.message.accountKeys.slice(0, receipt.transaction.message.header.numRequiredSignatures);
assert.ok(signers[0]?.equals(sponsor.publicKey) && signers.some(key => key.equals(agent.publicKey)));
assert.ok(receipt.meta.logMessages?.some(log => log.includes(`Signed by ${agent.publicKey.toBase58()}`)));
console.log(JSON.stringify({
  network: 'solana:devnet', genesis, agent: agent.publicKey.toBase58(), feePayer: sponsor.publicKey.toBase58(),
  badge, orderId, signature, slot: receipt.slot, feeLamports: receipt.meta.fee,
}));
