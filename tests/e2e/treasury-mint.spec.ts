import { expect, test } from '@playwright/test';

test('public Testnet Overview loads chain data when sandbox telemetry is unavailable', async ({ page }) => {
  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok', mode: 'testnet' } }));
  await page.route('**/api/v1/telemetry*', route => route.fulfill({
    status: 404,
    json: { code: 'TESTNET_ROUTE_UNAVAILABLE' },
  }));
  await page.route('**/api/v1/chain/consensus', route => route.fulfill({ json: {
    live: true, lastFinalizedBlockHeight: 123456, lastFinalizedBlock: 'a'.repeat(64),
  } }));

  await page.goto('/overview');
  await expect(page.getByText('#123,456')).toBeVisible();
  await expect(page.getByText('Wallet tEURQ balance')).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
});

test('Treasury sends a typed update and reports success after finality', async ({ page }) => {
  const address = '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY';
  const txHash = 'aa'.repeat(32);
  let finalized = false;
  let checks = 0;
  await page.addInitScript(({ address, txHash }) => {
    const storage = sessionStorage;
    storage.setItem('clearance.wallet.address', address);
    (window as unknown as { concordium: unknown }).concordium = {
      connect: async () => address,
      sendTransaction: async (
        sender: string,
        type: number,
        payload: { address: { index: bigint }; receiveName: { toString(): string }; maxContractExecutionEnergy: { value: bigint }; message?: unknown },
        params: { amount: number },
        schema: string,
      ) => {
        if (sender !== address || type !== 2 || payload.address.index !== 13358n ||
          payload.receiveName.toString() !== 'clearance_cis2_teurq.faucet_mint' ||
          payload.maxContractExecutionEnergy.value !== 3000n || payload.message !== undefined ||
          params.amount !== 1_000_000 || schema !== 'test-schema') {
          throw new Error('Unexpected wallet update');
        }
        return txHash;
      },
    };
  }, { address, txHash });
  await page.route('**/api/v1/chain/teurq/faucet', (route) =>
    route.fulfill({ json: { enabled: true, contractIndex: '13358' } }));
  await page.route(`**/api/v1/chain/teurq/faucet/${address}`, (route) =>
    route.fulfill({ json: {
      contractIndex: '13358', receiveName: 'clearance_cis2_teurq.faucet_mint',
      maxEnergy: '3000', amountMinor: '1000000', schema: 'test-schema',
    } }));
  await page.route(`**/api/v1/chain/teurq/${address}`, (route) =>
    route.fulfill({ json: { balanceMinor: finalized ? '10002000000' : '10001000000' } }));
  await page.route(`**/api/v1/chain/teurq/mint/${txHash}?*`, async (route) => {
    if (++checks === 1) {
      return route.fulfill({ status: 409, json: { code: 'MINT_AWAITING_FINALITY' } });
    }
    finalized = true;
    await route.fulfill({ json: {
      txHash, mintedMinor: '1000000', userGasMicroCcd: '11063577',
      ccdscanUrl: `https://testnet.ccdscan.io/?dhash=${txHash}`,
    } });
  });

  await page.goto('/treasury');
  await expect(page.getByText(/10,001.00 tEURQ/)).toBeVisible();
  await page.getByRole('button', { name: 'Testnet Top-Up (+1 tEURQ)' }).click();
  await expect(page.getByText(/Waiting for Testnet finality/)).toBeVisible();
  await expect(page.getByText(/Minted 1 tEURQ on Concordium Testnet/)).toBeVisible();
  await expect(page.getByRole('link', { name: /View receipt/ })).toBeVisible();
  await expect(page.getByText(/10,002.00 tEURQ/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('row', { name: /Clearance Testnet faucet.*Finalized/ })).toBeVisible();
  await expect(page.getByText(/10,002.00 tEURQ/)).toBeVisible();
});

test('Treasury resumes an authenticated mint without submitting it twice', async ({ page }) => {
  const address = '3BA2fsHsRn1Yn7y4eL44Dw97XuZWEZKBohDfRUxabf8nLRQzbY';
  const txHash = 'bb'.repeat(32);
  const operationId = '41c3ab04-2a64-4d40-8427-84cb49545400';
  let submissions = 0;
  let attempts = 0;
  await page.exposeFunction('recordMintSubmission', () => { submissions++; });
  await page.addInitScript(({ address, txHash }) => {
    sessionStorage.setItem('clearance.wallet.address', address);
    (window as any).concordium = {
      connect: async () => address,
      signMessage: async () => ({ 0: { 0: 'a'.repeat(128) } }),
      sendTransaction: async () => { await (window as any).recordMintSubmission(); return txHash; },
    };
  }, { address, txHash });
  await page.route('**/api/v1/chain/teurq/faucet', route => route.fulfill({ json: { enabled: true, contractIndex: '13358', authenticatedOperations: true } }));
  await page.route(`**/api/v1/chain/teurq/${address}`, route => route.fulfill({ json: { balanceMinor: '10002000000' } }));
  await page.route('**/api/v1/wallet/challenge', route => route.fulfill({ json: { challengeId: operationId, message: 'test challenge' } }));
  await page.route('**/api/v1/wallet/session', route => route.fulfill({ json: { account: address, token: 'a'.repeat(64) } }));
  await page.route('**/api/v1/wallet/teurq-intents', route => route.fulfill({ json: {
    operationId, contractIndex: '13358', receiveName: 'clearance_cis2_teurq.faucet_mint',
    maxEnergy: '3000', amountMinor: '1000000', schema: 'test-schema',
  } }));
  await page.route('**/api/v1/chain/record-wallet-tx', route => {
    expect(route.request().postDataJSON()).toEqual({ operationId, txHash });
    if (++attempts === 1) return route.fulfill({ status: 503, json: { message: 'Node unavailable' } });
    return route.fulfill({ json: { txHash, mintedMinor: '1000000', userGasMicroCcd: '1000000', ccdscanUrl: 'https://testnet.ccdscan.io/' } });
  });
  await page.goto('/treasury');
  const topUp = page.getByRole('button', { name: 'Testnet Top-Up (+1 tEURQ)' });
  await topUp.click();
  await expect(page.getByText('Node unavailable')).toBeVisible();
  await page.reload();
  await topUp.click();
  await expect(page.getByText(/Minted 1 tEURQ on Concordium Testnet/)).toBeVisible();
  expect(submissions).toBe(1);
  expect(attempts).toBe(2);
});
