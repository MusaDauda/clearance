import { ConcordiumLiveBridge } from '../src/chain/concordium-live.js';

const txHash = process.argv[2];
if (!txHash || !/^(?:0x)?[0-9a-fA-F]{64}$/.test(txHash)) {
  console.error('Usage: pnpm --filter @clearance/sdk exec tsx scripts/lookup-testnet-transaction.ts <64-character-transaction-hash>');
  process.exitCode = 2;
} else {
  const bridge = new ConcordiumLiveBridge({
    host: process.env.CONCORDIUM_GRPC_HOST ?? 'grpc.testnet.concordium.com',
    port: Number(process.env.CONCORDIUM_GRPC_PORT ?? '20000'),
    network: 'testnet',
    timeoutMs: Number(process.env.CONCORDIUM_GRPC_TIMEOUT_MS ?? '15000'),
  });

  try {
    const result = await bridge.lookupTransaction(txHash);
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'not_found') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Transaction lookup failed';
    console.error(message);
    process.exitCode = 1;
  }
}
