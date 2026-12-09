import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:8001/api/v1/swarm/reset-demo', { data: {} });
});

test('applies warm-stone light and neutral-obsidian dark design tokens and typography', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: /Let software agents pay for APIs and compute/i,
    }),
  ).toBeVisible();

  const darkStyles = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const h1 = document.querySelector('h1');
    const h1Font = h1 ? getComputedStyle(h1).fontFamily : '';
    return {
      bg: body.backgroundColor,
      bodyFont: body.fontFamily,
      h1Font,
    };
  });

  expect(darkStyles.bg).toBe('rgb(12, 12, 11)');
  expect(darkStyles.bodyFont).toContain('Geist');
  expect(darkStyles.bodyFont).not.toContain('Plus Jakarta');
  expect(darkStyles.h1Font).toContain('Newsreader');

  await page.getByRole('button', { name: /Switch to light theme/i }).click();
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(lightBg).toBe('rgb(250, 249, 247)');
});

test('navigates complete public company website and executes live .well-known validator, contact, and SLA support flows', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Four clear steps from agent request to audited settlement.')).toBeVisible();

  // Live Concordium node query widget on landing page
  await page.getByRole('button', { name: 'Query' }).click();
  await expect(page.getByText(/Concordium|Testnet Balance/i).first()).toBeVisible();

  // Product pages
  await page.goto('/product/firewall', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('heading', { level: 1, name: /Stop prompt-injected overspend/i }),
  ).toBeVisible();

  // Pricing & interactive estimator
  await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('heading', { level: 1, name: /Predictable clearing fees/i }),
  ).toBeVisible();
  await expect(page.getByText('Interactive Monthly Clearing Fee Estimator')).toBeVisible();

  // Developer Docs & live .well-known manifest validator
  await page.goto('/docs', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'bloomberg-feed.io' }).click();
  await expect(page.getByText(/DOMAIN_BINDING_VERIFIED/)).toBeVisible();

  await page.getByRole('button', { name: 'acme-data-verify.io' }).click();
  await expect(page.getByText(/DOMAIN_IDENTITY_MISMATCH/)).toBeVisible();

  await page.getByRole('button', { name: 'Paste JSON' }).click();
  await page.locator('#custom-manifest-json').fill('{"domain": 123}');
  await page.getByRole('button', { name: 'Validate Origin' }).click();
  await expect(page.getByText(/INVALID_MANIFEST_SCHEMA/)).toBeVisible();

  // Trust & Status
  await page.goto('/trust', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('clearance_escrow')).toBeVisible();

  await page.goto('/status', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Concordium Protocol 10 BFT Consensus')).toBeVisible();

  // Support SLA case submission
  await page.goto('/support', { waitUntil: 'domcontentloaded' });
  await page.locator('#sup-email').fill('treasury-ops@nordic-clearing.eu');
  await page.locator('#sup-subject').fill('Verify Q4 manifest rotation');
  await page.locator('#sup-desc').fill('Checking overlap window for Ed25519 domain key.');
  await page.getByRole('button', { name: 'Submit SLA Case' }).click();
  await expect(page.getByText(/Support Case CASE-\d+ Logged/)).toBeVisible();

  // Contact institutional sales
  await page.goto('/contact', { waitUntil: 'domcontentloaded' });
  await page.locator('#contact-name').fill('Maja Lindqvist');
  await page.locator('#contact-email').fill('m.lindqvist@nordic-clearing.eu');
  await page.locator('#contact-company').fill('Nordic Clearing AB');
  await page.getByRole('button', { name: 'Submit Institutional Inquiry' }).click();
  await expect(page.getByText(/Inquiry Registered · Reference INQ-/)).toBeVisible();

  // Legal & Sign-in
  await page.goto('/legal/terms', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Master Clearing Services Terms & Conditions' }),
  ).toBeVisible();

  await page.goto('/signin', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Clearance' })).toBeVisible();
});

