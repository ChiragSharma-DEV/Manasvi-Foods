import fs from 'node:fs';
import path from 'node:path';
import { expect, Page, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'e2e/screenshots');

async function placeStudentOrder(page: Page, studentName: string, dishName = 'Masala Dosa'): Promise<string> {
  await page.goto('/');
  await expect(page.getByRole('banner').getByText('Manasvi Foods')).toBeVisible();

  const card = page.locator('.menu-card', { hasText: dishName });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: /\+ Add/i }).click();
  await page.getByRole('button', { name: /View Cart & Pay/i }).click();

  await page.getByPlaceholder('e.g. Aarav Sharma').fill(studentName);
  await page.getByRole('button', { name: /Proceed to Pay/i }).click();
  await page.getByRole('button', { name: /Simulate UPI Payment Success/i }).click();

  await expect(page.getByText('STUDENT COPY (COLLECT COUPON)')).toBeVisible();
  const tokenLabel = (await page.locator('.token-number').innerText()).trim();
  expect(tokenLabel).toMatch(/^#\d+$/);
  return tokenLabel;
}

async function loginAsStaff(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Staff Counter' }).click();
  const dashboard = page.getByText('Counter Dashboard');
  if (await dashboard.isVisible()) return;
  await page.getByPlaceholder('staff, manager, or admin').fill('staff');
  await page.locator('input[type="password"]').fill('canteen-staff-123');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(dashboard).toBeVisible();
}

