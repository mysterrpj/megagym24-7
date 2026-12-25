const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendSavedPaymentVoucher, buildManualReminder } = require('../lib/utils/dashboardMessages');
const { formatPaymentReceipt } = require('../lib/utils/paymentReceipt');
const receipt = (name, amount, reference) => ({ version: 1, memberName: name, amount, reference, date: '2026-12-18T16:00:00Z', method: 'Efectivo', kind: 'debt', concept: 'Pago de deuda', remainingBalance: 0 });

test('Fiorela S/20 and Liz S/100: send their exact saved voucher once', async () => {
    for (const saved of [receipt('Fiorela', 20, 'BOL-IIKV3G'), receipt('Liz', 100, 'BOL-BHE4JJ')]) {
        const calls = [];
        const result = await sendSavedPaymentVoucher('999999999', [Object.freeze(saved)], async message => calls.push(message));
        assert.equal(result.status, 'sent');
        assert.equal(result.message, 'Pago registrado y voucher enviado por WhatsApp');
        assert.deepEqual(calls, [{ phone: '999999999', content: formatPaymentReceipt(saved) }]);
    }
});
test('zero-paid debt renewal produces no payment voucher or send', async () => {
    const result = await sendSavedPaymentVoucher('999999999', [receipt('Cliente', 0, 'ZERO')], async () => assert.fail('No send for zero payment'));
    assert.equal(result.status, 'skipped');
    assert.match(result.message, /No se generó voucher/);
});
test('failed WhatsApp delivery is a saved-payment outcome, not a rejected financial operation', async () => {
    let attempts = 0;
    const result = await sendSavedPaymentVoucher('999999999', [receipt('Fiorela', 20, 'BOL-IIKV3G')], async () => { attempts++; throw Error('FirebaseError: Ventana WhatsApp cerrada'); });
    assert.equal(attempts, 1, 'No automatic resend');
    assert.equal(result.status, 'failed');
    assert.match(result.message, /Pago registrado/);
    assert.match(result.message, /No vuelvas a registrar el pago/);
    assert.match(result.message, /Revisa Mensajes/);
    assert.match(result.message, /Ventana WhatsApp cerrada/);
});
test('missing phone keeps payment valid and explains how to resend later', async () => {
    const result = await sendSavedPaymentVoucher('', [receipt('Liz', 100, 'BOL-BHE4JJ')], async () => assert.fail('No recipient'));
    assert.equal(result.status, 'failed');
    assert.match(result.message, /no hay teléfono/);
    assert.match(result.message, /Pago registrado/);
});
test('explicitly combined debt and plan send one summary without double counting', async () => {
    const debt = { ...receipt('Damaris', 20, 'DEBT'), paymentGroupId: 'explicit-delivery' };
    const membership = { ...debt, reference: 'PLAN', amount: 30, kind: 'membership', concept: 'Plan Trimestral', remainingBalance: 120, planPrice: 150, startDate: '2026-11-20', endDate: '2027-02-17' };
    const calls = [];
    await sendSavedPaymentVoucher('999999999', [debt, membership], async message => calls.push(message));
    assert.equal(calls.length, 1);
    assert.match(calls[0].content, /RESUMEN DE PAGO/);
    assert.match(calls[0].content, /Recibido: S\/ 50.00/);
    assert.match(calls[0].content, /Referencias: DEBT \/ PLAN/);
});
test('same client and date without linkage never become a combined payment', async () => {
    const calls = [];
    await sendSavedPaymentVoucher('999999999', [receipt('Cliente', 20, 'ONE'), receipt('Cliente', 100, 'TWO')], async message => calls.push(message));
    assert.equal(calls.length, 2);
    assert.ok(calls.every(c => !c.content.includes('RESUMEN DE PAGO')));
});
test('manual reminder eligibility and exact preview for debt and overdue cases', () => {
    assert.equal(buildManualReminder({ name: 'Activo sin deuda', balance: 0, overdue: false }), null);
    assert.equal(buildManualReminder({ name: 'Saldo inválido', balance: NaN, overdue: true }), null);
    const debt = buildManualReminder({ name: 'Fiorela', balance: 20, overdue: false });
    assert.match(debt, /Saldo pendiente: S\/ 20.00/);
    assert.doesNotMatch(debt, /vencida|venció/);
    const overdue = buildManualReminder({ name: 'Liz', balance: 0, overdue: true, endDate: '2026-12-15' });
    assert.match(overdue, /venció el 15\/12\/2026/);
    assert.doesNotMatch(overdue, /Saldo pendiente/);
    const both = buildManualReminder({ name: 'Cliente', balance: 100, overdue: true, endDate: '2026-12-15' });
    assert.match(both, /Saldo pendiente: S\/ 100.00/);
    assert.match(both, /venció el 15\/12\/2026/);
    assert.ok(both.includes('\n\n'));
});
