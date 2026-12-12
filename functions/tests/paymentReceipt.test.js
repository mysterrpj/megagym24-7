const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { formatPaymentReceipt, formatCombinedReceipt, canCombineReceipts, receiptFromPayment, receiptDate } = require('../lib/utils/paymentReceipt');
const debt = { version: 1, reference: 'BOL-CCEUDO', memberName: 'Damaris Calderón Azabamba', date: '2026-12-12', amount: 20, method: 'Efectivo', kind: 'debt', concept: 'Deuda anterior', remainingBalance: 0, paymentGroupId: 'delivery-damaris' };
const membership = { ...debt, reference: 'BOL-D9SAMJ', amount: 30, kind: 'membership', concept: 'Membresía trimestral', remainingBalance: 120, planPrice: 150, startDate: '2026-11-20', endDate: '2027-02-17' };

test('Damaris: 50 received, 20 debt, 30 advance and 120 outstanding', () => {
    const text = formatCombinedReceipt([membership, debt]);
    assert.equal(text, `MEGAGYM · RESUMEN DE PAGO\n\nCliente: Damaris Calderón Azabamba\nFecha: 12/12/2026\nRecibido: S/ 50.00\nMétodo: Efectivo\n\nAPLICACIÓN DEL PAGO\n• Deuda anterior: S/ 20.00\n  Saldo anterior cancelado.\n• Abono al nuevo plan: S/ 30.00\n\nMEMBRESÍA TRIMESTRAL\nPrecio del plan: S/ 150.00\nInicio: 20/11/2026\nVencimiento: 17/02/2027\nSaldo pendiente: S/ 120.00\n\nReferencias: BOL-CCEUDO / BOL-D9SAMJ\n\n¡Gracias por entrenar en MegaGym!`);
    assert.equal(membership.planPrice - membership.amount, membership.remainingBalance);
    assert.ok(!text.includes('---'));
});
test('same date/customer never implies linkage; duplicates and mixed methods rejected', () => {
    for (const rs of [[{ ...debt, paymentGroupId: undefined }, membership], [debt, { ...membership, paymentGroupId: 'different' }], [debt, debt], [debt, { ...membership, method: 'Yape' }], [debt, { ...membership, amount: -30 }], [debt, { ...membership, reference: '' }]]) {
        assert.equal(canCombineReceipts(rs), false);
        assert.throws(() => formatCombinedReceipt(rs));
    }
});
test('membership advance is not a fully paid plan', () => {
    const text = formatPaymentReceipt(membership);
    assert.match(text, /Abono al nuevo plan: S\/ 30.00/);
    assert.match(text, /Saldo pendiente: S\/ 120.00/);
    assert.doesNotMatch(text, /Pago del plan:/);
    assert.match(formatPaymentReceipt(debt), /Saldo anterior cancelado/);
});
test('historical snapshot wins over changed balance and plan', () => {
    const r = receiptFromPayment({ receiptSnapshot: membership, remainingBalance: 0, planPrice: 500, concept: 'Otro plan' }, { reference: 'NEW', memberName: 'Nuevo nombre', date: '2027-01-01' });
    assert.deepEqual(r, membership);
    assert.notEqual(r, membership);
});
test('legacy missing values are not replaced with current member data', () => {
    const r = receiptFromPayment({ amount: 30, type: 'renewal_payment' }, { reference: 'LEGACY', memberName: 'Damaris', date: '2026-12-12' });
    assert.equal(r.remainingBalance, undefined);
    assert.equal(r.planPrice, undefined);
    assert.match(formatPaymentReceipt(r), /Saldo pendiente: No registrado para este movimiento/);
});
test('Peru date preserves calendar dates and converts timestamps', () => {
    assert.equal(receiptDate('2026-12-12'), '12/12/2026');
    assert.equal(receiptDate('2026-12-13T02:00:00Z'), '12/12/2026');
});
test('mobile history and receipt preview retain line breaks and wrap long references', () => {
    for (const file of ['src/pages/dashboard/MessagesPage.tsx', 'src/pages/dashboard/PaymentsPage.tsx']) {
        const source = readFileSync(require('node:path').resolve(__dirname, '../..', file), 'utf8');
        assert.match(source, /whitespace-pre-wrap \[overflow-wrap:anywhere\]/);
    }
});
