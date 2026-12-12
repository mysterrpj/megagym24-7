const test = require('node:test');
const assert = require('node:assert/strict');
const { historicalPaymentReceipt, latestPaymentVoucher, createBackendReceipt, findDebtMembershipPeriod } = require('../lib/utils/backendPaymentReceipt');

const snapshot = (overrides = {}) => createBackendReceipt({
    reference: 'charge-1', memberName: 'Ana histórica', date: '2026-03-02',
    amount: 20, method: 'Culqi', kind: 'debt', concept: 'Pago de deuda',
    remainingBalance: 30, ...overrides,
});

test('historical snapshot wins over mutable movement fields and member name', () => {
    const receiptSnapshot = snapshot();
    const payment = { amount: 999, method: 'Actual', date: '2030-01-01', receiptSnapshot };
    assert.deepEqual(historicalPaymentReceipt(payment, 'Nombre actual', 'otra-ref'), receiptSnapshot);
    const voucher = latestPaymentVoucher([payment], 'Nombre actual');
    assert.match(voucher, /Ana histórica/);
    assert.match(voucher, /30\.00/);
    assert.doesNotMatch(voucher, /999|Actual|2030/);
});

test('legacy movements keep their date and do not invent balance or membership', () => {
    const receipt = historicalPaymentReceipt({ amount: 15, type: 'debt_payment', date: '2025-01-02', method: 'Yape' }, 'Ana', 'old-1');
    assert.equal(receipt.date, '2025-01-02');
    assert.equal(receipt.kind, 'debt');
    assert.equal(receipt.remainingBalance, undefined);
    assert.equal(receipt.startDate, undefined);
    assert.equal(receipt.planPrice, undefined);
    assert.match(latestPaymentVoucher([{ amount: 15, date: '2025-01-02' }], 'Ana'), /No registrado para este movimiento/);
});

test('same-day independent payments are never aggregated', () => {
    const voucher = latestPaymentVoucher([
        { receiptSnapshot: snapshot({ reference: 'old-debt', amount: 31 }) },
        { receiptSnapshot: snapshot({ reference: 'new-plan', kind: 'membership', amount: 70, concept: 'Plan mensual' }) },
    ], 'Ana');
    assert.match(voucher, /new-plan/);
    assert.doesNotMatch(voucher, /old-debt|31\.00|101\.00/);
});

test('only explicit payment group selects multiple movements', () => {
    const voucher = latestPaymentVoucher([
        { receiptSnapshot: snapshot({ reference: 'unrelated', amount: 99 }) },
        { receiptSnapshot: snapshot({ reference: 'group-debt', paymentGroupId: 'operation-1' }) },
        { receiptSnapshot: snapshot({ reference: 'group-plan', paymentGroupId: 'operation-1', kind: 'membership' }) },
    ], 'Ana');
    assert.match(voucher, /group-debt/);
    assert.match(voucher, /group-plan/);
    assert.doesNotMatch(voucher, /unrelated/);
});

test('debt target requires explicit current identity or exact validity and matching debt', () => {
    const period = { id: 'period-1', planPrice: 150, debt: 120, startDate: '2026-11-20', endDate: '2027-02-17' };
    assert.equal(findDebtMembershipPeriod({ currentMembershipPeriodId: 'period-1', membershipHistory: [period] }, 120).period, period);
    assert.equal(findDebtMembershipPeriod({ startDate: period.startDate, endDate: period.endDate, membershipHistory: [period] }, 120).period, period);
    assert.equal(findDebtMembershipPeriod({ membershipHistory: [period] }, 120), null);
    assert.equal(findDebtMembershipPeriod({ currentMembershipPeriodId: 'period-1', membershipHistory: [period] }, 20), null);
    assert.equal(findDebtMembershipPeriod({ startDate: period.startDate, endDate: period.endDate, membershipHistory: [period, { ...period, id: 'period-2' }] }, 120), null);
});

test('linked history and paymentId are preserved in backend fallback', () => {
    const payment = { paymentId: 'real-payment-id', amount: 30, method: 'Efectivo', type: 'renewal_payment', date: '2026-12-12T02:29:06.111Z' };
    const history = [{ id: 'period-old', plan: 'Plan Trimestral', planPrice: 150, amountPaid: 30, debt: 0, startDate: '2026-11-20', endDate: '2027-02-17', payments: [{ ...payment }] }];
    const r = historicalPaymentReceipt(payment, 'Damaris', 'synthetic-fallback', history);
    assert.equal(r.reference, 'real-payment-id');
    assert.equal(r.planPrice, 150);
    assert.equal(r.startDate, '2026-11-20');
    assert.equal(r.remainingBalance, 120);
    assert.match(latestPaymentVoucher([payment], 'Damaris', history), /120\.00/);
});

test('timestamps are supported and an empty ledger has no voucher', () => {
    assert.equal(historicalPaymentReceipt({ amount: 10, date: { toDate: () => new Date('2026-01-01T12:00:00Z') } }, 'Ana', 'ref').date, '2026-01-01T12:00:00.000Z');
    assert.equal(latestPaymentVoucher([], 'Ana'), null);
    assert.equal(latestPaymentVoucher([{ amount: 0 }], 'Ana'), null);
});
