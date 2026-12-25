// Offline regression tests: extract the real dashboard handler/helpers, transpile with
// the root TypeScript dependency, and replace every Firestore/UI boundary in memory.
// Run: node --test scripts/test-cash-payment.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = ts.createSourceFile('MembersPage.tsx', fs.readFileSync(path.join(__dirname, '../src/pages/dashboard/MembersPage.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = new Set(['PLAN_OPTIONS', 'PAYMENT_METHOD_LABELS', 'formatLocalDateInput', 'parseLocalDateInput', 'normalizePlanName', 'normalizePhone', 'normalizeDni', 'findDuplicateIdentity', 'getPlanOption', 'getPlanPrice', 'getPlanDays', 'getMemberFinancials', 'normalizeMembershipHistory', 'buildLegacyMembershipPeriod', 'getMembershipStatus', 'handleCashPayment', 'handleCreateOrUpdateMember']);
const declarations = new Map();
function visit(node) {
    if (ts.isVariableDeclaration(node) && names.has(node.name.getText(source))) {
        declarations.set(node.name.getText(source), `const ${node.getText(source)};`);
    }
    ts.forEachChild(node, visit);
}
visit(source);
for (const name of names) assert.ok(declarations.has(name), `Real dashboard declaration not found: ${name}`);
const handlerCode = ts.transpileModule(`${[...declarations.values()].join('\n')}\nreturn handleCashPayment;`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const fixtureNow = '2026-12-12T12:00:00.000Z';
class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixtureNow])); }
    static now() { return new Date(fixtureNow).getTime(); }
}
const oldPeriod = {
    id: 'old', plan: 'Plan Mensual', startDate: '2026-10-21', endDate: '2026-11-19',
    planPrice: 70, amountPaid: 50, debt: 20, status: 'active', payments: [], createdAt: '2026-10-21'
};
const baseMember = {
    id: 'member-damaris', name: 'Damaris', phone: '+51900000000', plan: 'Plan Mensual', planPrice: 70,
    amountPaid: 50, debt: 20, status: 'overdue', startDate: '2026-10-21',
    membershipHistory: [oldPeriod]
};

async function runPayment(options = {}) {
    const data = structuredClone(options.data || baseMember);
    const selectedMember = structuredClone(options.selected || data);
    const writes = [];
    const alerts = [];
    let sequence = 0;
    let commits = 0;
    const uiCalls = [];
    const notifications = [];
    const events = [];
    const env = {
        Date: FixtureDate, selectedMember, db: Object.freeze({ mock: true }),
        collection: (_db, name) => ({ collection: name }),
        doc: (...args) => args.length === 3 ? { id: args[2], collection: args[1] } : { id: `${String(++sequence).padStart(6, '0')}-payment`, collection: args[0].collection },
        getDoc: async () => ({ exists: () => options.exists !== false, data: () => structuredClone(data) }),
        arrayUnion: (...records) => ({ mockArrayUnion: records }),
        serverTimestamp: () => ({ mockServerTimestamp: true }),
        writeBatch: () => ({
            update: (ref, value) => writes.push({ kind: 'member', ref, value }),
            set: (ref, value) => writes.push({ kind: 'payment', ref, value }),
            commit: async () => {
                if (options.commitFails) throw new Error('Mock save failure');
                commits++;
                events.push('commit');
            }
        }),
        notifySavedPaymentVoucher: async (phone, receipts) => {
            assert.equal(commits, 1, 'voucher notification is strictly post-commit');
            notifications.push({ phone, receipts });
            events.push('notify');
            if (options.notifyThrows) throw new Error('Mock unexpected notification failure');
            return options.notifyResult || (receipts.length
                ? { status: 'sent', message: 'Pago registrado y voucher enviado por WhatsApp' }
                : { status: 'skipped', message: 'Renovación registrada con deuda. No se generó voucher de pago.' });
        },
        console: { error: () => {} },
        alert: message => { events.push('alert'); alerts.push(message); },
        setShowCashPaymentModal: value => uiCalls.push(['modal', value]),
        setCashPaymentStartsWithRenewal: value => uiCalls.push(['renewal', value]),
        setSelectedMember: value => uiCalls.push(['member', value])
    };
    const handler = new Function(...Object.keys(env), handlerCode)(...Object.values(env));
    const renewal = options.renewal === false ? undefined : {
        plan: options.plan || 'Plan Mensual', planPrice: options.planPrice ?? 70,
        startDate: new Date(options.startDate || '2026-11-20T00:00:00')
    };
    let error;
    try { await handler(options.amount ?? 90, 'efectivo', renewal, options.combined ?? true); }
    catch (caught) { error = caught; }
    return { writes, alerts, commits, error, uiCalls, notifications, events,
        payments: writes.filter(write => write.kind === 'payment').map(write => write.value),
        member: writes.find(write => write.kind === 'member')?.value };
}
function assertRejected(result) {
    assert.equal(result.commits, 0);
    assert.equal(result.writes.length, 0);
    assert.ok(result.error || result.alerts.length, 'Rejection must explain the problem');
}
function assertLinked(result, total) {
    assert.equal(result.commits, 1);
    assert.equal(result.payments.length, 2);
    assert.equal(result.payments.reduce((sum, payment) => sum + payment.amount, 0), total);
    const [first, second] = result.payments;
    assert.ok(first.paymentGroupId);
    assert.equal(first.paymentGroupId, second.paymentGroupId);
    assert.notEqual(first.paymentId, second.paymentId);
    for (const payment of result.payments) {
        assert.equal(payment.receiptSnapshot.paymentGroupId, first.paymentGroupId);
        assert.equal(payment.receiptSnapshot.amount, payment.amount);
        assert.equal(payment.receiptSnapshot.date, fixtureNow);
        assert.equal(payment.receiptSnapshot.memberName, 'Damaris');
        assert.equal(payment.receiptSnapshot.method, 'Efectivo');
        const memberRecord = result.member.payments.mockArrayUnion.find(record => record.paymentId === payment.paymentId);
        assert.deepEqual(memberRecord.receiptSnapshot, payment.receiptSnapshot);
        const historyRecords = result.member.membershipHistory.flatMap(period => period.payments).filter(record => record.paymentId === payment.paymentId);
        assert.equal(historyRecords.length, 1, 'Each new movement appears in exactly one period');
        assert.deepEqual(historyRecords[0].receiptSnapshot, payment.receiptSnapshot);
        const period = result.member.membershipHistory.find(p => p.payments.some(r => r.paymentId === payment.paymentId));
        assert.equal(payment.membershipPeriodId, period.id);
        assert.equal(memberRecord.membershipPeriodId, period.id);
        assert.equal(historyRecords[0].membershipPeriodId, period.id);
        assert.equal(payment.receiptSnapshot.membershipPeriodId, period.id);
    }
}

