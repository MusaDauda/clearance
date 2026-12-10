import { createPrivateKey, createPublicKey } from 'node:crypto';
import { AccountAddress, CcdAmount } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

async function verifyOperator() {
  const address = process.env.CLEARANCE_OPERATOR_ACCOUNT?.trim();
  const key = process.env.CLEARANCE_OPERATOR_SIGNING_KEY_HEX?.trim();
  if (!address || !key || !/^[a-f0-9]{64}$/i.test(key)) {
    throw new Error('Set CLEARANCE_OPERATOR_ACCOUNT and the 64-hex signing key in .env.testnet-operator.');
  }
  let account;
  try {
    account = AccountAddress.fromBase58(address);
  } catch {
    throw new Error('CLEARANCE_OPERATOR_ACCOUNT is not a valid Concordium address.');
  }

  // The browser wallet exports the raw 32-byte Ed25519 seed. PKCS#8 wraps it
  // for Node's key parser so we can derive the public verification key.
  const privateKey = createPrivateKey({
    key: Buffer.from(`302e020100300506032b657004220420${key}`, 'hex'),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' });
  const publicKeyHex = Buffer.from(publicKey.x, 'base64url').toString('hex');
  const client = new ConcordiumGRPCNodeClient(
    'grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 8000 },
  );
  const consensus = await client.getConsensusStatus();
  if (consensus.genesisBlock.toString() !== TESTNET_GENESIS) {
    throw new Error('The node genesis does not match Concordium Testnet.');
  }
  const info = await client.getAccountInfo(account, consensus.lastFinalizedBlock);
  const credential = info.accountCredentials[0]?.value.contents.credentialPublicKeys;
  if (info.accountThreshold !== 1 || credential?.threshold !== 1 ||
      credential.keys[0]?.verifyKey.toLowerCase() !== publicKeyHex) {
    throw new Error('The key cannot sign by itself as credential 0, key 0 for this account.');
  }
  const balanceMicroCcd = CcdAmount.toMicroCcd(info.accountAvailableBalance);
  if (balanceMicroCcd <= 0n) throw new Error('The verified account needs test CCD for fees.');
  console.log(JSON.stringify({ network: 'testnet', address, balanceMicroCcd: balanceMicroCcd.toString() }));
}

verifyOperator().then(
  () => process.exit(0),
  (error) => {
    console.error('Operator check failed.', error instanceof Error ? error.message : 'Unknown error.');
    process.exit(1);
  },
);
