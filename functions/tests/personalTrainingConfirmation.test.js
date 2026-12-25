const test = require('node:test');
const assert = require('node:assert/strict');
const { notifyPersonalTrainingPayment } = require('../lib/personalTrainingConfirmation');

function fixture() {
    const sent = [], messages = [], records = new Map();
    const booking = { id: 'seat' };
    const before = { generation: 'a'.repeat(32), source: 'public', serviceType: 'personalized', amount: 8,
        normalizedPhone: '+51900000001', status: 'pending', paymentStatus: 'pending',
        startsAt: { toMillis: () => Date.parse('2099-01-01T01:30:00Z') } };
    const after = { ...before, status: 'confirmed', paymentStatus: 'paid', confirmedBy: 'collector-link' };
    let queue = Promise.resolve();
    const state = { sent, messages, records, before, after, current: after };
    const db = {
        collection(name) {
            if (name === 'messages') return { add: async record => messages.push(record) };
            assert.equal(name, 'classReservationPrivate');
            return { doc: id => ({ id, update: async patch => Object.assign(records.get(id), patch) }) };
        },
        runTransaction(fn) {
            queue = queue.then(() => fn({
                get: async ref => ref === booking ? { data: () => state.current } : { exists: records.has(ref.id) },
                create: (ref, data) => { assert.ok(!records.has(ref.id)); records.set(ref.id, data); },
            }));
            return queue;
        },
    };
    state.run = () => notifyPersonalTrainingPayment(db, booking, before, after, () => ({ messages: {
        create: async body => { sent.push(body); if (state.timeout) throw Error('timeout'); return { sid: 'mock' }; },
    } }));
    return state;
}

test('PIN: concurrent replays send once, use Lima time and register the same message in the bot', async () => {
    const f = fixture();
    await Promise.all([f.run(), f.run()]);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].to, 'whatsapp:+51900000001');
    assert.match(f.sent[0].body, /31 de diciembre a las 20:30/);
    assert.equal(f.messages.length, 1);
    assert.equal(f.messages[0].content, f.sent[0].body);
    assert.equal(f.messages[0].source, 'personal_training_confirmation');
    assert.equal([...f.records.values()][0].status, 'accepted');
});

test('admin approval and new generation of the same seat each notify once', async () => {
    const f = fixture();
    f.after.confirmedBy = 'admin-uid';
    await f.run();
    f.before.generation = f.after.generation = 'b'.repeat(32);
    await f.run();
    assert.equal(f.sent.length, 2);
});

test('ignore cancellations, stale generations, malformed destinations, past and ineligible bookings', async () => {
    for (const patch of [{ status: 'cancelled' }, { generation: 'b'.repeat(32) }, { normalizedPhone: '+51900000002' },
        { startsAt: { toMillis: () => 1 } }, { paymentStatus: 'pending' }, { serviceType: 'group' }, { amount: 9 }, { source: 'admin' }]) {
        const f = fixture();
        f.current = { ...f.after, ...patch };
        await f.run();
        assert.equal(f.sent.length, 0);
    }
    const f = fixture();
    f.after.normalizedPhone = 'invalid';
    await f.run();
    f.after.normalizedPhone = f.before.normalizedPhone;
    f.before.paymentStatus = 'paid';
    await f.run();
    assert.equal(f.sent.length, 0);
});

test('ambiguous Twilio failure is flagged for review without duplicate sends', async () => {
    const f = fixture();
    f.timeout = true;
    await f.run();
    await f.run();
    assert.equal(f.sent.length, 1);
    assert.equal([...f.records.values()][0].status, 'needs_review');
});