test('Damaris: S/50 = S/20 previous debt + S/30 quarterly plan; balance S/120 and fixed validity', async () => {
    const result = await runPayment({ amount: 50, plan: 'Plan Trimestral', planPrice: 150 });
    assertLinked(result, 50);
    const debt = result.payments.find(payment => payment.receiptSnapshot.kind === 'debt');
    const membership = result.payments.find(payment => payment.receiptSnapshot.kind === 'membership');
    assert.equal(debt.amount, 20);
    assert.equal(debt.receiptSnapshot.remainingBalance, 0);
    assert.equal(membership.amount, 30);
    assert.equal(membership.receiptSnapshot.remainingBalance, 120);
    assert.equal(membership.receiptSnapshot.planPrice, 150);
    assert.equal(membership.receiptSnapshot.startDate, '2026-11-20');
    assert.equal(membership.receiptSnapshot.endDate, '2027-02-17');
    assert.equal(result.member.amountPaid, 30);
    assert.equal(result.member.debt, 120);
    assert.equal(result.member.membershipHistory[0].amountPaid, 70);
    assert.equal(result.member.membershipHistory[0].debt, 0);
});

test('Full combined payment never records the total twice', async () => {
    const result = await runPayment();
    assertLinked(result, 90);
    assert.equal(result.member.amountPaid, 70);
    assert.equal(result.member.debt, 0);
    assert.equal(result.member.payments.mockArrayUnion.length, 2);
});

test('Future partial combined renewal explicitly cancels only old debt and stores future balance', async () => {
    const result = await runPayment({ amount: 50, startDate: '2026-12-20T00:00:00' });
    assertLinked(result, 50);
    assert.equal(result.member.debt, 0);
    assert.equal(result.member.futureDebt, 40);
    assert.equal(result.member.amountPaid, 30);
    assert.equal(result.member.membershipHistory.at(-1).status, 'future');
});

for (const [title, options] of [
    ['Unchecked combined option cannot erase old debt', { combined: false }],
    ['Overpayment is rejected', { amount: 100 }],
    ['Combined total must leave a positive plan allocation', { amount: 20 }],
    ['Changed debt requires reconfirming the displayed split', { selected: { ...baseMember, debt: 10, amountPaid: 60 } }],
    ['Invalid money precision is rejected', { amount: 90.001 }],
    ['Missing member is rejected', { exists: false }],
    ['Existing future renewal cannot be replaced', { data: { ...baseMember, membershipHistory: [oldPeriod, { ...oldPeriod, id: 'future', status: 'future', startDate: '2026-12-20' }] } }],
    ['Ambiguous historical debts are rejected', { data: { ...baseMember, membershipHistory: [oldPeriod, { ...oldPeriod, id: 'another' }] } }]
]) test(title, async () => assertRejected(await runPayment(options)));

