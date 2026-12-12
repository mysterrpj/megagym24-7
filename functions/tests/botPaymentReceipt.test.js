const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { createBackendReceipt } = require('../lib/utils/backendPaymentReceipt');

// No Firebase SDK calls, credentials, writes, or messaging are used by this fixture.
let member;
const fakeDb = {
    collection(name) {
        assert.equal(name, 'members');
        return { where: () => ({ limit: () => ({ get: async () => ({ empty: false, docs: [{ data: () => member }] }) }) }) };
    },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'firebase-admin') return { apps: [{}], firestore: () => fakeDb };
    return originalLoad.call(this, request, parent, isMain);
};
const { executeTool } = require('../lib/bot/messageProcessor');

test('bot voucher and history preserve snapshot after current membership changes', async () => {
    const receiptSnapshot = createBackendReceipt({
        reference: 'historical-charge', memberName: 'Ana al pagar', date: '2025-01-02',
        amount: 25, method: 'Yape', kind: 'membership', concept: 'Plan histórico',
        remainingBalance: 45, planPrice: 70, startDate: '2025-01-02', endDate: '2025-01-31',
    });
    member = { name: 'Ana', debt: 0, plan: 'Plan actual', startDate: '2030-01-01', endDate: '2030-12-31', payments: [{ amount: 25, receiptSnapshot }] };
    const before = JSON.stringify(member);
    const voucher = await executeTool('send_payment_voucher', { phone: '999999999' });
    assert.equal(voucher.success, true);
    assert.match(voucher.voucher, /Ana al pagar|PLAN HISTÓRICO/);
    assert.match(voucher.voucher, /45\.00/);
    assert.doesNotMatch(voucher.voucher, /Plan actual|2030/);
    const history = await executeTool('get_payment_history', { phone: '999999999' });
    assert.equal(history.payments[0], voucher.voucher);
    assert.equal(JSON.stringify(member), before);
});

test('bot legacy voucher does not substitute the current balance or validity', async () => {
    member = { name: 'Ana', debt: 777, plan: 'Plan actual', startDate: '2030-01-01', endDate: '2030-12-31', payments: [{ amount: 20, type: 'debt_payment', date: '2025-01-02', method: 'Efectivo' }] };
    const voucher = await executeTool('send_payment_voucher', { phone: '999999999' });
    assert.match(voucher.voucher, /02\/01\/2025/);
    assert.match(voucher.voucher, /No registrado para este movimiento/);
    assert.doesNotMatch(voucher.voucher, /777|Plan actual|2030/);
});

test('bot recovers linked historical period without using period current debt or member current plan', async () => {
    const payment = { paymentId: 'legacy-real-id', amount: 30, method: 'Efectivo', type: 'renewal_payment', date: '2026-12-12T02:29:06.111Z' };
    member = { name: 'Damaris', debt: 999, plan: 'Plan actual', startDate: '2030-01-01', endDate: '2030-12-31', payments: [payment], membershipHistory: [{ id: 'period-old', plan: 'Plan Trimestral', planPrice: 150, amountPaid: 30, debt: 0, startDate: '2026-11-20', endDate: '2027-02-17', payments: [{ ...payment, method: 'efectivo' }] }] };
    const before = JSON.stringify(member);
    const voucher = await executeTool('send_payment_voucher', { phone: '999999999' });
    const history = await executeTool('get_payment_history', { phone: '999999999' });
    assert.match(voucher.voucher, /Precio del plan: S\/ 150\.00/);
    assert.match(voucher.voucher, /Saldo pendiente: S\/ 120\.00/);
    assert.match(voucher.voucher, /20\/11\/2026/);
    assert.match(voucher.voucher, /17\/02\/2027/);
    assert.match(voucher.voucher, /11\/12\/2026/);
    assert.match(voucher.voucher, /legacy-real-id/);
    assert.doesNotMatch(voucher.voucher, /999|Plan actual|2030/);
    assert.equal(history.payments[0], voucher.voucher);
    assert.equal(JSON.stringify(member), before);
});

test.after(() => { Module._load = originalLoad; });
