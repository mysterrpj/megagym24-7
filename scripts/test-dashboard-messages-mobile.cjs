// Offline DOM smoke check of the real reminder component. Network is blocked.
// Requires npm run build and Playwright/Chromium (optional env paths as in receipt mobile test).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const source = ts.createSourceFile('MembersPage.tsx', fs.readFileSync(path.join(root, 'src/pages/dashboard/MembersPage.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const wanted = new Set(['getMemberFinancials', 'getWhatsAppNumber', 'formatLocalDateInput', 'WhatsAppIcon', 'MemberDetailsSheet']);
const declarations = new Map();
function visit(node) {
    if (ts.isVariableDeclaration(node) && wanted.has(node.name.getText(source))) declarations.set(node.name.getText(source), `const ${node.getText(source)};`);
    if (ts.isFunctionDeclaration(node) && wanted.has(node.name?.getText(source))) declarations.set(node.name.getText(source), node.getText(source));
    ts.forEachChild(node, visit);
}
visit(source);
for (const name of wanted) assert.ok(declarations.has(name), 'Missing real declaration: ' + name);
const component = ts.transpileModule([...declarations.values()].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText;
const assetDir = path.join(root, 'dist/assets');
const css = fs.readdirSync(assetDir).filter(file => file.endsWith('.css')).map(file => fs.readFileSync(path.join(assetDir, file), 'utf8')).join('\n');
const receiptCode = fs.readFileSync(path.join(root, 'functions/lib/utils/paymentReceipt.js'), 'utf8');
const messageCode = fs.readFileSync(path.join(root, 'functions/lib/utils/dashboardMessages.js'), 'utf8');
const app = `
const receiptExports = {};
new Function('exports', ${JSON.stringify(receiptCode)})(receiptExports);
const messageExports = {};
new Function('exports', 'require', ${JSON.stringify(messageCode)})(messageExports, () => receiptExports);
const { buildManualReminder } = messageExports;
const { useState, useRef } = React;
const cn = (...values) => values.filter(Boolean).join(' ');
const icon = () => React.createElement('span', { 'aria-hidden': true });
const X=icon, Phone=icon, Mail=icon, Banknote=icon, CreditCard=icon, Edit=icon, Loader2=icon;
window.sent=[]; window.notices=[];
window.alert = value => window.notices.push(value);
const sendDashboardWhatsAppMessage = async message => { window.sent.push(message); };
${component}
const member={ id:'mock-member', name:'Fiorela (prueba)', phone:'999999999', dni:'', email:'', plan:'Plan Mensual', planPrice:70,amountPaid:50,debt:20,status:'overdue',futureDebt:0,expirationDate:'15 dic 2026',expirationDateObj:new Date('2026-12-15T12:00:00-05:00'),membershipStartDateInput:'2026-11-16',membershipStartDate:'16 nov 2026',joinDate:'16 nov 2026',membershipHistory:[] };
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(MemberDetailsSheet,{member,onClose:()=>{},onPayment:()=>{throw Error('Unexpected payment');},onRenew:()=>{throw Error('Unexpected renewal');},onEdit:()=>{throw Error('Unexpected edit');}}));
`;
(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    try {
        for (const width of [320, 375, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 844 }, timezoneId: 'America/Lima' });
            await page.route('**/*', route => route.abort());
            await page.setContent(`<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-neutral-950"><div id="root"></div></body></html>`);
            await page.addScriptTag({ path: path.join(root, 'node_modules/react/umd/react.development.js') });
            await page.addScriptTag({ path: path.join(root, 'node_modules/react-dom/umd/react-dom.development.js') });
            await page.addScriptTag({ content: app });
            const open = page.getByRole('button', { name: 'Enviar recordatorio por Bot', exact: true });
            await open.click();
            const dialog = page.getByRole('dialog', { name: 'Confirmar recordatorio por Bot' });
            const preview = await dialog.locator('pre').innerText();
            assert.match(preview, /Saldo pendiente: S\/ 20.00/);
            assert.match(preview, /15\/12\/2026/);
            assert.equal(await page.evaluate(() => window.sent.length), 0);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px horizontal overflow`);
            const styles = await dialog.locator('pre').evaluate(el => ({ whiteSpace: getComputedStyle(el).whiteSpace, overflowWrap: getComputedStyle(el).overflowWrap }));
            assert.deepEqual(styles, { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
            await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
            assert.equal(await page.evaluate(() => window.sent.length), 0);
            await open.click();
            await page.getByRole('button', { name: 'Confirmar envío', exact: true }).click();
            await dialog.waitFor({ state: 'detached' });
            assert.deepEqual(await page.evaluate(() => window.sent), [{ phone: '999999999', content: preview }]);
            console.log(`PASS ${width}px: real modal, preview, cancel without send, explicit confirm exact text, no overflow`);
            await page.close();
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
