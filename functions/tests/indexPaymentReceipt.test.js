const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createBackendReceipt, findDebtMembershipPeriod } = require('../lib/utils/backendPaymentReceipt');
// Extract only pure renewal builder and the debt application boundary; every SDK call is a stub.
const file = path.resolve(__dirname, '../src/index.ts');
const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
const names = new Set(['getLimaDateString', 'parseLimaDate', 'addDaysToLimaDate', 'getMembershipPlanDetails', 'buildMembershipRenewalData', 'applyDebtPayment']);
const declarations = [];
for (const node of source.statements) if (ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text)) declarations.push(node.getText(source));
assert.equal(declarations.length, names.size);
const js = ts.transpileModule(`${declarations.join('\n')}\nreturn {buildMembershipRenewalData, applyDebtPayment};`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const admin = { firestore: { Timestamp: { fromDate: date => ({ fixtureDate: date.toISOString() }) }, FieldValue: { arrayUnion: (...items) => ({ arrayUnion: items }), serverTimestamp: () => 'server-time' } } };
function helpers(findMemberByPhone = async () => null) {
    return new Function('createBackendReceipt', 'findDebtMembershipPeriod', 'findMemberByPhone', js)(createBackendReceipt, findDebtMembershipPeriod, findMemberByPhone);
}

test('new renewal uses the actual period id in snapshot and both payment ledgers', () => {
    const { buildMembershipRenewalData } = helpers();
    const result = buildMembershipRenewalData(admin, 'member-1', { name: 'Ana' }, 'Plan Trimestral', 30, { orderId: 'order-1' });
    const period = result.membershipHistory[0];
    const payment = result.payments.arrayUnion[0];
    assert.equal(period.payments[0], payment);
    assert.equal(payment.paymentId, 'order-1');
    assert.equal(payment.membershipPeriodId, period.id);
    assert.equal(payment.receiptSnapshot.membershipPeriodId, period.id);
    assert.equal(payment.receiptSnapshot.planPrice, 150);
    assert.equal(payment.receiptSnapshot.remainingBalance, 120);
});

test('monthly advance uses the nominal plan price, never the amount received as total price', () => {
    const result = helpers().buildMembershipRenewalData(admin, 'member-1', { name: 'Ana' }, 'Plan Mensual', 30, { chargeId: 'charge-1' });
    const snapshot = result.membershipHistory[0].payments[0].receiptSnapshot;
    assert.equal(snapshot.planPrice, 70);
    assert.equal(snapshot.remainingBalance, 40);
});

async function debtFixture(history, validity = {}, amount = 30) {
    const memberData = { name: 'Ana', debt: 120, amountPaid: 30, membershipHistory: history, ...validity };
    const writes = [];
    let commits = 0;
    const db = { collection: name => { assert.equal(name, 'payments'); return { doc: () => ({ id: 'debt-doc' }) }; }, batch: () => ({ update: (ref, value) => writes.push({ type: 'member', ref, value }), set: (ref, value) => writes.push({ type: 'payment', ref, value }), commit: async () => { commits++; } }) };
    const findMember = async () => ({ id: 'member-1', ref: 'member-ref', data: () => memberData });
    const result = await helpers(findMember).applyDebtPayment(db, admin, '999999999', { amount, method: 'Culqi', orderId: 'debt-order' });
    return { result, writes, commits, memberData };
}
const period = { id: 'period-1', plan: 'Plan Trimestral', startDate: '2026-11-20', endDate: '2027-02-17', planPrice: 150, amountPaid: 30, debt: 120, status: 'active', payments: [] };

test('new debt payment snapshots and appends only the reliably linked historical period', async () => {
    const { result, writes, commits } = await debtFixture([period], { startDate: period.startDate, endDate: period.endDate });
    assert.equal(commits, 1);
    const update = writes.find(w => w.type === 'member').value;
    const payment = writes.find(w => w.type === 'payment').value;
    const record = update.payments.arrayUnion[0];
    assert.equal(record.membershipPeriodId, period.id);
    assert.equal(payment.membershipPeriodId, period.id);
    assert.equal(result.receiptSnapshot.membershipPeriodId, period.id);
    assert.equal(result.receiptSnapshot.planPrice, 150);
    assert.equal(result.receiptSnapshot.remainingBalance, 90);
    assert.equal(update.membershipHistory[0].payments[0], record);
    assert.equal(update.membershipHistory[0].amountPaid, 60);
    assert.equal(update.membershipHistory[0].debt, 90);
    assert.equal(period.payments.length, 0);
    assert.equal(payment.date.toISOString(), record.date);
});

test('unlinked or ambiguous debt does not borrow plan/validity or mutate a historical ledger', async () => {
    for (const [history, validity] of [[[period], {}], [[period, { ...period, id: 'period-2' }], { startDate: period.startDate, endDate: period.endDate }]]) {
        const { result, writes } = await debtFixture(history, validity);
        assert.equal(result.receiptSnapshot.membershipPeriodId, undefined);
        assert.equal(result.receiptSnapshot.planPrice, undefined);
        assert.equal(result.receiptSnapshot.startDate, undefined);
        assert.equal(writes.find(w => w.type === 'member').value.membershipHistory, undefined);
    }
});