test('Debt-only payment uses fresh amounts, not stale selectedMember balances', async () => {
    const result = await runPayment({ renewal: false, combined: false, amount: 10, selected: { ...baseMember, amountPaid: 0, debt: 70 } });
    assert.equal(result.commits, 1);
    assert.equal(result.payments.length, 1);
    assert.equal(result.member.amountPaid, 60);
    assert.equal(result.member.debt, 10);
    assert.equal(result.payments[0].receiptSnapshot.remainingBalance, 10);
    assert.equal(result.payments[0].membershipPeriodId, oldPeriod.id);
    assert.equal(result.payments[0].receiptSnapshot.membershipPeriodId, oldPeriod.id);
    assert.equal(result.member.payments.mockArrayUnion[0].membershipPeriodId, oldPeriod.id);
});

test('Independent renewal snapshots the entire plan and uses its new real period id', async () => {
    const result = await runPayment({ combined: false, amount: 30, data: { ...baseMember, debt: 0, amountPaid: 70, membershipHistory: [{ ...oldPeriod, debt: 0, amountPaid: 70, status: 'closed' }] } });
    assert.equal(result.commits, 1);
    assert.equal(result.payments.length, 1);
    const payment = result.payments[0];
    const period = result.member.membershipHistory.at(-1);
    assert.equal(payment.membershipPeriodId, period.id);
    assert.equal(payment.receiptSnapshot.membershipPeriodId, period.id);
    assert.equal(period.payments[0].membershipPeriodId, period.id);
    assert.equal(result.member.payments.mockArrayUnion[0].membershipPeriodId, period.id);
    assert.equal(payment.receiptSnapshot.amount, 30);
    assert.equal(payment.receiptSnapshot.planPrice, 70);
    assert.equal(payment.receiptSnapshot.remainingBalance, 40);
    assert.equal(payment.receiptSnapshot.startDate, period.startDate);
    assert.equal(payment.receiptSnapshot.endDate, period.endDate);
    assert.equal(payment.paymentGroupId, undefined);
});

test('Prior snapshots/payment IDs survive normalization and new combined payment', async () => {
    const receiptSnapshot = { version: 1, reference: 'prior', memberName: 'Damaris', date: '2026-10-21T12:00:00Z', amount: 50, method: 'Efectivo', kind: 'membership', concept: 'Plan Mensual', remainingBalance: 20 };
    const prior = { paymentId: 'prior-payment', membershipPeriodId: oldPeriod.id, orderId: 'old-order', chargeId: 'old-charge', paymentGroupId: 'prior-group', amount: 50, method: 'Efectivo', date: receiptSnapshot.date, type: 'initial_membership_payment', receiptSnapshot };
    const result = await runPayment({ data: { ...baseMember, membershipHistory: [{ ...oldPeriod, payments: [prior] }] } });
    assert.equal(result.commits, 1);
    assert.deepEqual(result.member.membershipHistory[0].payments[0], prior);
});

