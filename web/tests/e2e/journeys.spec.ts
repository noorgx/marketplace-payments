import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'local-demo-pass-1';   // seed-demo.ts test value, local stack only

async function signIn(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/');
}

test('a new seller opens a shop and onboards with Stripe', async ({ page }) => {
  const email = `maker${Date.now()}@e2e.test`;
  await page.goto('/login');
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL('/');

  await page.goto('/seller');
  await page.getByLabel('Shop name').fill('Kiln Works');
  await page.getByRole('button', { name: 'Create shop' }).click();
  await expect(page.getByText('Set up payouts to start selling')).toBeVisible();

  await page.getByRole('link', { name: 'Set up payouts with Stripe' }).click();
  await expect(page.getByRole('heading', { name: /Set up payouts for Kiln Works/ })).toBeVisible();   // Stripe-hosted page
  await page.getByRole('button', { name: 'Agree and submit' }).click();
  await expect(page).toHaveURL(/\/seller\?onboarded=1/);
  await expect(page.getByText('Set up payouts to start selling')).toBeHidden();
  await expect(page.getByText('active', { exact: true })).toBeVisible();
});

test('a buyer pays two makers in one checkout', async ({ page }) => {
  await signIn(page, 'buyer@demo.test');
  for (const title of ['Pour-over dripper', 'Walnut serving paddle']) {
    await page.locator('[data-slot=card]', { hasText: title }).getByRole('button', { name: 'Add' }).click();
  }
  await page.goto('/cart');
  await expect(page.getByText('2 makers, one payment')).toBeVisible();
  await page.getByRole('button', { name: 'Checkout' }).click();
  await expect(page.getByText('VAT (20%, collected by the marketplace)')).toBeVisible();   // Stripe Checkout (simulator)
  await page.getByRole('button', { name: /^Pay/ }).click();
  await expect(page).toHaveURL(/\/orders\/.+paid=1/);
  await expect(async () => {
    await page.reload();
    await expect(page.locator('[data-slot=card-title]').first()).toContainText('paid');
  }).toPass({ timeout: 15_000 });
  await expect(page.getByText('Clay Studio')).toBeVisible();
  await expect(page.getByText('Oak & Iron')).toBeVisible();
});

test('the seller ships, the buyer confirms, the seller is paid', async ({ page }) => {
  await signIn(page, 'oak@demo.test');
  await page.goto('/seller');
  const row = page.locator('tbody tr', { hasText: 'Walnut serving paddle' }).first();
  await row.getByRole('button', { name: 'Mark shipped' }).click();
  await page.getByLabel('Tracking number').fill('RM100200300GB');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Marked shipped.')).toBeVisible();

  await signIn(page, 'buyer@demo.test');
  await page.goto('/orders');
  await page.locator('tbody a').first().click();
  const oak = page.locator('[data-slot=card]', { hasText: 'Oak & Iron' });
  await oak.getByRole('button', { name: 'Confirm delivery' }).click();
  await expect(page.getByText('Thanks. The maker has been paid.')).toBeVisible();

  await signIn(page, 'oak@demo.test');
  await page.goto('/seller');
  await expect(page.locator('tbody tr', { hasText: 'Walnut serving paddle' }).first()).toContainText('paid out');
});

test('the seller refunds part of an order', async ({ page }) => {
  await signIn(page, 'clay@demo.test');
  await page.goto('/seller');
  const row = page.locator('tbody tr', { hasText: 'Pour-over dripper' }).first();
  await row.getByRole('button', { name: 'Refund' }).click();
  await page.getByLabel(/Amount/).fill('10.00');
  await page.getByLabel('Reason').fill('Small chip on the rim');
  await page.getByRole('dialog').getByRole('button', { name: 'Refund' }).click();
  await expect(page.getByText('Refunded.')).toBeVisible();
});

test('the admin sees a balanced ledger', async ({ page }) => {
  await signIn(page, 'ops@demo.test');
  await page.goto('/admin');
  await expect(page.getByText('Ledger check (must be 0)')).toBeVisible();
  await expect(page.locator('[data-slot=card]', { hasText: 'Ledger check' }).locator('[data-slot=card-title]')).toHaveText('£0.00');
});
