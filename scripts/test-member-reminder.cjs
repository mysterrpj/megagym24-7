// Offline UI-contract tests for the REAL MemberDetailsSheet component.
// Run: node --test scripts/test-member-reminder.cjs
// TypeScript extracts/transpiles the component and pure helpers. A tiny React hook/JSX
// harness renders its real element tree and invokes the real button handlers.
// No Firebase SDK, browser, credentials, network, database, or deployed endpoint is loaded.
// Limits: this is not DOM/accessibility/focus/layout testing, nor a test of Twilio delivery.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'src/pages/dashboard/MembersPage.tsx');
const source = ts.createSourceFile(sourcePath, fs.readFileSync(sourcePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const wanted = new Set(['MemberDetailsSheet', 'getMemberFinancials', 'getWhatsAppNumber', 'formatLocalDateInput']);
const declarations = new Map();
function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && wanted.has(node.name.text)) declarations.set(node.name.text, node);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && wanted.has(node.name.text)) declarations.set(node.name.text, node);
    ts.forEachChild(node, visit);
}
visit(source);
for (const name of wanted) assert.ok(declarations.has(name), `Real declaration missing: ${name}; update this UI contract deliberately if renamed`);
const component = declarations.get('MemberDetailsSheet');
const definitions = [...declarations.values()].map(node => ts.isVariableDeclaration(node) ? `const ${node.getText(source)};` : node.getText(source)).join('\n');
const code = ts.transpileModule(`${definitions}\nreturn MemberDetailsSheet;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, jsxFactory: 'h', module: ts.ModuleKind.CommonJS }
}).outputText;

// Whitelisted pure TypeScript loading. Never import the application or its SDK adapter.
const pureCache = new Map();
function loadPure(name) {
    assert.ok(['dashboardMessages', 'paymentReceipt'].includes(name), 'Only pure receipt/message modules can be loaded');
    if (pureCache.has(name)) return pureCache.get(name);
    const filename = path.join(root, `functions/src/utils/${name}.ts`);
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS }
    }).outputText;
    const exports = {};
    const restrictedRequire = specifier => {
        assert.equal(specifier, './paymentReceipt', 'The pure helper acquired an unapproved dependency');
        return loadPure('paymentReceipt');
    };
    new Function('exports', 'require', compiled)(exports, restrictedRequire);
    pureCache.set(name, exports);
    return exports;
}
const { buildManualReminder } = loadPure('dashboardMessages');
const fixture = {
    id: 'reminder-test-only', name: 'Damaris de prueba', phone: '999000111', email: '', dni: '',
    status: 'active', plan: 'Plan Trimestral', planPrice: 150, amountPaid: 30, debt: 120, futureDebt: 0,
    expirationDate: '17/02/2027', expirationDateObj: new Date(2027, 1, 17),
    membershipStartDate: '20/11/2026', membershipStartDateInput: '2026-11-20', joinDate: '20/11/2026', membershipHistory: []
};
function text(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node !== 'object') return String(node);
    return node.children.map(text).join('');
}
function all(node, predicate) {
    if (!node || typeof node !== 'object') return [];
    return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))];
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function microtasks() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

function harness(overrides = {}, send = async () => {}) {
    const member = { ...fixture, ...overrides };
    const hooks = [];
    let cursor = 0;
    let tree;
    const effects = [];
    const sends = [], alerts = [], forbidden = [], navigation = [];
    const noExternal = name => (...args) => { forbidden.push({ name, args }); throw new Error(`Forbidden external boundary: ${name}`); };
    const env = {
        h: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(child => child !== undefined && child !== null && child !== false) }),
        useState: initial => {
            const index = cursor++;
            if (!hooks[index]) hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
            return [hooks[index].value, next => { hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next; }];
        },
        useRef: initial => { const index = cursor++; if (!hooks[index]) hooks[index] = { current: initial }; return hooks[index]; },
        useEffect: (effect, deps) => {
            const index = cursor++;
            const previous = hooks[index];
            if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
                effects.push(() => { previous?.cleanup?.(); hooks[index] = { deps, cleanup: effect() }; });
            }
        },
        cn: (...classes) => classes.filter(Boolean).join(' '), buildManualReminder,
        sendDashboardWhatsAppMessage: async message => { sends.push(structuredClone(message)); await send(message); },
        alert: message => alerts.push(message),
        addDoc: noExternal('addDoc'), setDoc: noExternal('setDoc'), updateDoc: noExternal('updateDoc'),
        deleteDoc: noExternal('deleteDoc'), writeBatch: noExternal('writeBatch'), runTransaction: noExternal('runTransaction'),
        notifySavedPaymentVoucher: noExternal('notifySavedPaymentVoucher'), fetch: noExternal('fetch'),
        httpsCallable: noExternal('httpsCallable'),
    };
    // Icon components remain inert element types; their visual appearance is outside this test.
    const iconNames = new Set();
    (function jsxNames(node) {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && /^[A-Z]/.test(node.tagName.text)) iconNames.add(node.tagName.text);
        ts.forEachChild(node, jsxNames);
    })(component);
    for (const name of iconNames) env[name] = name;
    const renderComponent = new Function(...Object.keys(env), code)(...Object.values(env));
    const ui = {
        member, sends, alerts, forbidden, navigation,
        render: () => {
            cursor = 0;
            tree = renderComponent({ member, onClose: () => navigation.push('close'), onEdit: () => navigation.push('edit'), onPayment: () => navigation.push('payment'), onRenew: () => navigation.push('renew') });
            while (effects.length) effects.shift()();
            return tree;
        },
        buttons: label => all(tree, node => node.type === 'button' && text(node).includes(label)),
        button: label => { const buttons = ui.buttons(label); assert.equal(buttons.length, 1, `Expected one real button containing '${label}'`); return buttons[0]; },
        preview: () => { const previews = all(tree, node => node.type === 'pre'); assert.equal(previews.length, 1, 'Expected one real rendered message preview'); return text(previews[0]); },
        content: () => text(tree),
        nodes: predicate => all(tree, predicate),
        click: async (button, force = false) => {
            assert.ok(force || !button.props.disabled, 'A disabled UI button cannot be activated');
            button.props.onClick({ stopPropagation() {}, preventDefault() {} });
            await microtasks();
            ui.render();
        },
    };
    ui.render();
    return ui;
}
function assertSendOnly(ui) { assert.deepEqual(ui.forbidden, [], 'Reminder must not access SDK/network/payment boundaries'); assert.deepEqual(ui.navigation, [], 'Reminder must not invoke payment/renew/edit callbacks'); }
async function open(ui) { await ui.click(ui.button('Enviar recordatorio por Bot')); }

test('mount/open/cancel use real reminder preview and never send or write', async () => {
    const ui = harness();
    assert.equal(ui.sends.length, 0);
    await open(ui);
    const expected = buildManualReminder({ name: fixture.name, balance: 120, overdue: false, endDate: '2027-02-17' });
    assert.equal(ui.preview(), expected);
    assert.match(ui.preview(), /Saldo pendiente: S\/ 120\.00/);
    assert.ok(ui.nodes(node => node.type === 'pre')[0].props.className.includes('whitespace-pre-wrap'));
    assert.equal(ui.sends.length, 0);
    await ui.click(ui.button('Cancelar'));
    assert.equal(ui.nodes(node => node.type === 'pre').length, 0);
    assert.equal(ui.sends.length, 0);
    assertSendOnly(ui);
});

test('confirm makes exactly one sendDashboardWhatsAppMessage call with the exact displayed preview', async () => {
    const ui = harness();
    await open(ui);
    const preview = ui.preview();
    await ui.click(ui.button('Confirmar envío'));
    assert.deepEqual(ui.sends, [{ phone: fixture.phone, content: preview }]);
    assert.equal(ui.nodes(node => node.type === 'pre').length, 0);
    assert.equal(ui.alerts.length, 1);
    assertSendOnly(ui);
});

for (const [title, updates, balance] of [
    ['balance decreased', { amountPaid: 130, debt: 20 }, 20],
    ['phone changed', { phone: '999000222' }, 120],
]) test(`stale props: ${title} requires reviewing the updated preview and a second confirmation`, async () => {
    const ui = harness();
    await open(ui);
    const previous = ui.preview();
    Object.assign(ui.member, updates); ui.render();
    assert.equal(ui.preview(), previous, 'Do not silently swap the preview before confirmation');
    await ui.click(ui.button('Confirmar envío'));
    assert.equal(ui.sends.length, 0, 'The first click after a prop change must not send');
    assert.match(ui.content(), /ficha cambió|actualizado|confirma de nuevo/i);
    const expected = buildManualReminder({ name: ui.member.name, balance, overdue: false, endDate: '2027-02-17' });
    assert.equal(ui.preview(), expected);
    await ui.click(ui.button('Volver a enviar'));
    assert.deepEqual(ui.sends, [{ phone: ui.member.phone, content: expected }]);
    assertSendOnly(ui);
});

test('stale props: settled active member cannot send the old debt reminder', async () => {
    const ui = harness();
    await open(ui);
    Object.assign(ui.member, { amountPaid: 150, debt: 0, futureDebt: 0 }); ui.render();
    await ui.click(ui.button('Confirmar envío'));
    assert.equal(ui.sends.length, 0);
    assert.equal(ui.buttons('Enviar recordatorio por Bot').length, 0);
    assert.match(ui.content(), /ya no tiene saldo|datos actualizados/i);
    await ui.click(ui.button('Volver a enviar'));
    assert.equal(ui.sends.length, 0);
    await ui.click(ui.button('Cancelar'));
    assertSendOnly(ui);
});

test('stale props: removing the phone refreshes the preview and disables sending', async () => {
    const ui = harness();
    await open(ui);
    ui.member.phone = ''; ui.render();
    await ui.click(ui.button('Confirmar envío'));
    assert.equal(ui.sends.length, 0);
    assert.equal(ui.button('Volver a enviar').props.disabled, true);
    assertSendOnly(ui);
});

test('pending send locks buttons and ref prevents duplicate rapid confirmations', async () => {
    const gate = deferred();
    const ui = harness({}, () => gate.promise);
    await open(ui);
    const confirm = ui.button('Confirmar envío');
    confirm.props.onClick(); confirm.props.onClick();
    ui.render();
    assert.equal(ui.sends.length, 1);
    assert.equal(ui.button('Enviando').props.disabled, true);
    assert.equal(ui.button('Cancelar').props.disabled, true);
    await ui.click(ui.button('Cancelar'), true);
    assert.equal(ui.nodes(node => node.type === 'pre').length, 1);
    gate.resolve(); await microtasks(); ui.render();
    assert.equal(ui.sends.length, 1);
    assert.equal(ui.nodes(node => node.type === 'pre').length, 0);
    assertSendOnly(ui);
});

test('failed confirmation retains preview and allows only a send-only explicit retry', async () => {
    let attempts = 0;
    const ui = harness({}, async () => { if (++attempts === 1) throw new Error('Fallo simulado de red'); });
    await open(ui);
    const preview = ui.preview();
    await ui.click(ui.button('Confirmar envío'));
    assert.equal(ui.sends.length, 1);
    assert.equal(ui.preview(), preview);
    assert.match(ui.content(), /Fallo simulado de red/);
    assert.match(ui.content(), /Revisa Mensajes/);
    assert.equal(ui.alerts.length, 0);
    assert.equal(ui.button('Volver a enviar').props.disabled, false);
    assertSendOnly(ui);
    await ui.click(ui.button('Volver a enviar'));
    assert.deepEqual(ui.sends, [{ phone: fixture.phone, content: preview }, { phone: fixture.phone, content: preview }]);
    assert.equal(ui.nodes(node => node.type === 'pre').length, 0);
    assertSendOnly(ui);
});

test('failure followed by cancel never retries implicitly', async () => {
    const ui = harness({}, async () => { throw new Error('Fallo simulado'); });
    await open(ui); await ui.click(ui.button('Confirmar envío'));
    await ui.click(ui.button('Cancelar'));
    assert.equal(ui.sends.length, 1);
    assert.equal(ui.nodes(node => node.type === 'pre').length, 0);
    assertSendOnly(ui);
});

for (const phone of ['', '   ']) test(`missing phone ${JSON.stringify(phone)} warns or disables and cannot send`, async () => {
    const ui = harness({ phone });
    await open(ui);
    assert.equal(ui.button('Confirmar envío').props.disabled, true);
    if (phone === '') assert.match(ui.content(), /teléfono no registrado|Sin teléfono|No hay teléfono/i);
    // Whitespace-only input is also disabled, even if the stored string is still shown.
    // Exercise the real handler as well, even though a browser would block this click.
    await ui.click(ui.button('Confirmar envío'), true);
    assert.equal(ui.sends.length, 0);
    assert.match(ui.content(), /No hay teléfono|Corrige la ficha/i);
    assertSendOnly(ui);
});

for (const [title, overrides, eligible, amount] of [
    ['active with debt', {}, true, 120],
    ['active without debt', { amountPaid: 150, debt: 0 }, false, 0],
    ['active with only future debt', { amountPaid: 150, debt: 0, futureDebt: 40 }, true, 40],
    ['active with calculated debt despite stored zero', { amountPaid: 30, debt: 0 }, true, 120],
    ['same future membership balance is not counted twice', { amountPaid: 30, debt: 0, futureDebt: 120, futureDebtStartDate: '2027-02-18', membershipStartDateInput: '2027-02-18', futureDebtPlan: 'Plan Trimestral' }, true, 120],
    ['distinct current and future debts remain additive', { amountPaid: 130, debt: 20, futureDebt: 120, futureDebtStartDate: '2027-02-18', membershipStartDateInput: '2026-11-20', futureDebtPlan: 'Plan Bimestral' }, true, 140],
    ['overdue without debt', { status: 'overdue', amountPaid: 150, debt: 0 }, true, 0],
    ['inactive without debt', { status: 'inactive', amountPaid: 150, debt: 0 }, false, 0],
]) test(`real UI eligibility: ${title}`, async () => {
    const ui = harness(overrides);
    assert.equal(ui.buttons('Enviar recordatorio por Bot').length, eligible ? 1 : 0);
    if (eligible) {
        await open(ui);
        assert.equal(ui.preview(), buildManualReminder({ name: ui.member.name, balance: amount, overdue: ui.member.status === 'overdue', endDate: '2027-02-17' }));
        if (amount > 0) assert.ok(ui.preview().includes(`Saldo pendiente: S/ ${amount.toFixed(2)}`));
        if (overrides.status === 'overdue') assert.match(ui.preview(), /venció|vencida/);
    }
    assert.equal(ui.sends.length, 0);
    assertSendOnly(ui);
});

test('AST contract: only the shared send adapter may perform the reminder side effect', () => {
    const calls = [];
    (function inspect(node) {
        if (ts.isCallExpression(node)) calls.push(node.expression.getText(source));
        ts.forEachChild(node, inspect);
    })(component);
    assert.equal(calls.filter(name => name === 'sendDashboardWhatsAppMessage').length, 1);
    const forbidden = /(?:^|\.)(?:addDoc|setDoc|updateDoc|deleteDoc|writeBatch|runTransaction|httpsCallable|fetch|notifySavedPaymentVoucher)$/;
    assert.deepEqual(calls.filter(name => forbidden.test(name)), [], 'MemberDetailsSheet acquired an unapproved write/network path');
    assert.match(component.getText(source), /balance:\s*financials\.totalDebt/);
    assert.match(component.getText(source), /overdue:\s*member\.status\s*===\s*'overdue'/);
});