for (const [name, amount, price] of [['Fiorela', 20, 70], ['Liz', 100, 150]]) {
    test(`${name}: positive Pago sends the saved voucher exactly once after commit`, async () => {
        const data = { ...baseMember, name, amountPaid: 0, debt: price, planPrice: price,
            membershipHistory: [{ ...oldPeriod, planPrice: price, amountPaid: 0, debt: price }] };
        const result = await runPayment({ data, renewal: false, combined: false, amount });
        assert.equal(result.error, undefined);
        assert.equal(result.commits, 1);
        assert.equal(result.notifications.length, 1);
        assert.equal(result.notifications[0].receipts.length, 1);
        assert.equal(result.notifications[0].receipts[0].amount, amount);
        assert.deepEqual(result.notifications[0].receipts[0], result.payments[0].receiptSnapshot);
        assert.deepEqual(result.events, ['commit', 'notify', 'alert']);
        assert.equal(result.alerts.at(-1), 'Pago registrado y voucher enviado por WhatsApp');
        assert.deepEqual(result.uiCalls, [['modal', false], ['renewal', false], ['member', undefined]]);
    });
}
test('combined payment passes both linked saved receipts to one notification operation', async () => {
    const result = await runPayment();
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].receipts.length, 2);
    assert.equal(result.notifications[0].receipts.reduce((sum, r) => sum + r.amount, 0), 90);
    assert.equal(result.notifications[0].receipts[0].paymentGroupId, result.notifications[0].receipts[1].paymentGroupId);
});
test('zero renewal creates no payment or voucher and reports a debt-only registration', async () => {
    const result = await runPayment({ amount: 0, combined: false, data: { ...baseMember, amountPaid: 70, debt: 0, membershipHistory: [] } });
    assert.equal(result.commits, 1);
    assert.equal(result.payments.length, 0);
    assert.deepEqual(result.notifications[0].receipts, []);
    assert.equal(result.alerts.at(-1), 'Renovación registrada con deuda. No se generó voucher de pago.');
});
for (const mode of ['failed-result', 'unexpected-throw']) {
    test(`WhatsApp ${mode} never fails, retries or duplicates an already saved payment`, async () => {
        const result = await runPayment({ amount: 20, renewal: false, combined: false,
            ...(mode === 'failed-result' ? { notifyResult: { status: 'failed', message: 'Pago registrado. No se pudo confirmar el envío.' } } : { notifyThrows: true }) });
        assert.equal(result.error, undefined);
        assert.equal(result.commits, 1);
        assert.equal(result.payments.length, 1);
        assert.equal(result.notifications.length, 1);
        assert.match(result.alerts.at(-1), /^Pago registrado\./);
        assert.deepEqual(result.uiCalls, [['modal', false], ['renewal', false], ['member', undefined]]);
    });
}
test('fresh stored phone is used instead of a stale selected member phone', async () => {
    const result = await runPayment({ amount: 20, renewal: false, combined: false, selected: { ...baseMember, phone: '+51999999999' } });
    assert.equal(result.notifications[0].phone, baseMember.phone);
});
test('save failure never sends a voucher or pretends payment was saved', async () => {
    const result = await runPayment({ commitFails: true });
    assert.ok(result.error);
    assert.equal(result.commits, 0);
    assert.equal(result.notifications.length, 0);
    assert.equal(result.alerts.length, 0);
    assert.equal(result.uiCalls.length, 0);
});

const createHandlerCode = ts.transpileModule(`${[...declarations.values()].join('\n')}\nreturn handleCreateOrUpdateMember;`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
async function runInitialPayment(options = {}) {
    const writes = [], notifications = [], alerts = [], vouchers = [];
    let commits = 0, sequence = 0;
    const env = {
        Date: FixtureDate, modalMode: 'create', db: Object.freeze({ mock: true }),
        collection: (_db, name) => ({ collection: name }),
        doc: (...args) => args.length === 3 ? { id: args[2], collection: args[1] } : { id: `${String(++sequence).padStart(6, '0')}-new`, collection: args[0].collection },
        getDocs: async () => ({ docs: [] }),
        serverTimestamp: () => ({ mockServerTimestamp: true }),
        writeBatch: () => ({
            set: (ref, value) => writes.push({ ref, value }),
            commit: async () => { if (options.commitFails) throw Error('Mock save failure'); commits++; }
        }),
        setRegistrationVoucher: value => vouchers.push(value),
        notifySavedPaymentVoucher: async (phone, receipts) => {
            assert.equal(commits, 1, 'initial voucher is post-commit');
            notifications.push({ phone, receipts });
            if (options.notifyThrows) throw Error('Mock notification failure');
            return options.notifyResult || { status: 'sent', message: 'Pago registrado y voucher enviado por WhatsApp' };
        },
        alert: message => alerts.push(message),
        console: { error: () => {} }
    };
    const handler = new Function(...Object.keys(env), createHandlerCode)(...Object.values(env));
    const saved = await handler({ name: options.name || 'Fiorela', dni: '00000001', phone: '+51900000000', email: '',
        plan: 'Plan Mensual', amountPaid: options.amount ?? 20, planPrice: 70, debt: 70 - (options.amount ?? 20),
        status: 'active', paymentMethod: 'efectivo', joinDateStr: '2026-12-12', membershipStartDateStr: '2026-12-12', expirationDateStr: '2027-01-10' });
    return { saved, writes, notifications, alerts, vouchers, commits };
}
test('initial positive membership payment sends the stored snapshot after commit', async () => {
    const result = await runInitialPayment();
    assert.equal(result.saved, true);
    assert.equal(result.commits, 1);
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].receipts[0].amount, 20);
    const payment = result.writes.find(write => write.ref.collection === 'payments');
    assert.deepEqual(result.notifications[0].receipts[0], payment.value.receiptSnapshot);
    assert.equal(result.alerts.at(-1), 'Pago registrado y voucher enviado por WhatsApp');
});
for (const mode of ['failed-result', 'unexpected-throw']) {
    test(`initial WhatsApp ${mode} cannot turn a completed save into a retriable member creation`, async () => {
        const result = await runInitialPayment(mode === 'failed-result'
            ? { notifyResult: { status: 'failed', message: 'Pago registrado. No se pudo confirmar el envío.' } }
            : { notifyThrows: true });
        assert.equal(result.saved, true);
        assert.equal(result.commits, 1);
        assert.equal(result.writes.filter(write => write.ref.collection === 'payments').length, 1);
        assert.equal(result.notifications.length, 1);
        assert.match(result.alerts.at(-1), /^Pago registrado\./);
        assert.equal(result.vouchers.length, 1);
    });
}
test('initial zero payment saves only member and never sends a payment voucher', async () => {
    const result = await runInitialPayment({ amount: 0 });
    assert.equal(result.saved, true);
    assert.equal(result.commits, 1);
    assert.equal(result.writes.filter(write => write.ref.collection === 'payments').length, 0);
    assert.equal(result.notifications.length, 0);
});
test('initial member batch failure sends nothing and reports unsaved state', async () => {
    const result = await runInitialPayment({ commitFails: true });
    assert.equal(result.saved, false);
    assert.equal(result.commits, 0);
    assert.equal(result.notifications.length, 0);
});

