const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { receiptFromPayment, receiptDate, paymentDate, formatPaymentReceipt } = require('../lib/utils/paymentReceipt');
const instant = '2026-12-12T02:29:06.111Z';
const record = { amount: 30, method: 'efectivo', date: instant, type: 'renewal_payment' };
const payment = { paymentId: 'D9SamJ-test', amount: 30, method: 'Efectivo', date: { toDate: () => new Date(instant) }, paymentType: 'renewal_payment', concept: 'Plan Trimestral' };
const period = { id: 'historical-quarterly', plan: 'Plan Trimestral', planPrice: 150, startDate: '2026-11-20', endDate: '2027-02-17', amountPaid: 30, debt: 120, payments: [record] };
const fallback = { reference: 'BOL-D9SAMJ', memberName: 'Damaris Calderón Azabamba', date: instant };

test('BOL-D9SAMJ: recover confirmed historical membership from exact legacy movement', () => {
    const before = JSON.stringify(period);
    const receipt = receiptFromPayment(payment, fallback, [period]);
    assert.equal(receipt.planPrice, 150);
    assert.equal(receipt.amount, 30);
    assert.equal(receipt.remainingBalance, 120);
    assert.equal(receipt.startDate, '2026-11-20');
    assert.equal(receipt.endDate, '2027-02-17');
    assert.equal(receipt.membershipPeriodId, period.id);
    assert.equal(receiptDate(receipt.date), '11/12/2026');
    assert.match(formatPaymentReceipt(receipt), /Fecha: 11\/12\/2026/);
    assert.doesNotMatch(formatPaymentReceipt(receipt), /No registrado/);
    assert.equal(JSON.stringify(period), before, 'read-only recovery cannot mutate history');
});
test('table date and voucher share the same canonical date in every browser timezone', () => {
    const source = readFileSync(require('node:path').resolve(__dirname, '../../src/pages/dashboard/PaymentsPage.tsx'), 'utf8');
    assert.equal((source.match(/date: receiptDate\(receipt.date\)/g) || []).length, 3);
    assert.doesNotMatch(source, /dateObj\.toLocaleDateString/);
    for (const tz of ['UTC', 'America/Lima', 'Asia/Tokyo', 'America/Los_Angeles']) {
        const original = process.env.TZ;
        try {
            process.env.TZ = tz;
            assert.equal(receiptDate(paymentDate(payment)), '11/12/2026');
            assert.equal(receiptDate('2026-12-12'), '12/12/2026');
            assert.equal(receiptDate('2026-12-12T00:00:00'), '12/12/2026');
        } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
    }
});
test('later payments do not replace the original movement balance', () => {
    const later = { amount: 20, method: 'efectivo', date: '2026-12-15T18:00:00Z', type: 'debt_payment' };
    const receipt = receiptFromPayment(payment, fallback, [{ ...period, amountPaid: 50, debt: 100, payments: [record, later] }]);
    assert.equal(receipt.remainingBalance, 120);
});
test('incomplete historical ledger supplies plan/validity but never invents a balance', () => {
    const receipt = receiptFromPayment(payment, fallback, [{ ...period, amountPaid: 80, debt: 70 }]);
    assert.equal(receipt.planPrice, 150);
    assert.equal(receipt.remainingBalance, undefined);
});
test('unlinked or ambiguous memberships and same-day payments are never used', () => {
    const histories = [
        [{ ...period, payments: [] }],
        [period, { ...period, id: 'another-period' }],
        [{ ...period, payments: [{ ...record, date: '2026-12-12T02:30:00Z' }] }],
        [{ ...period, payments: [{ ...record, date: '2026-12-12' }] }],
        [{ ...period, payments: [record, record], amountPaid: 60 }],
        [{ ...period, payments: [{ ...record, paymentId: 'different-id' }] }],
        [{ ...period, payments: [{ ...record, chargeId: 'unrelated-charge' }] }]
    ];
    for (const history of histories) {
        const receipt = receiptFromPayment(payment, fallback, history);
        assert.equal(receipt.planPrice, undefined);
        assert.equal(receipt.remainingBalance, undefined);
        assert.equal(receipt.startDate, undefined);
    }
});
test('explicit period identity supplies only historical fields, not a mutable period balance', () => {
    const receipt = receiptFromPayment({ ...payment, membershipPeriodId: period.id }, fallback, [{ ...period, payments: [] }, { ...period, id: 'unrelated' }]);
    assert.equal(receipt.planPrice, 150);
    assert.equal(receipt.endDate, '2027-02-17');
    assert.equal(receipt.remainingBalance, undefined);
});
test('complete saved snapshot remains authoritative and partial snapshot only fills missing data', () => {
    const saved = { version: 1, ...fallback, amount: 30, method: 'Efectivo', kind: 'membership', concept: 'Plan histórico', planPrice: 200, remainingBalance: 170, startDate: '2025-01-01', endDate: '2025-03-31', membershipPeriodId: period.id };
    assert.deepEqual(receiptFromPayment({ ...payment, receiptSnapshot: saved }, fallback, [period]), saved);
    const partial = { ...saved }; delete partial.remainingBalance;
    const enriched = receiptFromPayment({ ...payment, receiptSnapshot: partial }, fallback, [period]);
    assert.equal(enriched.remainingBalance, 170);
    assert.equal(enriched.endDate, saved.endDate);
});
test('movement-level historical balance is usable even if the period ledger is incomplete', () => {
    const receipt = receiptFromPayment(payment, fallback, [{ ...period, amountPaid: 80, debt: 70, payments: [{ ...record, remainingBalance: 120 }] }]);
    assert.equal(receipt.remainingBalance, 120);
});
test('new manual date-only invoices preserve selected date independently of browser timezone', () => {
    const source = readFileSync(require('node:path').resolve(__dirname, '../../src/components/dashboard/NewInvoiceDialog.tsx'), 'utf8');
    assert.match(source, /T00:00:00-05:00/);
    assert.match(source, /dateOnly: date/);
    assert.equal(paymentDate({ dateOnly: '2026-12-12', date: new Date('2026-12-12T05:00:00Z') }), '2026-12-12');
});
