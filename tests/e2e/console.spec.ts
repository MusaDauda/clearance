import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ConsoleMessage } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

interface RouteCheck {
  path: string;
  heading: string;
  marker: string;
  screenshot: string;
}

const ROUTES: ReadonlyArray<RouteCheck> = [
  {
    path: '/onboarding',
    heading: 'Onboarding',
    marker: 'Mint 10,000.00 tEURQ',
    screenshot: 'onboarding.png',
  },
  {
    path: '/command',
    heading: 'Command Center',
    marker: 'Slash-Command Swarm Composer',
    screenshot: 'command.png',
  },
  {
    path: '/escrow',
    heading: 'Escrow Vault',
    marker: 'Commit-Reveal Safe-Deposit Escrow Vault',
    screenshot: 'escrow.png',
  },
  {
    path: '/reputation',
    heading: 'Reputation',
    marker: 'Two-Tier Verified Merchant Reputation Ledger',
    screenshot: 'reputation.png',
  },
  {
    path: '/red-team',
    heading: 'Red-Team Arena',
    marker: 'Diagnostic Firewall Trace',
    screenshot: 'red-team.png',
  },
  {
    path: '/compliance',
    heading: 'Article 12 Dossier',
    marker: 'EU AI Act Article 12 Regulator Dossier',
    screenshot: 'compliance.png',
  },
];

const OP_STATES: ReadonlyArray<{ label: string; slot: string }> = [
  { label: 'State: Loading', slot: 'op-state-loading' },
  { label: 'State: Empty', slot: 'op-state-empty' },
  { label: 'State: Partial (Failover)', slot: 'op-state-partial' },
  { label: 'State: Stale Hash', slot: 'op-state-stale' },
  { label: 'State: Awaiting Finality', slot: 'op-state-unknown' },
  { label: 'State: Error', slot: 'op-state-error' },
  { label: 'State: Conflict (409)', slot: 'op-state-conflict' },
  { label: 'State: Forbidden (403)', slot: 'op-state-forbidden' },
];

const AXE_ROUTES: ReadonlyArray<{ path: string; heading: string; marker: string }> = [
  { path: '/command', heading: 'Command Center', marker: 'Slash-Command Swarm Composer' },
  { path: '/onboarding', heading: 'Onboarding', marker: 'Mint 10,000.00 tEURQ' },
  { path: '/escrow', heading: 'Escrow Vault', marker: 'Commit-Reveal Safe-Deposit Escrow Vault' },
  { path: '/compliance', heading: 'Article 12 Dossier', marker: 'EU AI Act Article 12 Regulator Dossier' },
];

function isExternalFontHost(url: string): boolean {
  return (
    url.startsWith('https://fonts.googleapis.com') ||
    url.startsWith('https://fonts.gstatic.com')
  );
}

function isOfflineFontCdnError(msg: ConsoleMessage, failedFontUrls: ReadonlySet<string>): boolean {
  const url = msg.location().url;
  const text = msg.text();
  const isFontResource =
    isExternalFontHost(url) ||
    failedFontUrls.has(url) ||
    text.includes('fonts.googleapis.com') ||
    text.includes('fonts.gstatic.com');

  if (!isFontResource) {
    return false;
  }

  return /Failed to load resource|net::ERR_|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_TIMED_OUT/i.test(
    text,
  );
}

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:8001/api/v1/swarm/reset-demo', { data: {} });
});

