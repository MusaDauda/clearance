import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import { ConcordiumLiveBridge } from '../src/chain/concordium-live.js';
import { signCis8WithEvmKey, signCis8WithSolanaKey } from '../src/crypto/cis8.js';

const principalAccount = process.argv[2];
if (!principalAccount) throw new Error('Pass a Concordium Testnet account address');
const bridge = new ConcordiumLiveBridge({
  host: 'grpc.testnet.concordium.com', port: 20000, network: 'testnet', timeoutMs: 15000,
});
const genesisHashHex = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const cis8Contract = { index: 12801n, subindex: 0n };
const registry = bridge.agentRegistry({
  genesisHash: genesisHashHex,
  cis8: { index: cis8Contract.index, moduleReference: '3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd' },
  cis8004: { index: 12802n, moduleReference: '0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb' },
});
const common = { principalAccount, cis8Contract, genesisHashHex };
const base = 'eip155:84532';
const solana = 'solana:devnet';
const evmProof = await signCis8WithEvmKey(`0x${randomBytes(32).toString('hex')}`, { ...common, namespace: base });
const solanaProof = signCis8WithSolanaKey(nacl.sign.keyPair().secretKey, { ...common, namespace: solana });
for (const [namespace, publicKeyHex, signatureHex] of [
  [base, evmProof.publicKeyCompressedHex, evmProof.signatureHex.slice(2)],
  [solana, solanaProof.publicKeyHex, solanaProof.signatureHex],
] as const) {
  const key = { namespace, publicKeyHex };
  const registration = await registry.prepareKeyRegistration(principalAccount, key, signatureHex);
  await registry.prepareBadgeRegistration(key);
  console.log(JSON.stringify({ namespace, result: 'success', block: registration.preflightBlock }));
}
