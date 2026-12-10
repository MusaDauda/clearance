import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { encodeBase58 } from '../src/crypto/cis8.js';
import { computeIso17442Mod97, CorporateLeiIssuer, type SignedCorporateLeiCredential } from '../src/lei/issuer.js';

const [directory] = process.argv.slice(2);
const principalAccount = process.env.CLEARANCE_OPERATOR_ACCOUNT?.trim();
assert.ok(directory && principalAccount, 'Supply a private state directory and the Testnet operator account');
const sender = AccountAddress.fromBase58(principalAccount);
const stateDir = resolve(directory);
const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 15_000 });
const { genesisBlock, lastFinalizedBlock } = await node.getConsensusStatus();
assert.equal(genesisBlock.toString(), '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796');
assert.equal((await node.getAccountInfo(sender, lastFinalizedBlock)).accountAddress.toString(), principalAccount);

async function loadOrCreate(path: string, create: () => string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    const value = create();
    await writeFile(path, value, { flag: 'wx', mode: 0o600, flush: true });
    return value;
  }
}

function generatePrivateKeyPem() {
  return generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
}

function rawPublicKey(privateKeyPem: string) {
  const privateKey = createPrivateKey(privateKeyPem);
  assert.equal(privateKey.asymmetricKeyType, 'ed25519');
  return createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
}

await mkdir(stateDir, { recursive: true });
const privateKeyPem = await loadOrCreate(join(stateDir, 'test-lei-issuer.pem'), generatePrivateKeyPem);
const publicKey = rawPublicKey(privateKeyPem);
const issuerDid = `did:key:z${encodeBase58(Buffer.concat([Buffer.from([0xed, 0x01]), publicKey]))}`;
const issuer = new CorporateLeiIssuer({ privateKeyPem, publicKeyHex: publicKey.toString('hex'), issuerDid, network: 'testnet' });

// This synthetic identifier is used for the local Testnet organization only.
const leiPrefix = 'CLEARANCETESTNET00';
const corporateLei = leiPrefix + String(98 - computeIso17442Mod97(leiPrefix + '00')).padStart(2, '0');
const credentialPath = join(stateDir, 'operator-test-lei.json');
const credential = JSON.parse(await loadOrCreate(credentialPath, () => JSON.stringify(issuer.issueCredential({
  principalAccount, corporateLei, entityName: 'Clearance Testnet Demo', jurisdiction: 'GB', strictChecksum: true,
})))) as SignedCorporateLeiCredential;
const result = issuer.verifyCredential(credential);
assert.ok(result.valid && credential.issuer === issuerDid && credential.credentialSubject.principalAccount === principalAccount
  && credential.credentialSubject.id === `did:ccd:testnet:acc:${principalAccount}`
  && credential.credentialSubject.corporateLei === corporateLei
  && Date.parse(credential.issuanceDate) <= Date.now() && Date.parse(credential.expirationDate) > Date.now(),
  'The saved Testnet credential must be valid, unexpired, and bound to the configured operator');

const verifierKey = await loadOrCreate(join(stateDir, 'test-reputation-verifier.pem'), generatePrivateKeyPem);
console.log(JSON.stringify({
  issuerType: 'clearance-test-issuer', issuer: issuerDid, principalAccount,
  credentialDigest: result.recomputedSha256Hex, expiresAt: credential.expirationDate,
  nullifierVerifierPublicKeyHex: rawPublicKey(verifierKey).toString('hex'),
  verifiedAccountAtBlock: lastFinalizedBlock.toString(),
}));
