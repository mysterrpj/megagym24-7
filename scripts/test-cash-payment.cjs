// Offline regression tests: extract the real dashboard handler/helpers, transpile with
// the root TypeScript dependency, and replace every Firestore/UI boundary in memory.
// Run: node --test scripts/test-cash-payment.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = ts.createSourceFile('MembersPage.tsx', fs.readFileSync(path.join(__dirname, '../src/pages/dashboard/MembersPage.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = new Set(['PLAN_OPTIONS', 'formatLocalDateInput', 'parseLocalDateInput', 'normalizePlanName', 'getPlanOption', 'getPlanPrice', 'getPlanDays', 'getMemberFinancials', 'normalizeMembershipHistory', 'buildLegacyMembershipPeriod', 'getMembershipStatus', 'handleCashPayment']);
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
    id: 'member-damaris', name: 'Damaris', plan: 'Plan Mensual', planPrice: 70,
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
            commit: async () => { commits++; }
        }),
        alert: message => alerts.push(message),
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
    return { writes, alerts, commits, error, uiCalls,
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