test.describe('Manasvi Foods Browser E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('student order: browse menu, checkout, mock payment, and receive token QR', async ({ page }) => {
    const failedImageRequests: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/images/') && res.status() >= 400) {
        failedImageRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/');
    await expect(page.getByRole('banner').getByText('Manasvi Foods')).toBeVisible();
    await expect(page.locator('.menu-card', { hasText: 'Masala Dosa' })).toBeVisible();
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll('.menu-card img')) as HTMLImageElement[];
      await Promise.all(
        imgs.map(
          (img) =>
            new Promise<void>((resolve) => {
              if (img.complete) {
                img.decode().catch(() => {}).finally(resolve);
                return;
              }
              img.addEventListener('load', () => {
                img.decode().catch(() => {}).finally(resolve);
              }, { once: true });
              img.addEventListener('error', () => resolve(), { once: true });
            })
        )
      );
    });
    const imgStates = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.menu-card img')).map((el) => {
        const img = el as HTMLImageElement;
        return { alt: img.alt, complete: img.complete, naturalWidth: img.naturalWidth };
      })
    );
    expect(failedImageRequests).toEqual([]);
    expect(imgStates.length).toBeGreaterThan(0);
    for (const st of imgStates) {
      expect(st.complete, `${st.alt} should be complete`).toBe(true);
      expect(st.naturalWidth, `${st.alt} should have non-zero width`).toBeGreaterThan(0);
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-student-menu.png'), fullPage: true });

    const tokenLabel = await placeStudentOrder(page, 'Aarav Mehta', 'Masala Dosa');
    expect(tokenLabel).toMatch(/^#\d+$/);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-student-token-qr.png'), fullPage: true });
  });

  test('display board: shows active tokens live under Now Preparing', async ({ page }) => {
    const tokenLabel = await placeStudentOrder(page, 'Display Student', 'Masala Dosa');

    await page.getByRole('button', { name: 'TV Board' }).click();
    await expect(page.getByText('Now Preparing')).toBeVisible();
    await expect(page.getByText(tokenLabel).first()).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-tv-display-board.png'), fullPage: true });
  });

  test('staff kanban: authenticates and transitions order PAID -> PREPARING -> READY -> COLLECTED', async ({
    page,
  }) => {
    const tokenLabel = await placeStudentOrder(page, 'Kanban Student', 'Masala Dosa');

    await loginAsStaff(page);
    const tokenCard = page.locator('.kanban-col .card', { hasText: `Token ${tokenLabel}` });
    await expect(tokenCard).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-staff-kanban.png'), fullPage: true });

    await tokenCard.getByRole('button', { name: 'Start Preparing' }).click();
    const prepCol = page.locator('.kanban-col', { hasText: 'PREPARING' });
    await expect(prepCol.getByText(`Token ${tokenLabel}`)).toBeVisible();

    await prepCol.locator('.card', { hasText: `Token ${tokenLabel}` }).getByRole('button', { name: 'Mark READY' }).click();
    const readyCol = page.locator('.kanban-col', { hasText: 'READY FOR PICKUP' });
    await expect(readyCol.getByText(`Token ${tokenLabel}`)).toBeVisible();

    await readyCol.locator('.card', { hasText: `Token ${tokenLabel}` }).getByRole('button', { name: 'Mark COLLECTED' }).click();
    await expect(page.getByText(new RegExp(`Token ${tokenLabel} marked COLLECTED`, 'i'))).toBeVisible();
  });

  test('cash order: staff records counter cash payment and issues token', async ({ page }) => {
    await page.goto('/');
    await loginAsStaff(page);

    await page.getByRole('button', { name: /Cash Order/i }).click();
    await page.getByPlaceholder('Walk-in Student').fill('Counter Walkin');
    const chaiCashRow = page.locator('form .row', { hasText: 'Masala Chai' });
    await chaiCashRow.getByRole('button', { name: '+' }).click();
    await page.getByRole('button', { name: /Mark Paid \(Cash\)/i }).click();
    await expect(page.getByText(/Last Cash Order: Token #\d+/i)).toBeVisible();
  });

  test('no refund buttons shown to student or staff', async ({ page }) => {
    const tokenLabel = await placeStudentOrder(page, 'No Refund Tester', 'Idli Vada Combo');
    await expect(page.getByRole('button', { name: /Cancel & Refund/i })).toHaveCount(0);

    await loginAsStaff(page);
    const tokenCard = page.locator('.kanban-col .card', { hasText: `Token ${tokenLabel}` });
    await expect(tokenCard).toBeVisible();
    await expect(tokenCard.getByRole('button', { name: 'Refund' })).toHaveCount(0);
  });

  test('instant order (Samosa): no coupon issued, staff taps DONE once from student phone', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner').getByText('Manasvi Foods')).toBeVisible();

    const samosaCard = page.locator('.menu-card', { hasText: 'Samosa Plate' });
    await expect(samosaCard).toBeVisible();
    await expect(samosaCard.getByText(/No Coupon/i)).toBeVisible();
    await samosaCard.getByRole('button', { name: /\+ Add/i }).click();
    await page.getByRole('button', { name: /View Cart & Pay/i }).click();

    await expect(page.getByText(/No coupon printed/i)).toBeVisible();
    await page.getByPlaceholder('e.g. Aarav Sharma').fill('Samosa Student');
    await page.getByRole('button', { name: /Proceed to Pay/i }).click();
    await page.getByRole('button', { name: /Simulate UPI Payment Success/i }).click();

    await expect(page.getByText('STUDENT COPY (COLLECT COUPON)')).toHaveCount(0);
    await expect(page.getByText('Transaction Receipt')).toBeVisible();
    await expect(page.getByRole('button', { name: /Cancel & Refund/i })).toHaveCount(0);
    await page.getByRole('button', { name: /Staff Only: DONE/i }).click();
    await expect(page.getByText('Staff Confirmation Required')).toBeVisible();
    await page.getByRole('button', { name: /Confirm DONE/i }).click();

    await expect(page.getByText('✓ DONE', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Staff Only: DONE/i })).toHaveCount(0);
    await expect(page.getByText(/Handed over at/i)).toBeVisible();
  });

  test('mixed order (Samosa + Masala Dosa): splits into instant DONE copy and kitchen PREPARING queue', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner').getByText('Manasvi Foods')).toBeVisible();

    await page.locator('.menu-card', { hasText: 'Samosa Plate' }).getByRole('button', { name: /\+ Add/i }).click();
    await page.locator('.menu-card', { hasText: 'Masala Dosa' }).getByRole('button', { name: /\+ Add/i }).click();
    await page.getByRole('button', { name: /View Cart & Pay/i }).click();

    await expect(page.getByText(/Split order:/i)).toBeVisible();
    await page.getByPlaceholder('e.g. Aarav Sharma').fill('Mixed Student');
    await page.getByRole('button', { name: /Proceed to Pay/i }).click();
    await page.getByRole('button', { name: /Simulate UPI Payment Success/i }).click();

    // Student sees Copy 1 (Instant Samosa with DONE button) + Copy 2 (Kitchen Masala Dosa with Token & QR)
    await expect(page.getByText(/COPY 1 OF 2/i)).toBeVisible();
    await expect(page.getByText(/COPY 2 OF 2/i)).toBeVisible();
    const tokenLabel = (await page.locator('.token-number').nth(1).innerText()).trim();
    expect(tokenLabel).toMatch(/^#\d+$/);

    // Staff taps DONE once for Samosa copy
    await page.getByRole('button', { name: /Staff Only: DONE/i }).click();
    await page.getByRole('button', { name: /Confirm DONE/i }).click();
    await expect(page.getByText('✓ DONE', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Staff Only: DONE/i })).toHaveCount(0);

    // Kitchen staff immediately sees Masala Dosa (only) in PAID queue with Instant: ✓ Done badge and taps Start Preparing
    await loginAsStaff(page);
    const kitchenCard = page.locator('.kanban-col .card', { hasText: `Token ${tokenLabel}` });
    await expect(kitchenCard).toBeVisible();
    await expect(kitchenCard.getByText('Masala Dosa')).toBeVisible();
    await expect(kitchenCard.getByText('Samosa Plate')).toHaveCount(0);
    await expect(kitchenCard.getByText(/Instant: ✓ Done/i)).toBeVisible();
    await kitchenCard.getByRole('button', { name: 'Start Preparing' }).click();
    await expect(page.locator('.kanban-col', { hasText: 'PREPARING' }).getByText(`Token ${tokenLabel}`)).toBeVisible();
  });
});