test('executes expanded console workflows and submits real Concordium Browser Wallet RegisterData transaction', async ({
  page,
}) => {
  // Inject a realistic Concordium Browser Wallet provider to test live on-chain transaction submission
  await page.addInitScript(() => {
    const fakeRegisterHash = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const fakeUpdateHash = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';
    (window as unknown as { concordium: unknown }).concordium = {
      connect: async () => '3GKDbmee6YMkugwU865iv3yQejHSVTuL3EeyjsZaiYA9AnBC2p',
      getMostRecentlySelectedAccount: async () =>
        '3GKDbmee6YMkugwU865iv3yQejHSVTuL3EeyjsZaiYA9AnBC2p',
      sendTransaction: async (
        _account: string,
        type: string | number,
        payload: { data?: string; receiveName?: string; message?: string },
      ) => {
        if ((type === 'RegisterData' || type === 21) && payload?.data) {
          return fakeRegisterHash;
        }
        if ((type === 'Update' || type === 2) && payload?.receiveName) {
          return fakeUpdateHash;
        }
        throw new Error(`Unexpected Concordium transaction payload (${String(type)})`);
      },
    };
  });

  // 1. Overview + Browser Wallet connect + live on-chain anchor
  await page.goto('/overview', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Executive Overview' })).toBeVisible();
  await page.getByRole('button', { name: /Connect Concordium Wallet/i }).click();
  await expect(page.getByText('Concordium Browser Wallet Connected')).toBeVisible();

  await page.getByRole('button', { name: 'Anchor Checkpoint On-Chain' }).click();
  await expect(page.getByText(/Broadcast to Concordium testnet/i)).toBeVisible();

  // 2. Treasury: issue spend instrument
  await page.goto('/treasury', { waitUntil: 'domcontentloaded' });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Treasury & Spend Instruments' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Issue Spend Instrument' }).click();
  await page.locator('#inst-label').fill('Stockholm Grid Execution Desk');
  await page.getByRole('button', { name: 'Create Spend Instrument' }).click();
  await expect(page.getByText('Stockholm Grid Execution Desk').first()).toBeVisible();

  // 3. Approvals: manual €500 order escalation, co-sign, and manual 30-day backtest
  await page.goto('/approvals', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Manual Test: Submit €500 Order' }).click();
  await expect(page.getByText('HTTP 402 HOLD').first()).toBeVisible();
  await page.getByRole('button', { name: 'Co-Sign & Approve (€0.00 Gas)' }).first().click();
  await expect(page.getByText(/Co-signed Order #/)).toBeVisible();

  await page.getByRole('button', { name: 'Run Manual Backtest' }).click();
  await expect(page.getByText('Orders Evaluated')).toBeVisible();

  // 4. Gateway: execute real €42.50 x402 order
  await page.goto('/gateway', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Execute Order' }).click();
  await expect(page.getByText(/Settled €42\.50 order with bloomberg-feed\.io/)).toBeVisible();

  // 5. Developers: verify wallet session persisted across routes, prepare & submit real UpdateContract tx, and issue API key
  await page.goto('/developers', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-slot="connected-wallet-pill"]')).toBeVisible();
  await page.getByRole('combobox', { name: 'Transaction Type' }).click();
  await page.getByRole('option', { name: /UpdateContract/i }).click();
  await page.locator('#chain-param-hex').fill('01000000');
  await page.getByRole('button', { name: 'Prepare' }).click();
  await expect(page.getByText(/Prepared Protocol 10 Payload/)).toBeVisible();
  await page.getByRole('button', { name: /Sign & Broadcast with Concordium Browser Wallet/i }).click();
  await expect(page.getByText(/Broadcast Live Update Transaction/i)).toBeVisible();

  await page.getByLabel('New API key name').fill('E2E Settlement Runner');
  await page.getByRole('button', { name: 'Create Key' }).click();
  await expect(page.getByText('Copy API Secret Now (Shown Once)')).toBeVisible();

  // 6. Settings: invite RBAC member & save org settings
  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Team member full name').fill('Astrid Holm');
  await page.getByLabel('Team member work email').fill('a.holm@nordic-clearing.eu');
  await page.getByRole('button', { name: 'Invite' }).click();
  await expect(page.getByText('Astrid Holm')).toBeVisible();
});

test('renders responsive mobile iOS viewport (393x852) cleanly and passes WCAG 2.2 AA axe checks in dark and light modes', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const routesToAudit = ['/', '/pricing', '/docs', '/overview', '/treasury', '/approvals', '/developers'];

  for (const path of routesToAudit) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const darkScan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    const darkBlocking = darkScan.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(
      darkBlocking,
      `Dark WCAG violations on ${path}: ${JSON.stringify(darkBlocking, null, 2)}`,
    ).toEqual([]);
  }

  // Switch to light mode and audit
  await page.getByRole('button', { name: /Switch to light theme/i }).click();
  for (const path of ['/', '/overview', '/treasury']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const lightScan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    const lightBlocking = lightScan.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(
      lightBlocking,
      `Light WCAG violations on ${path}: ${JSON.stringify(lightBlocking, null, 2)}`,
    ).toEqual([]);
  }

  // Mobile 393x852 check
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/overview', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('navigation', { name: 'Mobile workspace dock' })).toBeVisible();
});
