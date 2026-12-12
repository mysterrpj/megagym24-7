// Isolated mobile rendering check: no Firebase initialization or network requests.
// Run after npm run build. Set PLAYWRIGHT_MODULE / CHROMIUM_PATH if needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { formatCombinedReceipt } = require('../functions/lib/utils/paymentReceipt');
const root = path.resolve(__dirname, '..');
const messages = fs.readFileSync(path.join(root, 'src/pages/dashboard/MessagesPage.tsx'), 'utf8');
const textClasses = messages.match(/<p className="([^"]+)">\{msg.content\}/)[1];
const bubbleClasses = messages.match(/"(min-w-0 max-w-\[92%\][^"]+)"/)[1];
const assets = path.join(root, 'dist/assets');
const css = fs.readdirSync(assets).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
const base = { version: 1, memberName: 'Damaris Calderón Azabamba', date: '2026-12-12', method: 'Efectivo', paymentGroupId: 'test-only' };
const text = formatCombinedReceipt([
    { ...base, reference: 'BOL-CCEUDO', amount: 20, kind: 'debt', concept: 'Deuda anterior', remainingBalance: 0 },
    { ...base, reference: 'BOL-D9SAMJ', amount: 30, kind: 'membership', concept: 'Membresía trimestral', planPrice: 150, remainingBalance: 120, startDate: '2026-11-20', endDate: '2027-02-17' }
]);
(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    try {
        const page = await browser.newPage();
        await page.route('**/*', route => route.abort());
        for (const width of [320, 375, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-neutral-950 text-white"><main class="p-4"><div class="flex justify-end"><div class="${bubbleClasses} bg-green-600"><p id="receipt" class="${textClasses}"></p></div></div></main></body></html>`);
            await page.locator('#receipt').evaluate((el, value) => { el.textContent = value; }, text);
            const result = await page.locator('#receipt').evaluate(el => ({ whiteSpace: getComputedStyle(el).whiteSpace, overflowWrap: getComputedStyle(el).overflowWrap, text: el.textContent, fits: document.documentElement.scrollWidth <= innerWidth }));
            assert.equal(result.whiteSpace, 'pre-wrap');
            assert.equal(result.overflowWrap, 'anywhere');
            assert.equal(result.text, text);
            assert.ok(result.fits, `${width}px: receipt overflows`);
            await page.locator('#receipt').evaluate(el => { el.textContent += '\nReferencia extensa: ' + 'X'.repeat(300); });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px: long reference overflows`);
            console.log(`PASS ${width}px: line breaks, sections, amount and long-reference wrapping`);
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