const financialsCode = ts.transpileModule(`${[...declarations.values()].join('\n')}\nreturn getMemberFinancials;`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const financials = new Function(financialsCode)();
test('future plan projected onto member fields is counted once in reminder balance', () => {
    const result = financials({ ...baseMember, plan: 'Plan Trimestral', planPrice: 150, amountPaid: 30, debt: 0,
        membershipStartDateInput: '2026-12-20', futureDebtStartDate: '2026-12-20', futureDebtPlan: 'Plan Trimestral', futureDebt: 120 });
    assert.equal(result.currentDebt, 0);
    assert.equal(result.futureDebt, 120);
    assert.equal(result.totalDebt, 120);
});
test('independent current debt20 plus future debt120 remains total140', () => {
    const result = financials({ ...baseMember, membershipStartDateInput: '2026-10-21', futureDebtStartDate: '2026-12-20', futureDebtPlan: 'Plan Trimestral', futureDebt: 120 });
    assert.equal(result.currentDebt, 20);
    assert.equal(result.totalDebt, 140);
});
test('projected future plan still includes a separately stored old debt', () => {
    const result = financials({ ...baseMember, plan: 'Plan Trimestral', planPrice: 150, amountPaid: 30, debt: 20,
        membershipStartDateInput: '2026-12-20', futureDebtStartDate: '2026-12-20', futureDebtPlan: 'Plan Trimestral', futureDebt: 120 });
    assert.equal(result.currentDebt, 20);
    assert.equal(result.totalDebt, 140);
});

test('cash modal blocks double submit and closing while save/send is pending', async () => {
    const component = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'CashPaymentModal');
    assert.ok(component);
    const componentCode = ts.transpileModule(`${[...declarations.values()].join('\n')}\n${component.getText(source)}\nreturn CashPaymentModal;`, { compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText;
    let submits = 0, closes = 0, release;
    const pending = new Promise(resolve => { release = resolve; });
    const env = {
        Date: FixtureDate, React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
        useState: value => [typeof value === 'function' ? value() : value, () => {}],
        useRef: value => ({ current: value }), useEffect: () => {}, cn: () => '', alert: () => {},
        Input: 'input', Button: 'button', X: 'icon', Loader2: 'icon', Banknote: 'icon'
    };
    const render = new Function(...Object.keys(env), componentCode)(...Object.values(env));
    const tree = render({ member: baseMember, onClose: () => { closes++; }, onSubmit: async () => { submits++; await pending; } });
    const nodes = [];
    const walk = node => { if (Array.isArray(node)) return node.forEach(walk); if (!node || typeof node !== 'object') return; nodes.push(node); walk(node.props?.children); };
    walk(tree);
    const form = nodes.find(node => node.type === 'form');
    const close = nodes.find(node => node.props?.['aria-label'] === 'Cerrar pago');
    assert.ok(form); assert.ok(close);
    const firstSubmit = form.props.onSubmit({ preventDefault() {} });
    await form.props.onSubmit({ preventDefault() {} });
    close.props.onClick();
    assert.equal(submits, 1);
    assert.equal(closes, 0);
    release(); await firstSubmit;
    close.props.onClick();
    assert.equal(closes, 1);
});
