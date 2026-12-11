import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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

if (process.argv.includes('--hosted')) {
  const manifest = JSON.parse(await readFile(new URL('../contracts/deploy/testnet-manifest.json', import.meta.url), 'utf8'));
  const data = await (await read('/api/v1/hosted/overview')).json();
  const faucet = await (await read('/api/v1/chain/teurq/faucet')).json();
  const failures = [];
  function check(ok, label) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
    if (!ok) failures.push(label);
  }
  check(data.network === 'concordium-testnet' && data.chain.live, 'Concordium Testnet connection');
  check(faucet.authenticatedOperations, 'Authenticated wallet operations');
  check(data.hostedExecutionEnabled, 'Hosted settlement signers and module references');
  check(Boolean(data.sponsorAccount), 'Transaction sponsor configured');
  for (const [field, instance] of Object.entries({
    swarm: manifest.settlementInstances.swarmRegistry,
    escrow: manifest.settlementInstances.escrow,
    teurq: manifest.contracts.cis2Teurq,
    cis8004: manifest.contracts.cis8004,
  })) {
    const expected = `${instance.index},${instance.subindex}`;
    check(data.contracts[field] === expected, `${field} expected ${expected}, served ${data.contracts[field]}`);
  }
  for (const agent of manifest.verifiedAgentRegistrations) {
    const served = data.agents.find(row => row.alias === agent.alias);
    check(served?.revoked === false && served.publicKeyHex === agent.publicKeyHex, `${agent.alias} registered key available`);
    const badge = await (await read('/api/v1/chain/tx/' + agent.cis8004.txHash)).json();
    check(badge.status === 'finalized' && badge.executionOutcome === 'success' && badge.tokenEvents.some(
      event => event.eventType === 'Mint' && event.tokenId === agent.cis8004.tokenIdHex && event.owner === agent.owner &&
        event.contract === `<${manifest.contracts.cis8004.index}, ${manifest.contracts.cis8004.subindex}>`,
    ), `${agent.alias} finalized badge mint`);
  }
  if (!data.dossierSignerEnabled) console.warn('Signed dossier export unavailable');
  if (failures.length) process.exitCode = 1;
}