test('renders all six workspace routes without console or page errors', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });

  const screenshotDir = process.env.CAPTURE_SCREENSHOT_DIR?.trim();
  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
  }

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedFontUrls = new Set<string>();

  page.on('requestfailed', (req) => {
    const url = req.url();
    if (isExternalFontHost(url)) {
      failedFontUrls.add(url);
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isOfflineFontCdnError(msg, failedFontUrls)) {
      consoleErrors.push(`${msg.text()} (${msg.location().url || 'inline'})`);
    }
  });

  for (const route of ROUTES) {
    await page.goto(route.path, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
    await expect(page.getByText(route.marker)).toBeVisible();

    if (route.path === '/command') {
      await expect(page.getByText('@sub-agent-base-01').first()).toBeVisible();
    } else if (route.path === '/compliance') {
      await expect(page.locator('tbody tr').first()).toBeVisible();
    } else if (route.path === '/escrow') {
      await expect(page.getByText(/Locked in Vault/i).first()).toBeVisible();
    } else if (route.path === '/reputation') {
      await expect(
        page.getByRole('button', { name: /Simulate 2,000-Agent/i }),
      ).toBeVisible();
    }

    if (screenshotDir) {
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await page.evaluate(async () => {
        await Promise.race([
          document.fonts.ready,
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      });
      await page.screenshot({
        path: path.join(screenshotDir, route.screenshot),
        fullPage: false,
      });
    }
  }

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('renders all eight non-live operational UI states and recovers to live', async ({ page }) => {
  await page.goto('/command', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Command Center' })).toBeVisible();
  const trigger = page.getByRole('combobox', { name: 'Operational UI state preview' });

  for (const state of OP_STATES) {
    await trigger.click();
    await page.getByRole('option', { name: state.label }).click();
    await expect(page.locator(`[data-slot="${state.slot}"]`)).toBeVisible();
  }

  await trigger.click();
  await page.getByRole('option', { name: 'State: Live' }).click();
  await expect(page.getByText('Slash-Command Swarm Composer')).toBeVisible();
});

test('opens and closes emergency kill switch dialog, sub-agent policy drawer, and HTTP 402 consent drawer', async ({
  page,
}) => {
  await page.goto('/command', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Slash-Command Swarm Composer')).toBeVisible();

  await page.locator('[data-slot="kill-switch-trigger"]').click();
  await expect(page.getByRole('heading', { name: 'Revoke Entire Sub-Agent Swarm' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Revoke Entire Sub-Agent Swarm' })).toBeHidden();

  const agentRow = page.locator('tbody tr', { hasText: '@sub-agent-base-01' }).first();
  await expect(agentRow).toBeVisible();
  const inspectButton = agentRow.getByRole('button', { name: /Inspect|@sub-agent-base-01/i }).first();
  if ((await inspectButton.count()) > 0) {
    await inspectButton.click();
  } else {
    await agentRow.click();
  }

  const drawer = page.locator('[data-slot="drawer-popup"]');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('@sub-agent-base-01').first()).toBeVisible();
  const drawerCancel = drawer.getByRole('button', { name: /Cancel|Close/i }).first();
  if ((await drawerCancel.count()) > 0) {
    await drawerCancel.click();
  } else {
    await page.keyboard.press('Escape');
  }
  await expect(drawer).toBeHidden();

  await page.getByRole('button', { name: '€500 Co-Sign Required' }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Human Principal Approval Required')).toBeVisible();

  const reviewerNote = drawer.locator('#consent-reviewer-note');
  if (await reviewerNote.isVisible()) {
    await reviewerNote.fill('Approved quarterly market data feed purchase under dual control.');
  }

  await drawer.getByRole('button', { name: 'Co-Sign & Approve (€0.00 Gas)' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText(/Co-signed & settled Order #/)).toBeVisible();
});

test('delegates a cross-chain sub-agent with a signed CIS-8 keypair on command center', async ({
  page,
}) => {
  await page.goto('/command', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Slash-Command Swarm Composer')).toBeVisible();

  await page.getByRole('button', { name: /\+\s*Delegate Sub-Agent/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole('heading', { name: 'Delegate Cross-Chain Sub-Agent' }),
  ).toBeVisible();

  const handleInput = dialog.locator('#delegate-handle');
  await handleInput.fill('sub-agent-base-e2e');

  const generateButton = dialog.getByRole('button', { name: 'Generate Key' });
  await expect(generateButton).toBeVisible();
  await generateButton.click();

  await expect(dialog.getByText('Signed CIS-8/v1/canonical')).toBeVisible();
  await expect(dialog.getByText('1. CIS-8 External Key')).toBeVisible();

  const submitButton = dialog.getByRole('button', { name: /Delegate Sub-Agent/i });
  await expect(submitButton).toBeEnabled();
  await submitButton.click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText('@sub-agent-base-e2e').first()).toBeVisible();
});

test('executes live red-team attack and reports blocked zero-loss trace', async ({ page }) => {
  await page.goto('/red-team', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Diagnostic Firewall Trace')).toBeVisible();
  await page.getByRole('button', { name: 'Fire Attack' }).click();
  await expect(page.getByText(/ATTACK BLOCKED/)).toBeVisible();
  await expect(page.getByText(/€0\.00 tEURQ/).first()).toBeVisible();
  await expect(page.locator('[data-slot="red-team-log"]')).toBeVisible();
});

test('opens forensic audit event drawer on compliance route', async ({ page }) => {
  await page.goto('/compliance', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('EU AI Act Article 12 Regulator Dossier')).toBeVisible();

  const firstEventRow = page.locator('tbody tr').first();
  await expect(firstEventRow).toBeVisible();
  await firstEventRow.click();

  const drawer = page.locator('[data-slot="drawer-popup"]');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/).first()).toBeVisible();
  await expect(drawer.locator('pre').first()).toBeVisible();

  const closeButton = drawer.getByRole('button', { name: /Close|Cancel/i }).first();
  if ((await closeButton.count()) > 0) {
    await closeButton.click();
  } else {
    await page.keyboard.press('Escape');
  }
  await expect(drawer).toBeHidden();
});

test('passes WCAG 2.2 AA axe checks with zero critical or serious violations', async ({ page }) => {
  for (const route of AXE_ROUTES) {
    await page.goto(route.path, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
    await expect(page.getByText(route.marker)).toBeVisible();

    const scan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    const blocking = scan.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(
      blocking,
      `WCAG violations on ${route.path}: ${JSON.stringify(blocking, null, 2)}`,
    ).toEqual([]);
  }
});
