const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'firebase-admin') return { firestore: { FieldValue: { serverTimestamp: () => 'SERVER_TIMESTAMP' } } };
    return originalLoad.call(this, request, parent, isMain);
};
const { sendPaymentReceiptMessage } = require('../lib/utils/sendPaymentReceiptMessage');
test.after(() => { Module._load = originalLoad; });

test('successful delivery persists exactly the sent content and normalized recipient', async () => {
    const events = [];
    const content = 'MEGAGYM · COMPROBANTE\nAbono: S/ 20.00\nSaldo: S/ 50.00';
    const twilio = { messages: { create: async (payload) => { events.push(['send', payload]); return { sid: 'SM-test' }; } } };
    const db = { collection: (name) => { assert.equal(name, 'messages'); return { add: async (payload) => events.push(['save', payload]) }; } };
    await sendPaymentReceiptMessage(db, twilio, 'whatsapp:999 888 777', content, 'charge-test');
    assert.deepEqual(events.map(([type]) => type), ['send', 'save']);
    assert.equal(events[0][1].body, content);
    assert.equal(events[0][1].to, 'whatsapp:+51999888777');
    assert.deepEqual(events[1][1], { phone: '+51999888777', content, direction: 'outbound', timestamp: 'SERVER_TIMESTAMP', source: 'payment_receipt', twilioMessageSid: 'SM-test', paymentReference: 'charge-test' });
});

test('failed delivery never records a sent receipt', async () => {
    const db = { collection: () => { throw new Error('Must not persist after send failure'); } };
    const twilio = { messages: { create: async () => { throw new Error('Twilio failed'); } } };
    await assert.rejects(sendPaymentReceiptMessage(db, twilio, '+51999888777', 'receipt'), /Twilio failed/);
});

test('invalid recipient cannot send or persist', async () => {
    await assert.rejects(sendPaymentReceiptMessage({}, {}, '123', 'receipt'), /formato válido/);
});
