import assert from 'node:assert/strict';

const origin = new URL(process.argv[2]);
assert.ok(origin.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use HTTPS for public checks');
const txHash = 'b74c3fc5404cfb0fdbc65dc7cc5a0ff090dcc5e26cd2a2c90cc2b589c92fa4e3';

async function read(path, accept = 'application/json') {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(new URL(path, origin), {
      headers: { accept },
      signal: AbortSignal.timeout(45_000),
    });
    if ([502, 503, 504].includes(response.status) && attempt < 3) {
      await response.body?.cancel();
      console.warn(`${path} returned HTTP ${response.status} on attempt ${attempt}. Retrying.`);
      await new Promise(resolve => setTimeout(resolve, 2000));
      continue;
    }
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`);
    assert.ok(response.headers.get('content-type')?.includes(accept), `Unexpected content type at ${path}`);
    return response;
  }
}

const page = await (await read('/treasury', 'text/html')).text();
assert.match(page, /<div id="root">/);
const health = await (await read('/health/live')).json();
assert.equal(health.mode, 'testnet');
const ready = await (await read('/health/ready')).json();
assert.equal(ready.network, 'testnet');
assert.ok(ready.capabilities.includes('teurq-wallet'));
const receipt = await (await read(`/api/v1/chain/tx/${txHash}`)).json();
assert.equal(receipt.txHash, txHash);
assert.equal(receipt.status, 'finalized');
assert.equal(receipt.executionOutcome, 'success');
assert.equal(receipt.target, '<13358, 0>');
assert.ok(receipt.tokenEvents.some(event => event.eventType === 'Mint' && event.amount === '1000000'));
console.log(JSON.stringify({ origin: origin.origin, treasury: 'served', network: ready.network, finalizedMint: txHash }));
